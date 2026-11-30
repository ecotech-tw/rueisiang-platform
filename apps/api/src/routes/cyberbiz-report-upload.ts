import { listPayoutStores } from "@rueisiang/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { parseReportUpload, type ReportSheet } from "../../../../tools/cyberbiz-reports/lib/report-cells.mjs";
import { createCyberbizReportIngestor, CyberbizReportIngestError } from "../cyberbiz-report-ingest.js";
import { type AppEnv } from "../env.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { body, requireString } from "../request.js";
import { forgetReportAnalytics } from "../report-cache.js";
import { cacheClient } from "../upstash.js";

function uploadSheet(input: Record<string, unknown>): ReportSheet {
  if (!Number.isSafeInteger(input.maxRow) || Number(input.maxRow) < 3 || Number(input.maxRow) > 10_002
    || !Array.isArray(input.cells) || !input.cells.length || input.cells.length > 260_052) {
    throw new HTTPException(400, { message: "報表最多支援 10,000 列資料，請確認檔案格式。" });
  }
  const cells = new Map<string, string | number>();
  for (const entry of input.cells) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new HTTPException(400, { message: "報表儲存格格式不正確。" });
    const [key, value] = entry;
    if (typeof key !== "string" || !/^[A-Z][1-9]\d{0,4}$/u.test(key)
      || Number(key.slice(1)) > Number(input.maxRow) || cells.has(key)
      || !(typeof value === "number" && Number.isFinite(value) || typeof value === "string" && value.length <= 2000)) {
      throw new HTTPException(400, { message: "報表儲存格格式不正確。" });
    }
    cells.set(key, value);
  }
  return { cells, maxRow: Number(input.maxRow) };
}

export const cyberbizReportUpload = new Hono<AppEnv>()
  .use("*", requireAuth)
  .use("/:kind/*", async (c, next) => {
    const kind = c.req.param("kind");
    if (kind !== "payout" && kind !== "sales") throw new HTTPException(400, { message: "報表類型不正確。" });
    return requirePermission(kind === "payout" ? "tools:payout:run" : "tools:cyberbiz-sales:run")(c, next);
  })
  .get("/:kind/scopes", async (c) => {
    const scopes = await listPayoutStores(c.get("db"), { enabledOnly: true });
    return c.json({ scopes: scopes.map(({ id, name }) => ({ id, name })) });
  })
  .post("/:kind/import", async (c) => {
    const input = await body(c);
    const scopeId = requireString(input, "scopeId", "CYBERBIZ 店別");
    const sourceFileName = requireString(input, "sourceFileName", "報表檔名");
    if (!/\.xlsx$/iu.test(sourceFileName) || sourceFileName.length > 255) {
      throw new HTTPException(400, { message: "請選擇 CYBERBIZ 匯出的 XLSX 報表。" });
    }
    const scope = (await listPayoutStores(c.get("db"), { enabledOnly: true })).find((scope) => scope.id === scopeId);
    if (!scope) throw new HTTPException(400, { message: "請選擇啟用中的 CYBERBIZ 店別。" });
    const sheet = uploadSheet(input);
    let preview;
    try {
      // 不採信前端預覽；同一份解析規則在寫入前重新檢查區間、欄位、總計與安全整數。
      preview = parseReportUpload(sheet, c.req.param("kind") as "payout" | "sales");
    } catch (error) {
      throw new HTTPException(400, { message: error instanceof Error ? error.message : "報表格式不正確。" });
    }
    try {
      const result = await createCyberbizReportIngestor(c.get("db")).ingest({
        kind: preview.kind,
        scopeType: "store",
        scopeId: scope.id,
        scopeName: scope.name,
        rows: preview.rows,
        ...(preview.kind === "sales" ? { reportMonth: preview.reportMonth } : {}),
        sourceFileName,
        requestId: `cyberbiz-upload:${crypto.randomUUID()}`,
        actorEmail: c.get("user").email,
      });
      await forgetReportAnalytics(cacheClient(c.env));
      return c.json(result, 201);
    } catch (error) {
      if (error instanceof CyberbizReportIngestError) throw new HTTPException(error.status, { message: error.message });
      throw error;
    }
  });
