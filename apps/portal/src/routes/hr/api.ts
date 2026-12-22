import { type HrPersonalData } from "@rueisiang/db/hr-profile-fields";
import type { HrOffboardingBonusEstimate } from "@rueisiang/db/hr-offboarding-bonus-fields";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../shell/Toast.js";

export interface Employee {
  /** 支援人員沒有平台 User，因此 userId 為 null；業務流程請使用 employmentId。 */
  personKind?: "employee" | "worker";
  employmentId?: string;
  userId: string | null;
  employeeNumber: string;
  legalName: string;
  /** Google／帳號顯示名稱；HR 流程應使用 legalName。 */
  accountName: string;
  /** 相容既有 HR 頁面的 HR 姓名欄位；值與 legalName 相同。 */
  displayName: string;
  email: string;
  position: string;
  supervisorUserId?: string | null;
  supervisorName?: string | null;
  userStatus: "invited" | "active" | "disabled";
  /** 人員列表提供綁定時間；其他回應未提供時不可視為未綁定。 */
  lineLinkedAt?: string | null;
  employmentStatus: "active" | "inactive";
  serviceStartOn?: string | null;
  revision: number;
}
export type HrFormalEmployee = Employee & { userId: string };
export function isHrFormalEmployee(employee: Employee): employee is HrFormalEmployee {
  return employee.personKind !== "worker" && employee.userId !== null;
}
export interface Employment { offboardedOn?: string | null; id: string; employeeUserId: string | null; employeeNumber: string; position: string; supervisorUserId: string | null; supervisorName?: string | null; serviceStartOn?: string | null; archivedAt: string | null; attendanceMode?: "general" | "scheduled"; monthlyRestDays?: number | null; revision: number }
export interface Assignment { id: string; employmentId: string; scopeName: string; validFrom: string; validTo: string | null; revision: number }
export interface AttendanceAssignment {
  id: string;
  employmentId: string;
  locationId: string;
  locationName: string;
  validFrom: string;
  validTo: string | null;
  isPrimary?: boolean;
  revision: number;
}
export interface CompensationItem { id: string; compensationVersionId: string; itemName: string; amountMinor: number; itemKind: "fixed" | "variable"; amountBasis: "monthly" | "daily" | "hourly"; includeOvertime: number; includeInsurance: number; includeTax: number }
export interface CompensationVersion { id: string; employmentId: string; versionNumber: number; validFrom: string; validTo: string | null; payBasis: "monthly" | "daily" | "hourly"; baseAmountMinor: number; overtimeRatePpm?: number | null; overtimeHourlyMinor?: number | null; note: string; voidedAt?: string | null; voidedBy?: string | null; items?: CompensationItem[]; createdAt: string; createdBy: string }
export interface InsuranceVersion { id: string; employmentId: string; scheme: "labor" | "health"; versionNumber: number; status: "enrolled" | "withdrawn"; validFrom: string; validTo: string | null; insuredAmountMinor: number; dependentCount: number; rateYear: number; sourceKind: "official" | "manual"; sourceUrl: string; note: string; voidedAt?: string | null; voidedBy?: string | null; createdAt: string; createdBy: string }
export interface LeaveRequest { id: string; employmentId: string; leaveType: string; status: "draft" | "pending" | "approved" | "rejected" | "cancelled"; startsAt: string; endsAt: string; startsOn: string; endsOn: string; durationMinutes: number; payRatePpm?: number; reason: string; reviewedBy: string | null; reviewedAt: string | null; reviewComment: string | null; createdAt: string; createdBy: string }
export interface AttendanceEvent { id: string; eventKind: "clock_in" | "clock_out" | null; occurredAt: string; locationName: string | null; scopeName?: string | null; distanceMeters: number | null; sourceKind?: string; manualReason?: string; recordedBy?: string | null }
export interface AttendanceCalendarEmployee { userId: string; employeeNumber: string; name: string }
export interface AttendanceCalendarOvertime {
  id: string; requestedStart: string; requestedEnd: string; actualStart: string | null; actualEnd: string | null;
  status: FormRequestStatus; reason: string; settlementKind: "pay" | "compensatory"; reviewedAt: string | null; decisionReason: string;
}
export interface AttendanceCalendarDay {
  date: string; weekday: number; dayType: HrDayType;
  events: AttendanceEvent[]; attendanceEvents: AttendanceEvent[]; overtime: AttendanceCalendarOvertime[];
}
export interface AttendanceCalendarResponse {
  employee: AttendanceCalendarEmployee; year: number; month: number; today: string; days: AttendanceCalendarDay[];
}
export interface Profile { photo?: { id: string } | null; personalData?: HrPersonalData; employee: Employee & { supervisorName?: string | null }; employments: Employment[]; /** 只有出勤讀取權限時不回傳。 */ assignments?: Assignment[]; attendanceAssignments?: AttendanceAssignment[]; compensation?: CompensationVersion[]; insurance?: InsuranceVersion[]; leave?: LeaveRequest[]; attendanceEvents?: AttendanceEvent[] }

const employeeNumberCollator = new Intl.Collator("zh-Hant", { numeric: true, sensitivity: "base" });
export function sortHrEmployees<T extends Pick<Employee, "employeeNumber" | "legalName">>(employees: readonly T[]): T[] {
  return [...employees].sort((left, right) => employeeNumberCollator.compare(left.employeeNumber, right.employeeNumber) || left.legalName.localeCompare(right.legalName, "zh-Hant"));
}
export function hrEmployeeLabel(employee: Pick<Employee, "employeeNumber" | "legalName">): string {
  return `${employee.employeeNumber}・${employee.legalName}`;
}

export interface NamedOption { id: string; name: string; employeeNumber?: string }
export interface Candidate { userId: string; displayName: string; email: string; status: "invited" | "active" }
export interface InsuranceBracket { level: number; lowerSalary: number; upperSalary: number | null; insuredAmount: number }
export interface InsuranceBracketTable { scheme: "labor" | "health"; year: number; sourceUrl: string; fetchedAt: string; brackets: InsuranceBracket[] }
export interface InsuranceRateTableBracket extends InsuranceBracket { employeeAmountMinor: number | null }
export interface InsuranceRateTableRecord { id: string; scheme: "labor" | "health"; year: number; status: "draft" | "active" | "archived"; sourceKind: "official" | "manual"; sourceUrl: string; fetchedAt: string; contentHash: string; note: string; activatedAt: string | null; brackets: InsuranceRateTableBracket[] }
export type InsuranceContributionComponent = "ordinary_accident" | "employment";
export interface InsuranceContributionRule { id: string; scheme: "labor" | "health"; component: InsuranceContributionComponent | null; validFrom: string; validTo: string | null; employeeRatePpm: number; employerRatePpm: number; dependentRatePpm: number; totalRatePpm?: number; employeeSharePpm?: number; employerSharePpm?: number; sourceKind: "official" | "manual"; note: string; sourceUrl?: string; isSystemDefault?: boolean }
export interface InsuranceContributionComponentEstimate { component: InsuranceContributionComponent | null; ruleId: string; employeeRatePpm: number; employeeAmountMinor: number; totalRatePpm?: number; employeeSharePpm?: number }
export interface InsuranceContributionEstimate { scheme: "labor" | "health"; status: "enrolled" | "withdrawn"; insuredAmountMinor: number; dependentCount: number; employeeAmountMinor: number | null; ruleId: string | null; ruleIds: string[]; employeeRatePpm: number | null; dependentRatePpm: number | null; components: InsuranceContributionComponentEstimate[] }
export interface InsuranceEstimateResponse { estimates: InsuranceContributionEstimate[] }
export interface InsuranceEstimateRequest { validFrom: string; versions: Array<{ scheme: "labor" | "health"; status: "enrolled" | "withdrawn"; insuredAmountMinor: number; dependentCount: number }> }
export interface AttendanceLocation {
  id: string;
  name: string;
  scopeId: string | null;
  scopeName: string | null;
  geolocationRequired: boolean;
  hasCoordinates: boolean;
  radiusMeters: number;
  revision: number;
}
export interface AttendanceLocationDetail extends AttendanceLocation {
  latitude: number | null;
  longitude: number | null;
}
export interface SpecialWorkdayAllowance { id: string; ruleVersionId: string; itemName: string; unitAmountMinor: number }
export interface SpecialWorkdayOvertimeRule { id: string; ruleVersionId: string; fromHalfHours: number; toHalfHours: number | null; rateKind: "fixed_hourly" | "multiplier"; fixedAmountMinor: number | null; multiplierPpm: number | null }
export interface SpecialWorkdayRuleVersion { id: string; ruleId: string; versionNumber: number; validFrom: string; validTo: string | null; wageKind: "fixed_hourly" | "multiplier"; fixedAmountMinor: number | null; multiplierPpm: number | null; workSource: "schedule" | "hourly" | "manual"; note: string; voidedAt?: string | null; voidedBy?: string | null; allowances: SpecialWorkdayAllowance[]; overtimeRules: SpecialWorkdayOvertimeRule[] }
export interface SpecialWorkdayRule { rule: { id: string; name: string; active: number; revision: number }; payrollReferenced: boolean; versions: SpecialWorkdayRuleVersion[] }
export interface SpecialWorkdayAssignment { assignment: { id: string; ruleId: string; employmentId: string | null; workerId: string | null; workDate: string; allowanceSnapshotJson: string; allowanceQuantity: number; appliedAt: string }; ruleName: string; includedInPayroll: boolean; currentVersionNumber: number | null; currentVersionVoidedAt: string | null; currentWageKind: "fixed_hourly" | "multiplier" | null; employeeNumber: string | null; employeeName: string | null; workerName: string | null }
export interface GoogleMapPlace {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}
export interface ClockEvent {
  id: string;
  eventKind: "clock_in" | "clock_out";
  occurredAt: string;
  locationName: string | null;
  distanceMeters: number | null;
}
export interface ClockStatus {
  canClock: boolean;
  message: string | null;
  nextEventKind: "clock_in" | null;
  geolocationRequired: boolean;
  locationName: string | null;
  locationNames?: string[];
  radiusMeters: number | null;
  events: ClockEvent[];
}
export interface ClockLocationCheck {
  available: boolean;
  withinRadius: boolean;
  locationName: string | null;
  locationNames: string[];
  distanceMeters: number | null;
  radiusMeters: number | null;
  geolocationRequired: boolean;
  message: string | null;
}
export interface ClockMapLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
}
export interface ClockCalendarDay {
  date: string;
  weekday: number;
  specialKind?: HrCalendarSpecialKind;
  specialScopeIds?: string[];
  status: "not-employed" | "future" | "present" | "open" | "missing" | "rest";
  eventCount: number;
  firstEventAt: string | null;
  lastEventAt: string | null;
}
export interface ClockCalendar {
  year: number;
  month: number;
  today: string;
  days: ClockCalendarDay[];
  missingDates: string[];
}
export type FormRequestStatus = "draft" | "pending" | "approved" | "rejected" | "cancelled";
export interface FormRequest {
  id: string;
  employeeUserId: string;
  employmentId: string;
  formKind: "clock_correction";
  status: FormRequestStatus;
  correctionDate: string;
  requestedEventKind: "clock_in" | "clock_out";
  requestedAt: string;
  reason: string;
  approverUserId: string | null;
  approverName: string | null;
  requesterName: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface FormApprover { id: string; name: string; employeeNumber?: string }
export interface HrOvertimeRequest { request: { id: string; revision: number; employmentId?: string; scopeId?: string | null; requestedStart: string; requestedEnd: string; actualStart?: string | null; actualEnd?: string | null; settlementKind: "pay" | "compensatory"; ratePpm: number; reason: string; status: "draft" | "pending" | "approved" | "rejected" | "cancelled"; reviewedBy?: string | null; reviewedAt?: string | null; decisionReason: string; createdBy?: string; createdAt: string }; employeeUserId?: string; workerId?: string; employeeName: string | null; employeeNumber: string | null }
export interface HrLeaveType { id: string; name: string; leaveKind: "annual" | "grant" | "other"; defaultPayRatePpm: number; active: number; createdBy: string; createdAt: string; updatedAt: string }
export interface HrLeaveGrantEmployee { employmentId: string; employeeUserId: string; employeeNumber: string; employeeName: string }
export interface HrLeaveGrantRow { id: string; batchId: string; leaveTypeId: string; leaveType: string; employmentId: string; employeeUserId: string; employeeNumber: string; employeeName: string; issuedOn: string; expiresOn: string; amountMinutes: number; balanceMinutes: number; usedMinutes: number; note: string; status: "active" | "revoked"; revokedAt: string | null; createdAt: string }
export interface HrLeaveGrantResponse { grants: HrLeaveGrantRow[]; total: number; page: number; pageSize: number; hasMore: boolean }
export interface HrOvertimeDay { date: string; shiftEnd: string | null; existing: Array<{ requestedStart: string; requestedEnd: string; status: string }> }
export interface HrLeaveDurationResponse { startsAt: string; endsAt: string; startsOn: string; endsOn: string; durationMinutes: number }
export interface HrLeaveRequest { request: { id: string; revision: number; employmentId: string; leaveTypeId?: string | null; leaveType: string; status: "draft" | "pending" | "approved" | "rejected" | "cancelled"; startsAt: string; endsAt: string; startsOn: string; endsOn: string; durationMinutes: number; payRatePpm: number; reason: string; reviewedBy: string | null; reviewedAt: string | null; reviewComment: string | null; createdBy: string; createdAt: string }; employeeUserId: string; employeeName: string | null; employeeNumber: string | null; leaveTypeKind?: "annual" | "grant" | "other" | null }
export interface HrAnnualLeavePolicy { id: string; policyKey: string; versionNumber: number; validFrom: string; validTo: string | null; basis: "anniversary"; dailyMinutes: number; minimumUnitMinutes: number; carryoverAllowed: number; note: string; createdBy: string | null; createdAt: string }
export interface HrAnnualLeaveBracket { id: string; policyVersionId: string; minServiceMonths: number; maxServiceMonths: number | null; entitledDays: number; label: string }
export interface HrAnnualLeaveEntitlement { id: string; employmentId: string; employeeUserId: string; employeeNumber: string; employeeName: string; annualLeaveStartOn: string; serviceMonths: number; periodStart: string; periodEnd: string; entitledHalfHours: number; balanceHalfHours: number; usedHalfHours: number; debitHalfHours: number; status: "open" | "settled"; settledAt: string | null }
export interface HrAnnualLeaveLedgerEntry { id: string; entryKind: "grant" | "leave_request" | "manual_adjustment" | "settlement" | "settlement_reversal"; deltaHalfHours: number; sourceKey: string; leaveRequestId: string | null; note: string; createdBy: string | null; createdAt: string }
export interface HrAnnualLeaveEntitlementDetail extends HrAnnualLeaveEntitlement { serviceStartOn: string; policyVersionNumber: number; policyValidFrom: string; policyValidTo: string | null; policyBasis: "anniversary"; policyDailyMinutes: number; policyMinimumUnitMinutes: number; policyCarryoverAllowed: number; policyNote: string; bracketMinServiceMonths: number; bracketMaxServiceMonths: number | null; bracketEntitledDays: number; bracketLabel: string; ledger: HrAnnualLeaveLedgerEntry[] }
export interface HrAnnualLeaveResponse { entitlements: HrAnnualLeaveEntitlement[] }
export interface HrRequestCenterRow {
  kind: "leave" | "overtime" | "clock_correction";
  id: string;
  employeeName: string | null;
  employeeNumber: string | null;
  status: "draft" | "pending" | "approved" | "rejected" | "cancelled";
  reason: string;
  createdAt: string;
  startsAt: string | null;
  endsAt: string | null;
  startsOn: string | null;
  endsOn: string | null;
  leaveType: string | null;
  durationMinutes: number | null;
  requestedStart: string | null;
  requestedEnd: string | null;
  settlementKind: "pay" | "compensatory" | null;
  revision: number | null;
  correctionDate: string | null;
  requestedEventKind: "clock_in" | "clock_out" | null;
  requestedAt: string | null;
  payrollLocked: boolean;
}
export interface HrRequestCenterResponse {
  leaves?: HrLeaveRequest[];
  overtime?: HrOvertimeRequest[];
  clockCorrections?: FormRequest[];
  rows?: HrRequestCenterRow[];
  pagination?: { page: number; pageSize: number; total: number };
}
export interface FormApproversResponse { approvers: FormApprover[]; defaultApproverUserId: string | null }
export interface PayrollLineCalculationPart { formula: string; amountMinor: number }
export interface PayrollLine { lineKey: string; direction: "earning" | "deduction"; amountMinor: number; quantitySeconds?: number; explanation: Record<string, unknown> }
export interface PayrollEmployee { employmentId: string; employeeUserId: string; employeeNumber: string; employeeName: string; lines: PayrollLine[]; earningMinor: number; deductionMinor: number; netMinor: number; attendanceDays: number; missingPunchDays: number }
export interface PayrollScheduleAllocationDetail {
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
  payBasis?: "monthly" | "daily" | "hourly" | null;
  scheduledHours?: number;
  payableHours?: number;
  overlapDeductedHours?: number;
}
export interface PayrollWorker { workerId: string; workerName: string; payBasis: "monthly" | "daily" | "hourly" | "mixed"; scheduledDays: number; amountMinor: number; lines?: PayrollLine[]; overtimeMinor?: number; overtimeSeconds?: number; overtimeExplanation?: Record<string, unknown>; typhoonStopDays: number; typhoonStopPayMinor: number; compensationVersionId: string | null; scheduleAllocationDetails?: PayrollScheduleAllocationDetail[] }
export interface PayrollWorkerCandidate { id: string; displayName: string }
export interface PayrollCandidateExclusions { employeeUserIds: string[]; workerIds: string[]; allEmployees: boolean; allWorkers: boolean }
export interface PayrollRun { runId: string; runName: string; periodKey: string; payDate: string | null; status: "ready" | "closed"; engineVersion: string; withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null; employees: PayrollEmployee[]; workers: PayrollWorker[]; warnings: string[] }
export type BonusKind = "team_performance" | "individual_performance";
export type PerformancePeriod = "current_month" | "previous_month";
export interface BonusPolicy { policyVersionId: string; policyId: string; policyName: string; versionNumber: number; scopeId: string; scopeName: string; scopeIds?: string[]; scopeNames?: string[]; scopes?: Array<{ id: string; name: string }>; bonusKind: BonusKind; performancePeriod: PerformancePeriod; ratePpm: number; guaranteeMinor: number; validFrom: string; validTo: string | null; isLatest?: boolean }
export interface BonusAssignment { assignment: { id: string; employmentId: string; validFrom: string; validTo: string | null; weightUnits: number }; policyVersionId: string; policyName: string; bonusKind: BonusKind; performancePeriod: PerformancePeriod; employeeUserId: string; employeeNumber: string; employeeName: string; employmentStatus: "active" | "inactive" }
export interface BonusPerformanceSnapshot { snapshot: { id: string; employmentId: string | null; periodStart: string; periodEnd: string; amountMinor: number; sourceKind: "manual" | "report"; sourceRef: string }; scopeName: string; employeeUserId: string | null; employeeName: string | null }
export interface PayrollRunSummary { run: { id: string; runName: string; versionNumber: number; status: string; payDate: string | null; engineVersion: string; expectedCount: number; completedCount: number; createdAt: string; withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null }; periodKey: string; periodStatus: string }
export type PayrollJobStatus = "queued" | "calculating" | "ready" | "failed";
export type PayrollJobPhase = "queued" | "preparing" | "calculating_workers" | "calculating_employees" | "persisting" | "completed" | "failed";
export interface PayrollJob {
  jobId: string;
  runId: string | null;
  requestId: string;
  runName: string;
  periodKey: string;
  payDate: string | null;
  status: PayrollJobStatus;
  phase: PayrollJobPhase;
  expectedCount: number;
  completedCount: number;
  progressPercent: number | null;
  error: string | null;
  dispatchPending: boolean;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}
export interface PayrollJobsResponse { jobs: PayrollJob[] }
export interface PayrollEmployeeHistoryRecord { runId: string; runName: string; periodKey: string; versionNumber: number; payDate: string | null; employmentId: string; employeeNumber: string; employeeName: string; earningMinor: number; deductionMinor: number; netMinor: number; closedAt: string }
export type PayrollRecordStatus = "unsettled" | "closed" | "withdrawn";
export type PayrollRecordPersonKind = "employee" | "worker";
export type PayrollRecordPayBasis = "monthly" | "daily" | "hourly" | "mixed";
export interface PayrollRecord {
  recordId: string;
  personKind: PayrollRecordPersonKind;
  personId: string;
  personNumber: string | null;
  personName: string;
  payBasis: PayrollRecordPayBasis | null;
  runId: string;
  runName: string;
  versionNumber: number;
  periodKey: string;
  payDate: string | null;
  status: PayrollRecordStatus;
  withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null;
  earningMinor: number;
  deductionMinor: number;
  netMinor: number;
  createdAt: string;
  closedAt: string | null;
}
export interface PayrollRecordItem {
  id: string;
  personKind: PayrollRecordPersonKind;
  personId: string;
  itemName: string;
  direction: "earning" | "deduction";
  amountMinor: number;
  reason: string;
  createdAt: string;
}
export interface PayrollRecordDetail {
  record: PayrollRecord;
  run: { runId: string; runName: string; periodKey: string; payDate: string | null; engineVersion: string; warnings: string[]; withdrawal: { reason: string; withdrawnBy: string; withdrawnAt: string } | null; canDelete: boolean };
  employee: PayrollEmployee | null;
  worker: PayrollWorker | null;
  items: PayrollRecordItem[];
}
export interface PayrollAdjustmentItem {
  id: string;
  adjustmentId: string;
  itemName: string;
  amountMinor: number;
  createdAt: string;
}
export interface PayrollAdjustment {
  id: string;
  employmentId: string;
  effectivePeriodKey: string;
  reason: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  revision: number;
  canEdit: boolean;
  /** 會計核准報帳「併入月薪」時產生的；HRIS 唯讀，要改由會計退回那張報帳單。 */
  fromExpense: boolean;
  employeeName: string;
  employeeNumber?: string;
  items: PayrollAdjustmentItem[];
}
export interface HrOverview { periodKey: string; attendance: { anomalyCount: number }; schedule: { status: "not_started" | "pending" | "published" | "not_applicable"; scheduledEmployeeCount: number; missingEmployeeCount: number }; insurance: { totalEmployeeCount: number; missingEmployeeCount: number }; payroll: { status: "not_started" | "calculating" | "ready" | "approved" | "closed" | "failed"; completedCount: number; expectedCount: number } }
export interface BonusAllocation { employmentId: string; employeeNumber: string; employeeName: string; weightUnits: number; scheduledDays: number; revenueMinor: number; amountMinor: number }
export interface BonusPool { poolId: string; policyVersionId: string; policyName: string; scopeId: string; scopeName: string; scopeIds?: string[]; scopeNames?: string[]; periodKey: string; status: "calculated" | "approved" | "closed" | "failed"; poolAmountMinor: number; allocations: BonusAllocation[]; daily: Array<{ scopeId?: string; businessDate: string; revenueMinor: number; bonusMinor: number; scheduled: boolean }>; warnings: string[] }
import { type ScheduleShift, type ScheduleScope } from "@rueisiang/db/schedule-draft";
export { pickShiftForDay, shiftTimeRange, type ScheduleScope, type ScheduleShift, type ScheduleEntry, type ScheduleEmployee, type ScheduleWorker, type HrScheduleResponse, type HrShiftDayKey } from "@rueisiang/db/schedule-draft";
/** 行事曆日型與班別覆蓋鍵用途不同：共用設定後可按星期或國定假日覆蓋。 */
export type HrDayType = "weekday" | "weekend" | "holiday";
export const HR_DAY_TYPE_LABELS: Record<HrDayType, string> = { weekday: "平日", weekend: "週末", holiday: "國定假日" };
export const HR_DAY_TYPES: HrDayType[] = ["weekday", "weekend", "holiday"];
export const HR_SHIFT_DAY_TYPES: ScheduleShift["dayType"][] = ["weekday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "holiday"];
export const HR_SHIFT_OVERRIDE_TYPES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "holiday"] as const;
export const HR_SHIFT_DAY_LABELS: Record<ScheduleShift["dayType"], string> = { weekday: "共用時間", monday: "週一", tuesday: "週二", wednesday: "週三", thursday: "週四", friday: "週五", saturday: "週六", sunday: "週日", holiday: "國定假日", legacy_monday: "舊週一設定", legacy_tuesday: "舊週二設定", legacy_wednesday: "舊週三設定", legacy_thursday: "舊週四設定", legacy_friday: "舊週五設定", legacy_saturday: "舊週六設定", legacy_sunday: "舊週日設定", legacy_weekend: "舊週末設定", legacy_holiday: "舊國定假日設定" };
export type HrCalendarSpecialKind = "none" | "typhoon_stop";
export const HR_CALENDAR_SPECIAL_KIND_LABELS: Record<HrCalendarSpecialKind, string> = { none: "一般日期", typhoon_stop: "災防停班（原排班照薪）" };
export const HR_CALENDAR_SPECIAL_KINDS: HrCalendarSpecialKind[] = ["none", "typhoon_stop"];

export function isDefaultHrCalendarSpecialName(name: string) {
  const normalized = name.trim();
  return normalized === "災防停班" || normalized === "颱風停班";
}

export interface HrShiftsResponse { scopes: ScheduleScope[]; shifts: ScheduleShift[]; people?: Array<{ id: string; name: string; employeeNumber: string; personKind: "employee" | "worker" }> }
export interface HrCalendarDay { date: string; dayType: HrDayType; name: string; specialKind: HrCalendarSpecialKind; specialScopeIds: string[]; overridden: boolean }
export interface HrCalendarResponse { days: HrCalendarDay[]; scopes: ScheduleScope[] }

/** 把同一班別的共用時間與星期覆蓋收成一筆，順序照共用、週一至週日。 */
export function groupShiftsByTemplate(shifts: ScheduleShift[]) {
  const grouped = new Map<string, ScheduleShift[]>();
  for (const shift of shifts) grouped.set(shift.templateId, [...(grouped.get(shift.templateId) ?? []), shift]);
  for (const versions of grouped.values()) versions.sort((a, b) => HR_SHIFT_DAY_TYPES.indexOf(a.dayType) - HR_SHIFT_DAY_TYPES.indexOf(b.dayType));
  return grouped;
}

export type ScheduleAttendanceStatus = "scheduled" | "present" | "absent";
export const SCHEDULE_ATTENDANCE_STATUS_LABELS: Record<ScheduleAttendanceStatus, string> = { scheduled: "待確認", present: "已出勤", absent: "未出勤" };
export type SupportWorkerPayBasis = "daily" | "hourly";
export interface WorkerCompensation { id: string; workerId: string; versionNumber: number; validFrom: string; validTo: string | null; payBasis: "monthly" | SupportWorkerPayBasis; baseAmountMinor: number; overtimeRatePpm?: number | null; overtimeHourlyMinor?: number | null; note: string; voidedAt?: string | null; voidedBy?: string | null }
export interface ScheduleWorkerRecord { id: string; employmentId?: string; displayName: string; active: boolean | number; revision: number; compensation: WorkerCompensation[]; account?: { email: string; status: "invited" | "active" | "disabled" } | null }
export interface ScheduleWorkerPageResponse { workers: ScheduleWorkerRecord[]; total: number; page: number; pageSize: number; hasMore: boolean }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/hr${path}`, { credentials: "same-origin", ...init, headers: { ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...(init?.headers ?? {}) } });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `操作失敗（${response.status}）`);
  return result;
}
/**
 * 敘薪、投保、獎金、薪資結算等管理頁共用的員工名單。
 * 用 employable 而不是 active：邀請中的員工還沒登入過平台，但照樣要敘薪、加保、算薪水。
 */
function hrRosterPagePath(page: number) {
  return `/employees?page=${page}&pageSize=100&status=employable&employmentStatus=active&sortField=employeeNumber&sortDirection=asc`;
}
function hrPersonnelRosterPagePath(page: number) {
  return `/employees?page=${page}&pageSize=100&status=all&employmentStatus=active&personKind=all&sortField=employeeNumber&sortDirection=asc`;
}
export const HR_ROSTER_PATH = hrRosterPagePath(1);
interface HrAssignableEmployee extends HrFormalEmployee { employmentId: string }
interface HrEmployeeRosterResponse {
  employees: HrAssignableEmployee[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  counts: { active: number; inactive: number };
}
interface HrPersonnelRosterResponse extends Omit<HrEmployeeRosterResponse, "employees"> {
  employees: Employee[];
}
async function requestAllHrAssignableEmployees(signal?: AbortSignal): Promise<HrEmployeeRosterResponse> {
  const first = await request<HrEmployeeRosterResponse>(HR_ROSTER_PATH, { signal });
  if (!first.hasMore) return { ...first, employees: sortHrEmployees(first.employees) };
  const pageCount = Math.ceil(first.total / first.pageSize);
  const remaining = await Promise.all(Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => request<HrEmployeeRosterResponse>(hrRosterPagePath(index + 2), { signal })));
  return { ...first, employees: sortHrEmployees([first, ...remaining].flatMap((page) => page.employees)), hasMore: false };
}
/** 特殊上班日的批次套用需要完整名單，不能只拿共用 roster 的第一頁。 */
export function useHrEmployeeRoster(enabled = true) {
  return useQuery({
    queryKey: ["hr", "employees", "assignable-roster"],
    queryFn: ({ signal }) => requestAllHrAssignableEmployees(signal),
    enabled,
    retry: false,
  });
}

export function useHrPersonnelRoster(enabled = true) {
  return useQuery({
    queryKey: ["hr", "employees", "personnel-roster"],
    queryFn: async ({ signal }) => {
      const first = await request<HrPersonnelRosterResponse>(hrPersonnelRosterPagePath(1), { signal });
      if (!first.hasMore) return { ...first, employees: sortHrEmployees(first.employees) };
      const pageCount = Math.ceil(first.total / first.pageSize);
      const remaining = await Promise.all(Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => request<HrPersonnelRosterResponse>(hrPersonnelRosterPagePath(index + 2), { signal })));
      return { ...first, employees: sortHrEmployees([first, ...remaining].flatMap((page) => page.employees)), hasMore: false };
    },
    enabled,
    retry: false,
  });
}

/**
 * 換條件（月份、分頁、篩選）時留著上一次的資料，頁面才不會整頁換成骨架再長回來；
 * 這段期間 isPlaceholderData 為 true。
 *
 * 查的是「某一筆紀錄」（某個人、某個批次）時要傳 keepPreviousData: false：
 * 那種查詢的舊資料是另一個人的，會被填進表單或顯示在新名字底下。
 */
export function useHrQuery<T>(path: string, enabled = true, options: { keepPreviousData?: boolean; refetchInterval?: number | false } = {}) {
  return useQuery({ queryKey: ["hr", path], queryFn: () => request<T>(path), enabled, retry: false, refetchInterval: options.refetchInterval, placeholderData: options.keepPreviousData === false ? undefined : keepPreviousData });
}
export function useHrOffboardingBonusEstimate(employmentId: string, lastDay: string) {
  return useQuery({
    queryKey: ["hr", "offboarding-bonus-estimate", employmentId, lastDay],
    queryFn: ({ signal }) => request<HrOffboardingBonusEstimate>(`/employments/${encodeURIComponent(employmentId)}/offboarding/bonus-estimate`, { method: "POST", body: JSON.stringify({ lastDay }), signal }),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(lastDay), retry: false,
  });
}
export function useHrInsuranceEstimate(employmentId: string, input: InsuranceEstimateRequest | null) {
  const signature = input ? JSON.stringify(input) : "disabled";
  return useQuery({
    queryKey: ["hr", "insurance-estimate", employmentId, signature],
    queryFn: ({ signal }) => {
      if (!input) throw new Error("試算資料尚未準備完成。");
      return request<InsuranceEstimateResponse>(`/employments/${encodeURIComponent(employmentId)}/insurance/estimate`, { method: "POST", body: JSON.stringify(input), signal });
    },
    enabled: input !== null,
    retry: false,
  });
}
export function useHrLeaveDuration(input: { employeeUserId: string; leaveTypeId?: string; startsAt: string; endsAt: string } | null) {
  const signature = input ? JSON.stringify(input) : "disabled";
  return useQuery({
    queryKey: ["hr", "leave-duration", signature],
    queryFn: ({ signal }) => request<HrLeaveDurationResponse>("/requests/leave-duration", { method: "POST", body: JSON.stringify(input), signal }),
    enabled: input !== null,
    retry: false,
    placeholderData: undefined,
  });
}
export function useHrWrite<T = { id: string }>({ invalidate = true }: { invalidate?: boolean } = {}) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (input: { path: string; method: string } & ({ values: Record<string, unknown> } | { formData: FormData })) => request<T>(input.path, { method: input.method, body: "formData" in input ? input.formData : JSON.stringify(input.values) }),
    onSuccess: () => { if (invalidate) void client.invalidateQueries({ queryKey: ["hr"] }); },
    onError: (error) => toast.show(error instanceof Error ? error.message : "HR 操作失敗，請稍後再試。", "danger"),
  });
}
