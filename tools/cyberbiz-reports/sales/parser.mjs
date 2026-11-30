import path from "node:path";
import { readSheet } from "../payout/parser.mjs";
import { parseSalesCells } from "../lib/report-cells.mjs";

/** 自動下載與平台手動上傳使用同一份欄位、總計與區間驗證。 */
export async function parseSalesReport(filePath, options = {}) {
  return parseSalesCells(await readSheet(filePath), { ...options, filename: path.basename(filePath) });
}
