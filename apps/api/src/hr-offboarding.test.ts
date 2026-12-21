import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { calculateHrPayroll, createDatabase, createDeviceSession, createHrOffboarding, ensureHrAnnualLeaveEntitlements, recordLogin, syncSystemRoles, type HrPayrollRunResult, type HrSeveranceEstimate } from "@rueisiang/db";
import { hrCompensationVersions, userPermissionGrants, userRoleAssignments, users } from "@rueisiang/db/schema";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";

const SECRET = "offboarding-test-secret-test-secret-test";
let d1: LocalD1;
let cookies: Record<string, string>;
let employmentId: string;
const db = () => createDatabase(d1 as never);
const plan = { annualLeaveMonthlyWageMinor: 3_600_000, bonusMinor: 100_000, severanceMinor: 500_000, severanceCalculation: { regime: "new" as const, mode: "manual" as const, monthlyAverageWageMinor: 3_600_000, averageWageBasis: "已核對實際期間工資與法定排除期日", adjustmentReason: "依勞資協議覆核調整" }, noticePayMinor: 200_000, calculationBasis: "已核對正常工時工資、核定獎金、資遣費算式；補休、前期款項、保費及稅款另已核對。", deferredBonusNote: "", deferredBonusDueOn: null, reviewed: true };
const input = () => ({ ...plan, lastDay: "2026-04-15", reason: "severance", note: "業務緊縮，依法辦理", revision: 1 });
function request(path: string, method = "GET", payload?: Record<string, unknown>, actor = "admin") {
  return app.fetch(new Request(`https://test.local/api${path}`, { method, headers: { "Content-Type": "application/json", Cookie: cookies[actor] ?? "" }, ...(payload ? { body: JSON.stringify(payload) } : {}) }), { DB: d1, AUTH_SESSION_SECRET: SECRET, GOOGLE_OAUTH_CLIENT_ID: "test", GOOGLE_OAUTH_CLIENT_SECRET: "test" } as never);
}
function offboardPath() { return `/hr/employments/${employmentId}/offboarding`; }
async function offboard(patch: Record<string, unknown> = {}) {
  const response = await request(offboardPath(), "POST", { ...input(), ...patch });
  expect(response.status, await response.clone().text()).toBe(201);
}
async function calculate() {
  const departure = d1.sqlite.prepare("SELECT last_day AS lastDay FROM hr_offboardings WHERE employment_id=?").get(employmentId) as { lastDay: string };
  const response = await request(`${offboardPath()}/calculate`, "POST", { payDate: departure.lastDay });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json() as { run: HrPayrollRunResult }).run;
}
async function approve(runId: string) {
  const response = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: employmentId }] });
  expect(response.status, await response.clone().text()).toBe(200);
}
function overtime(status: "pending" | "approved" = "pending", settlementKind = "pay") {
  d1.sqlite.prepare("INSERT INTO hr_overtime_requests (id, employment_id, requested_start, requested_end, settlement_kind, status, rate_ppm, reason, created_by) VALUES ('overtime', ?, '2026-04-14 10:00:00', '2026-04-14 12:00:00', ?, ?, 1333333, '實際加班', 'employee')").run(employmentId, settlementKind, status);
}
async function prepareAnnualLeave(mode: "positive" | "mixed_zero" | "all_zero") {
  await ensureHrAnnualLeaveEntitlements(db(), { asOfDate: "2026-04-16", employeeUserId: "employee" });
  const rows = d1.sqlite.prepare("SELECT e.id, sum(l.delta_half_hours) AS balance FROM hr_annual_leave_entitlements e JOIN hr_annual_leave_ledger l ON l.entitlement_id=e.id WHERE e.employment_id=? GROUP BY e.id ORDER BY e.period_start").all(employmentId) as { id: string; balance: number }[];
  const targets = mode === "positive" ? [] : mode === "mixed_zero" ? rows.slice(0, 1) : rows;
  for (const row of targets) d1.sqlite.prepare("INSERT INTO hr_annual_leave_ledger (id, entitlement_id, entry_kind, delta_half_hours, source_key, note, created_by) VALUES (?, ?, 'manual_adjustment', ?, ?, '已使用額度覆核', 'admin')").run(`used-${row.id}`, row.id, -row.balance, `used-${row.id}`);
}

beforeEach(async () => {
  d1 = createTargetOnlyD1();
  await syncSystemRoles(db());
  cookies = {};
  for (const id of ["admin", "employee", "viewer"]) {
    await db().insert(users).values({ id, email: `${id}@example.test`, displayName: id, status: "active" });
    cookies[id] = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id, email: `${id}@example.test`, name: id, pictureUrl: "" }), SECRET))}`;
  }
  await db().insert(userRoleAssignments).values({ userId: "admin", roleId: "role-admin" });
  await db().insert(userPermissionGrants).values([{ userId: "viewer", permission: "hr:employee:read" }, { userId: "viewer", permission: "hr:employee:write" }, { userId: "viewer", permission: "hr:payroll:read" }, { userId: "viewer", permission: "hr:payroll:calculate" }, { userId: "viewer", permission: "admin:user:write" }]);
  const assigned = await request("/hr/employees", "POST", { userId: "employee", legalName: "離職同仁", employeeNumber: "E001", position: "職員", serviceStartOn: "2026-01-01" });
  expect(assigned.status, await assigned.clone().text()).toBe(201);
  employmentId = (await assigned.json() as { employmentId: string }).employmentId;
  await db().insert(hrCompensationVersions).values({ id: "salary", employmentId, versionNumber: 1, validFrom: "2026-01-01", payBasis: "monthly", baseAmountMinor: 3_600_000, createdBy: "admin" });
});
afterEach(() => d1.sqlite.close());

describe("即時離職與最後薪資", () => {
  it("同一交易記錄真正離職日、封存任職、停用帳號並撤銷手機；舊 cookie 立即失效", async () => {
    const device = await createDeviceSession(db(), "employee", "test phone");
    await offboard();
    const record = d1.sqlite.prepare("SELECT last_day, created_by FROM hr_offboardings WHERE employment_id=?").get(employmentId);
    expect(record).toEqual({ last_day: "2026-04-15", created_by: "admin" });
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
    expect(d1.sqlite.prepare("SELECT archived_at FROM hr_employments WHERE id=?").get(employmentId)).toEqual({ archived_at: expect.any(String) });
    expect(d1.sqlite.prepare("SELECT revoked_at FROM auth_device_sessions WHERE id=?").get(device.id)).toEqual({ revoked_at: expect.any(String) });
    expect((await request("/auth/me", "GET", undefined, "employee")).status).toBe(403);
    expect((await request(offboardPath(), "POST", input())).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_offboardings").get()).toEqual({ n: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM activity_events WHERE event_type='employee_offboarded'").get()).toEqual({ n: 1 });
  });

  it("未登入與不是全平台管理者都不能讀取／修改離職金額", async () => {
    for (const [method, path, payload] of [["GET", offboardPath(), undefined], ["POST", offboardPath(), input()], ["PATCH", offboardPath(), { ...plan, revision: 1 }], ["POST", `${offboardPath()}/calculate`, { payDate: "2026-04-15" }], ["POST", `${offboardPath()}/payment`, { runId: "x", paidOn: "2026-04-15", paymentReference: "x", revision: 1 }]] as const) {
      expect((await request(path, method, payload, "viewer")).status).toBe(403);
      expect((await request(path, method, payload, "anonymous")).status).toBe(401);
    }
  });

  it.each([{ lastDay: "9998-01-01" }, { lastDay: "2026-02-30" }, { lastDay: "2025-12-31" }, { revision: 2 }, { reviewed: false }, { bonusMinor: -1 }, { deferredBonusNote: "待結算", deferredBonusDueOn: null }])("不接受錯誤離職資料 %j，且不會先停用帳號", async (patch) => {
    const response = await request(offboardPath(), "POST", { ...input(), ...patch });
    expect([400, 409]).toContain(response.status);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
    expect(d1.sqlite.prepare("SELECT archived_at FROM hr_employments WHERE id=?").get(employmentId)).toEqual({ archived_at: null });
  });

  it("最後管理者保護失敗時，D1 batch 回滾任職封存", async () => {
    await db().insert(userRoleAssignments).values({ userId: "employee", roleId: "role-admin" });
    d1.sqlite.prepare("DELETE FROM user_role_assignments WHERE user_id='admin'").run();
    await expect(createHrOffboarding(db(), employmentId, { ...input(), reason: "severance" }, { id: "admin", email: "admin@example.test" })).rejects.toMatchObject({ status: 409 });
    expect(d1.sqlite.prepare("SELECT archived_at FROM hr_employments WHERE id=?").get(employmentId)).toEqual({ archived_at: null });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_offboardings").get()).toEqual({ n: 0 });
  });

  it("停用之後仍能計算離職當月，契約最後一天包含在薪資，不取封存日期", async () => {
    await offboard();
    const run = await calculate();
    const employee = run.employees[0]!;
    expect(employee.lines.find((line) => line.lineKey === "base_salary")?.amountMinor).toBe(1_800_000);
    expect(employee.lines.find((line) => line.lineKey === "offboarding_bonus")?.amountMinor).toBe(100_000);
    expect(employee.lines.find((line) => line.lineKey === "severance_pay")?.amountMinor).toBe(500_000);
    expect(employee.lines.find((line) => line.lineKey === "notice_pay")?.amountMinor).toBe(200_000);
    expect(employee.netMinor).toBe(2_600_000);
    expect(run.employees).toHaveLength(1);
    expect(run.workers).toHaveLength(0);
  });

  it("待審加班不阻止立即停權，但會阻止專用與一般薪資入口試算", async () => {
    overtime();
    await offboard();
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    expect((await request("/hr/payroll/calculate", "POST", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] })).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
    const review = await request("/hr/requests/overtime/overtime/review", "POST", { decision: "approved", revision: 1 });
    expect(review.status, await review.clone().text()).toBe(200);
    const run = await calculate();
    expect(run.employees[0]!.lines.find((line) => line.lineKey === "overtime")!.amountMinor).toBeGreaterThan(0);
  });

  it("試算後新增待審申請，整批與逐筆確定發放都會重新檢查", async () => {
    await offboard();
    const run = await calculate();
    overtime();
    expect((await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {})).status).toBe(409);
    expect((await request("/hr/payroll/records/approve", "POST", { records: [{ runId: run.runId, personKind: "employee", personId: employmentId }] })).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_payroll_closed_employees").get()).toEqual({ n: 0 });
  });

  it("特休只給到離職日已取得額度，不補給離職後週年；試算不扣額度、確認才結清", async () => {
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2025-01-01' WHERE employment_id=?").run(employmentId);
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_from='2025-01-01' WHERE id='salary'").run();
    await offboard({ annualLeaveMonthlyWageMinor: 3_900_000 });
    await ensureHrAnnualLeaveEntitlements(db(), { asOfDate: "2028-01-01", employeeUserId: "employee" });
    const grants = d1.sqlite.prepare("SELECT period_start FROM hr_annual_leave_entitlements WHERE employment_id=? ORDER BY period_start").all(employmentId) as { period_start: string }[];
    expect(grants.every((grant) => grant.period_start <= "2026-04-15")).toBe(true);
    const run = await calculate();
    const settlement = run.employees[0]!.lines.find((line) => line.lineKey === "annual_leave_settlement");
    // 半年期 3 日依原年度工資計 3,600；當期 7 日依覆核月工資計 9,100。
    expect(settlement?.amountMinor).toBe(1_270_000);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_ledger WHERE entry_kind='settlement'").get()).toEqual({ n: 0 });
    await approve(run.runId);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_ledger WHERE entry_kind='settlement'").get()).toEqual({ n: 2 });
  });

  it("核定當月結果後，月底不會重複發放，也不能重複建立離職試算", async () => {
    await offboard();
    const run = await calculate();
    await approve(run.runId);
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    const exclusions = await (await request("/hr/payroll/candidate-exclusions?periodKey=2026-04")).json() as { employeeUserIds: string[] };
    expect(exclusions.employeeUserIds).toContain("employee");
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_payroll_closed_employees WHERE employment_id=?").get(employmentId)).toEqual({ n: 1 });
  });

  it("更改核定獎金會使舊試算失效，不會默默把舊金額確定發放", async () => {
    await offboard();
    const run = await calculate();
    const changed = await request(offboardPath(), "PATCH", { ...plan, revision: 1, bonusMinor: 200_000 });
    expect(changed.status, await changed.clone().text()).toBe(200);
    expect((await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {})).status).toBe(409);
  });

  it("已存在離職月份薪資時不追溯覆寫；未離職不能直接試算專用入口", async () => {
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    const run = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] });
    expect(run.status, await run.clone().text()).toBe(200);
    expect((await request(offboardPath(), "POST", input())).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
  });

  it("實際付款必須先核定正確批次；付款不清掉尚待補發，也不能重記或撤回原結果", async () => {
    await offboard({ deferredBonusNote: "四月績效，財務王員待完整業績後核算", deferredBonusDueOn: "2026-05-10" });
    const run = await calculate();
    const payment = { runId: run.runId, paidOn: "2026-04-15", paymentReference: "BANK-001", revision: 1 };
    expect((await request(`${offboardPath()}/payment`, "POST", payment)).status).toBe(409);
    await approve(run.runId);
    expect((await request(`${offboardPath()}/payment`, "POST", { ...payment, runId: "unrelated" })).status).toBe(409);
    const paid = await request(`${offboardPath()}/payment`, "POST", payment);
    expect(paid.status, await paid.clone().text()).toBe(200);
    const detail = await (await request(offboardPath())).json() as { departure: { paidOn: string; deferredBonusNote: string } };
    expect(detail.departure.paidOn).toBe("2026-04-15");
    expect(detail.departure.deferredBonusNote).toContain("四月績效");
    expect((await request(`${offboardPath()}/payment`, "POST", payment)).status).toBe(409);
    expect((await request(`/hr/payroll/runs/${run.runId}/withdraw`, "POST", { reason: "不能直接撤回付款" })).status).toBe(409);
    expect((await request(`/hr/payroll/records/${run.runId}/employee/${employmentId}/withdraw`, "POST", { reason: "不能直接撤回付款" })).status).toBe(409);
  });

  it("離職後可補登當月稅款／補休折現加扣項，原任職不能直接復職", async () => {
    await offboard();
    const response = await request("/hr/payroll/adjustments", "POST", { employmentId, effectivePeriodKey: "2026-04", reason: "核定補休及稅款", items: [{ itemName: "未休補休折現", amountMinor: 50_000 }, { itemName: "扣繳稅款", amountMinor: -10_000 }] });
    expect(response.status, await response.clone().text()).toBe(201);
    expect((await calculate()).employees[0]!.netMinor).toBe(2_640_000);
    expect((await request("/hr/employees", "POST", { userId: "employee", legalName: "離職同仁", employeeNumber: "E001", position: "職員", revision: 2 })).status).toBe(409);
  });

  it.each([["2026-04-01", 120_000], ["2026-04-30", 3_600_000], ["2026-01-31", 3_600_000], ["2026-02-15", 2_040_000]])("%s 離職包含當天，沿用整月／短月份既有 30 日制", async (lastDay, expected) => {
    await offboard({ lastDay, bonusMinor: 0, severanceMinor: 0, noticePayMinor: 0 });
    const run = await calculate();
    expect(run.employees[0]!.lines.find((line) => line.lineKey === "base_salary")?.amountMinor).toBe(expected);
  });

  it("離職後仍能核准原任職期間的待審假單，不可核准離職後的新日期", async () => {
    d1.sqlite.prepare("INSERT INTO hr_leave_requests (id, employment_id, leave_type, status, starts_on, ends_on, duration_minutes, reason, created_by) VALUES ('leave', ?, '事假', 'pending', '2026-04-14', '2026-04-15', 480, '歷史假勤', 'employee')").run(employmentId);
    await offboard();
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    const reviewed = await request("/hr/requests/leave/leave/review", "POST", { decision: "approved", revision: 1, comment: "核對當日請假" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    d1.sqlite.prepare("INSERT INTO hr_leave_requests (id, employment_id, leave_type, status, starts_on, ends_on, duration_minutes, created_by) VALUES ('future-leave', ?, '事假', 'pending', '2026-04-16', '2026-04-17', 480, 'employee')").run(employmentId);
    expect((await request("/hr/requests/leave/future-leave/review", "POST", { decision: "approved", revision: 1 })).status).toBe(400);
  });

  it("離職後可由原員工頁補登退保版本，再計算勞保與健保", async () => {
    for (const scheme of ["labor", "health"]) d1.sqlite.prepare("INSERT INTO hr_insurance_versions (id, employment_id, scheme, version_number, status, valid_from, insured_amount_minor, dependent_count, rate_year, source_kind, note, created_by) VALUES (?, ?, ?, 1, 'enrolled', '2026-01-01', 3600000, 0, 2026, 'manual', '人工級距', 'admin')").run(scheme, employmentId, scheme);
    await offboard();
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    const withdrawn = await request(`/hr/employments/${employmentId}/insurance`, "POST", { versions: ["labor", "health"].map((scheme) => ({ scheme, status: "withdrawn", validFrom: "2026-04-15", validTo: null, insuredAmountMinor: 0, dependentCount: 0, rateYear: 2026, sourceKind: "manual", sourceUrl: "", note: "離職退保" })) });
    expect(withdrawn.status, await withdrawn.clone().text()).toBe(201);
    const run = await calculate();
    expect(run.employees[0]!.lines.some((line) => line.lineKey === "health_insurance")).toBe(false);
  });

  it("離職月份績效核定／任職截止在 preparing 期間變更會拒絕混合來源試算", async () => {
    await expect(calculateHrPayroll(db(), { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] }, { id: "admin", email: "admin@example.test" }, { onProgress: async (progress) => {
      if (progress.phase === "preparing") await offboard();
    } })).rejects.toMatchObject({ status: 409 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_payslips").get()).toEqual({ n: 0 });
  });

  it("全體月結會納入停用但當月尚未結清的離職員工", async () => {
    await offboard();
    const run = await calculateHrPayroll(db(), { periodKey: "2026-04", workerIds: [] }, { id: "admin", email: "admin@example.test" });
    expect(run.employees.map((employee) => employee.employmentId)).toContain(employmentId);
    expect(run.employees[0]!.lines.find((line) => line.lineKey === "base_salary")?.amountMinor).toBe(1_800_000);
  });

  it.each(["offboarding", "general"] as const)("單日僅一次打卡是覆核提醒，%s 入口仍可試算與核定且不改寫打卡", async (entry) => {
    d1.sqlite.prepare("INSERT INTO hr_clock_events (id, employee_user_id, employment_id, idempotency_key, event_kind, occurred_at) VALUES ('single-punch', 'employee', ?, 'single-punch', 'clock_in', '2026-04-14 01:00:00')").run(employmentId);
    await offboard();
    const detail = await (await request(offboardPath())).json() as { checks: { key: string; label: string; count: number; blocking: boolean }[] };
    expect(detail.checks.find((check) => check.key === "missing_punch")).toMatchObject({ label: "出勤紀錄待覆核（當月單日僅一次打卡）", count: 1, blocking: false });
    const response = entry === "offboarding"
      ? await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })
      : await request("/hr/payroll/calculate", "POST", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] });
    expect(response.status, await response.clone().text()).toBe(entry === "offboarding" ? 201 : 200);
    const { run } = await response.json() as { run: HrPayrollRunResult };
    expect(run.employees[0]!.missingPunchDays).toBe(1);
    expect(run.employees[0]!.lines.find((line) => line.lineKey === "base_salary")?.amountMinor).toBe(1_800_000);
    if (entry === "offboarding") await approve(run.runId);
    else {
      const approval = await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {});
      expect(approval.status, await approval.clone().text()).toBe(200);
    }
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_payroll_closed_employees WHERE employment_id=?").get(employmentId)).toEqual({ n: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_clock_events WHERE employment_id=?").get(employmentId)).toEqual({ n: 1 });
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
  });

  it("離職後才發現單次漏卡，可由 HR 代登核定並完成結算，不能補登任職外日期", async () => {
    d1.sqlite.prepare("INSERT INTO hr_clock_events (id, employee_user_id, employment_id, idempotency_key, event_kind, occurred_at) VALUES ('clock-in', 'employee', ?, 'clock-in', 'clock_in', '2026-04-14 01:00:00')").run(employmentId);
    await offboard();
    const detail = await (await request(offboardPath())).json() as { checks: { key: string; count: number; blocking: boolean }[] };
    expect(detail.checks.find((check) => check.key === "missing_punch")).toMatchObject({ count: 1, blocking: false });
    const correction = { correctionDate: "2026-04-14", requestedTime: "18:00", requestedEventKind: "clock_out", reason: "核對門禁紀錄後代登" };
    const saved = await request(`${offboardPath()}/clock-correction`, "POST", correction);
    expect(saved.status, await saved.clone().text()).toBe(201);
    expect((await request(`${offboardPath()}/clock-correction`, "POST", correction)).status).toBe(409);
    expect((await request(`${offboardPath()}/clock-correction`, "POST", { ...correction, correctionDate: "2026-04-16" })).status).toBe(409);
    expect((await request(`${offboardPath()}/clock-correction`, "POST", { ...correction, correctionDate: "2025-12-31" })).status).toBe(409);
    expect((await request(`${offboardPath()}/clock-correction`, "POST", correction, "viewer")).status).toBe(403);
    expect(d1.sqlite.prepare("SELECT source_kind, recorded_by, manual_reason FROM hr_clock_events WHERE id<>'clock-in'").get()).toEqual({ source_kind: "manual", recorded_by: "admin", manual_reason: correction.reason });
    const run = await calculate();
    await approve(run.runId);
    expect((await request(`${offboardPath()}/clock-correction`, "POST", { ...correction, requestedTime: "19:00" })).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "disabled" });
  });

  it("追溯離職不折現先前回填的未來特休，保留原台帳不刪除", async () => {
    await ensureHrAnnualLeaveEntitlements(db(), { asOfDate: "2028-01-01", employeeUserId: "employee" });
    const before = d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_entitlements WHERE employment_id=?").get(employmentId) as { n: number };
    expect(before.n).toBeGreaterThan(0);
    await offboard();
    const run = await calculate();
    expect(run.employees[0]!.lines.some((line) => line.lineKey === "annual_leave_settlement")).toBe(false);
    await approve(run.runId);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_entitlements WHERE employment_id=?").get(employmentId)).toEqual(before);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_ledger WHERE entry_kind='settlement'").get()).toEqual({ n: 0 });
  });

  it.each(["positive", "mixed_zero", "all_zero"] as const)("多人批次特休 %s，先支付離職者後其他人仍可核定且不放過真正來源變更", async (mode) => {
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2025-01-01' WHERE employment_id=?").run(employmentId);
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_from='2025-01-01' WHERE id='salary'").run();
    await prepareAnnualLeave(mode);
    await offboard();
    const assigned = await request("/hr/employees", "POST", { userId: "viewer", legalName: "另一同仁", employeeNumber: "E002", position: "職員", serviceStartOn: "2026-01-01" });
    const otherId = (await assigned.json() as { employmentId: string }).employmentId;
    await db().insert(hrCompensationVersions).values({ id: "other-salary", employmentId: otherId, versionNumber: 1, validFrom: "2026-01-01", payBasis: "monthly", baseAmountMinor: 3_000_000, createdBy: "admin" });
    const run = await calculateHrPayroll(db(), { periodKey: "2026-04", workerIds: [] }, { id: "admin", email: "admin@example.test" });
    expect(run.employees).toHaveLength(2);
    const annualSettlement = run.employees.find((person) => person.employmentId === employmentId)?.lines.find((line) => line.lineKey === "annual_leave_settlement");
    expect(annualSettlement).toBeDefined();
    if (mode === "all_zero") expect(annualSettlement!.amountMinor).toBe(0);
    else expect(annualSettlement!.amountMinor).toBeGreaterThan(0);
    const settlementItems = annualSettlement!.explanation.settlementItems as Array<{ unusedHalfHours: number }>;
    expect(settlementItems.filter((item) => item.unusedHalfHours === 0)).toHaveLength(mode === "positive" ? 0 : mode === "mixed_zero" ? 1 : 2);
    await approve(run.runId);
    expect(d1.sqlite.prepare("SELECT status FROM hr_payroll_runs WHERE id=?").get(run.runId)).toEqual({ status: "ready" });
    const payment = await request(`${offboardPath()}/payment`, "POST", { runId: run.runId, paidOn: "2026-04-15", paymentReference: "PARTIAL-BANK-001", revision: 1 });
    expect(payment.status, await payment.clone().text()).toBe(200);
    const approveOther = () => request("/hr/payroll/records/approve", "POST", { records: [{ runId: run.runId, personKind: "employee", personId: otherId }] });
    d1.sqlite.prepare("UPDATE hr_annual_leave_entitlements SET entitled_half_hours=entitled_half_hours+1 WHERE employment_id=?").run(employmentId);
    expect((await approveOther()).status).toBe(409);
    d1.sqlite.prepare("UPDATE hr_annual_leave_entitlements SET entitled_half_hours=entitled_half_hours-1 WHERE employment_id=?").run(employmentId);
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET base_amount_minor=3100000 WHERE id='other-salary'").run();
    expect((await approveOther()).status).toBe(409);
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET base_amount_minor=3000000 WHERE id='other-salary'").run();
    const approved = await approveOther();
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT status FROM hr_payroll_runs WHERE id=?").get(run.runId)).toEqual({ status: "closed" });
    expect((await request(`/hr/payroll/runs/${run.runId}/withdraw`, "POST", { reason: "已付款不可整批撤回" })).status).toBe(409);
  });

  it.each(["run", "record"] as const)("零餘額期別經 %s 撤回後恢復開放，不建立假的零元台帳", async (kind) => {
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2025-10-01' WHERE employment_id=?").run(employmentId);
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_from='2025-10-01' WHERE id='salary'").run();
    await prepareAnnualLeave("all_zero");
    await offboard();
    const run = await calculate();
    await approve(run.runId);
    const path = kind === "run" ? `/hr/payroll/runs/${run.runId}/withdraw` : `/hr/payroll/records/${run.runId}/employee/${employmentId}/withdraw`;
    const response = await request(path, "POST", { reason: "更正未付款試算" });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT status FROM hr_annual_leave_entitlements WHERE employment_id=?").all(employmentId)).toEqual([{ status: "open" }]);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_annual_leave_ledger WHERE entry_kind IN ('settlement', 'settlement_reversal')").get()).toEqual({ n: 0 });
  });

  it.each([
    [{ periodKey: "2026-04", employeeUserIds: ["employee"] }, 409],
    [{ periodKey: "2026-04", employeeUserIds: null }, 409],
    [{ periodKey: "2026-04", employeeUserIds: ["viewer"] }, 201],
    [{ periodKey: "2026-04", employeeUserIds: [] }, 201],
    [{ periodKey: "2026-03", employeeUserIds: null }, 201],
  ])("只阻擋涵蓋離職者離職月份之後的進行中工作 %j", async (jobInput, status) => {
    d1.sqlite.prepare("INSERT INTO hr_payroll_jobs (id, request_id, calculation_input_json, actor_id) VALUES ('job', 'job-request', ?, 'admin')").run(JSON.stringify(jobInput));
    const response = await request(offboardPath(), "POST", input());
    expect(response.status, await response.clone().text()).toBe(status);
  });

  it("Google 登入完成與停權競爭時，舊登入結果不會把已停用帳號重新啟用", async () => {
    await offboard();
    await recordLogin(db(), "employee", { googleSubject: "old-login", name: "同仁", pictureUrl: "" });
    const [user] = await db().select().from(users).where(eq(users.id, "employee"));
    expect(user?.status).toBe("disabled");
  });
});

async function previewSeverance(values: Record<string, unknown> = {}, lastDay = "2026-04-15", reason = "severance") {
  const response = await request(`${offboardPath()}/severance-estimate`, "POST", { lastDay, reason, severanceCalculation: { regime: "new", mode: "auto", ...values } });
  expect(response.status, await response.clone().text()).toBe(200);
  return await response.json() as HrSeveranceEstimate;
}
async function approvedSixMonths(prepare?: () => void | Promise<void>) {
  d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2025-10-01' WHERE employment_id=?").run(employmentId);
  d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_from='2025-10-01' WHERE id='salary'").run();
  await prepare?.();
  const runIds: string[] = [];
  for (const periodKey of ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"]) {
    const run = await calculateHrPayroll(db(), { periodKey, employeeUserIds: ["employee"], workerIds: [] }, { id: "admin", email: "admin@example.test" });
    await approve(run.runId);
    runIds.push(run.runId);
  }
  return runIds;
}

describe("資遣費自動試算與手動調整", () => {
  it("試算唯讀；不足六個月或畸零月份不以最後底薪與零元補齊", async () => {
    const estimate = await previewSeverance();
    expect(estimate).toMatchObject({ automaticMinor: null, monthlyAverageWageMinor: null, newService: { years: 0, months: 3, days: 15 }, newBase720ths: 105, averagePeriod: { start: "2026-01-01", endExclusive: "2026-04-15" } });
    expect(estimate.warnings.join()).toContain("畸零月份");
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_offboardings").get()).toEqual({ n: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM hr_payroll_runs").get()).toEqual({ n: 0 });
  });

  it("HR 補正月平均工資後自動按年資試算；核定金額與原算式進薪資單，不另發一筆", async () => {
    const severanceCalculation = { regime: "new", mode: "auto", monthlyAverageWageMinor: 4_000_000, averageWageBasis: "2026-01-01 至 04-14 實際工資，已扣除法定排除期間，換算月平均" };
    const estimate = await previewSeverance(severanceCalculation);
    expect(estimate.automaticMinor).toBe(583400);
    await offboard({ severanceMinor: estimate.automaticMinor, severanceCalculation });
    const record = d1.sqlite.prepare("SELECT severance_calculation_json AS json FROM hr_offboardings WHERE employment_id=?").get(employmentId) as { json: string };
    expect(JSON.parse(record.json)).toMatchObject({ automaticMinor: 583400, finalMinor: 583400, averageWageSource: "manual", mode: "auto", monthlyAverageWageMinor: 4_000_000 });
    const run = await calculate();
    expect(run.employees[0]!.lines.filter((line) => line.lineKey === "severance_pay")).toEqual([expect.objectContaining({ amountMinor: 583400, explanation: expect.objectContaining({ severanceCalculation: expect.objectContaining({ automaticMinor: 583400, finalMinor: 583400 }), formulaDetail: expect.stringContaining("原試算") }) })]);
    await approve(run.runId);
    expect((await request("/hr/payroll/calculate", "POST", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] })).status).toBe(409);
  });

  it("混合年資的新舊制金額各自進位至元後合計，不合併分數後才進位", async () => {
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2005-06-01' WHERE employment_id=?").run(employmentId);
    const estimate = await previewSeverance({ regime: "mixed", newSystemStartOn: "2005-07-01", monthlyAverageWageMinor: 4000000, averageWageBasis: "人工覆核期間與工資" }, "2005-07-01");
    expect(estimate).toMatchObject({ oldBaseTwelfths: 1, newBase720ths: 1, automaticMinor: 339000 });
    expect(estimate.formula).toContain("各自無條件進位至元");
  });

  it("自動模式拒絕缺資料、偽造金額或失效試算；失敗不先停權", async () => {
    const incomplete = await request(offboardPath(), "POST", { ...input(), severanceMinor: 0, severanceCalculation: { regime: "new", mode: "auto" } });
    expect(incomplete.status).toBe(409);
    const changed = await request(offboardPath(), "POST", { ...input(), severanceMinor: 1, severanceCalculation: { ...plan.severanceCalculation, mode: "auto" } });
    expect(changed.status).toBe(409);
    expect(d1.sqlite.prepare("SELECT status FROM users WHERE id='employee'").get()).toEqual({ status: "active" });
  });

  it("手動調整須填原因，原試算與核定差額均保留在案件、操作紀錄及薪資單", async () => {
    const missingReason = await request(offboardPath(), "POST", { ...input(), severanceCalculation: { ...plan.severanceCalculation, adjustmentReason: "" } });
    expect(missingReason.status).toBe(400);
    await offboard();
    const row = d1.sqlite.prepare("SELECT severance_calculation_json AS json FROM hr_offboardings").get() as { json: string };
    expect(JSON.parse(row.json)).toMatchObject({ automaticMinor: 525000, finalMinor: 500000, adjustmentReason: "依勞資協議覆核調整", mode: "manual" });
    const event = d1.sqlite.prepare("SELECT payload_json AS json FROM activity_events WHERE event_type='employee_offboarded'").get() as { json: string };
    expect(JSON.parse(event.json).severance).toMatchObject({ automaticMinor: 525000, finalMinor: 500000, averageWageBasis: plan.severanceCalculation.averageWageBasis });
    const run = await calculate();
    expect(run.employees[0]!.lines.find((line) => line.lineKey === "severance_pay")?.explanation.formulaDetail).toContain("調整原因");
  });

  it("無法自動判定平均工資時，明確人工核定仍保留未知基準，不寫假零試算", async () => {
    await offboard({ severanceMinor: 800000, severanceCalculation: { regime: "new", mode: "manual", adjustmentReason: "依外部法務核算表 A-123 核定，平台沒有完整歷史工資" } });
    const row = d1.sqlite.prepare("SELECT severance_calculation_json AS json FROM hr_offboardings").get() as { json: string };
    expect(JSON.parse(row.json)).toMatchObject({ automaticMinor: null, finalMinor: 800000 });
    const run = await calculate();
    await approve(run.runId);
    const detail = await (await request(offboardPath())).json() as { checks: { key: string; count: number }[] };
    expect(detail.checks.find((check) => check.key === "severance_source")?.count).toBe(0);
  });

  it("自願離職不推定法定資遣費；其他法定終止可明確勾選給付事由", async () => {
    expect((await previewSeverance({}, "2026-04-15", "resignation")).automaticMinor).toBe(0);
    expect((await previewSeverance({}, "2026-04-15", "other")).automaticMinor).toBe(0);
    expect((await previewSeverance({ ...plan.severanceCalculation, entitled: true }, "2026-04-15", "other")).automaticMinor).toBe(525000);
  });

  it.each([0, -1, 0.1, 100_000_000_001])("拒絕非法月平均工資 %s", async (amount) => {
    const response = await request(`${offboardPath()}/severance-estimate`, "POST", { lastDay: "2026-04-15", reason: "severance", severanceCalculation: { ...plan.severanceCalculation, monthlyAverageWageMinor: amount } });
    expect(response.status).toBe(400);
  });
  it("人工平均工資須有來源說明；一般主管和本人不能讀取試算", async () => {
    const payload = { lastDay: "2026-04-15", reason: "severance", severanceCalculation: { ...plan.severanceCalculation, averageWageBasis: "" } };
    expect((await request(`${offboardPath()}/severance-estimate`, "POST", payload)).status).toBe(400);
    for (const actor of ["viewer", "employee"]) expect((await request(`${offboardPath()}/severance-estimate`, "POST", payload, actor)).status).toBe(403);
  });

  it("完整六個月已核定薪資自動取平均；採本人 claim，無須整批關帳", async () => {
    const runs = await approvedSixMonths();
    const estimate = await previewSeverance({}, "2026-04-01");
    expect(estimate).toMatchObject({ averageWageSource: "payroll", monthlyAverageWageMinor: 3600000, automaticMinor: 905000, averageWageFraction: { numeratorMinor: 21600000, denominator: 6 } });
    expect(estimate.wageMonths.map((month) => month.runId)).toEqual(runs);
    expect(estimate.wageMonths.every((month) => month.issue === null)).toBe(true);
    await offboard({ lastDay: "2026-04-01", severanceMinor: estimate.automaticMinor, severanceCalculation: { regime: "new", mode: "auto" } });
    const run = await calculate();
    await approve(run.runId);
  });

  it("平均工資保留分數到最後才捨入，避免先捨入月平均後放大誤差", async () => {
    d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_from='2025-10-01', valid_to='2025-11-01', base_amount_minor=3600001 WHERE id='salary'").run();
    await db().insert(hrCompensationVersions).values({ id: "salary-next", employmentId, versionNumber: 2, validFrom: "2025-11-01", payBasis: "monthly", baseAmountMinor: 3600000, createdBy: "admin" });
    await approvedSixMonths();
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2010-01-01' WHERE employment_id=?").run(employmentId);
    const estimate = await previewSeverance({}, "2026-04-01");
    expect(estimate).toMatchObject({ monthlyAverageWageMinor: 3600000, averageWageFraction: { numeratorMinor: 21600001, denominator: 6 }, newBase720ths: 4320, automaticMinor: 21600100 });
  });

  it("歷史已核定薪資撤回後，舊自動平均失效，一般及專用結算入口都要求重新覆核", async () => {
    const runs = await approvedSixMonths();
    const estimate = await previewSeverance({}, "2026-04-01");
    await offboard({ lastDay: "2026-04-01", severanceMinor: estimate.automaticMinor, severanceCalculation: { regime: "new", mode: "auto" } });
    const withdrawal = await request(`/hr/payroll/records/${runs[0]}/employee/${employmentId}/withdraw`, "POST", { reason: "十月薪資來源待修正" });
    expect(withdrawal.status, await withdrawal.clone().text()).toBe(200);
    const detail = await (await request(offboardPath())).json() as { checks: { key: string; count: number }[] };
    expect(detail.checks.find((check) => check.key === "severance_source")?.count).toBe(1);
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
    expect((await request("/hr/payroll/calculate", "POST", { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] })).status).toBe(409);
    const changed = await previewSeverance({}, "2026-04-01");
    expect(changed.automaticMinor).toBeNull();
  });

  it.each(["leave", "adjustment"])("六個月齊全但有 %s，仍須核對排除期日／工資歸屬", async (kind) => {
    await approvedSixMonths(async () => {
      if (kind === "leave") {
        d1.sqlite.prepare("INSERT INTO hr_leave_types (id, name, default_pay_rate_ppm, created_by) VALUES ('sick-source', '病假來源', 500000, 'admin')").run();
        d1.sqlite.prepare("INSERT INTO hr_monthly_leave_entries (id, employment_id, leave_type_id, leave_date, hours_half_units, pay_rate_ppm, deduction_amount, created_by, updated_by) VALUES ('sick-entry', ?, 'sick-source', '2025-10-15', 4, 500000, 150, 'admin', 'admin')").run(employmentId);
      } else {
        const response = await request("/hr/payroll/adjustments", "POST", { employmentId, effectivePeriodKey: "2025-10", reason: "跨期補發，需人工判斷歸屬", items: [{ itemName: "前期差額", amountMinor: 50000 }] });
        expect(response.status, await response.clone().text()).toBe(201);
      }
    });
    const estimate = await previewSeverance({}, "2026-04-01");
    expect(estimate.wageMonths).toHaveLength(6);
    expect(estimate.automaticMinor).toBeNull();
    expect(estimate.warnings.join()).toContain(kind === "leave" ? "法定排除期日" : "人工判定");
    expect((await previewSeverance(plan.severanceCalculation, "2026-04-01")).automaticMinor).toBe(905000);
  });

  it.each(["daily", "hourly"] as const)("月初月薪、月中轉 %s，即使該區段零收入也不能自動取月平均", async (payBasis) => {
    await approvedSixMonths(async () => {
      d1.sqlite.prepare("UPDATE hr_compensation_versions SET valid_to='2025-10-16' WHERE id='salary'").run();
      await db().insert(hrCompensationVersions).values([
        { id: "midmonth-nonmonthly", employmentId, versionNumber: 2, validFrom: "2025-10-16", validTo: "2025-11-01", payBasis, baseAmountMinor: payBasis === "hourly" ? 20000 : 120000, createdBy: "admin" },
        { id: "monthly-again", employmentId, versionNumber: 3, validFrom: "2025-11-01", payBasis: "monthly", baseAmountMinor: 3600000, createdBy: "admin" },
      ]);
      if (payBasis === "hourly") for (let day = 16; day <= 31; day += 1) {
        d1.sqlite.prepare("INSERT INTO hr_monthly_hourly_entries (id, employment_id, work_date, no_work, created_by, updated_by) VALUES (?, ?, ?, 1, 'admin', 'admin')").run(`no-hourly-work-${day}`, employmentId, `2025-10-${day}`);
      }
    });
    const first = d1.sqlite.prepare("SELECT l.explanation_json AS json FROM hr_payslip_lines l JOIN hr_payslips p ON p.id=l.payslip_id JOIN hr_payroll_runs r ON r.id=p.payroll_run_id JOIN hr_payroll_periods m ON m.id=r.payroll_period_id WHERE p.employment_id=? AND m.period_key='2025-10' AND l.line_key='base_salary'").get(employmentId) as { json: string };
    expect(JSON.parse(first.json).payBasis).toBe("monthly");
    const estimate = await previewSeverance({}, "2026-04-01");
    expect(estimate.automaticMinor).toBeNull();
    expect(estimate.wageMonths[0]!.issue).toContain("非月薪");
    expect((await previewSeverance(plan.severanceCalculation, "2026-04-01")).automaticMinor).toBe(905000);
  });

  it.each([false, true])("已核定歷史出勤 paired=%s：缺卡不能被已核定標籤掩蓋，完整雙卡仍可自動取平均", async (paired) => {
    await approvedSixMonths(() => {
      d1.sqlite.prepare("INSERT INTO hr_clock_events (id, employee_user_id, employment_id, idempotency_key, event_kind, occurred_at) VALUES ('historical-in', 'employee', ?, 'historical-in', 'clock_in', '2025-10-15 01:00:00')").run(employmentId);
      if (paired) d1.sqlite.prepare("INSERT INTO hr_clock_events (id, employee_user_id, employment_id, idempotency_key, event_kind, occurred_at) VALUES ('historical-out', 'employee', ?, 'historical-out', 'clock_out', '2025-10-15 10:00:00')").run(employmentId);
    });
    const estimate = await previewSeverance({}, "2026-04-01");
    expect(estimate.automaticMinor).toBe(paired ? 905000 : null);
    if (paired) expect(estimate.wageMonths[0]!.issue).toBeNull();
    else {
      expect(estimate.wageMonths[0]!.issue).toContain("缺卡");
      expect((await previewSeverance(plan.severanceCalculation, "2026-04-01")).automaticMinor).toBe(905000);
    }
  });

  it("年資更正後，原手動核定案件亦須重新覆核，不沿用失效原試算", async () => {
    await offboard();
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on='2025-01-01' WHERE employment_id=?").run(employmentId);
    expect((await request(`${offboardPath()}/calculate`, "POST", { payDate: "2026-04-15" })).status).toBe(409);
  });
});
