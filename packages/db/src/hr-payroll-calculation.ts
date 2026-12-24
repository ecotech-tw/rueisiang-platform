import { and, asc, count, desc, eq, like, or, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import type { HrOffboardingBonusInput, HrOffboardingBonusItem, HrOffboardingBonusEstimate, HrOffboardingBonusSnapshot } from "./hr-offboarding-bonus-fields.js";
import { parseDbTimestamp } from "./db-timestamp.js";
import { assertHrOffboardingsReady, assertHrOffboardingPaymentNotRecorded, offboardingNextDay } from "./hr-offboarding.js";
import { hrOffboardings } from "./schema/hr-offboarding.js";
import { inJsonArray, jsonArrayValues } from "./sql-lists.js";
import { activityRow } from "./activity.js";
import { buildHrAnnualLeaveSettlementMutations, buildHrAnnualLeaveSettlementReversalMutations, ensureHrAnnualLeaveEntitlements, listHrAnnualLeaveSettlementCandidates } from "./hr-annual-leave.js";
import { calculateHrLeaveWorkdayBreakdown, type HrLeaveWorkdayBreakdown } from "./hr-leave.js";
import { calendarSpecialAppliesToScope, resolveCalendarSpecials, resolveDayTypes } from "./hr-calendar.js";
import { listHrMonthlyEntriesForPayroll } from "./hr-monthly-data.js";
import { calculateHrInsuranceEmployeeBreakdown, hasCompleteHrInsuranceContributionRules, listHrInsuranceContributionRules, resolveHrInsuranceContributionRules } from "./hr-payroll.js";
import { listHrPayrollAdjustmentsForPeriod } from "./hr-payroll-adjustments.js";
import { listHrSpecialWorkdaysForPayroll, parseSpecialWorkdayAllowanceSnapshot, payrollSpecialWorkdaySourceStatements } from "./hr-special-workdays.js";
import { payrollRequestSourceStatements } from "./hr-payroll-request-sources.js";
import { HrError, getHrWorkerAccount, hrEmployeeName, hrEmployableUser, writeHrMutation, type HrActor } from "./hr-people.js";
import { listEffectiveDailyPayouts } from "./report-data.js";
import { activityEvents } from "./schema/activity.js";
import { hrClockEvents } from "./schema/hr-attendance.js";
import {
  hrBonusPolicies,
  hrBonusPolicyMembers,
  hrBonusPolicyVersionScopes,
  hrBonusPolicyVersions,
  type HrBonusPolicyMember,
  type HrBonusPolicyVersion,
} from "./schema/hr-bonus.js";
import {
  hrAnnualLeaveEntitlements,
  hrAnnualLeaveLedger,
  hrCompensationItems,
  hrCompensationVersions,
  hrWorkerCompensationVersions,
  hrMonthlyHourlyEntries,
  hrMonthlyLeaveEntries,
  hrInsuranceVersions,
  hrLeaveRequests,
} from "./schema/hr-payroll.js";
import {
  hrPayrollClosedEmployees,
  hrPayrollJobs,
  hrPayrollPeriods,
  hrPayrollRecordWithdrawals,
  hrPayrollRunEmployees,
  hrPayrollRuns,
  hrPayrollWithdrawals,
  hrPayrollWorkerResults,
  hrPayslipCompensationLinks,
  hrPayslipInsuranceLinks,
  hrPayslipLines,
  hrPayslips,
  hrPayrollRecordItems,
  hrPayrollAdjustmentItems,
  hrPayrollAdjustments,
} from "./schema/hr-payroll-runs.js";
import { hrEmploymentServicePeriods, hrEmployments, hrWorkerAccountLinks } from "./schema/hr-people.js";
import { hrEmploymentAttendanceSettings } from "./schema/hr-attendance.js";
import { hrCalendarDayScopes, hrCalendarDays, hrOvertimeRequests, hrScheduleEntries, hrScheduleVersions, hrScheduleWorkerEntries, hrScheduleWorkers, hrShiftVersions, hrSpecialWorkdayAssignments, hrSpecialWorkdayRules, hrWorkerOvertimeRequests } from "./schema/hr-scheduling.js";
import { users } from "./schema/auth.js";
import { formatTaipeiDate, taipeiDateFromUtcWallClock, taipeiMidnightUtc } from "./taipei-time.js";
import { scopes, reportPayoutDaily, reportRuns } from "./schema/reports.js";

const PPM = 1_000_000;
/** 獎金規則明定以新臺幣元四捨五入，金額本身以分保存，所以先除 100 再乘回去。 */
function roundToDollar(rawMinor: number) { return Math.max(0, Math.round(rawMinor / 100) * 100); }
/** 非負整數除法四捨五入（.5 進位）。 */
function roundHalfUpDiv(numerator: bigint, denominator: bigint) { return (numerator * 2n + denominator) / (denominator * 2n); }

type PayrollCalculationPart = { formula: string; amountMinor: number };

/*
 * 薪資明細會被保存成歷史快照；公式文字也在這裡一起生成，前端只負責呈現，
 * 不在另一個地方重複一份可能和試算引擎走歪的算法。公式保留到分，讓顯示的乘法不會因為先四捨五入成整元而失真；
 * 實際加總仍然只用分，薪資頁的主金額則沿用整元顯示。
 */
function payrollFormulaMoney(amountMinor: number) {
  const absoluteMinor = Math.abs(amountMinor);
  const whole = Math.floor(absoluteMinor / 100).toLocaleString("zh-TW");
  const cents = absoluteMinor % 100;
  return `NT$ ${amountMinor < 0 ? "−" : ""}${whole}${cents ? `.${String(cents).padStart(2, "0")}` : ""}`;
}
function payrollFormulaPercent(ratePpm: number) {
  return `${(ratePpm / 10_000).toFixed(4).replace(/\.?0+$/, "")}%`;
}
function payrollFormulaHours(hours: number) {
  return hours.toFixed(2).replace(/\.?0+$/, "");
}

function payrollLeaveHoursSummary(hoursByType: Map<string, number>) {
  return [...hoursByType.entries()]
    .map(([leaveType, minutes]) => ({ leaveType, hours: Math.round(minutes / 60 * 100) / 100 }))
    .filter((item) => item.hours > 0)
    .sort((left, right) => left.leaveType.localeCompare(right.leaveType, "zh-Hant-TW"));
}

function payrollFormulaTotal(parts: PayrollCalculationPart[], totalMinor: number) {
  const expression = parts.map((part) => part.formula).join(" + ");
  return `${expression || "依薪資規則計算"} = ${payrollFormulaMoney(totalMinor)}`;
}
const PAYROLL_DEMO_WARNING = "本版未計算勞健保扣款：員工尚未建立有效的加保版本。";
const PAYROLL_RUN_NAME_MAX_LENGTH = 20;
const PAYROLL_RUN_NAME_ELLIPSIS = "...";
const PAYROLL_ENGINE_VERSION = "hr-payroll-demo-v13";
const offboardingLastDay = sql<string | null>`(SELECT last_day FROM hr_offboardings WHERE employment_id=${hrEmployments.id})`;
const offboardingSourceFields = {
  employmentId: hrOffboardings.employmentId, lastDay: hrOffboardings.lastDay, reason: hrOffboardings.reason,
  annualLeaveMonthlyWageMinor: hrOffboardings.annualLeaveMonthlyWageMinor, bonusMinor: hrOffboardings.bonusMinor, bonusCalculationJson: hrOffboardings.bonusCalculationJson,
  severanceMinor: hrOffboardings.severanceMinor, severanceCalculationJson: hrOffboardings.severanceCalculationJson, noticePayMinor: hrOffboardings.noticePayMinor,
  calculationBasis: hrOffboardings.calculationBasis, deferredBonusNote: hrOffboardings.deferredBonusNote, deferredBonusDueOn: hrOffboardings.deferredBonusDueOn,
};
function payrollEligibleEmployment(period: { start: string; end: string }) {
  return sql`((${hrEmployments.archivedAt} IS NULL AND ${hrEmployableUser}) OR (${offboardingLastDay} >= ${period.start}))`;
}
const displayName = hrEmployeeName;

function shortenPayrollRunName(value: string): string {
  const characters = Array.from(value);
  return characters.length > PAYROLL_RUN_NAME_MAX_LENGTH
    ? `${characters.slice(0, PAYROLL_RUN_NAME_MAX_LENGTH - PAYROLL_RUN_NAME_ELLIPSIS.length).join("")}${PAYROLL_RUN_NAME_ELLIPSIS}`
    : value;
}

function suggestedPayrollRunName(employeeUserIds: string[] | null | undefined, workerIds: string[] | null | undefined, peopleNames: string[]): string {
  if ((employeeUserIds === undefined || employeeUserIds === null) && (workerIds === undefined || workerIds === null)) return "全體員工";
  const names = peopleNames.map((name) => name.trim()).filter(Boolean).join("、");
  return shortenPayrollRunName(names || "指定人員");
}

interface PayrollCalculationInputSnapshot {
  periodKey?: unknown;
  requestId?: unknown;
  attendanceMode?: unknown;
  runName?: unknown;
  employeeUserIds?: unknown;
  workerIds?: unknown;
}

function parsePayrollCalculationInput(value: string): PayrollCalculationInputSnapshot {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as PayrollCalculationInputSnapshot : {};
  } catch {
    return {};
  }
}

function payrollEmployeeUserIdsFromInput(input: PayrollCalculationInputSnapshot): string[] | null | undefined {
  return Array.isArray(input.employeeUserIds)
    ? input.employeeUserIds.filter((item): item is string => typeof item === "string")
    : input.employeeUserIds === null ? null : undefined;
}

function payrollWorkerIdsFromInput(input: PayrollCalculationInputSnapshot): string[] | null | undefined {
  return Array.isArray(input.workerIds)
    ? input.workerIds.filter((item): item is string => typeof item === "string")
    : input.workerIds === null ? null : undefined;
}

function payrollRunNameFromInput(value: string, peopleNames: string[] = []): string {
  const input = parsePayrollCalculationInput(value);
  if (typeof input.runName === "string" && input.runName.trim()) return input.runName.trim();
  return suggestedPayrollRunName(payrollEmployeeUserIdsFromInput(input), payrollWorkerIdsFromInput(input), peopleNames);
}

type HrPayrollEmployeeFilter = "all" | "general" | "scheduled";

export interface HrPayrollCalculationInput {
  periodKey: string;
  payDate?: string;
  runName?: string;
  employeeUserIds?: string[];
  /** 未提供時沿用舊 API 行為，納入該期間所有已發布排班的支援人員；提供空陣列代表不納入支援人員。 */
  workerIds?: string[];
  attendanceMode?: HrPayrollEmployeeFilter;
  requestId?: string;
  monthlyDivisorDays?: number;
  standardDailyHours?: number;
}

export interface HrPayrollLineResult {
  lineKey: string;
  direction: "earning" | "deduction";
  amountMinor: number;
  quantitySeconds?: number;
  explanation: Record<string, unknown>;
}

export interface HrPayrollEmployeeResult {
  employmentId: string;
  employeeUserId: string;
  employeeNumber: string;
  employeeName: string;
  lines: HrPayrollLineResult[];
  earningMinor: number;
  deductionMinor: number;
  netMinor: number;
  attendanceDays: number;
  missingPunchDays: number;
}

export interface HrPayrollRunResult {
  runId: string;
  runName: string;
  periodKey: string;
  payDate: string | null;
  status: "ready" | "closed";
  engineVersion: string;
  withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null;
  employees: HrPayrollEmployeeResult[];
  workers: Array<{ workerId: string; workerName: string; payBasis: "monthly" | "daily" | "hourly" | "mixed"; scheduledDays: number; amountMinor: number; lines: HrPayrollLineResult[]; overtimeMinor?: number; overtimeSeconds?: number; overtimeExplanation?: Record<string, unknown>; typhoonStopDays: number; typhoonStopPayMinor: number; compensationVersionId: string | null; scheduleAllocationDetails: ScheduleAllocationDetail[] }>;
  warnings: string[];
}

export type HrPayrollProgressPhase = "preparing" | "calculating_workers" | "calculating_employees" | "persisting";
export interface HrPayrollProgress {
  phase: HrPayrollProgressPhase;
  expectedCount: number;
  completedCount: number;
}
export interface HrPayrollCalculationOptions {
  onProgress?: (progress: HrPayrollProgress) => Promise<void> | void;
}

/** D1 對薪資試算輸入快照的硬上限；背景工作與同步 fallback 必須使用同一個值。 */
export const HR_PAYROLL_CALCULATION_INPUT_JSON_MAX_LENGTH = 10_000;

export interface HrPayrollEmployeeHistory {
  runId: string;
  runName: string;
  periodKey: string;
  versionNumber: number;
  payDate: string | null;
  employmentId: string;
  employeeNumber: string;
  employeeName: string;
  earningMinor: number;
  deductionMinor: number;
  netMinor: number;
  closedAt: string;
}

export const HR_PAYROLL_RECORD_PAGE_SIZES = [10, 25, 50, 100] as const;
export type HrPayrollRecordStatus = "all" | "unsettled" | "closed" | "withdrawn";
export type HrPayrollRecordPersonKind = "all" | "employee" | "worker";
export type HrPayrollRecordPayBasis = "all" | "monthly" | "daily" | "hourly" | "mixed";

export interface HrPayrollRecordListQuery {
  page: number;
  pageSize: number;
  search: string;
  periodKey: string;
  status: HrPayrollRecordStatus;
  personKind: HrPayrollRecordPersonKind;
  payBasis: HrPayrollRecordPayBasis;
}

export interface HrPayrollRecord {
  recordId: string;
  personKind: "employee" | "worker";
  personId: string;
  personNumber: string | null;
  personName: string;
  payBasis: "monthly" | "daily" | "hourly" | "mixed" | null;
  runId: string;
  runName: string;
  versionNumber: number;
  periodKey: string;
  payDate: string | null;
  status: "unsettled" | "closed" | "withdrawn";
  withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null;
  earningMinor: number;
  deductionMinor: number;
  netMinor: number;
  createdAt: string;
  closedAt: string | null;
}

export interface HrPayrollRecordCounts {
  total: number;
  unsettled: number;
  closed: number;
  withdrawn: number;
}

export type HrPayrollRecordRow = Omit<HrPayrollRecord, "runName" | "payBasis" | "status" | "closedAt"> & {
  runNameInput: string;
  payBasis: string | null;
  recordStatus: "unsettled" | "closed" | "withdrawn";
  closedAt: string | null;
  withdrawalReason: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
};

export interface HrPayrollRecordReference {
  runId: string;
  personKind: "employee" | "worker";
  personId: string;
}

/** 舊版在發放紀錄上追加的加扣項；只讀相容歷史資料，新流程不再建立。 */
export interface HrPayrollRecordItemView {
  id: string;
  personKind: "employee" | "worker";
  personId: string;
  itemName: string;
  direction: "earning" | "deduction";
  amountMinor: number;
  reason: string;
  createdAt: string;
}

export interface HrPayrollRecordDetail {
  record: HrPayrollRecord;
  run: Pick<HrPayrollRunResult, "runId" | "runName" | "periodKey" | "payDate" | "engineVersion" | "warnings" | "withdrawal"> & { canDelete: boolean };
  employee: HrPayrollEmployeeResult | null;
  worker: HrPayrollRunResult["workers"][number] | null;
  items: HrPayrollRecordItemView[];
}

export type HrBonusKind = "team_performance" | "individual_performance";
export type HrBonusPerformancePeriod = "current_month" | "previous_month";

function normalizeBonusKind(value: string): HrBonusKind {
  return value === "individual_performance" ? "individual_performance" : "team_performance";
}

export interface HrBonusPolicyAssignmentInput {
  employeeUserId: string;
  weightUnits?: number;
}

export interface CreateHrBonusPolicyInput {
  name: string;
  /** 新 API 使用 scopeIds；scopeId 僅保留給既有客戶端。 */
  scopeIds?: string[];
  scopeId?: string;
  bonusKind: HrBonusKind;
  performancePeriod: HrBonusPerformancePeriod;
  ratePpm: number;
  guaranteeMinor: number;
  /** 舊 API：未提供 employeeAssignments 時一律以權重 1 建立。 */
  employeeUserIds?: string[];
  /** 團體績效可逐員工指定分配權重；個人績效仍會保存權重 1 以符合既有資料形狀。 */
  employeeAssignments?: HrBonusPolicyAssignmentInput[];
  assignmentValidFrom?: string;
}

export interface UpdateHrBonusPolicyInput extends CreateHrBonusPolicyInput {
  policyVersionId: string;
  validFrom: string;
}

export interface AssignHrBonusPolicyInput {
  policyVersionId: string;
  employeeUserId: string;
  validFrom: string;
  validTo?: string | null;
  weightUnits?: number;
}

function periodFromKey(periodKey: string): { periodKey: string; start: string; end: string; year: number; month: number } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(periodKey);
  if (!match) throw new HrError(400, "薪資月份必須是 YYYY-MM。 ");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const next = new Date(Date.UTC(year, month, 1));
  const start = `${periodKey}-01`;
  const end = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
  return { periodKey, start, end, year, month };
}

function previousPeriod(period: { year: number; month: number }): { start: string; end: string } {
  const startDate = new Date(Date.UTC(period.year, period.month - 2, 1));
  const endDate = new Date(Date.UTC(period.year, period.month - 1, 1));
  return { start: startDate.toISOString().slice(0, 10), end: endDate.toISOString().slice(0, 10) };
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateRange(start: string, end: string): string[] {
  const result: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor < last) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return result;
}

/**
 * 日支項目（餐費、交通補貼那類）這一天發不發。
 *
 * 一般辦公模式原本寫死「星期一到五」，跟打卡出缺勤那邊是同一條規則的第二份實作。
 * 兩邊分開維護的下場是補班日打卡說要上班、薪資卻不給那天的餐費，而且對不起來的
 * 只有那一天，月底才會被發現。現在兩邊都讀行事曆的日型。
 */
function dailyItemAppliesOnWorkday(attendanceMode: string, payBasis: "monthly" | "daily" | "hourly", date: string, scheduledDates: ReadonlySet<string>, specialDates: ReadonlySet<string>, workdayDates: ReadonlySet<string>): boolean {
  if (specialDates.has(date)) return true;
  if (payBasis === "daily" || attendanceMode === "scheduled") return scheduledDates.has(date);
  return workdayDates.has(date);
}

function overlapDays(start: string, end: string, from: string, to: string | null): string[] {
  const lower = start > from ? start : from;
  const upper = to && to < end ? to : end;
  return lower < upper ? dateRange(lower, upper) : [];
}

function scaleLeaveWorkdayBreakdown(breakdown: Map<string, HrLeaveWorkdayBreakdown>, storedDurationMinutes: number, capWorkMinutes = true) {
  const calculatedDurationMinutes = [...breakdown.values()].reduce((total, day) => total + day.workMinutes, 0);
  if (calculatedDurationMinutes <= 0) {
    if (storedDurationMinutes > 0) throw new HrError(409, "核准請假找不到可扣款的工作時段，請先確認請假期間的排班資料。 ");
    return breakdown;
  }
  // 舊單保留逐日工時上限；elapsed 新單不可逐張截斷，否則半薪假拆單會加倍扣款，改在同日合計後限制金額。
  const scale = Math.min(1, storedDurationMinutes / calculatedDurationMinutes);
  return new Map([...breakdown.entries()].map(([date, day]) => [date, {
    ...day,
    workMinutes: capWorkMinutes ? Math.min(day.standardMinutes, day.workMinutes * scale) : day.workMinutes * scale,
  }] as const));
}

async function payrollLeavesForPeriod(db: Database, candidates: Array<typeof hrLeaveRequests.$inferSelect>, period: { start: string; end: string }, breakdowns: Map<string, Map<string, HrLeaveWorkdayBreakdown>>) {
  const leaves: typeof candidates = [];
  for (const leave of candidates) {
    if (leave.calculationMode === "elapsed") {
      const breakdown = scaleLeaveWorkdayBreakdown(await calculateHrLeaveWorkdayBreakdown(db, leave), leave.durationMinutes, false);
      if (![...breakdown.keys()].some((date) => date >= period.start && date < period.end)) continue;
      breakdowns.set(leave.id, breakdown);
    }
    leaves.push(leave);
  }
  return leaves;
}

function secondsBetween(start: string, end: string): number {
  const seconds = Math.round(((parseDbTimestamp(end) ?? Number.NaN) - (parseDbTimestamp(start) ?? Number.NaN)) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0;
}
function utcWallClockMilliseconds(value: string): number {
  return parseDbTimestamp(value) ?? Number.NaN;
}
function canonicalUtcWallClock(milliseconds: number): string {
  return new Date(milliseconds).toISOString().slice(0, 19).replace("T", " ");
}
function nextDateOnly(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
type SpecialWorkdayOvertimeRule = { fromHalfHours: number; toHalfHours: number | null; rateKind: "fixed_hourly" | "multiplier"; fixedAmountMinor: number | null; multiplierPpm: number | null };
/** positionSeconds 是這一段在同一工作日累計加班裡的起點；沒被規則涵蓋的段落要靠它接著往下一順位的級距找。 */
type OvertimeRuleChunk = { seconds: number; positionSeconds: number; rule: SpecialWorkdayOvertimeRule | null };
function splitOvertimeByRules(seconds: number, rules: readonly SpecialWorkdayOvertimeRule[], elapsedSeconds = 0): OvertimeRuleChunk[] {
  if (!rules.length) return [{ seconds, positionSeconds: elapsedSeconds, rule: null }];
  const chunks: OvertimeRuleChunk[] = [];
  let consumedSeconds = 0;
  while (consumedSeconds < seconds) {
    const positionSeconds = elapsedSeconds + consumedSeconds;
    const halfHourIndex = Math.floor(positionSeconds / (30 * 60)) + 1;
    const rule = rules.find((item) => halfHourIndex >= item.fromHalfHours && (item.toHalfHours === null || halfHourIndex <= item.toHalfHours)) ?? null;
    const nextRule = rules.find((item) => item.fromHalfHours > halfHourIndex);
    const boundaryHalfHours = rule?.toHalfHours ?? (nextRule ? nextRule.fromHalfHours - 1 : null);
    const boundarySeconds = boundaryHalfHours === null ? Number.POSITIVE_INFINITY : boundaryHalfHours * 30 * 60;
    const chunkSeconds = Math.min(seconds - consumedSeconds, Math.max(1, boundarySeconds - positionSeconds));
    chunks.push({ seconds: chunkSeconds, positionSeconds, rule });
    consumedSeconds += chunkSeconds;
  }
  return chunks;
}
/*
 * 勞基法第 24 條：延長工時前 2 小時加給 1/3，再延長的時數加給 2/3。
 * 寫成跟特殊日同一種級距，才不會有兩套各自追蹤累計時數的切法。
 * 第一級用申請上凍結的倍率；第二級的 1⅔ 無條件進位到 ppm，不讓四捨五入後的金額低於法定下限。
 */
const STATUTORY_OVERTIME_SECOND_TIER_RATE_PPM = 1_666_667;
function statutoryOvertimeRules(firstTierRatePpm: number): SpecialWorkdayOvertimeRule[] {
  return [
    { fromHalfHours: 1, toHalfHours: 4, rateKind: "multiplier", fixedAmountMinor: null, multiplierPpm: firstTierRatePpm },
    { fromHalfHours: 5, toHalfHours: null, rateKind: "multiplier", fixedAmountMinor: null, multiplierPpm: STATUTORY_OVERTIME_SECOND_TIER_RATE_PPM },
  ];
}
function splitOvertimeByTaipeiDate(start: string, end: string): Array<{ date: string; seconds: number }> {
  const startMilliseconds = utcWallClockMilliseconds(start);
  const endMilliseconds = utcWallClockMilliseconds(end);
  if (!Number.isFinite(startMilliseconds) || !Number.isFinite(endMilliseconds) || endMilliseconds <= startMilliseconds) return [];
  const result: Array<{ date: string; seconds: number }> = [];
  let cursor = startMilliseconds;
  while (cursor < endMilliseconds) {
    const cursorValue = canonicalUtcWallClock(cursor);
    const date = taipeiDateFromUtcWallClock(cursorValue);
    const nextMidnight = utcWallClockMilliseconds(taipeiMidnightUtc(nextDateOnly(date)));
    const segmentEnd = Math.min(endMilliseconds, Number.isFinite(nextMidnight) && nextMidnight > cursor ? nextMidnight : endMilliseconds);
    result.push({ date, seconds: Math.round((segmentEnd - cursor) / 1000) });
    cursor = segmentEnd;
  }
  return result;
}
function scheduledHours(row: { standardMinutes?: number | null; breakMinutes?: number | null; startsAt: string; endsAt: string }) {
  const spanMinutes = secondsBetween(row.startsAt, row.endsAt) / 60;
  if (!spanMinutes) return 0;
  // standardMinutes 是發布排班時的計薪分鐘快照；休息不能讓計薪時數超過「時段扣休息」的上限。
  const breakMinutes = Number.isInteger(row.breakMinutes) ? Math.max(0, row.breakMinutes as number) : 0;
  const maximumPayableMinutes = Math.max(0, spanMinutes - breakMinutes);
  const configuredMinutes = Number.isInteger(row.standardMinutes) ? Math.max(0, row.standardMinutes as number) : maximumPayableMinutes;
  return Math.min(configuredMinutes, maximumPayableMinutes) / 60;
}

type SchedulePayrollRow = {
  id: string;
  personKind: "employee" | "worker";
  personId: string;
  archivedAt: string | null;
  scopeId: string;
  shiftTemplateId: string;
  shiftVersionId: string;
  shiftGroupId: string | null;
  workDate: string;
  startsAt: string;
  endsAt: string;
  standardMinutes: number;
  breakMinutes: number;
  requiredHeadcount: number;
  attendanceStatus: "scheduled" | "present" | "absent";
};

export interface ScheduleAllocationDetail {
  date: string;
  shiftGroupId: string | null;
  scopeId: string;
  shiftVersionId: string;
  requiredHeadcount: number;
  assignedCount: number;
  effectiveCount: number;
  attendanceStatus: "scheduled" | "present" | "absent";
  allocatedUnits: number;
  unitNumerator: number;
  unitDenominator: number;
  /** 歷史快照可能沒有這幾欄；新試算保存逐日敘薪方式、扣除休息後的工時與分配後計薪工時。 */
  payBasis?: "monthly" | "daily" | "hourly" | null;
  scheduledHours?: number;
  payableHours?: number;
  /** 時薪支援人員逐筆班別扣除的同據點重疊計薪時數。 */
  overlapDeductedHours?: number;
}

interface SchedulePayAllocation {
  detail: ScheduleAllocationDetail;
  row: SchedulePayrollRow;
}

function workerScheduleOverlapDeductions<T extends Pick<SchedulePayrollRow, "id" | "scopeId" | "startsAt" | "endsAt" | "standardMinutes" | "breakMinutes">>(rows: T[], allocatedUnitsFor: (row: T) => number) {
  const deductions = new Map<string, number>();
  const coveredByScope = new Map<string, Array<{ start: number; end: number; units: number }>>();
  const sorted = [...rows].sort((left, right) => left.startsAt.localeCompare(right.startsAt) || left.endsAt.localeCompare(right.endsAt) || left.id.localeCompare(right.id));
  for (const row of sorted) {
    const units = Math.max(0, allocatedUnitsFor(row));
    const start = utcWallClockMilliseconds(row.startsAt);
    const end = utcWallClockMilliseconds(row.endsAt);
    if (!units || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      deductions.set(row.id, 0);
      continue;
    }
    const covered = coveredByScope.get(row.scopeId) ?? [];
    const points = [...new Set([start, end, ...covered.flatMap((interval) => [Math.max(start, interval.start), Math.min(end, interval.end)]).filter((point) => point > start && point < end)])].sort((left, right) => left - right);
    let overlapHours = 0;
    for (let index = 0; index < points.length - 1; index += 1) {
      const segmentStart = points[index]!;
      const segmentEnd = points[index + 1]!;
      const existingUnits = Math.max(0, ...covered.filter((interval) => interval.start <= segmentStart && interval.end >= segmentEnd).map((interval) => interval.units));
      overlapHours += (segmentEnd - segmentStart) / 3_600_000 * Math.min(units, existingUnits);
    }
    deductions.set(row.id, Math.min(scheduledHours(row) * units, overlapHours));
    covered.push({ start, end, units });
    coveredByScope.set(row.scopeId, covered);
  }
  return deductions;
}

function scheduleAllocationGroupKey(row: Pick<SchedulePayrollRow, "scopeId" | "shiftTemplateId" | "workDate">) {
  // 重新發布會換群組 id，封存支援卻保留舊列；薪資須按同一據點／班別／日期合池，不能因發布批次或日型版本拆池。
  return `${row.scopeId}:${row.shiftTemplateId}:${row.workDate}`;
}

function greatestCommonDivisor(left: number, right: number) {
  while (right !== 0) {
    const remainder = left % right;
    left = right;
    right = remainder;
  }
  return left;
}

function roundScheduleAllocationAmount(amountMinor: number, numerator: number, denominator: number) {
  if (amountMinor <= 0 || numerator <= 0 || denominator <= 0) return 0;
  return Number(roundHalfUpDiv(BigInt(amountMinor) * BigInt(numerator), BigInt(denominator)));
}

function roundScheduleAllocationGroupAmounts(entries: Array<{ allocation: SchedulePayAllocation; amountMinor: number }>) {
  const amounts = new Map(entries.map(({ allocation }) => [allocation.row.id, 0]));
  const payableEntries = entries.filter(({ allocation, amountMinor }) => amountMinor > 0 && allocation.detail.unitNumerator > 0 && allocation.detail.unitDenominator > 0);
  if (!payableEntries.length) return amounts;

  // 同班有效人員共用分數；總額只捨入一次，餘數相同時依已保存的排班 id 決定，避免分批試算改變結果。
  const { unitNumerator, unitDenominator } = payableEntries[0]!.allocation.detail;
  const denominator = BigInt(unitDenominator);
  const shares = payableEntries.map(({ allocation, amountMinor }) => {
    const numerator = BigInt(amountMinor) * BigInt(unitNumerator);
    return { rowId: allocation.row.id, amountMinor: Number(numerator / denominator), remainder: numerator % denominator };
  });
  const totalNumerator = payableEntries.reduce((sum, { amountMinor }) => sum + BigInt(amountMinor) * BigInt(unitNumerator), 0n);
  const groupAmount = Number(roundHalfUpDiv(totalNumerator, denominator));
  const roundingUnits = groupAmount - shares.reduce((sum, share) => sum + share.amountMinor, 0);
  for (const share of shares) amounts.set(share.rowId, share.amountMinor);
  for (const share of [...shares].sort((left, right) => left.remainder === right.remainder ? left.rowId.localeCompare(right.rowId) : left.remainder > right.remainder ? -1 : 1).slice(0, roundingUnits)) {
    amounts.set(share.rowId, share.amountMinor + 1);
  }
  return amounts;
}

function covering<T extends { validFrom: string; validTo: string | null }>(rows: T[], date: string): T | undefined {
  return rows.filter((row) => row.validFrom <= date && (row.validTo === null || date < row.validTo)).sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
}

function insurancePeriodBoundaries(
  period: { start: string; end: string },
  rows: Array<{ scheme: string; validFrom: string; validTo: string | null }>,
  rules: Array<{ scheme: string; validFrom: string; validTo: string | null }>,
  scheme: "labor" | "health",
) {
  const boundaries = new Set([period.start, period.end]);
  for (const row of [...rows, ...rules]) {
    if (row.scheme !== scheme) continue;
    if (row.validFrom > period.start && row.validFrom < period.end) boundaries.add(row.validFrom);
    if (row.validTo !== null && row.validTo > period.start && row.validTo < period.end) boundaries.add(row.validTo);
  }
  return [...boundaries].sort();
}

function laborInsuranceCoverageDays(start: string, end: string, periodEnd: string, includeEnd = false) {
  // 勞保的大小月不是曆日天數：區間結束在下個月一日視為第 31 個邊界，
  // 讓 2/28 加保得到 30 - 28 + 1 = 3 日；月內 31 日是邊界，不應把前一段少算一天。
  const startDay = Math.min(Number(start.slice(8, 10)), 30);
  const endCalendarDay = Number(end.slice(8, 10));
  const endDay = end === periodEnd || endCalendarDay === 31 ? 31 : Math.min(endCalendarDay, 30);
  // 31 日已經是固定 30 日制的邊界；退保日為 31 日時不可再額外 +1。
  const includeBoundary = includeEnd && endCalendarDay !== 31;
  return Math.max(0, endDay - startDay + (includeBoundary ? 1 : 0));
}

function employeeSelected(employee: { employeeUserId: string; attendanceMode: string }, input: HrPayrollCalculationInput): boolean {
  if (input.employeeUserIds !== undefined && !input.employeeUserIds.includes(employee.employeeUserId)) return false;
  if (input.attendanceMode === "general") return employee.attendanceMode === "general";
  if (input.attendanceMode === "scheduled") return employee.attendanceMode === "scheduled";
  return true;
}

type MonthlyRestWorkdayAdjustment = {
  monthlyRestDays: number;
  expectedWorkDays: number;
  actualWorkDays: number;
  deltaDays: number;
};

/**
 * 月休是約定的基準，不是排班儲存時的硬限制：多排一天要補一天薪，少排一天要扣一天薪。
 * 未滿整月時本薪已走 30 日制按在職日數比例，月休基準也只看該期在職日，避免漏算或重複折算。
 */
function resolveMonthlyRestWorkdayAdjustment(
  employee: { attendanceMode: string; monthlyRestDays: number | null },
  employmentDaySet: ReadonlySet<string>,
  scheduledDates: ReadonlySet<string>,
  specialDates: ReadonlySet<string>,
): MonthlyRestWorkdayAdjustment | null {
  if (employee.attendanceMode !== "scheduled" || employee.monthlyRestDays === null || employmentDaySet.size === 0) return null;
  const workDates = new Set<string>();
  for (const date of scheduledDates) if (employmentDaySet.has(date)) workDates.add(date);
  for (const date of specialDates) if (employmentDaySet.has(date)) workDates.add(date);
  const monthlyRestDays = Math.min(Math.max(0, employee.monthlyRestDays), employmentDaySet.size);
  const expectedWorkDays = employmentDaySet.size - monthlyRestDays;
  const actualWorkDays = workDates.size;
  return { monthlyRestDays, expectedWorkDays, actualWorkDays, deltaDays: actualWorkDays - expectedWorkDays };
}

function ensureMoney(value: unknown, name: string, allowNegative = false): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || (!allowNegative && value < 0)) throw new HrError(400, `${name} 必須是非負整數金額（分）。`);
  return value;
}

function batchStatements<T>(statements: T[]): [T, ...T[]] {
  if (!statements.length) throw new Error("至少需要一個資料庫 statement。 ");
  return statements as [T, ...T[]];
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).sort().join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 0201 移除來源月份後，讓尚未結帳的舊快照仍可和新快照比較。 */
function comparablePayrollSnapshot(value: string): string {
  try {
    const snapshot = JSON.parse(value) as Record<string, unknown>;
    if (Array.isArray(snapshot.adjustments)) {
      snapshot.adjustments = snapshot.adjustments.map((adjustment) => {
        if (!adjustment || typeof adjustment !== "object" || Array.isArray(adjustment)) return adjustment;
        const { sourcePeriodKey: _sourcePeriodKey, ...withoutLegacySource } = adjustment as Record<string, unknown>;
        return withoutLegacySource;
      });
    }
    return stableJson(snapshot);
  } catch {
    return value;
  }
}

/**
 * 新版快照會加入多人班出勤資格需要的員工狀態與打卡；舊批次沒有這兩個欄位，
 * 不能因為部署計薪引擎就讓已經試算完成的舊批次全部無法結帳。
 */
function payrollSnapshotsMatch(currentValue: string, savedValue: string) {
  try {
    const current = JSON.parse(currentValue) as Record<string, unknown>;
    const saved = JSON.parse(savedValue) as Record<string, unknown>;
    const currentHasAllocationSnapshot = Object.hasOwn(current, "allocationEmploymentStates") && Object.hasOwn(current, "allocationClocks");
    const savedHasAllocationSnapshot = Object.hasOwn(saved, "allocationEmploymentStates") && Object.hasOwn(saved, "allocationClocks");
    if (currentHasAllocationSnapshot !== savedHasAllocationSnapshot) {
      delete current.allocationEmploymentStates;
      delete current.allocationClocks;
      delete saved.allocationEmploymentStates;
      delete saved.allocationClocks;
    }
    for (const key of ["allocationEmployeeCompensations", "allocationWorkerCompensations"]) {
      if (Object.hasOwn(current, key) !== Object.hasOwn(saved, key)) {
        delete current[key];
        delete saved[key];
      }
    }
    // 新欄位的預設值不代表舊來源變動；真正改用 elapsed 仍必須被比對出來。
    for (const snapshot of [current, saved]) {
      // 升級前缺鍵與新增 nullable 欄位的空值等價，實際核定資料仍須完整比對。
      if (Array.isArray(snapshot.offboardings)) snapshot.offboardings = snapshot.offboardings.map((departure) => {
        if (!departure || typeof departure !== "object" || Array.isArray(departure)) return departure;
        const value = { ...departure } as Record<string, unknown>;
        if (value.bonusCalculationJson === null) delete value.bonusCalculationJson;
        return value;
      });
      if (Array.isArray(snapshot.leaves)) snapshot.leaves = snapshot.leaves.map((leave) => {
        if (!leave || typeof leave !== "object" || Array.isArray(leave)) return leave;
        return { calculationMode: "work_segments", ...leave };
      });
    }
    return comparablePayrollSnapshot(JSON.stringify(current)) === comparablePayrollSnapshot(JSON.stringify(saved));
  } catch {
    return comparablePayrollSnapshot(currentValue) === comparablePayrollSnapshot(savedValue);
  }
}

/** 逐筆核定會消耗同批特休；只抵銷本批已核定 claim 的精確結清異動，其他來源仍完整比對。 */
async function snapshotBeforeOwnAnnualSettlements(db: Database, runId: string, currentValue: string, savedValue: string): Promise<string> {
  const rows = await db.select({ explanationJson: hrPayslipLines.explanationJson }).from(hrPayslipLines)
    .innerJoin(hrPayslips, eq(hrPayslips.id, hrPayslipLines.payslipId))
    .innerJoin(hrPayrollClosedEmployees, and(eq(hrPayrollClosedEmployees.payrollRunId, runId), eq(hrPayrollClosedEmployees.employmentId, hrPayslips.employmentId)))
    .where(and(eq(hrPayslips.payrollRunId, runId), eq(hrPayslipLines.lineKey, "annual_leave_settlement")));
  if (!rows.length) return currentValue;
  try {
    type AnnualSnapshot = { annualLeaveEntitlements: Array<typeof hrAnnualLeaveEntitlements.$inferSelect>; annualLeaveLedger: Array<typeof hrAnnualLeaveLedger.$inferSelect> };
    const current = JSON.parse(currentValue) as AnnualSnapshot;
    const saved = JSON.parse(savedValue) as AnnualSnapshot;
    if (!Array.isArray(current.annualLeaveEntitlements) || !Array.isArray(saved.annualLeaveEntitlements) || !Array.isArray(current.annualLeaveLedger) || !Array.isArray(saved.annualLeaveLedger)) return currentValue;
    for (const row of rows) {
      const explanation = JSON.parse(row.explanationJson) as { settlementItems?: Array<{ entitlementId: string; sourceKey: string; unusedHalfHours: number }> };
      if (!Array.isArray(explanation.settlementItems)) continue;
      for (const item of explanation.settlementItems) {
        if (!item || typeof item.entitlementId !== "string" || typeof item.sourceKey !== "string" || !Number.isSafeInteger(item.unusedHalfHours) || item.unusedHalfHours < 0) continue;
        const original = saved.annualLeaveEntitlements.find((entitlement) => entitlement.id === item.entitlementId);
        const settled = current.annualLeaveEntitlements.find((entitlement) => entitlement.id === item.entitlementId);
        if (!original || original.status !== "open" || original.settledAt !== null || !settled || settled.status !== "settled" || settled.settledAt === null) continue;
        const originalBalance = saved.annualLeaveLedger.filter((entry) => entry.entitlementId === item.entitlementId).reduce((sum, entry) => sum + entry.deltaHalfHours, 0);
        if (originalBalance !== item.unusedHalfHours || saved.annualLeaveLedger.some((entry) => entry.sourceKey === item.sourceKey)) continue;
        if (item.unusedHalfHours > 0) {
          const ownSettlement = current.annualLeaveLedger.find((entry) => entry.sourceKey === item.sourceKey && entry.entitlementId === item.entitlementId && entry.entryKind === "settlement" && entry.deltaHalfHours === -item.unusedHalfHours && entry.leaveRequestId === null);
          if (!ownSettlement) continue;
          current.annualLeaveLedger = current.annualLeaveLedger.filter((entry) => entry.id !== ownSettlement.id);
        }
        settled.status = original.status;
        settled.settledAt = original.settledAt;
      }
    }
    return JSON.stringify(current);
  } catch {
    return currentValue;
  }
}

// 與 hrEmployableUser 的資格一致；快照合池判定與實際分配共用，受邀員工不能只漏在其中一邊。
function eligibleScheduleEmploymentIds(states: readonly { employmentId: string; archivedAt: string | null; userStatus: string; lastDay?: string | null }[]) {
  return new Set(states.filter((row) => row.lastDay || !row.archivedAt && (row.userStatus === "active" || row.userStatus === "invited")).map((row) => row.employmentId));
}

interface PayrollSourceSnapshotInput {
  period: { start: string; end: string; periodKey: string };
  employmentIds: string[];
  workerIds: string[];
}

async function listHrInsuranceContributionRulesForPeriod(db: Database, period: { start: string; end: string }) {
  const rules = await listHrInsuranceContributionRules(db);
  return rules.filter((rule) => rule.validFrom < period.end && (rule.validTo === null || rule.validTo > period.start));
}

/**
 * 薪資試算的來源快照不是只記一個 employee revision：假勤、工時、加班、排班、
 * 敘薪、保險與獎金都可能在試算後變動。保存完整的受影響列，結帳前逐列比對，
 * 讓 close 不能默默把 stale result 當成最終薪資。
 */
async function getPayrollSourceSnapshot(db: Database, input: PayrollSourceSnapshotInput) {
  const employmentIds = input.employmentIds.length ? input.employmentIds : ["__none__"];
  const workerIds = input.workerIds.length ? input.workerIds : ["__none__"];
  const employmentFilter = inJsonArray(hrEmployments.id, employmentIds);
  const workerFilter = inJsonArray(hrEmployments.id, workerIds);
  const employmentValues = jsonArrayValues(employmentIds);
  const payrollEmploymentIds = [...new Set([...input.employmentIds, ...input.workerIds])];
  const payrollEmploymentValues = jsonArrayValues(payrollEmploymentIds.length ? payrollEmploymentIds : ["__none__"]);
  /*
   * 已解除的版本不是薪資的來源，它的店與排班也不該進快照：那些 Scope 的出金事後變動時，
   * 會把一個跟這次薪資無關的異動當成「來源已變更」，擋住結帳並逼人重新試算。
   */
  // 離職獎金有獨立來源覆核；未用於本次款項的整月出金不能拖住最後薪資。
  const bonusEmploymentValues = sql`SELECT selected.id FROM hr_employments selected WHERE selected.id IN (${employmentValues})
    AND NOT EXISTS (SELECT 1 FROM hr_offboardings departure WHERE departure.employment_id=selected.id AND departure.last_day>=${input.period.start} AND departure.last_day<${input.period.end} AND departure.bonus_calculation_json IS NOT NULL)`;
  const relevantBonusVersionIds = sql`SELECT member_version.policy_version_id FROM hr_bonus_policy_members AS member_version
    WHERE member_version.employment_id IN (${bonusEmploymentValues})
      AND member_version.valid_from < ${input.period.end}
      AND (member_version.valid_to IS NULL OR member_version.valid_to > ${input.period.start})
      AND EXISTS (SELECT 1 FROM hr_bonus_policy_versions AS member_policy_version
        WHERE member_policy_version.id = member_version.policy_version_id AND member_policy_version.voided_at IS NULL)`;
  const relevantBonusScopeIds = sql`SELECT scope_id FROM hr_bonus_policy_versions WHERE id IN (${relevantBonusVersionIds}) UNION SELECT scope_id FROM hr_bonus_policy_version_scopes WHERE policy_version_id IN (${relevantBonusVersionIds})`;
  const sourcePeriod = previousPeriod({ year: Number(input.period.periodKey.slice(0, 4)), month: Number(input.period.periodKey.slice(5, 7)) });
  const periodStartUtc = taipeiMidnightUtc(input.period.start);
  const periodEndUtc = taipeiMidnightUtc(input.period.end);
  const latestPublishedSchedule = sql`${hrScheduleVersions.status} = 'published'
    AND ${hrScheduleVersions.periodStart} = ${input.period.start}
    AND ${hrScheduleVersions.periodEnd} = ${input.period.end}
    AND ${hrScheduleVersions.versionNumber} = (SELECT max(latest_schedule_version.version_number)
      FROM hr_schedule_versions AS latest_schedule_version
      WHERE latest_schedule_version.period_start = ${input.period.start}
        AND latest_schedule_version.period_end = ${input.period.end}
        AND latest_schedule_version.status = 'published')`;
  const selectedScheduleVersions = sql`EXISTS (SELECT 1 FROM hr_schedule_entries AS selected_entry
      WHERE selected_entry.schedule_version_id = hr_schedule_versions.id
        AND selected_entry.employment_id IN (${jsonArrayValues(employmentIds)}))
    OR EXISTS (SELECT 1 FROM hr_schedule_worker_entries AS selected_worker_entry
      WHERE selected_worker_entry.schedule_version_id = hr_schedule_versions.id
        AND selected_worker_entry.worker_id IN (${jsonArrayValues(workerIds)}))`;
  /*
   * 部分結算只產生其中一人的結果，但同班其他人的出勤狀態仍會影響哪些排班有效。
   * 先找出這些班表列的員工，後面只快照他們的在職狀態與打卡，避免未相關員工的異動
   * 阻擋結帳，也避免未選取員工的打卡／封存狀態漏出快照。
   */
  const allocationEmploymentRows = await db.select({ employmentId: hrScheduleEntries.employmentId })
    .from(hrScheduleEntries)
    .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
    .where(and(latestPublishedSchedule, selectedScheduleVersions, sql`${hrScheduleEntries.workDate} >= ${input.period.start}`, sql`${hrScheduleEntries.workDate} < ${input.period.end}`));
  const allocationEmploymentIds = [...new Set(allocationEmploymentRows.map((row) => row.employmentId))];
  const allocationWorkerRows = await db.select({ workerId: hrScheduleWorkerEntries.workerId, archivedAt: hrEmployments.archivedAt })
    .from(hrScheduleWorkerEntries)
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrScheduleWorkerEntries.workerId))
    .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleWorkerEntries.scheduleVersionId))
    .where(and(latestPublishedSchedule, selectedScheduleVersions, sql`${hrScheduleWorkerEntries.workDate} >= ${input.period.start}`, sql`${hrScheduleWorkerEntries.workDate} < ${input.period.end}`));
  const allocationWorkerIds = [...new Set(allocationWorkerRows.map((row) => row.workerId))];
  // 分數本薪的餘數分配也依賴未選取同班人員的敘薪；否則他人調薪後仍能把過期結果結帳。
  const [allocationEmployeeCompensations, allocationWorkerCompensations] = await Promise.all([
    db.select().from(hrCompensationVersions).where(and(inJsonArray(hrCompensationVersions.employmentId, allocationEmploymentIds.length ? allocationEmploymentIds : ["__none__"]), sql`${hrCompensationVersions.voidedAt} IS NULL`, sql`${hrCompensationVersions.validFrom} < ${input.period.end}`, sql`(${hrCompensationVersions.validTo} IS NULL OR ${hrCompensationVersions.validTo} > ${input.period.start})`)),
    db.select().from(hrWorkerCompensationVersions).where(and(inJsonArray(hrWorkerCompensationVersions.workerId, allocationWorkerIds.length ? allocationWorkerIds : ["__none__"]), sql`${hrWorkerCompensationVersions.voidedAt} IS NULL`, sql`${hrWorkerCompensationVersions.validFrom} < ${input.period.end}`, sql`(${hrWorkerCompensationVersions.validTo} IS NULL OR ${hrWorkerCompensationVersions.validTo} > ${input.period.start})`)),
  ]);
  const [employments, employeeProfiles, accountProfiles, attendanceSettings, calendarDays, calendarDayScopes, compensations, compensationItems, insurance, insuranceRules, leaves, annualLeaveEntitlements, annualLeaveLedger, monthlyLeaves, monthlyHourly, overtime, workerOvertime, clocks, allocationEmploymentStates, allocationClocks, scheduleVersions, scheduleEntries, workerScheduleEntries, workers, workerCompensations, specialWorkdays, bonusMembers, bonusPolicyVersions, bonusPolicies, bonusScopes, bonusPayouts, bonusScheduleDays, adjustments, adjustmentItems] = await Promise.all([
    db.select({
      id: hrEmployments.id,
      employeeUserId: hrEmployments.employeeUserId,
      serviceStartOn: hrEmploymentServicePeriods.serviceStartOn,
      lastDay: offboardingLastDay,
    }).from(hrEmployments).leftJoin(hrEmploymentServicePeriods, eq(hrEmploymentServicePeriods.employmentId, hrEmployments.id)).where(employmentFilter),
    db.select({ userId: hrEmployments.employeeUserId, employeeNumber: hrEmployments.employeeNumber, supervisorUserId: hrEmployments.supervisorUserId, revision: hrEmployments.revision, updatedAt: hrEmployments.updatedAt }).from(hrEmployments).where(sql`${hrEmployments.id} IN (${employmentValues})`),
    db.select({ id: users.id, email: users.email, googleName: users.googleName, displayName: users.displayName, status: users.status, updatedAt: users.updatedAt }).from(users).where(sql`${users.id} IN (SELECT employee_user_id FROM hr_employments WHERE id IN (${employmentValues}))`),
    db.select().from(hrEmploymentAttendanceSettings).where(inJsonArray(hrEmploymentAttendanceSettings.employmentId, employmentIds)),
    db.select().from(hrCalendarDays).where(sql`${hrCalendarDays.date} >= ${input.period.start} AND ${hrCalendarDays.date} < ${input.period.end}`),
    db.select().from(hrCalendarDayScopes).where(sql`${hrCalendarDayScopes.date} >= ${input.period.start} AND ${hrCalendarDayScopes.date} < ${input.period.end}`),
    db.select().from(hrCompensationVersions).where(and(inJsonArray(hrCompensationVersions.employmentId, employmentIds), sql`${hrCompensationVersions.voidedAt} IS NULL`, sql`${hrCompensationVersions.validFrom} < ${input.period.end}`, sql`(${hrCompensationVersions.validTo} IS NULL OR ${hrCompensationVersions.validTo} > ${input.period.start})`)),
    db.select().from(hrCompensationItems).where(sql`${hrCompensationItems.compensationVersionId} IN (SELECT id FROM hr_compensation_versions WHERE employment_id IN (${jsonArrayValues(employmentIds)}) AND voided_at IS NULL AND valid_from < ${input.period.end} AND (valid_to IS NULL OR valid_to > ${input.period.start}))`),
    db.select().from(hrInsuranceVersions).where(and(inJsonArray(hrInsuranceVersions.employmentId, employmentIds), sql`${hrInsuranceVersions.voidedAt} IS NULL`, sql`${hrInsuranceVersions.validFrom} < ${input.period.end}`, sql`(${hrInsuranceVersions.validTo} IS NULL OR ${hrInsuranceVersions.validTo} >= ${input.period.start})`)),
    listHrInsuranceContributionRulesForPeriod(db, input.period),
    db.select().from(hrLeaveRequests).where(and(eq(hrLeaveRequests.status, "approved"), inJsonArray(hrLeaveRequests.employmentId, employmentIds), sql`(${hrLeaveRequests.startsOn} < ${input.period.end} OR (${hrLeaveRequests.calculationMode} = 'elapsed' AND ${hrLeaveRequests.startsOn} = ${input.period.end}))`, sql`${hrLeaveRequests.endsOn} > ${input.period.start}`)),
    db.select().from(hrAnnualLeaveEntitlements).where(sql`${hrAnnualLeaveEntitlements.employmentId} IN (${employmentValues})`),
    db.select().from(hrAnnualLeaveLedger).where(sql`${hrAnnualLeaveLedger.entitlementId} IN (SELECT id FROM hr_annual_leave_entitlements WHERE employment_id IN (${employmentValues}))`),
    db.select().from(hrMonthlyLeaveEntries).where(and(inJsonArray(hrMonthlyLeaveEntries.employmentId, employmentIds), sql`${hrMonthlyLeaveEntries.leaveDate} >= ${input.period.start}`, sql`${hrMonthlyLeaveEntries.leaveDate} < ${input.period.end}`)),
    db.select().from(hrMonthlyHourlyEntries).where(and(inJsonArray(hrMonthlyHourlyEntries.employmentId, employmentIds), sql`${hrMonthlyHourlyEntries.workDate} >= ${input.period.start}`, sql`${hrMonthlyHourlyEntries.workDate} < ${input.period.end}`)),
    db.select().from(hrOvertimeRequests).where(and(eq(hrOvertimeRequests.status, "approved"), inJsonArray(hrOvertimeRequests.employmentId, employmentIds), sql`(${hrOvertimeRequests.requestedStart} < ${periodEndUtc} AND ${hrOvertimeRequests.requestedEnd} > ${periodStartUtc}) OR (${hrOvertimeRequests.actualStart} IS NOT NULL AND ${hrOvertimeRequests.actualStart} < ${periodEndUtc} AND ${hrOvertimeRequests.actualEnd} > ${periodStartUtc})`)),
    db.select().from(hrWorkerOvertimeRequests).where(and(eq(hrWorkerOvertimeRequests.status, "approved"), inJsonArray(hrWorkerOvertimeRequests.workerId, workerIds), sql`(${hrWorkerOvertimeRequests.requestedStart} < ${periodEndUtc} AND ${hrWorkerOvertimeRequests.requestedEnd} > ${periodStartUtc}) OR (${hrWorkerOvertimeRequests.actualStart} IS NOT NULL AND ${hrWorkerOvertimeRequests.actualStart} < ${periodEndUtc} AND ${hrWorkerOvertimeRequests.actualEnd} > ${periodStartUtc})`)),
    db.select().from(hrClockEvents).where(and(inJsonArray(hrClockEvents.employmentId, employmentIds), sql`${hrClockEvents.occurredAt} >= ${periodStartUtc}`, sql`${hrClockEvents.occurredAt} < ${periodEndUtc}`)),
    db.select({ employmentId: hrEmployments.id, archivedAt: hrEmployments.archivedAt, userStatus: users.status, lastDay: offboardingLastDay }).from(hrEmployments)
      .innerJoin(users, eq(users.id, hrEmployments.employeeUserId)).where(inJsonArray(hrEmployments.id, allocationEmploymentIds.length ? allocationEmploymentIds : ["__none__"])),
    db.select().from(hrClockEvents).where(and(inJsonArray(hrClockEvents.employmentId, allocationEmploymentIds.length ? allocationEmploymentIds : ["__none__"]), sql`${hrClockEvents.occurredAt} >= ${periodStartUtc}`, sql`${hrClockEvents.occurredAt} < ${periodEndUtc}`)),
    db.select().from(hrScheduleVersions).where(and(latestPublishedSchedule, selectedScheduleVersions)),
    // 同班人員狀態與排班人數會影響部分結算；來源快照要保存同一發布班表的全部列。
    db.select({ entry: hrScheduleEntries }).from(hrScheduleEntries)
      .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
      .where(and(latestPublishedSchedule, selectedScheduleVersions, sql`${hrScheduleEntries.workDate} >= ${input.period.start}`, sql`${hrScheduleEntries.workDate} < ${input.period.end}`)),
    db.select({ entry: hrScheduleWorkerEntries }).from(hrScheduleWorkerEntries)
      .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleWorkerEntries.scheduleVersionId))
      .where(and(latestPublishedSchedule, selectedScheduleVersions, sql`${hrScheduleWorkerEntries.workDate} >= ${input.period.start}`, sql`${hrScheduleWorkerEntries.workDate} < ${input.period.end}`)),
    // 保留舊 snapshot 的欄位形狀，但姓名、狀態、revision 與建立時間以 canonical employment 為準。
    db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName, active: sql<number>`CASE WHEN ${hrEmployments.archivedAt} IS NULL THEN 1 ELSE 0 END`, createdBy: sql<string | null>`${hrScheduleWorkers.createdBy}`, createdAt: hrEmployments.createdAt, updatedAt: hrEmployments.updatedAt, revision: hrEmployments.revision })
      .from(hrEmployments).leftJoin(hrScheduleWorkers, eq(hrEmployments.id, hrScheduleWorkers.employmentId)).where(and(workerFilter, eq(hrEmployments.personKind, "worker"))),
    db.select().from(hrWorkerCompensationVersions).where(and(inJsonArray(hrWorkerCompensationVersions.workerId, workerIds), sql`${hrWorkerCompensationVersions.voidedAt} IS NULL`, sql`${hrWorkerCompensationVersions.validFrom} < ${input.period.end}`, sql`(${hrWorkerCompensationVersions.validTo} IS NULL OR ${hrWorkerCompensationVersions.validTo} > ${input.period.start})`)),
    listHrSpecialWorkdaysForPayroll(db, input.period.start, input.period.end, { employmentIds: input.employmentIds, workerIds: input.workerIds }),
    db.select().from(hrBonusPolicyMembers).where(and(sql`${hrBonusPolicyMembers.employmentId} IN (${bonusEmploymentValues})`, sql`${hrBonusPolicyMembers.validFrom} < ${input.period.end}`, sql`(${hrBonusPolicyMembers.validTo} IS NULL OR ${hrBonusPolicyMembers.validTo} > ${input.period.start})`)),
    db.select().from(hrBonusPolicyVersions).where(sql`${hrBonusPolicyVersions.id} IN (${relevantBonusVersionIds})`),
    db.select().from(hrBonusPolicies).where(sql`${hrBonusPolicies.id} IN (SELECT policy_id FROM hr_bonus_policy_versions WHERE id IN (${relevantBonusVersionIds}))`),
    db.select().from(hrBonusPolicyVersionScopes).where(sql`${hrBonusPolicyVersionScopes.policyVersionId} IN (${relevantBonusVersionIds})`),
    /*
     * 獎金的來源是出金表與排班，兩者都要進快照：出金表事後重匯或被人工修訂時，結帳前
     * 的比對才擋得下來。少了這一段，已試算的獎金會在來源悄悄改變之後照樣結出去。
     */
    db.all<{ scopeId: string; businessDate: string; recordOrigin: string; payoutAmount: number }>(sql`SELECT scope_id AS scopeId, business_date AS businessDate, record_origin AS recordOrigin, payout_amount AS payoutAmount FROM report_payout_daily WHERE scope_id IN (${relevantBonusScopeIds}) AND business_date >= ${sourcePeriod.start} AND business_date < ${input.period.end} ORDER BY scope_id, business_date, record_origin`),
    db.select({ employmentId: hrScheduleEntries.employmentId, scopeId: hrScheduleEntries.scopeId, workDate: hrScheduleEntries.workDate }).from(hrScheduleEntries)
      .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
      .where(and(eq(hrScheduleVersions.status, "published"), sql`${hrScheduleEntries.employmentId} IN (SELECT employment_id FROM hr_bonus_policy_members WHERE policy_version_id IN (${relevantBonusVersionIds}))`, sql`${hrScheduleEntries.workDate} >= ${sourcePeriod.start}`, sql`${hrScheduleEntries.workDate} < ${input.period.end}`))
      .orderBy(asc(hrScheduleEntries.employmentId), asc(hrScheduleEntries.workDate), asc(hrScheduleEntries.scopeId)),
    db.select().from(hrPayrollAdjustments).where(and(eq(hrPayrollAdjustments.effectivePeriodKey, input.period.periodKey), inJsonArray(hrPayrollAdjustments.employmentId, payrollEmploymentIds))),
    db.select().from(hrPayrollAdjustmentItems).where(sql`${hrPayrollAdjustmentItems.adjustmentId} IN (SELECT id FROM hr_payroll_adjustments WHERE effective_period_key=${input.period.periodKey} AND employment_id IN (${payrollEmploymentValues}))`),
  ]);
  // 只有已拆池的來源才要求新版合池標記，避免舊引擎超付結果直接結帳；未拆池的舊批次仍保留相容性。
  const activeAllocationEmploymentIds = eligibleScheduleEmploymentIds(allocationEmploymentStates);
  const lastDayByEmployment = new Map(allocationEmploymentStates.map((row) => [row.employmentId, row.lastDay]));
  const allocationEntries = [...scheduleEntries.filter(({ entry }) => activeAllocationEmploymentIds.has(entry.employmentId) && (!lastDayByEmployment.get(entry.employmentId) || entry.workDate <= lastDayByEmployment.get(entry.employmentId)!)), ...workerScheduleEntries].map(({ entry }) => entry);
  const allocationShiftVersions = allocationEntries.length ? await db.select({ id: hrShiftVersions.id, templateId: hrShiftVersions.shiftTemplateId }).from(hrShiftVersions).where(inJsonArray(hrShiftVersions.id, [...new Set(allocationEntries.map((entry) => entry.shiftVersionId))])) : [];
  const allocationTemplates = new Map(allocationShiftVersions.map((shift) => [shift.id, shift.templateId]));
  const savedGroupsByShift = new Map<string, Set<string>>();
  for (const entry of allocationEntries) {
    const key = `${entry.scopeId}:${allocationTemplates.get(entry.shiftVersionId)}:${entry.workDate}`;
    const groups = savedGroupsByShift.get(key) ?? new Set<string>();
    groups.add(entry.shiftGroupId ? `group:${entry.shiftGroupId}` : `version:${entry.shiftVersionId}`);
    savedGroupsByShift.set(key, groups);
  }
  const requiresTemplateGrouping = [...savedGroupsByShift.values()].some((groups) => groups.size > 1);
  const leaveBreakdowns = new Map<string, Map<string, HrLeaveWorkdayBreakdown>>();
  const periodLeaves = await payrollLeavesForPeriod(db, leaves, input.period, leaveBreakdowns);
  // 新假單可能依賴前／後月班次；只保存本月班表及原假單不足以攔下跨月來源變更。
  const elapsedLeaveBreakdowns = [...leaveBreakdowns].map(([id, days]) => ({
    id,
    days: [...days].map(([workDate, value]) => ({ workDate, ...value })).sort((left, right) => left.workDate.localeCompare(right.workDate)),
  })).sort((left, right) => left.id.localeCompare(right.id));
  const offboardings = await db.select(offboardingSourceFields).from(hrOffboardings).where(inJsonArray(hrOffboardings.employmentId, employmentIds));
  const bonusDepartures = offboardings.filter((departure) => departure.lastDay >= input.period.start && departure.lastDay < input.period.end && departure.bonusCalculationJson);
  // 案件保存的是核定時來源；每次擷取快照仍須核對即時來源，不能只信入口已通過的 readiness。
  for (const departure of bonusDepartures) {
    if (await hrOffboardingBonusNeedsReview(db, departure.employmentId, departure.lastDay, departure.bonusCalculationJson)) throw new HrError(409, "離職獎金來源已變更，請重新覆核後再試算或確定發放。 ");
  }
  const automaticEmployeeIds = input.employmentIds.filter((id) => !bonusDepartures.some((departure) => departure.employmentId === id));
  const bonusClaims = await listPayrollBonusClaims(db, input.period.periodKey, automaticEmployeeIds);
  return stableJson({
    ...(bonusClaims.length ? { bonusClaims } : {}),
    periodKey: input.period.periodKey,
    ...(offboardings.length ? { offboardings } : {}),
    ...(requiresTemplateGrouping ? { scheduleAllocationGrouping: "template-v2", allocationWorkerStates: allocationWorkerRows } : {}),
    employments, employeeProfiles, accountProfiles, attendanceSettings, compensations, compensationItems, insurance, insuranceRules, leaves: periodLeaves,
    ...(elapsedLeaveBreakdowns.length ? { elapsedLeaveBreakdowns } : {}),
    annualLeaveEntitlements, annualLeaveLedger, monthlyLeaves, monthlyHourly, overtime, workerOvertime, clocks, allocationEmploymentStates, allocationClocks, scheduleVersions, calendarDays, calendarDayScopes,
    scheduleEntries: scheduleEntries.map(({ entry }) => entry),
    workerScheduleEntries: workerScheduleEntries.map(({ entry }) => entry),
    workers, workerCompensations, allocationEmployeeCompensations, allocationWorkerCompensations, specialWorkdays, bonusMembers, bonusPolicyVersions, bonusPolicies, bonusScopes,
    bonusPayouts, bonusScheduleDays, adjustments, adjustmentItems,
  });
}

async function getPayrollRunResult(db: Database, runId: string, warnings: string[] = []): Promise<HrPayrollRunResult> {
  const [run] = await db.select({ run: hrPayrollRuns, periodKey: hrPayrollPeriods.periodKey }).from(hrPayrollRuns)
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(eq(hrPayrollRuns.id, runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算批次。 ");
  const [withdrawal] = await db.select({ reason: hrPayrollWithdrawals.reason, withdrawnBy: hrPayrollWithdrawals.withdrawnBy, withdrawnAt: hrPayrollWithdrawals.withdrawnAt }).from(hrPayrollWithdrawals).where(eq(hrPayrollWithdrawals.payrollRunId, runId)).limit(1);
  const payslips = await db.select({ payslip: hrPayslips, employeeUserId: hrEmployments.employeeUserId }).from(hrPayslips)
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrPayslips.employmentId))
    .where(eq(hrPayslips.payrollRunId, runId)).orderBy(asc(hrPayslips.employeeNumber));
  const lines = await db.select().from(hrPayslipLines).where(sql`${hrPayslipLines.payslipId} IN (SELECT id FROM hr_payslips WHERE payroll_run_id = ${runId})`);
  const workerResults = await db.select().from(hrPayrollWorkerResults).where(eq(hrPayrollWorkerResults.payrollRunId, runId)).orderBy(asc(hrPayrollWorkerResults.workerName));
  const parsedLines = lines.map((line) => ({
    payslipId: line.payslipId,
    lineKey: line.lineKey,
    direction: line.direction,
    amountMinor: line.amountMinor,
    ...(line.quantitySeconds === null ? {} : { quantitySeconds: line.quantitySeconds }),
    explanation: JSON.parse(line.explanationJson) as Record<string, unknown>,
  }));
  // 早期已結算快照只有 assignmentIds；讀取時從特殊上班日套用資料（納入薪資後不可刪除）補回規則名稱，不改寫歷史薪資快照。
  const legacySpecialWorkdayAssignmentIds = [...new Set(parsedLines
    .filter((line) => {
      if (line.lineKey !== "special_workday") return false;
      return !(Array.isArray(line.explanation.ruleNames) && line.explanation.ruleNames.some((name) => typeof name === "string" && Boolean(name.trim())));
    })
    .flatMap((line) => Array.isArray(line.explanation.assignmentIds) ? line.explanation.assignmentIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())) : []))];
  const specialWorkdayRuleNamesByAssignment = new Map<string, string>();
  if (legacySpecialWorkdayAssignmentIds.length) {
    const assignments = await db.select({ assignmentId: hrSpecialWorkdayAssignments.id, ruleName: hrSpecialWorkdayRules.name })
      .from(hrSpecialWorkdayAssignments)
      .innerJoin(hrSpecialWorkdayRules, eq(hrSpecialWorkdayRules.id, hrSpecialWorkdayAssignments.ruleId))
      .where(inJsonArray(hrSpecialWorkdayAssignments.id, legacySpecialWorkdayAssignmentIds));
    for (const assignment of assignments) specialWorkdayRuleNamesByAssignment.set(assignment.assignmentId, assignment.ruleName);
  }
  const employees = payslips.map(({ payslip, employeeUserId }) => {
    const employeeLines = parsedLines.filter((line) => line.payslipId === payslip.id).map((line) => {
      let explanation = line.explanation;
      if (line.lineKey === "special_workday") {
        const existingRuleNames = Array.isArray(explanation.ruleNames) ? explanation.ruleNames.filter((name): name is string => typeof name === "string" && Boolean(name.trim())) : [];
        if (!existingRuleNames.length) {
          const assignmentIds = Array.isArray(explanation.assignmentIds) ? explanation.assignmentIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())) : [];
          const ruleNames = [...new Set(assignmentIds.map((id) => specialWorkdayRuleNamesByAssignment.get(id)).filter((name): name is string => Boolean(name?.trim())))];
          if (ruleNames.length) explanation = { ...explanation, ruleNames };
        }
      }
      return {
        lineKey: line.lineKey,
        direction: line.direction,
        amountMinor: line.amountMinor,
        ...(line.quantitySeconds === undefined ? {} : { quantitySeconds: line.quantitySeconds }),
        explanation,
      };
    });
    const attendance = employeeLines.find((line) => line.lineKey === "attendance_summary")?.explanation ?? {};
    return {
      employmentId: payslip.employmentId,
      employeeUserId: employeeUserId!,
      employeeNumber: payslip.employeeNumber,
      employeeName: payslip.employeeName,
      lines: employeeLines.filter((line) => line.lineKey !== "attendance_summary"),
      earningMinor: payslip.earningMinor,
      deductionMinor: payslip.deductionMinor,
      netMinor: payslip.netMinor,
      attendanceDays: Number(attendance.attendanceDays ?? 0),
      missingPunchDays: Number(attendance.missingPunchDays ?? 0),
    };
  });
  const hasInsuranceDeduction = employees.some((employee) => employee.lines.some((line) => line.lineKey === "labor_insurance" || line.lineKey === "health_insurance"));
  let persistedWarnings: string[] = [];
  try {
    const parsed = JSON.parse(run.run.warningsJson) as unknown;
    if (Array.isArray(parsed)) persistedWarnings = parsed.filter((value): value is string => typeof value === "string");
  } catch {
    persistedWarnings = ["此批次的試算提醒快照格式無法解析，請重新試算。"];
  }
  return {
    runId,
    runName: payrollRunNameFromInput(run.run.calculationInputJson, [...employees.map((employee) => employee.employeeName), ...workerResults.map((worker) => worker.workerName)]),
    periodKey: run.periodKey,
    payDate: run.run.payDate,
    status: run.run.status === "closed" ? "closed" : "ready",
    engineVersion: run.run.engineVersion,
    withdrawal: withdrawal ?? null,
    employees,
    workers: workerResults.map((worker) => {
      let scheduleAllocationDetails: ScheduleAllocationDetail[] = [];
      try {
        const parsed = JSON.parse(worker.scheduleAllocationJson) as unknown;
        if (Array.isArray(parsed)) scheduleAllocationDetails = parsed as ScheduleAllocationDetail[];
      } catch {
        scheduleAllocationDetails = [];
      }
      let overtimeExplanation: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(worker.overtimeExplanationJson) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) overtimeExplanation = parsed as Record<string, unknown>;
      } catch {
        overtimeExplanation = {};
      }
      const lines = parseWorkerPayrollLines(worker.payrollLinesJson);
      return { workerId: worker.workerId, workerName: worker.workerName, payBasis: worker.payBasis, scheduledDays: worker.scheduledDays, amountMinor: worker.amountMinor, lines, ...(worker.overtimeMinor || worker.overtimeSeconds ? { overtimeMinor: worker.overtimeMinor, overtimeSeconds: worker.overtimeSeconds, overtimeExplanation } : {}), typhoonStopDays: worker.typhoonStopDays, typhoonStopPayMinor: worker.typhoonStopPayMinor, compensationVersionId: worker.compensationVersionId, scheduleAllocationDetails };
    }),
    warnings: [...new Set([...(hasInsuranceDeduction ? [] : [PAYROLL_DEMO_WARNING]), ...persistedWarnings, ...warnings])],
  };
}

interface AssignedBonusPolicy {
  version: Pick<HrBonusPolicyVersion, "id" | "policyId" | "scopeId" | "bonusKind" | "performancePeriod" | "ratePpm" | "guaranteeMinor" | "validFrom" | "validTo"> & { scopeIds: string[] };
  member: Pick<HrBonusPolicyMember, "id" | "employmentId" | "weightUnits" | "validFrom" | "validTo">;
  policyName: string;
}

interface CalculatedAssignedBonus {
  amountMinor: number;
  poolAmountMinor: number;
  revenueMinor: number;
  revenueByScopeMinor: Record<string, number>;
  /** 個人績效才有意義；團體績效不看排班，固定為 null。 */
  scheduledDays: number | null;
  weightedTotal: number;
  /** 計入業績的日期中，所有適用櫃點都沒有出金資料的日期；這些日期按 0 計算。 */
  missingPayoutDates: string[];
  formula: string;
}

/**
 * `${scopeId}:${businessDate}`。出金與排班都用同一個鍵，兩邊才對得起來。
 *
 * 拆回來一定要用 lastIndexOf：scope id 自己就含冒號（`cyberbiz:store:demo-ximen`），
 * 用 indexOf 會把店名切成 `cyberbiz`，比對永遠不成立而且獎金安靜地變成 0。
 */
function dayKey(scopeId: string, businessDate: string) {
  return `${scopeId}:${businessDate}`;
}
function scopeOfKey(key: string) { return key.slice(0, key.lastIndexOf(":")); }
function dateOfKey(key: string) { return key.slice(key.lastIndexOf(":") + 1); }

/**
 * 薪資明細的提醒以日期呈現；同一天只要其中一個適用據點有出金，就不能把另一個據點
 * 沒有資料誤報成整天缺資料。各據點的業績計算仍由呼叫端分開處理。
 */
function missingPayoutDates(keys: readonly string[], payouts: ReadonlyMap<string, number>): string[] {
  const hasPayoutByDate = new Map<string, boolean>();
  for (const key of keys) {
    const date = dateOfKey(key);
    if (payouts.has(key)) hasPayoutByDate.set(date, true);
    else if (!hasPayoutByDate.has(date)) hasPayoutByDate.set(date, false);
  }
  return [...hasPayoutByDate].filter(([, hasPayout]) => !hasPayout).map(([date]) => date).sort();
}

function revenueByScopeMinor(keys: readonly string[], payouts: ReadonlyMap<string, number>): Map<string, number> {
  const revenueByScope = new Map<string, number>();
  for (const key of keys) {
    const scopeId = scopeOfKey(key);
    revenueByScope.set(scopeId, (revenueByScope.get(scopeId) ?? 0) + (payouts.get(key) ?? 0));
  }
  return revenueByScope;
}

/**
 * 獎金一律從出金表的每日金額算出來，沒有第二條路。
 *
 * 團體績效：政策綁的那些店在來源月份**每一天**的出金，各店分別扣保底、乘比例得到各自的池，
 * 再按權重分給成員（自己的權重 ÷ 全體權重）。**不看排班、不看出勤天數**：只要在獎金名單
 * 裡就照權重分，這是業主明確定下的規則，不要再把排班天數乘回去。
 * 個人績效：只看**這個人自己**排到的 (店, 日期)，把各店的業績合計後只扣一次保底再乘比例，不需要分配。
 *
 * 以前個人績效另外走一份月結業績快照，同一個政策從兩個入口算出來的金額不一樣——
 * 那份已經整個移除。
 */
function calculateAssignedBonus(
  assignment: AssignedBonusPolicy,
  period: { start: string; end: string; year: number; month: number },
  payouts: ReadonlyMap<string, number>,
  scheduledDaysByEmployment: ReadonlyMap<string, ReadonlySet<string>>,
  policyMembers: ReadonlyArray<{ employmentId: string; weightUnits: number }>,
): CalculatedAssignedBonus {
  const version = assignment.version;
  const sourcePeriod = version.performancePeriod === "previous_month" ? previousPeriod(period) : { start: period.start, end: period.end };
  const scopeIds = version.scopeIds.length ? version.scopeIds : [version.scopeId];
  const inSourcePeriod = (key: string) => dateOfKey(key) >= sourcePeriod.start && dateOfKey(key) < sourcePeriod.end;
  const ownDays = [...(scheduledDaysByEmployment.get(assignment.member.employmentId) ?? [])]
    .filter((key) => inSourcePeriod(key) && scopeIds.includes(scopeOfKey(key)));

  // 個人績效：業績就是自己站過的那些日子，不進池也不分配；各櫃點營收合計後只套用一次保底。
  if (version.bonusKind === "individual_performance") {
    const revenueByScope = revenueByScopeMinor(ownDays, payouts);
    const revenueMinor = [...revenueByScope.values()].reduce((sum, value) => sum + value, 0);
    const amountMinor = roundToDollar(Math.max(0, revenueMinor - version.guaranteeMinor) * version.ratePpm / PPM);
    return {
      amountMinor, poolAmountMinor: amountMinor, revenueMinor, revenueByScopeMinor: Object.fromEntries(revenueByScope), scheduledDays: ownDays.length, weightedTotal: assignment.member.weightUnits,
      // 多店時同一天只要任一適用店有出金，就不應因另一店沒有資料而提醒缺業績。
      missingPayoutDates: missingPayoutDates(ownDays, payouts),
      formula: scopeIds.length > 1 ? "max(0, 各櫃點本人排班日出金合計 - 保底) × 比例" : "max(0, 本人排班日出金 - 保底) × 比例",
    };
  }

  // 團體績效：政策的店在來源月份的每一天都算，跟誰有沒有排班無關；每個櫃點各自套用保底後再分配。
  const eligibleDays = scopeIds.flatMap((scopeId) => dateRange(sourcePeriod.start, sourcePeriod.end).map((date) => dayKey(scopeId, date)));
  const revenueByScope = revenueByScopeMinor(eligibleDays, payouts);
  const revenueMinor = [...revenueByScope.values()].reduce((sum, value) => sum + value, 0);
  const netRevenueByScope = scopeIds.map((scopeId) => Math.max(0, (revenueByScope.get(scopeId) ?? 0) - version.guaranteeMinor));
  // 池只是給人核對的顯示值；每個人的金額不從四捨五入過的池分，而是從各櫃點精確池的合計分配。
  const poolAmountMinor = netRevenueByScope.reduce((sum, value) => sum + roundToDollar(value * version.ratePpm / PPM), 0);
  const weightedTotal = policyMembers.reduce((sum, item) => sum + item.weightUnits, 0);
  const own = policyMembers.find((item) => item.employmentId === assignment.member.employmentId);
  /*
   * 業主定的規則是「每個人的獎金四捨五入到元」：各櫃點精確池 × 本人權重 ÷ 全體權重後合計，最後才捨入一次。
   * 各自捨入後加總可能跟池差一兩元，這是接受的結果，不再把尾差塞給某一個人。
   * 用 BigInt 做整數運算：出金（分）× 比例（ppm）× 權重會超過 2^53，浮點數在 .5 邊界會捨錯方向。
   */
  const exactShareNumerator = netRevenueByScope.reduce((sum, value) => sum + BigInt(value) * BigInt(version.ratePpm) * BigInt(own?.weightUnits ?? 0), 0n);
  const amountMinor = weightedTotal && own
    ? Number(roundHalfUpDiv(exactShareNumerator, BigInt(PPM) * BigInt(weightedTotal) * 100n)) * 100
    : 0;
  return {
    amountMinor,
    poolAmountMinor, revenueMinor, revenueByScopeMinor: Object.fromEntries(revenueByScope), scheduledDays: null, weightedTotal,
    // 多店時同一天只要任一適用店有出金，就不應因另一店沒有資料而提醒缺業績。
    missingPayoutDates: missingPayoutDates(eligibleDays, payouts),
    formula: scopeIds.length > 1 ? "Σ 各櫃點 max(0, 櫃點期間出金 - 保底) × 比例 × 本人權重 ÷ 全體權重，四捨五入到元" : "max(0, 期間出金 - 保底) × 比例 × 本人權重 ÷ 全體權重，四捨五入到元",
  };
}

async function listPayrollBonusAssignments(db: Database, period: { start: string; end: string }): Promise<AssignedBonusPolicy[]> {
  const rows = await db.select({
    versionId: sql<string>`${hrBonusPolicyVersions.id}`.as("bonus_assignment_version_id"),
    policyId: sql<string>`${hrBonusPolicyVersions.policyId}`.as("bonus_assignment_policy_id"),
    scopeId: sql<string>`${hrBonusPolicyVersions.scopeId}`.as("bonus_assignment_scope_id"),
    bonusKind: sql<HrBonusKind>`${hrBonusPolicyVersions.bonusKind}`.as("bonus_assignment_kind"),
    performancePeriod: sql<HrBonusPerformancePeriod>`${hrBonusPolicyVersions.performancePeriod}`.as("bonus_assignment_period"),
    ratePpm: sql<number>`${hrBonusPolicyVersions.ratePpm}`.as("bonus_assignment_rate"),
    guaranteeMinor: sql<number>`${hrBonusPolicyVersions.guaranteeMinor}`.as("bonus_assignment_guarantee"),
    versionFrom: sql<string>`${hrBonusPolicyVersions.validFrom}`.as("bonus_assignment_version_from"),
    versionTo: sql<string | null>`${hrBonusPolicyVersions.validTo}`.as("bonus_assignment_version_to"),
    memberId: sql<string>`${hrBonusPolicyMembers.id}`.as("bonus_assignment_member_id"),
    weightUnits: sql<number>`${hrBonusPolicyMembers.weightUnits}`.as("bonus_assignment_weight"),
    employmentId: sql<string>`${hrBonusPolicyMembers.employmentId}`.as("bonus_assignment_employment_id"),
    memberFrom: sql<string>`${hrBonusPolicyMembers.validFrom}`.as("bonus_assignment_member_from"),
    memberTo: sql<string | null>`${hrBonusPolicyMembers.validTo}`.as("bonus_assignment_member_to"),
    policyName: sql<string>`${hrBonusPolicies.name}`.as("bonus_assignment_name"),
  }).from(hrBonusPolicyMembers).innerJoin(hrBonusPolicyVersions, eq(hrBonusPolicyVersions.id, hrBonusPolicyMembers.policyVersionId))
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .where(and(eq(hrBonusPolicies.active, 1), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`,
      sql`${hrBonusPolicyVersions.validFrom} < ${period.end} AND (${hrBonusPolicyVersions.validTo} IS NULL OR ${hrBonusPolicyVersions.validTo} > ${period.start})`,
      sql`${hrBonusPolicyMembers.validFrom} < ${period.end} AND (${hrBonusPolicyMembers.validTo} IS NULL OR ${hrBonusPolicyMembers.validTo} > ${period.start})`));
  const scopeRows = await db.select().from(hrBonusPolicyVersionScopes).where(inJsonArray(hrBonusPolicyVersionScopes.policyVersionId, [...new Set(rows.map((row) => row.versionId))]));
  return rows.map((row) => ({
    version: { id: row.versionId, policyId: row.policyId, scopeId: row.scopeId, scopeIds: scopeRows.filter((scope) => scope.policyVersionId === row.versionId).map((scope) => scope.scopeId).sort(), bonusKind: normalizeBonusKind(row.bonusKind), performancePeriod: row.performancePeriod, ratePpm: row.ratePpm, guaranteeMinor: row.guaranteeMinor, validFrom: row.versionFrom, validTo: row.versionTo },
    member: { id: row.memberId, employmentId: row.employmentId, weightUnits: row.weightUnits, validFrom: row.memberFrom, validTo: row.memberTo }, policyName: row.policyName,
  }));
}

async function loadPayrollBonusPerformance(db: Database, period: { start: string; end: string; year: number; month: number }, assignments: AssignedBonusPolicy[]) {
  const previous = previousPeriod(period);
  const scopeIds = [...new Set(assignments.flatMap((item) => item.version.scopeIds.length ? item.version.scopeIds : [item.version.scopeId]))];
  const employmentIds = [...new Set(assignments.map((item) => item.member.employmentId))];
  const [payoutRows, scheduleRows] = await Promise.all([
    listEffectiveDailyPayouts(db, { scopeIds, start: previous.start, end: period.end }),
    db.select({ employmentId: hrScheduleEntries.employmentId, scopeId: hrScheduleEntries.scopeId, workDate: hrScheduleEntries.workDate }).from(hrScheduleEntries)
      .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
      .where(and(eq(hrScheduleVersions.status, "published"),
        sql`${hrScheduleVersions.versionNumber} = (SELECT max(latest.version_number) FROM hr_schedule_versions AS latest WHERE latest.period_start = hr_schedule_versions.period_start AND latest.period_end = hr_schedule_versions.period_end AND latest.status = 'published')`,
        inJsonArray(hrScheduleEntries.employmentId, employmentIds), sql`${hrScheduleEntries.workDate} >= ${previous.start} AND ${hrScheduleEntries.workDate} < ${period.end}`)),
  ]);
  // 出金表是元；薪資只在這個共用邊界換成分，預覽和正式月結不可各算一份。
  const payouts = new Map(payoutRows.map((row) => [dayKey(row.scopeId, row.businessDate), row.payoutAmount * 100]));
  const bonusScheduledDays = new Map<string, Set<string>>();
  for (const row of scheduleRows) {
    const days = bonusScheduledDays.get(row.employmentId) ?? new Set<string>();
    days.add(dayKey(row.scopeId, row.workDate)); bonusScheduledDays.set(row.employmentId, days);
  }
  const membersByVersion = new Map<string, Array<{ employmentId: string; weightUnits: number }>>();
  for (const item of assignments) membersByVersion.set(item.version.id, [...(membersByVersion.get(item.version.id) ?? []), { employmentId: item.member.employmentId, weightUnits: item.member.weightUnits }]);
  return { payouts, bonusScheduledDays, membersByVersion, payoutRows, scheduleRows, scopeIds };
}

interface PayrollBonusClaim { employmentId: string; policyId: string; sourceMonth: string; runId: string; periodKey: string }
async function listPayrollBonusClaims(db: Database, periodKey: string, employmentIds: readonly string[]): Promise<PayrollBonusClaim[]> {
  if (!employmentIds.length) return [];
  const period = periodFromKey(periodKey);
  const previous = previousPeriod(period).start.slice(0, 7);
  return db.all<PayrollBonusClaim>(sql`SELECT DISTINCT s.employment_id AS employmentId, s.policy_id AS policyId, s.source_month AS sourceMonth, s.payroll_run_id AS runId, s.period_key AS periodKey
    FROM hr_payroll_bonus_sources s JOIN hr_payroll_closed_employees c ON c.employment_id=s.employment_id AND c.payroll_run_id=s.payroll_run_id AND c.period_key=s.period_key
    WHERE s.employment_id IN (${jsonArrayValues(employmentIds)}) AND s.period_key<>${periodKey} AND s.source_month IN (${previous}, ${periodKey})
      AND NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id)
      AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id AND w.person_kind='employee' AND w.person_id=c.employment_id)
    ORDER BY employmentId, policyId, sourceMonth, periodKey, runId`);
}

function assignedBonusExplanation(assignment: AssignedBonusPolicy, bonus: CalculatedAssignedBonus) {
  const scopeCount = assignment.version.scopeIds.length || 1;
  const base = scopeCount > 1 && assignment.version.bonusKind === "team_performance"
    ? `Σ各櫃點 max(0, 櫃點業績 − ${payrollFormulaMoney(assignment.version.guaranteeMinor)}) × ${payrollFormulaPercent(assignment.version.ratePpm)}`
    : `max(0, ${payrollFormulaMoney(bonus.revenueMinor)} − ${payrollFormulaMoney(assignment.version.guaranteeMinor)}) × ${payrollFormulaPercent(assignment.version.ratePpm)}`;
  const formulaDetail = assignment.version.bonusKind === "individual_performance"
    ? `${base} = ${payrollFormulaMoney(bonus.amountMinor)}（四捨五入至元）`
    : `${base} × 本人權重 ${assignment.member.weightUnits} ÷ 全體權重 ${bonus.weightedTotal} = ${payrollFormulaMoney(bonus.amountMinor)}（每人最後四捨五入至元；顯示獎金池 ${payrollFormulaMoney(bonus.poolAmountMinor)}）`;
  return { policyName: assignment.policyName, policyVersionId: assignment.version.id, policyMemberId: assignment.member.id, bonusKind: assignment.version.bonusKind, performancePeriod: assignment.version.performancePeriod,
    revenueMinor: bonus.revenueMinor, revenueByScopeMinor: bonus.revenueByScopeMinor, poolAmountMinor: bonus.poolAmountMinor, scheduledDays: bonus.scheduledDays, weightUnits: assignment.member.weightUnits,
    weightedTotal: bonus.weightedTotal, missingPayoutDates: bonus.missingPayoutDates, guaranteeMinor: assignment.version.guaranteeMinor, ratePpm: assignment.version.ratePpm, formula: bonus.formula, formulaDetail, rounding: "nearest_ntd_dollar" };
}

async function offboardingBonusState(db: Database, employmentId: string, lastDay: string) {
  if (!isDateOnly(lastDay) || lastDay < "1900-01-01" || lastDay > "9998-12-31") throw new HrError(400, "獎金試算的離職日不正確。 ");
  const [employee] = await db.select({ serviceStartOn: hrEmploymentServicePeriods.serviceStartOn }).from(hrEmployments)
    .leftJoin(hrEmploymentServicePeriods, eq(hrEmploymentServicePeriods.employmentId, hrEmployments.id)).where(and(eq(hrEmployments.id, employmentId), eq(hrEmployments.personKind, "employee"))).limit(1);
  if (!employee) throw new HrError(404, "找不到正式員工任職資料。 ");
  if (!employee.serviceStartOn || employee.serviceStartOn > lastDay) throw new HrError(409, "請先確認服務年資起算日與契約最後一天。 ");
  const period = periodFromKey(lastDay.slice(0, 7)), cutoff = offboardingNextDay(lastDay);
  const all = await listPayrollBonusAssignments(db, period);
  const own = all.filter((item) => item.member.employmentId === employmentId && item.member.validFrom < cutoff && item.version.validFrom < cutoff);
  const ids = new Set(own.map((item) => item.version.id));
  const teamIds = new Set(own.filter((item) => item.version.bonusKind === "team_performance").map((item) => item.version.id));
  const assignments = all.filter((item) => ids.has(item.version.id) && (item.member.employmentId === employmentId || teamIds.has(item.version.id)));
  const performance = await loadPayrollBonusPerformance(db, period, assignments);
  const previous = previousPeriod(period);
  const individualStarts = [...new Set(own.filter((item) => item.version.bonusKind === "individual_performance").map((item) => item.version.performancePeriod === "previous_month" ? previous.start : period.start))];
  const [rawPayouts, scheduleVersions, allClaims] = await Promise.all([
    db.select({ scopeId: reportPayoutDaily.scopeId, businessDate: reportPayoutDaily.businessDate, origin: reportPayoutDaily.recordOrigin, amount: reportPayoutDaily.payoutAmount, reportRunId: reportPayoutDaily.reportRunId, runStatus: reportRuns.status, updatedAt: reportPayoutDaily.updatedAt }).from(reportPayoutDaily)
      .leftJoin(reportRuns, eq(reportRuns.id, reportPayoutDaily.reportRunId)).where(and(inJsonArray(reportPayoutDaily.scopeId, performance.scopeIds), sql`${reportPayoutDaily.businessDate} >= ${previous.start} AND ${reportPayoutDaily.businessDate} < ${period.end}`)),
    individualStarts.length ? db.select().from(hrScheduleVersions).where(inJsonArray(hrScheduleVersions.periodStart, individualStarts)) : Promise.resolve([]),
    listPayrollBonusClaims(db, period.periodKey, [employmentId]),
  ]);
  const ownDays = performance.bonusScheduledDays.get(employmentId) ?? new Set<string>();
  performance.bonusScheduledDays.set(employmentId, new Set([...ownDays].filter((key) => dateOfKey(key) >= employee.serviceStartOn! && dateOfKey(key) <= lastDay)));
  const claims = allClaims.filter((claim) => own.some((item) => item.version.policyId === claim.policyId));
  const rawByKey = new Map<string, (typeof rawPayouts)[number]>();
  for (const row of rawPayouts) {
    const key = dayKey(row.scopeId, row.businessDate);
    if (!rawByKey.has(key) || row.origin === "manual") rawByKey.set(key, row);
  }
  const requiredKeys = new Set<string>(), personalKeys = new Set<string>();
  const today = formatTaipeiDate(new Date());
  const items: HrOffboardingBonusItem[] = own.map((assignment) => {
    const version = assignment.version;
    const source = version.performancePeriod === "previous_month" ? previous : { start: period.start, end: version.bonusKind === "individual_performance" ? cutoff : period.end };
    const sourceMonth = source.start.slice(0, 7);
    const scopeIds = version.scopeIds.length ? version.scopeIds : [version.scopeId];
    const eligibleKeys = version.bonusKind === "team_performance"
      ? scopeIds.flatMap((scopeId) => dateRange(source.start, source.end).map((date) => dayKey(scopeId, date)))
      : [...(performance.bonusScheduledDays.get(employmentId) ?? [])].filter((key) => scopeIds.includes(scopeOfKey(key)) && dateOfKey(key) >= source.start && dateOfKey(key) < source.end);
    const calculated = calculateAssignedBonus(assignment, { ...period, end: version.performancePeriod === "current_month" && version.bonusKind === "individual_performance" ? cutoff : period.end }, performance.payouts, performance.bonusScheduledDays, performance.membersByVersion.get(version.id) ?? []);
    const settledIn = claims.filter((claim) => claim.policyId === version.policyId && claim.sourceMonth === sourceMonth).map(({ runId, periodKey }) => ({ runId, periodKey }));
    let reason = "";
    if (source.end > today) reason = "來源期間尚未結束，不能把尚未產生的業績當成零。";
    if (version.performancePeriod === "current_month" && version.bonusKind === "team_performance" && source.end > today) reason = "當月整月團體績效尚未結束；不自行縮短月份或按天折算保底。";
    const full = (from: string, to: string | null) => from <= period.start && (to === null || to >= period.end);
    const members = assignments.filter((item) => item.version.id === version.id);
    if (!full(version.validFrom, version.validTo) || members.some((item) => !full(item.member.validFrom, item.member.validTo)) || new Set(members.map((item) => item.member.employmentId)).size !== members.length || own.filter((item) => item.version.policyId === version.policyId && item.version.performancePeriod === version.performancePeriod).length !== 1) reason = "政策／成員月中異動或重複版本，須由 HR 確認歸屬及分配，不重複套整月公式。";
    if (version.bonusKind === "individual_performance") {
      const sourceMonthEnd = periodFromKey(sourceMonth).end;
      const published = scheduleVersions.filter((row) => row.periodStart === `${sourceMonth}-01` && row.periodEnd === sourceMonthEnd && row.status === "published").sort((a, b) => b.versionNumber - a.versionNumber)[0];
      if (!published || scheduleVersions.some((row) => row.periodStart === `${sourceMonth}-01` && row.versionNumber > published.versionNumber && (row.status === "draft" || row.status === "pending"))) reason = "缺少可確認的已發布來源月份班表，不能把尚未發布的排班當成沒有績效。";
    }
    for (const key of eligibleKeys) {
      requiredKeys.add(key);
      if (version.bonusKind === "individual_performance") personalKeys.add(key);
    }
    for (const key of eligibleKeys) {
      const effective = rawByKey.get(key);
      if (!performance.payouts.has(key) || !effective || effective.origin === "imported" && effective.runStatus !== "succeeded") { reason = `${reason ? `${reason} ` : ""}缺少部分櫃點／日期的完整出金來源，或來源匯入尚未成功。`; break; }
    }
    return { policyId: version.policyId, policyVersionId: version.id, policyMemberId: assignment.member.id, policyName: assignment.policyName, bonusKind: version.bonusKind, performancePeriod: version.performancePeriod,
      sourceMonth, sourceStart: source.start, sourceEnd: source.end, scopeIds, status: settledIn.length ? "already_settled" : reason ? "deferred" : "calculated",
      automaticMinor: settledIn.length || reason ? null : calculated.amountMinor, reason: settledIn.length ? "同政策、同來源月份已在其他薪資期間核定，本次不重複給付。" : reason,
      formulaDetail: reason || settledIn.length ? calculated.formula : assignedBonusExplanation(assignment, calculated).formulaDetail, revenueMinor: calculated.revenueMinor, revenueByScopeMinor: calculated.revenueByScopeMinor, poolAmountMinor: calculated.poolAmountMinor, ratePpm: version.ratePpm,
      guaranteeMinor: version.guaranteeMinor, weightUnits: assignment.member.weightUnits, weightedTotal: calculated.weightedTotal, scheduledDays: calculated.scheduledDays, covered: false, settledIn };
  });
  const evidence = { employmentId, lastDay, serviceStartOn: employee.serviceStartOn, assignments,
    payouts: performance.payoutRows.filter((row) => requiredKeys.has(dayKey(row.scopeId, row.businessDate))),
    payoutSources: [...requiredKeys].map((key) => ({ key, source: rawByKey.get(key) ?? null })),
    scheduleRows: performance.scheduleRows.filter((row) => row.employmentId === employmentId && personalKeys.has(dayKey(row.scopeId, row.workDate))), scheduleVersions, claims, outcomes: items };
  return { period, items, evidence };
}

export async function estimateHrOffboardingBonus(db: Database, employmentId: string, lastDay: string): Promise<HrOffboardingBonusEstimate> {
  const before = await offboardingBonusState(db, employmentId, lastDay);
  const evidence = stableJson(before.evidence);
  const after = await offboardingBonusState(db, employmentId, lastDay);
  if (evidence !== stableJson(after.evidence)) throw new HrError(409, "獎金來源在讀取期間變更，請重新試算。 ");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(evidence)));
  const sourceHash = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const deferredCount = before.items.filter((item) => item.status === "deferred").length;
  const calculatedMinor = before.items.filter((item) => item.status === "calculated").reduce((sum, item) => sum + item.automaticMinor!, 0);
  if (!Number.isSafeInteger(calculatedMinor) || calculatedMinor > 100_000_000_000) throw new HrError(400, "獎金試算金額超過可核定範圍，請確認來源。 ");
  return { version: "hr-offboarding-bonus-v1", employmentId, lastDay, periodKey: before.period.periodKey, sourceHash, calculatedMinor, automaticMinor: deferredCount ? null : calculatedMinor, deferredCount, items: before.items,
    warnings: deferredCount ? ["尚有未齊資料項目；本次只採已可計算小計，不代表所有獎金為零或已結清。"] : before.items.length ? [] : ["未套用本期獎金政策；若另有協議給付，請切換人工核定並記錄來源。"] };
}

export async function resolveHrOffboardingBonus(db: Database, employmentId: string, lastDay: string, plan: { bonusMinor: number; calculationBasis: string; deferredBonusNote: string; deferredBonusDueOn: string | null; bonusCalculation?: HrOffboardingBonusInput }): Promise<HrOffboardingBonusSnapshot> {
  const estimate = await estimateHrOffboardingBonus(db, employmentId, lastDay);
  const input = plan.bonusCalculation ?? { mode: "manual", sourceHash: estimate.sourceHash, adjustmentReason: plan.calculationBasis, resolveDeferred: false };
  if (input.sourceHash !== estimate.sourceHash) throw new HrError(409, "獎金來源或日期已變更，請重新試算後覆核。 ");
  if (input.mode !== "auto" && input.mode !== "manual") throw new HrError(400, "請選擇獎金核定模式。 ");
  const adjustmentReason = input.adjustmentReason?.trim() ?? "";
  if (input.mode === "manual" && (!adjustmentReason || adjustmentReason.length > 1000)) throw new HrError(400, "人工調整獎金須填寫原因與來源依據（最多 1000 字）。 ");
  if (input.mode === "auto" && (plan.bonusMinor !== estimate.calculatedMinor || input.resolveDeferred)) throw new HrError(409, "本次獎金必須符合系統已可計算小計；額外給付請明確切換人工模式。 ");
  const resolveDeferred = input.mode === "manual" && input.resolveDeferred === true;
  if (estimate.deferredCount && !resolveDeferred && (!plan.deferredBonusNote.trim() || !plan.deferredBonusDueOn)) throw new HrError(400, "獎金尚有未齊資料項目，請列明待補發項目、負責人與預計核算日；不可直接當成零元結清。 ");
  const items = estimate.items.map((item) => ({ ...item, covered: item.status === "calculated" || item.status === "deferred" && resolveDeferred, ...(item.status === "deferred" && resolveDeferred ? { status: "manual" as const, reason: adjustmentReason } : {}) }));
  return { ...estimate, items, mode: input.mode, finalMinor: plan.bonusMinor, adjustmentReason, resolveDeferred, legacyInput: !plan.bonusCalculation };
}

export async function hrOffboardingBonusNeedsReview(db: Database, employmentId: string, lastDay: string, json: string | null) {
  if (!json) return false;
  try {
    const saved = JSON.parse(json) as HrOffboardingBonusSnapshot;
    return saved.version !== "hr-offboarding-bonus-v1" || saved.sourceHash !== (await estimateHrOffboardingBonus(db, employmentId, lastDay)).sourceHash;
  } catch (error) { if (error instanceof HrError || error instanceof SyntaxError) return true; throw error; }
}

export interface HrPayrollCandidateExclusions {
  employeeUserIds: string[];
  workerIds: string[];
  allEmployees: boolean;
  allWorkers: boolean;
}

/** 同月份已有結果或排隊中的工作都不能再次試算；撤回後需刪除舊批次才會重新開放。 */
export async function listHrPayrollCandidateExclusions(db: Database, periodKey: string, excludeRequestId?: string): Promise<HrPayrollCandidateExclusions> {
  const period = periodFromKey(periodKey);
  const [employeeRows, workerRows, activeJobs] = await Promise.all([
    db.all<{ employeeUserId: string }>(sql`SELECT DISTINCT employment.employee_user_id AS employeeUserId
      FROM hr_payslips AS payslip
      INNER JOIN hr_employments AS employment ON employment.id=payslip.employment_id
      INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id=payslip.payroll_run_id
      INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id=payroll_run.payroll_period_id
      WHERE payroll_period.period_key=${period.periodKey} AND payroll_run.status <> 'failed' AND employment.employee_user_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals AS withdrawn WHERE withdrawn.payroll_run_id=payroll_run.id AND withdrawn.person_kind='employee' AND withdrawn.person_id=payslip.employment_id)`),
    db.all<{ workerId: string }>(sql`SELECT DISTINCT worker_result.worker_id AS workerId
      FROM hr_payroll_worker_results AS worker_result
      INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id=worker_result.payroll_run_id
      INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id=payroll_run.payroll_period_id
      WHERE payroll_period.period_key=${period.periodKey} AND payroll_run.status <> 'failed'
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals AS withdrawn WHERE withdrawn.payroll_run_id=payroll_run.id AND withdrawn.person_kind='worker' AND withdrawn.person_id=worker_result.worker_id)`),
    db.select({ requestId: hrPayrollJobs.requestId, calculationInputJson: hrPayrollJobs.calculationInputJson })
      .from(hrPayrollJobs)
      .where(sql`${hrPayrollJobs.status} IN ('queued', 'calculating')`),
  ]);
  const employeeUserIds = new Set(employeeRows.map((row) => row.employeeUserId));
  const workerIds = new Set(workerRows.map((row) => row.workerId));
  const periodJobs = activeJobs
    .filter((job) => job.requestId !== excludeRequestId)
    .map((job) => parsePayrollCalculationInput(job.calculationInputJson))
    .filter((input) => input.periodKey === period.periodKey);
  const hasAttendanceFilteredJob = periodJobs.some((input) => input.attendanceMode === "general" || input.attendanceMode === "scheduled");
  const attendanceRows = hasAttendanceFilteredJob
    ? await db.select({
      employeeUserId: hrEmployments.employeeUserId,
      attendanceMode: sql<string>`coalesce((SELECT attendance_mode FROM hr_employment_attendance_settings WHERE employment_id = ${hrEmployments.id}), 'general')`,
      archivedAt: hrEmployments.archivedAt,
    }).from(hrEmployments)
      .innerJoin(users, eq(users.id, hrEmployments.employeeUserId))
      .where(hrEmployableUser)
    : [];
  let allEmployees = false;
  let allWorkers = false;
  for (const input of periodJobs) {
    const selectedEmployeeUserIds = payrollEmployeeUserIdsFromInput(input);
    const selectedWorkerIds = payrollWorkerIdsFromInput(input);
    const attendanceMode = input.attendanceMode === "general" || input.attendanceMode === "scheduled" ? input.attendanceMode : null;
    if (selectedEmployeeUserIds === undefined || selectedEmployeeUserIds === null) {
      if (attendanceMode) {
        for (const row of attendanceRows) {
          if (!row.archivedAt && row.employeeUserId && row.attendanceMode === attendanceMode) employeeUserIds.add(row.employeeUserId);
        }
      } else {
        allEmployees = true;
      }
    } else if (attendanceMode) {
      const selectedIds = new Set(selectedEmployeeUserIds);
      for (const row of attendanceRows) {
        if (row.employeeUserId && selectedIds.has(row.employeeUserId) && row.attendanceMode === attendanceMode) employeeUserIds.add(row.employeeUserId);
      }
    } else {
      for (const userId of selectedEmployeeUserIds) employeeUserIds.add(userId);
    }
    if (selectedWorkerIds === undefined || selectedWorkerIds === null) allWorkers = true;
    else for (const workerId of selectedWorkerIds) workerIds.add(workerId);
  }
  return { employeeUserIds: [...employeeUserIds], workerIds: [...workerIds], allEmployees, allWorkers };
}

function assertPayrollSelectionAvailable(input: HrPayrollCalculationInput, exclusions: HrPayrollCandidateExclusions): void {
  const excludedEmployeeIds = new Set(exclusions.employeeUserIds);
  const excludedWorkerIds = new Set(exclusions.workerIds);
  if ((input.employeeUserIds === undefined && exclusions.allEmployees)
    || (input.employeeUserIds?.length && (exclusions.allEmployees || input.employeeUserIds.some((userId) => excludedEmployeeIds.has(userId))))) {
    throw new HrError(409, "選取的員工本月已有試算結果或正在試算，請重新整理名單。 ");
  }
  if ((input.workerIds === undefined && exclusions.allWorkers)
    || (input.workerIds?.length && (exclusions.allWorkers || input.workerIds.some((workerId) => excludedWorkerIds.has(workerId))))) {
    throw new HrError(409, "選取的支援人員本月已有試算結果或正在試算，請重新整理名單。 ");
  }
}

export async function assertHrPayrollSelectionAvailable(db: Database, input: HrPayrollCalculationInput): Promise<void> {
  assertPayrollSelectionAvailable(input, await listHrPayrollCandidateExclusions(db, input.periodKey, input.requestId));
}

/**
 * 以明確輸入的示範規則試算薪資：月薪整月按月薪給付，排班制且有月休設定時再依實際排班日數調整；
 * 入職／離職未滿整月才以 30 日制按在職日數比例計算；核准付薪加班、申請上凍結的給薪比例；
 * 勞健保依系統預設或公司覆核的有效負擔規則計算。
 */
export async function calculateHrPayroll(db: Database, input: HrPayrollCalculationInput, actor: HrActor, options: HrPayrollCalculationOptions = {}): Promise<HrPayrollRunResult> {
  if (JSON.stringify(input).length > HR_PAYROLL_CALCULATION_INPUT_JSON_MAX_LENGTH) {
    throw new HrError(400, "薪資試算輸入資料過大，請縮小試算人員範圍後再試。 ");
  }
  const period = periodFromKey(input.periodKey);
  const requestedRunName = input.runName?.trim();
  if (input.runName !== undefined && (!requestedRunName || Array.from(requestedRunName).length > PAYROLL_RUN_NAME_MAX_LENGTH)) {
    throw new HrError(400, `結算名稱必須是 1～${PAYROLL_RUN_NAME_MAX_LENGTH} 個字。`);
  }
  const monthlyDivisorDays = 30;
  const standardDailyHours = input.standardDailyHours ?? 8;
  if ((input.monthlyDivisorDays !== undefined && input.monthlyDivisorDays !== 30) || !Number.isFinite(standardDailyHours) || standardDailyHours <= 0 || standardDailyHours > 24) {
    throw new HrError(400, "薪資計算固定採月薪除以 30 日；每日工時設定不正確。 ");
  }
  const payDate = input.payDate === undefined || input.payDate === "" ? null : input.payDate;
  if (payDate !== null && !isDateOnly(payDate)) throw new HrError(400, "發薪日必須是有效的 YYYY-MM-DD 日期。 ");

  const [existing] = input.requestId ? await db.select({ id: hrPayrollRuns.id }).from(hrPayrollRuns).where(eq(hrPayrollRuns.requestId, input.requestId)).limit(1) : [];
  if (existing) return getPayrollRunResult(db, existing.id, ["requestId 已存在，回傳原試算結果。"]);
  const [existingPeriod] = await db.select({ status: hrPayrollPeriods.status }).from(hrPayrollPeriods).where(eq(hrPayrollPeriods.id, `payroll-period-${period.periodKey}`)).limit(1);
  if (existingPeriod?.status === "closed") throw new HrError(409, "該月份已結帳，不能重新建立薪資試算。 ");
  const candidateExclusions = await listHrPayrollCandidateExclusions(db, period.periodKey, input.requestId);
  assertPayrollSelectionAvailable(input, candidateExclusions);
  const excludedEmployeeUserIds = new Set(candidateExclusions.employeeUserIds);
  const excludedWorkerIds = new Set(candidateExclusions.workerIds);

  const payrollEmploymentStatus = input.employeeUserIds === undefined ? payrollEligibleEmployment(period) : sql`1=1`;
  const employeeRows = await db.select({
    employmentId: hrEmployments.id,
    employeeUserId: sql<string>`${hrEmployments.employeeUserId}`.as("payroll_employee_user_id"),
    employeeNumber: hrEmployments.employeeNumber,
    employeeName: displayName,
    serviceStartOn: hrEmploymentServicePeriods.serviceStartOn,
    lastDay: offboardingLastDay,
    attendanceMode: sql<string>`coalesce((SELECT attendance_mode FROM hr_employment_attendance_settings WHERE employment_id = ${hrEmployments.id}), 'general')`,
    monthlyRestDays: sql<number | null>`(SELECT monthly_rest_days FROM hr_employment_attendance_settings WHERE employment_id = ${hrEmployments.id})`,
    employeeRevision: hrEmployments.revision,
    archivedAt: hrEmployments.archivedAt,
  }).from(hrEmployments)
    .innerJoin(users, eq(users.id, hrEmployments.employeeUserId))
    .leftJoin(hrEmploymentServicePeriods, eq(hrEmploymentServicePeriods.employmentId, hrEmployments.id))
    .where(and(payrollEmploymentStatus, or(hrEmployableUser, sql`${offboardingLastDay} >= ${period.start}`)));
  const selectedEmployees = employeeRows.filter((row) => employeeSelected(row, input)
    && (input.employeeUserIds !== undefined || (!candidateExclusions.allEmployees && !excludedEmployeeUserIds.has(row.employeeUserId))));
  const employees = selectedEmployees.filter((employee) => employmentDaysForPeriod(employee, period).length > 0);
  const employeesWithoutPeriod = selectedEmployees.filter((employee) => !employees.includes(employee));
  if (input.employeeUserIds !== undefined && employeesWithoutPeriod.length) {
    const employeeDetails = employeesWithoutPeriod.map((employee) => `${employee.employeeName}（服務年資起算日：${employee.serviceStartOn ?? "未設定"}）`).join("、");
    throw new HrError(400, `以下員工在 ${period.periodKey} 沒有在職區間，無法計算薪資：${employeeDetails}。請至員工管理確認服務年資起算日。`);
  }
  await assertHrOffboardingsReady(db, employees.map((employee) => employee.employmentId), period.periodKey);
  const departures = await db.select(offboardingSourceFields).from(hrOffboardings).where(inJsonArray(hrOffboardings.employmentId, employees.map((employee) => employee.employmentId)));
  const departureById = new Map(departures.filter((row) => row.lastDay.slice(0, 7) === period.periodKey).map((row) => [row.employmentId, row]));
  await ensureHrAnnualLeaveEntitlements(db, { asOfDate: period.end, createdBy: actor.id });
  const annualLeaveSettlements = await listHrAnnualLeaveSettlementCandidates(db, { asOfDate: period.end, periodStart: period.start, employmentIds: employees.map((employee) => employee.employmentId) });
  // 支援人員沒有平台帳號；薪資資格來自已發布班表、特殊上班日或已核准付薪加班，不套用獎金 policy。
  const periodStartUtc = taipeiMidnightUtc(period.start);
  const periodEndUtc = taipeiMidnightUtc(period.end);
  const workerOvertime = await db.select().from(hrWorkerOvertimeRequests).where(and(
    eq(hrWorkerOvertimeRequests.status, "approved"),
    sql`(${hrWorkerOvertimeRequests.requestedEnd} > ${periodStartUtc} AND ${hrWorkerOvertimeRequests.requestedStart} < ${periodEndUtc}) OR (${hrWorkerOvertimeRequests.actualStart} IS NOT NULL AND ${hrWorkerOvertimeRequests.actualEnd} > ${periodStartUtc} AND ${hrWorkerOvertimeRequests.actualStart} < ${periodEndUtc})`,
  ));
  const paidOvertimeWorkerIds = [...new Set(workerOvertime.filter((row) => row.settlementKind === "pay").map((row) => row.workerId))];
  const scheduledEmployeeRows = await db.select({ id: hrScheduleEntries.id, employmentId: hrScheduleEntries.employmentId, scopeId: hrScheduleEntries.scopeId, shiftVersionId: hrScheduleEntries.shiftVersionId, shiftTemplateId: hrShiftVersions.shiftTemplateId, shiftGroupId: hrScheduleEntries.shiftGroupId, workDate: hrScheduleEntries.workDate, startsAt: hrScheduleEntries.startsAt, endsAt: hrScheduleEntries.endsAt, standardMinutes: hrScheduleEntries.standardMinutes, breakMinutes: hrScheduleEntries.breakMinutes, requiredHeadcount: hrScheduleEntries.requiredHeadcount, attendanceStatus: hrScheduleEntries.attendanceStatus }).from(hrScheduleEntries)
    .innerJoin(hrShiftVersions, eq(hrShiftVersions.id, hrScheduleEntries.shiftVersionId))
    .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
    .where(and(
      eq(hrScheduleVersions.status, "published"),
      eq(hrScheduleVersions.periodStart, period.start), eq(hrScheduleVersions.periodEnd, period.end),
      sql`${hrScheduleVersions.versionNumber} = (SELECT max(latest_schedule_version.version_number) FROM hr_schedule_versions AS latest_schedule_version WHERE latest_schedule_version.period_start = ${period.start} AND latest_schedule_version.period_end = ${period.end} AND latest_schedule_version.status = 'published')`,
      sql`${hrScheduleEntries.workDate} >= ${period.start}`, sql`${hrScheduleEntries.workDate} < ${period.end}`,
    ));
  const scheduledWorkerRowsAll = await db.select({ id: hrScheduleWorkerEntries.id, workerId: hrScheduleWorkerEntries.workerId, workerName: hrEmployments.legalName, archivedAt: hrEmployments.archivedAt, scopeId: hrScheduleWorkerEntries.scopeId, shiftVersionId: hrScheduleWorkerEntries.shiftVersionId, shiftTemplateId: hrShiftVersions.shiftTemplateId, shiftGroupId: hrScheduleWorkerEntries.shiftGroupId, workDate: hrScheduleWorkerEntries.workDate, startsAt: hrScheduleWorkerEntries.startsAt, endsAt: hrScheduleWorkerEntries.endsAt, standardMinutes: hrScheduleWorkerEntries.standardMinutes, breakMinutes: hrScheduleWorkerEntries.breakMinutes, requiredHeadcount: hrScheduleWorkerEntries.requiredHeadcount, attendanceStatus: hrScheduleWorkerEntries.attendanceStatus }).from(hrScheduleWorkerEntries)
    .innerJoin(hrShiftVersions, eq(hrShiftVersions.id, hrScheduleWorkerEntries.shiftVersionId))
    .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleWorkerEntries.scheduleVersionId))
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrScheduleWorkerEntries.workerId))
    .where(and(
      eq(hrScheduleVersions.status, "published"),
      eq(hrScheduleVersions.periodStart, period.start), eq(hrScheduleVersions.periodEnd, period.end),
      sql`${hrScheduleVersions.versionNumber} = (SELECT max(latest_schedule_version.version_number) FROM hr_schedule_versions AS latest_schedule_version WHERE latest_schedule_version.period_start = ${period.start} AND latest_schedule_version.period_end = ${period.end} AND latest_schedule_version.status = 'published')`,
      sql`${hrScheduleWorkerEntries.workDate} >= ${period.start}`, sql`${hrScheduleWorkerEntries.workDate} < ${period.end}`,
      eq(hrEmployments.personKind, "worker"),
    ));
  const requestedWorkerIds = input.workerIds;
  // 特殊上班日不要求先有排班；沒有班表的支援人員用零工時列進來，月／日薪仍可依日期計算，固定時薪則由下方異常提示處理。
  const specialWorkdays = await listHrSpecialWorkdaysForPayroll(db, period.start, period.end, requestedWorkerIds === undefined ? undefined : { employmentIds: employees.map((employee) => employee.employmentId), workerIds: requestedWorkerIds });
  const specialWorkerIds = [...new Set(specialWorkdays.flatMap((item) => item.workerId ? [item.workerId] : []))];
  const specialWorkerNames = specialWorkerIds.length
    ? await db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName, archivedAt: hrEmployments.archivedAt }).from(hrEmployments).where(and(inJsonArray(hrEmployments.id, specialWorkerIds), eq(hrEmployments.personKind, "worker")))
    : [];
  const specialWorkerById = new Map(specialWorkerNames.map((worker) => [worker.id, worker]));
  type WorkerScheduleRow = typeof scheduledWorkerRowsAll[number];
  const scheduledWorkerDates = new Set(scheduledWorkerRowsAll.map((row) => `${row.workerId}:${row.workDate}`));
  const specialWorkerRows: WorkerScheduleRow[] = specialWorkdays.flatMap((item) => {
    if (!item.workerId || scheduledWorkerDates.has(`${item.workerId}:${item.workDate}`)) return [];
    const worker = specialWorkerById.get(item.workerId);
    if (!worker) return [];
    const midnight = `${item.workDate}T00:00:00Z`;
    return [{ id: `special-workday-${item.workerId}-${item.workDate}`, workerId: item.workerId, workerName: worker.displayName, archivedAt: worker.archivedAt, scopeId: "special-workday", shiftTemplateId: `special-workday:${item.workerId}`, shiftVersionId: "special-workday", shiftGroupId: `special-workday:${item.workerId}:${item.workDate}`, workDate: item.workDate, startsAt: midnight, endsAt: midnight, standardMinutes: 0, breakMinutes: 0, requiredHeadcount: 1, attendanceStatus: "scheduled" as const }];
  });
  const workerRowsAll: WorkerScheduleRow[] = [...scheduledWorkerRowsAll, ...specialWorkerRows];
  const eligibleWorkerIdSet = new Set([...workerRowsAll.map((row) => row.workerId), ...paidOvertimeWorkerIds]);
  const missingWorkerIds = requestedWorkerIds?.filter((workerId) => !eligibleWorkerIdSet.has(workerId)) ?? [];
  if (missingWorkerIds.length) {
    const missingWorkers = await db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName }).from(hrEmployments).where(and(inJsonArray(hrEmployments.id, missingWorkerIds), eq(hrEmployments.personKind, "worker")));
    const namesById = new Map(missingWorkers.map((worker) => [worker.id, worker.displayName]));
    throw new HrError(400, `以下支援人員在 ${period.periodKey} 沒有已發布排班、特殊上班日或核准付薪加班，無法計算薪資：${missingWorkerIds.map((workerId) => namesById.get(workerId) ?? workerId).join("、")}。`);
  }
  const scheduledWorkerRows = workerRowsAll.filter((row) => (requestedWorkerIds === undefined || requestedWorkerIds.includes(row.workerId))
    && (requestedWorkerIds !== undefined || (!candidateExclusions.allWorkers && !excludedWorkerIds.has(row.workerId))));
  const selectedWorkerIds = requestedWorkerIds !== undefined
    ? [...new Set(requestedWorkerIds)]
    : [...eligibleWorkerIdSet].filter((workerId) => !candidateExclusions.allWorkers && !excludedWorkerIds.has(workerId));
  const workerProfiles = selectedWorkerIds.length
    ? await db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName }).from(hrEmployments).where(and(inJsonArray(hrEmployments.id, selectedWorkerIds), eq(hrEmployments.personKind, "worker")))
    : [];
  const workerNamesById = new Map(workerProfiles.map((worker) => [worker.id, worker.displayName]));
  const runName = requestedRunName ?? suggestedPayrollRunName(input.employeeUserIds, input.workerIds, [...selectedEmployees.map((employee) => employee.employeeName), ...workerNamesById.values()]);
  const scheduledRowsByEmploymentDate = new Map<string, typeof scheduledEmployeeRows>();
  for (const row of scheduledEmployeeRows) {
    const key = `${row.employmentId}:${row.workDate}`;
    scheduledRowsByEmploymentDate.set(key, [...(scheduledRowsByEmploymentDate.get(key) ?? []), row]);
  }
  if (!employees.length && !selectedWorkerIds.length) throw new HrError(400, "指定月份沒有符合條件的啟用中員工、已發布支援排班或核准付薪加班。 ");
  const expectedResultCount = employees.length + selectedWorkerIds.length;
  await options.onProgress?.({ phase: "preparing", expectedCount: expectedResultCount, completedCount: 0 });

  const compensations = await db.select().from(hrCompensationVersions).where(and(
    sql`${hrCompensationVersions.voidedAt} IS NULL`,
    sql`${hrCompensationVersions.validFrom} < ${period.end}`,
    sql`(${hrCompensationVersions.validTo} IS NULL OR ${hrCompensationVersions.validTo} > ${period.start})`,
  ));
  const compensationItems = compensations.length ? await db.select().from(hrCompensationItems).where(inJsonArray(hrCompensationItems.compensationVersionId, compensations.map((item) => item.id))) : [];
  const insurance = await db.select().from(hrInsuranceVersions).where(and(
    sql`${hrInsuranceVersions.voidedAt} IS NULL`,
    sql`${hrInsuranceVersions.validFrom} < ${period.end}`,
    sql`(${hrInsuranceVersions.validTo} IS NULL OR ${hrInsuranceVersions.validTo} >= ${period.start})`,
  ));
  const insuranceRules = await listHrInsuranceContributionRulesForPeriod(db, period);
  const workerCompensations = await db.select().from(hrWorkerCompensationVersions).where(and(
    sql`${hrWorkerCompensationVersions.voidedAt} IS NULL`,
    sql`${hrWorkerCompensationVersions.validFrom} < ${period.end}`,
    sql`(${hrWorkerCompensationVersions.validTo} IS NULL OR ${hrWorkerCompensationVersions.validTo} > ${period.start})`,
  ));
  const leaveCandidates = await db.select().from(hrLeaveRequests).where(and(
    eq(hrLeaveRequests.status, "approved"),
    // 次月第一天凌晨的請假仍可能屬於本月最後一天的跨夜班。
    sql`(${hrLeaveRequests.startsOn} < ${period.end} OR (${hrLeaveRequests.calculationMode} = 'elapsed' AND ${hrLeaveRequests.startsOn} = ${period.end}))`,
    sql`${hrLeaveRequests.endsOn} > ${period.start}`,
  ));
  const leaveWorkdayBreakdowns = new Map<string, Map<string, HrLeaveWorkdayBreakdown>>();
  const leaves = await payrollLeavesForPeriod(db, leaveCandidates, period, leaveWorkdayBreakdowns);
  const monthlyData = await listHrMonthlyEntriesForPayroll(db, period.start, period.end);
  const calendarDays = dateRange(period.start, period.end);
  const calendarSpecials = await resolveCalendarSpecials(db, calendarDays);
  const typhoonRowsForDate = <T extends { scopeId: string }>(date: string, rows: T[]) => rows.filter((row) => calendarSpecialAppliesToScope(calendarSpecials.get(date), row.scopeId));
  const typhoonStopTouchesRows = <T extends { scopeId: string }>(date: string, rows: T[]) => typhoonRowsForDate(date, rows).length > 0;
  const typhoonStopAppliesToRows = <T extends { scopeId: string }>(date: string, rows: T[]) => rows.length > 0 && typhoonRowsForDate(date, rows).length === rows.length;
  const missingCompensation = employees.flatMap((employee) => employmentDaysForPeriod(employee, period)
    .filter((day) => !covering(compensations.filter((row) => row.employmentId === employee.employmentId), day))
    .map((day) => `${employee.employeeName}（${day}）`));
  if (missingCompensation.length) throw new HrError(400, `以下員工在部分計算日沒有有效薪資基準：${missingCompensation.slice(0, 10).join("、")}${missingCompensation.length > 10 ? "…" : ""}。`);
  const hourlyMissing = employees.flatMap((employee) => {
    const rows = compensations.filter((row) => row.employmentId === employee.employmentId);
    return employmentDaysForPeriod(employee, period)
      .filter((day) => covering(rows, day)?.payBasis === "hourly" && !monthlyData.hourly.some((entry) => entry.employmentId === employee.employmentId && entry.workDate === day) && !typhoonStopAppliesToRows(day, scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? []))
      .map((day) => `${employee.employeeName}（${day}）`);
  });
  if (hourlyMissing.length) throw new HrError(400, `以下時薪員工尚未逐日登記工時或明確標記無工時：${hourlyMissing.slice(0, 10).join("、")}${hourlyMissing.length > 10 ? "…" : ""}。`);
  const missingWorkerCompensation = scheduledWorkerRows.flatMap((row) => !covering(workerCompensations.filter((item) => item.workerId === row.workerId), row.workDate) ? [`${row.workerName}（${row.workDate}）`] : []);
  if (missingWorkerCompensation.length) throw new HrError(400, `以下支援排班日期沒有有效薪資基準：${missingWorkerCompensation.slice(0, 10).join("、")}${missingWorkerCompensation.length > 10 ? "…" : ""}。`);
  const payrollAdjustments = await listHrPayrollAdjustmentsForPeriod(db, period.periodKey);
  // 補休加班不發錢，但會佔掉當天的累計時數、影響後面付薪加班的級距，所以也要讀進來。
  const overtime = await db.select().from(hrOvertimeRequests).where(and(
    eq(hrOvertimeRequests.status, "approved"),
    sql`(${hrOvertimeRequests.requestedEnd} > ${periodStartUtc} AND ${hrOvertimeRequests.requestedStart} < ${periodEndUtc}) OR (${hrOvertimeRequests.actualStart} IS NOT NULL AND ${hrOvertimeRequests.actualEnd} > ${periodStartUtc} AND ${hrOvertimeRequests.actualStart} < ${periodEndUtc})`,
  ));
  const clocks = await db.select().from(hrClockEvents).where(and(
    sql`${hrClockEvents.occurredAt} >= ${periodStartUtc}`,
    sql`${hrClockEvents.occurredAt} < ${periodEndUtc}`,
  ));
  const bonusAssignments = await listPayrollBonusAssignments(db, period);
  // D1 的多個讀取不是一個長交易；重新擷取來源並比對，避免試算讀到來源異動前後的混合版本。
  const sourceSnapshotBeforeCalculation = await getPayrollSourceSnapshot(db, {
    period,
    employmentIds: employees.map((employee) => employee.employmentId),
    workerIds: selectedWorkerIds,
  });
  const readState = JSON.parse(sourceSnapshotBeforeCalculation) as { offboardings?: typeof departures; employments: Array<{ id: string; serviceStartOn: string | null; lastDay: string | null }> };
  if (stableJson(departures) !== stableJson(readState.offboardings ?? []) || employees.some((employee) => {
    const saved = readState.employments.find((row) => row.id === employee.employmentId);
    return !saved || saved.lastDay !== employee.lastDay || saved.serviceStartOn !== employee.serviceStartOn;
  })) throw new HrError(409, "任職或離職結算來源在試算期間變更，請重新試算。 ");
  const { payouts, bonusScheduledDays, membersByVersion } = await loadPayrollBonusPerformance(db, period, bonusAssignments);
  const bonusClaims = await listPayrollBonusClaims(db, period.periodKey, employees.map((employee) => employee.employmentId));
  // 一般辦公模式的日支項目看的是這一份：行事曆說是平日的才算上班日，補班日在裡面、國定假日不在。
  const dayTypes = await resolveDayTypes(db, calendarDays);
  const workdayDates = new Set(calendarDays.filter((date) => dayTypes.get(date) === "weekday"));
  const statementRows: Array<{ employee: HrPayrollEmployeeResult; payslipId: string; lines: HrPayrollLineResult[]; compensationIds: string[]; insuranceIds: string[] }> = [];
  const calculationWarnings = new Set<string>();
  const clockedEmployeeDates = new Set(clocks.filter((row) => row.employmentId).map((row) => `${row.employmentId}:${taipeiDateFromUtcWallClock(row.occurredAt)}`));
  // 分配資格直接採第一份來源快照，避免 preparing 回呼後把舊資格／封存狀態算進新快照的結果。
  const allocationSnapshot = JSON.parse(sourceSnapshotBeforeCalculation) as {
    allocationEmploymentStates: Array<{ employmentId: string; archivedAt: string | null; userStatus: string; lastDay?: string | null }>;
    allocationWorkerStates?: Array<{ workerId: string; archivedAt: string | null }>;
  };
  const activeEmploymentIds = eligibleScheduleEmploymentIds(allocationSnapshot.allocationEmploymentStates);
  const allocationLastDays = new Map(allocationSnapshot.allocationEmploymentStates.map((row) => [row.employmentId, row.lastDay]));
  const workerArchiveById = new Map((allocationSnapshot.allocationWorkerStates ?? []).map((row) => [row.workerId, row.archivedAt]));
  const allocationRows: SchedulePayrollRow[] = [
    ...scheduledEmployeeRows.filter((row) => activeEmploymentIds.has(row.employmentId) && (!allocationLastDays.get(row.employmentId) || row.workDate <= allocationLastDays.get(row.employmentId)!)).map((row) => ({ ...row, archivedAt: null, personKind: "employee" as const, personId: row.employmentId })),
    ...workerRowsAll.map((row) => ({ ...row, archivedAt: workerArchiveById.has(row.workerId) ? workerArchiveById.get(row.workerId)! : row.archivedAt, personKind: "worker" as const, personId: row.workerId })),
  ];
  const rowsByScheduleGroup = new Map<string, SchedulePayrollRow[]>();
  for (const row of allocationRows) {
    const key = scheduleAllocationGroupKey(row);
    rowsByScheduleGroup.set(key, [...(rowsByScheduleGroup.get(key) ?? []), row]);
  }
  const employeeScheduleAllocations = new Map<string, SchedulePayAllocation[]>();
  const workerScheduleAllocations = new Map<string, SchedulePayAllocation>();
  const schedulePayAllocationsByGroup = new Map<string, SchedulePayAllocation[]>();
  const employeeAllocationDetails = new Map<string, ScheduleAllocationDetail[]>();
  const workerAllocationDetails = new Map<string, ScheduleAllocationDetail[]>();
  const workerCompensationsById = new Map<string, typeof workerCompensations>();
  for (const compensation of workerCompensations) {
    workerCompensationsById.set(compensation.workerId, [...(workerCompensationsById.get(compensation.workerId) ?? []), compensation]);
  }
  for (const [groupKey, groupRows] of rowsByScheduleGroup) {
    // 活動人員的列會整批重新發布，代表新需求；封存舊快照不能把已調降的人力拉回去。全班封存時仍採保存值。
    const currentSnapshotRows = groupRows.filter((row) => !row.archivedAt);
    const headcountRows = currentSnapshotRows.length ? currentSnapshotRows : groupRows;
    const headcounts = new Set(headcountRows.map((row) => row.requiredHeadcount));
    if (headcounts.size > 1 && groupRows.some((row) => row.personKind === "worker" ? selectedWorkerIds.includes(row.personId) : employees.some((employee) => employee.employmentId === row.personId))) {
      throw new HrError(409, "同班排班需求人力快照不一致，請先確認封存人員的歷史排班，再重新發布並試算。 ");
    }
    const requiredHeadcount = Math.max(1, ...headcounts);
    if (groupRows.length !== requiredHeadcount) {
      calculationWarnings.add(`排班 ${groupRows[0]!.workDate}（${groupRows[0]!.scopeId}）已安排 ${groupRows.length}／需求 ${requiredHeadcount} 人，請確認人力。`);
    }
    const effectiveStatus = (row: SchedulePayrollRow) => row.attendanceStatus === "absent"
      ? "absent" as const
      : row.attendanceStatus === "present" || row.personKind === "employee" && clockedEmployeeDates.has(`${row.personId}:${row.workDate}`)
        ? "present" as const
        : "scheduled" as const;
    const statuses = groupRows.map((row) => ({ row, status: effectiveStatus(row) }));
    const eligibleRows = statuses.filter((item) => item.status !== "absent");
    if (!eligibleRows.length) calculationWarnings.add(`排班 ${groupRows[0]!.workDate}（${groupRows[0]!.scopeId}）沒有有效出勤人員，該班薪資單位未分配。`);
    // 需求人力是單位池上限；有效人數超額時均分，未排滿時不把空缺單位轉給在班人員。
    const unitPool = Math.min(requiredHeadcount, eligibleRows.length);
    const unitDivisor = eligibleRows.length ? greatestCommonDivisor(unitPool, eligibleRows.length) : 1;
    const eligibleUnitNumerator = eligibleRows.length ? unitPool / unitDivisor : 0;
    const eligibleUnitDenominator = eligibleRows.length ? eligibleRows.length / unitDivisor : 1;
    for (const { row, status } of statuses) {
      const eligible = status !== "absent";
      const unitNumerator = eligible ? eligibleUnitNumerator : 0;
      const unitDenominator = eligible ? eligibleUnitDenominator : 1;
      const allocatedUnits = unitNumerator / unitDenominator;
      const rowScheduledHours = scheduledHours(row);
      const workerCompensation = row.personKind === "worker"
        ? covering(workerCompensationsById.get(row.personId) ?? [], row.workDate)
        : undefined;
      const detail: ScheduleAllocationDetail = {
        date: row.workDate,
        shiftGroupId: row.shiftGroupId,
        scopeId: row.scopeId,
        shiftVersionId: row.shiftVersionId,
        requiredHeadcount,
        assignedCount: groupRows.length,
        effectiveCount: eligibleRows.length,
        attendanceStatus: status,
        allocatedUnits,
        unitNumerator,
        unitDenominator,
        ...(row.personKind === "worker" ? { payBasis: workerCompensation?.payBasis ?? null } : {}),
        scheduledHours: rowScheduledHours,
        payableHours: rowScheduledHours * allocatedUnits,
      };
      const allocation: SchedulePayAllocation = { detail, row };
      schedulePayAllocationsByGroup.set(groupKey, [...(schedulePayAllocationsByGroup.get(groupKey) ?? []), allocation]);
      if (row.personKind === "employee") {
        const key = `${row.personId}:${row.workDate}`;
        employeeScheduleAllocations.set(key, [...(employeeScheduleAllocations.get(key) ?? []), allocation]);
        employeeAllocationDetails.set(row.personId, [...(employeeAllocationDetails.get(row.personId) ?? []), detail]);
      } else {
        workerScheduleAllocations.set(row.id, allocation);
        workerAllocationDetails.set(row.personId, [...(workerAllocationDetails.get(row.personId) ?? []), detail]);
      }
    }
  }
  const employeeCompensationsById = new Map<string, typeof compensations>();
  for (const compensation of compensations) {
    employeeCompensationsById.set(compensation.employmentId, [...(employeeCompensationsById.get(compensation.employmentId) ?? []), compensation]);
  }
  const scheduleBaseAmountEntriesByGroup = new Map<string, Array<{ allocation: SchedulePayAllocation; amountMinor: number; payBasis: "monthly" | "daily" | "hourly" }>>();
  for (const allocations of schedulePayAllocationsByGroup.values()) {
    for (const allocation of allocations) {
      const { row } = allocation;
      const compensation = row.personKind === "employee"
        ? covering(employeeCompensationsById.get(row.personId) ?? [], row.workDate)
        : covering(workerCompensationsById.get(row.personId) ?? [], row.workDate);
      if (!compensation || compensation.payBasis === "hourly" && row.personKind === "employee") continue;
      const amountMinor = compensation.payBasis === "daily"
        ? compensation.baseAmountMinor
        : compensation.payBasis === "monthly"
          ? Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)
          : Math.round(compensation.baseAmountMinor * scheduledHours(row));
      const key = `${scheduleAllocationGroupKey(row)}:${compensation.payBasis}`;
      scheduleBaseAmountEntriesByGroup.set(key, [...(scheduleBaseAmountEntriesByGroup.get(key) ?? []), { allocation, amountMinor, payBasis: compensation.payBasis }]);
    }
  }
  const scheduleBaseAmountAllocationsByRow = new Map<string, { baseAmountMinor: number; allocatedAmountMinor: number; payBasis: "monthly" | "daily" | "hourly" }>();
  // 必須先納入未被選取、甚至已在另一批次結算的人員，再取出本批次結果；不能按試算名單分配餘數。
  for (const entries of scheduleBaseAmountEntriesByGroup.values()) {
    const roundedAmounts = roundScheduleAllocationGroupAmounts(entries);
    for (const { allocation, amountMinor, payBasis } of entries) {
      scheduleBaseAmountAllocationsByRow.set(allocation.row.id, { baseAmountMinor: amountMinor, allocatedAmountMinor: roundedAmounts.get(allocation.row.id) ?? 0, payBasis });
    }
  }
  type WorkerStatement = { workerId: string; workerName: string; payBasis: "monthly" | "daily" | "hourly" | "mixed"; scheduledDays: number; amountMinor: number; lines: HrPayrollLineResult[]; overtimeMinor: number; overtimeSeconds: number; overtimeExplanation: Record<string, unknown>; typhoonStopDays: number; typhoonStopPayMinor: number; compensationVersionId: string | null; scheduleAllocationDetails: ScheduleAllocationDetail[] };
  const workerStatements = new Map<string, WorkerStatement>();
  const workerRowsById = new Map<string, typeof scheduledWorkerRows>(selectedWorkerIds.map((workerId) => [workerId, []]));
  for (const row of scheduledWorkerRows) workerRowsById.set(row.workerId, [...(workerRowsById.get(row.workerId) ?? []), row]);
  for (const [workerId, rows] of workerRowsById) {
    const workerName = rows[0]?.workerName ?? workerNamesById.get(workerId) ?? workerId;
    const dates = [...new Set(rows.map((row) => row.workDate))].sort();
    const workerCompensationsForPeriod = workerCompensationsById.get(workerId) ?? [];
    const compensationIds = new Set<string>();
    const payBases = new Set<"monthly" | "daily" | "hourly">();
    let amountMinor = 0;
    let baseMinor = 0;
    let specialAdjustmentMinor = 0;
    let overtimeMinor = 0;
    let overtimeSeconds = 0;
    const baseCalculationParts: PayrollCalculationPart[] = [];
    const specialCalculationParts: PayrollCalculationPart[] = [];
    const specialAllowanceLines: HrPayrollLineResult[] = [];
    const overtimeCalculationParts: PayrollCalculationPart[] = [];
    const overtimeElapsedByDate = new Map<string, number>();
    const fixedOvertimeSnapshots: Array<{ compensationVersionId: string; overtimeRatePpm: number | null; overtimeHourlyMinor: number | null }> = [];
    const specialWorkdayRuleSnapshots = new Map<string, { workDate: string; ruleVersionId: string; overtimeRules: Array<{ fromHalfHours: number; toHalfHours: number | null; rateKind: "fixed_hourly" | "multiplier"; fixedAmountMinor: number | null; multiplierPpm: number | null }> }>();
    let typhoonStopDays = 0;
    let typhoonStopPayMinor = 0;
    let missingCompensation = false;
    const allocationFor = (row: (typeof rows)[number]) => workerScheduleAllocations.get(row.id);
    const allocatedAmount = (amount: number, row: (typeof rows)[number]) => {
      const roundedGroupAmount = scheduleBaseAmountAllocationsByRow.get(row.id);
      if (roundedGroupAmount?.baseAmountMinor === amount) return roundedGroupAmount.allocatedAmountMinor;
      const allocation = allocationFor(row);
      return allocation ? roundScheduleAllocationAmount(amount, allocation.detail.unitNumerator, allocation.detail.unitDenominator) : amount;
    };
    const allocatedDailyAmount = (amount: number, rowsForDate: (typeof rows)[number][]) => rowsForDate.reduce((sum, row) => sum + allocatedAmount(amount, row), 0);
    const recordBaseAmount = (formula: string, amount: number) => {
      baseMinor += amount;
      if (amount > 0) baseCalculationParts.push({ formula, amountMinor: amount });
    };
    const workerSpecialAssignments = specialWorkdays.filter((item) => item.workerId === workerId).sort((left, right) => left.workDate.localeCompare(right.workDate));
    for (const date of dates) {
      const dateRows = rows.filter((row) => row.workDate === date);
      const dateAllocations = dateRows.map((row) => allocationFor(row)).filter((allocation): allocation is SchedulePayAllocation => Boolean(allocation));
      const compensation = covering(workerCompensationsForPeriod, date);
      if (!compensation) {
        missingCompensation = true;
        continue;
      }
      compensationIds.add(compensation.id);
      payBases.add(compensation.payBasis);
      const special = workerSpecialAssignments.find((item) => item.workDate === date);
      const hasHourlyBasis = compensation.payBasis === "hourly" || special?.wageKindSnapshot === "fixed_hourly";
      const overlapDeductions = hasHourlyBasis
        ? workerScheduleOverlapDeductions(dateRows, (row) => allocationFor(row)?.detail.allocatedUnits ?? 1)
        : new Map<string, number>();
      for (const row of dateRows) {
        const allocation = allocationFor(row);
        const overlapDeductedHours = overlapDeductions.get(row.id) ?? 0;
        if (allocation && overlapDeductedHours > 0) {
          allocation.detail.overlapDeductedHours = overlapDeductedHours;
          allocation.detail.payableHours = Math.max(0, (allocation.detail.payableHours ?? scheduledHours(row) * allocation.detail.allocatedUnits) - overlapDeductedHours);
        }
      }
      const overlapDeductedHours = [...overlapDeductions.values()].reduce((sum, hours) => sum + hours, 0);
      const allocatedHours = dateRows.reduce((sum, row) => sum + (allocationFor(row)?.detail.payableHours ?? scheduledHours(row)), 0);
      const typhoonRows = typhoonRowsForDate(date, dateRows);
      const typhoonStop = typhoonStopTouchesRows(date, dateRows) && !special;
      if (special) {
        const hours = allocatedHours;
        const requiresHours = special.wageKindSnapshot === "fixed_hourly" || compensation.payBasis === "hourly";
        if (!hours && requiresHours) calculationWarnings.add(`${workerName} 的特殊上班日 ${date} 缺少工時資料，薪資列為異常且不自動補 0。`);
        else if (special.wageKindSnapshot === "fixed_hourly" && special.fixedAmountMinorSnapshot !== null) {
          const hourlyBaseAmount = compensation.payBasis === "hourly"
            ? dateRows.reduce((sum, row) => sum + allocatedAmount(Math.round(compensation.baseAmountMinor * scheduledHours(row)), row), 0)
            : 0;
          const baseAmount = compensation.payBasis === "monthly"
            ? dateRows.reduce((sum, row) => sum + allocatedAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays), row), 0)
            : compensation.payBasis === "hourly"
              ? Math.max(0, hourlyBaseAmount - Math.min(hourlyBaseAmount, Math.round(compensation.baseAmountMinor * overlapDeductedHours)))
              : allocatedDailyAmount(compensation.baseAmountMinor, dateRows);
          const specialAmount = Math.round(special.fixedAmountMinorSnapshot * hours);
          amountMinor += specialAmount;
          recordBaseAmount(`${date}：特殊日原本敘薪依班別分配計算`, baseAmount);
          const adjustment = specialAmount - baseAmount;
          specialAdjustmentMinor += adjustment;
          specialCalculationParts.push({ formula: `${date}・${special.ruleNameSnapshot}：round(${payrollFormulaMoney(special.fixedAmountMinorSnapshot)} × ${payrollFormulaHours(hours)} 小時) − ${payrollFormulaMoney(baseAmount)}`, amountMinor: adjustment });
        } else if (special.multiplierPpmSnapshot !== null) {
          const scheduledUnits = dateAllocations.reduce((sum, allocation) => sum + allocation.detail.allocatedUnits, 0);
          const allocatedUnits = dateAllocations.length ? compensation.payBasis === "daily" ? scheduledUnits : Math.min(1, scheduledUnits) : 1;
          const baseAmount = compensation.payBasis === "monthly"
            ? Math.round(compensation.baseAmountMinor / monthlyDivisorDays * allocatedUnits)
            : compensation.payBasis === "hourly"
              ? Math.round(compensation.baseAmountMinor * hours)
              : Math.round(compensation.baseAmountMinor * allocatedUnits);
          const specialAmount = Math.floor(baseAmount * special.multiplierPpmSnapshot / PPM);
          amountMinor += specialAmount;
          recordBaseAmount(`${date}：特殊日原本敘薪依班別分配計算`, baseAmount);
          const adjustment = specialAmount - baseAmount;
          specialAdjustmentMinor += adjustment;
          specialCalculationParts.push({ formula: `${date}・${special.ruleNameSnapshot}：floor(${payrollFormulaMoney(baseAmount)} × ${payrollFormulaPercent(special.multiplierPpmSnapshot)}) − ${payrollFormulaMoney(baseAmount)}`, amountMinor: adjustment });
        }
        for (const [index, allowance] of parseSpecialWorkdayAllowanceSnapshot(special.allowanceSnapshotJson, special.allowanceQuantity).entries()) {
          const allowanceAmount = allowance.unitAmountMinor * allowance.quantity;
          if (allowanceAmount <= 0) continue;
          amountMinor += allowanceAmount;
          const allowancePart = { formula: `${date}・${special.ruleNameSnapshot}：${allowance.itemName} ${payrollFormulaMoney(allowance.unitAmountMinor)} × ${allowance.quantity} 次`, amountMinor: allowanceAmount };
          specialAllowanceLines.push({ lineKey: `special_allowance_${date.replaceAll("-", "")}_${index + 1}`, direction: "earning", amountMinor: allowanceAmount, explanation: {
            rule: special.ruleNameSnapshot, ruleName: special.ruleNameSnapshot, itemName: allowance.itemName, quantity: allowance.quantity,
            quantities: [{ itemName: allowance.itemName, quantity: allowance.quantity }], allowances: special.allowanceSnapshotJson,
            calculationParts: [allowancePart], formulaDetail: payrollFormulaTotal([allowancePart], allowanceAmount),
          } });
        }
      } else if (compensation.payBasis === "monthly") {
        const amount = dateRows.reduce((sum, row) => sum + allocatedAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays), row), 0);
        amountMinor += amount;
        recordBaseAmount(`${date}：floor(月薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} ÷ ${monthlyDivisorDays} 天) 按班別分配`, amount);
        const typhoonAmount = typhoonRows.reduce((sum, row) => sum + allocatedAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays), row), 0);
        if (typhoonStop && typhoonAmount > 0) { typhoonStopDays += 1; typhoonStopPayMinor += typhoonAmount; }
      } else if (compensation.payBasis === "daily") {
        const amount = allocatedDailyAmount(compensation.baseAmountMinor, dateRows);
        amountMinor += amount;
        const allocatedUnits = dateAllocations.reduce((sum, allocation) => sum + allocation.detail.allocatedUnits, 0);
        recordBaseAmount(`${date}：日薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} × ${payrollFormulaHours(allocatedUnits)} 個排班單位`, amount);
        const typhoonAmount = allocatedDailyAmount(compensation.baseAmountMinor, typhoonRows);
        if (typhoonStop && typhoonAmount > 0) { typhoonStopDays += 1; typhoonStopPayMinor += typhoonAmount; }
      } else {
        const grossAmount = dateRows.reduce((sum, row) => sum + allocatedAmount(Math.round(compensation.baseAmountMinor * scheduledHours(row)), row), 0);
        const overlapDeductionAmount = Math.min(grossAmount, Math.round(compensation.baseAmountMinor * overlapDeductedHours));
        const amount = grossAmount - overlapDeductionAmount;
        const typhoonGrossAmount = typhoonRows.reduce((sum, row) => sum + allocatedAmount(Math.round(compensation.baseAmountMinor * scheduledHours(row)), row), 0);
        const typhoonOverlapDeductions = workerScheduleOverlapDeductions(typhoonRows, (row) => allocationFor(row)?.detail.allocatedUnits ?? 1);
        const typhoonOverlapHours = [...typhoonOverlapDeductions.values()].reduce((sum, hours) => sum + hours, 0);
        const typhoonAmount = Math.max(0, typhoonGrossAmount - Math.min(typhoonGrossAmount, Math.round(compensation.baseAmountMinor * typhoonOverlapHours)));
        amountMinor += amount;
        recordBaseAmount(overlapDeductedHours
          ? `${date}：Σ round(時薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} × 各班工時) − round(時薪 × 重疊 ${payrollFormulaHours(overlapDeductedHours)} 小時)`
          : `${date}：時薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} × 分配後 ${payrollFormulaHours(allocatedHours)} 小時`, amount);
        if (typhoonStop && typhoonAmount > 0) { typhoonStopDays += 1; typhoonStopPayMinor += typhoonAmount; }
      }
    }
    const workerOvertimeRows = workerOvertime.filter((row) => row.workerId === workerId).sort((left, right) => {
      const leftStart = left.actualStart ?? left.requestedStart;
      const rightStart = right.actualStart ?? right.requestedStart;
      return leftStart.localeCompare(rightStart) || (left.actualEnd ?? left.requestedEnd).localeCompare(right.actualEnd ?? right.requestedEnd);
    });
    for (const row of workerOvertimeRows) {
      const start = row.actualStart ?? row.requestedStart;
      const end = row.actualEnd ?? row.requestedEnd;
      const clippedStart = start > periodStartUtc ? start : periodStartUtc;
      const clippedEnd = end < periodEndUtc ? end : periodEndUtc;
      if (!secondsBetween(clippedStart, clippedEnd)) continue;
      for (const segment of splitOvertimeByTaipeiDate(clippedStart, clippedEnd)) {
        const elapsedSeconds = overtimeElapsedByDate.get(segment.date) ?? 0;
        overtimeElapsedByDate.set(segment.date, elapsedSeconds + segment.seconds);
        if (row.settlementKind !== "pay") continue;
        const compensation = covering(workerCompensationsForPeriod, segment.date);
        if (!compensation) {
          calculationWarnings.add(`${workerName} 的加班日期 ${segment.date} 找不到有效的支援人員敘薪，該段加班費為 0。`);
          continue;
        }
        compensationIds.add(compensation.id);
        payBases.add(compensation.payBasis);
        const special = specialWorkdays.find((item) => item.workerId === workerId && item.workDate === segment.date);
        if (special?.ruleVersionId) specialWorkdayRuleSnapshots.set(`${segment.date}:${special.ruleVersionId}`, {
          workDate: segment.date,
          ruleVersionId: special.ruleVersionId,
          overtimeRules: special.overtimeRules.map((rule) => ({ fromHalfHours: rule.fromHalfHours, toHalfHours: rule.toHalfHours, rateKind: rule.rateKind, fixedAmountMinor: rule.fixedAmountMinor, multiplierPpm: rule.multiplierPpm })),
        });
        for (const chunk of splitOvertimeByRules(segment.seconds, special?.overtimeRules ?? [], elapsedSeconds)) {
          const fixedHourlyMinor = chunk.rule?.rateKind === "fixed_hourly" ? chunk.rule.fixedAmountMinor! : chunk.rule ? null : compensation.overtimeHourlyMinor ?? null;
          const parts: PayrollCalculationPart[] = [];
          if (fixedHourlyMinor !== null) {
            parts.push({
              formula: `${segment.date}：${chunk.rule ? "特殊日固定時薪" : "約定加班固定時薪"} ${payrollFormulaMoney(fixedHourlyMinor)} × ${payrollFormulaHours(chunk.seconds / 3600)} 小時`,
              amountMinor: Math.floor(fixedHourlyMinor * chunk.seconds / 3600),
            });
          } else {
            const hourly = compensation.payBasis === "monthly"
              ? Math.floor(compensation.baseAmountMinor / monthlyDivisorDays / standardDailyHours)
              : compensation.payBasis === "daily" ? Math.floor(compensation.baseAmountMinor / standardDailyHours) : compensation.baseAmountMinor;
            // 特殊日級距優先；級距未涵蓋的時數才回到敘薪版本固定倍率，未設定固定倍率才套用制度兩級。
            const fallbackRules = compensation.overtimeRatePpm !== null
              ? [{ fromHalfHours: 1, toHalfHours: null, rateKind: "multiplier" as const, fixedAmountMinor: null, multiplierPpm: compensation.overtimeRatePpm }]
              : statutoryOvertimeRules(row.ratePpm);
            const tiers = chunk.rule ? [chunk] : splitOvertimeByRules(chunk.seconds, fallbackRules, chunk.positionSeconds);
            for (const tier of tiers) {
              const ratePpm = tier.rule?.multiplierPpm ?? compensation.overtimeRatePpm ?? row.ratePpm;
              parts.push({
                formula: `${segment.date}：floor(${payrollFormulaMoney(hourly)} × ${payrollFormulaHours(tier.seconds / 3600)} 小時 × ${payrollFormulaPercent(ratePpm)})`,
                amountMinor: Math.floor(hourly * tier.seconds / 3600 * ratePpm / PPM),
              });
            }
          }
          overtimeSeconds += chunk.seconds;
          for (const part of parts) {
            overtimeMinor += part.amountMinor;
            if (part.amountMinor > 0) overtimeCalculationParts.push(part);
          }
        }
        if (compensation.overtimeRatePpm !== null || compensation.overtimeHourlyMinor !== null) {
          const snapshot = { compensationVersionId: compensation.id, overtimeRatePpm: compensation.overtimeRatePpm, overtimeHourlyMinor: compensation.overtimeHourlyMinor };
          if (!fixedOvertimeSnapshots.some((item) => item.compensationVersionId === snapshot.compensationVersionId)) fixedOvertimeSnapshots.push(snapshot);
        }
      }
    }
    amountMinor += overtimeMinor;
    if (missingCompensation) calculationWarnings.add(`${workerName} 有排班日期找不到有效的支援人員敘薪，該日期薪資為 0。`);
    const payBasis = payBases.size === 1 ? [...payBases][0]! : payBases.size > 1 ? "mixed" : "daily";
    const overtimeExplanation = {
      approvedRequests: workerOvertimeRows.filter((row) => row.settlementKind === "pay").length,
      requestSnapshots: workerOvertimeRows.map((row) => ({ id: row.id, scopeId: row.scopeId, requestedStart: row.requestedStart, requestedEnd: row.requestedEnd, actualStart: row.actualStart, actualEnd: row.actualEnd, settlementKind: row.settlementKind, ratePpm: row.ratePpm })),
      standardDailyHours, monthlyDivisorDays, fixedOvertimeSnapshots, specialWorkdayRuleSnapshots: [...specialWorkdayRuleSnapshots.values()], calculationParts: overtimeCalculationParts, formulaDetail: payrollFormulaTotal(overtimeCalculationParts, overtimeMinor),
    };
    const lines: HrPayrollLineResult[] = [{ lineKey: "base_salary", direction: "earning", amountMinor: baseMinor, explanation: {
      payBasis, rule: "依支援人員有效敘薪、已發布排班與班別分配計算",
      calculationParts: baseCalculationParts, formulaDetail: payrollFormulaTotal(baseCalculationParts, baseMinor),
    } }];
    if (specialAdjustmentMinor !== 0) lines.push({ lineKey: "special_workday", direction: specialAdjustmentMinor > 0 ? "earning" : "deduction", amountMinor: Math.abs(specialAdjustmentMinor), explanation: {
      rule: "特殊上班日差額：特殊日應發薪資 − 原本薪資",
      ruleNames: [...new Set(workerSpecialAssignments.map((item) => item.ruleNameSnapshot).filter((name) => name.trim()))],
      assignmentIds: workerSpecialAssignments.map((item) => item.id),
      calculationParts: specialCalculationParts, formulaDetail: payrollFormulaTotal(specialCalculationParts, specialAdjustmentMinor),
    } });
    lines.push(...specialAllowanceLines);
    if (overtimeMinor > 0) lines.push({ lineKey: "overtime", direction: "earning", amountMinor: overtimeMinor, explanation: overtimeExplanation });
    const workerAdjustments = payrollAdjustments.get(workerId) ?? [];
    workerAdjustments.forEach(({ adjustment, item }, index) => {
      const amount = Math.abs(item.amountMinor);
      if (!amount) return;
      amountMinor += item.amountMinor;
      lines.push({ lineKey: `adjustment_${index + 1}`, direction: item.amountMinor >= 0 ? "earning" : "deduction", amountMinor: amount, explanation: {
        adjustmentId: adjustment.id, itemName: item.itemName, reason: adjustment.reason,
        formulaDetail: `人工加扣項（${item.itemName}） = ${payrollFormulaMoney(amount)}`,
      } });
    });
    if (amountMinor < 0) throw new HrError(400, `${workerName} 的薪資扣款不可超過本期應發金額。`);
    workerStatements.set(workerId, {
      workerId, workerName, payBasis, scheduledDays: dates.length, amountMinor, lines, overtimeMinor, overtimeSeconds, overtimeExplanation,
      typhoonStopDays, typhoonStopPayMinor,
      compensationVersionId: compensationIds.size === 1 ? [...compensationIds][0]! : null,
      scheduleAllocationDetails: workerAllocationDetails.get(workerId) ?? [],
    });
  }
  await options.onProgress?.({ phase: "calculating_workers", expectedCount: expectedResultCount, completedCount: workerStatements.size });

  for (const employee of employees) {
    const employmentDays = employmentDaysForPeriod(employee, period);
    const isFullPeriodEmployment = employmentDays.length === calendarDays.length;
    const employmentDaySet = new Set(employmentDays);
    const employeeCompensations = compensations.filter((row) => row.employmentId === employee.employmentId);
    const employeeAnnualLeaveSettlements = annualLeaveSettlements.filter((settlement) => settlement.employmentId === employee.employmentId);
    const lines: HrPayrollLineResult[] = [];
    let baseMinor = 0;
    const basePaidByDate = new Map<string, number>();
    let specialAdjustmentMinor = 0;
    let typhoonStopMinor = 0;
    const baseCalculationParts = new Map<string, { payBasis: "monthly" | "daily" | "hourly"; baseAmountMinor: number; dayCount: number; hours: number; amountMinor: number; fullMonth: boolean; removedDailyBaseMinor: number }>();
    const specialCalculationParts: PayrollCalculationPart[] = [];
    const typhoonStopCalculationParts: PayrollCalculationPart[] = [];
    const compensationItemTotals = new Map<string, number>();
    const itemCalculationParts = new Map<string, { amountBasis: "monthly" | "daily" | "hourly"; baseAmountMinor: number; quantity: number; quantityUnit: "個月" | "天" | "小時"; amountMinor: number; fullMonth: boolean }>();
    const dailyMonthlyItems = new Map<string, (typeof compensationItems)[number]>();
    const specialAssignments = specialWorkdays.filter((item) => item.employmentId === employee.employmentId && employmentDaySet.has(item.workDate));
    const specialRuleNames = [...new Set(specialAssignments.map((item) => item.ruleNameSnapshot).filter((name) => name.trim()))];
    const scheduleAllocationsForDate = (date: string) => employeeScheduleAllocations.get(`${employee.employmentId}:${date}`) ?? [];
    const scheduleUnitsForDate = (date: string) => scheduleAllocationsForDate(date).reduce((sum, allocation) => sum + allocation.detail.allocatedUnits, 0);
    const scheduledDates = new Set([...employeeScheduleAllocations.keys()]
      .filter((key) => key.startsWith(`${employee.employmentId}:`))
      .map((key) => key.slice(employee.employmentId.length + 1))
      .filter((date) => scheduleUnitsForDate(date) > 0));
    const specialDates = new Set(specialAssignments.map((item) => item.workDate));
    const allEmploymentDaysMonthly = employmentDays.length > 0 && employmentDays.every((day) => covering(employeeCompensations, day)?.payBasis === "monthly");
    const monthlyRestAdjustment = allEmploymentDaysMonthly
      ? resolveMonthlyRestWorkdayAdjustment(employee, employmentDaySet, scheduledDates, specialDates)
      : null;
    // 月休差額按超額工作日補發基薪；把該差額涵蓋的休假日特殊出勤視為已含一日薪，避免再發一次完整倍率。
    const specialRestDates = [...specialDates].filter((date) => !scheduledDates.has(date) && dayTypes.get(date) !== "weekday").sort();
    const monthlyRestPaidSpecialDates = new Set<string>();
    if (monthlyRestAdjustment && monthlyRestAdjustment.deltaDays > 0) {
      const scheduledOverage = Math.max(0, scheduledDates.size - monthlyRestAdjustment.expectedWorkDays);
      const extraSpecialDays = Math.min(specialRestDates.length, Math.max(0, monthlyRestAdjustment.deltaDays - scheduledOverage));
      for (const date of specialRestDates.slice(0, extraSpecialDays)) monthlyRestPaidSpecialDates.add(date);
    }
    const addBaseAmount = (compensation: (typeof employeeCompensations)[number], amount: number, hours = 0, units = 1) => {
      if (amount <= 0) return;
      baseMinor += amount;
      const current = baseCalculationParts.get(compensation.id) ?? { payBasis: compensation.payBasis, baseAmountMinor: compensation.baseAmountMinor, dayCount: 0, hours: 0, amountMinor: 0, fullMonth: false, removedDailyBaseMinor: 0 };
      current.dayCount += units;
      current.hours += hours;
      current.amountMinor += amount;
      baseCalculationParts.set(compensation.id, current);
    };
    // 月薪／日薪以工作日為單位，當日有任一排班落在停班範圍就把當日基薪移到明細；時薪混合據點則只把受影響排班工時自動補薪，其餘工時沿用人工紀錄。
    const typhoonStopDatesForEmployee = calendarDays.filter((day) => {
      if (!employmentDaySet.has(day) || specialDates.has(day)) return false;
      const rows = scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? [];
      const affectedRows = typhoonRowsForDate(day, rows);
      const allocations = employeeScheduleAllocations.get(`${employee.employmentId}:${day}`) ?? [];
      return affectedRows.some((row) => allocations.find((allocation) => allocation.row.id === row.id)?.detail.allocatedUnits ? true : false);
    });
    const typhoonStopDateSet = new Set(typhoonStopDatesForEmployee);
    const allocatedUnitsForRows = (rowsForDate: typeof scheduledEmployeeRows, allocations: SchedulePayAllocation[]) => rowsForDate.reduce((sum, row) => {
      const allocation = allocations.find((candidate) => candidate.row.id === row.id);
      return sum + (allocation?.detail.allocatedUnits ?? 0);
    }, 0);
    const allocatedRowsAmount = (amount: number, rowsForDate: typeof scheduledEmployeeRows, allocations: SchedulePayAllocation[], maximumUnits = 1) => {
      if (!allocations.length) return 0;
      if (rowsForDate.length && rowsForDate.every((row) => scheduleBaseAmountAllocationsByRow.get(row.id)?.baseAmountMinor === amount)) {
        const groupAmount = rowsForDate.reduce((sum, row) => sum + (scheduleBaseAmountAllocationsByRow.get(row.id)?.allocatedAmountMinor ?? 0), 0);
        return scheduleBaseAmountAllocationsByRow.get(rowsForDate[0]!.id)?.payBasis === "daily" ? groupAmount : Math.min(Math.round(amount * maximumUnits), groupAmount);
      }
      return Math.min(Math.round(amount * maximumUnits), rowsForDate.reduce((sum, row) => {
        const allocation = allocations.find((candidate) => candidate.row.id === row.id);
        return sum + (allocation ? roundScheduleAllocationAmount(amount, allocation.detail.unitNumerator, allocation.detail.unitDenominator) : 0);
      }, 0));
    };
    if (employeeCompensations.some((item) => item.payBasis === "daily") && scheduledDates.size === 0 && !specialDates.size) {
      calculationWarnings.add(`${employee.employeeName} 為日薪制但本期沒有已發布排班，薪資為 0。`);
    }
    for (const day of employmentDays) {
      const compensation = covering(employeeCompensations, day);
      if (!compensation) continue;
      const priorBase = baseMinor + specialAdjustmentMinor + typhoonStopMinor;
      // 日薪依有效的已發布排班單位計算；特殊上班日則由明確套用資料保留計薪機會。
      if (compensation.payBasis === "daily" && !scheduledDates.has(day) && !specialDates.has(day) && !typhoonStopDateSet.has(day)) continue;
      const special = specialAssignments.find((item) => item.workDate === day);
      const scheduledRowsForDay = scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? [];
      const scheduleAllocations = scheduleAllocationsForDate(day);
      const scheduleUnits = scheduleUnitsForDate(day);
      const availableDailyUnits = scheduleAllocations.length ? scheduleUnits : special && compensation.payBasis === "daily" ? 1 : 0;
      const payableDailyUnits = compensation.payBasis === "daily" ? availableDailyUnits : Math.min(1, availableDailyUnits);
      const allocateRowsAmount = (amount: number, rowsForDate: typeof scheduledRowsForDay) => scheduleAllocations.length
        ? allocatedRowsAmount(amount, rowsForDate, scheduleAllocations, compensation.payBasis === "daily" ? allocatedUnitsForRows(rowsForDate, scheduleAllocations) : 1)
        : payableDailyUnits > 0 ? Math.round(amount * payableDailyUnits) : 0;
      const allocateDailyAmount = (amount: number) => allocateRowsAmount(amount, scheduledRowsForDay);
      const typhoonRowsForDay = typhoonRowsForDate(day, scheduledRowsForDay);
      const typhoonStop = typhoonStopDateSet.has(day) && !special;
      if (special) {
        // 特殊出勤倍率是當日應發總額；平日底薪已含於本薪，週末／假日若原排班或月休差額已補基薪才抵扣。
        let hours = 0;
        if (special.workSourceSnapshot === "hourly") {
          const entry = monthlyData.hourly.find((item) => item.employmentId === employee.employmentId && item.workDate === day);
          hours = entry && !entry.noWork ? entry.hoursHalfUnits / 2 : 0;
        } else if (special.workSourceSnapshot === "schedule") {
          const scheduleRows = await db.select({ id: hrScheduleEntries.id, startsAt: hrScheduleEntries.startsAt, endsAt: hrScheduleEntries.endsAt, standardMinutes: hrScheduleEntries.standardMinutes, breakMinutes: hrScheduleEntries.breakMinutes }).from(hrScheduleEntries)
            .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleEntries.scheduleVersionId))
            .where(and(eq(hrScheduleEntries.employmentId, employee.employmentId), eq(hrScheduleEntries.workDate, day), eq(hrScheduleVersions.status, "published"), eq(hrScheduleVersions.periodStart, period.start), eq(hrScheduleVersions.periodEnd, period.end), sql`${hrScheduleVersions.versionNumber} = (SELECT max(latest_schedule_version.version_number) FROM hr_schedule_versions AS latest_schedule_version WHERE latest_schedule_version.period_start = ${period.start} AND latest_schedule_version.period_end = ${period.end} AND latest_schedule_version.status = 'published')`));
          hours = scheduleRows.reduce((sum, row) => sum + scheduledHours(row) * (scheduleAllocations.find((allocation) => allocation.row.id === row.id)?.detail.allocatedUnits ?? 1), 0);
        }
        const requiresHours = special.wageKindSnapshot === "fixed_hourly" || compensation.payBasis === "hourly";
        if (hours <= 0 && requiresHours) calculationWarnings.add(`${employee.employeeName} 的特殊上班日 ${day} 缺少工時資料，薪資列為異常且不自動補 0。`);
        else if (special.wageKindSnapshot === "fixed_hourly" && special.fixedAmountMinorSnapshot !== null) {
          const dailyBase = compensation.payBasis === "monthly"
            ? scheduleAllocations.length ? allocateDailyAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)) : Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)
            : compensation.payBasis === "daily" ? allocateDailyAmount(compensation.baseAmountMinor) : Math.round(compensation.baseAmountMinor * hours);
          const specialAmount = Math.round(special.fixedAmountMinorSnapshot * hours);
          const includedBase = dayTypes.get(day) === "weekday" || scheduledDates.has(day) || monthlyRestPaidSpecialDates.has(day) ? dailyBase : 0;
          addBaseAmount(compensation, includedBase, compensation.payBasis === "hourly" ? hours : 0, compensation.payBasis === "daily" || compensation.payBasis === "monthly" && scheduleAllocations.length ? payableDailyUnits : 1);
          const adjustment = specialAmount - includedBase;
          specialAdjustmentMinor += adjustment;
          specialCalculationParts.push({ formula: `${day}・${special.ruleNameSnapshot}：round(${payrollFormulaMoney(special.fixedAmountMinorSnapshot)} × ${payrollFormulaHours(hours)} 小時)${includedBase ? ` − ${payrollFormulaMoney(includedBase)}` : ""}`, amountMinor: adjustment });
        } else if (special.multiplierPpmSnapshot !== null) {
          const dailyBase = compensation.payBasis === "monthly"
            ? scheduleAllocations.length ? allocateDailyAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)) : Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)
            : compensation.payBasis === "daily" ? allocateDailyAmount(compensation.baseAmountMinor) : Math.round(compensation.baseAmountMinor * hours);
          const specialAmount = Math.floor(dailyBase * special.multiplierPpmSnapshot / PPM);
          const includedBase = dayTypes.get(day) === "weekday" || scheduledDates.has(day) || monthlyRestPaidSpecialDates.has(day) ? dailyBase : 0;
          addBaseAmount(compensation, includedBase, compensation.payBasis === "hourly" ? hours : 0, compensation.payBasis === "daily" || compensation.payBasis === "monthly" && scheduleAllocations.length ? payableDailyUnits : 1);
          const adjustment = specialAmount - includedBase;
          specialAdjustmentMinor += adjustment;
          specialCalculationParts.push({ formula: `${day}・${special.ruleNameSnapshot}：floor(${payrollFormulaMoney(dailyBase)} × ${payrollFormulaPercent(special.multiplierPpmSnapshot)})${includedBase ? ` − ${payrollFormulaMoney(includedBase)}` : ""}`, amountMinor: adjustment });
        }
      } else if (typhoonStop) {
        const hours = typhoonRowsForDay.reduce((sum, row) => sum + scheduledHours(row) * (scheduleAllocations.find((allocation) => allocation.row.id === row.id)?.detail.allocatedUnits ?? 1), 0);
        const partialHourlyTyphoon = compensation.payBasis === "hourly" && typhoonRowsForDay.length < scheduledRowsForDay.length;
        const hourlyEntry = compensation.payBasis === "hourly" ? monthlyData.hourly.find((item) => item.employmentId === employee.employmentId && item.workDate === day) : undefined;
        const manualHours = partialHourlyTyphoon && hourlyEntry && !hourlyEntry.noWork ? hourlyEntry.hoursHalfUnits / 2 : 0;
        if (partialHourlyTyphoon && manualHours > 0) {
          const manualAmount = Math.round(compensation.baseAmountMinor * manualHours);
          baseMinor += manualAmount;
          const current = baseCalculationParts.get(compensation.id) ?? { payBasis: compensation.payBasis, baseAmountMinor: compensation.baseAmountMinor, dayCount: 0, hours: 0, amountMinor: 0, fullMonth: false, removedDailyBaseMinor: 0 };
          current.dayCount += 1;
          current.hours += manualHours;
          current.amountMinor += manualAmount;
          baseCalculationParts.set(compensation.id, current);
        }
        const allocatedTyphoonUnits = typhoonRowsForDay.reduce((sum, row) => sum + (scheduleAllocations.find((allocation) => allocation.row.id === row.id)?.detail.allocatedUnits ?? 0), 0);
        const amount = compensation.payBasis === "monthly"
          ? allocateRowsAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays), typhoonRowsForDay)
          : compensation.payBasis === "daily"
            ? allocateRowsAmount(compensation.baseAmountMinor, typhoonRowsForDay)
            : Math.round(compensation.baseAmountMinor * hours);
        typhoonStopMinor += amount;
        typhoonStopCalculationParts.push({
          formula: compensation.payBasis === "monthly"
            ? `${day}：災防停班，floor(月薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} ÷ ${monthlyDivisorDays} 天) × ${payrollFormulaHours(Math.min(1, allocatedTyphoonUnits))} 單位`
            : compensation.payBasis === "daily"
              ? `${day}：災防停班，日薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} × ${payrollFormulaHours(allocatedTyphoonUnits)} 單位`
              : `${day}：災防停班適用排班，時薪 ${payrollFormulaMoney(compensation.baseAmountMinor)} × ${payrollFormulaHours(hours)} 小時`,
          amountMinor: amount,
        });
      } else if (compensation.payBasis === "monthly") {
        const amount = Math.floor(compensation.baseAmountMinor / monthlyDivisorDays);
        baseMinor += amount;
        const current = baseCalculationParts.get(compensation.id) ?? { payBasis: compensation.payBasis, baseAmountMinor: compensation.baseAmountMinor, dayCount: 0, hours: 0, amountMinor: 0, fullMonth: false, removedDailyBaseMinor: 0 };
        current.dayCount += 1;
        current.amountMinor += amount;
        baseCalculationParts.set(compensation.id, current);
      } else if (compensation.payBasis === "daily") {
        const amount = allocateDailyAmount(compensation.baseAmountMinor);
        baseMinor += amount;
        const current = baseCalculationParts.get(compensation.id) ?? { payBasis: compensation.payBasis, baseAmountMinor: compensation.baseAmountMinor, dayCount: 0, hours: 0, amountMinor: 0, fullMonth: false, removedDailyBaseMinor: 0 };
        current.dayCount += payableDailyUnits;
        current.amountMinor += amount;
        baseCalculationParts.set(compensation.id, current);
      } else {
        const entry = monthlyData.hourly.find((item) => item.employmentId === employee.employmentId && item.workDate === day);
        if (entry && !entry.noWork) {
          const hours = entry.hoursHalfUnits / 2;
          const amount = Math.round(compensation.baseAmountMinor * hours);
          baseMinor += amount;
          const current = baseCalculationParts.get(compensation.id) ?? { payBasis: compensation.payBasis, baseAmountMinor: compensation.baseAmountMinor, dayCount: 0, hours: 0, amountMinor: 0, fullMonth: false, removedDailyBaseMinor: 0 };
          current.dayCount += 1;
          current.hours += hours;
          current.amountMinor += amount;
          baseCalculationParts.set(compensation.id, current);
        }
      }
      basePaidByDate.set(day, Math.max(0, baseMinor + specialAdjustmentMinor + typhoonStopMinor - priorBase));
      const entry = monthlyData.hourly.find((item) => item.employmentId === employee.employmentId && item.workDate === day);
      const scheduledTyphoonHours = typhoonStop ? typhoonRowsForDay.reduce((sum, row) => sum + scheduledHours(row) * (scheduleAllocations.find((allocation) => allocation.row.id === row.id)?.detail.allocatedUnits ?? 1), 0) : 0;
      const entryHours = entry && !entry.noWork ? entry.hoursHalfUnits / 2 : 0;
      const partialHourlyTyphoon = typhoonStop && compensation.payBasis === "hourly" && typhoonRowsForDay.length < scheduledRowsForDay.length;
      const itemHours = partialHourlyTyphoon ? entryHours + scheduledTyphoonHours : entry && !entry.noWork ? entryHours : scheduledTyphoonHours;
      for (const item of compensationItems.filter((candidate) => candidate.compensationVersionId === compensation.id)) {
        /*
         * 日薪人員的月給項目整月照發，不按上班天數比例折算：日薪人員本來就只有排班日才進這個迴圈，
         * 按比例等於每個月都被扣一大截。以項目名稱為鍵、後面的版本覆蓋前面的，月中換敘薪版本
         * 才不會同一個津貼發兩次；一天都沒排班的月份不會進到這裡，也就不發。
         */
        if (compensation.payBasis === "daily" && item.amountBasis === "monthly") {
          dailyMonthlyItems.set(item.itemName, item);
          continue;
        }
        // 每一筆項目自己決定單位：月給的津貼不能因為員工是日薪就每個工作日再加一次。
        const itemAmount = item.amountBasis === "monthly"
          ? Math.floor(item.amountMinor / monthlyDivisorDays)
          : item.amountBasis === "daily"
            ? (typhoonStop || dailyItemAppliesOnWorkday(employee.attendanceMode, compensation.payBasis, day, scheduledDates, specialDates, workdayDates))
              ? compensation.payBasis === "daily" ? Math.round(item.amountMinor * payableDailyUnits) : item.amountMinor
              : 0
            : Math.round(item.amountMinor * itemHours);
        compensationItemTotals.set(item.id, (compensationItemTotals.get(item.id) ?? 0) + itemAmount);
        if (itemAmount > 0) {
          const quantity = item.amountBasis === "hourly" ? itemHours : item.amountBasis === "daily" && compensation.payBasis === "daily" ? payableDailyUnits : 1;
          const current = itemCalculationParts.get(item.id) ?? { amountBasis: item.amountBasis, baseAmountMinor: item.amountMinor, quantity: 0, quantityUnit: item.amountBasis === "hourly" ? "小時" : "天", amountMinor: 0, fullMonth: false };
          current.quantity += quantity;
          current.amountMinor += itemAmount;
          itemCalculationParts.set(item.id, current);
        }
      }
    }
    for (const item of dailyMonthlyItems.values()) {
      compensationItemTotals.set(item.id, item.amountMinor);
      itemCalculationParts.set(item.id, { amountBasis: item.amountBasis, baseAmountMinor: item.amountMinor, quantity: 1, quantityUnit: "個月", amountMinor: item.amountMinor, fullMonth: false });
    }
    // 只在月薪涵蓋整段在職日時回推月薪，避免逐日 floor 造成少幾分；薪資版本若從到職日才生效也要走同一條規則。
    const fullMonthComp = covering(employeeCompensations, period.start) ?? covering(employeeCompensations, employmentDays[0] ?? period.start);
    const monthlyCompensationSegments = new Map<string, { compensation: (typeof employeeCompensations)[number]; employedDays: number }>();
    for (const day of employmentDays) {
      const compensation = covering(employeeCompensations, day);
      if (!compensation || compensation.payBasis !== "monthly") continue;
      const segment = monthlyCompensationSegments.get(compensation.id);
      if (segment) segment.employedDays += 1;
      else monthlyCompensationSegments.set(compensation.id, { compensation, employedDays: 1 });
    }
    const monthlySegments = [...monthlyCompensationSegments.values()];
    const uniformMonthlyComp = allEmploymentDaysMonthly && monthlySegments.length === 1 ? monthlySegments[0]!.compensation : undefined;
    const monthlyProrationDayCounts = !isFullPeriodEmployment && allEmploymentDaysMonthly
      ? allocateMonthlyProrationDays(monthlySegments, calendarDays.length, monthlyDivisorDays)
      : null;
    if (uniformMonthlyComp && isFullPeriodEmployment) {
      // 整月則直接給一個月，不把補足日數當成額外月份；停班移出的基薪也要沿用同一個班別分配比例。
      const removedDailyBaseMinor = typhoonStopDatesForEmployee.reduce((sum, day) => {
        const rows = scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? [];
        const allocations = employeeScheduleAllocations.get(`${employee.employmentId}:${day}`) ?? [];
        return sum + allocatedRowsAmount(Math.floor(uniformMonthlyComp.baseAmountMinor / monthlyDivisorDays), typhoonRowsForDate(day, rows), allocations);
      }, 0);
      baseMinor = Math.max(0, uniformMonthlyComp.baseAmountMinor - removedDailyBaseMinor);
      baseCalculationParts.clear();
      baseCalculationParts.set(uniformMonthlyComp.id, { payBasis: "monthly", baseAmountMinor: uniformMonthlyComp.baseAmountMinor, dayCount: calendarDays.length, hours: 0, amountMinor: baseMinor, fullMonth: true, removedDailyBaseMinor });
      for (const item of compensationItems.filter((candidate) => candidate.compensationVersionId === uniformMonthlyComp.id && candidate.amountBasis === "monthly")) {
        compensationItemTotals.set(item.id, item.amountMinor);
        itemCalculationParts.set(item.id, { amountBasis: item.amountBasis, baseAmountMinor: item.amountMinor, quantity: calendarDays.length, quantityUnit: "天", amountMinor: item.amountMinor, fullMonth: true });
      }
    } else if (monthlyProrationDayCounts) {
      // 短月份的補足日數按各月薪版本實際在職日數比例分配，讓月中調薪也不會漏算補足日數。
      baseMinor = 0;
      baseCalculationParts.clear();
      for (const { compensation } of monthlySegments) {
        const prorationDays = monthlyProrationDayCounts.get(compensation.id)!;
        const typhoonStopDailyBase = typhoonStopDatesForEmployee
          .filter((day) => covering(employeeCompensations, day)?.id === compensation.id)
          .reduce((sum, day) => {
            const rows = scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? [];
            const allocations = employeeScheduleAllocations.get(`${employee.employmentId}:${day}`) ?? [];
            return sum + allocatedRowsAmount(Math.floor(compensation.baseAmountMinor / monthlyDivisorDays), typhoonRowsForDate(day, rows), allocations);
          }, 0);
        const proratedBase = Math.round(compensation.baseAmountMinor * prorationDays / monthlyDivisorDays);
        const amount = Math.max(0, proratedBase - typhoonStopDailyBase);
        baseMinor += amount;
        baseCalculationParts.set(compensation.id, { payBasis: "monthly", baseAmountMinor: compensation.baseAmountMinor, dayCount: prorationDays, hours: 0, amountMinor: amount, fullMonth: true, removedDailyBaseMinor: typhoonStopDailyBase });
        for (const item of compensationItems.filter((candidate) => candidate.compensationVersionId === compensation.id && candidate.amountBasis === "monthly")) {
          const itemAmount = Math.round(item.amountMinor * prorationDays / monthlyDivisorDays);
          compensationItemTotals.set(item.id, itemAmount);
          itemCalculationParts.set(item.id, { amountBasis: item.amountBasis, baseAmountMinor: item.amountMinor, quantity: prorationDays, quantityUnit: "天", amountMinor: itemAmount, fullMonth: true });
        }
      }
    }
    const monthlyRestDailyAmount = monthlyRestAdjustment
      ? Math.floor(employmentDays.reduce((sum, day) => {
        const compensation = covering(employeeCompensations, day);
        return sum + (compensation?.payBasis === "monthly" ? Math.floor(compensation.baseAmountMinor / monthlyDivisorDays) : 0);
      }, 0) / employmentDays.length)
      : 0;
    const monthlyRestAdjustmentMinor = monthlyRestAdjustment
      ? monthlyRestAdjustment.deltaDays * monthlyRestDailyAmount
      : 0;
    let compensationItemLineNumber = 0;
    for (const [itemId, amount] of compensationItemTotals) {
      const item = compensationItems.find((candidate) => candidate.id === itemId);
      if (!item || amount <= 0) continue;
      compensationItemLineNumber += 1;
      const calculation = itemCalculationParts.get(item.id);
      const itemParts: PayrollCalculationPart[] = calculation ? [{
        formula: calculation.fullMonth
          ? isFullPeriodEmployment && calculation.quantity === calendarDays.length
            ? `月給 ${payrollFormulaMoney(calculation.baseAmountMinor)} × 1 個月`
            : `round(月給 ${payrollFormulaMoney(calculation.baseAmountMinor)} × ${calculation.quantity} 天 ÷ ${monthlyDivisorDays} 天)`
          : calculation.quantityUnit === "個月"
            ? `月給 ${payrollFormulaMoney(calculation.baseAmountMinor)} × 1 個月`
            : item.amountBasis === "monthly"
              ? `每日 floor(${payrollFormulaMoney(calculation.baseAmountMinor)} ÷ ${monthlyDivisorDays} 天) × ${calculation.quantity} 天`
              : item.amountBasis === "daily"
                ? `每日項目 ${payrollFormulaMoney(calculation.baseAmountMinor)} × ${calculation.quantity} 天`
                : `Σ round(時薪項目 ${payrollFormulaMoney(calculation.baseAmountMinor)} × 每日工時)（合計 ${payrollFormulaHours(calculation.quantity)} 小時）`,
        amountMinor: calculation.amountMinor,
      }] : [];
      lines.push({ lineKey: `salary_item_${compensationItemLineNumber}`, direction: "earning", amountMinor: amount, explanation: {
        itemName: item.itemName, itemKind: item.itemKind, amountBasis: item.amountBasis,
        includeOvertime: Boolean(item.includeOvertime), includeInsurance: Boolean(item.includeInsurance), includeTax: Boolean(item.includeTax),
        calculationParts: itemParts, formulaDetail: payrollFormulaTotal(itemParts, amount),
      } });
    }
    const hasHourlyWorkWithoutManualEntry = employmentDays.some((day) => covering(employeeCompensations, day)?.payBasis === "hourly" && !typhoonStopDateSet.has(day));
    if (fullMonthComp?.payBasis === "hourly" && hasHourlyWorkWithoutManualEntry && !monthlyData.hourly.some((item) => item.employmentId === employee.employmentId)) {
      calculationWarnings.add(`${employee.employeeName} 為時薪制但尚未登記本期工時；請登記工時或明確標記本期無工時。`);
    }
    if (baseMinor > 0 || (employeeAllocationDetails.get(employee.employmentId)?.length ?? 0) > 0 && employeeCompensations.some((item) => item.payBasis === "daily")) {
      const baseParts: PayrollCalculationPart[] = [...baseCalculationParts.values()]
        .filter((part) => part.amountMinor > 0)
        .map((part) => ({
          formula: part.fullMonth
            ? isFullPeriodEmployment && part.dayCount === calendarDays.length
              ? `月薪 ${payrollFormulaMoney(part.baseAmountMinor)} × 1 個月${part.removedDailyBaseMinor ? ` − 災防停班移出基薪 ${payrollFormulaMoney(part.removedDailyBaseMinor)}` : ""}`
              : `round(月薪 ${payrollFormulaMoney(part.baseAmountMinor)} × ${part.dayCount} 天 ÷ ${monthlyDivisorDays} 天)${part.removedDailyBaseMinor ? ` − 災防停班移出基薪 ${payrollFormulaMoney(part.removedDailyBaseMinor)}` : ""}`
            : part.payBasis === "monthly"
              ? `每日 floor(${payrollFormulaMoney(part.baseAmountMinor)} ÷ ${monthlyDivisorDays} 天) × ${payrollFormulaHours(part.dayCount)} 天`
              : part.payBasis === "daily"
                ? `日薪 ${payrollFormulaMoney(part.baseAmountMinor)} × ${payrollFormulaHours(part.dayCount)} 天`
                : `Σ round(時薪 ${payrollFormulaMoney(part.baseAmountMinor)} × 每日工時)（合計 ${payrollFormulaHours(part.hours)} 小時）`,
          amountMinor: part.amountMinor,
        }));
      lines.push({ lineKey: "base_salary", direction: "earning", amountMinor: baseMinor, explanation: {
        payBasis: fullMonthComp?.payBasis ?? "unknown", period: input.periodKey,
        rule: fullMonthComp?.payBasis === "hourly" ? "依月度人工工時登記（0.5 小時單位）" : fullMonthComp?.payBasis === "daily" ? "依已發布排班單位計算；特殊上班日依套用資料" : "月薪整月按月薪給付；未滿整月按固定 30 日制按在職日數比例計算",
        allocationRule: fullMonthComp?.payBasis === "daily" ? "每班有效單位池為需求人力與有效排班人數較小值，由有效人員平均分配" : undefined,
        scheduleAllocationDetails: employeeAllocationDetails.get(employee.employmentId) ?? [],
        calculationParts: baseParts, formulaDetail: payrollFormulaTotal(baseParts, baseMinor),
      } });
    }
    if (monthlyRestAdjustment && monthlyRestAdjustmentMinor !== 0) {
      const dailyAmount = monthlyRestDailyAmount;
      const deltaLabel = monthlyRestAdjustment.deltaDays > 0 ? `+${monthlyRestAdjustment.deltaDays}` : String(monthlyRestAdjustment.deltaDays);
      const adjustmentPart = {
        formula: `實際上班 ${monthlyRestAdjustment.actualWorkDays} 天 − 約定應排 ${monthlyRestAdjustment.expectedWorkDays} 天 = ${deltaLabel} 天 × ${payrollFormulaMoney(dailyAmount)}`,
        amountMinor: monthlyRestAdjustmentMinor,
      };
      lines.push({ lineKey: "monthly_rest_adjustment", direction: monthlyRestAdjustmentMinor > 0 ? "earning" : "deduction", amountMinor: Math.abs(monthlyRestAdjustmentMinor), explanation: {
        rule: "排班制月薪依月休約定與實際上班日數調整",
        monthlyRestDays: monthlyRestAdjustment.monthlyRestDays,
        expectedWorkDays: monthlyRestAdjustment.expectedWorkDays,
        actualWorkDays: monthlyRestAdjustment.actualWorkDays,
        deltaDays: monthlyRestAdjustment.deltaDays,
        dailyAmountMinor: dailyAmount,
        calculationParts: [adjustmentPart],
        formulaDetail: `${adjustmentPart.formula} = ${payrollFormulaMoney(monthlyRestAdjustmentMinor)}`,
      } });
    }
    if (typhoonStopDatesForEmployee.length > 0) lines.push({ lineKey: "typhoon_stop_pay", direction: "earning", amountMinor: typhoonStopMinor, explanation: {
      rule: "災防停班日保留原已發布排班，未打卡仍依排班薪資給付；不刪除排班資料。",
      dates: typhoonStopDatesForEmployee,
      specialScopeIdsByDate: Object.fromEntries(typhoonStopDatesForEmployee.map((day) => [day, calendarSpecials.get(day)?.scopeIds ?? []])),
      scheduledAssignmentCount: typhoonStopDatesForEmployee.reduce((sum, day) => sum + (scheduledRowsByEmploymentDate.get(`${employee.employmentId}:${day}`) ?? []).filter((row) => calendarSpecialAppliesToScope(calendarSpecials.get(day), row.scopeId)).length, 0),
      calculationParts: typhoonStopCalculationParts,
      formulaDetail: payrollFormulaTotal(typhoonStopCalculationParts, typhoonStopMinor),
    } });
    const annualLeaveSettlementParts: PayrollCalculationPart[] = employeeAnnualLeaveSettlements
      .filter((settlement) => settlement.unusedHalfHours > 0 && settlement.baseAmountMinor !== null)
      .map((settlement) => ({
        formula: `${settlement.settlementReason === "termination" ? "離職" : "年度終結"}（${settlement.settlementDate}）：round(${payrollFormulaMoney(settlement.baseAmountMinor!)} ÷ 30 × ${payrollFormulaHours(settlement.unusedHalfHours * 0.5)} 小時 ÷ ${payrollFormulaHours(settlement.dailyMinutes / 60)} 小時)`,
        amountMinor: settlement.amountMinor,
      }));
    const annualLeaveSettlementMinor = annualLeaveSettlementParts.reduce((sum, part) => sum + part.amountMinor, 0);
    if (employeeAnnualLeaveSettlements.length > 0) lines.push({ lineKey: "annual_leave_settlement", direction: "earning", amountMinor: annualLeaveSettlementMinor, explanation: {
      rule: "未休特休折現：各期月工資 ÷ 30；離職當期採 HR 覆核的正常工時工資",
      basis: "current_monthly_salary_div_30",
      monthlyDivisorDays: 30,
      settlementItems: employeeAnnualLeaveSettlements.map((settlement) => ({
        entitlementId: settlement.entitlementId, periodStart: settlement.periodStart, periodEnd: settlement.periodEnd,
        settlementDate: settlement.settlementDate, settlementReason: settlement.settlementReason,
        unusedHalfHours: settlement.unusedHalfHours, dailyMinutes: settlement.dailyMinutes,
        baseAmountMinor: settlement.baseAmountMinor, compensationVersionId: settlement.compensationVersionId,
        amountMinor: settlement.amountMinor, sourceKey: settlement.sourceKey,
      })),
      calculationParts: annualLeaveSettlementParts,
      formulaDetail: annualLeaveSettlementParts.length ? payrollFormulaTotal(annualLeaveSettlementParts, annualLeaveSettlementMinor) : "各期特休餘額為 0，結清期別但不產生折現工資。",
    } });
    if (specialAdjustmentMinor !== 0) lines.push({ lineKey: "special_workday", direction: specialAdjustmentMinor > 0 ? "earning" : "deduction", amountMinor: Math.abs(specialAdjustmentMinor), explanation: {
      rule: "特殊上班日差額：特殊日應發薪資 − 原本薪資", ruleNames: specialRuleNames, assignmentIds: specialAssignments.map((item) => item.id),
      calculationParts: specialCalculationParts, formulaDetail: payrollFormulaTotal(specialCalculationParts, specialAdjustmentMinor),
    } });
    for (const [index, special] of specialAssignments.entries()) {
      const allowances = parseSpecialWorkdayAllowanceSnapshot(special.allowanceSnapshotJson, special.allowanceQuantity);
      for (const [allowanceIndex, allowance] of allowances.entries()) {
        const allowanceAmount = allowance.unitAmountMinor * allowance.quantity;
        if (allowanceAmount <= 0) continue;
        const allowancePart = { formula: `${special.workDate}・${special.ruleNameSnapshot}：${allowance.itemName} ${payrollFormulaMoney(allowance.unitAmountMinor)} × ${allowance.quantity} 次`, amountMinor: allowanceAmount };
        lines.push({ lineKey: `special_allowance_${index + 1}_${allowanceIndex + 1}`, direction: "earning", amountMinor: allowanceAmount, explanation: {
          rule: special.ruleNameSnapshot, ruleName: special.ruleNameSnapshot, itemName: allowance.itemName, quantity: allowance.quantity,
          quantities: [{ itemName: allowance.itemName, quantity: allowance.quantity }], allowances: special.allowanceSnapshotJson,
          calculationParts: [allowancePart], formulaDetail: payrollFormulaTotal([allowancePart], allowanceAmount),
        } });
      }
    }

    let bonusLineNumber = 0;
    const departure = departureById.get(employee.employmentId);
    for (const assignment of bonusAssignments.filter((item) => !departure && item.member.employmentId === employee.employmentId)) {
      const sourceMonth = assignment.version.performancePeriod === "previous_month" ? previousPeriod(period).start.slice(0, 7) : period.periodKey;
      if (bonusClaims.some((claim) => claim.employmentId === employee.employmentId && claim.policyId === assignment.version.policyId && claim.sourceMonth === sourceMonth)) {
        calculationWarnings.add(`${employee.employeeName} 的「${assignment.policyName}」${sourceMonth} 來源已在其他薪資期間核定，本次不重複給付。`);
        continue;
      }
      const bonus = calculateAssignedBonus(assignment, period, payouts, bonusScheduledDays, membersByVersion.get(assignment.version.id) ?? []);
      const monthLabel = assignment.version.performancePeriod === "previous_month" ? "前月" : "當月";
      /*
       * 缺出金資料不是「獎金剛好是 0」，是「算不出來」。這兩件事在薪資單上長得一樣，
       * 所以一定要講出來——出金表還沒匯入就發薪，少的錢沒有人會主動回來補。
       */
      // scheduledDays 只有個人績效會是數字；團體績效不看排班，不該因為沒排班而提醒。
      if (bonus.scheduledDays === 0) {
        calculationWarnings.add(`${employee.employeeName} 的「${assignment.policyName}」在${monthLabel}沒有涵蓋通路的已發布排班，獎金為 0。`);
      } else if (bonus.missingPayoutDates.length) {
        calculationWarnings.add(`${employee.employeeName} 的「${assignment.policyName}」有 ${bonus.missingPayoutDates.length} 天所有適用櫃點都缺少${monthLabel}出金資料（${bonus.missingPayoutDates.slice(0, 3).join("、")}${bonus.missingPayoutDates.length > 3 ? " 等" : ""}），這幾天按 0 計算。請先完成出金表匯入再重新試算。`);
      }
      if (bonus.amountMinor > 0) {
        bonusLineNumber += 1;
        lines.push({ lineKey: `bonus_${bonusLineNumber}`, direction: "earning", amountMinor: bonus.amountMinor, explanation: assignedBonusExplanation(assignment, bonus) });
      }
    }

    if (departure) {
      for (const [lineKey, itemName, amountMinor] of [
        ["offboarding_bonus", "離職核定獎金", departure.bonusMinor],
        ["severance_pay", "資遣費", departure.severanceMinor],
        ["notice_pay", "預告工資（HR 覆核）", departure.noticePayMinor],
      ] as const) {
        if (amountMinor > 0 || lineKey === "offboarding_bonus" && departure.bonusCalculationJson) {
          const severance = lineKey === "severance_pay" && departure.severanceCalculationJson ? JSON.parse(departure.severanceCalculationJson) as { formula: string; automaticMinor: number | null; adjustmentReason: string } : null;
          const bonus = lineKey === "offboarding_bonus" && departure.bonusCalculationJson ? JSON.parse(departure.bonusCalculationJson) as HrOffboardingBonusSnapshot : null;
          const bonusDetail = bonus ? `已可計算小計 ${payrollFormulaMoney(bonus.calculatedMinor)}；HR 核定 ${payrollFormulaMoney(amountMinor)}${bonus.adjustmentReason ? `；調整依據：${bonus.adjustmentReason}` : ""}；共 ${bonus.items.length} 項政策來源另列覆核明細，不另加計給付。${bonus.deferredCount && !bonus.resolveDeferred ? "未齊項目仍待補發，未作零元結清。" : ""}` : null;
          // 每行有 20,000 字限制；逐政策保存完整依據，總額行不重複內嵌無界陣列。
          const bonusSummary = bonus ? (({ items: _items, ...summary }) => summary)(bonus) : null;
          if (bonus) bonus.items.forEach((item, index) => lines.push({ lineKey: `offboarding_bonus_source_${index + 1}`, direction: "earning", amountMinor: 0,
            explanation: { itemName: `獎金來源覆核（不另加計）：${item.policyName}`, formulaDetail: `${item.sourceStart} ～ ${item.sourceEnd}（不含末日）；${item.status === "deferred" ? "待核算，未知金額不作零元結清。" : item.status === "already_settled" ? "其他期間已核定，本次排除。" : item.formulaDetail}${item.reason ? `；${item.reason}` : ""}`, sourceHash: bonus.sourceHash, bonusSource: item } }));
          const formulaDetail = bonusDetail ?? (severance ? `${severance.formula} 原試算 ${severance.automaticMinor === null ? "資料不足" : payrollFormulaMoney(severance.automaticMinor)}；HR 核定 ${payrollFormulaMoney(amountMinor)}${severance.adjustmentReason ? `；調整原因：${severance.adjustmentReason}` : ""}；${departure.calculationBasis}` : `HR 核定 ${payrollFormulaMoney(amountMinor)}；${departure.calculationBasis}`);
          lines.push({ lineKey, direction: "earning", amountMinor, explanation: { itemName, lastDay: departure.lastDay, formulaDetail, calculationBasis: departure.calculationBasis, ...(severance ? { severanceCalculation: severance } : {}), ...(bonusSummary ? { bonusCalculation: bonusSummary } : {}) } });
        }
      }
      calculationWarnings.add(`${employee.employeeName}：離職績效使用已保存的獎金試算／HR 核定，不再疊加同一政策來源；固定敘薪項目仍依原規則計算。請覆核待補發、補休折現、前期未付款及稅款加扣項。`);
      if (departure.deferredBonusNote) calculationWarnings.add(`${employee.employeeName} 尚有待補發：${departure.deferredBonusNote}（預計 ${departure.deferredBonusDueOn} 核算）；本次未包含此未知金額，不代表全部付清。`);
    }
    const adjustmentRows = payrollAdjustments.get(employee.employmentId) ?? [];
    adjustmentRows.forEach(({ adjustment, item }, index) => {
      const amount = Math.abs(item.amountMinor);
      if (!amount) return;
      lines.push({ lineKey: `adjustment_${index + 1}`, direction: item.amountMinor >= 0 ? "earning" : "deduction", amountMinor: amount, explanation: {
        adjustmentId: adjustment.id, itemName: item.itemName, reason: adjustment.reason,
        formulaDetail: `人工加扣項（${item.itemName}） = ${payrollFormulaMoney(amount)}`,
      } });
    });

    const employeeOvertime = overtime.filter((row) => row.employmentId === employee.employmentId).sort((left, right) => {
      const leftStart = left.actualStart ?? left.requestedStart;
      const rightStart = right.actualStart ?? right.requestedStart;
      return leftStart.localeCompare(rightStart) || (left.actualEnd ?? left.requestedEnd).localeCompare(right.actualEnd ?? right.requestedEnd);
    });
    let overtimeMinor = 0;
    let overtimeSeconds = 0;
    const overtimeCalculationParts: PayrollCalculationPart[] = [];
    const overtimeElapsedByDate = new Map<string, number>();
    const specialWorkdayRuleSnapshots = new Map<string, { workDate: string; ruleVersionId: string; overtimeRules: Array<{ fromHalfHours: number; toHalfHours: number | null; rateKind: "fixed_hourly" | "multiplier"; fixedAmountMinor: number | null; multiplierPpm: number | null }> }>();
    const fixedOvertimeSnapshots = new Map<string, { compensationVersionId: string; overtimeHourlyMinor: number }>();
    for (const row of employeeOvertime) {
      const start = row.actualStart ?? row.requestedStart;
      const end = row.actualEnd ?? row.requestedEnd;
      const clippedStart = start > periodStartUtc ? start : periodStartUtc;
      const clippedEnd = end < periodEndUtc ? end : periodEndUtc;
      if (!secondsBetween(clippedStart, clippedEnd)) continue;
      for (const segment of splitOvertimeByTaipeiDate(clippedStart, clippedEnd)) {
        if (!employmentDaySet.has(segment.date)) continue;
        // 級距以同一台北工作日的累計核准加班時數套用，不能每筆申請都重新從第一級開始。
        const elapsedSeconds = overtimeElapsedByDate.get(segment.date) ?? 0;
        overtimeElapsedByDate.set(segment.date, elapsedSeconds + segment.seconds);
        // 補休的時數不發加班費，但一樣是當天的延長工時；不算進累計的話，接在後面的付薪加班會被當成前 2 小時。
        if (row.settlementKind !== "pay") continue;
        const special = specialAssignments.find((item) => item.workDate === segment.date);
        if (special?.ruleVersionId) specialWorkdayRuleSnapshots.set(`${segment.date}:${special.ruleVersionId}`, {
          workDate: segment.date,
          ruleVersionId: special.ruleVersionId,
          overtimeRules: special.overtimeRules.map((rule) => ({ fromHalfHours: rule.fromHalfHours, toHalfHours: rule.toHalfHours, rateKind: rule.rateKind, fixedAmountMinor: rule.fixedAmountMinor, multiplierPpm: rule.multiplierPpm })),
        });
        for (const chunk of splitOvertimeByRules(segment.seconds, special?.overtimeRules ?? [], elapsedSeconds)) {
          const compensation = covering(employeeCompensations, segment.date) ?? fullMonthComp;
          // 特殊日的級距是針對那一天另外談的條件，比個人平時約定的固定時薪更具體，所以級距涵蓋到的時數以級距為準。
          const personalFixedMinor = chunk.rule ? null : compensation?.overtimeHourlyMinor ?? null;
          const fixedHourlyMinor = chunk.rule?.rateKind === "fixed_hourly" ? chunk.rule.fixedAmountMinor! : personalFixedMinor;
          const parts: PayrollCalculationPart[] = [];
          if (fixedHourlyMinor !== null) {
            parts.push({
              formula: `${segment.date}：${chunk.rule ? "特殊日固定時薪" : "約定加班固定時薪"} ${payrollFormulaMoney(fixedHourlyMinor)} × ${payrollFormulaHours(chunk.seconds / 3600)} 小時`,
              amountMinor: Math.floor(fixedHourlyMinor * chunk.seconds / 3600),
            });
            if (!chunk.rule && compensation) fixedOvertimeSnapshots.set(compensation.id, { compensationVersionId: compensation.id, overtimeHourlyMinor: fixedHourlyMinor });
          } else {
            const hourly = compensation?.payBasis === "monthly"
              ? Math.floor(compensation.baseAmountMinor / monthlyDivisorDays / standardDailyHours)
              : compensation?.payBasis === "daily" ? Math.floor(compensation.baseAmountMinor / standardDailyHours) : compensation?.baseAmountMinor ?? 0;
            const itemHourly = compensation ? compensationItems.filter((item) => item.compensationVersionId === compensation.id && item.includeOvertime).reduce((sum, item) => sum + (item.amountBasis === "monthly" ? Math.floor(item.amountMinor / monthlyDivisorDays / standardDailyHours) : item.amountBasis === "daily" ? Math.floor(item.amountMinor / standardDailyHours) : item.amountMinor), 0) : 0;
            // 特殊日的倍率級距是整段照它給；只有沒被任何規則涵蓋的時數才走法定的兩級。
            const tiers = chunk.rule ? [chunk] : splitOvertimeByRules(chunk.seconds, statutoryOvertimeRules(row.ratePpm), chunk.positionSeconds);
            for (const tier of tiers) {
              const ratePpm = tier.rule!.multiplierPpm!;
              parts.push({
                formula: `${segment.date}：floor((${payrollFormulaMoney(hourly)}${itemHourly ? ` + ${payrollFormulaMoney(itemHourly)}` : ""}) × ${payrollFormulaHours(tier.seconds / 3600)} 小時 × ${payrollFormulaPercent(ratePpm)})`,
                amountMinor: Math.floor((hourly + itemHourly) * tier.seconds / 3600 * ratePpm / PPM),
              });
            }
          }
          overtimeSeconds += chunk.seconds;
          for (const part of parts) {
            overtimeMinor += part.amountMinor;
            if (part.amountMinor > 0) overtimeCalculationParts.push(part);
          }
        }
      }
    }
    if (overtimeSeconds > 0) lines.push({ lineKey: "overtime", direction: "earning", amountMinor: overtimeMinor, quantitySeconds: overtimeSeconds, explanation: {
      approvedRequests: employeeOvertime.filter((row) => row.settlementKind === "pay").length, monthlyDivisorDays, standardDailyHours,
      specialWorkdayRuleSnapshots: [...specialWorkdayRuleSnapshots.values()],
      fixedOvertimeSnapshots: [...fixedOvertimeSnapshots.values()],
      calculationParts: overtimeCalculationParts, formulaDetail: payrollFormulaTotal(overtimeCalculationParts, overtimeMinor),
    } });

    const hasMonthlyLeaves = monthlyData.leaves.some((row) => row.employmentId === employee.employmentId);
    const monthlyLeaves = monthlyData.leaves.filter((row) => row.employmentId === employee.employmentId && employmentDaySet.has(row.leaveDate));
    const approvedLeaves = leaves.filter((row) => row.employmentId === employee.employmentId);
    const deductibleLeaves = approvedLeaves.filter((row) => row.payRatePpm < PPM);
    let leaveDeduction = 0;
    const leaveCalculationParts: PayrollCalculationPart[] = [];
    const leaveHoursByType = new Map<string, number>();
    const addLeaveHours = (leaveType: string, minutes: number) => {
      if (minutes > 0) leaveHoursByType.set(leaveType, (leaveHoursByType.get(leaveType) ?? 0) + minutes);
    };
    if (hasMonthlyLeaves) {
      // 月度人工登記的扣款以整數元保存，直接轉成薪資內部的分；給薪比例只作核對資訊。
      for (const leave of monthlyLeaves) {
        const amount = leave.deductionAmount * 100;
        leaveDeduction += amount;
        if (amount > 0) {
          addLeaveHours(leave.leaveTypeName, leave.hours * 60);
          leaveCalculationParts.push({ formula: `${leave.leaveDate} 月度登記扣款`, amountMinor: amount });
        }
      }
    } else {
      // 舊 hr_leave_requests 只作歷史相容；新月份資料存在時不與人工登記重複扣款。
      const deductionByDate = new Map<string, number>();
      for (const leave of deductibleLeaves) {
        let breakdown = leaveWorkdayBreakdowns.get(leave.id);
        if (!breakdown) {
          const calculated = await calculateHrLeaveWorkdayBreakdown(db, {
            employmentId: leave.employmentId,
            startsAt: leave.startsAt,
            endsAt: leave.endsAt,
            startsOn: leave.startsOn,
            endsOn: leave.endsOn,
            calculationMode: leave.calculationMode,
          });
          breakdown = scaleLeaveWorkdayBreakdown(calculated, leave.durationMinutes, leave.calculationMode !== "elapsed");
          leaveWorkdayBreakdowns.set(leave.id, breakdown);
        }
        for (const [day, dayBreakdown] of breakdown) {
          if (day < period.start || day >= period.end || !employmentDaySet.has(day)) continue;
          if (leave.calculationMode !== "elapsed" && (day < leave.startsOn || day >= leave.endsOn)) continue;
          if (dayBreakdown.workMinutes <= 0 || dayBreakdown.standardMinutes <= 0) continue;
          const compensation = covering(employeeCompensations, day);
          if (!compensation) continue;
          const daily = compensation.payBasis === "monthly"
            ? Math.floor(compensation.baseAmountMinor / monthlyDivisorDays)
            : compensation.payBasis === "daily" ? compensation.baseAmountMinor : Math.round(compensation.baseAmountMinor * dayBreakdown.standardMinutes / 60);
          const rawAmount = Math.floor(daily * dayBreakdown.workMinutes / dayBreakdown.standardMinutes * (PPM - leave.payRatePpm) / PPM);
          const deducted = deductionByDate.get(day) ?? 0;
          // 日／時薪未曾給付的本薪不能再扣；月薪沿用一日日薪上限，跨假單共同使用。
          const dailyLimit = compensation.payBasis === "monthly" ? daily : Math.min(daily, basePaidByDate.get(day) ?? 0);
          const remaining = Math.max(0, dailyLimit - deducted);
          const amount = Math.min(rawAmount, remaining);
          deductionByDate.set(day, deducted + amount);
          leaveDeduction += amount;
          if (amount > 0) {
            addLeaveHours(leave.leaveType, dayBreakdown.workMinutes * amount / rawAmount);
            const formula = `floor(${leave.leaveType} ${day}：${payrollFormulaMoney(daily)} × ${payrollFormulaHours(dayBreakdown.workMinutes / 60)} 小時 ÷ ${payrollFormulaHours(dayBreakdown.standardMinutes / 60)} 小時 × ${payrollFormulaPercent(PPM - leave.payRatePpm)})`;
            leaveCalculationParts.push({ formula: amount < rawAmount ? `min(${formula}, 當日剩餘可扣 ${payrollFormulaMoney(remaining)})` : formula, amountMinor: amount });
          }
        }
      }
    }
    if (leaveDeduction > 0) lines.push({ lineKey: "unpaid_leave", direction: "deduction", amountMinor: leaveDeduction, explanation: {
      rule: hasMonthlyLeaves ? "月度人工扣款（整數元）" : "依核准請假時數與提交時凍結的 payRatePpm", period: input.periodKey, entryCount: hasMonthlyLeaves ? monthlyLeaves.length : deductibleLeaves.length,
      leaveHours: payrollLeaveHoursSummary(leaveHoursByType), calculationParts: leaveCalculationParts, formulaDetail: payrollFormulaTotal(leaveCalculationParts, leaveDeduction),
    } });

    const employeeClocks = clocks.filter((row) => row.employmentId === employee.employmentId);
    const attendanceDays = new Set(employeeClocks.map((row) => taipeiDateFromUtcWallClock(row.occurredAt)).filter((day) => employmentDaySet.has(day)));
    const missingPunchDays = employmentDays.filter((day) => employeeClocks.filter((row) => taipeiDateFromUtcWallClock(row.occurredAt) === day).length === 1);
    const compensationIds = employeeCompensations.filter((row) => row.validFrom < period.end && (row.validTo === null || row.validTo > period.start)).map((row) => row.id);
    const insuranceIds = insurance.filter((row) => row.employmentId === employee.employmentId).map((row) => row.id);
    const employeeInsurance = insurance.filter((row) => row.employmentId === employee.employmentId);
    const lastDayOfPeriod = dateRange(period.start, period.end).at(-1)!;
    for (const scheme of ["labor", "health"] as const) {
      const insuranceEntries: Array<{
        version: (typeof insurance)[number];
        contributionRules: typeof insuranceRules;
        breakdown: ReturnType<typeof calculateHrInsuranceEmployeeBreakdown>;
        coverageDays: number | null;
        start: string;
        end: string;
      }> = [];
      const schemeVersions = employeeInsurance.filter((row) => row.scheme === scheme);
      if (scheme === "labor") {
        const boundaries = insurancePeriodBoundaries(period, schemeVersions, insuranceRules, scheme);
        // 退保日當天仍在勞保效力內；資料模型以退保版本的 validFrom 記錄該日，
        // 因此若退保剛好落在期間第一天，要補上前一筆加保版本的單日區間。
        const withdrawnOnPeriodStart = schemeVersions.find((row) => row.status === "withdrawn" && row.validFrom === period.start);
        const previousEnrolled = schemeVersions.find((row) => row.status === "enrolled" && row.validTo === period.start);
        if (withdrawnOnPeriodStart && previousEnrolled) {
          const contributionRules = resolveHrInsuranceContributionRules(insuranceRules, scheme, period.start);
          if (!hasCompleteHrInsuranceContributionRules(scheme, contributionRules)) {
            calculationWarnings.add(`${employee.employeeName} 的勞保缺少完整有效負擔規則，請在保險設定完成審閱。`);
          } else {
            const coverageDays = 1;
            insuranceEntries.push({
              version: previousEnrolled, contributionRules,
              breakdown: calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: previousEnrolled.insuredAmountMinor, dependentCount: previousEnrolled.dependentCount, coverageDays, rules: contributionRules }),
              coverageDays, start: period.start, end: nextDateOnly(period.start),
            });
          }
        }
        for (let index = 0; index < boundaries.length - 1; index += 1) {
          const start = boundaries[index]!;
          const end = boundaries[index + 1]!;
          const insuranceVersion = covering(schemeVersions, start);
          if (!insuranceVersion || insuranceVersion.status !== "enrolled") continue;
          const withdrawalOnBoundary = end !== period.end && covering(schemeVersions, end)?.status === "withdrawn" && insuranceVersion.validTo === end;
          const contributionRules = resolveHrInsuranceContributionRules(insuranceRules, scheme, start);
          if (!hasCompleteHrInsuranceContributionRules(scheme, contributionRules)) {
            calculationWarnings.add(`${employee.employeeName} 的勞保缺少完整有效負擔規則，請在保險設定完成審閱。`);
            continue;
          }
          // 退保日也要計入勞保；若當日同時是費率邊界，不能把該日留在舊費率區段。
          const withdrawalRules = withdrawalOnBoundary ? resolveHrInsuranceContributionRules(insuranceRules, scheme, end) : contributionRules;
          const rulesChangeOnWithdrawalDate = withdrawalOnBoundary && (
            withdrawalRules.length !== contributionRules.length
            || withdrawalRules.some((rule, ruleIndex) => rule.id !== contributionRules[ruleIndex]?.id)
          );
          if (rulesChangeOnWithdrawalDate) {
            const priorCoverageDays = laborInsuranceCoverageDays(start, end, period.end);
            if (priorCoverageDays > 0) {
              insuranceEntries.push({
                version: insuranceVersion, contributionRules,
                breakdown: calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: insuranceVersion.insuredAmountMinor, dependentCount: insuranceVersion.dependentCount, coverageDays: priorCoverageDays, rules: contributionRules }),
                coverageDays: priorCoverageDays, start, end,
              });
            }
            if (!hasCompleteHrInsuranceContributionRules(scheme, withdrawalRules)) {
              calculationWarnings.add(`${employee.employeeName} 的勞保缺少完整有效負擔規則，請在保險設定完成審閱。`);
              continue;
            }
            const withdrawalCoverageDays = 1;
            insuranceEntries.push({
              version: insuranceVersion, contributionRules: withdrawalRules,
              breakdown: calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: insuranceVersion.insuredAmountMinor, dependentCount: insuranceVersion.dependentCount, coverageDays: withdrawalCoverageDays, rules: withdrawalRules }),
              coverageDays: withdrawalCoverageDays, start: end, end: nextDateOnly(end),
            });
            continue;
          }
          const coverageDays = laborInsuranceCoverageDays(start, end, period.end, withdrawalOnBoundary);
          if (!coverageDays) continue;
          insuranceEntries.push({
            version: insuranceVersion, contributionRules,
            breakdown: calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: insuranceVersion.insuredAmountMinor, dependentCount: insuranceVersion.dependentCount, coverageDays, rules: contributionRules }),
            coverageDays, start, end,
          });
        }
      } else {
        // 健保以月底最後仍在保的單位計收整月保費，不把月中到職按日折算。
        const insuranceVersion = covering(schemeVersions, lastDayOfPeriod);
        if (insuranceVersion?.status === "enrolled") {
          const contributionRules = resolveHrInsuranceContributionRules(insuranceRules, scheme, lastDayOfPeriod);
          if (!hasCompleteHrInsuranceContributionRules(scheme, contributionRules)) {
            calculationWarnings.add(`${employee.employeeName} 的健保缺少完整有效負擔規則，請在保險設定完成審閱。`);
          } else {
            insuranceEntries.push({
              version: insuranceVersion, contributionRules,
              breakdown: calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: insuranceVersion.insuredAmountMinor, dependentCount: insuranceVersion.dependentCount, rules: contributionRules }),
              coverageDays: null, start: period.start, end: period.end,
            });
          }
        }
      }
      const employeeShare = insuranceEntries.reduce((sum, entry) => sum + entry.breakdown.employeeAmountMinor, 0);
      if (employeeShare > 0) {
        const calculationParts = insuranceEntries.flatMap((entry) => entry.breakdown.parts.map((part) => {
          const rule = entry.contributionRules.find((candidate) => candidate.id === part.ruleId);
          const rateFormula = rule?.totalRatePpm !== undefined && rule.employeeSharePpm !== undefined
            ? `${payrollFormulaMoney(entry.version.insuredAmountMinor)} × ${payrollFormulaPercent(rule.totalRatePpm)} × ${payrollFormulaPercent(rule.employeeSharePpm)}`
            : `${payrollFormulaMoney(entry.version.insuredAmountMinor)} × ${payrollFormulaPercent(part.employeeRatePpm)}`;
          const dayFormula = scheme === "labor" && entry.coverageDays !== null && entry.coverageDays !== monthlyDivisorDays
            ? ` × ${entry.coverageDays} 天 ÷ ${monthlyDivisorDays} 天`
            : "";
          return {
            formula: `floor(${rateFormula}${dayFormula}) 先四捨五入至元 = ${payrollFormulaMoney(part.baseEmployeeAmountYuan * 100)}`,
            amountMinor: part.employeeAmountMinor,
          };
        }));
        const firstEntry = insuranceEntries[0]!;
        const dependentRatePpm = scheme === "health" ? firstEntry.contributionRules[0]!.dependentRatePpm : 0;
        const dependentMultiplier = scheme === "health" ? firstEntry.breakdown.dependentMultiplier : 1;
        const dependentMultiplierLabel = dependentMultiplier.toFixed(4).replace(/\.?0+$/, "");
        const formulaDetail = scheme === "health"
          ? `${calculationParts[0]?.formula ?? "依健保規則計算"} × ${dependentMultiplierLabel}（本人 1 + ${firstEntry.version.dependentCount} 位親屬 × ${payrollFormulaPercent(dependentRatePpm)}） = ${payrollFormulaMoney(employeeShare)}`
          : `${calculationParts.map((part) => part.formula).join(" + ")} = ${payrollFormulaMoney(employeeShare)}`;
        const allRules = insuranceEntries.flatMap((entry) => entry.contributionRules);
        const ruleIds = [...new Set(allRules.map((rule) => rule.id))];
        const sourceKind = allRules.every((rule) => rule.sourceKind === "official") ? "official" : "manual";
        const allParts = insuranceEntries.flatMap((entry) => entry.breakdown.parts);
        const sameInsuredAmount = insuranceEntries.every((entry) => entry.version.insuredAmountMinor === firstEntry.version.insuredAmountMinor);
        lines.push({ lineKey: `${scheme}_insurance`, direction: "deduction", amountMinor: employeeShare, explanation: {
          scheme, insuredAmountMinor: sameInsuredAmount ? firstEntry.version.insuredAmountMinor : undefined,
          dependentCount: scheme === "health" ? firstEntry.version.dependentCount : 0,
          employeeRatePpm: insuranceEntries.length === 1 ? firstEntry.contributionRules.reduce((sum, rule) => sum + rule.employeeRatePpm, 0) : undefined,
          dependentRatePpm,
          baseEmployeeAmountMinor: allParts.length === 1 ? allParts[0]!.baseEmployeeAmountMinor : undefined,
          baseEmployeeAmountYuan: allParts.length === 1 ? allParts[0]!.baseEmployeeAmountYuan : undefined,
          dependentMultiplier, ruleId: ruleIds.length === 1 ? ruleIds[0] : null, ruleIds, sourceKind,
          components: insuranceEntries.flatMap((entry) => entry.breakdown.parts.map((part) => ({
            component: part.component, ruleId: part.ruleId, employeeRatePpm: part.employeeRatePpm, employeeAmountMinor: part.employeeAmountMinor,
            totalRatePpm: part.totalRatePpm, employeeSharePpm: part.employeeSharePpm,
            ...(scheme === "labor" ? { coverageStart: entry.start, coverageEnd: entry.end, coverageDays: entry.coverageDays } : {}),
          }))),
          calculationParts, formulaDetail,
        } });
      }
    }
    lines.push({ lineKey: "attendance_summary", direction: "earning", amountMinor: 0, explanation: { attendanceDays: attendanceDays.size, missingPunchDays: missingPunchDays.length } });
    const earningMinor = lines.filter((line) => line.direction === "earning").reduce((sum, line) => sum + line.amountMinor, 0);
    const deductionMinor = lines.filter((line) => line.direction === "deduction").reduce((sum, line) => sum + line.amountMinor, 0);
    statementRows.push({
      payslipId: crypto.randomUUID(),
      employee: { employmentId: employee.employmentId, employeeUserId: employee.employeeUserId!, employeeNumber: employee.employeeNumber, employeeName: employee.employeeName, lines, earningMinor, deductionMinor, netMinor: earningMinor - deductionMinor, attendanceDays: attendanceDays.size, missingPunchDays: missingPunchDays.length },
      lines,
      compensationIds,
      insuranceIds,
    });
    await options.onProgress?.({ phase: "calculating_employees", expectedCount: expectedResultCount, completedCount: workerStatements.size + statementRows.length });
  }

  await options.onProgress?.({ phase: "persisting", expectedCount: expectedResultCount, completedCount: expectedResultCount });
  const sourceSnapshotJson = await getPayrollSourceSnapshot(db, {
    period,
    employmentIds: employees.map((employee) => employee.employmentId),
    workerIds: selectedWorkerIds,
  });
  if (sourceSnapshotJson !== sourceSnapshotBeforeCalculation) throw new HrError(409, "薪資來源在試算期間發生變更，請重新試算後再試。 ");
  const calculationInputJson = JSON.stringify({
    periodKey: input.periodKey,
    payDate,
    runName,
    employeeUserIds: input.employeeUserIds ?? null,
    workerIds: input.workerIds ?? null,
    attendanceMode: input.attendanceMode ?? "all",
    monthlyDivisorDays,
    standardDailyHours,
  });
  const [latest] = await db.select({ value: sql<number>`coalesce(max(${hrPayrollRuns.versionNumber}), 0)` }).from(hrPayrollRuns).where(eq(hrPayrollRuns.payrollPeriodId, `payroll-period-${period.periodKey}`));
  const runId = crypto.randomUUID();
  const requestId = input.requestId ?? crypto.randomUUID();
  const versionNumber = Number(latest?.value ?? 0) + 1;
  const periodInsert = db.insert(hrPayrollPeriods).values({ id: `payroll-period-${period.periodKey}`, periodKey: period.periodKey, attendanceStart: period.start, attendanceEnd: period.end, payDate, createdBy: actor.id }).onConflictDoNothing();
  const totalResults = statementRows.length + workerStatements.size;
  const runInsert = db.insert(hrPayrollRuns).values({ id: runId, payrollPeriodId: `payroll-period-${period.periodKey}`, versionNumber, requestId, inputRevision: Math.max(1, ...employees.map((employee) => employee.employeeRevision)), payDate, calculationInputJson, sourceSnapshotJson, warningsJson: JSON.stringify([...calculationWarnings]), engineVersion: PAYROLL_ENGINE_VERSION, status: "ready", expectedCount: totalResults, completedCount: totalResults, createdBy: actor.id });
  const statements = [periodInsert, runInsert, ...statementRows.flatMap(({ payslipId, employee, lines, compensationIds, insuranceIds }) => [
    db.insert(hrPayrollRunEmployees).values({ payrollRunId: runId, employmentId: employee.employmentId, inputRevision: 1, status: "succeeded" }),
    db.insert(hrPayslips).values({ id: payslipId, payrollRunId: runId, employmentId: employee.employmentId, employeeNumber: employee.employeeNumber, employeeName: employee.employeeName, earningMinor: employee.earningMinor, deductionMinor: employee.deductionMinor, netMinor: employee.netMinor }),
    ...lines.map((line) => db.insert(hrPayslipLines).values({ id: crypto.randomUUID(), payslipId, lineKey: line.lineKey, direction: line.direction, amountMinor: line.amountMinor, quantitySeconds: line.quantitySeconds ?? null, explanationJson: JSON.stringify(line.explanation) })),
    ...compensationIds.map((id) => db.insert(hrPayslipCompensationLinks).values({ payslipId, compensationVersionId: id })),
    ...insuranceIds.map((id) => db.insert(hrPayslipInsuranceLinks).values({ payslipId, insuranceVersionId: id })),
  ]),
  ...Array.from(workerStatements.values()).map((worker) => db.insert(hrPayrollWorkerResults).values({ id: crypto.randomUUID(), payrollRunId: runId, workerId: worker.workerId, workerName: worker.workerName, compensationVersionId: worker.compensationVersionId, payBasis: worker.payBasis, scheduledDays: worker.scheduledDays, amountMinor: worker.amountMinor, overtimeMinor: worker.overtimeMinor, overtimeSeconds: worker.overtimeSeconds, overtimeExplanationJson: JSON.stringify(worker.overtimeExplanation), payrollLinesJson: JSON.stringify(worker.lines), scheduleAllocationJson: JSON.stringify(worker.scheduleAllocationDetails), typhoonStopDays: worker.typhoonStopDays, typhoonStopPayMinor: worker.typhoonStopPayMinor })),
  ...payrollSpecialWorkdaySourceStatements(db, runId, sourceSnapshotJson),
  ...payrollRequestSourceStatements(db, runId, sourceSnapshotJson),
  db.insert(activityEvents).values(activityRow({ entityType: "hr_payroll", entityId: runId, source: "hr", eventType: "payroll_calculated", summary: "薪資試算完成", actor, payload: { periodKey: period.periodKey, resultCount: totalResults, engineVersion: PAYROLL_ENGINE_VERSION } }))];
  try {
    await db.batch(batchStatements(statements));
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed|payroll_period_closed/.test(error.message)) throw new HrError(409, "薪資期間已結帳或試算請求已存在，請重新整理。 ");
    throw error;
  }
  return getPayrollRunResult(db, runId, [...calculationWarnings]);
}

export async function listHrPayrollWorkerCandidates(db: Database, periodKey: string) {
  const period = periodFromKey(periodKey);
  const periodStartUtc = taipeiMidnightUtc(period.start);
  const periodEndUtc = taipeiMidnightUtc(period.end);
  const [scheduledRows, overtimeRows] = await Promise.all([
    db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName }).from(hrScheduleWorkerEntries)
      .innerJoin(hrScheduleVersions, eq(hrScheduleVersions.id, hrScheduleWorkerEntries.scheduleVersionId))
      .innerJoin(hrEmployments, eq(hrEmployments.id, hrScheduleWorkerEntries.workerId))
      .where(and(
        eq(hrScheduleVersions.status, "published"),
        eq(hrScheduleVersions.periodStart, period.start), eq(hrScheduleVersions.periodEnd, period.end),
        sql`${hrScheduleVersions.versionNumber} = (SELECT max(latest_schedule_version.version_number) FROM hr_schedule_versions AS latest_schedule_version WHERE latest_schedule_version.period_start = ${period.start} AND latest_schedule_version.period_end = ${period.end} AND latest_schedule_version.status = 'published')`,
        sql`${hrScheduleWorkerEntries.workDate} >= ${period.start}`, sql`${hrScheduleWorkerEntries.workDate} < ${period.end}`,
        eq(hrEmployments.personKind, "worker"),
      )),
    db.select({ id: hrEmployments.id, displayName: hrEmployments.legalName }).from(hrWorkerOvertimeRequests)
      .innerJoin(hrEmployments, eq(hrEmployments.id, hrWorkerOvertimeRequests.workerId))
      .where(and(
        eq(hrEmployments.personKind, "worker"),
        eq(hrWorkerOvertimeRequests.status, "approved"),
        eq(hrWorkerOvertimeRequests.settlementKind, "pay"),
        sql`(${hrWorkerOvertimeRequests.requestedEnd} > ${periodStartUtc} AND ${hrWorkerOvertimeRequests.requestedStart} < ${periodEndUtc}) OR (${hrWorkerOvertimeRequests.actualStart} IS NOT NULL AND ${hrWorkerOvertimeRequests.actualEnd} > ${periodStartUtc} AND ${hrWorkerOvertimeRequests.actualStart} < ${periodEndUtc})`,
      )),
  ]);
  const candidates = new Map<string, { id: string; displayName: string }>();
  for (const row of [...scheduledRows, ...overtimeRows]) candidates.set(row.id, row);
  return [...candidates.values()].sort((left, right) => left.displayName.localeCompare(right.displayName) || left.id.localeCompare(right.id));
}

function employmentDaysForPeriod(employee: { serviceStartOn: string | null; lastDay?: string | null }, period: { start: string; end: string }): string[] {
  return overlapDays(period.start, period.end, employee.serviceStartOn ?? period.start, employee.lastDay ? offboardingNextDay(employee.lastDay) : null);
}

function allocateMonthlyProrationDays<T extends { id: string }>(
  segments: Array<{ compensation: T; employedDays: number }>,
  calendarDayCount: number,
  monthlyDivisorDays: number,
): Map<string, number> {
  const result = new Map(segments.map((segment) => [segment.compensation.id, segment.employedDays]));
  const supplementDays = Math.max(0, monthlyDivisorDays - calendarDayCount);
  const totalEmployedDays = segments.reduce((sum, segment) => sum + segment.employedDays, 0);
  if (!supplementDays || totalEmployedDays === 0) return result;

  const allocations = segments.map((segment, index) => {
    const numerator = supplementDays * segment.employedDays;
    return {
      id: segment.compensation.id,
      allocatedDays: Math.floor(numerator / totalEmployedDays),
      remainder: numerator % totalEmployedDays,
      index,
    };
  });
  const remainingDays = supplementDays - allocations.reduce((sum, allocation) => sum + allocation.allocatedDays, 0);
  for (const allocation of allocations) result.set(allocation.id, result.get(allocation.id)! + allocation.allocatedDays);
  allocations.sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (const allocation of allocations.slice(0, remainingDays)) result.set(allocation.id, result.get(allocation.id)! + 1);
  return result;
}

/** 取得可選的獎金；來源與比例保留在 API，前端不另複製制度常數。 */
export const HR_BONUS_POLICY_PAGE_SIZES = [10, 25, 50, 100] as const;
export interface HrBonusPolicyListQuery {
  page: number;
  pageSize: number;
  search: string;
  scopeId: string;
  bonusKind: "all" | HrBonusKind;
  performancePeriod: "all" | HrBonusPerformancePeriod;
}

export async function listHrBonusPolicies(db: Database, input: HrBonusPolicyListQuery) {
  // LocalD1 與 D1 都以欄位名稱映射結果；join 裡不能讓三張表同時輸出 id/name，否則相同欄名會互相覆蓋。
  const search = input.search.trim();
  const where = and(
    eq(hrBonusPolicies.active, 1),
    sql`${hrBonusPolicyVersions.voidedAt} IS NULL`,
    sql`NOT EXISTS (
      SELECT 1 FROM hr_bonus_policy_versions AS newer_bonus_version
      WHERE newer_bonus_version.policy_id = ${hrBonusPolicyVersions.policyId}
        AND newer_bonus_version.voided_at IS NULL
        AND (newer_bonus_version.valid_from > ${hrBonusPolicyVersions.validFrom}
          OR (newer_bonus_version.valid_from = ${hrBonusPolicyVersions.validFrom} AND newer_bonus_version.version_number > ${hrBonusPolicyVersions.versionNumber}))
    )`,
    search ? or(
      like(hrBonusPolicies.name, `%${search}%`),
      like(scopes.name, `%${search}%`),
      sql`EXISTS (SELECT 1 FROM hr_bonus_policy_version_scopes AS filter_scope INNER JOIN scopes AS filter_scope_name ON filter_scope_name.id = filter_scope.scope_id WHERE filter_scope.policy_version_id = ${hrBonusPolicyVersions.id} AND filter_scope_name.name LIKE ${`%${search}%`})`,
    ) : undefined,
    input.scopeId !== "all" ? sql`(${hrBonusPolicyVersions.scopeId} = ${input.scopeId} OR EXISTS (SELECT 1 FROM hr_bonus_policy_version_scopes AS filter_scope WHERE filter_scope.policy_version_id = ${hrBonusPolicyVersions.id} AND filter_scope.scope_id = ${input.scopeId}))` : undefined,
    input.bonusKind !== "all" ? eq(hrBonusPolicyVersions.bonusKind, input.bonusKind) : undefined,
    input.performancePeriod !== "all" ? eq(hrBonusPolicyVersions.performancePeriod, input.performancePeriod) : undefined,
  );
  const rowsQuery = db.select({
    policyVersionId: sql<string>`${hrBonusPolicyVersions.id}`.as("policy_version_id"),
    policyId: sql<string>`${hrBonusPolicies.id}`.as("policy_id"),
    policyName: sql<string>`${hrBonusPolicies.name}`.as("policy_name"),
    versionNumber: sql<number>`${hrBonusPolicyVersions.versionNumber}`.as("policy_version_number"),
    scopeId: sql<string>`${hrBonusPolicyVersions.scopeId}`.as("bonus_scope_id"),
    scopeName: sql<string>`${scopes.name}`.as("bonus_scope_name"),
    bonusKind: sql<HrBonusKind>`${hrBonusPolicyVersions.bonusKind}`.as("bonus_kind"),
    performancePeriod: sql<HrBonusPerformancePeriod>`${hrBonusPolicyVersions.performancePeriod}`.as("bonus_performance_period"),
    ratePpm: sql<number>`${hrBonusPolicyVersions.ratePpm}`.as("bonus_rate_ppm"),
    guaranteeMinor: sql<number>`${hrBonusPolicyVersions.guaranteeMinor}`.as("bonus_guarantee_minor"),
    validFrom: sql<string>`${hrBonusPolicyVersions.validFrom}`.as("policy_valid_from"),
    validTo: sql<string | null>`${hrBonusPolicyVersions.validTo}`.as("policy_valid_to"),
  }).from(hrBonusPolicyVersions)
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .innerJoin(scopes, eq(scopes.id, hrBonusPolicyVersions.scopeId));
  const [rows, [totalRow]] = await Promise.all([
    rowsQuery.where(where).orderBy(desc(hrBonusPolicyVersions.validFrom), desc(hrBonusPolicyVersions.versionNumber)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
    db.select({ value: count() }).from(hrBonusPolicyVersions)
      .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
      .innerJoin(scopes, eq(scopes.id, hrBonusPolicyVersions.scopeId))
      .where(where),
  ]);
  const total = totalRow?.value ?? 0;
  const policyIds = [...new Set(rows.map((row) => row.policyId))];
  const latestRows = policyIds.length ? await db.select({ policyId: hrBonusPolicyVersions.policyId, versionId: hrBonusPolicyVersions.id }).from(hrBonusPolicyVersions)
    .where(and(inJsonArray(hrBonusPolicyVersions.policyId, policyIds), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`)).orderBy(desc(hrBonusPolicyVersions.validFrom), desc(hrBonusPolicyVersions.versionNumber)) : [];
  const latestByPolicy = new Map<string, string>();
  for (const row of latestRows) if (!latestByPolicy.has(row.policyId)) latestByPolicy.set(row.policyId, row.versionId);
  const versionIds = rows.map((row) => row.policyVersionId);
  const scopeRows = versionIds.length ? await db.select({ policyVersionId: hrBonusPolicyVersionScopes.policyVersionId, scopeId: hrBonusPolicyVersionScopes.scopeId, scopeName: scopes.name })
    .from(hrBonusPolicyVersionScopes).innerJoin(scopes, eq(scopes.id, hrBonusPolicyVersionScopes.scopeId)).where(inJsonArray(hrBonusPolicyVersionScopes.policyVersionId, versionIds)) : [];
  const scopesByVersion = new Map<string, Array<{ id: string; name: string }>>();
  for (const scope of scopeRows) scopesByVersion.set(scope.policyVersionId, [...(scopesByVersion.get(scope.policyVersionId) ?? []), { id: scope.scopeId, name: scope.scopeName }]);
  return { policies: rows.map((row) => {
    const selectedScopes = scopesByVersion.get(row.policyVersionId) ?? [{ id: row.scopeId, name: row.scopeName }];
    return { ...row, bonusKind: normalizeBonusKind(row.bonusKind), scopeIds: selectedScopes.map((scope) => scope.id), scopeNames: selectedScopes.map((scope) => scope.name), scopes: selectedScopes, isLatest: latestByPolicy.get(row.policyId) === row.policyVersionId };
  }), total, page: input.page, pageSize: input.pageSize, hasMore: input.page * input.pageSize < total };
}

function bonusScopeIds(input: CreateHrBonusPolicyInput): string[] {
  const ids = input.scopeIds?.length ? input.scopeIds : input.scopeId ? [input.scopeId] : [];
  if (!ids.length || ids.length > 100 || ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new HrError(400, "至少選擇一個且不可重複的適用 Scope。 ");
  return ids;
}

function validateBonusPolicy(input: CreateHrBonusPolicyInput) {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 100) throw new HrError(400, "獎金名稱必須是 1～100 字。 ");
  if (input.bonusKind !== "team_performance" && input.bonusKind !== "individual_performance") throw new HrError(400, "績效歸屬不正確。 ");
  if (input.performancePeriod !== "current_month" && input.performancePeriod !== "previous_month") throw new HrError(400, "業績期間不正確。 ");
  const scopeIds = bonusScopeIds(input);
  if (!Number.isSafeInteger(input.ratePpm) || input.ratePpm < 0 || input.ratePpm > PPM) throw new HrError(400, "獎金比例必須介於 0～100%。");
  ensureMoney(input.guaranteeMinor, "保底金額");
  const employeeAssignments = input.employeeAssignments ?? [];
  if (employeeAssignments.length > 80) throw new HrError(400, "指派員工一次最多指派 80 人。 ");
  const assignedEmployeeUserIds = employeeAssignments.map((assignment) => assignment.employeeUserId);
  if (assignedEmployeeUserIds.some((id) => typeof id !== "string" || !id.trim()) || new Set(assignedEmployeeUserIds).size !== assignedEmployeeUserIds.length) throw new HrError(400, "指派員工不可重複。 ");
  for (const assignment of employeeAssignments) {
    const weightUnits = assignment.weightUnits ?? 1;
    if (!Number.isSafeInteger(weightUnits) || weightUnits < 1 || weightUnits > 1000) throw new HrError(400, "員工權重必須是 1～1000 的整數。 ");
  }
  const employeeUserIds = employeeAssignments.length ? assignedEmployeeUserIds : input.employeeUserIds ?? [];
  const assignmentValidFrom = input.assignmentValidFrom ?? ("validFrom" in input && typeof input.validFrom === "string" ? input.validFrom : undefined);
  if (employeeUserIds.length > 80 || new Set(employeeUserIds).size !== employeeUserIds.length) throw new HrError(400, "指派員工不可重複，且一次最多指派 80 人。 ");
  if (employeeUserIds.length && (!assignmentValidFrom || !isDateOnly(assignmentValidFrom))) throw new HrError(400, "員工套用生效日必須是有效日期。 ");
  return scopeIds;
}

async function ensureBonusScopes(db: Database, scopeIds: string[]) {
  const found = await db.select({ id: scopes.id }).from(scopes).where(and(
    inJsonArray(scopes.id, scopeIds), eq(scopes.active, 1), eq(scopes.scopeKind, "store"), sql`${scopes.sourceType} <> 'shopee'`,
  ));
  if (found.length !== scopeIds.length) throw new HrError(404, "找不到一個或多個啟用中的營運 Scope。 ");
}

async function resolveBonusPolicyEmployments(db: Database, employeeUserIds: string[] | undefined) {
  if (!employeeUserIds?.length) return [];
  const rows = await db.select({ id: hrEmployments.id, employeeUserId: sql<string>`${hrEmployments.employeeUserId}`.as("bonus_employee_user_id") }).from(hrEmployments)
    .where(and(eq(hrEmployments.personKind, "employee"), inJsonArray(hrEmployments.employeeUserId, employeeUserIds), sql`${hrEmployments.archivedAt} IS NULL`));
  const employmentByUser = new Map<string, { id: string; employeeUserId: string }>();
  for (const row of rows) employmentByUser.set(row.employeeUserId, row);
  const missing = employeeUserIds.filter((employeeUserId) => !employmentByUser.has(employeeUserId));
  if (missing.length) throw new HrError(404, "有員工目前不是有效員工。 ");
  return employeeUserIds.map((employeeUserId) => employmentByUser.get(employeeUserId)!);
}

export async function createHrBonusPolicy(db: Database, input: CreateHrBonusPolicyInput, actor: HrActor) {
  const scopeIds = validateBonusPolicy(input);
  await ensureBonusScopes(db, scopeIds);
  const employeeAssignments = input.employeeAssignments?.length
    ? input.employeeAssignments.map((assignment) => ({ employeeUserId: assignment.employeeUserId, weightUnits: assignment.weightUnits ?? 1 }))
    : (input.employeeUserIds ?? []).map((employeeUserId) => ({ employeeUserId, weightUnits: 1 }));
  const assignmentWeightByUser = new Map(employeeAssignments.map((assignment) => [assignment.employeeUserId, assignment.weightUnits]));
  const employments = await resolveBonusPolicyEmployments(db, employeeAssignments.map((assignment) => assignment.employeeUserId));
  const policyId = crypto.randomUUID();
  const policyVersionId = crypto.randomUUID();
  try {
    await db.batch(batchStatements([
      db.insert(hrBonusPolicies).values({ id: policyId, name: input.name, active: 1, createdBy: actor.id }),
      db.insert(hrBonusPolicyVersions).values({ id: policyVersionId, policyId, versionNumber: 1, scopeId: scopeIds[0]!, performanceKind: "scheduled_daily", revenueKind: "sales_amount", bonusKind: input.bonusKind, performancePeriod: input.performancePeriod, ratePpm: input.ratePpm, guaranteeMinor: input.guaranteeMinor, validFrom: "1900-01-01", validTo: null, createdBy: actor.id }),
      ...scopeIds.map((scopeId) => db.insert(hrBonusPolicyVersionScopes).values({ policyVersionId, scopeId, createdBy: actor.id })),
      ...employments.map((employment) => db.insert(hrBonusPolicyMembers).values({ id: crypto.randomUUID(), policyVersionId, employmentId: employment.id, validFrom: input.assignmentValidFrom!, validTo: null, weightUnits: assignmentWeightByUser.get(employment.employeeUserId) ?? 1, createdBy: actor.id })),
      db.insert(activityEvents).values(activityRow({ entityType: "hr_bonus", entityId: policyVersionId, source: "hr", eventType: "bonus_policy_created", summary: "獎金建立", actor, payload: { policyId, policyVersionId, scopeIds, bonusKind: input.bonusKind, performancePeriod: input.performancePeriod, assignmentCount: employments.length } })),
    ]));
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) throw new HrError(409, "獎金建立失敗，請重新整理後再試。 ");
    throw error;
  }
  return { policyId, policyVersionId, scopeIds, assignmentCount: employments.length };
}

/** 編輯 policy 不覆蓋舊公式，而是建立同一 policy 的下一個版本。 */
export async function updateHrBonusPolicy(db: Database, input: UpdateHrBonusPolicyInput, actor: HrActor) {
  const scopeIds = validateBonusPolicy(input);
  await ensureBonusScopes(db, scopeIds);
  if (!isDateOnly(input.validFrom)) throw new HrError(400, "變更生效日必須是有效日期。 ");
  const [current] = await db.select({ policyId: hrBonusPolicyVersions.policyId, versionNumber: hrBonusPolicyVersions.versionNumber, validFrom: hrBonusPolicyVersions.validFrom, voidedAt: hrBonusPolicyVersions.voidedAt, active: hrBonusPolicies.active }).from(hrBonusPolicyVersions)
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .where(eq(hrBonusPolicyVersions.id, input.policyVersionId)).limit(1);
  if (!current) throw new HrError(404, "找不到獎金。 ");
  if (!current.active) throw new HrError(409, "這個獎金已停用，不能編輯。 ");
  if (current.voidedAt !== null) throw new HrError(409, "這個獎金版本已解除，請重新整理後改用目前生效的版本。 ");
  if (input.validFrom <= current.validFrom) throw new HrError(400, "新版本生效日必須晚於目前版本生效日。 ");
  const [latest] = await db.select({ id: hrBonusPolicyVersions.id, versionNumber: hrBonusPolicyVersions.versionNumber, validFrom: hrBonusPolicyVersions.validFrom }).from(hrBonusPolicyVersions)
    .where(and(eq(hrBonusPolicyVersions.policyId, current.policyId), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`)).orderBy(desc(hrBonusPolicyVersions.validFrom), desc(hrBonusPolicyVersions.versionNumber)).limit(1);
  if (latest && latest.id !== input.policyVersionId) throw new HrError(409, "獎金已變更，請重新整理後再試。 ");
  if (latest && input.validFrom <= latest.validFrom) throw new HrError(400, "新版本生效日必須晚於最新版本生效日。 ");
  /*
   * 編號取所有版本的最大值，已解除的也算：解除不刪列，(policy_id, version_number) 仍是唯一索引，
   * 用「目前最新版 + 1」的話，解除第 2 版之後再建一版就會撞回第 2 版。
   */
  const [maxVersion] = await db.select({ versionNumber: sql<number>`coalesce(max(${hrBonusPolicyVersions.versionNumber}), 0)`.as("bonus_max_version_number") })
    .from(hrBonusPolicyVersions).where(eq(hrBonusPolicyVersions.policyId, current.policyId));
  const versionNumber = Number(maxVersion?.versionNumber ?? 0) + 1;
  const activeMembers = await db.select({ member: hrBonusPolicyMembers }).from(hrBonusPolicyMembers)
    .innerJoin(hrBonusPolicyVersions, eq(hrBonusPolicyVersions.id, hrBonusPolicyMembers.policyVersionId))
    .where(and(eq(hrBonusPolicyVersions.policyId, current.policyId), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`, sql`${hrBonusPolicyVersions.validFrom} < ${input.validFrom}`, sql`(${hrBonusPolicyVersions.validTo} IS NULL OR ${hrBonusPolicyVersions.validTo} > ${input.validFrom})`, sql`${hrBonusPolicyMembers.validFrom} < ${input.validFrom}`, sql`(${hrBonusPolicyMembers.validTo} IS NULL OR ${hrBonusPolicyMembers.validTo} > ${input.validFrom})`));
  const specifiedAssignments = input.employeeAssignments !== undefined
    ? input.employeeAssignments.map((assignment) => ({ employeeUserId: assignment.employeeUserId, weightUnits: assignment.weightUnits ?? 1 }))
    : input.employeeUserIds !== undefined
      ? input.employeeUserIds.map((employeeUserId) => ({ employeeUserId, weightUnits: 1 }))
      : undefined;
  const specifiedEmployments = specifiedAssignments === undefined ? [] : await resolveBonusPolicyEmployments(db, specifiedAssignments.map((assignment) => assignment.employeeUserId));
  const specifiedWeightByUser = new Map((specifiedAssignments ?? []).map((assignment) => [assignment.employeeUserId, assignment.weightUnits]));
  const nextMembers = specifiedAssignments === undefined
    ? activeMembers.map(({ member }) => ({ employmentId: member.employmentId, validTo: member.validTo, weightUnits: member.weightUnits }))
    : specifiedEmployments.map((employment) => ({ employmentId: employment.id, validTo: null, weightUnits: specifiedWeightByUser.get(employment.employeeUserId) ?? 1 }));
  const policyVersionId = crypto.randomUUID();
  try {
    await db.batch(batchStatements([
      db.update(hrBonusPolicies).set({ name: input.name }).where(eq(hrBonusPolicies.id, current.policyId)),
      ...(latest ? [db.update(hrBonusPolicyVersions).set({ validTo: input.validFrom }).where(and(eq(hrBonusPolicyVersions.id, latest.id), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`))] : []),
      /*
       * policy_id 取自「這一版還沒被解除」的子查詢，而不是上面讀到的值：讀取與寫入之間
       * 別人可能剛解除了這一版，只靠 JS 的檢查攔不到。被解除時子查詢是 NULL，NOT NULL
       * 直接讓整個 batch 回滾——否則上一版已被解除還原成有效，新版本又插進來，會有兩個
       * 同時有效的版本，獎金發兩次。
       * 「有人搶先建立了更新的版本」則仍由 (policy_id, version_number) 的唯一索引擋下。
       */
      db.insert(hrBonusPolicyVersions).values({ id: policyVersionId, policyId: sql`(SELECT policy_id FROM hr_bonus_policy_versions WHERE id=${input.policyVersionId} AND voided_at IS NULL)`, versionNumber, scopeId: scopeIds[0]!, performanceKind: "scheduled_daily", revenueKind: "sales_amount", bonusKind: input.bonusKind, performancePeriod: input.performancePeriod, ratePpm: input.ratePpm, guaranteeMinor: input.guaranteeMinor, validFrom: input.validFrom, validTo: null, createdBy: actor.id }),
      ...scopeIds.map((scopeId) => db.insert(hrBonusPolicyVersionScopes).values({ policyVersionId, scopeId, createdBy: actor.id })),
      /*
       * 關成員時把原本的迄日與關它的版本留著，解除版本才還原得回來（見 schema 的註解）。
       * 必須排在新版本插入之後：superseded_by_version_id 指著那一列。
       */
      ...(activeMembers.length ? [db.update(hrBonusPolicyMembers).set({ validTo: input.validFrom, supersededValidTo: sql`valid_to`, supersededByVersionId: policyVersionId }).where(inJsonArray(hrBonusPolicyMembers.id, activeMembers.map(({ member }) => member.id)))] : []),
      ...nextMembers.map((member) => db.insert(hrBonusPolicyMembers).values({ id: crypto.randomUUID(), policyVersionId, employmentId: member.employmentId, validFrom: input.validFrom, validTo: member.validTo, weightUnits: member.weightUnits, createdBy: actor.id })),
      db.insert(activityEvents).values(activityRow({ entityType: "hr_bonus", entityId: policyVersionId, source: "hr", eventType: "bonus_policy_version_created", summary: "獎金更新", actor, payload: { policyId: current.policyId, previousPolicyVersionId: input.policyVersionId, policyVersionId, versionNumber, validFrom: input.validFrom, scopeIds, assignmentCount: nextMembers.length } })),
    ]));
  } catch (error) {
    // NOT NULL 是上面那句 policy_id 子查詢落空的訊號：這一版剛被別人解除了。
    if (error instanceof Error && /UNIQUE constraint failed|NOT NULL constraint failed/.test(error.message)) throw new HrError(409, "獎金已變更，請重新整理後再試。 ");
    throw error;
  }
  return { policyId: current.policyId, policyVersionId, versionNumber };
}

/** 刪除 policy 採停用，不物理刪除，保留已結算薪資與操作紀錄可追溯性。 */
export async function deleteHrBonusPolicy(db: Database, policyVersionId: string, actor: HrActor) {
  const [policy] = await db.select({ id: hrBonusPolicies.id, name: hrBonusPolicies.name, active: hrBonusPolicies.active }).from(hrBonusPolicyVersions)
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .where(eq(hrBonusPolicyVersions.id, policyVersionId)).limit(1);
  if (!policy) throw new HrError(404, "找不到獎金。 ");
  if (!policy.active) return { policyId: policy.id, deleted: false };
  await db.batch(batchStatements([
    db.update(hrBonusPolicies).set({ active: 0 }).where(eq(hrBonusPolicies.id, policy.id)),
    db.insert(activityEvents).values(activityRow({ entityType: "hr_bonus", entityId: policy.id, source: "hr", eventType: "bonus_policy_archived", summary: "獎金停用", actor, payload: { policyId: policy.id, policyVersionId, policyName: policy.name } })),
  ]));
  return { policyId: policy.id, deleted: true };
}

/**
 * 解除最新的獎金版本但不刪除資料；重複呼叫可依序撤回到第一版。
 *
 * 沒有這條路的話，改錯的公式要等到隔天才改得回來：新版本的生效日必須晚於目前版本，
 * 當天再改一次就會被擋下。解除會把上一版連同它的成員期間還原成解除前的狀態，
 * 已結算的薪資快照不受影響——那是當期薪資自己的凍結資料。
 */
export async function voidHrBonusPolicyVersion(db: Database, policyVersionId: string, actor: HrActor) {
  const [version] = await db.select({
    policyId: hrBonusPolicyVersions.policyId, versionNumber: hrBonusPolicyVersions.versionNumber,
    validFrom: hrBonusPolicyVersions.validFrom, validTo: hrBonusPolicyVersions.validTo, voidedAt: hrBonusPolicyVersions.voidedAt,
    active: hrBonusPolicies.active,
  }).from(hrBonusPolicyVersions)
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .where(eq(hrBonusPolicyVersions.id, policyVersionId)).limit(1);
  if (!version) throw new HrError(404, "找不到獎金版本。 ");
  if (version.voidedAt !== null) throw new HrError(409, "這個獎金版本已經解除。 ");
  if (!version.active) throw new HrError(409, "這個獎金已停用，不能解除版本。 ");
  const openVersions = await db.select({ id: hrBonusPolicyVersions.id, versionNumber: hrBonusPolicyVersions.versionNumber, validFrom: hrBonusPolicyVersions.validFrom }).from(hrBonusPolicyVersions)
    .where(and(eq(hrBonusPolicyVersions.policyId, version.policyId), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`))
    .orderBy(desc(hrBonusPolicyVersions.validFrom), desc(hrBonusPolicyVersions.versionNumber));
  if (openVersions[0]?.id !== policyVersionId) throw new HrError(409, "只能解除最新的獎金版本；請先依序解除較新的版本。 ");
  const previous = openVersions[1];
  if (!previous) throw new HrError(409, "這是第一個版本，沒有可以回到的上一版；整個獎金設錯請改用刪除。 ");
  await writeHrMutation(db, [
    sql`UPDATE hr_bonus_policy_versions SET voided_at=CURRENT_TIMESTAMP, voided_by=${actor.id}
      WHERE id=${policyVersionId} AND voided_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM hr_bonus_policy_versions AS newer
          WHERE newer.policy_id=${version.policyId} AND newer.voided_at IS NULL
            AND (newer.valid_from > ${version.validFrom} OR (newer.valid_from = ${version.validFrom} AND newer.version_number > ${version.versionNumber})))
      RETURNING id`,
    // 上一版當初是被這一版的生效日關起來的，還原成它被關之前的迄日（最新版一定是 NULL）。
    sql`UPDATE hr_bonus_policy_versions SET valid_to=${version.validTo}
      WHERE id=${previous.id} AND valid_to=${version.validFrom} RETURNING id`,
    // 成員還原成被這一版關起來之前的原值；來源是關它的時候留下的 superseded_*，不是推算的。
    sql`UPDATE hr_bonus_policy_members SET valid_to=superseded_valid_to, superseded_valid_to=NULL, superseded_by_version_id=NULL
      WHERE superseded_by_version_id=${policyVersionId} RETURNING id`,
  ], policyVersionId, actor, "bonus_policy_version_voided", "獎金版本已被其他人變更，請重新整理。 ", { allowEmptyMutationIndexes: new Set([1, 2]) });
  return { policyId: version.policyId, policyVersionId, previousPolicyVersionId: previous.id, status: "voided" as const };
}

export async function listHrBonusAssignments(db: Database) {
  const rows = await db.select({
    assignmentId: sql<string>`${hrBonusPolicyMembers.id}`.as("bonus_assignment_id"),
    assignmentEmploymentId: sql<string>`${hrBonusPolicyMembers.employmentId}`.as("bonus_assignment_employment_id"),
    validFrom: sql<string>`${hrBonusPolicyMembers.validFrom}`.as("bonus_assignment_valid_from"),
    validTo: sql<string | null>`${hrBonusPolicyMembers.validTo}`.as("bonus_assignment_valid_to"),
    weightUnits: sql<number>`${hrBonusPolicyMembers.weightUnits}`.as("bonus_assignment_weight"),
    policyVersionId: sql<string>`${hrBonusPolicyVersions.id}`.as("bonus_assignment_policy_version_id"),
    policyName: sql<string>`${hrBonusPolicies.name}`.as("bonus_assignment_policy_name"),
    bonusKind: sql<HrBonusKind>`${hrBonusPolicyVersions.bonusKind}`.as("bonus_assignment_kind"),
    performancePeriod: sql<HrBonusPerformancePeriod>`${hrBonusPolicyVersions.performancePeriod}`.as("bonus_assignment_period"),
    employeeUserId: sql<string>`${hrEmployments.employeeUserId}`.as("bonus_assignment_employee_user_id"),
    employeeNumber: sql<string>`${hrEmployments.employeeNumber}`.as("bonus_assignment_employee_number"),
    employeeName: displayName,
    employmentStatus: sql<"active" | "inactive">`CASE WHEN ${hrEmployments.archivedAt} IS NULL THEN 'active' ELSE 'inactive' END`.as("bonus_assignment_employment_status"),
  }).from(hrBonusPolicyMembers)
    .innerJoin(hrBonusPolicyVersions, eq(hrBonusPolicyVersions.id, hrBonusPolicyMembers.policyVersionId))
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrBonusPolicyMembers.employmentId))
    .innerJoin(users, eq(users.id, hrEmployments.employeeUserId))
    .where(sql`${hrBonusPolicyVersions.voidedAt} IS NULL`)
    .orderBy(desc(hrBonusPolicyMembers.createdAt));
  return rows.map((row) => ({
    assignment: { id: row.assignmentId, employmentId: row.assignmentEmploymentId, validFrom: row.validFrom, validTo: row.validTo, weightUnits: row.weightUnits },
    policyVersionId: row.policyVersionId, policyName: row.policyName, bonusKind: normalizeBonusKind(row.bonusKind), performancePeriod: row.performancePeriod,
    employeeUserId: row.employeeUserId, employeeNumber: row.employeeNumber, employeeName: row.employeeName, employmentStatus: row.employmentStatus,
  }));
}

export async function assignHrBonusPolicyMember(db: Database, input: AssignHrBonusPolicyInput, actor: HrActor) {
  if (!isDateOnly(input.validFrom) || (input.validTo !== null && input.validTo !== undefined && !isDateOnly(input.validTo))) throw new HrError(400, "獎金生效期間必須是有效日期。 ");
  if (input.validTo !== null && input.validTo !== undefined && input.validTo <= input.validFrom) throw new HrError(400, "獎金結束日必須晚於生效日。 ");
  const weightUnits = input.weightUnits ?? 1;
  if (!Number.isSafeInteger(weightUnits) || weightUnits <= 0) throw new HrError(400, "權重必須是正整數。 ");
  const [employment] = await db.select({ id: hrEmployments.id }).from(hrEmployments)
    .where(and(eq(hrEmployments.employeeUserId, input.employeeUserId), sql`${hrEmployments.archivedAt} IS NULL`)).limit(1);
  if (!employment) throw new HrError(404, "找不到目前有效的員工紀錄。 ");
  const [policy] = await db.select({ id: hrBonusPolicyVersions.id, policyId: hrBonusPolicyVersions.policyId, versionValidFrom: hrBonusPolicyVersions.validFrom, versionValidTo: hrBonusPolicyVersions.validTo, voidedAt: hrBonusPolicyVersions.voidedAt, active: hrBonusPolicies.active }).from(hrBonusPolicyVersions)
    .innerJoin(hrBonusPolicies, eq(hrBonusPolicies.id, hrBonusPolicyVersions.policyId))
    .where(eq(hrBonusPolicyVersions.id, input.policyVersionId)).limit(1);
  if (!policy) throw new HrError(404, "找不到獎金。 ");
  if (!policy.active) throw new HrError(409, "這個獎金已停用，不能再套用。 ");
  if (policy.voidedAt !== null) throw new HrError(409, "這個獎金版本已解除，請套用到目前生效的版本。 ");
  if (input.validFrom < policy.versionValidFrom || (policy.versionValidTo !== null && input.validFrom >= policy.versionValidTo)) throw new HrError(400, "員工套用生效日不在 獎金有效期間內。 ");
  if (input.validTo !== null && input.validTo !== undefined && policy.versionValidTo !== null && input.validTo > policy.versionValidTo) throw new HrError(400, "員工套用結束日不可超過 獎金有效期間。 ");
  const assignmentEnd = input.validTo ?? "9999-12-31";
  const [duplicate] = await db.select({ id: hrBonusPolicyMembers.id }).from(hrBonusPolicyMembers)
    .innerJoin(hrBonusPolicyVersions, eq(hrBonusPolicyVersions.id, hrBonusPolicyMembers.policyVersionId))
    // 已解除版本的成員還留在資料庫，但它們不算數；不排除的話解除回上一版之後就再也套用不了同一個人。
    .where(and(eq(hrBonusPolicyVersions.policyId, policy.policyId), sql`${hrBonusPolicyVersions.voidedAt} IS NULL`, eq(hrBonusPolicyMembers.employmentId, employment.id), sql`${hrBonusPolicyMembers.validFrom} < ${assignmentEnd}`, sql`(${hrBonusPolicyMembers.validTo} IS NULL OR ${hrBonusPolicyMembers.validTo} > ${input.validFrom})`))
    .limit(1);
  if (duplicate) throw new HrError(409, "該員工已套用這個獎金，不能重複套用重疊期間。 ");
  const assignmentId = crypto.randomUUID();
  try {
    await writeHrMutation(db, sql`INSERT INTO hr_bonus_policy_members
      (id, policy_version_id, employment_id, valid_from, valid_to, weight_units, created_by)
      SELECT ${assignmentId}, ${input.policyVersionId}, ${employment.id}, ${input.validFrom}, ${input.validTo ?? null}, ${weightUnits}, ${actor.id}
      WHERE NOT EXISTS (
        SELECT 1 FROM hr_bonus_policy_members AS existing_member
        INNER JOIN hr_bonus_policy_versions AS existing_version ON existing_version.id = existing_member.policy_version_id
        WHERE existing_version.policy_id = ${policy.policyId}
          AND existing_version.voided_at IS NULL
          AND existing_member.employment_id = ${employment.id}
          AND existing_member.valid_from < ${assignmentEnd}
          AND (existing_member.valid_to IS NULL OR existing_member.valid_to > ${input.validFrom})
      ) RETURNING id`, assignmentId, actor, "bonus_policy_assigned", "該員工已套用這個獎金，不能重複套用重疊期間。 ");
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) throw new HrError(409, "該員工已套用這個獎金，不能重複套用相同生效日。 ");
    throw error;
  }
  return { id: assignmentId, employmentId: employment.id };
}

export async function listHrPayrollRuns(db: Database) {
  // D1/SQLite 對 join 後同名欄位的巢狀映射不可靠；明確別名才能避免期間 status 蓋掉批次 status。
  const rows = await db.select({
    runId: hrPayrollRuns.id,
    payrollPeriodId: hrPayrollRuns.payrollPeriodId,
    versionNumber: hrPayrollRuns.versionNumber,
    requestId: hrPayrollRuns.requestId,
    calculationInputJson: hrPayrollRuns.calculationInputJson,
    inputRevision: hrPayrollRuns.inputRevision,
    payDate: hrPayrollRuns.payDate,
    engineVersion: hrPayrollRuns.engineVersion,
    runStatus: hrPayrollRuns.status,
    expectedCount: hrPayrollRuns.expectedCount,
    completedCount: hrPayrollRuns.completedCount,
    approvedBy: hrPayrollRuns.approvedBy,
    createdBy: hrPayrollRuns.createdBy,
    createdAt: hrPayrollRuns.createdAt,
    updatedAt: hrPayrollRuns.updatedAt,
    withdrawalReason: hrPayrollWithdrawals.reason,
    withdrawalBy: hrPayrollWithdrawals.withdrawnBy,
    withdrawalAt: hrPayrollWithdrawals.withdrawnAt,
    periodKey: hrPayrollPeriods.periodKey,
    periodStatus: hrPayrollPeriods.status,
  }).from(hrPayrollRuns)
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .leftJoin(hrPayrollWithdrawals, eq(hrPayrollWithdrawals.payrollRunId, hrPayrollRuns.id))
    .orderBy(desc(hrPayrollRuns.createdAt));
  const legacyRunRows = rows.filter((row) => {
    const input = parsePayrollCalculationInput(row.calculationInputJson);
    return typeof input.runName !== "string" || !input.runName.trim();
  });
  const legacyEmployeeNames = new Map<string, string>();
  if (legacyRunRows.length) {
    const accountNames = await db.select({ userId: users.id, employeeName: displayName }).from(users)
      .leftJoin(hrEmployments, eq(hrEmployments.employeeUserId, users.id))
      .orderBy(sql`${hrEmployments.archivedAt} IS NULL DESC`, desc(hrEmployments.updatedAt));
    for (const row of accountNames) if (!legacyEmployeeNames.has(row.userId)) legacyEmployeeNames.set(row.userId, row.employeeName);
  }
  const legacyWorkerNames = legacyRunRows.length
    ? new Map((await db.select({ workerId: hrEmployments.id, workerName: hrEmployments.legalName }).from(hrEmployments).where(eq(hrEmployments.personKind, "worker"))).map((row) => [row.workerId, row.workerName]))
    : new Map<string, string>();
  return rows.map((row) => {
    const input = parsePayrollCalculationInput(row.calculationInputJson);
    const employeeNames = (payrollEmployeeUserIdsFromInput(input) ?? []).map((userId) => legacyEmployeeNames.get(userId) ?? "").filter(Boolean);
    const workerNames = (payrollWorkerIdsFromInput(input) ?? []).map((workerId) => legacyWorkerNames.get(workerId) ?? "").filter(Boolean);
    return {
      run: {
        id: row.runId,
        runName: payrollRunNameFromInput(row.calculationInputJson, [...employeeNames, ...workerNames]),
        payrollPeriodId: row.payrollPeriodId,
        versionNumber: row.versionNumber,
        requestId: row.requestId,
        inputRevision: row.inputRevision,
        payDate: row.payDate,
        engineVersion: row.engineVersion,
        status: row.runStatus,
        expectedCount: row.expectedCount,
        completedCount: row.completedCount,
        approvedBy: row.approvedBy,
        createdBy: row.createdBy,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        withdrawal: row.withdrawalAt ? { reason: row.withdrawalReason!, withdrawnBy: row.withdrawalBy!, withdrawnAt: row.withdrawalAt } : null,
      },
      periodKey: row.periodKey,
      periodStatus: row.periodStatus,
    };
  });
}

export async function listHrPayrollRecords(db: Database, input: HrPayrollRecordListQuery) {
  const conditions: SQL[] = [];
  const search = input.search.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(sql`(personName LIKE ${pattern} OR personNumber LIKE ${pattern})`);
  }
  if (input.periodKey !== "all") conditions.push(sql`periodKey = ${input.periodKey}`);
  if (input.status !== "all") conditions.push(sql`recordStatus = ${input.status}`);
  if (input.personKind !== "all") conditions.push(sql`personKind = ${input.personKind}`);
  if (input.payBasis !== "all") conditions.push(sql`payBasis = ${input.payBasis}`);
  const filter = conditions.length ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;
  const source = sql`
    SELECT
      'employee' AS personKind,
      payslip.employment_id AS personId,
      payslip.employment_id AS recordId,
      payslip.employee_number AS personNumber,
      payslip.employee_name AS personName,
      json_extract(base_line.explanation_json, '$.payBasis') AS payBasis,
      payroll_run.id AS runId,
      payroll_run.calculation_input_json AS runNameInput,
      (SELECT count(*) FROM hr_payslips AS prior_payslip
        INNER JOIN hr_payroll_runs AS prior_run ON prior_run.id=prior_payslip.payroll_run_id
        INNER JOIN hr_payroll_periods AS prior_period ON prior_period.id=prior_run.payroll_period_id
        WHERE prior_payslip.employment_id=payslip.employment_id AND prior_period.period_key=payroll_period.period_key
          AND prior_run.version_number <= payroll_run.version_number) AS versionNumber,
      payroll_period.period_key AS periodKey,
      payroll_run.pay_date AS payDate,
      CASE WHEN employee_withdrawal.payroll_run_id IS NOT NULL THEN 'withdrawn' WHEN payroll_run.status = 'closed' OR closed_employee.employment_id IS NOT NULL THEN 'closed' ELSE 'unsettled' END AS recordStatus,
      employee_withdrawal.reason AS withdrawalReason,
      employee_withdrawal.withdrawn_by AS withdrawnBy,
      employee_withdrawal.withdrawn_at AS withdrawnAt,
      payslip.earning_minor + coalesce((SELECT sum(item.amount_minor) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='employee' AND item.employment_id=payslip.employment_id AND item.direction='earning'), 0) AS earningMinor,
      payslip.deduction_minor + coalesce((SELECT sum(item.amount_minor) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='employee' AND item.employment_id=payslip.employment_id AND item.direction='deduction'), 0) AS deductionMinor,
      payslip.net_minor + coalesce((SELECT sum(CASE WHEN item.direction='earning' THEN item.amount_minor ELSE -item.amount_minor END) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='employee' AND item.employment_id=payslip.employment_id), 0) AS netMinor,
      payroll_run.created_at AS createdAt,
      CASE WHEN payroll_run.status = 'closed' OR closed_employee.employment_id IS NOT NULL THEN coalesce(closed_employee.closed_at, payroll_run.updated_at) ELSE NULL END AS closedAt
    FROM hr_payslips AS payslip
    INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id = payslip.payroll_run_id
    INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id = payroll_run.payroll_period_id
    LEFT JOIN hr_payslip_lines AS base_line ON base_line.payslip_id = payslip.id AND base_line.line_key = 'base_salary'
    LEFT JOIN hr_payroll_closed_employees AS closed_employee ON closed_employee.period_key = payroll_period.period_key AND closed_employee.employment_id = payslip.employment_id AND closed_employee.payroll_run_id = payroll_run.id
    LEFT JOIN hr_payroll_record_withdrawals AS employee_withdrawal ON employee_withdrawal.payroll_run_id=payroll_run.id AND employee_withdrawal.person_kind='employee' AND employee_withdrawal.person_id=payslip.employment_id
    UNION ALL
    SELECT
      'worker' AS personKind,
      worker_result.worker_id AS personId,
      worker_result.worker_id AS recordId,
      NULL AS personNumber,
      worker_result.worker_name AS personName,
      worker_result.pay_basis AS payBasis,
      payroll_run.id AS runId,
      payroll_run.calculation_input_json AS runNameInput,
      (SELECT count(*) FROM hr_payroll_worker_results AS prior_worker
        INNER JOIN hr_payroll_runs AS prior_run ON prior_run.id=prior_worker.payroll_run_id
        INNER JOIN hr_payroll_periods AS prior_period ON prior_period.id=prior_run.payroll_period_id
        WHERE prior_worker.worker_id=worker_result.worker_id AND prior_period.period_key=payroll_period.period_key
          AND prior_run.version_number <= payroll_run.version_number) AS versionNumber,
      payroll_period.period_key AS periodKey,
      payroll_run.pay_date AS payDate,
      CASE WHEN worker_withdrawal.payroll_run_id IS NOT NULL THEN 'withdrawn' WHEN payroll_run.status = 'closed' OR closed_worker.worker_id IS NOT NULL THEN 'closed' ELSE 'unsettled' END AS recordStatus,
      worker_withdrawal.reason AS withdrawalReason,
      worker_withdrawal.withdrawn_by AS withdrawnBy,
      worker_withdrawal.withdrawn_at AS withdrawnAt,
      coalesce((SELECT sum(CASE WHEN json_extract(worker_line.value, '$.direction')='earning' THEN json_extract(worker_line.value, '$.amountMinor') ELSE 0 END) FROM json_each(worker_result.payroll_lines_json) AS worker_line), worker_result.amount_minor)
        + coalesce((SELECT sum(item.amount_minor) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='worker' AND item.worker_id=worker_result.worker_id AND item.direction='earning'), 0) AS earningMinor,
      coalesce((SELECT sum(CASE WHEN json_extract(worker_line.value, '$.direction')='deduction' THEN json_extract(worker_line.value, '$.amountMinor') ELSE 0 END) FROM json_each(worker_result.payroll_lines_json) AS worker_line), 0)
        + coalesce((SELECT sum(item.amount_minor) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='worker' AND item.worker_id=worker_result.worker_id AND item.direction='deduction'), 0) AS deductionMinor,
      coalesce((SELECT sum(CASE WHEN json_extract(worker_line.value, '$.direction')='earning' THEN json_extract(worker_line.value, '$.amountMinor') ELSE -json_extract(worker_line.value, '$.amountMinor') END) FROM json_each(worker_result.payroll_lines_json) AS worker_line), worker_result.amount_minor)
        + coalesce((SELECT sum(CASE WHEN item.direction='earning' THEN item.amount_minor ELSE -item.amount_minor END) FROM hr_payroll_record_items AS item WHERE item.payroll_run_id=payroll_run.id AND item.person_kind='worker' AND item.worker_id=worker_result.worker_id), 0) AS netMinor,
      payroll_run.created_at AS createdAt,
      CASE WHEN payroll_run.status = 'closed' OR closed_worker.worker_id IS NOT NULL THEN coalesce(closed_worker.closed_at, payroll_run.updated_at) ELSE NULL END AS closedAt
    FROM hr_payroll_worker_results AS worker_result
    INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id = worker_result.payroll_run_id
    INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id = payroll_run.payroll_period_id
    LEFT JOIN hr_payroll_closed_workers AS closed_worker ON closed_worker.period_key = payroll_period.period_key AND closed_worker.worker_id = worker_result.worker_id AND closed_worker.payroll_run_id = payroll_run.id
    LEFT JOIN hr_payroll_record_withdrawals AS worker_withdrawal ON worker_withdrawal.payroll_run_id=payroll_run.id AND worker_withdrawal.person_kind='worker' AND worker_withdrawal.person_id=worker_result.worker_id
  `;
  const from = sql`FROM (${source}) AS payroll_records`;
  const [rows, [countRow]] = await Promise.all([
    db.all<HrPayrollRecordRow>(sql`
      SELECT personKind, personId, recordId, personNumber, personName, payBasis, runId, runNameInput, versionNumber, periodKey, payDate, recordStatus,
        earningMinor, deductionMinor, netMinor, createdAt, closedAt, withdrawalReason, withdrawnBy, withdrawnAt
      ${from}
      ${filter}
      ORDER BY periodKey DESC, createdAt DESC, personName ASC, recordId ASC
      LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}
    `),
    db.all<{ total: number; unsettled: number; closed: number; withdrawn: number }>(sql`
      SELECT count(*) AS total,
        sum(CASE WHEN recordStatus = 'unsettled' THEN 1 ELSE 0 END) AS unsettled,
        sum(CASE WHEN recordStatus = 'closed' THEN 1 ELSE 0 END) AS closed,
        sum(CASE WHEN recordStatus = 'withdrawn' THEN 1 ELSE 0 END) AS withdrawn
      ${from}
      ${filter}
    `),
  ]);
  const total = Number(countRow?.total ?? 0);
  const counts: HrPayrollRecordCounts = {
    total,
    unsettled: Number(countRow?.unsettled ?? 0),
    closed: Number(countRow?.closed ?? 0),
    withdrawn: Number(countRow?.withdrawn ?? 0),
  };
  return {
    records: rows.map((row) => ({
      recordId: row.recordId,
      personKind: row.personKind,
      personId: row.personId,
      personNumber: row.personNumber,
      personName: row.personName,
      payBasis: row.payBasis === "monthly" || row.payBasis === "daily" || row.payBasis === "hourly" || row.payBasis === "mixed" ? row.payBasis : null,
      runId: row.runId,
      runName: payrollRunNameFromInput(row.runNameInput, [row.personName]),
      versionNumber: row.versionNumber,
      periodKey: row.periodKey,
      payDate: row.payDate,
      status: row.recordStatus,
      earningMinor: row.earningMinor,
      deductionMinor: row.deductionMinor,
      netMinor: row.netMinor,
      createdAt: row.createdAt,
      closedAt: row.closedAt,
      withdrawal: row.withdrawnAt ? { reason: row.withdrawalReason!, withdrawnBy: row.withdrawnBy!, withdrawnAt: row.withdrawnAt } : null,
    } satisfies HrPayrollRecord)),
    total,
    page: input.page,
    pageSize: input.pageSize,
    hasMore: input.page * input.pageSize < total,
    counts,
  };
}

async function findPayrollRecordRun(db: Database, input: HrPayrollRecordReference) {
  const rows = input.personKind === "employee"
    ? await db.all<{ runId: string; periodKey: string; periodStatus: string; runStatus: string; employmentId: string }>(sql`
      SELECT payroll_run.id AS runId, payroll_period.period_key AS periodKey, payroll_period.status AS periodStatus,
        payroll_run.status AS runStatus, payslip.employment_id AS employmentId
      FROM hr_payslips AS payslip
      INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id=payslip.payroll_run_id
      INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id=payroll_run.payroll_period_id
      WHERE payroll_run.id=${input.runId} AND payslip.employment_id=${input.personId}
    `)
    : await db.all<{ runId: string; periodKey: string; periodStatus: string; runStatus: string; workerId: string }>(sql`
      SELECT payroll_run.id AS runId, payroll_period.period_key AS periodKey, payroll_period.status AS periodStatus,
        payroll_run.status AS runStatus, worker_result.worker_id AS workerId
      FROM hr_payroll_worker_results AS worker_result
      INNER JOIN hr_payroll_runs AS payroll_run ON payroll_run.id=worker_result.payroll_run_id
      INNER JOIN hr_payroll_periods AS payroll_period ON payroll_period.id=payroll_run.payroll_period_id
      WHERE payroll_run.id=${input.runId} AND worker_result.worker_id=${input.personId}
    `);
  const row = rows[0];
  if (!row) throw new HrError(404, "找不到薪資發放紀錄。 ");
  return row;
}

async function payrollRunHasClosedClaims(db: Database, runId: string) {
  const [claims] = await db.all<{ count: number }>(sql`SELECT
    (SELECT count(*) FROM hr_payroll_closed_employees AS claim WHERE claim.payroll_run_id=${runId}) +
    (SELECT count(*) FROM hr_payroll_closed_workers AS claim WHERE claim.payroll_run_id=${runId}) AS count`);
  return Number(claims?.count ?? 0) > 0;
}

/** 同一期別同一人若已由其他批次確定發放，舊批次不能靠空 conflict mutation 被關閉。 */
async function payrollRunHasClosedClaimsInOtherRuns(db: Database, runId: string) {
  const [claims] = await db.all<{ count: number }>(sql`SELECT
    (SELECT count(*)
       FROM hr_payslips AS payslip
       INNER JOIN hr_payroll_runs AS run ON run.id=payslip.payroll_run_id
       INNER JOIN hr_payroll_periods AS period ON period.id=run.payroll_period_id
       INNER JOIN hr_payroll_closed_employees AS claim
         ON claim.period_key=period.period_key AND claim.employment_id=payslip.employment_id
      WHERE payslip.payroll_run_id=${runId} AND claim.payroll_run_id <> ${runId}) +
    (SELECT count(*)
       FROM hr_payroll_worker_results AS worker_result
       INNER JOIN hr_payroll_runs AS run ON run.id=worker_result.payroll_run_id
       INNER JOIN hr_payroll_periods AS period ON period.id=run.payroll_period_id
       INNER JOIN hr_payroll_closed_workers AS claim
         ON claim.period_key=period.period_key AND claim.worker_id=worker_result.worker_id
      WHERE worker_result.payroll_run_id=${runId} AND claim.payroll_run_id <> ${runId}) AS count`);
  return Number(claims?.count ?? 0) > 0;
}

async function payrollRunHasAnyClaims(db: Database, runId: string) {
  const [claims] = await db.all<{ count: number }>(sql`SELECT
    (SELECT count(*) FROM hr_payroll_closed_employees WHERE payroll_run_id=${runId}) +
    (SELECT count(*) FROM hr_payroll_closed_workers WHERE payroll_run_id=${runId}) AS count`);
  return Number(claims?.count ?? 0) > 0;
}

async function payrollRecordIsClosed(db: Database, input: HrPayrollRecordReference, periodKey: string) {
  if (input.personKind === "employee") {
    const [claim] = await db.all<{ closedAt: string }>(sql`SELECT claim.closed_at AS closedAt
      FROM hr_payroll_closed_employees AS claim
      WHERE claim.period_key=${periodKey} AND claim.employment_id=${input.personId} AND claim.payroll_run_id=${input.runId}
      LIMIT 1`);
    return claim?.closedAt ?? null;
  }
  const [claim] = await db.all<{ closedAt: string }>(sql`SELECT claim.closed_at AS closedAt
    FROM hr_payroll_closed_workers AS claim
    WHERE claim.period_key=${periodKey} AND claim.worker_id=${input.personId} AND claim.payroll_run_id=${input.runId}
    LIMIT 1`);
  return claim?.closedAt ?? null;
}

/**
 * 舊版資料沒有搬進薪資單明細快照，必須在讀取歷史紀錄時補回；新試算則只會從 hr_payslip_lines 讀取。
 */
export async function listHrPayrollRecordItems(db: Database, input: HrPayrollRecordReference): Promise<HrPayrollRecordItemView[]> {
  const rows = await db.select({
    id: hrPayrollRecordItems.id,
    personKind: hrPayrollRecordItems.personKind,
    employmentId: hrPayrollRecordItems.employmentId,
    workerId: hrPayrollRecordItems.workerId,
    itemName: hrPayrollRecordItems.itemName,
    direction: hrPayrollRecordItems.direction,
    amountMinor: hrPayrollRecordItems.amountMinor,
    reason: hrPayrollRecordItems.reason,
    createdAt: hrPayrollRecordItems.createdAt,
  }).from(hrPayrollRecordItems).where(and(
    eq(hrPayrollRecordItems.payrollRunId, input.runId),
    eq(hrPayrollRecordItems.personKind, input.personKind),
    input.personKind === "employee" ? eq(hrPayrollRecordItems.employmentId, input.personId) : eq(hrPayrollRecordItems.workerId, input.personId),
  )).orderBy(asc(hrPayrollRecordItems.createdAt), asc(hrPayrollRecordItems.id));
  return rows.map((row) => ({
    id: row.id,
    personKind: row.personKind,
    personId: row.personKind === "employee" ? row.employmentId! : row.workerId!,
    itemName: row.itemName,
    direction: row.direction,
    amountMinor: row.amountMinor,
    reason: row.reason,
    createdAt: row.createdAt,
  }));
}

async function payrollRecordVersionNumber(db: Database, reference: HrPayrollRecordReference, periodKey: string, batchVersion: number) {
  const table = reference.personKind === "employee" ? "hr_payslips" : "hr_payroll_worker_results";
  const personColumn = reference.personKind === "employee" ? "employment_id" : "worker_id";
  const rows = await db.all<{ versionNumber: number }>(sql`SELECT count(*) AS versionNumber
    FROM ${sql.raw(table)} AS person_result
    INNER JOIN hr_payroll_runs AS version_run ON version_run.id=person_result.payroll_run_id
    INNER JOIN hr_payroll_periods AS version_period ON version_period.id=version_run.payroll_period_id
    WHERE person_result.${sql.raw(personColumn)}=${reference.personId}
      AND version_period.period_key=${periodKey} AND version_run.version_number <= ${batchVersion}`);
  return Number(rows[0]?.versionNumber ?? 1);
}

export async function getHrPayrollRecordDetail(db: Database, input: HrPayrollRecordReference): Promise<HrPayrollRecordDetail> {
  const result = await getPayrollRunResult(db, input.runId);
  const employee = input.personKind === "employee" ? result.employees.find((item) => item.employmentId === input.personId) ?? null : null;
  const worker = input.personKind === "worker" ? result.workers.find((item) => item.workerId === input.personId) ?? null : null;
  if (!employee && !worker) throw new HrError(404, "找不到薪資發放紀錄。 ");
  const [run] = await db.select({ versionNumber: hrPayrollRuns.versionNumber, createdAt: hrPayrollRuns.createdAt, updatedAt: hrPayrollRuns.updatedAt, status: hrPayrollRuns.status }).from(hrPayrollRuns).where(eq(hrPayrollRuns.id, input.runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算。 ");
  const [recordWithdrawal] = await db.select({ reason: hrPayrollRecordWithdrawals.reason, withdrawnBy: hrPayrollRecordWithdrawals.withdrawnBy, withdrawnAt: hrPayrollRecordWithdrawals.withdrawnAt }).from(hrPayrollRecordWithdrawals).where(and(eq(hrPayrollRecordWithdrawals.payrollRunId, input.runId), eq(hrPayrollRecordWithdrawals.personKind, input.personKind), eq(hrPayrollRecordWithdrawals.personId, input.personId))).limit(1);
  const personVersionNumber = await payrollRecordVersionNumber(db, input, result.periodKey, run.versionNumber);
  const closedAt = await payrollRecordIsClosed(db, input, result.periodKey);
  const canDelete = run.status !== "closed" && !recordWithdrawal && !closedAt;
  const items = await listHrPayrollRecordItems(db, input);
  const earningItems = items.filter((item) => item.direction === "earning").reduce((sum, item) => sum + item.amountMinor, 0);
  const deductionItems = items.filter((item) => item.direction === "deduction").reduce((sum, item) => sum + item.amountMinor, 0);
  const workerEarningMinor = worker?.lines.length ? worker.lines.filter((line) => line.direction === "earning").reduce((sum, line) => sum + line.amountMinor, 0) : worker?.amountMinor ?? 0;
  const workerDeductionMinor = worker?.lines.reduce((sum, line) => sum + (line.direction === "deduction" ? line.amountMinor : 0), 0) ?? 0;
  const status: HrPayrollRecord["status"] = recordWithdrawal ? "withdrawn" : run.status === "closed" || closedAt ? "closed" : "unsettled";
  const record: HrPayrollRecord = {
    recordId: input.personId,
    personKind: input.personKind,
    personId: input.personId,
    personNumber: employee?.employeeNumber ?? null,
    personName: employee?.employeeName ?? worker?.workerName ?? "",
    payBasis: employee?.lines.find((line) => line.lineKey === "base_salary")?.explanation.payBasis === "monthly" || employee?.lines.find((line) => line.lineKey === "base_salary")?.explanation.payBasis === "daily" || employee?.lines.find((line) => line.lineKey === "base_salary")?.explanation.payBasis === "hourly" || employee?.lines.find((line) => line.lineKey === "base_salary")?.explanation.payBasis === "mixed" ? employee.lines.find((line) => line.lineKey === "base_salary")!.explanation.payBasis as "monthly" | "daily" | "hourly" | "mixed" : worker?.payBasis ?? null,
    runId: input.runId,
    runName: result.runName,
    versionNumber: personVersionNumber,
    periodKey: result.periodKey,
    payDate: result.payDate,
    status,
    withdrawal: recordWithdrawal ? { reason: recordWithdrawal.reason, withdrawnBy: recordWithdrawal.withdrawnBy, withdrawnAt: recordWithdrawal.withdrawnAt } : null,
    earningMinor: (employee?.earningMinor ?? workerEarningMinor) + earningItems,
    deductionMinor: (employee?.deductionMinor ?? workerDeductionMinor) + deductionItems,
    netMinor: (employee?.netMinor ?? workerEarningMinor - workerDeductionMinor) + earningItems - deductionItems,
    createdAt: run.createdAt,
    closedAt: status === "withdrawn" ? null : closedAt ?? (run.status === "closed" ? run.updatedAt : null),
  };
  return { record, run: { runId: result.runId, runName: result.runName, periodKey: result.periodKey, payDate: result.payDate, engineVersion: result.engineVersion, warnings: result.warnings, withdrawal: result.withdrawal, canDelete }, employee, worker, items };
}

export async function deleteHrPayrollRecord(db: Database, reference: HrPayrollRecordReference, actor: HrActor) {
  if (reference.personKind === "employee") await assertHrOffboardingPaymentNotRecorded(db, reference.runId, reference.personId);
  const target = await findPayrollRecordRun(db, reference);
  const withdrawn = await db.select({ personId: hrPayrollRecordWithdrawals.personId, reason: hrPayrollRecordWithdrawals.reason }).from(hrPayrollRecordWithdrawals).where(and(
    eq(hrPayrollRecordWithdrawals.payrollRunId, reference.runId), eq(hrPayrollRecordWithdrawals.personKind, reference.personKind), eq(hrPayrollRecordWithdrawals.personId, reference.personId),
  )).limit(1);
  if (await payrollRecordIsClosed(db, reference, target.periodKey)) throw new HrError(409, "已確定發放的薪資紀錄不可刪除，請撤回後以新版本試算。 ");

  const itemsIdentity = reference.personKind === "employee" ? "employment_id" : "worker_id";
  const payslipSubquery = reference.personKind === "employee" ? sql`SELECT id FROM hr_payslips WHERE payroll_run_id=${reference.runId} AND employment_id=${reference.personId}` : sql`SELECT NULL WHERE 0`;
  const resultDelete = reference.personKind === "employee"
    ? sql`DELETE FROM hr_payslips WHERE payroll_run_id=${reference.runId} AND employment_id=${reference.personId} RETURNING id`
    : sql`DELETE FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId} AND worker_id=${reference.personId} RETURNING id`;
  const mutations: SQL[] = [];
  const allowEmptyMutationIndexes = new Set<number>();
  const optional = (statement: SQL) => { allowEmptyMutationIndexes.add(mutations.length); mutations.push(statement); };
  optional(sql`DELETE FROM hr_payroll_record_items WHERE payroll_run_id=${reference.runId} AND person_kind=${reference.personKind} AND ${sql.raw(itemsIdentity)}=${reference.personId} RETURNING id`);
  if (reference.personKind === "employee") {
    optional(sql`DELETE FROM hr_payslip_lines WHERE payslip_id IN (${payslipSubquery}) RETURNING id`);
    optional(sql`DELETE FROM hr_payslip_compensation_links WHERE payslip_id IN (${payslipSubquery}) RETURNING payslip_id`);
    optional(sql`DELETE FROM hr_payslip_insurance_links WHERE payslip_id IN (${payslipSubquery}) RETURNING payslip_id`);
  }
  mutations.push(resultDelete);
  const deleteIndex = mutations.length - 1;
  if (reference.personKind === "employee") optional(sql`DELETE FROM hr_payroll_run_employees WHERE payroll_run_id=${reference.runId} AND employment_id=${reference.personId} RETURNING payroll_run_id`);
  optional(sql`UPDATE hr_payroll_runs SET expected_count=max(0, expected_count-1), completed_count=max(0, completed_count-1), updated_at=CURRENT_TIMESTAMP WHERE id=${reference.runId} AND status<>'closed' RETURNING id`);
  optional(sql`DELETE FROM hr_payroll_request_sources WHERE payroll_run_id=${reference.runId} AND person_kind=${reference.personKind} AND person_id=${reference.personId} RETURNING id`);
  optional(sql`DELETE FROM hr_payroll_special_workday_sources WHERE payroll_run_id=${reference.runId} AND person_kind=${reference.personKind} AND person_id=${reference.personId} RETURNING id`);
  const withdrawalGuardIndex = mutations.length;
  mutations.push(sql`INSERT INTO hr_mutation_guards (id, ok)
    SELECT ${`payroll-withdrawal-delete:${reference.runId}`}, 1
    WHERE EXISTS (SELECT 1 FROM hr_payroll_withdrawals WHERE payroll_run_id=${reference.runId})
      AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId})
      AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId})
    RETURNING id`);
  allowEmptyMutationIndexes.add(withdrawalGuardIndex);
  optional(sql`DELETE FROM hr_payroll_withdrawals WHERE payroll_run_id=${reference.runId} AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId}) RETURNING payroll_run_id`);
  optional(sql`DELETE FROM hr_payroll_request_source_runs WHERE payroll_run_id=${reference.runId} AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId}) RETURNING payroll_run_id`);
  optional(sql`DELETE FROM hr_payroll_special_workday_source_runs WHERE payroll_run_id=${reference.runId} AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId}) RETURNING payroll_run_id`);
  optional(sql`DELETE FROM hr_payroll_request_sources WHERE payroll_run_id=${reference.runId} AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId}) RETURNING id`);
  optional(sql`DELETE FROM hr_payroll_special_workday_sources WHERE payroll_run_id=${reference.runId} AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId}) RETURNING id`);
  const emptyRunIndex = mutations.length;
  mutations.push(sql`DELETE FROM hr_payroll_runs WHERE id=${reference.runId}
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals WHERE payroll_run_id=${reference.runId})
    AND NOT EXISTS (SELECT 1 FROM hr_payslips WHERE payroll_run_id=${reference.runId})
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results WHERE payroll_run_id=${reference.runId})
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_employees WHERE payroll_run_id=${reference.runId})
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_workers WHERE payroll_run_id=${reference.runId}) RETURNING id`);
  allowEmptyMutationIndexes.add(emptyRunIndex);
  await writeHrMutation(db, mutations, `${reference.runId}:${reference.personKind}:${reference.personId}`, actor, "payroll_record_deleted", "薪資發放紀錄已確定發放或資料已變更，請重新整理。", {
    allowEmptyMutationIndexes: new Set([...allowEmptyMutationIndexes].filter((index) => index !== deleteIndex)),
    activity: { entityLabel: reference.personId, summary: "單筆薪資試算已刪除", payload: { runId: reference.runId, periodKey: target.periodKey, personKind: reference.personKind, personId: reference.personId, withdrawalReason: withdrawn[0]?.reason ?? null } },
  });
  return { ...reference, deleted: true as const };
}

export async function listHrPayrollRecordReferences(db: Database, runId: string): Promise<HrPayrollRecordReference[]> {
  const [employees, workers] = await Promise.all([
    db.select({ personId: hrPayslips.employmentId }).from(hrPayslips).where(eq(hrPayslips.payrollRunId, runId)),
    db.select({ personId: hrPayrollWorkerResults.workerId }).from(hrPayrollWorkerResults).where(eq(hrPayrollWorkerResults.payrollRunId, runId)),
  ]);
  return [...employees.map((row) => ({ runId, personKind: "employee" as const, personId: row.personId })), ...workers.map((row) => ({ runId, personKind: "worker" as const, personId: row.personId }))];
}

export async function approveHrPayrollRecords(db: Database, references: HrPayrollRecordReference[], actor: HrActor) {
  const uniqueReferences = [...new Map(references.map((reference) => [`${reference.runId}:${reference.personKind}:${reference.personId}`, reference])).values()];
  if (!uniqueReferences.length || uniqueReferences.length > 100) throw new HrError(400, "請至少選擇一筆、最多 100 筆薪資發放紀錄。 ");
  const targets = await Promise.all(uniqueReferences.map((reference) => findPayrollRecordRun(db, reference)));
  if (targets.length !== uniqueReferences.length) throw new HrError(404, "找不到薪資發放紀錄。 ");
  for (const reference of uniqueReferences) {
    const [withdrawn] = await db.select({ personId: hrPayrollRecordWithdrawals.personId }).from(hrPayrollRecordWithdrawals).where(and(
      eq(hrPayrollRecordWithdrawals.payrollRunId, reference.runId), eq(hrPayrollRecordWithdrawals.personKind, reference.personKind), eq(hrPayrollRecordWithdrawals.personId, reference.personId),
    )).limit(1);
    if (withdrawn) throw new HrError(409, "已撤回的個人薪資紀錄不能再次確定發放，請建立新版本試算。 ");
  }
  const grouped = new Map<string, { references: HrPayrollRecordReference[]; periodKey: string; periodStatus: string; runStatus: string }>();
  for (const [index, target] of targets.entries()) {
    if (target.periodStatus !== "open" || target.runStatus !== "ready") throw new HrError(409, "只有開放中的尚未結算紀錄可以確定發放。 ");
    if (await payrollRecordIsClosed(db, uniqueReferences[index]!, target.periodKey)) throw new HrError(409, "選取的薪資發放紀錄已有確定發放結果，請重新整理。 ");
    const reference = uniqueReferences[index]!;
    const group = grouped.get(reference.runId) ?? { references: [], periodKey: target.periodKey, periodStatus: target.periodStatus, runStatus: target.runStatus };
    group.references.push(reference);
    grouped.set(reference.runId, group);
  }
  const mutations: SQL[] = [];
  const allowEmptyMutationIndexes = new Set<number>();
  for (const [runId, group] of grouped) {
    const allReferences = await listHrPayrollRecordReferences(db, runId);
    const period = periodFromKey(group.periodKey);
    const employeeIds = allReferences.filter((reference) => reference.personKind === "employee").map((reference) => reference.personId);
    const workerIds = allReferences.filter((reference) => reference.personKind === "worker").map((reference) => reference.personId);
    const [runRow] = await db.select({ sourceSnapshotJson: hrPayrollRuns.sourceSnapshotJson, payrollPeriodId: hrPayrollRuns.payrollPeriodId, expectedCount: hrPayrollRuns.expectedCount, completedCount: hrPayrollRuns.completedCount, calculationInputJson: hrPayrollRuns.calculationInputJson }).from(hrPayrollRuns).where(eq(hrPayrollRuns.id, runId)).limit(1);
    if (!runRow?.sourceSnapshotJson || runRow.sourceSnapshotJson === "{}") throw new HrError(409, "此薪資試算沒有來源快照，請重新試算後再確定發放。 ");
    await assertHrOffboardingsReady(db, employeeIds, period.periodKey);
    const currentSnapshot = await getPayrollSourceSnapshot(db, { period, employmentIds: employeeIds, workerIds });
    const comparableSnapshot = await snapshotBeforeOwnAnnualSettlements(db, runId, currentSnapshot, runRow.sourceSnapshotJson);
    if (!payrollSnapshotsMatch(comparableSnapshot, runRow.sourceSnapshotJson)) throw new HrError(409, "薪資試算來源已變更，請重新試算後再確定發放。 ");
    const annualLeaveSettlements = await listHrAnnualLeaveSettlementCandidates(db, { asOfDate: period.end, periodStart: period.start, employmentIds: group.references.filter((reference) => reference.personKind === "employee").map((reference) => reference.personId) });
    mutations.push(...buildHrAnnualLeaveSettlementMutations(annualLeaveSettlements, actor));
    for (const reference of group.references) {
      if (reference.personKind === "employee") {
        mutations.push(sql`INSERT INTO hr_payroll_closed_employees (period_key, employment_id, payroll_run_id)
          VALUES (${group.periodKey}, ${reference.personId}, ${runId})
          ON CONFLICT (period_key, employment_id) DO UPDATE SET payroll_run_id=excluded.payroll_run_id, closed_at=CURRENT_TIMESTAMP
            WHERE EXISTS (SELECT 1 FROM hr_payroll_withdrawals AS withdrawal WHERE withdrawal.payroll_run_id=hr_payroll_closed_employees.payroll_run_id)
          RETURNING employment_id`);
      } else {
        mutations.push(sql`INSERT INTO hr_payroll_closed_workers (period_key, worker_id, payroll_run_id)
          VALUES (${group.periodKey}, ${reference.personId}, ${runId})
          ON CONFLICT (period_key, worker_id) DO UPDATE SET payroll_run_id=excluded.payroll_run_id, closed_at=CURRENT_TIMESTAMP
            WHERE EXISTS (SELECT 1 FROM hr_payroll_withdrawals AS withdrawal WHERE withdrawal.payroll_run_id=hr_payroll_closed_workers.payroll_run_id)
          RETURNING worker_id`);
      }
    }
    const closeRunIndex = mutations.length;
    mutations.push(sql`UPDATE hr_payroll_runs SET status='closed', approved_by=${actor.id}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${runId} AND status='ready' AND expected_count=completed_count
        AND NOT EXISTS (SELECT 1 FROM hr_payslips AS pending WHERE pending.payroll_run_id=${runId}
          AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_employees AS claim WHERE claim.period_key=${group.periodKey} AND claim.employment_id=pending.employment_id))
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_worker_results AS pending WHERE pending.payroll_run_id=${runId}
          AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_workers AS claim WHERE claim.period_key=${group.periodKey} AND claim.worker_id=pending.worker_id))
      RETURNING id`);
    if (group.references.length < allReferences.length) allowEmptyMutationIndexes.add(closeRunIndex);
  }
  const periods = new Map<string, { periodKey: string; periodId: string }>();
  for (const group of grouped.values()) {
    const [periodRow] = await db.select({ id: hrPayrollPeriods.id }).from(hrPayrollPeriods).where(eq(hrPayrollPeriods.periodKey, group.periodKey)).limit(1);
    if (periodRow) periods.set(group.periodKey, { periodKey: group.periodKey, periodId: periodRow.id });
  }
  for (const { periodKey, periodId } of periods.values()) {
    const period = periodFromKey(periodKey);
    const index = mutations.length;
    mutations.push(sql`UPDATE hr_payroll_periods
      SET status='closed', revision=revision+1, updated_at=CURRENT_TIMESTAMP
      WHERE id=${periodId} AND status='open'
        AND NOT EXISTS (
          SELECT 1 FROM hr_employments AS employment
          INNER JOIN users AS account ON account.id=employment.employee_user_id
          WHERE ((account.status IN ('active', 'invited') AND employment.archived_at IS NULL)
            OR EXISTS (SELECT 1 FROM hr_offboardings d WHERE d.employment_id=employment.id AND d.last_day >= ${period.start}))
            AND coalesce((SELECT service_start_on FROM hr_employment_service_periods WHERE employment_id=employment.id), ${period.start}) < ${period.end}
            AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_employees AS claim WHERE claim.period_key=${periodKey} AND claim.employment_id=employment.id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM hr_schedule_worker_entries AS worker_entry
          INNER JOIN hr_schedule_versions AS worker_schedule ON worker_schedule.id=worker_entry.schedule_version_id
          WHERE worker_schedule.status='published' AND worker_schedule.period_start=${period.start} AND worker_schedule.period_end=${period.end}
            AND worker_schedule.version_number=(SELECT max(latest_worker_schedule.version_number) FROM hr_schedule_versions AS latest_worker_schedule WHERE latest_worker_schedule.period_start=${period.start} AND latest_worker_schedule.period_end=${period.end} AND latest_worker_schedule.status='published')
            AND worker_entry.work_date >= ${period.start} AND worker_entry.work_date < ${period.end}
            AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_workers AS claim WHERE claim.period_key=${periodKey} AND claim.worker_id=worker_entry.worker_id)
        ) RETURNING id`);
    allowEmptyMutationIndexes.add(index);
  }
  await writeHrMutation(db, mutations, uniqueReferences[0]!.runId, actor, "payroll_records_approved", "薪資發放紀錄已結帳、來源已變更或資料已被其他人變更，請重新整理。", { allowEmptyMutationIndexes, activity: { summary: "薪資發放紀錄已確定發放", payload: { records: uniqueReferences } } });
  return { approved: uniqueReferences.length, records: uniqueReferences };
}

export async function listHrPayrollEmployeeHistory(db: Database, employeeUserId: string): Promise<HrPayrollEmployeeHistory[]> {
  const rows = await db.select({
    runId: hrPayrollRuns.id,
    runNameInput: hrPayrollRuns.calculationInputJson,
    periodKey: hrPayrollPeriods.periodKey,
    versionNumber: sql<number>`(SELECT count(*) FROM hr_payslips AS prior_payslip INNER JOIN hr_payroll_runs AS prior_run ON prior_run.id=prior_payslip.payroll_run_id INNER JOIN hr_payroll_periods AS prior_period ON prior_period.id=prior_run.payroll_period_id WHERE prior_payslip.employment_id=${hrPayslips.employmentId} AND prior_period.period_key=${hrPayrollPeriods.periodKey} AND prior_run.version_number <= ${hrPayrollRuns.versionNumber})`,
    payDate: hrPayrollRuns.payDate,
    employmentId: hrPayslips.employmentId,
    employeeNumber: hrPayslips.employeeNumber,
    employeeName: hrPayslips.employeeName,
    earningMinor: hrPayslips.earningMinor,
    deductionMinor: hrPayslips.deductionMinor,
    netMinor: hrPayslips.netMinor,
    closedAt: sql<string>`coalesce(${hrPayrollClosedEmployees.closedAt}, ${hrPayrollRuns.updatedAt})`,
  }).from(hrPayslips)
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrPayslips.employmentId))
    .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayslips.payrollRunId))
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .leftJoin(hrPayrollClosedEmployees, and(
      eq(hrPayrollClosedEmployees.payrollRunId, hrPayrollRuns.id),
      eq(hrPayrollClosedEmployees.employmentId, hrPayslips.employmentId),
    ))
    .where(and(
      eq(hrEmployments.employeeUserId, employeeUserId),
      or(eq(hrPayrollRuns.status, "closed"), sql`EXISTS (SELECT 1 FROM hr_payroll_closed_employees AS claim WHERE claim.payroll_run_id=${hrPayrollRuns.id} AND claim.employment_id=${hrPayslips.employmentId})`),
      sql`NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals AS withdrawn WHERE withdrawn.payroll_run_id=${hrPayrollRuns.id} AND withdrawn.person_kind='employee' AND withdrawn.person_id=${hrPayslips.employmentId})`,
    ))
    .orderBy(desc(hrPayrollPeriods.periodKey), desc(hrPayrollRuns.versionNumber), desc(hrPayrollRuns.createdAt));
  return rows.map((row) => ({
    runId: row.runId,
    runName: payrollRunNameFromInput(row.runNameInput, [row.employeeName]),
    periodKey: row.periodKey,
    versionNumber: row.versionNumber,
    payDate: row.payDate,
    employmentId: row.employmentId,
    employeeNumber: row.employeeNumber,
    employeeName: row.employeeName,
    earningMinor: row.earningMinor,
    deductionMinor: row.deductionMinor,
    netMinor: row.netMinor,
    closedAt: row.closedAt,
  }));
}

function parseWorkerPayrollLines(json: string): HrPayrollLineResult[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed as HrPayrollLineResult[] : [];
  } catch {
    return [];
  }
}

function workerSelfPayrollRows(db: Database, userId: string, target?: { runId: string; employmentId: string }) {
  return db.select({
    runId: hrPayrollRuns.id, runNameInput: hrPayrollRuns.calculationInputJson, periodKey: hrPayrollPeriods.periodKey,
    versionNumber: sql<number>`(SELECT count(*) FROM hr_payroll_worker_results AS prior_worker INNER JOIN hr_payroll_runs AS prior_run ON prior_run.id=prior_worker.payroll_run_id INNER JOIN hr_payroll_periods AS prior_period ON prior_period.id=prior_run.payroll_period_id WHERE prior_worker.worker_id=${hrPayrollWorkerResults.workerId} AND prior_period.period_key=${hrPayrollPeriods.periodKey} AND prior_run.version_number <= ${hrPayrollRuns.versionNumber})`, payDate: hrPayrollRuns.payDate,
    employmentId: hrPayrollWorkerResults.workerId, employeeName: hrPayrollWorkerResults.workerName,
    employeeNumber: hrEmployments.employeeNumber, amountMinor: hrPayrollWorkerResults.amountMinor,
    payrollLinesJson: hrPayrollWorkerResults.payrollLinesJson,
    earningItems: sql<number>`coalesce((SELECT sum(amount_minor) FROM hr_payroll_record_items WHERE payroll_run_id=${hrPayrollRuns.id} AND person_kind='worker' AND worker_id=${hrPayrollWorkerResults.workerId} AND direction='earning'), 0)`,
    deductionItems: sql<number>`coalesce((SELECT sum(amount_minor) FROM hr_payroll_record_items WHERE payroll_run_id=${hrPayrollRuns.id} AND person_kind='worker' AND worker_id=${hrPayrollWorkerResults.workerId} AND direction='deduction'), 0)`,
    closedAt: sql<string>`coalesce((SELECT closed_at FROM hr_payroll_closed_workers WHERE payroll_run_id=${hrPayrollRuns.id} AND worker_id=${hrPayrollWorkerResults.workerId}), ${hrPayrollRuns.updatedAt})`,
  }).from(hrPayrollWorkerResults)
    .innerJoin(hrWorkerAccountLinks, eq(hrWorkerAccountLinks.workerId, hrPayrollWorkerResults.workerId))
    .innerJoin(hrEmployments, eq(hrEmployments.id, hrWorkerAccountLinks.workerId))
    .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayrollWorkerResults.payrollRunId))
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(and(eq(hrWorkerAccountLinks.userId, userId), eq(hrEmployments.personKind, "worker"), sql`${hrEmployments.archivedAt} IS NULL`,
      target ? and(eq(hrPayrollRuns.id, target.runId), eq(hrPayrollWorkerResults.workerId, target.employmentId)) : undefined,
      sql`NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals AS withdrawn WHERE withdrawn.payroll_run_id=${hrPayrollRuns.id} AND withdrawn.person_kind='worker' AND withdrawn.person_id=${hrPayrollWorkerResults.workerId})`,
      or(eq(hrPayrollRuns.status, "closed"), and(eq(hrPayrollRuns.status, "ready"), sql`EXISTS (SELECT 1 FROM hr_payroll_closed_workers WHERE payroll_run_id=${hrPayrollRuns.id} AND worker_id=${hrPayrollWorkerResults.workerId})`))))
    .orderBy(desc(hrPayrollPeriods.periodKey), desc(hrPayrollRuns.versionNumber), desc(hrPayrollRuns.createdAt));
}

function workerSelfPayrollRecord(row: Awaited<ReturnType<typeof workerSelfPayrollRows>>[number]): HrPayrollEmployeeHistory {
  const lines = parseWorkerPayrollLines(row.payrollLinesJson);
  const earningMinor = (lines.length ? lines.filter((line) => line.direction === "earning").reduce((sum, line) => sum + line.amountMinor, 0) : row.amountMinor) + row.earningItems;
  const deductionMinor = lines.filter((line) => line.direction === "deduction").reduce((sum, line) => sum + line.amountMinor, 0) + row.deductionItems;
  return { runId: row.runId, runName: payrollRunNameFromInput(row.runNameInput, [row.employeeName]), periodKey: row.periodKey,
    versionNumber: row.versionNumber, payDate: row.payDate, employmentId: row.employmentId, employeeNumber: row.employeeNumber,
    employeeName: row.employeeName, earningMinor, deductionMinor, netMinor: earningMinor - deductionMinor, closedAt: row.closedAt };
}

export async function listHrPayrollSelfHistory(db: Database, userId: string): Promise<HrPayrollEmployeeHistory[]> {
  const worker = await getHrWorkerAccount(db, userId);
  if (!worker) return listHrPayrollEmployeeHistory(db, userId);
  if (worker.archivedAt !== null) throw new HrError(403, "支援人員已停用。");
  return (await workerSelfPayrollRows(db, userId)).map(workerSelfPayrollRecord);
}

export async function getHrPayrollSelfDetail(db: Database, userId: string, runId: string, employmentId: string) {
  const worker = await getHrWorkerAccount(db, userId);
  if (worker) {
    const [row] = await workerSelfPayrollRows(db, userId, { runId, employmentId });
    if (!row) throw new HrError(404, "找不到已發放的薪資明細。");
    const items = await listHrPayrollRecordItems(db, { runId, personKind: "worker", personId: employmentId });
    const lines = parseWorkerPayrollLines(row.payrollLinesJson);
    return { record: workerSelfPayrollRecord(row), lines: [
      ...(lines.length ? lines : [{ lineKey: "legacy_worker_pay", direction: "earning" as const, amountMinor: row.amountMinor, explanation: { itemName: "歷史薪資金額（未保存項目明細）" } }]),
      ...items.map((item) => ({ lineKey: `legacy_adjustment_${item.id}`, direction: item.direction, amountMinor: item.amountMinor, explanation: { itemName: item.itemName, reason: item.reason } })),
    ] };
  }
  const owned = (await listHrPayrollEmployeeHistory(db, userId)).find((record) => record.runId === runId && record.employmentId === employmentId);
  if (!owned) throw new HrError(404, "找不到已發放的薪資明細。");
  const detail = await getHrPayrollRecordDetail(db, { runId, personKind: "employee", personId: employmentId });
  return { record: owned, lines: [
    ...(detail.employee?.lines ?? []),
    ...detail.items.map((item) => ({ lineKey: `legacy_adjustment_${item.id}`, direction: item.direction, amountMinor: item.amountMinor, explanation: { itemName: item.itemName, reason: item.reason } })),
  ] };
}

/** 未結帳或撤回後尚未再次結帳的試算可以刪除；已結帳薪資單與其明細是歷史文件，不提供物理刪除。 */
export async function deleteHrPayrollRun(db: Database, runId: string, actor: HrActor) {
  await assertHrOffboardingPaymentNotRecorded(db, runId);
  const [run] = await db.select({ id: hrPayrollRuns.id, status: hrPayrollRuns.status, periodKey: hrPayrollPeriods.periodKey, calculationInputJson: hrPayrollRuns.calculationInputJson }).from(hrPayrollRuns)
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(eq(hrPayrollRuns.id, runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算批次。 ");
  const [withdrawal] = await db.select({
    payrollRunId: hrPayrollWithdrawals.payrollRunId,
    reason: hrPayrollWithdrawals.reason,
    withdrawnBy: hrPayrollWithdrawals.withdrawnBy,
    withdrawnAt: hrPayrollWithdrawals.withdrawnAt,
  }).from(hrPayrollWithdrawals).where(eq(hrPayrollWithdrawals.payrollRunId, runId)).limit(1);
  if (run.status === "closed" || await payrollRunHasClosedClaims(db, runId)) throw new HrError(409, "已結帳／確定發放的薪資紀錄不可刪除，請使用薪資加扣項。 ");
  const [recordWithdrawal] = await db.select({ personId: hrPayrollRecordWithdrawals.personId }).from(hrPayrollRecordWithdrawals).where(eq(hrPayrollRecordWithdrawals.payrollRunId, runId)).limit(1);
  if (recordWithdrawal) throw new HrError(409, "含有個人撤回歷史的試算批次不可整批刪除。 ");

  const mutations: SQL[] = [];
  const allowEmptyMutationIndexes = new Set<number>();
  const withdrawalDeleteGuardId = withdrawal ? `payroll-withdrawal-delete:${runId}` : null;
  if (withdrawalDeleteGuardId) {
    mutations.push(sql`INSERT INTO hr_mutation_guards (id, ok) VALUES (${withdrawalDeleteGuardId}, 1) RETURNING id`);
    mutations.push(sql`DELETE FROM hr_payroll_withdrawals WHERE payroll_run_id=${runId} RETURNING payroll_run_id`);
  }
  const addOptionalDelete = (statement: SQL) => {
    allowEmptyMutationIndexes.add(mutations.length);
    mutations.push(statement);
  };
  // 相容舊版單筆加扣項資料；新的薪資加扣項不再寫入這張表。
  addOptionalDelete(sql`DELETE FROM hr_payroll_record_withdrawals WHERE payroll_run_id=${runId} RETURNING person_id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_record_items WHERE payroll_run_id=${runId} RETURNING id`);
  addOptionalDelete(sql`DELETE FROM hr_payslip_lines WHERE payslip_id IN (SELECT id FROM hr_payslips WHERE payroll_run_id=${runId}) RETURNING id`);
  addOptionalDelete(sql`DELETE FROM hr_payslip_compensation_links WHERE payslip_id IN (SELECT id FROM hr_payslips WHERE payroll_run_id=${runId}) RETURNING payslip_id`);
  addOptionalDelete(sql`DELETE FROM hr_payslip_insurance_links WHERE payslip_id IN (SELECT id FROM hr_payslips WHERE payroll_run_id=${runId}) RETURNING payslip_id`);
  addOptionalDelete(sql`DELETE FROM hr_payslips WHERE payroll_run_id=${runId} RETURNING id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_run_employees WHERE payroll_run_id=${runId} RETURNING payroll_run_id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_worker_results WHERE payroll_run_id=${runId} RETURNING id`);
  // 批次刪掉之後，它用過的特殊上班日套用與規則版本就不再有薪資依據，可以刪除或解除。
  // 那張表對批次沒有外鍵，舊版 Worker 刪批次時留下的孤兒列也在這裡一起掃掉。
  addOptionalDelete(sql`DELETE FROM hr_payroll_special_workday_sources WHERE payroll_run_id=${runId}
    OR payroll_run_id NOT IN (SELECT id FROM hr_payroll_runs) RETURNING id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_special_workday_source_runs WHERE payroll_run_id=${runId}
    OR payroll_run_id NOT IN (SELECT id FROM hr_payroll_runs) RETURNING payroll_run_id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_request_sources WHERE payroll_run_id=${runId}
    OR payroll_run_id NOT IN (SELECT id FROM hr_payroll_runs) RETURNING id`);
  addOptionalDelete(sql`DELETE FROM hr_payroll_request_source_runs WHERE payroll_run_id=${runId}
    OR payroll_run_id NOT IN (SELECT id FROM hr_payroll_runs) RETURNING payroll_run_id`);
  mutations.push(sql`DELETE FROM hr_payroll_runs WHERE id=${runId} AND status <> 'closed'
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_employees WHERE payroll_run_id=${runId})
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_workers WHERE payroll_run_id=${runId})
    RETURNING id`);
  await writeHrMutation(db, mutations, runId, actor, "payroll_run_deleted", "薪資試算批次已結帳或已被其他人變更，請重新整理。", {
    allowEmptyMutationIndexes,
    activity: {
      entityLabel: payrollRunNameFromInput(run.calculationInputJson),
      summary: "薪資試算批次已刪除",
      payload: {
        periodKey: run.periodKey,
        withdrawal: withdrawal ? { reason: withdrawal.reason, withdrawnBy: withdrawal.withdrawnBy, withdrawnAt: withdrawal.withdrawnAt } : null,
      },
    },
  });
  return { id: runId, deleted: true as const };
}

export async function closeHrPayrollRun(db: Database, runId: string, actor: HrActor) {
  const [run] = await db.select({ id: hrPayrollRuns.id, payrollPeriodId: hrPayrollRuns.payrollPeriodId, periodKey: hrPayrollPeriods.periodKey, status: hrPayrollRuns.status, sourceSnapshotJson: hrPayrollRuns.sourceSnapshotJson, calculationInputJson: hrPayrollRuns.calculationInputJson, expectedCount: hrPayrollRuns.expectedCount, completedCount: hrPayrollRuns.completedCount, periodStatus: hrPayrollPeriods.status }).from(hrPayrollRuns)
    .innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(eq(hrPayrollRuns.id, runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算批次。 ");
  if (run.status !== "ready") throw new HrError(409, "只有已完成試算的批次可以結帳。 ");
  const [recordWithdrawals] = await db.select({ personId: hrPayrollRecordWithdrawals.personId }).from(hrPayrollRecordWithdrawals).where(eq(hrPayrollRecordWithdrawals.payrollRunId, runId)).limit(1);
  if (recordWithdrawals) throw new HrError(409, "此批次含已撤回的個人紀錄，請從發放紀錄逐筆處理其餘人員。 ");
  if (await payrollRunHasClosedClaims(db, runId)) throw new HrError(409, "此試算已有逐筆確定發放紀錄，請從發放紀錄完成剩餘人員。 ");
  if (await payrollRunHasClosedClaimsInOtherRuns(db, runId)) throw new HrError(409, "同一員工／支援人員同一月份已有其他批次確定發放結果，不能重複結帳。 ");
  if (run.expectedCount !== run.completedCount || run.periodStatus !== "open") throw new HrError(409, "薪資批次尚未完成或薪資期間已鎖定，不能結帳。 ");
  const payslipRows = await db.select({ employmentId: hrPayslips.employmentId }).from(hrPayslips).where(eq(hrPayslips.payrollRunId, runId));
  const employmentIds = payslipRows.map((row) => row.employmentId);
  const workerRows = await db.select({ workerId: hrPayrollWorkerResults.workerId }).from(hrPayrollWorkerResults).where(eq(hrPayrollWorkerResults.payrollRunId, runId));
  if (!run.sourceSnapshotJson || run.sourceSnapshotJson === "{}") throw new HrError(409, "此薪資批次沒有來源快照，請重新試算後再結帳。 ");
  const period = periodFromKey(run.periodKey);
  await assertHrOffboardingsReady(db, employmentIds, period.periodKey);
  const currentSnapshot = await getPayrollSourceSnapshot(db, { period, employmentIds, workerIds: workerRows.map((row) => row.workerId) });
  if (!payrollSnapshotsMatch(currentSnapshot, run.sourceSnapshotJson)) throw new HrError(409, "薪資試算來源已變更，請重新試算後再結帳。 ");
  const annualLeaveSettlements = await listHrAnnualLeaveSettlementCandidates(db, { asOfDate: period.end, periodStart: period.start, employmentIds });
  const annualLeaveSettlementMutations = buildHrAnnualLeaveSettlementMutations(annualLeaveSettlements, actor);
  const settlementMutationCount = annualLeaveSettlementMutations.length;
  const allowEmptyMutationIndexes = new Set<number>([settlementMutationCount + 3]);
  if (employmentIds.length === 0) allowEmptyMutationIndexes.add(settlementMutationCount);
  if (workerRows.length === 0) allowEmptyMutationIndexes.add(settlementMutationCount + 1);

  // 部分結算保持期間 open，讓尚未結算的員工與支援人員仍可建立另一張試算；每次 claim 都在同一
  // D1 batch 內完成，並以「所有當期可計薪的人員都已 claim」決定是否關閉期間，避免
  // 只拿本次薪資筆數和可計薪人數比較而提早結帳。
  const mutations = [
    ...annualLeaveSettlementMutations,
    sql`INSERT INTO hr_payroll_closed_employees (period_key, employment_id, payroll_run_id)
      SELECT ${run.periodKey}, payslip.employment_id, ${runId}
      FROM hr_payslips AS payslip
      WHERE payslip.payroll_run_id=${runId}
      ON CONFLICT (period_key, employment_id) DO UPDATE SET payroll_run_id=excluded.payroll_run_id, closed_at=CURRENT_TIMESTAMP
        WHERE EXISTS (SELECT 1 FROM hr_payroll_withdrawals AS withdrawal WHERE withdrawal.payroll_run_id=hr_payroll_closed_employees.payroll_run_id)
      RETURNING employment_id`,
    // 支援人員沒有 payslip；也要留下同一組 period/person claim，讓之後另一張
    // ready 批次無法再次支付同一位支援人員。
    sql`INSERT INTO hr_payroll_closed_workers (period_key, worker_id, payroll_run_id)
      SELECT ${run.periodKey}, worker_result.worker_id, ${runId}
      FROM hr_payroll_worker_results AS worker_result
      WHERE worker_result.payroll_run_id=${runId}
      ON CONFLICT (period_key, worker_id) DO UPDATE SET payroll_run_id=excluded.payroll_run_id, closed_at=CURRENT_TIMESTAMP
        WHERE EXISTS (SELECT 1 FROM hr_payroll_withdrawals AS withdrawal WHERE withdrawal.payroll_run_id=hr_payroll_closed_workers.payroll_run_id)
      RETURNING worker_id`,
    sql`UPDATE hr_payroll_runs SET status='closed', approved_by=${actor.id}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${runId} AND status='ready' AND expected_count=completed_count
        AND expected_count = (SELECT count(*) FROM hr_payroll_run_employees WHERE payroll_run_id=${runId}) + (SELECT count(*) FROM hr_payroll_worker_results WHERE payroll_run_id=${runId})
        AND NOT EXISTS (SELECT 1 FROM hr_payroll_run_employees WHERE payroll_run_id=${runId} AND status <> 'succeeded')
        AND NOT EXISTS (
          SELECT 1
          FROM hr_payroll_worker_results AS selected_worker
          INNER JOIN hr_payroll_worker_results AS closed_worker ON closed_worker.worker_id=selected_worker.worker_id
          INNER JOIN hr_payroll_runs AS closed_run ON closed_run.id=closed_worker.payroll_run_id
          INNER JOIN hr_payroll_periods AS closed_period ON closed_period.id=closed_run.payroll_period_id
          WHERE selected_worker.payroll_run_id=${runId}
            AND closed_run.status='closed'
            AND closed_period.period_key=${run.periodKey}
            AND closed_worker.payroll_run_id <> ${runId}
        )
        AND EXISTS (SELECT 1 FROM hr_payroll_periods WHERE id=${run.payrollPeriodId} AND status='open') RETURNING id`,
    sql`UPDATE hr_payroll_periods
      SET status='closed', revision=revision+1, updated_at=CURRENT_TIMESTAMP
      WHERE id=${run.payrollPeriodId} AND status='open'
        AND NOT EXISTS (
          SELECT 1 FROM hr_employments AS employment
          INNER JOIN users AS account ON account.id=employment.employee_user_id
          WHERE ((account.status IN ('active', 'invited') AND employment.archived_at IS NULL)
            OR EXISTS (SELECT 1 FROM hr_offboardings d WHERE d.employment_id=employment.id AND d.last_day >= ${period.start}))
            AND coalesce((SELECT service_start_on FROM hr_employment_service_periods WHERE employment_id=employment.id), ${period.start}) < ${period.end}
            AND NOT EXISTS (
              SELECT 1 FROM hr_payroll_closed_employees AS claim
              WHERE claim.period_key=${run.periodKey} AND claim.employment_id=employment.id
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM hr_schedule_worker_entries AS worker_entry
          INNER JOIN hr_schedule_versions AS worker_schedule ON worker_schedule.id=worker_entry.schedule_version_id
          WHERE worker_schedule.status='published'
            AND worker_schedule.period_start=${period.start} AND worker_schedule.period_end=${period.end}
            AND worker_schedule.version_number=(SELECT max(latest_worker_schedule.version_number) FROM hr_schedule_versions AS latest_worker_schedule WHERE latest_worker_schedule.period_start=${period.start} AND latest_worker_schedule.period_end=${period.end} AND latest_worker_schedule.status='published')
            AND worker_entry.work_date >= ${period.start} AND worker_entry.work_date < ${period.end}
            AND NOT EXISTS (
              SELECT 1
              FROM hr_payroll_worker_results AS worker_result
              INNER JOIN hr_payroll_runs AS worker_run ON worker_run.id=worker_result.payroll_run_id
              INNER JOIN hr_payroll_periods AS worker_period ON worker_period.id=worker_run.payroll_period_id
              WHERE worker_period.period_key=${run.periodKey}
                AND worker_run.status='closed'
                AND worker_result.worker_id=worker_entry.worker_id
            )
        )
      RETURNING id`,
  ];
  await writeHrMutation(db, mutations, runId, actor, "payroll_run_closed", "薪資批次已結帳、來源已變更或同一員工／支援人員同一月份已有結帳結果，請重新整理。 ", { allowEmptyMutationIndexes });
  return getPayrollRunResult(db, runId);
}

function annualLeaveReversalMetadata(rows: readonly { explanationJson: string }[]) {
  const sourceKeys = new Set<string>();
  const zeroEntitlementIds = new Set<string>();
  for (const row of rows) {
    try {
      const explanation = JSON.parse(row.explanationJson) as { settlementItems?: unknown };
      if (!Array.isArray(explanation.settlementItems)) continue;
      for (const item of explanation.settlementItems) {
        if (!item || typeof item !== "object") continue;
        const entry = item as { sourceKey?: unknown; entitlementId?: unknown; unusedHalfHours?: unknown };
        if (entry.unusedHalfHours === 0) {
          if (typeof entry.entitlementId === "string") zeroEntitlementIds.add(entry.entitlementId);
        } else if (typeof entry.sourceKey === "string" && entry.sourceKey.trim()) sourceKeys.add(entry.sourceKey);
      }
    } catch {
      // 舊薪資明細沒有結構化折現說明時仍可撤回，append-only 台帳保持原樣。
    }
  }
  return { sourceKeys: [...sourceKeys], zeroEntitlementIds: [...zeroEntitlementIds] };
}

async function payrollRunAnnualLeaveSettlementMetadata(db: Database, runId: string) {
  const rows = await db.select({ explanationJson: hrPayslipLines.explanationJson }).from(hrPayslipLines)
    .innerJoin(hrPayslips, eq(hrPayslips.id, hrPayslipLines.payslipId))
    .innerJoin(hrPayrollClosedEmployees, and(
      eq(hrPayrollClosedEmployees.payrollRunId, runId),
      eq(hrPayrollClosedEmployees.employmentId, hrPayslips.employmentId),
    ))
    .where(and(eq(hrPayslips.payrollRunId, runId), eq(hrPayslipLines.lineKey, "annual_leave_settlement")));
  return annualLeaveReversalMetadata(rows);
}

async function payrollRecordAnnualLeaveSettlementMetadata(db: Database, reference: HrPayrollRecordReference) {
  if (reference.personKind !== "employee") return annualLeaveReversalMetadata([]);
  const rows = await db.select({ explanationJson: hrPayslipLines.explanationJson }).from(hrPayslipLines)
    .innerJoin(hrPayslips, eq(hrPayslips.id, hrPayslipLines.payslipId))
    .where(and(eq(hrPayslips.payrollRunId, reference.runId), eq(hrPayslips.employmentId, reference.personId), eq(hrPayslipLines.lineKey, "annual_leave_settlement")));
  return annualLeaveReversalMetadata(rows);
}

export async function withdrawHrPayrollRecord(db: Database, reference: HrPayrollRecordReference, reason: string, actor: HrActor) {
  if (reference.personKind === "employee") await assertHrOffboardingPaymentNotRecorded(db, reference.runId, reference.personId);
  const normalizedReason = reason.trim();
  if (!normalizedReason || normalizedReason.length > 1000) throw new HrError(400, "撤回原因必填且不可超過 1000 字。 ");
  const target = await findPayrollRecordRun(db, reference);
  const [run] = await db.select({ status: hrPayrollRuns.status, payrollPeriodId: hrPayrollRuns.payrollPeriodId, calculationInputJson: hrPayrollRuns.calculationInputJson }).from(hrPayrollRuns).where(eq(hrPayrollRuns.id, reference.runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算。 ");
  const [existing] = await db.select({ personId: hrPayrollRecordWithdrawals.personId }).from(hrPayrollRecordWithdrawals).where(and(
    eq(hrPayrollRecordWithdrawals.payrollRunId, reference.runId), eq(hrPayrollRecordWithdrawals.personKind, reference.personKind), eq(hrPayrollRecordWithdrawals.personId, reference.personId),
  )).limit(1);
  if (existing) throw new HrError(409, "這筆薪資發放紀錄已撤回，不能重複操作。 ");
  const claimAt = await payrollRecordIsClosed(db, reference, target.periodKey);
  if (run.status !== "closed" && !claimAt) throw new HrError(409, "只有已確定發放的個人薪資紀錄可以撤回。 ");

  const { sourceKeys: settlementSourceKeys, zeroEntitlementIds } = await payrollRecordAnnualLeaveSettlementMetadata(db, reference);
  const mutations: SQL[] = [sql`INSERT INTO hr_payroll_record_withdrawals (payroll_run_id, person_kind, person_id, reason, withdrawn_by)
    VALUES (${reference.runId}, ${reference.personKind}, ${reference.personId}, ${normalizedReason}, ${actor.id}) RETURNING person_id`];
  const allowEmptyMutationIndexes = new Set<number>();
  for (const mutation of buildHrAnnualLeaveSettlementReversalMutations(settlementSourceKeys, reference.runId, actor, zeroEntitlementIds)) {
    allowEmptyMutationIndexes.add(mutations.length);
    mutations.push(mutation);
  }
  const claimDeleteIndex = mutations.length;
  mutations.push(reference.personKind === "employee"
    ? sql`DELETE FROM hr_payroll_closed_employees WHERE period_key=${target.periodKey} AND employment_id=${reference.personId} AND payroll_run_id=${reference.runId} RETURNING employment_id`
    : sql`DELETE FROM hr_payroll_closed_workers WHERE period_key=${target.periodKey} AND worker_id=${reference.personId} AND payroll_run_id=${reference.runId} RETURNING worker_id`);
  if (!claimAt) allowEmptyMutationIndexes.add(claimDeleteIndex);
  const reopenPeriodIndex = mutations.length;
  mutations.push(sql`UPDATE hr_payroll_periods SET status='open', revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE id=${run.payrollPeriodId} AND status='closed' RETURNING id`);
  allowEmptyMutationIndexes.add(reopenPeriodIndex);
  await writeHrMutation(db, mutations, `${reference.runId}:${reference.personKind}:${reference.personId}`, actor, "payroll_record_withdrawn", "薪資發放紀錄已變更，請重新整理後再試。", {
    allowEmptyMutationIndexes,
    activity: { entityLabel: reference.personId, summary: "個人薪資發放紀錄已撤回", payload: { runId: reference.runId, periodKey: target.periodKey, personKind: reference.personKind, personId: reference.personId, reason: normalizedReason, annualLeaveSettlementCount: settlementSourceKeys.length } },
  });
  return { ...reference, withdrawn: true as const };
}

export async function withdrawHrPayrollRun(db: Database, runId: string, reason: string, actor: HrActor) {
  await assertHrOffboardingPaymentNotRecorded(db, runId);
  const normalizedReason = reason.trim();
  if (!normalizedReason || normalizedReason.length > 1000) throw new HrError(400, "撤回原因必填且不可超過 1000 字。 ");
  const [run] = await db.select({
    id: hrPayrollRuns.id,
    status: hrPayrollRuns.status,
    payrollPeriodId: hrPayrollRuns.payrollPeriodId,
    periodKey: hrPayrollPeriods.periodKey,
    calculationInputJson: hrPayrollRuns.calculationInputJson,
  }).from(hrPayrollRuns).innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
    .where(eq(hrPayrollRuns.id, runId)).limit(1);
  if (!run) throw new HrError(404, "找不到薪資試算批次。 ");
  const [existingWithdrawal] = await db.select({ payrollRunId: hrPayrollWithdrawals.payrollRunId }).from(hrPayrollWithdrawals).where(eq(hrPayrollWithdrawals.payrollRunId, runId)).limit(1);
  if (existingWithdrawal) throw new HrError(409, "這個薪資批次已撤回，不能重複操作。 ");
  const hasClaims = await payrollRunHasAnyClaims(db, runId);
  if (run.status !== "closed" && !(run.status === "ready" && hasClaims)) throw new HrError(409, "只有已確定發放或已有逐筆確定發放結果的批次可以撤回。 ");

  const { sourceKeys: settlementSourceKeys, zeroEntitlementIds } = await payrollRunAnnualLeaveSettlementMetadata(db, runId);
  const reversalMutations = buildHrAnnualLeaveSettlementReversalMutations(settlementSourceKeys, runId, actor, zeroEntitlementIds);
  const mutations: SQL[] = [sql`INSERT INTO hr_payroll_withdrawals (payroll_run_id, reason, withdrawn_by)
    VALUES (${runId}, ${normalizedReason}, ${actor.id})
    RETURNING payroll_run_id`];
  const allowEmptyMutationIndexes = new Set<number>();
  const resetRunIndex = mutations.length;
  mutations.push(sql`UPDATE hr_payroll_runs
    SET status='ready', approved_by=NULL, updated_at=CURRENT_TIMESTAMP
    WHERE id=${runId} AND status='closed'
      AND EXISTS (SELECT 1 FROM hr_payroll_withdrawals WHERE payroll_run_id=${runId})
    RETURNING id`);
  allowEmptyMutationIndexes.add(resetRunIndex);
  for (const mutation of reversalMutations) {
    allowEmptyMutationIndexes.add(mutations.length);
    mutations.push(mutation);
  }
  const reopenPeriodIndex = mutations.length;
  mutations.push(sql`UPDATE hr_payroll_periods
    SET status='open', revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE id=${run.payrollPeriodId} AND status='closed'
      AND EXISTS (
        SELECT 1 FROM hr_payroll_withdrawals AS withdrawal
        INNER JOIN hr_payroll_runs AS withdrawn_run ON withdrawn_run.id=withdrawal.payroll_run_id
        WHERE withdrawal.payroll_run_id=${runId} AND withdrawn_run.payroll_period_id=hr_payroll_periods.id
      )
    RETURNING id`);
  allowEmptyMutationIndexes.add(reopenPeriodIndex);
  const deleteEmployeeClaimsIndex = mutations.length;
  mutations.push(sql`DELETE FROM hr_payroll_closed_employees WHERE payroll_run_id=${runId} RETURNING employment_id`);
  allowEmptyMutationIndexes.add(deleteEmployeeClaimsIndex);
  const deleteWorkerClaimsIndex = mutations.length;
  mutations.push(sql`DELETE FROM hr_payroll_closed_workers WHERE payroll_run_id=${runId} RETURNING worker_id`);
  allowEmptyMutationIndexes.add(deleteWorkerClaimsIndex);
  await writeHrMutation(db, mutations, runId, actor, "payroll_run_withdrawn", "薪資批次撤回失敗，請重新整理後再試。", {
    allowEmptyMutationIndexes,
    activity: {
      entityLabel: payrollRunNameFromInput(run.calculationInputJson),
      summary: "薪資批次已撤回並退回尚未結算",
      payload: { periodKey: run.periodKey, reason: normalizedReason, annualLeaveSettlementCount: settlementSourceKeys.length },
    },
  });
  return getPayrollRunResult(db, runId);
}

export async function getHrPayrollRun(db: Database, runId: string) {
  return getPayrollRunResult(db, runId);
}
