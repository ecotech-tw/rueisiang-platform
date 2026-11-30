import * as XLSX from "xlsx";
import { parseReportUpload, type ReportUploadPreview } from "../../../../../../tools/cyberbiz-reports/lib/report-cells.mjs";

export type { ReportUploadPreview };
export type CyberbizUploadKind = "payout" | "sales";
export interface CyberbizUploadSheet {
  cells: [string, string | number][];
  maxRow: number;
}
export interface ParsedCyberbizUpload {
  sheet: CyberbizUploadSheet;
  preview: ReportUploadPreview;
}

export async function parseCyberbizUpload(file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }, kind: CyberbizUploadKind): Promise<ParsedCyberbizUpload> {
  if (!/\.xlsx$/iu.test(file.name)) throw new Error("請選擇 CYBERBIZ 匯出的 XLSX 報表。");
  if (!file.size || file.size > 25 * 1024 * 1024) throw new Error("請選擇非空白且不超過 25 MB 的報表。");
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const worksheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
  if (!worksheet || !worksheet["!ref"]) throw new Error("報表沒有工作表或資料。");
  const maxRow = XLSX.utils.decode_range(worksheet["!ref"]).e.r + 1;
  if (maxRow > 10_002) throw new Error("報表最多支援 10,000 列資料。");
  const cells: CyberbizUploadSheet["cells"] = [];
  for (const [key, cell] of Object.entries(worksheet)) {
    if (!/^[A-Z][1-9]\d*$/u.test(key)) continue;
    if ((cell as XLSX.CellObject).t === "e") throw new Error(`報表 ${key} 含有 Excel 錯誤，請修正後重新上傳。`);
    const value: unknown = (cell as XLSX.CellObject).v;
    if (typeof value === "string" || typeof value === "number") cells.push([key, value]);
  }
  const sheet = { cells, maxRow };
  return { sheet, preview: parseReportUpload({ cells: new Map(cells), maxRow }, kind) };
}
