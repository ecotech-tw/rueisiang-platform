import { findCyberbizReportRun, isValidReportDate, latestCyberbizUploadRun, listCyberbizUploadScopes, recordCyberbizReportRun, readReportRunOutcome, updateReportRun, type CyberbizReportRunKind } from "@rueisiang/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { isWholeReportMonth } from "../../../../tools/cyberbiz-reports/lib/report-cells.mjs";
import { isShopStatementPeriod } from "../../../../tools/cyberbiz-reports/lib/shop-cells.mjs";
import { type AppEnv } from "../env.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { containerJobStatus, readContainerJob, submitContainerJob } from "../report-runner.js";

const MAX_BYTES = 25 * 1024 * 1024;

function isFile(value: unknown): value is File {
  return Boolean(value && typeof value === "object" && "name" in value && "arrayBuffer" in value
    && typeof value.name === "string" && typeof value.arrayBuffer === "function");
}

function configured(env: AppEnv["Bindings"]): boolean {
  return Boolean(env.REPORT_RUNNER && env.REPORT_RUNNER_TOKEN && env.UPLOADS
    && env.GOOGLE_REPORTS_OAUTH_CLIENT_ID?.trim() && env.GOOGLE_REPORTS_OAUTH_CLIENT_SECRET?.trim() && env.GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN?.trim());
}

export const cyberbizReportUpload = new Hono<AppEnv>()
  .use("*", requireAuth)
  .use("/:kind/*", async (c, next) => {
    const kind = c.req.param("kind");
    if (kind !== "payout" && kind !== "sales" && kind !== "shop") throw new HTTPException(400, { message: "報表類型不正確。" });
    return requirePermission(kind === "shop" ? "tools:shop-report:run" : kind === "payout" ? "tools:payout:run" : "tools:cyberbiz-sales:run")(c, next);
  })
  .get("/:kind/scopes", async (c) => {
    const kind = c.req.param("kind") as CyberbizReportRunKind;
    const [scopes, latest] = await Promise.all([listCyberbizUploadScopes(c.get("db"), kind), latestCyberbizUploadRun(c.get("db"), kind)]);
    return c.json({ scopes: scopes.map(({ id, name }) => ({ id, name })), configured: configured(c.env), latestRequestId: latest?.requestId ?? null });
  })
  .post("/:kind/import", bodyLimit({ maxSize: MAX_BYTES + 1024 * 1024, onError: () => { throw new HTTPException(413, { message: "檔案不能超過 25 MB。" }); } }), async (c) => {
    if (!configured(c.env) || !c.env.UPLOADS) throw new HTTPException(503, { message: "報表背景執行環境或 Google Drive 憑證尚未設定。" });
    const form = await c.req.formData();
    const scopeId = form.get("scopeId");
    const kind = c.req.param("kind") as CyberbizReportRunKind;
    const scope = (await listCyberbizUploadScopes(c.get("db"), kind)).find((scope) => scope.id === scopeId);
    if (!scope) throw new HTTPException(400, { message: kind === "shop" ? "請選擇啟用中的官網通路。" : "請選擇啟用中的 CYBERBIZ 店別。" });
    if (!/^https:\/\/drive\.google\.com\/.*(?:folders\/|[?&]id=)[\w-]+/.test(scope.driveFolderUrl)) {
      throw new HTTPException(400, { message: "請先在通路管理設定 Google Drive 資料夾。" });
    }
    const file = form.get("file");
    if (!isFile(file) || !/\.xlsx$/iu.test(file.name) || file.name.length > 255 || !file.size || file.size > MAX_BYTES) {
      throw new HTTPException(400, { message: "請選擇非空白且不超過 25 MB 的 XLSX 報表。" });
    }
    const start = form.get("start");
    const end = form.get("end");
    if (typeof start !== "string" || typeof end !== "string" || !isValidReportDate(start) || !isValidReportDate(end) || start > end) {
      throw new HTTPException(400, { message: "報表日期區間不正確，請重新解析。" });
    }
    const monthly = isWholeReportMonth({ start, end });
    if (kind === "shop" && !isShopStatementPeriod({ start, end })) throw new HTTPException(400, { message: "官網對帳單必須是 1–15 日或 16 日至月底的單一期報表。" });
    if ((monthly || kind === "shop") && !c.env.CYBERBIZ_REPORT_INGEST_TOKEN?.trim()) throw new HTTPException(503, { message: "報表缺少 D1 匯入憑證，未執行 Drive 上傳。" });
    const requestId = `cf-upload-${crypto.randomUUID()}`;
    const token = crypto.randomUUID();
    const key = `cyberbiz-upload/${requestId}/${token}.xlsx`;
    const origin = (c.env.SHOPEE_SOURCE_BASE_URL || c.env.PUBLIC_APP_URL || new URL(c.req.url).origin).replace(/\/+$/, "");
    try {
      // R2 的串流必須有已知長度；此處已有 25 MB 上限，沿用其他報表入口的有界緩衝。
      await c.env.UPLOADS.put(key, await file.arrayBuffer(), {
        httpMetadata: { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        customMetadata: { filename: file.name, expiresAt: String(Date.now() + 25 * 60 * 60_000) },
      });
      const user = c.get("user");
      await recordCyberbizReportRun(c.get("db"), {
        requestId, reportKind: kind, periodKind: monthly ? "month" : "custom", stores: [scope.name], scopeIds: [scope.id],
        startDate: start, endDate: end, actor: { id: user.id, email: user.email },
      });
      await submitContainerJob(c.env, {
        kind: "cyberbiz-upload", reportKind: kind, requestId, start, end,
        sourceUrl: `${origin}/api/internal/cyberbiz-reports/source/${requestId}?token=${token}`,
        store: { scopeId: scope.id, name: scope.externalName || scope.name, driveFolderUrl: scope.driveFolderUrl, driveFolderName: scope.driveFolderName },
      });
    } catch (error) {
      await c.env.UPLOADS.delete(key);
      await updateReportRun(c.get("db"), { requestId, status: "failed", lastError: error instanceof Error ? error.message : "無法啟動報表工作。" });
      throw new HTTPException(502, { message: error instanceof Error ? error.message : "無法啟動報表工作。" });
    }
    return c.json({ requestId }, 202);
  })
  .get("/:kind/status", async (c) => {
    const requestId = c.req.query("requestId") ?? "";
    if (!/^cf-upload-[A-Za-z0-9-]{16,80}$/.test(requestId)) throw new HTTPException(404, { message: "找不到這次上傳紀錄。" });
    const run = await findCyberbizReportRun(c.get("db"), requestId);
    if (!run || run.reportKind !== c.req.param("kind")) throw new HTTPException(404, { message: "找不到這次上傳紀錄。" });
    const job = await readContainerJob(c.env, requestId);
    if (!job) {
      const saved = await readReportRunOutcome(c.get("db"), requestId);
      if (saved && (saved.status === "succeeded" || saved.status === "failed")) {
        return c.json({ ...containerJobStatus({ requestId, status: saved.status, error: saved.error, result: { reportMarkdown: saved.reportMarkdown ?? "" } }), result: null });
      }
    }
    return c.json({ ...containerJobStatus(job, requestId), result: job?.result ?? null });
  });
