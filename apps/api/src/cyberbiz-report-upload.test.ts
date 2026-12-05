import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { createDatabase, listCyberbizReportRuns, listReportRuns, recordCyberbizReportRun, syncSystemRoles, updateReportRun, upsertReportScope } from "@rueisiang/db";
import { reportPayoutDaily, reportRuns, rolePermissionGrants, roles, scopes, userRoleAssignments, users } from "@rueisiang/db/schema";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";
import { createTargetOnlyD1 } from "./local-d1/d1.js";
import { createLocalR2 } from "./local-d1/r2.js";

const SECRET = "upload-test-secret";
const SCOPE = "cyberbiz:store:upload-test";
const DRIVE = "https://drive.google.com/drive/folders/drive-test";
let d1: ReturnType<typeof createTargetOnlyD1>;
let cookie: string;
let directory: string;
let uploads: ReturnType<typeof createLocalR2>;
let env: Record<string, unknown>;
let payloads: Record<string, any>[];
let jobs: Map<string, unknown>;
let rejectSubmission: boolean;
const original = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
const db = () => createDatabase(d1 as never);

async function userCookie(id: string, roleId: string) {
  await db().insert(users).values({ id, email: `${id}@example.com`, status: "active" });
  await db().insert(userRoleAssignments).values({ userId: id, roleId });
  const token = await signSession(newSessionClaims({ id, email: `${id}@example.com`, name: "上傳測試", pictureUrl: "" }), SECRET);
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function form(overrides: Record<string, string | Blob> = {}) {
  const value = new FormData();
  value.set("scopeId", SCOPE);
  value.set("start", "2026-07-01");
  value.set("end", "2026-07-31");
  value.set("file", new File([original], "original.xlsx"));
  for (const [key, entry] of Object.entries(overrides)) value.set(key, entry);
  return value;
}

function request(kind: string, body?: FormData, auth = cookie) {
  return app.fetch(new Request(`https://platform.example.test/api/tools/reports/cyberbiz/upload/${kind}/${body === undefined ? "scopes" : "import"}`, {
    method: body === undefined ? "GET" : "POST", headers: { Cookie: auth }, ...(body ? { body } : {}),
  }), env as never);
}

beforeEach(async () => {
  d1 = createTargetOnlyD1();
  directory = await mkdtemp(path.join(os.tmpdir(), "cb-upload-api-"));
  uploads = createLocalR2(directory);
  payloads = [];
  jobs = new Map();
  rejectSubmission = false;
  const stub = { fetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      if (rejectSubmission) return Response.json({ error: "佇列已滿" }, { status: 503 });
      const payload = JSON.parse(init.body as string);
      payloads.push(payload);
      const job = { requestId: payload.requestId, status: "queued" };
      jobs.set(payload.requestId, job);
      return Response.json(job, { status: 202 });
    }
    const job = jobs.get(new URL(url).pathname.split("/").at(-1)!);
    return job ? Response.json(job) : Response.json({ error: "job_not_found" }, { status: 404 });
  }) };
  env = { DB: d1, AUTH_SESSION_SECRET: SECRET, UPLOADS: uploads, REPORT_RUNNER: { idFromName: () => "shared", get: () => stub },
    REPORT_RUNNER_TOKEN: "runner-secret", GOOGLE_REPORTS_OAUTH_CLIENT_ID: "client", GOOGLE_REPORTS_OAUTH_CLIENT_SECRET: "secret",
    GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN: "refresh", CYBERBIZ_REPORT_INGEST_TOKEN: "ingest-secret" };
  await syncSystemRoles(db());
  cookie = await userCookie("upload-manager", "role-manager");
  await upsertReportScope(db(), { id: SCOPE, name: "上傳測試店", scopeKind: "store", sourceType: "cyberbiz" });
  await db().update(scopes).set({ driveFolderUrl: DRIVE }).where(eq(scopes.id, SCOPE));
  await upsertReportScope(db(), { id: "cyberbiz:store:disabled-upload", name: "停用店", scopeKind: "store", sourceType: "cyberbiz", active: false });
  await upsertReportScope(db(), { id: "shopee:store:upload-test", name: "其他平台", scopeKind: "store", sourceType: "shopee" });
  await upsertReportScope(db(), { id: "cyberbiz:channel:shop-upload", name: "其他通路", scopeKind: "channel", sourceType: "cyberbiz" });
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function sourceKey(payload: Record<string, any>) {
  return `cyberbiz-upload/${payload.requestId}/${new URL(payload.sourceUrl).searchParams.get("token")}.xlsx`;
}

async function status(kind: string, requestId: string) {
  return app.fetch(new Request(`https://platform.example.test/api/tools/reports/cyberbiz/upload/${kind}/status?requestId=${requestId}`, { headers: { Cookie: cookie } }), env as never);
}

describe("CYBERBIZ 原始報表背景處理", () => {
  it("必須登入，且出金與銷售分別檢查執行權限", async () => {
    expect((await request("payout", undefined, "")).status).toBe(401);
    await db().insert(roles).values({ id: "upload-role", roleKey: "upload-only", name: "只可出金" });
    await db().insert(rolePermissionGrants).values({ roleId: "upload-role", permission: "tools:payout:run" });
    const auth = await userCookie("payout-only", "upload-role");
    expect((await request("payout", form(), auth)).status).toBe(202);
    expect((await request("sales", form(), auth)).status).toBe(403);
    expect((await request("sales", undefined, auth)).status).toBe(403);
    expect((await request("shop", undefined, auth)).status).toBe(403);
    expect((await request("shop", form(), auth)).status).toBe(403);
  });

  it("官網獨立檢查權限、固定通路與半月期間；門市權限不能代用", async () => {
    const shopId = "cyberbiz:channel:shop";
    await upsertReportScope(db(), { id: shopId, name: "官網", scopeKind: "channel", sourceType: "cyberbiz" });
    await db().update(scopes).set({ driveFolderUrl: DRIVE }).where(eq(scopes.id, shopId));
    await db().insert(roles).values({ id: "shop-upload-role", roleKey: "shop-upload", name: "只可官網" });
    await db().insert(rolePermissionGrants).values({ roleId: "shop-upload-role", permission: "tools:shop-report:run" });
    const auth = await userCookie("shop-only", "shop-upload-role");
    const shopForm = () => form({ scopeId: shopId, end: "2026-07-15" });
    expect((await request("shop", undefined, "")).status).toBe(401);
    expect((await request("sales", form(), auth)).status).toBe(403);
    expect((await request("payout", form(), auth)).status).toBe(403);
    expect(await (await request("shop", undefined, auth)).json()).toMatchObject({ scopes: [{ id: shopId }], latestRequestId: null });
    for (const body of [form({ end: "2026-07-15" }), form({ scopeId: "cyberbiz:channel:shop-upload", end: "2026-07-15" }), form({ scopeId: shopId }), form({ scopeId: shopId, end: "2026-07-14" })]) {
      expect((await request("shop", body, auth)).status).toBe(400);
    }
    env.CYBERBIZ_REPORT_INGEST_TOKEN = "";
    expect((await request("shop", shopForm(), auth)).status).toBe(503);
    env.CYBERBIZ_REPORT_INGEST_TOKEN = "ingest-secret";
    expect((await request("shop", shopForm(), auth)).status).toBe(202);
    const requestId = payloads[0]!.requestId as string;
    expect(payloads[0]).toMatchObject({ reportKind: "shop", start: "2026-07-01", end: "2026-07-15", store: { scopeId: shopId, driveFolderUrl: DRIVE } });
    expect(await listReportRuns(db(), { kinds: ["cyberbiz-shop"] })).toMatchObject([{ requestId, kind: "cyberbiz-shop" }]);
    expect(await (await request("shop", undefined, auth)).json()).toMatchObject({ latestRequestId: requestId });
    expect(await (await request("sales")).json()).toMatchObject({ latestRequestId: null });
    expect(await (await request("payout")).json()).toMatchObject({ latestRequestId: null });
    expect((await status("shop", requestId)).status).toBe(200);
    expect((await status("sales", requestId)).status).toBe(404);
    expect((await status("payout", requestId)).status).toBe(404);
    await db().update(scopes).set({ archivedAt: "2026-08-01 00:00:00" }).where(eq(scopes.id, shopId));
    expect((await request("shop", shopForm(), auth)).status).toBe(400);
    expect(await (await request("shop", undefined, auth)).json()).toMatchObject({ scopes: [] });
  });

  it.each(["payout", "sales"] as const)("舊 %s status 不可繞過官網權限，仍能讀自己的手動／自動工作與登入測試", async (kind) => {
    const shopId = "cyberbiz:channel:shop";
    await upsertReportScope(db(), { id: shopId, name: "官網", scopeKind: "channel", sourceType: "cyberbiz" });
    await db().update(scopes).set({ driveFolderUrl: DRIVE }).where(eq(scopes.id, shopId));
    await request("shop", form({ scopeId: shopId, end: "2026-07-15" }));
    const shopRequestId = payloads[0]!.requestId as string;
    const summary = `官網機密摘要 Drive：${DRIVE}`;
    jobs.set(shopRequestId, { requestId: shopRequestId, kind: "cyberbiz-upload", status: "succeeded", result: { reportMarkdown: summary } });
    await db().insert(roles).values({ id: "pos-only", roleKey: "pos-only", name: "僅限門市" });
    await db().insert(rolePermissionGrants).values({ roleId: "pos-only", permission: kind === "payout" ? "tools:payout:run" : "tools:cyberbiz-sales:run" });
    const auth = await userCookie("pos-reader", "pos-only");
    const posStatus = (requestId: string) => app.fetch(new Request(`https://platform.example.test/api/tools/${kind === "sales" ? "cyberbiz-sales" : "payout"}/status?requestId=${requestId}`, { headers: { Cookie: auth } }), env as never);
    const blocked = await posStatus(shopRequestId);
    expect(blocked.status).toBe(404);
    expect(await blocked.text()).not.toContain(summary);
    expect((await app.fetch(new Request(`https://platform.example.test/api/tools/reports/cyberbiz/upload/shop/status?requestId=${shopRequestId}`, { headers: { Cookie: auth } }), env as never)).status).toBe(403);

    await request(kind, form(), auth);
    const ownId = payloads[1]!.requestId as string;
    jobs.set(ownId, { requestId: ownId, kind: "cyberbiz-upload", status: "succeeded", result: { reportMarkdown: "自己的門市摘要" } });
    expect(await (await posStatus(ownId)).json()).toMatchObject({ runs: [{ reportMarkdown: "自己的門市摘要" }] });
    const autoId = "cf-automatic-1234567890";
    await recordCyberbizReportRun(db(), { requestId: autoId, reportKind: kind, periodKind: "month", stores: ["上傳測試店"], scopeIds: [SCOPE], startDate: "2026-07-01", endDate: "2026-07-31", actor: { id: "pos-reader", email: "pos-reader@example.com" } });
    jobs.set(autoId, { requestId: autoId, kind: `cyberbiz-${kind}`, status: "queued" });
    expect((await posStatus(autoId)).status).toBe(200);

    const unknownId = "cf-unknown-1234567890";
    jobs.set(unknownId, { requestId: unknownId, kind: "cyberbiz-upload", status: "succeeded", result: { reportMarkdown: summary } });
    expect((await posStatus(unknownId)).status).toBe(404);
    const probeId = "cf-probe-1234567890";
    jobs.set(probeId, { requestId: probeId, kind: "cyberbiz-login-probe", status: "succeeded", result: { probeOutcome: "signed_in", probeSummary: "登入測試成功" } });
    expect(await (await posStatus(probeId)).json()).toMatchObject({ runs: [{ reportMarkdown: "登入測試成功" }] });
  });

  it("只提供啟用的 CYBERBIZ 實體店，拒絕錯誤與封存店別", async () => {
    expect(await (await request("payout")).json()).toMatchObject({ scopes: [{ id: SCOPE, name: "上傳測試店" }], configured: true, latestRequestId: null });
    for (const scopeId of ["missing", "cyberbiz:store:disabled-upload", "shopee:store:upload-test", "cyberbiz:channel:shop-upload"]) {
      expect((await request("payout", form({ scopeId }))).status).toBe(400);
    }
    await db().update(scopes).set({ archivedAt: "2026-08-01 00:00:00" }).where(eq(scopes.id, SCOPE));
    expect((await request("payout", form())).status).toBe(400);
    expect(await db().select().from(reportRuns)).toHaveLength(0);
  });

  it("保存真正的 XLSX、依 DB 決定 Drive 位置；只排隊，不在 API 先寫 D1", async () => {
    const response = await request("payout", form({ driveFolderUrl: "https://attacker.example/" }));
    expect(response.status).toBe(202);
    const { requestId } = await response.json() as { requestId: string };
    expect(payloads[0]).toMatchObject({ kind: "cyberbiz-upload", reportKind: "payout", start: "2026-07-01", end: "2026-07-31", store: { scopeId: SCOPE, driveFolderUrl: DRIVE } });
    const saved = await uploads.get(sourceKey(payloads[0]!));
    expect(new Uint8Array(await saved!.arrayBuffer())).toEqual(original);
    expect(await db().select().from(reportPayoutDaily)).toHaveLength(0);
    expect(await listCyberbizReportRuns(db(), "payout")).toEqual([]);
    expect(await listReportRuns(db())).toMatchObject([{ requestId, actorEmail: "upload-manager@example.com", status: "queued" }]);
    expect(await (await request("payout")).json()).toMatchObject({ latestRequestId: requestId });
  });

  it("沒有 Drive 或必要憑證時不退回只匯入平台；無效檔案與日期不排隊", async () => {
    const invalid: Record<string, string | Blob>[] = [{ file: new File([], "empty.xlsx") }, { file: new File(["bad"], "wrong.csv") }, { start: "2026-07-32" }];
    for (const override of invalid) {
      expect((await request("payout", form(override))).status).toBe(400);
    }
    env.GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN = "";
    expect((await request("payout", form())).status).toBe(503);
    env.GOOGLE_REPORTS_DRIVE_REFRESH_TOKEN = "refresh";
    env.CYBERBIZ_REPORT_INGEST_TOKEN = "";
    expect((await request("payout", form())).status).toBe(503);
    expect((await request("sales", form({ start: "2026-07-02" }))).status).toBe(202);
    await db().update(scopes).set({ driveFolderUrl: "" }).where(eq(scopes.id, SCOPE));
    expect((await request("payout", form())).status).toBe(400);
  });

  it("Runner 失敗會留下失敗紀錄並清掉暫存原檔", async () => {
    rejectSubmission = true;
    const remove = vi.spyOn(uploads, "delete");
    expect((await request("payout", form())).status).toBe(502);
    expect(remove).toHaveBeenCalledOnce();
    expect(await db().select().from(reportRuns)).toMatchObject([{ status: "failed", lastError: "佇列已滿" }]);
  });

  it("source capability 必須正確且未過期，原始檔可由 Runner 清理", async () => {
    await request("payout", form());
    const payload = payloads[0]!;
    const get = () => app.fetch(new Request(payload.sourceUrl), env as never);
    expect((await app.fetch(new Request(payload.sourceUrl.replace(/token=.*/, "token=wrong")), env as never)).status).toBe(404);
    const source = await get();
    expect(source.status).toBe(200);
    expect(source.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await source.arrayBuffer())).toEqual(original);
    await uploads.put(sourceKey(payload), original, { customMetadata: { expiresAt: "1" } });
    expect((await get()).status).toBe(410);
    expect(await uploads.get(sourceKey(payload))).toBeNull();
    const cleaned = await app.fetch(new Request(payload.sourceUrl.replace("/source/", "/cleanup/"), { method: "POST" }), env as never);
    expect(cleaned.status).toBe(200);
  });

  it("狀態可在重開頁後恢復，也可在 Runner 歷史清除後讀持久化摘要", async () => {
    await request("sales", form());
    const requestId = payloads[0]!.requestId as string;
    jobs.set(requestId, { requestId, status: "failed", error: "未對應 SKU", result: { stores: [{ store: "上傳測試店", steps: { upload: "ok", ingest: "partial" }, sheetUrl: DRIVE, skippedSkus: ["UNKNOWN"] }] } });
    expect(await (await status("sales", requestId)).json()).toMatchObject({ runs: [{ conclusion: "failure", error: "未對應 SKU" }], result: { stores: [{ skippedSkus: ["UNKNOWN"] }] } });
    expect((await status("payout", requestId)).status).toBe(404);
    await updateReportRun(db(), { requestId, status: "succeeded", reportMarkdown: `Drive：${DRIVE}` });
    jobs.delete(requestId);
    expect(await (await status("sales", requestId)).json()).toMatchObject({ runs: [{ conclusion: "success", reportMarkdown: `Drive：${DRIVE}` }] });
    await recordCyberbizReportRun(db(), { requestId: "regular-automatic-request", reportKind: "sales", periodKind: "month", stores: ["上傳測試店"], scopeIds: [SCOPE], startDate: "2026-07-01", endDate: "2026-07-31", actor: { id: "upload-manager", email: "upload-manager@example.com" } });
    expect(await (await request("sales")).json()).toMatchObject({ latestRequestId: requestId });
  });
});
