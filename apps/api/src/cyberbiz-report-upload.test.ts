import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { createDatabase, createReportManualPayout, insertReportSalesMonthly, listCyberbizReportRuns, listReportRuns, queryReportPayout, syncCyberbizProducts, syncSystemRoles, upsertReportScope } from "@rueisiang/db";
import { reportIngestIssues, reportItemSalesMonthly, reportPayoutDaily, reportRuns, rolePermissionGrants, roles, scopes, userRoleAssignments, users } from "@rueisiang/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import { createTargetOnlyD1 } from "./local-d1/d1.js";

const SECRET = "upload-test-secret";
const SCOPE = "cyberbiz:store:upload-test";
let d1: ReturnType<typeof createTargetOnlyD1>;
let cookie: string;
const db = () => createDatabase(d1 as never);

async function userCookie(id: string, roleId: string) {
  await db().insert(users).values({ id, email: `${id}@example.com`, status: "active" });
  await db().insert(userRoleAssignments).values({ userId: id, roleId });
  const token = await signSession(newSessionClaims({ id, email: `${id}@example.com`, name: "上傳測試", pictureUrl: "" }), SECRET);
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function request(kind: string, body?: unknown, auth = cookie) {
  return app.fetch(new Request(`https://platform.example.test/api/tools/reports/cyberbiz/upload/${kind}/${body === undefined ? "scopes" : "import"}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Cookie: auth, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { DB: d1, AUTH_SESSION_SECRET: SECRET } as never);
}

function sheet(cells: Record<string, string | number>, maxRow: number) {
  return { scopeId: SCOPE, sourceFileName: "manual.xlsx", cells: Object.entries(cells), maxRow };
}

function payout() {
  return sheet({
    A1: "日期: 2026-07-01 00:00:00 +0800 ~ 2026-07-31 23:59:59 +0800",
    A2: "關帳時間", E2: "收入金額",
    A3: "2026-07-02 12:00:00", E3: 100,
    A4: "2026-07-02 18:00:00", E4: 200,
    A5: "2026-07-03 18:00:00", E5: -50,
  }, 5);
}

function sales(sku = "SOAP-001", amount = 300) {
  return sheet({
    A1: "日期: 2026-07-01 00:00:00 +0800 ~ 2026-07-31 23:59:59 +0800",
    A2: "SKU", B2: "商品名稱", C2: "類別", D2: "銷售數量", E2: "退回數量", F2: "淨銷售數量", G2: "售額總計",
    A3: sku, B3: "來源商品名稱", C3: "來源分類", D3: 4, E3: 1, F3: 3, G3: amount,
    A4: "總計", D4: 4, E4: 1, F4: 3, G4: amount,
  }, 4);
}

beforeEach(async () => {
  d1 = createTargetOnlyD1();
  await syncSystemRoles(db());
  cookie = await userCookie("upload-manager", "role-manager");
  await upsertReportScope(db(), { id: SCOPE, name: "上傳測試店", scopeKind: "store", sourceType: "cyberbiz" });
  await upsertReportScope(db(), { id: "cyberbiz:store:disabled-upload", name: "停用店", scopeKind: "store", sourceType: "cyberbiz", active: false });
  await upsertReportScope(db(), { id: "shopee:store:upload-test", name: "其他平台", scopeKind: "store", sourceType: "shopee" });
  await upsertReportScope(db(), { id: "cyberbiz:channel:shop-upload", name: "官網", scopeKind: "channel", sourceType: "cyberbiz" });
  await syncCyberbizProducts(db(), [
    { sku: "SOAP-001", productId: "soap-p", variantId: "soap-v", productName: "平台香皂" },
    { sku: "NET-001", productId: "net-p", variantId: "net-v", productName: "平台起泡網" },
  ]);
});

describe("CYBERBIZ 手動報表上傳", () => {
  it("必須登入，且出金與銷售分別檢查執行權限", async () => {
    expect((await request("payout", undefined, "")).status).toBe(401);
    await db().insert(roles).values({ id: "upload-payout-role", roleKey: "upload-payout-only", name: "只可出金" });
    await db().insert(rolePermissionGrants).values({ roleId: "upload-payout-role", permission: "tools:payout:run" });
    const payoutCookie = await userCookie("payout-only", "upload-payout-role");
    expect((await request("payout", undefined, payoutCookie)).status).toBe(200);
    expect((await request("payout", payout(), payoutCookie)).status).toBe(201);
    expect((await request("sales", undefined, payoutCookie)).status).toBe(403);
    expect((await request("sales", sales(), payoutCookie)).status).toBe(403);
    await db().insert(roles).values({ id: "upload-sales-role", roleKey: "upload-sales-only", name: "只可銷售" });
    await db().insert(rolePermissionGrants).values({ roleId: "upload-sales-role", permission: "tools:cyberbiz-sales:run" });
    const salesCookie = await userCookie("sales-only", "upload-sales-role");
    expect((await request("sales", undefined, salesCookie)).status).toBe(200);
    expect((await request("sales", sales(), salesCookie)).status).toBe(201);
    expect((await request("payout", payout(), salesCookie)).status).toBe(403);
  });

  it("只提供啟用中的 CYBERBIZ 實體店，拒絕跨平台、官網、停用及封存店別", async () => {
    expect(await (await request("payout")).json()).toEqual({ scopes: [{ id: SCOPE, name: "上傳測試店" }] });
    for (const scopeId of ["missing", "cyberbiz:store:disabled-upload", "shopee:store:upload-test", "cyberbiz:channel:shop-upload"]) {
      expect((await request("payout", { ...payout(), scopeId })).status).toBe(400);
    }
    await db().update(scopes).set({ archivedAt: "2026-08-01 00:00:00" }).where(eq(scopes.id, SCOPE));
    expect((await request("payout", payout())).status).toBe(400);
    expect(await db().select().from(reportRuns)).toHaveLength(0);
  });

  it("出金按日更新而非累加，並保留人工覆寫；手動紀錄不影響自動 runner 追蹤", async () => {
    await createReportManualPayout(db(), { scopeId: SCOPE, businessDate: "2026-07-02", payoutAmount: 999, actor: { id: "upload-manager", email: "upload-manager@example.com" } });
    for (let run = 0; run < 2; run += 1) {
      const response = await request("payout", payout());
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ kind: "payout", scopeId: SCOPE, rowCount: 2 });
    }
    const imported = await db().select().from(reportPayoutDaily).where(eq(reportPayoutDaily.recordOrigin, "imported"));
    expect(imported.map(({ businessDate, payoutAmount }) => ({ businessDate, payoutAmount }))).toEqual([
      { businessDate: "2026-07-02", payoutAmount: 300 }, { businessDate: "2026-07-03", payoutAmount: -50 },
    ]);
    const effective = await queryReportPayout(db(), { scopeType: "store", scopeId: SCOPE, range: { period: "2026-07", startDate: "2026-07-01", endDate: "2026-07-31" } });
    expect(effective?.totals.payoutAmount).toBe(949);
    expect(await listCyberbizReportRuns(db(), "payout")).toEqual([]);
    const runs = await listReportRuns(db(), { kinds: ["cyberbiz-payout"] });
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ actorEmail: "upload-manager@example.com", status: "succeeded", scopeNames: ["上傳測試店"] });
  });

  it("整月銷售沿用 SKU 對應並取代舊月報，重傳不累加", async () => {
    await insertReportSalesMonthly(db(), [{ scopeId: SCOPE, reportMonth: "2026-07", sku: "NET-001", grossQuantity: 5, netQuantity: 5, salesAmount: 500 }]);
    for (let run = 0; run < 2; run += 1) {
      const response = await request("sales", sales());
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ rowCount: 1, skippedSkus: [], salesTotals: { grossQuantity: 4, returnQuantity: 1, netQuantity: 3, salesAmount: 300 } });
    }
    const rows = await db().select().from(reportItemSalesMonthly);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scopeId: SCOPE, reportMonth: "2026-07", grossQuantity: 4, netQuantity: 3, salesAmount: 300 });
    expect(await listCyberbizReportRuns(db(), "sales")).toEqual([]);
  });

  it("未對應 SKU 明確回報並留下待處理紀錄", async () => {
    const response = await request("sales", sales("UNKNOWN-SKU"));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ rowCount: 0, skippedSkus: ["UNKNOWN-SKU"] });
    expect(await db().select().from(reportItemSalesMonthly)).toHaveLength(0);
    expect(await db().select().from(reportIngestIssues)).toMatchObject([{ externalKey: "UNKNOWN-SKU", issueType: "unmapped" }]);
  });

  it("不採信前端預覽：拒絕部分月份、跨月、錯誤總計、缺 SKU 與不安全金額", async () => {
    const original = sales();
    const changed = (key: string, value: string | number) => ({ ...original, cells: original.cells.map(([k, v]) => [k, k === key ? value : v]) });
    for (const input of [
      changed("A1", "日期: 2026-07-02 00:00:00 ~ 2026-07-31 23:59:59"),
      changed("A1", "日期: 2026-07-01 00:00:00 ~ 2026-08-31 23:59:59"),
      changed("G4", 301), changed("A3", ""), changed("G3", 1.5),
      { ...original, maxRow: 100_000 }, { ...original, sourceFileName: "wrong.csv" },
      { ...original, cells: [...original.cells, ["A3", "DUPLICATE"]] },
    ]) expect((await request("sales", input)).status).toBe(400);
    expect(await db().select().from(reportRuns)).toHaveLength(0);
    expect(await db().select().from(reportItemSalesMonthly)).toHaveLength(0);
  });
});
