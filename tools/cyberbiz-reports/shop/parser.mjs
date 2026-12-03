import { readNamedSheets } from "../payout/parser.mjs";
import { parseShopCells, SHOP_STATEMENT_SHEETS } from "../lib/shop-cells.mjs";

export async function parseShopReport(filePath, { maxRows } = {}) {
  return parseShopCells(await readNamedSheets(filePath, SHOP_STATEMENT_SHEETS, { maxRows }));
}
