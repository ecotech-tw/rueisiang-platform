import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { processCyberbizUpload, validCyberbizUpload } from "./cyberbiz-upload.mjs";
import { finishShopReport } from "../cyberbiz-reports/lib/finish-shop-report.mjs";
import { ingestShopStatement } from "../cyberbiz-reports/lib/shop-statement.mjs";
import { writeZipEntries } from "../cyberbiz-reports/payout/parser.mjs";
import { parseShopReport } from "../cyberbiz-reports/shop/parser.mjs";
import { shopFixtureRows } from "../cyberbiz-reports/test/shop-fixture.mjs";
import { isShopStatementPeriod } from "../cyberbiz-reports/lib/shop-cells.mjs";

const payload = {
  kind: "cyberbiz-upload", reportKind: "shop", requestId: "cf-upload-1234567890-abcdef",
  start: "2026-07-01", end: "2026-07-15",
  sourceUrl: "https://platform.example.test/api/internal/cyberbiz-reports/source/cf-upload-1234567890-abcdef?token=source-token-1234567890",
  store: { scopeId: "cyberbiz:channel:shop", name: "官網", driveFolderUrl: "https://drive.google.com/drive/folders/shop", driveFolderName: "官網" },
};
const env = { GOOGLE_REPORTS_OAUTH_CLIENT_ID: "client", GOOGLE_REPORTS_OAUTH_CLIENT_SECRET: "secret", GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN: "refresh", CYBERBIZ_REPORT_INGEST_TOKEN: "ingest" };

async function fixture(change = () => {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "shop-upload-fixture-"));
  try {
    const sheets = shopFixtureRows();
    change(sheets);
    const entries = new Map();
    const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const names = [...sheets.keys()];
    entries.set("xl/workbook.xml", `<workbook xmlns:r="x"><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
    entries.set("xl/_rels/workbook.xml.rels", `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`);
    for (const [i, rows] of [...sheets.values()].entries()) {
      entries.set(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${rows.map((values, row) => `<row r="${row + 1}">${values.map((value, column) => {
        const ref = `${String.fromCharCode(65 + column)}${row + 1}`;
        return typeof value === "number" ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`;
      }).join("")}</row>`).join("")}</sheetData></worksheet>`);
    }
    const target = path.join(directory, "source.xlsx");
    await writeZipEntries(target, entries);
    return await readFile(target);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function run(bytes, { patch = {}, failIngest = false, driverEnv = env } = {}) {
  const calls = [];
  const job = {};
  let localPath;
  await processCyberbizUpload({ ...payload, ...patch }, job, {
    env: driverEnv, config: {},
    fetcher: async (_url, init) => { calls.push(init?.method === "POST" ? "cleanup" : "source"); return new Response(init?.method === "POST" ? "" : bytes); },
    finish: (input, io) => {
      localPath = input.filePath;
      return finishShopReport(input, { ...io, accessToken: async () => "token",
        uploadXlsx: async (_token, { filePath, name }) => {
          calls.push("upload");
          assert.equal(name, "官網對帳單 2026-07-01 ~ 2026-07-15.xlsx");
          assert.deepEqual(await readFile(filePath), bytes);
          return { id: "shop-file", webViewLink: "https://drive.google.com/file/d/shop-file/view" };
        },
        ingestShopStatement: (input) => ingestShopStatement(input, async (url, init) => {
          calls.push("ingest");
          assert.match(url, /\/shop-statement$/);
          const body = JSON.parse(init.body);
          assert.equal(body.scopeId, "cyberbiz:channel:shop");
          assert.equal(body.settlementAmount, 800);
          assert.equal(body.rows.reduce((total, row) => total + row.salesAmount, 0), 900);
          assert.deepEqual(body.dailyRows, [{ businessDate: "2026-07-01", payoutAmount: 900 }, { businessDate: "2026-07-15", payoutAmount: -100 }]);
          return failIngest ? Response.json({ error: "匯入失敗" }, { status: 500 }) : Response.json({ result: { scopeId: body.scopeId, itemCount: 2, dailyPayoutCount: 2 } });
        }),
      });
    },
  });
  if (localPath) await assert.rejects(readFile(localPath), { code: "ENOENT" });
  return { job, calls };
}

test("官網保存四張工作表原始位元組，沿用官網匯入 API、不套用 POS 公式", async () => {
  const { job, calls } = await run(await fixture());
  assert.equal(job.status, "succeeded");
  assert.equal(job.result.salesRows, 2);
  assert.equal(job.result.payoutRows, 2);
  assert.deepEqual(calls, ["source", "upload", "ingest", "cleanup"]);
  assert.match(job.result.reportMarkdown, /不會重複累加/);
});

test("官網缺表、驗算失敗與預覽期間不符都在 Drive 寫入前拒絕並清理", async () => {
  for (const change of [
    (sheets) => sheets.delete("訂單明細"),
    (sheets) => { sheets.get("對帳總表")[10][2] = 801; },
    (sheets) => { sheets.get("訂單明細")[10002] = ["超限"]; },
  ]) {
    const { job, calls } = await run(await fixture(change));
    assert.equal(job.status, "failed");
    assert.deepEqual(calls, ["source", "cleanup"]);
    assert.equal(job.result.stores[0].steps.verify, "fail");
  }
  const { job, calls } = await run(await fixture(), { patch: { start: "2026-07-16", end: "2026-07-31" } });
  assert.equal(job.status, "failed");
  assert.deepEqual(calls, ["source", "cleanup"]);
});

test("官網 D1 匯入失敗保留 Drive 連結、回報失敗，缺 token 連來源都不讀", async () => {
  const { job, calls } = await run(await fixture(), { failIngest: true });
  assert.equal(job.status, "failed");
  assert.equal(job.result.stores[0].steps.ingest, "fail");
  assert.match(job.result.reportMarkdown, /Drive：https:\/\/drive.google.com/);
  assert.deepEqual(calls, ["source", "upload", "ingest", "cleanup"]);
  const missing = await run(await fixture(), { driverEnv: { ...env, CYBERBIZ_REPORT_INGEST_TOKEN: "" } });
  assert.equal(missing.job.status, "failed");
  assert.deepEqual(missing.calls, ["cleanup"]);
});

test("半月守門含閏年月底與固定官網 scope；不允許完整月假裝半月", () => {
  assert.equal(validCyberbizUpload(payload), true);
  for (const period of [{ start: "2028-02-16", end: "2028-02-29" }, { start: "2026-02-16", end: "2026-02-28" }]) assert.equal(isShopStatementPeriod(period), true);
  for (const patch of [{ end: "2026-07-31" }, { end: "2026-07-14" }, { store: { ...payload.store, scopeId: "cyberbiz:store:test" } }]) assert.equal(validCyberbizUpload({ ...payload, ...patch }), false);
});

test("只有手動官網入口設列數上限，自動下載仍保留原有可讀範圍", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "shop-unlimited-"));
  try {
    const target = path.join(directory, "source.xlsx");
    await writeFile(target, await fixture((sheets) => { sheets.get("訂單明細")[10002] = ["", "尾端格式欄位"]; }));
    assert.equal((await parseShopReport(target)).revenueAmount, 900);
    await assert.rejects(parseShopReport(target, { maxRows: 10002 }), /10002/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
