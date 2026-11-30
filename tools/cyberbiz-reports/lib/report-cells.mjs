// Node driver 與平台上傳共用欄位規則；檔案／ZIP 的讀取留在各自環境。
const REQUIRED_HEADERS = ["SKU", "商品名稱", "銷售數量", "退回數量", "淨銷售數量", "售額總計"];

function text(value) {
  return value == null ? "" : String(value).trim();
}

function number(value, label) {
  if (value == null || text(value) === "") return 0;
  const parsed = Number(text(value).replace(/,/g, "").replace(/%$/, ""));
  if (!Number.isFinite(parsed)) throw new Error(`${label} 不是有效數字：${text(value)}`);
  return parsed;
}

export function reportDateRange(value) {
  const match = /(\d{4}-\d{2}-\d{2})\s+[^~]+~\s+(\d{4}-\d{2}-\d{2})/.exec(text(value));
  if (!match) throw new Error(`找不到報表的日期區間：${text(value) || "空白"}`);
  const [, start, end] = match;
  for (const date of [start, end]) {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new Error(`報表日期不正確：${date}`);
    }
  }
  if (start > end) throw new Error("報表日期起日不可晚於迄日。");
  return { start, end };
}

export function isWholeReportMonth(range) {
  if (range.start.slice(0, 7) !== range.end.slice(0, 7) || !range.start.endsWith("-01")) return false;
  const [year, month] = range.end.slice(0, 7).split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return range.end === `${range.end.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`;
}

function findColumn(columns, name, required = true) {
  const index = columns.indexOf(name);
  if (index < 0 && required) throw new Error(`銷售總表缺少欄位：${name}`);
  return index;
}

function cell(cells, column, row) {
  return column < 0 ? undefined : cells.get(`${String.fromCharCode(65 + column)}${row}`);
}

function assertRowTotals(rows, skippedRows, totals, field, label) {
  const actual = rows.reduce((sum, row) => sum + row[field], 0);
  const skipped = skippedRows.reduce((sum, row) => sum + row[field], 0);
  if (Math.round((actual + skipped) * 100) !== Math.round(totals[field] * 100)) {
    throw new Error(`銷售總表 ${label} 合計不一致：明細 ${actual}、總計 ${totals[field]}`);
  }
}

export function parseSalesCells({ cells, maxRow }, {
  scopeType = "store", scopeId, scopeName = "", reportMonth, start, end,
  allowEmpty = false, parserVersion = "cyberbiz-sales-v1", filename = "",
} = {}) {
  if (!scopeId || !/^[A-Za-z0-9._:-]{1,100}$/.test(scopeId)) throw new Error("scopeId 必須是安全的識別碼。");
  if (scopeType !== "store" && scopeType !== "company") throw new Error("scopeType 必須是 store 或 company。");
  const range = reportDateRange(cells.get("A1"));
  const detectedMonth = range.start.slice(0, 7);
  if (start && end && (range.start !== start || range.end !== end)) {
    const error = new Error(`商品銷售總表日期區間 ${range.start} ~ ${range.end} 與指定區間 ${start} ~ ${end} 不一致。`);
    error.code = "RANGE_MISMATCH";
    throw error;
  }
  if (reportMonth && reportMonth !== detectedMonth) {
    const error = new Error(`檔案月份 ${detectedMonth} 與指定月份 ${reportMonth} 不一致。`);
    error.code = "RANGE_MISMATCH";
    throw error;
  }
  const columns = [];
  for (let column = 0; column < 26; column += 1) columns.push(text(cell(cells, column, 2)));
  for (const header of REQUIRED_HEADERS) findColumn(columns, header);
  const skuColumn = findColumn(columns, "SKU");
  const productColumn = findColumn(columns, "商品名稱");
  const categoryColumn = findColumn(columns, "類別", false);
  const fields = [
    ["grossQuantity", findColumn(columns, "銷售數量"), "銷售數量"],
    ["returnQuantity", findColumn(columns, "退回數量"), "退回數量"],
    ["netQuantity", findColumn(columns, "淨銷售數量"), "淨銷售數量"],
    ["salesAmount", findColumn(columns, "售額總計"), "售額"],
  ];
  let totalRow = -1;
  for (let row = 3; row <= maxRow; row += 1) {
    if (text(cells.get(`A${row}`)) === "總計") { totalRow = row; break; }
  }
  if (totalRow < 0) throw new Error("銷售總表缺少總計列。");
  const rows = [];
  const skippedRows = [];
  for (let row = 3; row < totalRow; row += 1) {
    const sku = text(cell(cells, skuColumn, row));
    const quantities = Object.fromEntries(fields.map(([field, column, label]) => [field, number(cell(cells, column, row), `第 ${row} 列${label}`)]));
    if (!sku) {
      if (Object.values(quantities).some((value) => value !== 0)) skippedRows.push({ row, reason: "missing_sku", ...quantities });
      continue;
    }
    rows.push({ sku, productName: text(cell(cells, productColumn, row)), category: text(cell(cells, categoryColumn, row)) || "未分類", ...quantities });
  }
  if (!rows.length && !allowEmpty) {
    const error = new Error("銷售總表沒有商品明細。");
    error.code = "EMPTY_REPORT";
    throw error;
  }
  const totals = Object.fromEntries(fields.map(([field, column, label]) => [field, number(cell(cells, column, totalRow), `總計${label}`)]));
  for (const [field, , label] of fields) assertRowTotals(rows, skippedRows, totals, field, label);
  return {
    schemaVersion: 1, kind: isWholeReportMonth(range) ? "cyberbiz_sales_monthly" : "cyberbiz_sales_interval",
    scopeType, scopeId, scopeName: scopeName || filename, reportMonth: detectedMonth,
    coverageStart: range.start, coverageEnd: range.end,
    granularity: isWholeReportMonth(range) ? "month" : "interval",
    rows, skippedRows, totals, source: { filename, parserVersion },
  };
}

export function parsePayoutCells({ cells, maxRow }, {
  scopeType = "store", scopeId, scopeName = "", start, end,
  parserVersion = "cyberbiz-payout-v1", firstDataRow = 3, filename = "",
} = {}) {
  const header = String(cells.get("A1") ?? "");
  if (!header.includes(start) || !header.includes(end)) {
    const error = new Error(`出金表的日期區間對不上（A1：${header || "空白"}）。`);
    error.code = "RANGE_MISMATCH";
    throw error;
  }
  if (String(cells.get("A2") ?? "") !== "關帳時間") {
    const error = new Error(`出金表第一欄不是關帳時間（A2：${cells.get("A2") ?? "空白"}）。`);
    error.code = "HEADER_MISMATCH";
    throw error;
  }
  if (!scopeId) throw new Error("出金表 normalized JSON 需要 scopeId。");
  if (!start || !end || start > end) throw new Error("出金表需要有效的 start 與 end。");
  const rows = [];
  for (let row = firstDataRow; row <= maxRow; row += 1) {
    const closeAt = String(cells.get(`A${row}`) ?? "").trim();
    if (!closeAt) continue;
    const date = closeAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end) {
      const error = new Error(`出金表第 ${row} 列日期不在指定區間：${closeAt}`);
      error.code = "RANGE_MISMATCH";
      throw error;
    }
    const rawAmount = cells.get(`E${row}`);
    const amount = typeof rawAmount === "number" ? rawAmount : Number(String(rawAmount ?? "").replace(/,/g, ""));
    if (!Number.isFinite(amount)) throw new Error(`出金表第 ${row} 列收入金額不是數字。`);
    rows.push({ date, closeAt, incomeAmount: amount });
  }
  if (!rows.length) throw new Error("出金表沒有任何資料列。");
  return {
    schemaVersion: 1, kind: "cyberbiz_payout_daily", scopeType, scopeId, scopeName,
    reportMonth: start.slice(0, 7), coverageStart: start, coverageEnd: end, granularity: "day", rows,
    totals: { incomeAmount: rows.reduce((total, item) => total + item.incomeAmount, 0), rowCount: rows.length },
    source: { filename, parserVersion },
  };
}

/** 手動上傳只有明確、完整的資料才寫入；避免半份月報覆蓋自動匯入的完整快照。 */
export function parseReportUpload(sheet, kind) {
  const range = reportDateRange(sheet.cells.get("A1"));
  const options = { ...range, scopeId: "upload", scopeName: "" };
  const coverage = { coverageStart: range.start, coverageEnd: range.end };
  const assertInteger = (value) => {
    if (!Number.isSafeInteger(value)) throw new Error("報表的數量、金額與加總必須是安全整數。");
    return value;
  };
  if (kind === "sales") {
    if (!isWholeReportMonth(range)) throw new Error("商品銷售報表必須是單一完整月份，請重新下載整月報表。");
    const report = parseSalesCells(sheet, options);
    if (report.skippedRows.length) throw new Error(`報表有 ${report.skippedRows.length} 列缺少 SKU，請補正後重新上傳。`);
    for (const row of [...report.rows, report.totals]) {
      for (const field of ["grossQuantity", "returnQuantity", "netQuantity", "salesAmount"]) assertInteger(row[field]);
    }
    return { kind, ...coverage, reportMonth: report.reportMonth, rows: report.rows, totals: report.totals };
  }
  if (kind !== "payout") throw new Error("請選擇出金或商品銷售報表。");
  if (text(sheet.cells.get("E2")) !== "收入金額") throw new Error("出金表缺少「收入金額」欄位。");
  for (let row = 3; row <= sheet.maxRow; row += 1) {
    if (text(sheet.cells.get(`A${row}`)) && !text(sheet.cells.get(`E${row}`))) {
      throw new Error(`出金表第 ${row} 列缺少收入金額。`);
    }
  }
  const report = parsePayoutCells(sheet, options);
  const amounts = new Map();
  for (const row of report.rows) {
    const parsed = new Date(`${row.date}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== row.date) throw new Error(`出金日期不正確：${row.date}`);
    amounts.set(row.date, assertInteger((amounts.get(row.date) ?? 0) + assertInteger(row.incomeAmount)));
  }
  const rows = [...amounts].sort(([a], [b]) => a.localeCompare(b)).map(([businessDate, payoutAmount]) => ({ businessDate, payoutAmount }));
  return { kind, ...coverage, rows, total: assertInteger(rows.reduce((sum, row) => sum + row.payoutAmount, 0)) };
}
