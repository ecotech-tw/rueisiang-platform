import type { ReportSheet } from "./report-cells.mjs";

export const SHOP_STATEMENT_SHEETS: readonly string[];
export function isShopStatementPeriod(period: { start: string; end: string }): boolean;
export function shopStatementFilename(period: { start: string; end: string }): string;
export interface ShopStatement {
  period: { start: string; end: string; reportMonth: string };
  summary: Record<string, number>;
  revenueAmount: number;
  settlementAmount: number;
  dailyPayouts: { businessDate: string; payoutAmount: number }[];
  items: { sku: string; productName: string; category: string; quantity: number; grossAmount: number; discountAmount: number; salesAmount: number }[];
  charges: { sku: string; salesAmount: number }[];
}
export function parseShopCells(sheets: ReadonlyMap<string, ReportSheet>): ShopStatement;
