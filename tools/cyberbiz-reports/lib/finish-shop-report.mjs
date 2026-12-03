import path from "node:path";
import { parseShopReport } from "../shop/parser.mjs";
import { isShopStatementPeriod } from "./shop-cells.mjs";
import { accessToken, uploadXlsx } from "./drive.mjs";
import { driveFolderIdFromUrl, reportIngestConfig, log } from "./common.mjs";
import { ingestShopStatement } from "./shop-statement.mjs";

export async function finishShopReport({ filePath, store, range, env, maxRows, result }, dependencies = {}) {
  const io = { parseShopReport, accessToken, uploadXlsx, ingestShopStatement, log, ...dependencies };
  const report = await io.parseShopReport(filePath, { maxRows });
  if (!isShopStatementPeriod(report.period) || report.period.start !== range.start || report.period.end !== range.end) {
    throw Object.assign(new Error("原始檔不是預覽的同一期半月對帳單，請重新解析。"), { code: "RANGE_MISMATCH" });
  }
  if (store.scopeId !== "cyberbiz:channel:shop") throw new Error("官網對帳單只能匯入官網通路。");
  result.steps.verify = "ok";
  result.total = { salesAmount: report.revenueAmount, payoutAmount: report.settlementAmount };
  result.salesRows = report.items.length;
  result.payoutRows = report.dailyPayouts.length;
  const folderId = driveFolderIdFromUrl(store.driveFolderUrl);
  if (!folderId) throw new Error("請先在通路管理設定官網的 Google Drive 資料夾。");
  const ingest = reportIngestConfig(env);
  if (!ingest.enabled) throw new Error(`缺少匯入平台需要的環境變數：${ingest.missing.join("、")}`);
  const token = await io.accessToken(env);
  // 保留完整活頁簿與既有檔案；同名檔新增一份，不覆蓋已被人工註記的版本。
  const uploaded = await io.uploadXlsx(token, { filePath, name: path.basename(filePath), folderId });
  result.steps.upload = "ok";
  result.sheetUrl = uploaded.webViewLink;
  result.drive = { driveFileId: uploaded.id, driveUrl: uploaded.webViewLink };
  io.log("官網對帳單已保存至 Drive，匯入半月銷售與每日淨入帳…");
  const ingested = await io.ingestShopStatement({ apiUrl: ingest.apiUrl, ingestToken: env.CYBERBIZ_REPORT_INGEST_TOKEN, report });
  result.salesRows = ingested.itemCount;
  result.payoutRows = ingested.dailyPayoutCount;
  result.steps.ingest = "ok";
  result.status = "done";
  result.done = true;
  result.note = "同一期資料取代後重新加總月報，不會重複累加；手動上傳不會確認 CYBERBIZ 帳款。";
  return result;
}
