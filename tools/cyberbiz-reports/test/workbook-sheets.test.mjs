import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readNamedSheets, readSheet, readZipEntries, writeZipEntries } from "../payout/parser.mjs";
import { addPayoutColumns } from "../payout/columns.mjs";
import { loadConfig } from "../lib/common.mjs";
import { finishDownloadedReport } from "../lib/finish-report.mjs";

const range = { start: "2026-07-01", end: "2026-07-31" };
const store = { name: "測試店", scopeId: "cyberbiz:store:test", driveFolderUrl: "https://drive.google.com/drive/folders/test" };
const metadata = [
  ["xl/workbook.xml", '<workbook><sheets><sheet name="本次預覽" r:id="rId2"/><sheet name="舊資料" r:id="rId1"/></sheets></workbook>'],
  ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
];

function worksheet(rows) {
  const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return `<worksheet><sheetData>${rows.map((values, row) => `<row r="${row + 1}">${values.map((value, column) => {
    const ref = `${String.fromCharCode(65 + column)}${row + 1}`;
    return typeof value === "number" ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`;
  }).join("")}</row>`).join("")}</sheetData></worksheet>`;
}

const title = `日期: ${range.start} 00:00:00 ~ ${range.end} 23:59:59`;
const sales = (amount) => worksheet([[title], ["SKU", "商品名稱", "銷售數量", "退回數量", "淨銷售數量", "售額總計"], ["SOAP", "香皂", 1, 0, 1, amount], ["總計", "", 1, 0, 1, amount]]);
const payout = (amount) => worksheet([[title], ["關帳時間", "入庫金額", "零用金變化", "收入類型", "收入金額", "POS機", "操作人員"], ["2026-07-02 12:00:00", 0, 0, "現金", amount, "POS1", "人員"]]);

async function withWorkbook(entries, run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-sheet-order-"));
  const filePath = path.join(directory, "report.xlsx");
  try {
    await writeZipEntries(filePath, new Map(entries.map(([name, value]) => [name, Buffer.from(value)])));
    return await run(filePath);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("依工作簿順序讀 sheet2，銷售實際匯入的金額與第一張預覽一致", async () => {
  await withWorkbook([...metadata, ["xl/worksheets/sheet1.xml", sales(100)], ["xl/worksheets/sheet2.xml", sales(900)]], async (filePath) => {
    const sheet = await readSheet(filePath);
    assert.equal(sheet.sheetKey, "xl/worksheets/sheet2.xml");
    assert.equal(sheet.cells.get("F3"), 900);
    const result = { steps: {}, done: false };
    let amount;
    await finishDownloadedReport({ kind: "sales", filePath, store, range, config: {}, env: { CYBERBIZ_REPORT_INGEST_TOKEN: "test" }, result }, {
      accessToken: async () => "token", uploadXlsx: async () => ({ id: "file", webViewLink: "https://drive.google.com/file/d/file/view" }),
      ingestCyberbizReport: async (value) => { amount = value.rows[0].salesAmount; return { rowCount: 1 }; }, log: () => {},
    });
    assert.equal(amount, 900);
    assert.equal(result.done, true);
  });
});

test("出金欄位與 H/K 陣列公式只寫入工作簿第一張表，不改 sheet1 的原有內容", async () => {
  const original = payout(100);
  await withWorkbook([...metadata, ["xl/worksheets/sheet1.xml", original], ["xl/worksheets/sheet2.xml", payout(900)]], async (filePath) => {
    await addPayoutColumns(filePath, await loadConfig());
    const entries = await readZipEntries(filePath);
    assert.equal(entries.get("xl/worksheets/sheet1.xml").toString(), original);
    const chosen = entries.get("xl/worksheets/sheet2.xml").toString();
    assert.match(chosen, /<f t="array" ref="H3:H1000">/);
    assert.match(chosen, /<f t="array" ref="K3:L1000">/);
    assert.equal((await readSheet(filePath)).cells.get("H2"), "公司POS");
  });
});

test("既有官網 named-sheet 與自動讀檔不套用手動入口列數上限", async () => {
  const large = '<worksheet><sheetData><row r="10003"><c r="A10003" t="inlineStr"><is><t>尾列資料</t></is></c></row></sheetData></worksheet>';
  await withWorkbook([...metadata, ["xl/worksheets/sheet1.xml", sales(100)], ["xl/worksheets/sheet2.xml", large]], async (filePath) => {
    assert.equal((await readSheet(filePath)).maxRow, 10003);
    assert.equal((await readNamedSheets(filePath, ["本次預覽"])).get("本次預覽").cells.get("A10003"), "尾列資料");
    await assert.rejects(readSheet(filePath, { maxRows: 10_002 }), /10002/);
  });
});

test("工作簿指定不存在的第一張表時拒絕處理，不改讀其他有效表", async () => {
  await withWorkbook([...metadata, ["xl/worksheets/sheet1.xml", sales(100)]], async (filePath) => {
    await assert.rejects(readSheet(filePath), /第一張工作表/);
  });
});
