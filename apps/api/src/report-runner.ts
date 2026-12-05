import { findCyberbizReportRun, type Database } from "@rueisiang/db";
import { HTTPException } from "hono/http-exception";
import type { Env } from "./env.js";

const SHARED_MODE_HEADER = "x-report-runner-mode";
const CONTAINER_REQUEST_PREFIX = "cf-";

export interface CyberbizRunnerStore {
  scopeId: string;
  name: string;
  driveFolderUrl: string;
  driveFolderName: string;
}

export type CyberbizRunnerPayload =
  | {
    kind: "cyberbiz-upload";
    reportKind: "payout" | "sales" | "shop";
    requestId: string;
    start: string;
    end: string;
    sourceUrl: string;
    store: CyberbizRunnerStore;
  }
  | {
    kind: "cyberbiz-payout" | "cyberbiz-sales";
    requestId: string;
    start: string;
    end: string;
    stores: CyberbizRunnerStore[];
  }
  | {
    kind: "cyberbiz-login-probe";
    requestId: string;
    storeName: string;
  };

export interface ReportRunnerJob {
  requestId: string;
  kind?: string;
  status: string;
  error?: string;
  progress?: string;
  result?: {
    stores?: Array<{
      store: string;
      done: boolean;
      steps?: Record<string, string>;
      error?: { code?: string; message?: string };
      sheetUrl?: string;
      note?: string;
      skippedSkus?: string[];
      rows?: number;
    }>;
    salesRows?: number;
    payoutRows?: number;
    reportMarkdown?: string;
    probeOutcome?: string;
    probeErrorType?: string;
    probeErrorStage?: string;
    probeErrorPageState?: string;
    challengeResolutionConfirmed?: boolean;
    probeSummary?: string;
  } | null;
}

export function usesContainerRunner(env: Env): boolean {
  return env.CYBERBIZ_REPORT_RUNNER_MODE === "container";
}

export function containerLoginProbeConfigured(env: Env): boolean {
  return Boolean(env.REPORT_RUNNER && env.REPORT_RUNNER_TOKEN && env.CYBERBIZ_USERNAME && env.CYBERBIZ_PASSWORD);
}

export function containerRunnerConfigured(env: Env): boolean {
  return Boolean(
    env.REPORT_RUNNER
    && env.REPORT_RUNNER_TOKEN
    && env.CYBERBIZ_USERNAME
    && env.CYBERBIZ_PASSWORD
    && env.GOOGLE_REPORTS_OAUTH_CLIENT_ID
    && env.GOOGLE_REPORTS_OAUTH_CLIENT_SECRET
    && env.GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN
    && env.GOOGLE_REPORTS_GMAIL_REFRESH_TOKEN,
  );
}

export function cyberbizRunnerConfigured(env: Env, githubConfigured: boolean): boolean {
  return usesContainerRunner(env) ? containerRunnerConfigured(env) : githubConfigured;
}

export function newContainerRequestId(): string {
  return `${CONTAINER_REQUEST_PREFIX}${crypto.randomUUID()}`;
}

export function isContainerRequestId(requestId: string): boolean {
  return requestId.startsWith(CONTAINER_REQUEST_PREFIX);
}

function runnerStub(env: Env): DurableObjectStub | null {
  if (!env.REPORT_RUNNER || !env.REPORT_RUNNER_TOKEN) return null;
  return env.REPORT_RUNNER.get(env.REPORT_RUNNER.idFromName("shared"));
}

export async function submitContainerJob(env: Env, payload: CyberbizRunnerPayload): Promise<ReportRunnerJob> {
  const stub = runnerStub(env);
  if (!stub) throw new Error("報表 Container 尚未設定，請聯絡管理者。");
  const response = await stub.fetch("https://report-runner/jobs", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.REPORT_RUNNER_TOKEN}`,
      "Content-Type": "application/json",
      [SHARED_MODE_HEADER]: "shared",
    },
    body: JSON.stringify(payload),
  });
  const job = await response.json().catch(() => null) as ReportRunnerJob | null;
  if (!response.ok || !job) {
    throw new Error(typeof job?.error === "string" ? job.error : `報表 Container 無法接受工作（HTTP ${response.status}）。`);
  }
  return job;
}

export async function readContainerJob(env: Env, requestId: string): Promise<ReportRunnerJob | null> {
  const stub = runnerStub(env);
  if (!stub) throw new Error("報表 Container 尚未設定，請聯絡管理者。");
  const response = await stub.fetch(`https://report-runner/jobs/${encodeURIComponent(requestId)}`, {
    headers: { Authorization: `Bearer ${env.REPORT_RUNNER_TOKEN}` },
  });
  if (response.status === 404) return null;
  const job = await response.json().catch(() => null) as ReportRunnerJob | null;
  if (!response.ok || !job) throw new Error(`報表 Container 狀態查詢失敗（HTTP ${response.status}）。`);
  return job;
}

/** cf- 只識別執行環境，不是權限邊界；共享佇列裡也有官網與其他平台的工作。 */
export async function readCyberbizContainerJob(env: Env, db: Database, requestId: string, kind: "sales" | "payout"): Promise<ReportRunnerJob | null> {
  const run = await findCyberbizReportRun(db, requestId);
  if (run && run.reportKind !== kind) throw new HTTPException(404, { message: "找不到這次報表的執行紀錄。" });
  const job = await readContainerJob(env, requestId);
  // 登入測試不建帳務 run，仍須由可信的 Runner 種類判斷，不能用缺少 DB 紀錄當成放行理由。
  if (!run && job && job.kind !== "cyberbiz-login-probe") throw new HTTPException(404, { message: "找不到這次報表的執行紀錄。" });
  return job;
}

const STEP_LABELS: Record<string, string> = {
  export: "匯出",
  fetch: "取檔",
  verify: "驗證",
  columns: "加欄位",
  upload: "上傳 Drive",
  formula: "公式驗算",
  ingest: "匯入 D1",
};

const PROBE_ERROR_STAGE_LABELS: Record<string, string> = {
  classify_initial_page: "判斷登入頁",
  wait_for_login_page_stability: "等待登入頁穩定",
  dismiss_overlays: "關閉遮罩",
  recheck_login_form: "重新確認登入頁",
  verify_login_fields: "檢查登入欄位",
  fill_username: "填入帳號",
  fill_password: "填入密碼",
  submit_login: "送出登入",
  wait_login_outcome: "等待登入結果",
};

const PROBE_ERROR_PAGE_STATE_LABELS: Record<string, string> = {
  two_factor_required: "2FA 頁面",
  target_store_visible: "已登入並找到測試店",
  signed_in: "已登入",
  cloudflare_challenge: "Cloudflare challenge",
  login_form: "仍在登入表單",
  unknown: "無法分類",
};

export function containerJobStatus(job: ReportRunnerJob | null, requestId = ""): {
  runs: Array<{ id: number; status: string; conclusion: string | null; title: string; error?: string; reportMarkdown?: string }>;
  steps: Array<{ name: string; status: string; conclusion: string | null }>;
} {
  if (!job) return requestId
    ? {
      runs: [{ id: 0, status: "completed", conclusion: "failure", title: requestId, error: "找不到這次報表的執行狀態，請重新提交。" }],
      steps: [],
    }
    : { runs: [], steps: [] };
  const terminal = job.status === "succeeded" || job.status === "failed";
  const conclusion = job.status === "succeeded" ? "success" : job.status === "failed" ? "failure" : null;
  const isLoginProbe = typeof job.result?.probeOutcome === "string";
  const probeErrorType = isLoginProbe && typeof job.result?.probeErrorType === "string"
    && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(job.result.probeErrorType)
    ? job.result.probeErrorType
    : null;
  const probeErrorStage = isLoginProbe && typeof job.result?.probeErrorStage === "string"
    ? PROBE_ERROR_STAGE_LABELS[job.result.probeErrorStage] ?? null
    : null;
  const probeErrorPageState = isLoginProbe && typeof job.result?.probeErrorPageState === "string"
    ? PROBE_ERROR_PAGE_STATE_LABELS[job.result.probeErrorPageState] ?? null
    : null;
  const diagnosticSuffix = (source: string | undefined) => {
    const parts = [
      probeErrorType && !source?.includes(probeErrorType) ? `錯誤類別：${probeErrorType}` : null,
      probeErrorStage && !source?.includes(probeErrorStage) ? `操作階段：${probeErrorStage}` : null,
      probeErrorPageState && !source?.includes(probeErrorPageState) ? `點擊後頁面：${probeErrorPageState}` : null,
    ].filter((part): part is string => Boolean(part));
    return parts.length ? `（${parts.join("；")}）` : "";
  };
  const steps = (job.result?.stores ?? []).flatMap((store) => Object.entries(store.steps ?? {}).map(([key, value]) => ({
    name: `${store.store}・${STEP_LABELS[key] ?? key}`,
    status: value === "skip" ? "skipped" : value === "fail" || value === "partial" || value === "ok" ? "completed" : "in_progress",
    conclusion: value === "fail" || value === "partial" ? "failure" : value === "ok" ? "success" : value === "skip" ? "skipped" : null,
  })));
  if (!terminal && job.progress) steps.push({ name: job.progress, status: "in_progress", conclusion: null });
  return {
    runs: [{
      id: 0,
      status: terminal ? "completed" : job.status === "queued" ? "queued" : "in_progress",
      conclusion,
      title: job.requestId,
      ...(typeof job.error === "string" && job.error ? { error: `${job.error}${diagnosticSuffix(job.error)}` } : {}),
      ...(typeof job.result?.reportMarkdown === "string" && job.result.reportMarkdown
        ? { reportMarkdown: job.result.reportMarkdown }
        : typeof job.result?.probeSummary === "string" && job.result.probeSummary
          ? { reportMarkdown: `${job.result.probeSummary}${diagnosticSuffix(job.result.probeSummary)}` }
          : {}),
    }],
    steps,
  };
}
