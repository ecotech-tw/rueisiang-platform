import assert from "node:assert/strict";
import { test } from "node:test";
import { finishDownloadedReport } from "../lib/finish-report.mjs";

const range = { start: "2026-07-01", end: "2026-07-31" };
const config = { columns: [], firstDataRow: 3 };
const env = { CYBERBIZ_REPORT_INGEST_TOKEN: "token" };
const store = { name: "測試店", scopeId: "cyberbiz:store:test", driveFolderUrl: "https://drive.google.com/drive/folders/test-folder" };
function setup(kind = "payout", changes = {}) {
  const calls = [];
  const cells = new Map(Object.entries(kind === "payout" ? {
    A1: `日期: ${range.start} 00:00:00 ~ ${range.end} 23:59:59`, A2: "關帳時間", E2: "收入金額", A3: "2026-07-02 12:00:00", E3: 300,
  } : {
    A1: `日期: ${range.start} 00:00:00 ~ ${range.end} 23:59:59`, A2: "SKU", B2: "商品名稱", C2: "銷售數量", D2: "退回數量", E2: "淨銷售數量", F2: "售額總計",
    A3: "SOAP", B3: "香皂", C3: 4, D3: 1, E3: 3, F3: 300, A4: "總計", C4: 4, D4: 1, E4: 3, F4: 300,
  }));
  const io = {
    readSheet: async () => ({ cells, maxRow: kind === "payout" ? 3 : 4 }),
    addPayoutColumns: async () => { calls.push("columns"); return { headers: ["H", "I", "J", "K"] }; },
    accessToken: async () => "access",
    findByName: async () => null,
    uploadXlsx: async (_token, value) => { calls.push(["upload", value.name]); return { id: "drive-id", webViewLink: "https://drive.google.com/file/d/drive-id/view" }; },
    verifyFormulaByTempCopy: async () => { calls.push("formula"); return { count: 2, sum: 300 }; },
    ingestCyberbizReport: async (value) => { calls.push(["ingest", value]); return { rowCount: 1, skippedSkus: [] }; },
    log: () => undefined,
    ...changes,
  };
  const result = { kind, store: store.name, steps: {}, done: false };
  const input = { kind, filePath: "source.xlsx", store, range, config, env, result };
  return { calls, cells, result, input, io };
}

test("出金依序補公式、上傳 XLSX、驗算、最後匯入 D1", async () => {
  const t = setup();
  await finishDownloadedReport(t.input, t.io);
  assert.equal(t.calls[0], "columns");
  assert.deepEqual(t.calls[1], ["upload", "source.xlsx"]);
  assert.equal(t.calls[2], "formula");
  assert.equal(t.calls[3][0], "ingest");
  assert.deepEqual(t.calls[3][1].rows, [{ businessDate: "2026-07-02", payoutAmount: 300 }]);
  assert.equal(t.result.done, true);
});

test("來源小數保留供驗算，D1 逐列四捨五入而不是按日合計後取整", async () => {
  const t = setup("payout", { verifyFormulaByTempCopy: async () => ({ count: 2, sum: 200.8 }) });
  t.cells.set("E3", 100.4);
  t.cells.set("A4", "2026-07-02 18:00:00");
  t.cells.set("E4", 100.4);
  t.io.readSheet = async () => ({ cells: t.cells, maxRow: 4 });
  await finishDownloadedReport(t.input, t.io);
  assert.equal(t.result.total, 200.8);
  const imported = t.calls.find((call) => Array.isArray(call) && call[0] === "ingest")[1].rows;
  assert.deepEqual(imported, [{ businessDate: "2026-07-02", payoutAmount: 100 }, { businessDate: "2026-07-02", payoutAmount: 100 }]);
  const sales = setup("sales");
  for (const key of ["F3", "F4"]) sales.cells.set(key, 300.6);
  await finishDownloadedReport(sales.input, sales.io);
  assert.equal(sales.result.total.salesAmount, 300.6);
  assert.equal(sales.calls[1][1].rows[0].salesAmount, 301);
});

test("缺 SKU 的銷售即使 skip-upload 仍標示部分失敗", async () => {
  const t = setup("sales");
  t.cells.set("A3", "");
  await finishDownloadedReport({ ...t.input, skipUpload: true }, t.io);
  assert.equal(t.result.done, false);
  assert.equal(t.result.status, "partial");
  assert.equal(t.result.steps.upload, "skip");
  assert.deepEqual(t.calls, []);
});

test("公式錯誤或算不出正確總計不能匯入 D1，已上傳連結仍可供排錯", async () => {
  for (const check of [{ count: 0, sum: null }, { count: 2, sum: 301 }]) {
    const t = setup("payout", { verifyFormulaByTempCopy: async () => check });
    await assert.rejects(finishDownloadedReport(t.input, t.io), { code: "FORMULA_NOT_EVALUATED" });
    assert.ok(t.result.sheetUrl);
    assert.ok(!t.calls.some((call) => Array.isArray(call) && call[0] === "ingest"));
  }
});

test("Drive 失敗不能先匯入 D1；原檔區間不同不能上傳", async () => {
  const t = setup("payout", { uploadXlsx: async () => { throw new Error("Drive 失敗"); } });
  await assert.rejects(finishDownloadedReport(t.input, t.io), /Drive 失敗/);
  assert.ok(!t.calls.some((call) => Array.isArray(call) && call[0] === "ingest"));
  const wrong = setup();
  wrong.cells.set("A1", "日期: 2026-06-01 00:00:00 ~ 2026-06-30 23:59:59");
  await assert.rejects(finishDownloadedReport(wrong.input, wrong.io), { code: "RANGE_MISMATCH" });
  assert.deepEqual(wrong.calls, []);
});

test("同名整月報表另存版本、不覆寫；自訂區間同名檔跳過", async () => {
  const existing = { webViewLink: "https://drive.google.com/file/d/existing/view" };
  const month = setup("payout", { findByName: async () => existing });
  await finishDownloadedReport(month.input, month.io);
  assert.match(month.calls[1][1], /^source-v\d+\.xlsx$/);
  const custom = setup("payout", { findByName: async () => existing });
  custom.input.range = { start: "2026-07-02", end: "2026-07-20" };
  custom.cells.set("A1", "日期: 2026-07-02 00:00:00 ~ 2026-07-20 23:59:59");
  await finishDownloadedReport(custom.input, custom.io);
  assert.deepEqual(custom.calls, ["columns"]);
  assert.equal(custom.result.steps.ingest, "skip");
  assert.equal(custom.result.sheetUrl, existing.webViewLink);
});

test("自訂區間銷售照樣驗證並保存原始 XLSX，但不更新月資料", async () => {
  const t = setup("sales");
  t.input.range = { start: "2026-07-02", end: "2026-08-20" };
  t.cells.set("A1", "日期: 2026-07-02 00:00:00 ~ 2026-08-20 23:59:59");
  await finishDownloadedReport(t.input, t.io);
  assert.deepEqual(t.calls, [["upload", "source.xlsx"]]);
  assert.equal(t.result.steps.ingest, "skip");
});

test("缺 SKU、未對應 SKU 都保留原檔並標示 partial，不能假裝全部完成", async () => {
  const missing = setup("sales");
  missing.cells.set("A3", "");
  await finishDownloadedReport(missing.input, missing.io);
  assert.equal(missing.result.done, false);
  assert.match(missing.result.error.message, /缺少 SKU/);
  assert.ok(missing.result.sheetUrl);
  const unmapped = setup("sales", { ingestCyberbizReport: async () => ({ rowCount: 0, skippedSkus: ["SOAP"] }) });
  await finishDownloadedReport(unmapped.input, unmapped.io);
  assert.equal(unmapped.result.steps.ingest, "partial");
  assert.equal(unmapped.result.done, false);
});

test("空白整月銷售仍匯入空集合以清除舊月資料；skip-upload 不碰 Google 或 D1", async () => {
  const empty = setup("sales");
  for (const key of ["A3", "B3"]) empty.cells.set(key, "");
  for (const key of ["C3", "D3", "E3", "F3", "C4", "D4", "E4", "F4"]) empty.cells.set(key, 0);
  await finishDownloadedReport(empty.input, empty.io);
  assert.deepEqual(empty.calls[1][1].rows, []);
  const skip = setup();
  await finishDownloadedReport({ ...skip.input, skipUpload: true }, skip.io);
  assert.deepEqual(skip.calls, ["columns"]);
});
