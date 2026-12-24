import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { HrError, writeHrMutation, type HrActor } from "./hr-people.js";
import { payrollAdjustmentCanEdit } from "./hr-payroll-adjustments.js";
import { hrOffboardingBonusNeedsReview, resolveHrOffboardingBonus } from "./hr-payroll-calculation.js";
import type { HrOffboardingBonusInput } from "./hr-offboarding-bonus-fields.js";
import { hrSeveranceNeedsReview, resolveHrSeverance, type HrSeveranceInput } from "./hr-severance.js";
import { users } from "./schema/auth.js";
import { hrEmployments, hrEmploymentServicePeriods } from "./schema/hr-people.js";
import { hrOffboardings } from "./schema/hr-offboarding.js";
import { hrCompensationItems, hrCompensationVersions } from "./schema/hr-payroll.js";
import { hrPayrollPeriods, hrPayrollRuns, hrPayslips } from "./schema/hr-payroll-runs.js";
import { formatTaipeiDate, taipeiMidnightUtc } from "./taipei-time.js";

export interface HrOffboardingPlan {
  annualLeaveMonthlyWageMinor: number;
  bonusMinor: number;
  bonusCalculation?: HrOffboardingBonusInput;
  severanceMinor: number;
  severanceCalculation: HrSeveranceInput;
  noticePayMinor: number;
  calculationBasis: string;
  deferredBonusNote: string;
  deferredBonusDueOn: string | null;
}
export interface HrOffboardingInput extends HrOffboardingPlan {
  lastDay: string;
  reason: "resignation" | "severance" | "other";
  note: string;
  revision: number;
  reviewed: boolean;
}
export interface HrOffboardingCheck { key: string; label: string; count: number; blocking: boolean; href: string }

export function offboardingNextDay(date: string) {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
}
function assertDate(value: string, label: string) {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value < "1900-01-01" || value > "9998-12-31") throw new HrError(400, `${label}必須是有效日期。`);
}
function validatePlan(input: HrOffboardingPlan) {
  for (const amount of [input.annualLeaveMonthlyWageMinor, input.bonusMinor, input.severanceMinor, input.noticePayMinor]) {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100_000_000_000) throw new HrError(400, "離職結算金額必須是有效的非負金額。 ");
  }
  if (!input.calculationBasis.trim() || input.calculationBasis.length > 1000) throw new HrError(400, "請填寫薪資、獎金、資遣費、補休、前期未付款與稅款的覆核依據（最多 1000 字）。");
  if (input.deferredBonusNote.length > 1000 || Boolean(input.deferredBonusNote.trim()) !== Boolean(input.deferredBonusDueOn)) throw new HrError(400, "待補發項目須同時填寫內容與預計核算日期。 ");
  if (input.deferredBonusDueOn) assertDate(input.deferredBonusDueOn, "預計核算日");
}

async function employmentForOffboarding(db: Database, employmentId: string) {
  const [employee] = await db.select({ id: hrEmployments.id, userId: hrEmployments.employeeUserId, name: hrEmployments.legalName, archivedAt: hrEmployments.archivedAt, revision: hrEmployments.revision, serviceStartOn: hrEmploymentServicePeriods.serviceStartOn, userStatus: users.status }).from(hrEmployments)
    .innerJoin(users, eq(users.id, hrEmployments.employeeUserId))
    .leftJoin(hrEmploymentServicePeriods, eq(hrEmploymentServicePeriods.employmentId, hrEmployments.id))
    .where(and(eq(hrEmployments.id, employmentId), eq(hrEmployments.personKind, "employee"))).limit(1);
  if (!employee?.userId) throw new HrError(404, "找不到正式員工任職資料。");
  return employee;
}

/** 不把待審申請當作零元；同一檢查也在一般薪資試算及確定發放時執行。 */
export async function getHrOffboardingChecks(db: Database, employmentId: string, lastDay: string): Promise<HrOffboardingCheck[]> {
  assertDate(lastDay, "契約最後一天");
  const end = offboardingNextDay(lastDay);
  const endUtc = taipeiMidnightUtc(end);
  const result = await db.all<{ pendingLeave: number; pendingOvertime: number; pendingCorrection: number; futureLeave: number; futureOvertime: number; compensatory: number; insurance: number; missingPunch: number; drafts: number }>(sql`SELECT
    (SELECT count(*) FROM hr_leave_requests WHERE employment_id=${employmentId} AND status='pending') AS pendingLeave,
    (SELECT count(*) FROM hr_overtime_requests WHERE employment_id=${employmentId} AND status='pending') AS pendingOvertime,
    (SELECT count(*) FROM hr_form_requests WHERE employment_id=${employmentId} AND status='pending') AS pendingCorrection,
    ((SELECT count(*) FROM hr_leave_requests WHERE employment_id=${employmentId} AND status='draft') + (SELECT count(*) FROM hr_overtime_requests WHERE employment_id=${employmentId} AND status='draft') + (SELECT count(*) FROM hr_form_requests WHERE employment_id=${employmentId} AND status='draft')) AS drafts,
    (SELECT count(*) FROM hr_leave_requests WHERE employment_id=${employmentId} AND status='approved' AND ends_on > ${end}) AS futureLeave,
    (SELECT count(*) FROM hr_overtime_requests WHERE employment_id=${employmentId} AND status='approved' AND coalesce(actual_end, requested_end) > ${endUtc}) AS futureOvertime,
    (SELECT count(*) FROM hr_overtime_requests WHERE employment_id=${employmentId} AND status='approved' AND settlement_kind='compensatory') AS compensatory,
    (SELECT count(*) FROM hr_insurance_versions WHERE employment_id=${employmentId} AND voided_at IS NULL AND status='enrolled'
      AND (valid_to IS NULL OR valid_to > ${lastDay})) AS insurance,
    (SELECT count(*) FROM (SELECT substr(datetime(occurred_at, '+8 hours'), 1, 10) AS day FROM hr_clock_events
      WHERE employment_id=${employmentId} AND occurred_at < ${endUtc} AND occurred_at >= ${taipeiMidnightUtc(`${lastDay.slice(0, 7)}-01`)}
      GROUP BY day HAVING count(*)=1)) AS missingPunch`);
  const row = result[0]!;
  const [departure] = await db.select().from(hrOffboardings).where(eq(hrOffboardings.employmentId, employmentId)).limit(1);
  const severanceNeedsReview = departure ? await hrSeveranceNeedsReview(db, employmentId, departure.reason, departure.lastDay, departure.severanceCalculationJson) : false;
  const bonusNeedsReview = departure ? await hrOffboardingBonusNeedsReview(db, employmentId, departure.lastDay, departure.bonusCalculationJson) : false;
  return [
    { key: "bonus_source", label: "離職獎金來源已變更（須重新覆核績效／獎金）", count: bonusNeedsReview ? 1 : 0, blocking: !departure?.paidOn, href: `/hr/employees/${encodeURIComponent(employmentId)}#employee-offboarding` },
    { key: "severance_source", label: "資遣費年資／歷史薪資來源已變更（須重新覆核結算金額）", count: severanceNeedsReview ? 1 : 0, blocking: !departure?.paidOn, href: `/hr/employees/${encodeURIComponent(employmentId)}#employee-offboarding` },
    { key: "leave", label: "未完成請假申請", count: row.pendingLeave, blocking: true, href: "/hr/requests" },
    { key: "overtime", label: "未完成加班申請", count: row.pendingOvertime, blocking: true, href: "/hr/requests" },
    { key: "correction", label: "未完成補打卡申請", count: row.pendingCorrection, blocking: true, href: "/hr/requests" },
    { key: "future_leave", label: "離職日後的已核准請假（須取消或更正）", count: row.futureLeave, blocking: true, href: "/hr/requests" },
    { key: "future_overtime", label: "離職日後的已核准加班（須更正或取消）", count: row.futureOvertime, blocking: true, href: "/hr/requests" },
    { key: "missing_punch", label: "當月只有單次打卡的日期", count: row.missingPunch, blocking: true, href: "/hr/attendance-records" },
    { key: "insurance", label: "尚未結束的加保版本（請先辦理系統退保）", count: row.insurance, blocking: true, href: "/hr/insurance" },
    { key: "drafts", label: "尚未送出的草稿（未納入計算，須人工確認實際假勤）", count: row.drafts, blocking: false, href: "/hr/requests" },
    { key: "compensatory", label: "歷史補休加班（須人工核對使用及折現）", count: row.compensatory, blocking: false, href: "/hr/requests" },
  ];
}

export async function assertHrOffboardingsReady(db: Database, employmentIds: readonly string[], periodKey: string) {
  for (const employmentId of employmentIds) {
    const [departure] = await db.select({ lastDay: hrOffboardings.lastDay }).from(hrOffboardings).where(eq(hrOffboardings.employmentId, employmentId)).limit(1);
    if (!departure || departure.lastDay.slice(0, 7) !== periodKey) continue;
    const blockers = (await getHrOffboardingChecks(db, employmentId, departure.lastDay)).filter((check) => check.blocking && check.count > 0);
    if (blockers.length) throw new HrError(409, `離職結算尚有待辦：${blockers.map((check) => `${check.label} ${check.count} 筆`).join("、")}。請處理後重新試算。`);
  }
}

export async function getHrOffboarding(db: Database, employmentId: string, requestedLastDay?: string) {
  const employee = await employmentForOffboarding(db, employmentId);
  const [departure] = await db.select().from(hrOffboardings).where(eq(hrOffboardings.employmentId, employmentId)).limit(1);
  const lastDay = departure?.lastDay ?? requestedLastDay ?? formatTaipeiDate(new Date());
  assertDate(lastDay, "契約最後一天");
  const [compensation] = await db.select().from(hrCompensationVersions).where(and(eq(hrCompensationVersions.employmentId, employmentId), sql`${hrCompensationVersions.voidedAt} IS NULL`, sql`${hrCompensationVersions.validFrom} <= ${lastDay}`, sql`(${hrCompensationVersions.validTo} IS NULL OR ${hrCompensationVersions.validTo} > ${lastDay})`)).orderBy(desc(hrCompensationVersions.validFrom)).limit(1);
  const items = compensation ? await db.select().from(hrCompensationItems).where(eq(hrCompensationItems.compensationVersionId, compensation.id)) : [];
  const checks = await getHrOffboardingChecks(db, employmentId, lastDay);
  const runs = await db.select({ runId: hrPayrollRuns.id, status: hrPayrollRuns.status, netMinor: hrPayslips.netMinor, createdAt: hrPayrollRuns.createdAt, withdrawn: sql<number>`EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=${hrPayrollRuns.id} AND w.person_kind='employee' AND w.person_id=${employmentId}) OR EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=${hrPayrollRuns.id})`, closed: sql<number>`EXISTS (SELECT 1 FROM hr_payroll_closed_employees c WHERE c.payroll_run_id=${hrPayrollRuns.id} AND c.employment_id=${employmentId})` }).from(hrPayslips)
    .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayslips.payrollRunId)).innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(and(eq(hrPayslips.employmentId, employmentId), eq(hrPayrollPeriods.periodKey, lastDay.slice(0, 7)))).orderBy(desc(hrPayrollRuns.versionNumber));
  return { employee, departure: departure ?? null, lastDay, checks, runs, suggestedAnnualLeaveMonthlyWageMinor: compensation?.payBasis === "monthly" ? compensation.baseAmountMinor + items.filter((item) => item.itemKind === "fixed" && item.amountBasis === "monthly").reduce((sum, item) => sum + item.amountMinor, 0) : null };
}

export async function createHrOffboarding(db: Database, employmentId: string, input: HrOffboardingInput, actor: HrActor) {
  assertDate(input.lastDay, "契約最後一天");
  validatePlan(input);
  if (!["resignation", "severance", "other"].includes(input.reason) || !input.note.trim() || input.note.length > 1000 || input.reviewed !== true || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new HrError(400, "請確認離職原因、說明、版本及結算覆核聲明。 ");
  if (input.lastDay > formatTaipeiDate(new Date())) throw new HrError(400, "本版僅支援今天或過去日期的即時離職，不會預約未來停權。 ");
  if (input.deferredBonusDueOn && input.deferredBonusDueOn < input.lastDay) throw new HrError(400, "待補發核算日期不能早於離職日。 ");
  const employee = await employmentForOffboarding(db, employmentId);
  if (employee.archivedAt || employee.revision !== input.revision) throw new HrError(409, "員工已不在職或資料已變更，請重新整理。 ");
  if (!employee.serviceStartOn || input.lastDay < employee.serviceStartOn) throw new HrError(400, "請先設定服務年資起算日；離職日不能早於起算日。 ");
  if (employee.userId === actor.id) throw new HrError(409, "不能替自己辦理離職，請交由另一位管理者操作。 ");
  // 避免已結帳月份被追溯縮短；未結帳試算也先刪除，不能留下仍可能覆核的整月舊結果。
  const [existingPayroll] = await db.select({ id: hrPayrollRuns.id }).from(hrPayslips)
    .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayslips.payrollRunId)).innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(and(eq(hrPayslips.employmentId, employmentId), sql`${hrPayrollPeriods.periodKey} >= ${input.lastDay.slice(0, 7)}`)).limit(1);
  if (existingPayroll) throw new HrError(409, "離職月份或之後已有薪資試算／結帳紀錄。請先處理既有紀錄，再辦理離職，避免重複或覆寫已發金額。 ");
  const severance = await resolveHrSeverance(db, employmentId, input.lastDay, input.reason, input.severanceCalculation, input.severanceMinor);
  const bonus = await resolveHrOffboardingBonus(db, employmentId, input.lastDay, input);
  const end = offboardingNextDay(input.lastDay);
  const statements = [
    sql`UPDATE hr_employments SET archived_at=CURRENT_TIMESTAMP, revision=revision+1, updated_at=CURRENT_TIMESTAMP
      WHERE id=${employmentId} AND archived_at IS NULL AND revision=${input.revision}
      AND NOT EXISTS (SELECT 1 FROM hr_payslips p JOIN hr_payroll_runs r ON r.id=p.payroll_run_id JOIN hr_payroll_periods m ON m.id=r.payroll_period_id WHERE p.employment_id=${employmentId} AND m.period_key >= ${input.lastDay.slice(0, 7)})
      AND NOT EXISTS (SELECT 1 FROM hr_payroll_jobs j WHERE j.status IN ('queued', 'calculating')
        AND json_extract(j.calculation_input_json, '$.periodKey') >= ${input.lastDay.slice(0, 7)}
        AND (json_type(j.calculation_input_json, '$.employeeUserIds') IS NULL OR json_type(j.calculation_input_json, '$.employeeUserIds') = 'null'
          OR EXISTS (SELECT 1 FROM json_each(j.calculation_input_json, '$.employeeUserIds') WHERE value=${employee.userId}))) RETURNING id`,
    sql`UPDATE users SET status='disabled', invitation_token_hash=NULL, invitation_expires_at=NULL, updated_at=CURRENT_TIMESTAMP
      WHERE id=${employee.userId} AND (NOT EXISTS (SELECT 1 FROM user_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.user_id=${employee.userId} AND r.role_key='admin')
        OR EXISTS (SELECT 1 FROM users u JOIN user_role_assignments a ON a.user_id=u.id JOIN roles r ON r.id=a.role_id WHERE u.id<>${employee.userId} AND u.status='active' AND r.role_key='admin')) RETURNING id`,
    sql`UPDATE auth_device_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=${employee.userId} AND revoked_at IS NULL RETURNING id`,
    sql`INSERT INTO hr_offboardings (employment_id, last_day, reason, note, annual_leave_monthly_wage_minor, bonus_minor, bonus_calculation_json, severance_minor, severance_calculation_json, notice_pay_minor, calculation_basis, deferred_bonus_note, deferred_bonus_due_on, created_by)
      VALUES (${employmentId}, ${input.lastDay}, ${input.reason}, ${input.note.trim()}, ${input.annualLeaveMonthlyWageMinor}, ${bonus.finalMinor}, ${JSON.stringify(bonus)}, ${severance.finalMinor}, ${JSON.stringify(severance)}, ${input.noticePayMinor}, ${input.calculationBasis.trim()}, ${input.deferredBonusNote.trim()}, ${input.deferredBonusDueOn}, ${actor.id}) RETURNING employment_id`,
    sql`UPDATE hr_employee_scopes SET valid_to=${end}, revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE employment_id=${employmentId} AND valid_from < ${end} AND (valid_to IS NULL OR valid_to > ${end}) RETURNING id`,
    sql`UPDATE hr_employee_attendance_locations SET valid_to=${end}, revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE employment_id=${employmentId} AND valid_from < ${end} AND (valid_to IS NULL OR valid_to > ${end}) RETURNING id`,
  ];
  await writeHrMutation(db, statements, employmentId, actor, "employee_offboarded", "離職資料已變更、已有薪資試算／背景工作，或帳號是最後一位管理者，請確認後重試。", { allowEmptyMutationIndexes: new Set([2, 4, 5]), activity: { summary: "辦理離職並停用帳號", payload: { employmentId, lastDay: input.lastDay, reason: input.reason, userId: employee.userId, severance, bonus } } });
  return { id: employmentId };
}

export async function updateHrOffboardingPlan(db: Database, employmentId: string, input: HrOffboardingPlan & { revision: number; reviewed: boolean }, actor: HrActor) {
  validatePlan(input);
  const [departure] = await db.select().from(hrOffboardings).where(eq(hrOffboardings.employmentId, employmentId)).limit(1);
  if (!departure) throw new HrError(404, "找不到離職案件。 ");
  if (input.reviewed !== true || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new HrError(400, "請確認版本與結算覆核聲明。 ");
  if (input.deferredBonusDueOn && input.deferredBonusDueOn < departure.lastDay) throw new HrError(400, "待補發核算日期不能早於離職日。 ");
  const severance = await resolveHrSeverance(db, employmentId, departure.lastDay, departure.reason, input.severanceCalculation, input.severanceMinor);
  const bonus = await resolveHrOffboardingBonus(db, employmentId, departure.lastDay, input);
  await writeHrMutation(db, sql`UPDATE hr_offboardings SET annual_leave_monthly_wage_minor=${input.annualLeaveMonthlyWageMinor}, bonus_minor=${bonus.finalMinor}, bonus_calculation_json=${JSON.stringify(bonus)}, severance_minor=${severance.finalMinor}, severance_calculation_json=${JSON.stringify(severance)}, notice_pay_minor=${input.noticePayMinor}, calculation_basis=${input.calculationBasis.trim()}, deferred_bonus_note=${input.deferredBonusNote.trim()}, deferred_bonus_due_on=${input.deferredBonusDueOn}, revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE employment_id=${employmentId} AND revision=${input.revision} AND paid_run_id IS NULL AND ${payrollAdjustmentCanEdit(employmentId, departure.lastDay.slice(0, 7))} RETURNING employment_id`, employmentId, actor, "offboarding_plan_updated", "離職結算已確定發放或版本已變更，不能修改；請先處理原試算。", { activity: { summary: "離職結算覆核金額更新", payload: { severance, bonus } } });
  return { id: employmentId };
}

export async function recordHrOffboardingPayment(db: Database, employmentId: string, input: { runId: string; paidOn: string; paymentReference: string; revision: number }, actor: HrActor) {
  assertDate(input.paidOn, "付款日");
  if (input.paidOn > formatTaipeiDate(new Date()) || !input.paymentReference.trim() || input.paymentReference.length > 200) throw new HrError(400, "請填寫已付款日期及付款憑證（最多 200 字），不可預記未來付款。 ");
  const [departure] = await db.select().from(hrOffboardings).where(eq(hrOffboardings.employmentId, employmentId)).limit(1);
  if (!departure) throw new HrError(404, "找不到離職案件。 ");
  if (input.paidOn < departure.lastDay) throw new HrError(400, "最後結算付款日不能早於契約最後一天。 ");
  await writeHrMutation(db, sql`UPDATE hr_offboardings SET paid_run_id=${input.runId}, paid_on=${input.paidOn}, payment_reference=${input.paymentReference.trim()}, paid_by=${actor.id}, revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE employment_id=${employmentId} AND revision=${input.revision} AND paid_run_id IS NULL
      AND EXISTS (SELECT 1 FROM hr_payroll_closed_employees c JOIN hr_payroll_runs r ON r.id=c.payroll_run_id WHERE c.employment_id=${employmentId} AND c.period_key=${departure.lastDay.slice(0, 7)} AND c.payroll_run_id=${input.runId} AND r.status IN ('ready', 'closed')
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=r.id)
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=r.id AND w.person_kind='employee' AND w.person_id=${employmentId}) AND EXISTS (SELECT 1 FROM hr_payslips p WHERE p.payroll_run_id=r.id AND p.employment_id=${employmentId} AND p.net_minor >= 0)) RETURNING employment_id`, employmentId, actor, "offboarding_payment_recorded", "必須先確定發放正確的離職薪資，或付款已登記／版本已變更。", { activity: { summary: "離職結算付款已登記", payload: { runId: input.runId, paidOn: input.paidOn } } });
  return { id: employmentId };
}

export async function assertHrOffboardingPaymentNotRecorded(db: Database, runId: string, employmentId?: string) {
  const [payment] = await db.select({ id: hrOffboardings.employmentId }).from(hrOffboardings).where(and(eq(hrOffboardings.paidRunId, runId), employmentId ? eq(hrOffboardings.employmentId, employmentId) : undefined)).limit(1);
  if (payment) throw new HrError(409, "此離職結算已有實際付款紀錄，不能刪除或撤回；差額請另行補發並保留付款軌跡。 ");
}
