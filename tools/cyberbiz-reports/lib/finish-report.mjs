import path from "node:path";
import { readSheet } from "../payout/parser.mjs";
import { addPayoutColumns } from "../payout/columns.mjs";
import { isWholeReportMonth, parsePayoutCells, parseReportUpload, reportDateRange } from "./report-cells.mjs";
import { accessToken, findByName, uploadXlsx, verifyFormulaByTempCopy } from "./drive.mjs";
import { driveFolderIdFromUrl, reportIngestConfig, storeScopeId, log } from "./common.mjs";
import { ingestCyberbizReport, payoutIngestRows } from "./report-ingest.mjs";

function finishResult(result, preview) {
  const skippedRows = preview.skippedRows ?? [];
  if (skippedRows.length || result.skippedSkus?.length) {
    result.error = { code: "PARTIAL_REPORT", message: skippedRows.length
      ? `已略過 ${skippedRows.length} 筆缺少 SKU 的資料列（第 ${skippedRows.map((row) => row.row).join("、")} 列）；其餘資料已處理，請補正原始報表。`
      : `略過未對應 SKU：${result.skippedSkus.join("、")}；請完成 SKU 對應後重新上傳。` };
    result.status = "partial";
    result.done = false;
  } else {
    result.done = true;
    result.status = "done";
  }
  return result;
}

function ingestRows(sheet, preview, range, store) {
  // 來源小數供公式驗算；D1 沿用舊 driver 的逐列四捨五入，不能先按日合計再取整。
  const rows = preview.kind === "payout"
    ? payoutIngestRows(parsePayoutCells(sheet, { ...range, scopeId: storeScopeId(store) }).rows)
    : preview.rows.map((row) => ({ ...row, grossQuantity: Math.round(row.grossQuantity), returnQuantity: Math.round(row.returnQuantity), netQuantity: Math.round(row.netQuantity), salesAmount: Math.round(row.salesAmount) }));
  for (const row of rows) {
    for (const value of Object.values(row)) {
      if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("D1 匯入數量或金額不是安全整數。");
    }
  }
  return rows;
}

/** 自動下載與手動上傳只在取檔方式不同；取到 XLSX 後共用同一條帳務流程。 */
export async function finishDownloadedReport({ kind, filePath, store, range, config, env, skipUpload = false, maxRows, result }, dependencies = {}) {
  const io = { readSheet, addPayoutColumns, accessToken, findByName, uploadXlsx, verifyFormulaByTempCopy, ingestCyberbizReport, log, ...dependencies };
  const sheet = await io.readSheet(filePath, { maxRows });
  const detected = reportDateRange(sheet.cells.get("A1"));
  if (detected.start !== range.start || detected.end !== range.end) {
    throw Object.assign(new Error("原始檔的日期區間與預覽不一致，請重新解析。"), { code: "RANGE_MISMATCH" });
  }
  const preview = parseReportUpload(sheet, kind);
  const monthly = isWholeReportMonth(range);
  result.steps.verify = "ok";
  result.total = kind === "payout" ? preview.total : preview.totals;
  result.rows = preview.rows.length;
  io.log(`  驗證通過：${result.rows} 列`);
  if (kind === "payout") {
    const columns = await io.addPayoutColumns(filePath, config);
    result.steps.columns = "ok";
    io.log(`  已寫入 ${columns.headers.join("/")} 欄與公式`);
  }
  if (skipUpload) {
    result.steps.upload = "skip";
    result.steps.ingest = "skip";
    result.note = "--skip-upload";
    return finishResult(result, preview);
  }
  const folderId = driveFolderIdFromUrl(store.driveFolderUrl || store.driveFolderId);
  if (!folderId) throw new Error("請先在通路管理設定 Google Drive 資料夾。 ");
  const ingestConfig = reportIngestConfig(env);
  const token = await io.accessToken(env);
  const name = path.basename(filePath);
  const existing = kind === "payout" ? await io.findByName(token, { parentId: folderId, name }) : null;
  // 人工對帳欄位不能覆蓋；整月重跑另存版本，自訂區間同名檔則保留原檔。
  if (existing && !monthly) {
    result.steps.upload = "skip";
    result.steps.ingest = "skip";
    result.sheetUrl = existing.webViewLink;
    result.note = "Drive 已有同名檔案，未覆寫；自訂區間不匯入 D1";
    return finishResult(result, preview);
  }
  const uploadName = existing ? `${name.replace(/\.xlsx$/iu, "")}-v${Date.now()}.xlsx` : name;
  const uploaded = await io.uploadXlsx(token, { filePath, name: uploadName, folderId });
  result.steps.upload = "ok";
  result.sheetUrl = uploaded.webViewLink;
  result.drive = { driveFileId: uploaded.id, driveUrl: uploaded.webViewLink };
  io.log(`  已上傳到「${store.driveFolderName || store.name}」：${uploadName}`);
  if (kind === "payout") {
    // XLSX 保持 Office 格式；只轉暫存副本驗算，不能改掉正式檔的格式。
    const check = await io.verifyFormulaByTempCopy(token, uploaded.id, { firstDataRow: config.firstDataRow, rows: sheet.maxRow + 100 });
    if (!check.count || !Number.isFinite(check.sum) || Math.abs(check.sum - preview.total) > 0.005) throw Object.assign(new Error("H 欄公式未算出正確的出金總計。"), { code: "FORMULA_NOT_EVALUATED" });
    result.formulaValues = check.count;
    result.steps.formula = "ok";
    io.log(`  公式驗證通過：H 欄算出 ${check.count} 個值。`);
  }
  if (monthly && ingestConfig.enabled) {
    const ingested = await io.ingestCyberbizReport({
      apiUrl: ingestConfig.apiUrl, ingestToken: env.CYBERBIZ_REPORT_INGEST_TOKEN,
      kind, scopeId: storeScopeId(store), scopeName: store.name, rows: ingestRows(sheet, preview, range, store),
      ...(kind === "sales" ? { reportMonth: preview.reportMonth } : {}),
    });
    result.rows = ingested.rowCount ?? ingested.salesRowCount ?? ingested.payoutRowCount ?? preview.rows.length;
    result.skippedSkus = ingested.skippedSkus ?? [];
    result.salesTotals = ingested.salesTotals;
    result.steps.ingest = result.skippedSkus.length ? "partial" : "ok";
  } else {
    result.steps.ingest = "skip";
    result.note = monthly ? `未匯入 D1（缺少：${ingestConfig.missing.join("、")}）` : "自訂區間只上傳 Drive，未匯入 D1";
  }
  return finishResult(result, preview);
}

export function markReportFailure(result, error) {
  const steps = ["fetch", "verify", ...(result.kind === "payout" ? ["columns"] : []), "upload", ...(result.kind === "payout" ? ["formula"] : []), "ingest"];
  const step = steps.find((key) => !result.steps[key]);
  if (step) result.steps[step] = "fail";
  result.status = "failed";
  result.done = false;
  result.error = { code: error.code ?? "UNEXPECTED_ERROR", message: error.message };
}
