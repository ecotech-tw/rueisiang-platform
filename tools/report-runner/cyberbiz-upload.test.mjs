import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { processCyberbizUpload, validCyberbizUpload } from "./cyberbiz-upload.mjs";
import { finishDownloadedReport } from "../cyberbiz-reports/lib/finish-report.mjs";
import { readSheet, readZipEntries, writeZipEntries } from "../cyberbiz-reports/payout/parser.mjs";
import { loadConfig } from "../cyberbiz-reports/lib/common.mjs";

const payload = {
  kind: "cyberbiz-upload", reportKind: "payout", requestId: "cf-upload-1234567890-abcdef",
  start: "2026-07-01", end: "2026-07-31",
  sourceUrl: "https://platform.example.test/api/internal/cyberbiz-reports/source/cf-upload-1234567890-abcdef?token=source-token-1234567890",
  store: { scopeId: "cyberbiz:store:test", name: "測試店", driveFolderUrl: "https://drive.google.com/drive/folders/test", driveFolderName: "測試店" },
};
const env = { GOOGLE_REPORTS_OAUTH_CLIENT_ID: "client", GOOGLE_REPORTS_OAUTH_CLIENT_SECRET: "secret", GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN: "refresh", CYBERBIZ_REPORT_INGEST_TOKEN: "ingest" };

async function workbook(kind, { extraRow } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cb-upload-fixture-"));
  try {
    const rows = kind === "payout" ? [
      ["日期: 2026-07-01 00:00:00 ~ 2026-07-31 23:59:59"],
      ["關帳時間", "入庫金額", "零用金變化", "收入類型", "收入金額", "POS機", "操作人員"],
      ["2026-07-02 12:00:00", 0, 0, "現金", 300, "POS", "人員", "", 123, "保留備註"],
    ] : [
      ["日期: 2026-07-01 00:00:00 ~ 2026-07-31 23:59:59"],
      ["SKU", "商品名稱", "銷售數量", "退回數量", "淨銷售數量", "售額總計"],
      ["SOAP", "香皂", 2, 0, 2, 300], ["總計", "", 2, 0, 2, 300],
    ];
    const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const xml = `<worksheet><sheetData>${rows.map((values, row) => `<row r="${row + 1}">${values.map((value, column) => {
      const ref = `${String.fromCharCode(65 + column)}${row + 1}`;
      return typeof value === "number" ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`;
    }).join("")}</row>`).join("")}</sheetData></worksheet>`;
    const target = path.join(directory, "source.xlsx");
    await writeZipEntries(target, new Map([["xl/worksheets/sheet1.xml", Buffer.from(extraRow ? xml.replace("</sheetData>", `<row r="${extraRow}"><c r="A${extraRow}" t="inlineStr"><is><t>尾列資料</t></is></c></row></sheetData>`) : xml)], ["xl/styles.xml", Buffer.from("<styleSheet/>")]]));
    return await readFile(target);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("手動出金處理真正的 XLSX：共用欄位與陣列公式、保持人工欄位、驗算後才匯入", async () => {
  const bytes = await workbook("payout");
  const calls = [];
  let localPath;
  const job = {};
  await processCyberbizUpload(payload, job, {
    env, config: await loadConfig(),
    fetcher: async (url, init) => { calls.push(init?.method === "POST" ? "cleanup" : "source"); return new Response(init?.method === "POST" ? "" : bytes); },
    finish: async (input, io) => {
      localPath = input.filePath;
      return finishDownloadedReport(input, { ...io,
        accessToken: async () => "token", findByName: async () => null,
        uploadXlsx: async (_token, { filePath, name }) => {
          calls.push("upload");
          assert.equal(name, "[測試店]每日出金報表2026-07-01~2026-07-31.xlsx");
          const sheet = await readSheet(filePath);
          assert.equal(sheet.cells.get("H2"), "公司POS");
          assert.equal(sheet.cells.get("K2"), "人員業績");
          assert.equal(sheet.cells.get("I3"), 123);
          assert.equal(sheet.cells.get("J3"), "保留備註");
          const xml = (await readZipEntries(filePath)).get("xl/worksheets/sheet1.xml").toString();
          assert.match(xml, /<f t="array" ref="H3:H1000">/);
          assert.match(xml, /<f t="array" ref="K3:L1000">/);
          return { id: "file-id", webViewLink: "https://drive.google.com/file/d/file-id/view" };
        },
        verifyFormulaByTempCopy: async () => { calls.push("formula"); return { count: 2, sum: 300 }; },
        ingestCyberbizReport: async () => { calls.push("ingest"); return { rowCount: 1 }; },
      });
    },
  });
  assert.equal(job.status, "succeeded");
  assert.equal(job.result.payoutRows, 1);
  assert.match(job.result.reportMarkdown, /Drive：https:\/\/drive.google.com/);
  assert.deepEqual(calls, ["source", "upload", "formula", "ingest", "cleanup"]);
  await assert.rejects(readFile(localPath), { code: "ENOENT" });
});

test("銷售保存位元組完全相同的來源 XLSX，不轉格式也不補出金公式", async () => {
  const bytes = await workbook("sales");
  const job = {};
  await processCyberbizUpload({ ...payload, reportKind: "sales" }, job, {
    env, config: await loadConfig(), fetcher: async (_url, init) => new Response(init?.method === "POST" ? "" : bytes),
    finish: (input, io) => finishDownloadedReport(input, { ...io, accessToken: async () => "token", findByName: async () => null,
      uploadXlsx: async (_token, { filePath }) => { assert.deepEqual(await readFile(filePath), bytes); return { id: "file-id", webViewLink: "https://drive.google.com/file/d/file-id/view" }; },
      verifyFormulaByTempCopy: async () => { throw new Error("銷售不能呼叫公式驗算"); },
      ingestCyberbizReport: async () => ({ rowCount: 1 }),
    }),
  });
  assert.equal(job.status, "succeeded");
  assert.equal(job.result.salesRows, 1);
});

test("手動入口保留 10,000 筆資料上限，超限在上傳 Drive 前拒絕", async () => {
  const bytes = await workbook("sales", { extraRow: 10003 });
  const job = {};
  const calls = [];
  await processCyberbizUpload({ ...payload, reportKind: "sales" }, job, {
    env, config: await loadConfig(),
    fetcher: async (_url, init) => { calls.push(init?.method ?? "GET"); return new Response(init?.method === "POST" ? "" : bytes); },
  });
  assert.equal(job.status, "failed");
  assert.match(job.error, /10002/);
  assert.equal(job.result.stores[0].steps.verify, "fail");
  assert.deepEqual(calls, ["GET", "POST"]);
});

test("解析或公式失敗仍保留執行摘要並清理暫存，不會宣告成功", async () => {
  const calls = [];
  const job = {};
  await processCyberbizUpload(payload, job, { env,
    fetcher: async (_url, init) => { calls.push(init?.method ?? "GET"); return new Response("not a zip"); },
  });
  assert.equal(job.status, "failed");
  assert.match(job.error, /xlsx/);
  assert.deepEqual(calls, ["GET", "POST"]);
  assert.equal(job.result.stores[0].steps.verify, "fail");
});

test("憑證缺少時不讀來源、不做任何 Drive 寫入；登入與 Gmail 憑證不在必要條件", async () => {
  const calls = [];
  const job = {};
  await processCyberbizUpload(payload, job, { env: {}, fetcher: async (_url, init) => { calls.push(init?.method); return new Response(""); } });
  assert.equal(job.status, "failed");
  assert.deepEqual(calls, ["POST"]);
});

test("Runner 拒絕錯誤種類、日期與來源路徑", () => {
  assert.equal(validCyberbizUpload(payload), true);
  for (const patch of [{ reportKind: "shop" }, { start: "2026-07-32" }, { sourceUrl: "http://localhost/source" }, { sourceUrl: payload.sourceUrl.replace("/source/", "/other/") }]) {
    assert.equal(validCyberbizUpload({ ...payload, ...patch }), false);
  }
});
