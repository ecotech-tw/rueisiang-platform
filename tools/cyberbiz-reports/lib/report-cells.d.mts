export interface ReportSheet {
  cells: ReadonlyMap<string, unknown>;
  maxRow: number;
}
export interface ReportSalesTotals {
  grossQuantity: number;
  returnQuantity: number;
  netQuantity: number;
  salesAmount: number;
}
export interface ReportSalesRow extends ReportSalesTotals {
  sku: string;
  productName: string;
  category: string;
}
export interface ReportCoverage {
  coverageStart: string;
  coverageEnd: string;
}
export interface SalesUploadPreview extends ReportCoverage {
  kind: "sales";
  reportMonth: string;
  rows: ReportSalesRow[];
  skippedRows: ({ row: number; reason: string } & ReportSalesTotals)[];
  totals: ReportSalesTotals;
}
export interface PayoutUploadPreview extends ReportCoverage {
  kind: "payout";
  rows: { businessDate: string; payoutAmount: number }[];
  total: number;
}
export type ReportUploadPreview = SalesUploadPreview | PayoutUploadPreview;
export function reportDateRange(value: unknown): { start: string; end: string };
export function isWholeReportMonth(range: { start: string; end: string }): boolean;
export function parseReportUpload(sheet: ReportSheet, kind: "sales" | "payout"): ReportUploadPreview;
