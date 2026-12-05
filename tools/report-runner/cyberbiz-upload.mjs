import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { dateRange, loadConfig, payoutFilename, salesFilename, redact } from "../cyberbiz-reports/lib/common.mjs";
import { isWholeReportMonth } from "../cyberbiz-reports/lib/report-cells.mjs";
import { finishDownloadedReport, markReportFailure } from "../cyberbiz-reports/lib/finish-report.mjs";
import { finishShopReport } from "../cyberbiz-reports/lib/finish-shop-report.mjs";
import { isShopStatementPeriod, shopStatementFilename } from "../cyberbiz-reports/lib/shop-cells.mjs";

export function validCyberbizUpload(value) {
  if (!["payout", "sales", "shop"].includes(value.reportKind) || !value.store
    || typeof value.store.scopeId !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(value.store.scopeId)
    || typeof value.store.name !== "string" || !value.store.name.trim() || value.store.name.length > 200
    || typeof value.store.driveFolderUrl !== "string" || !/^https:\/\/drive\.google\.com\//.test(value.store.driveFolderUrl)) return false;
  try {
    dateRange(value.start, value.end);
    if (value.reportKind === "shop" && (value.store.scopeId !== "cyberbiz:channel:shop" || !isShopStatementPeriod(value))) return false;
    const url = new URL(value.sourceUrl);
    return url.protocol === "https:" && !url.username && !url.password
      && url.pathname === `/api/internal/cyberbiz-reports/source/${value.requestId}`
      && /^[A-Za-z0-9-]{16,80}$/.test(url.searchParams.get("token") ?? "");
  } catch { return false; }
}

async function sourceBytes(sourceUrl, fetcher) {
  const response = await fetcher(sourceUrl, { redirect: "error" });
  if (!response.ok || !response.body) throw new Error(`無法讀取暫存報表（HTTP ${response.status}）。`);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 25 * 1024 * 1024) throw new Error("報表不能超過 25 MB。");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  if (!size) throw new Error("原始報表為空白。");
  return Buffer.concat(chunks);
}

export async function processCyberbizUpload(payload, job, { fetcher = fetch, finish = payload.reportKind === "shop" ? finishShopReport : finishDownloadedReport, env = process.env, config: suppliedConfig } = {}) {
  const result = { kind: payload.reportKind, store: payload.store.name, steps: {}, done: false };
  job.result = { stores: [result], salesRows: 0, payoutRows: 0 };
  const range = dateRange(payload.start, payload.end);
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cyberbiz-upload-"));
  try {
    const driverEnv = {
      GOOGLE_CLIENT_ID: env.GOOGLE_REPORTS_OAUTH_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: env.GOOGLE_REPORTS_OAUTH_CLIENT_SECRET,
      GOOGLE_REFRESH_TOKEN: env.GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN,
      CYBERBIZ_REPORT_INGEST_TOKEN: env.CYBERBIZ_REPORT_INGEST_TOKEN,
      PLATFORM_API_URL: env.PLATFORM_API_URL,
    };
    if (![driverEnv.GOOGLE_CLIENT_ID, driverEnv.GOOGLE_CLIENT_SECRET, driverEnv.GOOGLE_REFRESH_TOKEN].every((value) => value?.trim())
      || ((payload.reportKind === "shop" || isWholeReportMonth(range)) && !driverEnv.CYBERBIZ_REPORT_INGEST_TOKEN?.trim())) {
      throw new Error("報表 Container 缺少 Google Drive 或 D1 匯入憑證，未執行上傳。");
    }
    job.progress = "讀取原始 XLSX 報表…";
    const bytes = await sourceBytes(payload.sourceUrl, fetcher);
    result.steps.fetch = "ok";
    const name = (payload.reportKind === "shop" ? shopStatementFilename(range)
      : (payload.reportKind === "payout" ? payoutFilename : salesFilename)(payload.store.name, range.start, range.end)).replace(/[\\/<>:"|?*\u0000-\u001f]/g, "_");
    const filePath = path.join(tempDir, name);
    await writeFile(filePath, bytes);
    const config = suppliedConfig ?? await loadConfig();
    await finish({ kind: payload.reportKind, filePath, store: payload.store, range, config, env: driverEnv, maxRows: 10_002, result }, {
      log: (message) => { job.progress = message.trim().slice(0, 240); },
    });
    if (["ok", "partial"].includes(result.steps.ingest)) {
      if (payload.reportKind === "shop") {
        job.result.salesRows = result.salesRows;
        job.result.payoutRows = result.payoutRows;
      } else job.result[payload.reportKind === "sales" ? "salesRows" : "payoutRows"] = result.rows;
    }
    job.status = result.done ? "succeeded" : "failed";
    job.error = result.error?.message ?? "";
  } catch (error) {
    error.message = redact(error.message, env);
    markReportFailure(result, error);
    job.status = "failed";
    job.error = error.message;
  } finally {
    job.finishedAt = new Date().toISOString();
    job.result.reportMarkdown = [
      `${payload.store.name} · ${range.start} ～ ${range.end}`,
      ...Object.entries(result.steps).map(([step, status]) => `${step}: ${status}`),
      result.sheetUrl ? `Drive：${result.sheetUrl}` : "",
      result.note ?? "",
      result.error?.message ?? "",
    ].filter(Boolean).join("\n");
    await rm(tempDir, { recursive: true, force: true });
    await fetcher(payload.sourceUrl.replace("/source/", "/cleanup/"), { method: "POST" }).catch(() => undefined);
  }
  return job;
}
