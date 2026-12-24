import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { calculateHrPayroll, createDatabase, syncSystemRoles, type HrPayrollRunResult } from "@rueisiang/db";
import type { HrOffboardingBonusEstimate, HrOffboardingBonusSnapshot } from "@rueisiang/db/hr-offboarding-bonus-fields";
import { hrBonusPolicies, hrBonusPolicyMembers, hrBonusPolicyVersions, hrBonusPolicyVersionScopes, hrCompensationVersions, hrScheduleEntries, hrScheduleVersions, hrShiftTemplates, hrShiftVersions, scopes, userPermissionGrants, userRoleAssignments, users } from "@rueisiang/db/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as offboardingModule from "../../../packages/db/src/hr-offboarding.js";
import app from "./index.js";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";

const SECRET = "offboarding-bonus-test-secret-test-secret";
const SHOP = "test:store:a", OTHER = "test:store:b";
let d1: LocalD1, employmentId: string, otherEmploymentId: string;
let cookies: Record<string, string>, serial: number;
const db = () => createDatabase(d1 as never);
function request(path: string, method = "GET", payload?: unknown, actor = "admin") {
  return app.fetch(new Request(`https://test.local/api${path}`, { method, headers: { "Content-Type": "application/json", Cookie: cookies[actor] ?? "" }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }), { DB: d1, AUTH_SESSION_SECRET: SECRET, GOOGLE_OAUTH_CLIENT_ID: "test", GOOGLE_OAUTH_CLIENT_SECRET: "test" } as never);
}
const path = () => `/hr/employments/${employmentId}/offboarding`;
async function estimate(lastDay = "2026-04-15") {
  const response = await request(`${path()}/bonus-estimate`, "POST", { lastDay });
  expect(response.status, await response.clone().text()).toBe(200);
  return response.json() as Promise<HrOffboardingBonusEstimate>;
}
async function policy(kind: "team_performance" | "individual_performance" = "team_performance", period: "current_month" | "previous_month" = "previous_month", scopeIds = [SHOP], guaranteeMinor = 0) {
  const id = `policy-${++serial}`, versionId = `version-${serial}`, memberId = `member-${serial}`;
  await db().insert(hrBonusPolicies).values({ id, name: `測試績效 ${serial}`, createdBy: "admin" });
  await db().insert(hrBonusPolicyVersions).values({ id: versionId, policyId: id, versionNumber: 1, scopeId: scopeIds[0]!, performanceKind: "scheduled_daily", revenueKind: "sales_amount", bonusKind: kind, performancePeriod: period, ratePpm: 100_000, guaranteeMinor, validFrom: "2026-01-01", createdBy: "admin" });
  await db().insert(hrBonusPolicyVersionScopes).values(scopeIds.map((scopeId) => ({ policyVersionId: versionId, scopeId, createdBy: "admin" })));
  await db().insert(hrBonusPolicyMembers).values({ id: memberId, policyVersionId: versionId, employmentId, validFrom: "2026-01-01", weightUnits: 1, createdBy: "admin" });
  return { id, versionId, memberId };
}
function payout(date: string, amount: number, scopeId = SHOP) {
  d1.sqlite.prepare("INSERT INTO report_payout_daily (scope_id,business_date,record_origin,payout_amount,updated_by_email) VALUES (?,?,'manual',?,'admin@example.test') ON CONFLICT(scope_id,business_date,record_origin) DO UPDATE SET payout_amount=excluded.payout_amount").run(scopeId, date, amount);
}
function completeMarch(scopeIds = [SHOP], amount = 30_000) {
  for (const scopeId of scopeIds) for (let day = 1; day <= 31; day++) payout(`2026-03-${String(day).padStart(2, "0")}`, day === 1 ? amount : 0, scopeId);
}
async function schedule(month: string, dates: string[], status: "published" | "draft" = "published", number = 1) {
  const id = `schedule-${++serial}`;
  const [year, m] = month.split("-").map(Number);
  const end = new Date(Date.UTC(year!, m!, 1)).toISOString().slice(0, 10);
  await db().insert(hrScheduleVersions).values({ id, periodStart: `${month}-01`, periodEnd: end, versionNumber: number, status });
  if (dates.length) await db().insert(hrScheduleEntries).values(dates.map((date, index) => ({ id: `${id}-${index}`, scheduleVersionId: id, employmentId, scopeId: SHOP, shiftVersionId: "shift-version", workDate: date, startsAt: `${date} 01:00:00`, endsAt: `${date} 10:00:00`, createdBy: "admin" })));
  return id;
}
function plan(value: HrOffboardingBonusEstimate, patch: Record<string, unknown> = {}) {
  return { lastDay: value.lastDay, reason: "resignation", note: "個人生涯規劃", revision: 1, annualLeaveMonthlyWageMinor: 3_600_000, bonusMinor: value.calculatedMinor, bonusCalculation: { mode: "auto", sourceHash: value.sourceHash }, severanceMinor: 0, severanceCalculation: { regime: "new", mode: "auto", entitled: false }, noticePayMinor: 0, calculationBasis: "已核對政策、來源出金與待補發項目", deferredBonusNote: "", deferredBonusDueOn: null, reviewed: true, ...patch };
}
async function offboard(value: HrOffboardingBonusEstimate, patch: Record<string, unknown> = {}) {
  const response = await request(path(), "POST", plan(value, patch));
  expect(response.status, await response.clone().text()).toBe(201);
}
async function calculate(month?: string) {
  const response = month ? await request("/hr/payroll/calculate", "POST", { periodKey: month, employeeUserIds: ["employee"], workerIds: [] }) : await request(`${path()}/calculate`, "POST", { payDate: "2026-04-15" });
  expect(response.status, await response.clone().text()).toBe(month ? 200 : 201);
  return (await response.json() as { run: HrPayrollRunResult }).run;
}
async function approve(runId: string) {
  return request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: employmentId }] });
}
function afterReadiness(mutation: () => void) {
  const original = offboardingModule.assertHrOffboardingsReady;
  const mutate = vi.fn(mutation);
  vi.spyOn(offboardingModule, "assertHrOffboardingsReady").mockImplementation(async (...args) => {
    await original(...args);
    if (!mutate.mock.calls.length) mutate();
  });
  return mutate;
}
function saved() {
  const row = d1.sqlite.prepare("SELECT bonus_calculation_json FROM hr_offboardings WHERE employment_id=?").get(employmentId) as { bonus_calculation_json: string };
  return JSON.parse(row.bonus_calculation_json) as HrOffboardingBonusSnapshot;
}
async function nextVersion(versionId: string, performancePeriod: string) {
  const response = await request(`/hr/bonus/policies/${versionId}`, "PATCH", { name: "同一政策改為前月計發", scopeId: SHOP, bonusKind: "team_performance", performancePeriod, ratePpm: 100_000, guaranteeMinor: 0, validFrom: "2026-04-01" });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json() as { policyVersionId: string }).policyVersionId;
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-04-16T04:00:00Z"));
  d1 = createTargetOnlyD1(); serial = 0; cookies = {};
  await syncSystemRoles(db());
  for (const id of ["admin", "employee", "viewer", "other"]) {
    await db().insert(users).values({ id, email: `${id}@example.test`, displayName: id, status: "active" });
    cookies[id] = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id, email: `${id}@example.test`, name: id, pictureUrl: "" }), SECRET))}`;
  }
  await db().insert(userRoleAssignments).values({ userId: "admin", roleId: "role-admin" });
  await db().insert(userPermissionGrants).values(["hr:employee:read", "hr:payroll:read"].map((permission) => ({ userId: "viewer", permission })));
  for (const id of ["employee", "other"]) {
    const response = await request("/hr/employees", "POST", { userId: id, legalName: id === "employee" ? "離職員工" : "分母成員", employeeNumber: id, position: "職員", serviceStartOn: "2026-01-01" });
    expect(response.status).toBe(201);
    const result = await response.json() as { employmentId: string };
    if (id === "employee") employmentId = result.employmentId; else otherEmploymentId = result.employmentId;
  }
  await db().insert(hrCompensationVersions).values({ id: "salary", employmentId, versionNumber: 1, validFrom: "2026-01-01", payBasis: "monthly", baseAmountMinor: 3_600_000, createdBy: "admin" });
  await db().insert(scopes).values([SHOP, OTHER].map((id) => ({ id, sourceType: "test", scopeKind: "store" as const, name: id, normalizedName: id })));
  await db().insert(hrShiftTemplates).values({ id: "shift", code: "test", name: "測試班", createdBy: "admin" });
  await db().insert(hrShiftVersions).values({ id: "shift-version", shiftTemplateId: "shift", versionNumber: 1, startSecond: 32400, endSecond: 64800, createdBy: "admin" });
});
afterEach(() => { vi.restoreAllMocks(); d1.sqlite.close(); vi.useRealTimers(); });

describe("離職獎金試算、稽核與同來源防重發", () => {
  it("前月績效沿用每櫃保底、比例與全體權重，出金以元轉分且最後四捨五入", async () => {
    const p = await policy("team_performance", "previous_month", [SHOP, OTHER], 1_000_000);
    await db().insert(hrBonusPolicyMembers).values({ id: "other-member", policyVersionId: p.versionId, employmentId: otherEmploymentId, validFrom: "2026-01-01", weightUnits: 3, createdBy: "admin" });
    completeMarch([SHOP, OTHER]); payout("2026-03-01", 5000, OTHER);
    const value = await estimate();
    expect(value).toMatchObject({ calculatedMinor: 50_000, automaticMinor: 50_000, deferredCount: 0 });
    expect(value.items[0]).toMatchObject({ sourceMonth: "2026-03", sourceStart: "2026-03-01", sourceEnd: "2026-04-01", revenueMinor: 3_500_000, weightedTotal: 4, weightUnits: 1, status: "calculated" });
    expect(value.items[0]!.formulaDetail).toContain("Σ各櫃點");
    await offboard(value);
    expect(saved()).toMatchObject({ finalMinor: 50_000, mode: "auto", sourceHash: value.sourceHash, items: [expect.objectContaining({ covered: true })] });
    const run = await calculate();
    const lines = run.employees[0]!.lines;
    expect(lines.filter((line) => /^bonus_\d/.test(line.lineKey))).toHaveLength(0);
    expect(lines.find((line) => line.lineKey === "offboarding_bonus")).toMatchObject({ amountMinor: 50_000, explanation: { bonusCalculation: { automaticMinor: 50_000 } } });
    expect((await approve(run.runId)).status).toBe(200);
    const detail = await (await request(path())).json() as { checks: Array<{ key: string; count: number }> };
    expect(detail.checks.find((check) => check.key === "bonus_source")?.count).toBe(0);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_bonus_sources").get()).toEqual({ n: 1 });
  });

  it("四十項政策逐項保存不可變依據，不超過單行長度限制且不重複計入總額", async () => {
    for (let index = 0; index < 40; index++) await policy();
    completeMarch(); const value = await estimate(); expect(JSON.stringify(value).length).toBeGreaterThan(20_000);
    await offboard(value); const run = await calculate();
    const employee = run.employees[0]!;
    expect(employee.netMinor).toBe(1_800_000 + 40 * 300_000);
    const sources = employee.lines.filter((line) => line.lineKey.startsWith("offboarding_bonus_source_"));
    expect(sources).toHaveLength(40);
    expect(sources.every((line) => line.amountMinor === 0 && JSON.stringify(line.explanation).length <= 20_000)).toBe(true);
    expect(sources.map((line) => line.explanation.bonusSource)).toEqual(expect.arrayContaining(value.items.map((item) => ({ ...item, covered: true }))));
    expect((await approve(run.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_bonus_sources").get()).toEqual({ n: 40 });
    expect(saved().items).toHaveLength(40);
  });

  it("升級前未帶獎金快照的離職試算，新增 nullable 欄位不影響原核定", async () => {
    await offboard(await estimate());
    d1.sqlite.prepare("UPDATE hr_offboardings SET bonus_calculation_json=NULL WHERE employment_id=?").run(employmentId);
    const run = await calculate();
    const row = d1.sqlite.prepare("SELECT source_snapshot_json FROM hr_payroll_runs WHERE id=?").get(run.runId) as { source_snapshot_json: string };
    const old = JSON.parse(row.source_snapshot_json) as { offboardings: Array<Record<string, unknown>> };
    expect(old.offboardings[0]!.bonusCalculationJson).toBeNull(); delete old.offboardings[0]!.bonusCalculationJson;
    d1.sqlite.prepare("UPDATE hr_payroll_runs SET engine_version='hr-payroll-demo-v12', source_snapshot_json=? WHERE id=?").run(JSON.stringify(old), run.runId);
    expect((await approve(run.runId)).status).toBe(200);
  });

  it("舊 nullable 案件補上實際獎金快照仍使舊試算失效，不過度正規化來源", async () => {
    await offboard(await estimate()); const original = JSON.stringify(saved());
    d1.sqlite.prepare("UPDATE hr_offboardings SET bonus_calculation_json=NULL WHERE employment_id=?").run(employmentId);
    const run = await calculate();
    d1.sqlite.prepare("UPDATE hr_offboardings SET bonus_calculation_json=? WHERE employment_id=?").run(original, employmentId);
    expect((await approve(run.runId)).status).toBe(409);
  });

  it.each([
    { departure: true, kind: "employee" }, { departure: true, kind: "run" },
    { departure: false, kind: "employee" }, { departure: false, kind: "run" },
  ])("readiness 通過後的出金變更仍拒絕核定（離職 $departure／$kind）", async ({ departure, kind }) => {
    await policy(); completeMarch();
    if (departure) await offboard(await estimate());
    const run = await calculate("2026-04");
    expect(run.employees[0]!.lines.find((line) => line.lineKey === (departure ? "offboarding_bonus" : "bonus_1"))?.amountMinor).toBe(300_000);
    const changed = afterReadiness(() => payout("2026-03-01", 40_000));
    const response = kind === "employee" ? await approve(run.runId) : await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {});
    expect(changed).toHaveBeenCalledOnce();
    expect(response.status, await response.clone().text()).toBe(409);
    expect((await estimate()).calculatedMinor).toBe(400_000);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_closed_employees").get()).toEqual({ n: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_annual_leave_ledger WHERE entry_kind='settlement'").get()).toEqual({ n: 0 });
  });

  it.each(["preparing", "persisting"])("離職薪資 %s 期間來源變更，不保存過期金額或半成品", async (phaseToChange) => {
    await policy(); completeMarch(); await offboard(await estimate());
    let changed = false;
    await expect(calculateHrPayroll(db(), { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [], payDate: "2026-04-15", requestId: `bonus-race-${phaseToChange}` }, { id: "admin", email: "admin@example.test" }, {
      onProgress: ({ phase }) => { if (!changed && phase === phaseToChange) { changed = true; payout("2026-03-01", 40_000); } },
    })).rejects.toMatchObject({ status: 409 });
    expect(changed).toBe(true);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_runs").get()).toEqual({ n: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payslips").get()).toEqual({ n: 0 });
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
  });

  it.each(["employee", "run"])("readiness 後的無關當月出金仍不阻擋前月離職獎金核定（%s）", async (kind) => {
    await policy(); completeMarch(); const value = await estimate(); await offboard(value); const run = await calculate();
    const changed = afterReadiness(() => payout("2026-04-16", 99_999));
    const response = kind === "employee" ? await approve(run.runId) : await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {});
    expect(changed).toHaveBeenCalledOnce(); expect(response.status, await response.clone().text()).toBe(200);
    expect((await estimate()).sourceHash).toBe(value.sourceHash);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_closed_employees").get()).toEqual({ n: 1 });
  });

  it("僅採前月團體績效時，不把無關當月出金當成最後薪資來源變更", async () => {
    await policy(); completeMarch(); const value = await estimate(); await offboard(value); const run = await calculate();
    payout("2026-04-16", 99_999);
    expect((await estimate()).sourceHash).toBe(value.sourceHash);
    expect((await approve(run.runId)).status).toBe(200);
  });

  it("來源期間結束後即使原資料未改，資格由待補發轉可計算仍要求重新覆核", async () => {
    await policy("team_performance", "current_month");
    for (let day = 1; day <= 30; day++) payout(`2026-04-${String(day).padStart(2, "0")}`, day === 1 ? 30_000 : 0);
    const original = await estimate(); expect(original.automaticMinor).toBeNull();
    await offboard(original, { deferredBonusNote: "四月團體績效財務王員待月結", deferredBonusDueOn: "2026-05-10" });
    vi.setSystemTime(new Date("2026-05-01T04:00:00Z"));
    cookies.admin = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "admin", email: "admin@example.test", name: "admin", pictureUrl: "" }), SECRET))}`;
    const current = await estimate(); expect(current.automaticMinor).toBe(300_000); expect(current.sourceHash).not.toBe(original.sourceHash);
    expect((await request(`${path()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
  });

  it("個人當月只計本人政策櫃點及離職日以前的已發布排班，含最後一天、不含次日", async () => {
    await policy("individual_performance", "current_month", [SHOP], 500_000);
    await schedule("2026-04", ["2026-04-01", "2026-04-15", "2026-04-16"]);
    payout("2026-04-01", 3000); payout("2026-04-15", 4000); payout("2026-04-16", 999_999);
    const value = await estimate();
    expect(value).toMatchObject({ automaticMinor: 20_000, deferredCount: 0 });
    expect(value.items[0]).toMatchObject({ revenueMinor: 700_000, scheduledDays: 2, sourceEnd: "2026-04-16" });
    await offboard(value);
    expect((await calculate()).employees[0]!.lines.find((line) => line.lineKey === "offboarding_bonus")?.amountMinor).toBe(20_000);
  });

  it("前月個人績效使用前月已發布排班，不拿離職月份班表替代", async () => {
    await policy("individual_performance"); await schedule("2026-03", ["2026-03-05"]); await schedule("2026-04", ["2026-04-05"]);
    payout("2026-03-05", 1234); payout("2026-04-05", 99_999);
    const value = await estimate();
    expect(value.items[0]).toMatchObject({ scheduledDays: 1, automaticMinor: 12_300, sourceMonth: "2026-03" });
  });

  it("整月團體績效尚未結束則保留未知，不能把本期目前業績當成最終金額", async () => {
    await policy("team_performance", "current_month"); payout("2026-04-01", 50_000);
    const value = await estimate();
    expect(value).toMatchObject({ automaticMinor: null, calculatedMinor: 0, deferredCount: 1 });
    expect(value.items[0]).toMatchObject({ automaticMinor: null, status: "deferred", covered: false });
    expect((await request(path(), "POST", plan(value))).status).toBe(400);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
    await offboard(value, { deferredBonusNote: "四月團體獎金待月結，財務王員負責", deferredBonusDueOn: "2026-05-10" });
    const run = await calculate(); expect((await approve(run.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_bonus_sources").get()).toEqual({ n: 0 });
    const paid = await request(`${path()}/payment`, "POST", { runId: run.runId, paidOn: "2026-04-15", paymentReference: "BANK-001", revision: 1 });
    expect(paid.status, await paid.clone().text()).toBe(200);
    expect((await (await request(path())).json() as { departure: { deferredBonusNote: string } }).departure.deferredBonusNote).toContain("王員");
  });

  it.each(["少一日", "少一櫃", "匯入失敗"])("前月出金%s不冒充完整績效，也不能以無備註的舊客戶端零元核定", async (scenario) => {
    await policy("team_performance", "previous_month", [SHOP, OTHER]); completeMarch([SHOP, OTHER]);
    if (scenario === "少一日") d1.sqlite.prepare("DELETE FROM report_payout_daily WHERE business_date='2026-03-31'").run();
    if (scenario === "少一櫃") d1.sqlite.prepare("DELETE FROM report_payout_daily WHERE scope_id=? AND business_date='2026-03-02'").run(OTHER);
    if (scenario === "匯入失敗") {
      d1.sqlite.prepare("INSERT INTO report_runs (id,request_id,source_type,imports_payout,period_kind,start_date,end_date,status,actor_email) VALUES ('failed','failed','test',1,'month','2026-03-01','2026-03-31','failed','admin@example.test')").run();
      d1.sqlite.prepare("UPDATE report_payout_daily SET record_origin='imported',report_run_id='failed',updated_by_email='' WHERE scope_id=? AND business_date='2026-03-02'").run(OTHER);
    }
    const value = await estimate(); expect(value.automaticMinor).toBeNull(); expect(value.items[0]!.automaticMinor).toBeNull();
    expect((await request(path(), "POST", plan(value, { bonusCalculation: undefined }))).status).toBe(400);
  });

  it.each(["缺班表", "只有草稿", "較新未發布版本"])("個人績效%s不得自動視為零；已發布空班表則可確認為零", async (scenario) => {
    await policy("individual_performance");
    if (scenario === "只有草稿") await schedule("2026-03", [], "draft");
    if (scenario === "較新未發布版本") { await schedule("2026-03", []); await schedule("2026-03", [], "draft", 2); }
    const value = await estimate(); expect(value.automaticMinor).toBeNull(); expect(value.items[0]!.reason).toContain("班表");
  });

  it("已發布空班表與明確零出金，分別可辨識為已知零而非缺資料", async () => {
    await policy("individual_performance"); await schedule("2026-03", []);
    expect((await estimate()).automaticMinor).toBe(0);
    await policy(); completeMarch([SHOP], 0);
    const value = await estimate(); expect(value.automaticMinor).toBe(0); expect(value.deferredCount).toBe(0);
    await offboard(value); const run = await calculate(); expect((await approve(run.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_bonus_sources").get()).toEqual({ n: 2 });
  });

  it("已可計算小計與未知團體項目分開保存，不把總額資料不足改成零", async () => {
    await policy(); completeMarch(); await policy("team_performance", "current_month");
    const value = await estimate(); expect(value).toMatchObject({ automaticMinor: null, calculatedMinor: 300_000, deferredCount: 1 });
    await offboard(value, { deferredBonusNote: "四月團體績效待核算，財務王員", deferredBonusDueOn: "2026-05-10" });
    expect(saved()).toMatchObject({ finalMinor: 300_000, automaticMinor: null, items: [expect.objectContaining({ covered: true }), expect.objectContaining({ covered: false })] });
  });

  it("人工調整保留原試算、核定金額與原因；不得省略原因", async () => {
    await policy(); completeMarch(); const value = await estimate();
    const manual = { mode: "manual", sourceHash: value.sourceHash, adjustmentReason: "經勞資協議以完整外部明細調整" };
    expect((await request(path(), "POST", plan(value, { bonusMinor: 310_000, bonusCalculation: { ...manual, adjustmentReason: "" } }))).status).toBe(400);
    await offboard(value, { bonusMinor: 310_000, bonusCalculation: manual });
    expect(saved()).toMatchObject({ automaticMinor: 300_000, calculatedMinor: 300_000, finalMinor: 310_000, adjustmentReason: manual.adjustmentReason });
    const event = d1.sqlite.prepare("SELECT payload_json FROM activity_events WHERE event_type='employee_offboarded'").get() as { payload_json: string };
    expect(JSON.parse(event.payload_json)).toMatchObject({ bonus: { automaticMinor: 300_000, finalMinor: 310_000 } });
  });

  it("外部明細人工完整核定未知項目須明確聲明，保留未知原試算及零元來源紀錄", async () => {
    await policy("team_performance", "current_month"); const value = await estimate();
    const manual = { mode: "manual", sourceHash: value.sourceHash, adjustmentReason: "財務外部明細確認未達保底，本次零元完整核定" };
    expect((await request(path(), "POST", plan(value, { bonusCalculation: manual }))).status).toBe(400);
    await offboard(value, { bonusCalculation: { ...manual, resolveDeferred: true } });
    expect(saved()).toMatchObject({ automaticMinor: null, finalMinor: 0, resolveDeferred: true, items: [expect.objectContaining({ status: "manual", automaticMinor: null, covered: true })] });
    const run = await calculate(); expect((await approve(run.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT source_month FROM hr_payroll_bonus_sources").get()).toEqual({ source_month: "2026-04" });
  });

  it.each(["出金", "其他成員權重", "政策比例", "成員起訖"])("%s變更後拒絕舊預覽，不先停用帳號", async (scenario) => {
    const p = await policy(); completeMarch();
    await db().insert(hrBonusPolicyMembers).values({ id: "other-member", policyVersionId: p.versionId, employmentId: otherEmploymentId, validFrom: "2026-01-01", weightUnits: 1, createdBy: "admin" });
    const value = await estimate();
    if (scenario === "出金") payout("2026-03-01", 31_000);
    if (scenario === "其他成員權重") d1.sqlite.prepare("UPDATE hr_bonus_policy_members SET weight_units=3 WHERE id='other-member'").run();
    if (scenario === "政策比例") d1.sqlite.prepare("UPDATE hr_bonus_policy_versions SET rate_ppm=200000 WHERE id=?").run(p.versionId);
    if (scenario === "成員起訖") d1.sqlite.prepare("UPDATE hr_bonus_policy_members SET valid_to='2026-04-10' WHERE id=?").run(p.memberId);
    expect((await request(path(), "POST", plan(value))).status).toBe(409);
    expect((await estimate()).sourceHash).not.toBe(value.sourceHash);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
  });

  it("來源變更阻擋專用／一般計算及整批／逐筆核定，重新覆核才放行", async () => {
    await policy(); completeMarch(); await offboard(await estimate()); const run = await calculate(); payout("2026-03-01", 31_000);
    for (const [route, payload] of [[`${path()}/calculate`, { payDate: "2026-04-15" }], ["/hr/payroll/calculate", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] }], [`/hr/payroll/runs/${run.runId}/close`, {}]] as const) expect((await request(route, "POST", payload)).status).toBe(409);
    expect((await approve(run.runId)).status).toBe(409);
    const detail = await (await request(path())).json() as { checks: Array<{ key: string; count: number; blocking: boolean }> };
    expect(detail.checks).toContainEqual(expect.objectContaining({ key: "bonus_source", count: 1, blocking: true }));
    const current = await estimate(); const update = await request(path(), "PATCH", plan(current)); expect(update.status, await update.clone().text()).toBe(200);
    expect((await approve(run.runId)).status).toBe(409);
    expect((await request(`/hr/payroll/runs/${run.runId}`, "DELETE")).status).toBe(200);
    const fresh = await calculate(); expect((await approve(fresh.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
  });

  it("伺服器不採信竄改的自動金額，非法試算參數及權限亦由後端拒絕", async () => {
    await policy(); completeMarch(); const value = await estimate();
    expect((await request(path(), "POST", plan(value, { bonusMinor: value.calculatedMinor + 1 }))).status).toBe(409);
    expect((await request(path(), "POST", plan(value, { bonusCalculation: { mode: "auto", sourceHash: "forged" } }))).status).toBe(400);
    expect((await request(`${path()}/bonus-estimate`, "POST", { lastDay: "2026-02-30" })).status).toBe(400);
    expect((await request(`${path()}/bonus-estimate`, "POST", { lastDay: "2026-04-15" }, "viewer")).status).toBe(403);
    expect((await request(`${path()}/bonus-estimate`, "POST", { lastDay: "2026-04-15" }, "anonymous")).status).toBe(401);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_offboardings").get()).toEqual({ n: 0 });
  });

  it("月中政策／成員變更不疊用整月公式，保留人工確認", async () => {
    const p = await policy(); completeMarch(); d1.sqlite.prepare("UPDATE hr_bonus_policy_members SET valid_from='2026-04-10' WHERE id=?").run(p.memberId);
    const value = await estimate(); expect(value.automaticMinor).toBeNull(); expect(value.items[0]!.reason).toContain("月中異動");
  });

  it("同政策前月來源已在先前薪資核定則排除，不因新版本或改前月計發而重給", async () => {
    const p = await policy("team_performance", "current_month"); completeMarch();
    const march = await calculate("2026-03"); expect((await approve(march.runId)).status).toBe(200);
    await nextVersion(p.versionId, "previous_month");
    const value = await estimate(); expect(value).toMatchObject({ calculatedMinor: 0, deferredCount: 0 });
    expect(value.items[0]).toMatchObject({ status: "already_settled", automaticMinor: null, settledIn: [{ runId: march.runId, periodKey: "2026-03" }] });
    await offboard(value); const april = await calculate();
    expect(april.employees[0]!.netMinor).toBe(1_800_000);
    expect((await approve(april.runId)).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) n FROM hr_payroll_bonus_sources WHERE source_month='2026-03'").get()).toEqual({ n: 1 });
  });

  it.each(["employee", "run"])("跨月同來源核定競爭有資料庫防線；%s 撤回釋出來源，重核定後不重給", async (withdrawal) => {
    const p = await policy("team_performance", "current_month"); completeMarch(); await nextVersion(p.versionId, "previous_month");
    await offboard(await estimate()); const march = await calculate("2026-03"); const april = await calculate();
    expect((await approve(march.runId)).status).toBe(200);
    expect(() => d1.sqlite.prepare("INSERT INTO hr_payroll_closed_employees (period_key,employment_id,payroll_run_id) VALUES ('2026-04',?,?)").run(employmentId, april.runId)).toThrow(/bonus_performance_idempotency_required/);
    expect((await approve(april.runId)).status).toBe(409);
    const withdrawPath = withdrawal === "employee" ? `/hr/payroll/records/${march.runId}/employee/${employmentId}/withdraw` : `/hr/payroll/runs/${march.runId}/withdraw`;
    const withdrawn = await request(withdrawPath, "POST", { reason: "併入離職本次發放，撤回原月份給付" });
    expect(withdrawn.status, await withdrawn.clone().text()).toBe(200);
    const fresh = await estimate(); expect(fresh.items[0]!.status).toBe("calculated");
    expect((await approve(april.runId)).status).toBe(200);
    expect(() => d1.sqlite.prepare("INSERT INTO hr_payroll_closed_employees (period_key,employment_id,payroll_run_id) VALUES ('2026-03',?,?)").run(employmentId, march.runId)).toThrow(/bonus_performance_idempotency_required/);
    expect(() => d1.sqlite.prepare("UPDATE hr_payroll_closed_employees SET payroll_run_id=? WHERE period_key='2026-04' AND employment_id=?").run(march.runId, employmentId)).toThrow(/bonus_performance_idempotency_required/);
    if (withdrawal === "employee") return;
    expect((await request(`/hr/payroll/runs/${march.runId}`, "DELETE")).status).toBe(200);
    const rebuilt = await calculate("2026-03");
    expect(rebuilt.employees[0]!.lines.some((line) => /^bonus_\d/.test(line.lineKey))).toBe(false);
    expect(rebuilt.warnings.join(" ")).toContain("不重複給付");
  });
});
