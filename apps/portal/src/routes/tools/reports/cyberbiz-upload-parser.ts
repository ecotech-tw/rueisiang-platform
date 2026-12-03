import * as XLSX from "xlsx";
import { parseReportUpload, type ReportUploadPreview as PosUploadPreview } from "../../../../../../tools/cyberbiz-reports/lib/report-cells.mjs";
import { isShopStatementPeriod, parseShopCells, SHOP_STATEMENT_SHEETS, type ShopStatement } from "../../../../../../tools/cyberbiz-reports/lib/shop-cells.mjs";

export type CyberbizUploadKind = "payout" | "sales" | "shop";
export type ReportUploadPreview = PosUploadPreview | (ShopStatement & { kind: "shop"; coverageStart: string; coverageEnd: string });
export interface CyberbizUploadSheet {
  cells: [string, string | number][];
  maxRow: number;
}
export interface ParsedCyberbizUpload {
  sheet: CyberbizUploadSheet;
  preview: ReportUploadPreview;
}

function readSheet(worksheet: XLSX.WorkSheet | undefined): CyberbizUploadSheet {
  if (!worksheet || !worksheet["!ref"]) throw new Error("報表沒有工作表或資料。");
  const maxRow = XLSX.utils.decode_range(worksheet["!ref"]).e.r + 1;
  if (maxRow > 10_002) throw new Error("每張工作表最多支援 10,000 列資料。");
  const cells: CyberbizUploadSheet["cells"] = [];
  for (const [key, cell] of Object.entries(worksheet)) {
    if (!/^[A-Z]+[1-9]\d*$/u.test(key)) continue;
    if ((cell as XLSX.CellObject).t === "e") throw new Error(`報表 ${key} 含有 Excel 錯誤，請修正後重新上傳。`);
    const value: unknown = (cell as XLSX.CellObject).v;
    if (typeof value === "string" || typeof value === "number") cells.push([key, value]);
  }
  return { cells, maxRow };
}

export async function parseCyberbizUpload(file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }, kind: CyberbizUploadKind): Promise<ParsedCyberbizUpload> {
  if (!/\.xlsx$/iu.test(file.name)) throw new Error("請選擇 CYBERBIZ 匯出的 XLSX 報表。");
  if (!file.size || file.size > 25 * 1024 * 1024) throw new Error("請選擇非空白且不超過 25 MB 的報表。");
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  if (kind === "shop") {
    const sheets = new Map(SHOP_STATEMENT_SHEETS.map((name) => {
      if (!workbook.Sheets[name]) throw new Error(`對帳表裡找不到工作表「${name}」，請下載「對帳單」，不是「訂單明細」。`);
      const sheet = readSheet(workbook.Sheets[name]);
      return [name, { cells: new Map(sheet.cells), maxRow: sheet.maxRow }] as const;
    }));
    const report = parseShopCells(sheets);
    if (!isShopStatementPeriod(report.period)) throw new Error("官網對帳單必須是 1–15 日或 16 日至月底的單一期報表。");
    const summary = [...sheets.values()][0]!;
    return { sheet: { cells: [...summary.cells], maxRow: summary.maxRow }, preview: { kind: "shop", ...report, coverageStart: report.period.start, coverageEnd: report.period.end } };
  }
  const sheet = readSheet(workbook.Sheets[workbook.SheetNames[0] ?? ""]);
  return { sheet, preview: parseReportUpload({ cells: new Map(sheet.cells), maxRow: sheet.maxRow }, kind) };
}
