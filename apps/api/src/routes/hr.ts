import { DEVICE_SESSION_COOKIE, SESSION_COOKIE, can, clearCookie, readCookie, verifySession } from "@rueisiang/auth";
import {
  createHrOffboarding, getHrOffboarding, createHrOffboardingClockCorrection, updateHrOffboardingPlan, recordHrOffboardingPayment, estimateHrSeverance, estimateHrOffboardingBonus, type HrOffboardingPlan, type HrSeveranceInput,
  AccountingError, cancelMyExpense, isMyExpense, listExpenseEditHistory, listExpenseFormOptions, listMyExpenses, resolveExpenseSubmitter,
  HrError, HrInsuranceRateError, HrRfidError, HR_ATTENDANCE_LOCATION_PAGE_SIZES, HR_EMPLOYEE_PAGE_SIZES, archiveHrEmployment, assignHrEmployee, beginHrRfidEnrollment, cancelHrRfidEnrollment, checkHrClockLocation, confirmHrRfidEnrollment, createHrAssignment, createHrAttendanceLocation, createHrAttendanceLocationAssignment, createHrClockEvent,
  cancelHrFormRequest, createHrCompensationVersion, deleteHrFormRequestDraft, voidHrCompensationVersion, createHrFormRequest, createHrInsuranceVersions, voidHrInsuranceVersions, endHrAssignment, endHrAttendanceLocationAssignment, getHrAttendanceLocation, getHrClockCalendar, getHrClockMapCenters, getHrOverview, getHrPerson,
  createHrInsuranceContributionRule, createHrManualInsuranceRateTable, deleteHrInsuranceRateTable, estimateHrInsuranceContributions, fetchHrInsuranceBrackets, getHrClockStatus, getHrFormRequest, getHrSelf, listHrInsuranceContributionRules, listHrInsuranceRateTables, syncHrInsuranceRateTables, updateHrInsuranceRateTable, activateHrInsuranceRateTable, setHrAttendanceLocationPrimary, HR_ATTENDANCE_EVENT_PAGE_SIZES, listHrAttendanceEvents,
  getHrAttendanceCalendar, listHrAttendanceCalendarEmployees, getHrRfidCard, getHrRfidEnrollment, isHrAdministrator, requireHrSelfEmployment, revokeHrRfidCard,
  listHrAttendanceLocations, listHrCandidates, listHrEmployees, listHrFormApprovers, listHrFormRequests, listHrPersonnel,
  listHrScopes, listHrSupervisorCandidates, listHrFormRequestsForHr, reviewHrFormRequest,
  approveHrPayrollRecords, assignHrBonusPolicyMember, calculateHrPayroll, closeHrPayrollRun, createHrBonusPolicy, createHrPayrollJob, deleteHrBonusPolicy, deleteHrPayrollRecord, deleteHrPayrollRun, getHrPayrollJob, getHrPayrollRecordDetail, HR_BONUS_POLICY_PAGE_SIZES, HR_PAYROLL_RECORD_PAGE_SIZES, listHrBonusAssignments, listHrBonusPolicies, getHrPayrollRun, listHrPayrollEmployeeHistory, listHrPayrollSelfHistory, getHrPayrollSelfDetail, listHrPayrollJobs, listHrPayrollRecords, listHrPayrollRuns, listHrPayrollCandidateExclusions, listHrPayrollWorkerCandidates, retryHrPayrollJob, updateHrBonusPolicy, voidHrBonusPolicyVersion, withdrawHrPayrollRecord, withdrawHrPayrollRun,
  submitHrFormRequest, updateHrAttendanceLocation, updateHrEmployee,
  updateHrEmployeeSupervisor, updateHrEmploymentAttendanceMode, updateHrEmploymentServicePeriod, updateHrFormRequest, updateHrAttendanceScope,
  listHrScheduleManagers, setHrScheduleManager, listHrManagedScheduleScopes, getHrManagedSchedule, getHrSelfSchedule, saveHrManagedSchedule, setHrManagedScheduleLock, saveHrScheduleChanges,
  createHrScheduleWorker, createHrShift, deleteHrShift, listHrShifts, updateHrShift, createHrWorkerCompensation, voidHrWorkerCompensationVersion, getHrSchedule, HR_SCHEDULE_ATTENDANCE_STATUSES, HR_SCHEDULE_WORKER_PAGE_SIZES, listHrScheduleWorkers, listHrScheduleWorkersPage, saveHrSchedule, setHrScheduleLock, updateHrScheduleWorker, type HrWorkerPayBasis, type HrScheduleAttendanceStatus,
  isHrCalendarSpecialKind, isHrDayType, isHrShiftDayKey, importHrCalendarYear, listHrCalendarMonth, listHrCalendarYear, monthPeriodFromKey, saveHrCalendarMonth, saveHrCalendarYear, type HrCalendarDayInput, type HrShiftTime,
  assignHrSpecialWorkdays, createHrSpecialWorkdayRule, createHrSpecialWorkdayRuleVersion, deleteHrSpecialWorkdayAssignment, deleteHrSpecialWorkdayRule, listHrSpecialWorkdayAssignments, listHrSpecialWorkdayRules, resolveHrSpecialWorkdayRuleId, setHrSpecialWorkdayRuleActive, updateHrSpecialWorkdayAssignment, voidHrSpecialWorkdayRuleVersion,
  approveHrOvertimeBatch, cancelHrOvertimeRequest, cancelHrOvertimeRequests, createHrOvertimeRequest, createHrOvertimeRequests, listHrOvertimeDays, listHrOvertimeRequests, listHrOvertimeReviewRequests, MAX_OVERTIME_CANCELLATION_ENTRIES, reviewHrOvertimeRequest, updateHrOvertimeRequest,
  HR_LEAVE_GRANT_PAGE_SIZES, HR_REQUEST_CENTER_PAGE_SIZES, listHrRequestCenterPage,
  calculateHrLeaveDuration, calculateHrLeaveEnd, cancelHrLeaveRequest, createHrLeaveGrantBatch, createHrLeaveRequest, getHrSelfLeaveMonths, listHrLeaveGrantBatches, listHrLeaveGrantEmployees, listHrLeaveRequests, listHrLeaveReviewRequests, listHrSelfAnnualLeave, listHrSelfLeaveTypeOptions, reviewHrLeaveRequest, revokeHrLeaveGrant, updateHrLeaveRequest,
  createHrAnnualLeaveAdjustment, ensureHrAnnualLeaveEntitlements, getHrAnnualLeaveEntitlementDetail, getHrAnnualLeavePolicy, listHrAnnualLeaveEntitlements,
  createHrLeaveType, createHrMonthlyHourly, createHrMonthlyLeave, createHrPayrollAdjustment, deleteHrPayrollAdjustment, listHrLeaveTypes, listHrMonthlyData, listHrPayrollAdjustments, setHrLeaveTypeActive, updateHrLeaveType, updateHrMonthlyHourly, updateHrMonthlyLeave, updateHrPayrollAdjustment,
  formatTaipeiDate, taipeiWallClockToUtc,
  createDeviceSession, createLineLiffSession, findUserByLineIdentity, getLineAccountLink, isHrSelfServiceUser, getHrWorkerAccount, linkHrWorkerAccount, linkLineAccount, loadAuthUser, listHrNotifications, markAllHrNotificationsRead, markHrNotificationRead, revokeDeviceSession, replaceLineAccount, unlinkLineAccount, useDeviceSession,
} from "@rueisiang/db";
import { Hono } from "hono";
import type { HrOffboardingBonusInput } from "@rueisiang/db/hr-offboarding-bonus-fields";
import { createMiddleware } from "hono/factory";
import { employeePhotoBodyLimit, readEmployeePhoto, uploadEmployeePhoto, removeEmployeePhoto } from "../employee-photo-storage.js";
import { editMyExpense } from "../expense-edits.js";
import { expenseBodyLimit, readMyExpenseReceipt, submitMyExpense } from "../expense-receipts.js";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env.js";
import { enqueuePayrollJob } from "../payroll-queue.js";
import { GoogleMapsSearchError, searchGooglePlaces } from "../google-maps.js";
import { DEVICE_COOKIE_PATH, clearDeviceCookie, deviceCookie, requireAnyPermission, requireAuth, requirePermission, requireSelfAuth } from "../middleware/auth.js";
import { sessionUserPayload } from "./auth.js";
import { body, requireString } from "../request.js";
import { clearLineLinkIntentCookie, createLineLinkIntentCookie, LINE_LIFF_INTENT_COOKIE, LineLiffError, readLineLinkIntent, verifyLineIdToken } from "../line-liff.js";

function text(input: Record<string, unknown>, key: string, label: string, max = 100) {
  const value = requireString(input, key, label);
  if (value.length > max) throw new HTTPException(400, { message: `${label}最多 ${max} 字。` });
  return value;
}
function date(input: Record<string, unknown>, key: string, nullable = false): string | null {
  if (nullable && (input[key] === null || input[key] === undefined || input[key] === "")) return null;
  const value = text(input, key, "日期", 10);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01" || value > "9999-12-31" || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HTTPException(400, { message: "日期必須是有效的 YYYY-MM-DD。" });
  }
  return value;
}
const requireOffboardingAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "離職結算僅限全平台 HR 管理者。" });
  await next();
});
function severanceInput(input: Record<string, unknown>): HrSeveranceInput {
  const raw = input.severanceCalculation;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: "請提供資遣費試算與調整資料。" });
  const value = raw as Record<string, unknown>;
  const regime = value.regime, mode = value.mode;
  if (regime !== "new" && regime !== "old" && regime !== "mixed" || mode !== "auto" && mode !== "manual") throw new HTTPException(400, { message: "資遣費制度或金額模式不正確。" });
  return { regime, mode, newSystemStartOn: date(value, "newSystemStartOn", true), entitled: booleanValue(value, "entitled", "資遣給付事由", false),
    monthlyAverageWageMinor: value.monthlyAverageWageMinor === undefined || value.monthlyAverageWageMinor === null ? null : integerValue(value, "monthlyAverageWageMinor", "月平均工資（分）", 1, 100_000_000_000),
    averageWageBasis: nullableText(value, "averageWageBasis", "平均工資覆核依據", 1000) ?? "", adjustmentReason: nullableText(value, "adjustmentReason", "資遣費調整原因", 1000) ?? "" };
}
function offboardingBonusInput(input: Record<string, unknown>): HrOffboardingBonusInput {
  const raw = input.bonusCalculation;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: "請提供獎金試算與覆核資料。" });
  const value = raw as Record<string, unknown>;
  if (value.mode !== "auto" && value.mode !== "manual") throw new HTTPException(400, { message: "獎金模式不正確。" });
  const sourceHash = text(value, "sourceHash", "獎金來源版本", 64);
  if (!/^[a-f0-9]{64}$/.test(sourceHash)) throw new HTTPException(400, { message: "獎金來源版本不正確，請重新試算。" });
  return { mode: value.mode, sourceHash, adjustmentReason: nullableText(value, "adjustmentReason", "獎金調整原因", 1000) ?? "", resolveDeferred: booleanValue(value, "resolveDeferred", "未齊項目人工核定聲明", false) };
}
function offboardingPlan(input: Record<string, unknown>): HrOffboardingPlan {
  return {
    annualLeaveMonthlyWageMinor: integerValue(input, "annualLeaveMonthlyWageMinor", "特休折現正常工時月工資（分）", 0, 100_000_000_000),
    bonusMinor: integerValue(input, "bonusMinor", "已核定獎金（分）", 0, 100_000_000_000),
    ...(input.bonusCalculation === undefined ? {} : { bonusCalculation: offboardingBonusInput(input) }),
    severanceMinor: integerValue(input, "severanceMinor", "資遣費（分）", 0, 100_000_000_000),
    severanceCalculation: severanceInput(input),
    noticePayMinor: integerValue(input, "noticePayMinor", "預告工資（分）", 0, 100_000_000_000),
    calculationBasis: text(input, "calculationBasis", "結算覆核依據", 1000),
    deferredBonusNote: nullableText(input, "deferredBonusNote", "待補發項目", 1000) ?? "",
    deferredBonusDueOn: date(input, "deferredBonusDueOn", true),
  };
}
function period(start: string, end: string | null) {
  if (end && end <= start) throw new HTTPException(400, { message: "結束日（不含）必須晚於開始日。" });
}
function revision(input: Record<string, unknown>) {
  if (!Number.isSafeInteger(input.revision) || Number(input.revision) < 1) throw new HTTPException(400, { message: "請提供有效版本，並重新整理後操作。" });
  return input.revision as number;
}
function booleanValue(input: Record<string, unknown>, key: string, label: string, fallback?: boolean) {
  const value = input[key];
  if (value === undefined && fallback !== undefined) return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new HTTPException(400, { message: `${label}格式不正確。` });
}
function integerValue(input: Record<string, unknown>, key: string, label: string, min: number, max: number) {
  const raw = input[key];
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new HTTPException(400, { message: `${label}必須是 ${min}～${max} 的整數。` });
  return value;
}
function coordinate(input: Record<string, unknown>, key: string, label: string, max: number) {
  const raw = input[key];
  if (raw === null || raw === undefined || raw === "") return null;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < -max || value > max) throw new HTTPException(400, { message: `${label}必須在有效地理座標範圍內。` });
  return Math.round(value * 10_000_000);
}
function attendanceLocation(input: Record<string, unknown>) {
  const geolocationRequired = booleanValue(input, "geolocationRequired", "定位判斷", true);
  const latitudeE7 = coordinate(input, "latitude", "緯度", 90);
  const longitudeE7 = coordinate(input, "longitude", "經度", 180);
  if ((latitudeE7 === null) !== (longitudeE7 === null)) throw new HTTPException(400, { message: "緯度與經度必須同時填寫。" });
  if (geolocationRequired && (latitudeE7 === null || longitudeE7 === null)) throw new HTTPException(400, { message: "啟用定位判斷時必須選擇 Google Maps 地點。" });
  return {
    name: text(input, "name", "辦公位置", 100),
    // 舊資料可暫時未對應；HR 新建時建議指定營運據點。
    scopeId: nullableText(input, "scopeId", "營運據點"),
    geolocationRequired,
    latitudeE7,
    longitudeE7,
    radiusMeters: integerValue(input, "radiusMeters", "出勤判斷半徑", 1, 10000),
  };
}
function nullableText(input: Record<string, unknown>, key: string, label: string, max = 100) {
  if (input[key] === null || input[key] === undefined || input[key] === "") return null;
  return text(input, key, label, max);
}
function requestedAt(input: Record<string, unknown>) {
  const correctionDate = date(input, "correctionDate")!;
  const requestedTime = text(input, "requestedTime", "補打卡時間", 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(requestedTime)) throw new HTTPException(400, { message: "補打卡時間必須是有效的 HH:mm。" });
  const normalized = `${correctionDate} ${requestedTime}:00`;
  try {
    return { correctionDate, requestedAt: taipeiWallClockToUtc(normalized) };
  } catch {
    throw new HTTPException(400, { message: "補打卡日期與時間不正確。" });
  }
}
function formRequestInput(input: Record<string, unknown>, employeeUserId: string) {
  const { correctionDate, requestedAt: at } = requestedAt(input);
  const requestedEventKind = input.requestedEventKind === "clock_out" ? "clock_out" : input.requestedEventKind === "clock_in" ? "clock_in" : null;
  if (!requestedEventKind) throw new HTTPException(400, { message: "請選擇上班或下班補打卡。" });
  return {
    employeeUserId,
    correctionDate,
    requestedEventKind,
    requestedAt: at,
    reason: text(input, "reason", "申請原因", 1000),
    approverUserId: nullableText(input, "approverUserId", "審核者"),
  } as const;
}
function currentTaipeiYearMonth() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const year = Number(parts.find((item) => item.type === "year")?.value);
  const month = Number(parts.find((item) => item.type === "month")?.value);
  return { year, month };
}
function calendarNumber(raw: string | undefined, fallback: number, label: string, min: number, max: number) {
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new HTTPException(400, { message: `${label}不正確。` });
  return value;
}
function attendanceMode(input: Record<string, unknown>, optional = false): "general" | "scheduled" {
  const value = input.attendanceMode;
  if (value === undefined && optional) return "general";
  if (value === "general" || value === "scheduled") return value;
  throw new HTTPException(400, { message: "出勤方式只能是一般辦公或排班。" });
}
function payBasis(input: Record<string, unknown>): "monthly" | "daily" | "hourly" {
  if (input.payBasis === "monthly" || input.payBasis === "daily" || input.payBasis === "hourly") return input.payBasis;
  throw new HTTPException(400, { message: "薪資計算方式不正確。" });
}
function workerPayBasis(input: Record<string, unknown>): HrWorkerPayBasis {
  if (input.payBasis === "daily" || input.payBasis === "hourly") return input.payBasis;
  throw new HTTPException(400, { message: "支援人員敘薪方式只能選擇日薪或時薪。" });
}
function insuranceScheme(input: Record<string, unknown>): "labor" | "health" {
  if (input.scheme === "labor" || input.scheme === "health") return input.scheme;
  throw new HTTPException(400, { message: "保險種類不正確。" });
}
function insuranceContributionComponent(input: Record<string, unknown>): "ordinary_accident" | "employment" | null {
  if (input.component === undefined || input.component === null || input.component === "") return null;
  if (input.component === "ordinary_accident" || input.component === "employment") return input.component;
  throw new HTTPException(400, { message: "保險費項目不正確。" });
}
function insuranceRateSource(input: Record<string, unknown>) {
  const value = input.sourceUrl;
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > 500) throw new HTTPException(400, { message: "級距來源最多 500 字。" });
  return value.trim();
}
function insuranceRateBrackets(input: Record<string, unknown>) {
  const raw = input.brackets;
  if (!Array.isArray(raw) || raw.length > 500) throw new HTTPException(400, { message: "級距清單格式不正確。" });
  return raw.map((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new HTTPException(400, { message: `第 ${index + 1} 筆級距格式不正確。` });
    const bracket = value as Record<string, unknown>;
    const upperRaw = bracket.upperSalary;
    const upperSalary = upperRaw === undefined || upperRaw === null || upperRaw === "" ? null : integerValue(bracket, "upperSalary", "級距上限", 0, Number.MAX_SAFE_INTEGER);
    return {
      level: integerValue(bracket, "level", "級距序號", 1, 1_000_000),
      lowerSalary: integerValue(bracket, "lowerSalary", "級距下限", 0, Number.MAX_SAFE_INTEGER),
      upperSalary,
      insuredAmount: integerValue(bracket, "insuredAmount", "投保金額", 1, Number.MAX_SAFE_INTEGER),
    };
  });
}
function expectedRateContentHash(input: Record<string, unknown>) {
  const value = input.contentHash ?? input.expectedContentHash;
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) throw new HTTPException(400, { message: "級距版本識別碼不正確，請重新整理後再試。" });
  return value;
}
function insuranceStatus(input: Record<string, unknown>): "enrolled" | "withdrawn" {
  if (input.status === "enrolled" || input.status === "withdrawn") return input.status;
  throw new HTTPException(400, { message: "加退保狀態不正確。" });
}
function bonusKind(input: Record<string, unknown>): "team_performance" | "individual_performance" {
  if (input.bonusKind === "team_performance" || input.bonusKind === "individual_performance") return input.bonusKind;
  throw new HTTPException(400, { message: "績效歸屬只能是團體績效或個人績效。" });
}
function performancePeriod(input: Record<string, unknown>): "current_month" | "previous_month" {
  if (input.performancePeriod === "current_month" || input.performancePeriod === "previous_month") return input.performancePeriod;
  throw new HTTPException(400, { message: "業績期間只能是當月或前月。" });
}
function employeeUserIds(input: Record<string, unknown>, label = "指派員工"): string[] | undefined {
  if (input.employeeUserIds === undefined) return undefined;
  if (!Array.isArray(input.employeeUserIds) || input.employeeUserIds.length > 80 || input.employeeUserIds.some((value) => typeof value !== "string" || value.trim() === "" || value.length > 200) || new Set(input.employeeUserIds).size !== input.employeeUserIds.length) throw new HTTPException(400, { message: `${label}格式不正確。` });
  return input.employeeUserIds as string[];
}
function payrollEmployeeUserIds(input: Record<string, unknown>): string[] | undefined {
  return employeeUserIds(input, "指定員工清單");
}
function payrollWorkerIds(input: Record<string, unknown>): string[] | undefined {
  if (input.workerIds === undefined) return undefined;
  if (!Array.isArray(input.workerIds) || input.workerIds.length > 100 || input.workerIds.some((value) => typeof value !== "string" || value.trim() === "" || value.length > 200) || new Set(input.workerIds).size !== input.workerIds.length) throw new HTTPException(400, { message: "指定支援人員格式不正確。" });
  return input.workerIds as string[];
}
function bonusEmployeeAssignments(input: Record<string, unknown>): Array<{ employeeUserId: string; weightUnits: number }> | undefined {
  if (input.employeeAssignments === undefined) return undefined;
  if (!Array.isArray(input.employeeAssignments) || input.employeeAssignments.length > 80) throw new HTTPException(400, { message: "指派員工格式不正確。" });
  const assignments = input.employeeAssignments.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 位指派員工格式不正確。` });
    const assignment = raw as Record<string, unknown>;
    return { employeeUserId: text(assignment, "employeeUserId", "員工", 200), weightUnits: integerValue(assignment, "weightUnits", "權重", 1, 1000) };
  });
  if (new Set(assignments.map((assignment) => assignment.employeeUserId)).size !== assignments.length) throw new HTTPException(400, { message: "指派員工不可重複。" });
  return assignments;
}
function bonusScopeIds(input: Record<string, unknown>): string[] | undefined {
  if (input.scopeIds === undefined) return undefined;
  if (!Array.isArray(input.scopeIds) || input.scopeIds.length > 100 || input.scopeIds.some((value) => typeof value !== "string" || value.trim() === "" || value.length > 200) || new Set(input.scopeIds).size !== input.scopeIds.length) throw new HTTPException(400, { message: "適用 Scope 格式不正確。" });
  return input.scopeIds as string[];
}
function noteValue(input: Record<string, unknown>) {
  // 表單的空欄位送出來是 ""；text() 會把空字串當成沒填而擋下，選填的備註要跟 undefined 一樣放行。
  return nullableText(input, "note", "備註", 1000) ?? "";
}
function compensationItems(input: Record<string, unknown>) {
  if (input.items === undefined) return undefined;
  if (!Array.isArray(input.items) || input.items.length > 50) throw new HTTPException(400, { message: "薪資項目格式不正確。" });
  return input.items.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資項目格式不正確。` });
    const item = raw as Record<string, unknown>;
    const itemKind: "fixed" | "variable" | null = item.itemKind === "fixed" || item.itemKind === "variable" ? item.itemKind : null;
    if (!itemKind) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資項目類型不正確。` });
    // 沒送 amountBasis 就當成月給：舊的呼叫端與大多數津貼都是月給。
    const amountBasis = item.amountBasis === "daily" ? "daily" as const
      : item.amountBasis === "hourly" ? "hourly" as const
      : item.amountBasis === undefined || item.amountBasis === null || item.amountBasis === "monthly" ? "monthly" as const
      : null;
    if (!amountBasis) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資項目的計算單位不正確。` });
    return { itemName: text(item, "itemName", "薪資項目", 100), amountMinor: integerValue(item, "amountMinor", "薪資項目金額（分）", 0, Number.MAX_SAFE_INTEGER), itemKind, amountBasis, includeOvertime: booleanValue(item, "includeOvertime", "是否納入加班費計算", false), includeInsurance: booleanValue(item, "includeInsurance", "是否納入勞健保", false), includeTax: booleanValue(item, "includeTax", "是否計入應稅所得", true) };
  });
}
function adjustmentItems(input: Record<string, unknown>) {
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50) throw new HTTPException(400, { message: "薪資加扣項格式不正確。" });
  return input.items.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資加扣項格式不正確。` });
    const item = raw as Record<string, unknown>;
    const rawAmount = item.amountMinor;
    const amountMinor = typeof rawAmount === "number" ? rawAmount : typeof rawAmount === "string" ? Number(rawAmount) : NaN;
    if (!Number.isSafeInteger(amountMinor) || amountMinor === 0) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資加扣項金額不正確。` });
    return { itemName: text(item, "itemName", "加扣項目", 100), amountMinor };
  });
}
function payrollPeriodInput(input: Record<string, unknown>, key: string, label: string) {
  const value = text(input, key, label, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new HTTPException(400, { message: `${label}必須是 YYYY-MM。` });
  return value;
}
function periodKey(input: Record<string, unknown>) {
  return payrollPeriodInput(input, "periodKey", "計算月份");
}
function payrollRecordReference(input: Record<string, unknown>, label = "薪資發放紀錄") {
  const personKind = input.personKind === "employee" || input.personKind === "worker" ? input.personKind : null;
  if (!personKind) throw new HTTPException(400, { message: `${label}人員類型不正確。` });
  return { runId: text(input, "runId", `${label}試算`, 200), personKind, personId: text(input, "personId", `${label}人員`, 200) } as const;
}
function payrollRecordReferences(input: Record<string, unknown>) {
  if (!Array.isArray(input.records) || input.records.length < 1 || input.records.length > 100) throw new HTTPException(400, { message: "薪資發放紀錄清單不正確。" });
  const references = input.records.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆薪資發放紀錄格式不正確。` });
    return payrollRecordReference(raw as Record<string, unknown>, `第 ${index + 1} 筆`);
  });
  const keys = references.map((reference) => `${reference.runId}:${reference.personKind}:${reference.personId}`);
  if (new Set(keys).size !== keys.length) throw new HTTPException(400, { message: "薪資發放紀錄不可重複。" });
  return references;
}
function optionalInteger(input: Record<string, unknown>, key: string, label: string, min: number, max: number) {
  return input[key] === undefined ? undefined : integerValue(input, key, label, min, max);
}
function hrAdminMessage() {
  return new HTTPException(403, { message: "只有全平台 HR 管理者可以檢視或計算薪資與獎金。" });
}
function scheduleEntries(input: Record<string, unknown>) {
  if (!Array.isArray(input.entries) || input.entries.length > 1000) throw new HTTPException(400, { message: "排班清單格式不正確。" });
  return input.entries.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆排班格式不正確。` });
    const value = raw as Record<string, unknown>;
    const personKind = value.personKind === "employee" || value.personKind === "worker" ? value.personKind : null;
    if (!personKind) throw new HTTPException(400, { message: `第 ${index + 1} 筆排班人員類型不正確。` });
    const workDate = date(value, "workDate")!;
    const employmentId = personKind === "employee" ? text(value, "employmentId", "員工任職") : undefined;
    const workerId = personKind === "worker" ? text(value, "workerId", "支援人員") : undefined;
    const attendanceStatus = value.attendanceStatus === undefined ? undefined : value.attendanceStatus;
    if (attendanceStatus !== undefined && !HR_SCHEDULE_ATTENDANCE_STATUSES.includes(attendanceStatus as HrScheduleAttendanceStatus)) throw new HTTPException(400, { message: `第 ${index + 1} 筆排班出勤狀態不正確。` });
    return { personKind, employmentId, workerId, scopeId: text(value, "scopeId", "營運據點"), shiftVersionId: text(value, "shiftVersionId", "班別版本"), workDate, attendanceStatus: attendanceStatus as HrScheduleAttendanceStatus | undefined } as const;
  });
}
function scheduleChangesInput(input: Record<string, unknown>) {
  return { periodKey: periodKey(input), revision: integerValue(input, "revision", "排班版本", 0, Number.MAX_SAFE_INTEGER), entries: scheduleEntries(input), removedIds: stringArray(input, "removedIds", "移除排班", 1000), refreshIds: stringArray(input, "refreshIds", "重新套用排班", 1000) };
}
function specialWorkdayOvertimeRules(input: Record<string, unknown>) {
  const rawRules = input.overtimeRules;
  if (rawRules === undefined) return [];
  if (!Array.isArray(rawRules) || rawRules.length > 50) throw new HTTPException(400, { message: "特殊上班日加班規則格式不正確。" });
  return rawRules.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆特殊上班日加班規則格式不正確。` });
    const item = raw as Record<string, unknown>;
    const rateKind = item.rateKind === "fixed_hourly" || item.rateKind === "multiplier" ? item.rateKind : null;
    if (!rateKind) throw new HTTPException(400, { message: `第 ${index + 1} 筆特殊上班日加班計算方式不正確。` });
    const toHalfHours = item.toHalfHours === undefined || item.toHalfHours === null || item.toHalfHours === "" ? null : integerValue(item, "toHalfHours", "加班級距迄（半小時單位索引）", 1, 20_000);
    return {
      fromHalfHours: integerValue(item, "fromHalfHours", "加班級距起（半小時單位索引）", 1, 20_000),
      toHalfHours,
      rateKind,
      fixedAmountMinor: rateKind === "fixed_hourly" ? integerValue(item, "fixedAmountMinor", "固定加班時薪（分）", 0, Number.MAX_SAFE_INTEGER) : null,
      multiplierPpm: rateKind === "multiplier" ? integerValue(item, "multiplierPpm", "加班倍率（ppm）", 0, 10_000_000) : null,
    } as const;
  });
}
function specialWorkdayRule(input: Record<string, unknown>) {
  const wageKind = input.wageKind === "fixed_hourly" || input.wageKind === "multiplier" ? input.wageKind : null;
  if (!wageKind) throw new HTTPException(400, { message: "特殊上班日薪資方式不正確。" });
  const rawAllowances = input.allowances;
  if (!Array.isArray(rawAllowances) || rawAllowances.length > 50) throw new HTTPException(400, { message: "補貼項目格式不正確。" });
  const allowances = rawAllowances.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆補貼格式不正確。` });
    const item = raw as Record<string, unknown>;
    return { itemName: text(item, "itemName", "補貼項目", 100), unitAmountMinor: integerValue(item, "unitAmountMinor", "補貼單價（分）", 0, Number.MAX_SAFE_INTEGER) };
  });
  if (input.workSource !== undefined) throw new HTTPException(400, { message: "特殊上班日工時來源由系統依人員類型決定，不可由請求指定。" });
  return { name: text(input, "name", "規則名稱", 100), validFrom: date(input, "validFrom")!, validTo: date(input, "validTo", true), wageKind, fixedAmountMinor: wageKind === "fixed_hourly" ? integerValue(input, "fixedAmountMinor", "固定每小時金額（分）", 0, Number.MAX_SAFE_INTEGER) : null, multiplierPpm: wageKind === "multiplier" ? integerValue(input, "multiplierPpm", "薪資倍率（ppm）", 0, 10_000_000) : null, note: noteValue(input), allowances, overtimeRules: specialWorkdayOvertimeRules(input) } as const;
}
function specialAllowanceQuantities(input: Record<string, unknown>, assignmentIndex: number) {
  if (input.allowanceQuantities === undefined) return undefined;
  if (!Array.isArray(input.allowanceQuantities) || input.allowanceQuantities.length > 50) throw new HTTPException(400, { message: `第 ${assignmentIndex + 1} 筆補貼數量格式不正確。` });
  return input.allowanceQuantities.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${assignmentIndex + 1} 筆第 ${index + 1} 個補貼數量格式不正確。` });
    const item = raw as Record<string, unknown>;
    return { allowanceId: text(item, "allowanceId", "補貼項目", 200), quantity: integerValue(item, "quantity", "補貼數量", 0, Number.MAX_SAFE_INTEGER) };
  });
}
function specialAssignment(raw: unknown, index: number) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆套用資料不正確。` });
  const item = raw as Record<string, unknown>;
  const targetCount = [item.employmentId, item.workerId].filter((value) => typeof value === "string" && value.length > 0).length;
  if (targetCount !== 1) throw new HTTPException(400, { message: `第 ${index + 1} 筆必須指定一位員工或支援人員。` });
  const allowanceQuantities = specialAllowanceQuantities(item, index);
  const hasLegacyQuantity = item.allowanceQuantity !== undefined;
  if (allowanceQuantities === undefined && !hasLegacyQuantity || allowanceQuantities !== undefined && hasLegacyQuantity) throw new HTTPException(400, { message: `第 ${index + 1} 筆請提供各補貼數量，或使用舊版的共用補貼數量，不能同時提供。` });
  return {
    employmentId: typeof item.employmentId === "string" && item.employmentId.length > 0 ? item.employmentId : undefined,
    workerId: typeof item.workerId === "string" && item.workerId.length > 0 ? item.workerId : undefined,
    workDate: date(item, "workDate")!,
    allowanceQuantities,
    allowanceQuantity: hasLegacyQuantity ? integerValue(item, "allowanceQuantity", "補貼數量", 0, Number.MAX_SAFE_INTEGER) : undefined,
  };
}
function specialAssignments(input: Record<string, unknown>) {
  if (!Array.isArray(input.assignments) || !input.assignments.length || input.assignments.length > 1000) throw new HTTPException(400, { message: "特殊上班日套用清單格式不正確。" });
  return input.assignments.map((raw, index) => specialAssignment(raw, index));
}
function dateTimeValue(input: Record<string, unknown>, key: string, label: string) {
  const value = text(input, key, label, 19);
  if (!/^\d{4}-\d{2}-\d{2}(?: |T)\d{2}:\d{2}(?::\d{2})?$/.test(value)) throw new HTTPException(400, { message: `${label}格式必須是台北時間 YYYY-MM-DD HH:mm[:ss]。` });
  const normalized = value.replace("T", " ").length === 16 ? `${value.replace("T", " ")}:00` : value.replace("T", " ");
  try {
    return taipeiWallClockToUtc(normalized);
  } catch {
    throw new HTTPException(400, { message: `${label}不是有效的台北時間。` });
  }
}
function optionalDateTimeValue(input: Record<string, unknown>, key: string, label: string) {
  if (input[key] === undefined || input[key] === null || input[key] === "") return undefined;
  return dateTimeValue(input, key, label);
}
/**
 * 審核者畫面上那一筆申請的版本。核准與駁回一律要帶：選填的話，保護有沒有生效就看每個畫面記不記得送，
 * 漏送的那一個會照最新內容寫入，而審核者看的是舊的。
 */
function reviewerRevision(input: Record<string, unknown>) {
  if (input.revision === undefined || input.revision === null) throw new HTTPException(400, { message: "請重新整理後再審核：審核時必須帶上申請的版本。" });
  return integerValue(input, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER);
}
/** 管理端代為取消時畫面上的版本。已核准的申請不能再被申請人修改，所以沒送就不比對。 */
function cancellationRevision(input: Record<string, unknown>) {
  return input.revision === undefined || input.revision === null ? undefined : integerValue(input, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER);
}
/** 管理端的 review 路由也接受 decision=cancelled：那是取消，不是審核，版本照取消的規則。 */
function decisionRevision(decision: string, input: Record<string, unknown>) {
  return decision === "cancelled" ? cancellationRevision(input) : reviewerRevision(input);
}
/**
 * 取消原本不帶 body，所以空的請求要接受。但只有「空的」才算沒帶：格式壞掉的 JSON 照樣回 400，
 * 不然一個被截斷的請求會悄悄變成不比對版本的取消。
 */
async function optionalBody(c: { req: { text: () => Promise<string> } }): Promise<Record<string, unknown>> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HTTPException(400, { message: "請求內容不是有效的 JSON。" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HTTPException(400, { message: "請求內容格式不正確。" });
  return parsed as Record<string, unknown>;
}
function reviewComment(input: Record<string, unknown>) {
  return input.comment === undefined || input.comment === null || input.comment === "" ? "" : text(input, "comment", "審核意見", 1000);
}
/** 審核者在確認框裡看到的那幾筆與版本；伺服器只核准跟這份一模一樣的集合。 */
function overtimeBatchExpectation(input: Record<string, unknown>) {
  if (!Array.isArray(input.requests)) throw new HTTPException(400, { message: "整批核准的申請清單格式不正確。" });
  return input.requests.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") throw new HTTPException(400, { message: "整批核准的申請清單格式不正確。" });
    const values = entry as Record<string, unknown>;
    return { id: text(values, "id", "加班申請", 100), revision: integerValue(values, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER) };
  });
}
function overtimeSettlementKind(input: Record<string, unknown>) {
  const settlementKind = input.settlementKind === "pay" || input.settlementKind === "compensatory" ? input.settlementKind : null;
  if (!settlementKind) throw new HTTPException(400, { message: "加班結算方式不正確。" });
  return settlementKind;
}
function overtimeTarget(input: Record<string, unknown>, forcedEmployeeUserId?: string) {
  const employeeUserId = forcedEmployeeUserId ?? (input.employeeUserId === undefined ? undefined : text(input, "employeeUserId", "員工", 200));
  const workerId = input.workerId === undefined ? undefined : text(input, "workerId", "支援人員", 200);
  if ((employeeUserId === undefined) === (workerId === undefined)) throw new HTTPException(400, { message: "加班申請必須指定一位正式員工或支援人員。" });
  return { employeeUserId, workerId } as const;
}
function overtimeBatchInput(input: Record<string, unknown>, forcedEmployeeUserId?: string) {
  const target = overtimeTarget(input, forcedEmployeeUserId);
  if (target.workerId && input.ratePpm !== undefined) throw new HTTPException(400, { message: "支援人員加班倍率由敘薪版本或制度決定，不可由申請人指定。" });
  if (!Array.isArray(input.entries)) throw new HTTPException(400, { message: "請至少選擇一天加班。" });
  const entries = input.entries.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") throw new HTTPException(400, { message: "加班時段格式不正確。" });
    const values = entry as Record<string, unknown>;
    return { requestedStart: dateTimeValue(values, "requestedStart", "加班開始"), requestedEnd: dateTimeValue(values, "requestedEnd", "加班結束"), scopeId: nullableText(values, "scopeId", "營運據點") };
  });
  return { ...target, scopeId: nullableText(input, "scopeId", "營運據點"), settlementKind: overtimeSettlementKind(input), reason: nullableText(input, "reason", "加班原因", 1000) ?? "", entries } as const;
}
function overtimeInput(input: Record<string, unknown>, forcedEmployeeUserId?: string) {
  const settlementKind = overtimeSettlementKind(input);
  const target = overtimeTarget(input, forcedEmployeeUserId);
  const ratePpm = input.ratePpm === undefined ? undefined : integerValue(input, "ratePpm", "已確認加班倍率（ppm）", 0, 10_000_000);
  if (target.workerId && ratePpm !== undefined) throw new HTTPException(400, { message: "支援人員加班倍率由敘薪版本或制度決定，不可由申請人指定。" });
  return { ...target, scopeId: nullableText(input, "scopeId", "營運據點"), requestedStart: dateTimeValue(input, "requestedStart", "加班開始"), requestedEnd: dateTimeValue(input, "requestedEnd", "加班結束"), settlementKind, ratePpm, revision: input.revision === undefined ? undefined : integerValue(input, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER), reason: nullableText(input, "reason", "加班原因", 1000) ?? "" } as const;
}
function leaveDateTimeValue(input: Record<string, unknown>, key: "startsAt" | "endsAt", alias: "startAt" | "endAt", label: string) {
  const raw = input[key] ?? input[alias];
  return dateTimeValue({ [key]: raw }, key, label);
}
function leaveDurationInput(input: Record<string, unknown>, employeeUserId: string) {
  return {
    employeeUserId,
    ...(input.leaveTypeId === undefined ? {} : { leaveTypeId: text(input, "leaveTypeId", "假別", 200) }),
    startsAt: leaveDateTimeValue(input, "startsAt", "startAt", "請假開始時間"),
    endsAt: leaveDateTimeValue(input, "endsAt", "endAt", "請假結束時間"),
  } as const;
}
function leaveRequestInput(input: Record<string, unknown>, employeeUserId: string) {
  return {
    ...leaveDurationInput(input, employeeUserId),
    leaveTypeId: text(input, "leaveTypeId", "假別"),
    reason: nullableText(input, "reason", "請假原因", 1000) ?? "",
    revision: input.revision === undefined ? undefined : integerValue(input, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER),
  } as const;
}
function leaveTypeInput(input: Record<string, unknown>) {
  const leaveKind = input.leaveKind === undefined ? "other" : input.leaveKind === "annual" ? "annual" : input.leaveKind === "grant" ? "grant" : input.leaveKind === "other" ? "other" : null;
  if (!leaveKind) throw new HTTPException(400, { message: "假別類型不正確。" });
  return {
    name: text(input, "name", "假別名稱", 80),
    leaveKind,
    scheduleCheckRequired: booleanValue(input, "scheduleCheckRequired", "班表檢查", true),
    defaultPayRatePpm: integerValue(input, "defaultPayRatePpm", "預設給薪比例（ppm）", 0, 1_000_000),
  } as const;
}
function secondsFromTime(input: Record<string, unknown>, key: string) {
  const value = text(input, key, key === "startTime" ? "開始時間" : "結束時間", 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new HTTPException(400, { message: "班別時間必須是有效的 HH:mm。" });
  const hour = Number(value.slice(0, 2));
  const minute = Number(value.slice(3, 5));
  return hour * 3600 + minute * 60;
}
/** 未指定休息時維持歷史相容值 0；管理端班別表單會明確送出休息分鐘，避免偷偷改變既有計薪規則。 */
function defaultShiftMinutes(input: Record<string, unknown>) {
  const start = secondsFromTime(input, "startTime");
  const end = secondsFromTime(input, "endTime");
  const durationMinutes = (end - start) / 60;
  const breakMinutes = input.breakMinutes === undefined ? 0 : integerValue(input, "breakMinutes", "休息時間", 0, durationMinutes);
  const standardMinutes = input.standardMinutes === undefined ? durationMinutes - breakMinutes : integerValue(input, "standardMinutes", "計薪工時", 0, durationMinutes - breakMinutes);
  return { start, end, standardMinutes, breakMinutes };
}
/** 共用時間加上個別星期的覆蓋；共用時間必填由 packages/db 驗證。 */
function shiftTimes(input: Record<string, unknown>): HrShiftTime[] {
  const value = input.times;
  if (!Array.isArray(value) || !value.length || value.length > 8) throw new HTTPException(400, { message: "班別時間格式不正確。" });
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new HTTPException(400, { message: "班別時間格式不正確。" });
    const entry = item as Record<string, unknown>;
    if (!isHrShiftDayKey(entry.dayType) || entry.dayType.startsWith("legacy_")) throw new HTTPException(400, { message: "班別的日期類型不正確。" });
    const defaults = defaultShiftMinutes(entry);
    const requiredHeadcount = entry.requiredHeadcount === undefined ? undefined : integerValue(entry, "requiredHeadcount", "需求人力", 1, 100);
    return { dayType: entry.dayType, startSecond: defaults.start, endSecond: defaults.end, standardMinutes: defaults.standardMinutes, breakMinutes: defaults.breakMinutes, requiredHeadcount };
  });
}
/**
 * 前端讀到的那幾天。伺服器拿它跟 DB 現況比對，對不上就是中間有人改過。
 *
 * 沒送就是不檢查：匯入本來就打算整年換掉，硬要它先讀一次只是多一趟。
 */
function knownDates(input: Record<string, unknown>): string[] | undefined {
  const value = input.knownDates;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 366 || value.some((item) => typeof item !== "string")) throw new HTTPException(400, { message: "行事曆格式不正確。" });
  return value as string[];
}
function calendarYear(value: string) {
  const year = Number(value);
  if (!/^\d{4}$/.test(value) || !Number.isInteger(year)) throw new HTTPException(400, { message: "行事曆年份不正確。" });
  return year;
}
/**
 * 行事曆送上來的日子；這裡只檢查形狀，哪些要寫成列由 packages/db 決定。
 *
 * 上限跟著路由走：月是 31，年是 366。寫死 31 的話整年那條路會在例外累積到 32 天時
 * 永遠存不起來——光 2026 年匯入就有 16 筆，再加災防停班與公司自訂假很快就破——
 * 而且匯入本身繞過這個檢查，等於做得出一個畫面自己救不回來的狀態。
 */
function calendarDays(input: Record<string, unknown>, maxDays: number): HrCalendarDayInput[] {
  const value = input.days;
  if (!Array.isArray(value) || value.length > maxDays) throw new HTTPException(400, { message: "行事曆格式不正確。" });
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new HTTPException(400, { message: "行事曆格式不正確。" });
    const entry = item as Record<string, unknown>;
    if (!isHrDayType(entry.dayType)) throw new HTTPException(400, { message: "行事曆的日期類型不正確。" });
    if (typeof entry.date !== "string" || typeof entry.name !== "string") throw new HTTPException(400, { message: "行事曆格式不正確。" });
    const specialKind = entry.specialKind === undefined || entry.specialKind === null || entry.specialKind === "" ? "none" : entry.specialKind;
    if (!isHrCalendarSpecialKind(specialKind)) throw new HTTPException(400, { message: "行事曆的特殊標記不正確。" });
    const specialScopeIds = entry.specialScopeIds === undefined || entry.specialScopeIds === null ? [] : entry.specialScopeIds;
    if (!Array.isArray(specialScopeIds) || specialScopeIds.length > 100 || specialScopeIds.some((value) => typeof value !== "string" || value.trim() === "" || value.length > 200) || new Set(specialScopeIds).size !== specialScopeIds.length) throw new HTTPException(400, { message: "災防停班的適用門市／地區不正確。" });
    return { date: entry.date, dayType: entry.dayType, name: entry.name, specialKind, specialScopeIds };
  });
}
function stringArray(input: Record<string, unknown>, key: string, label: string, maxItems = 100) {
  const value = input[key];
  if (!Array.isArray(value) || value.length > maxItems || value.some((item) => typeof item !== "string" || !item.trim() || item.length > 100)) throw new HTTPException(400, { message: `${label}格式不正確。` });
  return value as string[];
}
function overtimeRequestIds(input: Record<string, unknown>) {
  const ids = stringArray(input, "ids", "取消加班申請清單", MAX_OVERTIME_CANCELLATION_ENTRIES);
  if (!ids.length || new Set(ids).size !== ids.length) throw new HTTPException(400, { message: "取消加班申請清單不可空白或重複。" });
  return ids;
}
function attendanceAssignmentsToEnd(input: Record<string, unknown>) {
  const value = input.assignmentsToEnd;
  if (!Array.isArray(value) || value.length > 100) throw new HTTPException(400, { message: "要結束的辦公位置指派格式不正確。" });
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new HTTPException(400, { message: "要結束的辦公位置指派格式不正確。" });
    const assignment = item as Record<string, unknown>;
    return { id: text(assignment, "id", "辦公位置指派"), revision: integerValue(assignment, "revision", "版本", 1, Number.MAX_SAFE_INTEGER) };
  });
}
function nextTaipeiDate(value: string) {
  return formatTaipeiDate(new Date(`${value}T00:00:00.000Z`).getTime() + 86_400_000);
}

function isLineLiffBootstrapPath(path: string) {
  return path === `${DEVICE_COOKIE_PATH}/liff-session`;
}

function isSelfServicePath(path: string) {
  return path === DEVICE_COOKIE_PATH || path.startsWith(`${DEVICE_COOKIE_PATH}/`);
}

function requireLineLiffChannelId(env: AppEnv["Bindings"]): string {
  const channelId = env.LINE_LIFF_CHANNEL_ID?.trim();
  if (!channelId) throw new HTTPException(503, { message: "LINE 打卡尚未完成伺服器設定，請聯絡管理者。" });
  return channelId;
}

async function verifiedLineIdentity(idToken: string, channelId: string) {
  try {
    return await verifyLineIdToken(idToken, channelId);
  } catch (error) {
    if (error instanceof LineLiffError) throw new HTTPException(error.status, { message: error.message });
    throw error;
  }
}

export const hr = new Hono<AppEnv>()
  // LINE bootstrap 僅接受已驗證 ID token；本人 API 可用受限 LIFF device session，其餘仍需一般 session。
  .use("*", (c, next) => isLineLiffBootstrapPath(c.req.path) ? next() : isSelfServicePath(c.req.path) ? requireSelfAuth(c, next) : requireAuth(c, next))
  .use("*", async (c, next) => {
    if (isLineLiffBootstrapPath(c.req.path) || !isSelfServicePath(c.req.path)) return next();
    const worker = await getHrWorkerAccount(c.get("db"), c.get("user").id);
    if (!worker) return next();
    const path = c.req.path.replace(/^\/api\/hr/, "");
    const logout = path === "/me/device" && c.req.method === "DELETE";
    if (worker.archivedAt !== null && !logout) throw new HTTPException(403, { message: "支援人員已停用，無法使用本人功能。" });
    const allowed = c.req.method === "GET" && /^\/me\/(session|clock-events|attendance-calendar|attendance-map(?:\/locations)?|payroll-history(?:\/[^/]+\/[^/]+)?|my-schedules|expense-options|expenses|expenses\/[^/]+\/(?:receipts\/[^/]+|history)|notifications)$/.test(path)
      || c.req.method === "POST" && (["/me/device", "/me/clock-events", "/me/attendance-location/check", "/me/expenses", "/me/notifications/read-all"].includes(path) || /^\/me\/(expenses\/[^/]+\/(?:cancel|edit)|notifications\/[^/]+\/read)$/.test(path))
      || c.req.method === "DELETE" && ["/me/device", "/me/liff-link"].includes(path);
    if (!allowed) throw new HTTPException(403, { message: "支援人員目前僅開放打卡、已發放薪資袋、報帳與報帳通知。" });
    return next();
  })
  .onError((error, c) => {
    if (error instanceof AccountingError) return c.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    if (error instanceof HrError || error instanceof HrRfidError || error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    throw error;
  })
  .post("/me/liff-session", async (c) => {
    const input = await body(c);
    const channelId = requireLineLiffChannelId(c.env);
    const identity = await verifiedLineIdentity(text(input, "idToken", "LINE 登入憑證", 16_000), channelId);
    const userId = await findUserByLineIdentity(c.get("db"), identity);
    const rawDevice = readCookie(c.req.header("Cookie"), DEVICE_SESSION_COOKIE);

    if (!userId) {
      await revokeDeviceSession(c.get("db"), rawDevice);
      c.header("Set-Cookie", clearDeviceCookie(), { append: true });
      c.header("Set-Cookie", await createLineLinkIntentCookie(identity, c.env.AUTH_SESSION_SECRET), { append: true });
      return c.json({ linked: false });
    }

    const user = await loadAuthUser(c.get("db"), { id: userId });
    if (!user || user.status !== "active" || !await isHrSelfServiceUser(c.get("db"), userId)) {
      await revokeDeviceSession(c.get("db"), rawDevice);
      c.header("Set-Cookie", clearDeviceCookie(), { append: true });
      throw new HTTPException(403, { message: "LINE 打卡僅限在職員工使用。" });
    }

    const currentDevice = await useDeviceSession(c.get("db"), rawDevice);
    if (currentDevice?.userId === userId && currentDevice.authMethod === "line_liff") {
      if (currentDevice.renewed) c.header("Set-Cookie", deviceCookie(currentDevice.renewed), { append: true });
    } else {
      if (rawDevice) await revokeDeviceSession(c.get("db"), rawDevice);
      const token = await createLineLiffSession(c.get("db"), userId, c.req.header("User-Agent") ?? "", identity);
      if (!token) throw new HTTPException(409, { message: "LINE 綁定已變更，請重新從 LINE 開啟打卡頁。" });
      c.header("Set-Cookie", deviceCookie(token), { append: true });
    }

    const claims = await verifySession(readCookie(c.req.header("Cookie"), SESSION_COOKIE), c.env.AUTH_SESSION_SECRET);
    if (claims && claims.userId !== userId) c.header("Set-Cookie", clearCookie(SESSION_COOKIE, "/", c.env.AUTH_COOKIE_DOMAIN), { append: true });
    c.header("Set-Cookie", clearLineLinkIntentCookie(), { append: true });
    return c.json({ linked: true });
  })
  .get("/liff/link", async (c) => {
    const userId = c.get("user").id;
    const link = await getLineAccountLink(c.get("db"), userId);
    const channelId = c.env.LINE_LIFF_CHANNEL_ID?.trim() ?? "";
    const intent = await readLineLinkIntent(readCookie(c.req.header("Cookie"), LINE_LIFF_INTENT_COOKIE), c.env.AUTH_SESSION_SECRET, channelId);
    const replaceRequired = Boolean(link && intent && (await findUserByLineIdentity(c.get("db"), intent)) !== userId);
    return c.json({ linked: Boolean(link), pending: Boolean(intent), replaceRequired });
  })
  .post("/liff/link", async (c) => {
    const input = await body(c);
    const channelId = requireLineLiffChannelId(c.env);
    const rawIntent = readCookie(c.req.header("Cookie"), LINE_LIFF_INTENT_COOKIE);
    const intent = await readLineLinkIntent(rawIntent, c.env.AUTH_SESSION_SECRET, channelId);
    if (input.idToken !== undefined && typeof input.idToken !== "string") throw new HTTPException(400, { message: "LINE 登入憑證格式不正確。" });
    if (input.replaceExisting !== undefined && typeof input.replaceExisting !== "boolean") throw new HTTPException(400, { message: "LINE 替換綁定設定格式不正確。" });
    const replaceExisting = input.replaceExisting === true;
    const idToken = typeof input.idToken === "string" && input.idToken.trim() ? text(input, "idToken", "LINE 登入憑證", 16_000) : null;
    const identity = idToken ? await verifiedLineIdentity(idToken, channelId) : intent;
    if (!identity) throw new HTTPException(400, { message: "LINE 綁定驗證已逾時，請重新從 LINE 開啟打卡頁。" });
    if (intent && idToken && (identity.channelId !== intent.channelId || identity.lineUserId !== intent.lineUserId)) {
      throw new HTTPException(400, { message: "LINE 身分與本次登入流程不一致，請重新開始綁定。" });
    }
    const userId = c.get("user").id;
    if (!await isHrSelfServiceUser(c.get("db"), userId)) throw new HTTPException(403, { message: "LINE 打卡僅限在職員工使用。" });
    const linked = replaceExisting
      ? await replaceLineAccount(c.get("db"), userId, identity)
      : await linkLineAccount(c.get("db"), userId, identity);
    if (linked === "conflict") throw new HTTPException(409, { message: "此 LINE 或平台帳號已綁定其他身分，請聯絡 HR 管理者處理。" });

    // 冪等重試可能尚未收到上次的 cookie；成功確認綁定必須同時交付 LIFF session。
    const token = await createLineLiffSession(c.get("db"), userId, c.req.header("User-Agent") ?? "", identity);
    if (!token) throw new HTTPException(409, { message: "LINE 綁定已變更，請重新從 LINE 開啟打卡頁。" });
    c.header("Set-Cookie", deviceCookie(token), { append: true });
    c.header("Set-Cookie", clearLineLinkIntentCookie(), { append: true });
    return c.json({ linked: true }, linked === "created" ? 201 : 200);
  })
  .delete("/me/liff-link", async (c) => {
    const userId = c.get("user").id;
    await unlinkLineAccount(c.get("db"), userId);
    if (c.get("lineLiffSession")) c.header("Set-Cookie", clearDeviceCookie(), { append: true });
    return c.json({ unlinked: true });
  })
  .get("/me/session", async (c) => c.json({ ...await sessionUserPayload(c.get("db"), c.get("user")), deviceRemembered: c.get("deviceSession"), lineLiffAuthenticated: c.get("lineLiffSession") }))
  .get("/me/notifications", async (c) => {
    const limit = c.req.query("limit") === undefined ? 50 : calendarNumber(c.req.query("limit"), 50, "通知筆數", 1, 100);
    // 支援人員只開報帳，通知也只給報帳的；其他種類就算有也不從這裡漏出去。
    const worker = await getHrWorkerAccount(c.get("db"), c.get("user").id);
    return c.json(await listHrNotifications(c.get("db"), c.get("user").id, limit, worker ? ["expense"] : undefined));
  })
  .post("/me/notifications/:id/read", async (c) => c.json(await markHrNotificationRead(c.get("db"), c.req.param("id"), c.get("user").id)))
  .post("/me/notifications/read-all", async (c) => c.json(await markAllHrNotificationsRead(c.get("db"), c.get("user").id)))
  .get("/me/payroll-history", async (c) => c.json({ records: await listHrPayrollSelfHistory(c.get("db"), c.get("user").id) }))
  .get("/me/payroll-history/:runId/:employmentId", async (c) => c.json({ detail: await getHrPayrollSelfDetail(c.get("db"), c.get("user").id, c.req.param("runId"), c.req.param("employmentId")) }))
  /*
   * 記住這台手機。只接受 12 小時 session 發：裝置 cookie 能自己再發一台的話，
   * 被偷的那台撤銷之後，它早先替自己發出去的另一台還活著。
   */
  .post("/me/device", async (c) => {
    if (c.get("deviceSession")) return c.json({ ok: true });
    const token = await createDeviceSession(c.get("db"), c.get("user").id, c.req.header("User-Agent") ?? "");
    c.header("Set-Cookie", deviceCookie(token), { append: true });
    return c.json({ ok: true }, 201);
  })
  /** HR app 的登出：撤銷這台，並一起清掉 session，不然下一次打開又會被自動記住。 */
  .delete("/me/device", async (c) => {
    await revokeDeviceSession(c.get("db"), readCookie(c.req.header("Cookie"), DEVICE_SESSION_COOKIE));
    c.header("Set-Cookie", clearDeviceCookie(), { append: true });
    c.header("Set-Cookie", clearCookie(SESSION_COOKIE, "/", c.env.AUTH_COOKIE_DOMAIN), { append: true });
    return c.json({ ok: true });
  })
  // 本人資格來自員工關聯而不是手動授權；requireAuth 仍每次檢查帳號是否啟用。
  .get("/me", async (c) => c.json({ profile: await getHrSelf(c.get("db"), c.get("user").id) }))
  // 報公帳的送件端。邏輯在 packages/db/src/accounting-expenses.ts；照片的 R2 生命週期在 expense-receipts.ts。
  .get("/me/expense-options", async (c) => {
    await resolveExpenseSubmitter(c.get("db"), c.get("user").id);
    return c.json(await listExpenseFormOptions(c.get("db")));
  })
  .get("/me/expenses", async (c) => c.json({ expenses: await listMyExpenses(c.get("db"), c.get("user").id) }))
  .post("/me/expenses", expenseBodyLimit, async (c) => submitMyExpense(c))
  .post("/me/expenses/:id/cancel", async (c) => {
    const input = await body(c);
    const revision = input.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) throw new HTTPException(400, { message: "請提供有效版本，並重新整理後操作。" });
    return c.json(await cancelMyExpense(c.get("db"), c.get("user").id, c.req.param("id"), revision));
  })
  .get("/me/expenses/:id/receipts/:receiptId", async (c) => readMyExpenseReceipt(c, c.req.param("id"), c.req.param("receiptId")))
  // 待審核時送件人可以改自己的單；修改紀錄只給本人看（會計在 /api/accounting 看）。
  .post("/me/expenses/:id/edit", expenseBodyLimit, async (c) => editMyExpense(c, c.req.param("id")))
  .get("/me/expenses/:id/history", async (c) => {
    if (!await isMyExpense(c.get("db"), c.get("user").id, c.req.param("id"))) throw new HTTPException(404, { message: "找不到這張報帳單。" });
    return c.json({ history: await listExpenseEditHistory(c.get("db"), c.req.param("id")) });
  })
  .get("/me/photo", async (c) => {
    const employee = await requireHrSelfEmployment(c.get("db"), c.get("user").id);
    return readEmployeePhoto(c, employee.employmentId);
  })
  .post("/me/photo", employeePhotoBodyLimit, async (c) => uploadEmployeePhoto(c, await requireHrSelfEmployment(c.get("db"), c.get("user").id)))
  .delete("/me/photo", async (c) => {
    const employee = await requireHrSelfEmployment(c.get("db"), c.get("user").id);
    return removeEmployeePhoto(c, employee.employmentId, revision(await body(c)));
  })
  .get("/overview", async (c) => {
    const user = c.get("user");
    const canViewOverview = (["hr:employee:read", "hr:office:read", "hr:schedule:read", "hr:payroll:read", "hr:bonus:read"] as const).some((permission) => can(user, permission));
    if (!canViewOverview || !await isHrAdministrator(c.get("db"), user.id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以檢視 HRIS 概覽。" });
    return c.json(await getHrOverview(c.get("db")));
  })
  .get("/me/schedule-scopes", async (c) => c.json({ scopes: await listHrManagedScheduleScopes(c.get("db"), c.get("user").id) }))
  .get("/me/my-schedules", async (c) => c.json(await getHrSelfSchedule(c.get("db"), c.get("user").id, c.req.query("periodKey") ?? "", c.req.query("scopeId"))))
  .get("/me/schedules", async (c) => {
    const key = c.req.query("periodKey") ?? "";
    const scopeId = c.req.query("scopeId") ?? "";
    return c.json(await getHrManagedSchedule(c.get("db"), c.get("user").id, key, scopeId));
  })
  .patch("/me/schedules", async (c) => {
    const input = await body(c);
    return c.json(await saveHrManagedSchedule(c.get("db"), text(input, "scopeId", "營運據點"), scheduleChangesInput(input), c.get("user")));
  })
  .post("/me/schedules/lock", async (c) => {
    const input = await body(c);
    return c.json(await setHrManagedScheduleLock(c.get("db"), text(input, "periodKey", "月份", 7), text(input, "scopeId", "營運據點"), c.get("user"), {
      revision: integerValue(input, "revision", "鎖定版本", 0, Number.MAX_SAFE_INTEGER),
      locked: booleanValue(input, "locked", "鎖定狀態"),
    }));
  })
  .get("/me/clock-events", async (c) => c.json(await getHrClockStatus(c.get("db"), c.get("user").id, { requireGeolocation: c.get("lineLiffSession") })))
  .get("/me/attendance-calendar", async (c) => {
    const fallback = currentTaipeiYearMonth();
    const year = calendarNumber(c.req.query("year"), fallback.year, "年份", 1900, 9999);
    const month = calendarNumber(c.req.query("month"), fallback.month, "月份", 1, 12);
    return c.json(await getHrClockCalendar(c.get("db"), c.get("user").id, year, month));
  })
  .post("/me/attendance-location/check", async (c) => {
    const input = await body(c);
    const latitudeE7 = coordinate(input, "latitude", "緯度", 90);
    const longitudeE7 = coordinate(input, "longitude", "經度", 180);
    if (latitudeE7 === null || longitudeE7 === null) throw new HTTPException(400, { message: "請先取得完整的目前定位。" });
    return c.json(await checkHrClockLocation(c.get("db"), c.get("user").id, latitudeE7, longitudeE7, { requireGeolocation: c.get("lineLiffSession") }));
  })
  .get("/me/attendance-map/locations", async (c) => c.json({ locations: await getHrClockMapCenters(c.get("db"), c.get("user").id) }))
  .get("/me/attendance-map", async (c) => {
    const apiKey = c.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) throw new HTTPException(503, { message: "尚未設定 Google Maps 地圖服務，請聯絡管理者。" });
    const centers = await getHrClockMapCenters(c.get("db"), c.get("user").id);
    if (!centers.length) throw new HTTPException(404, { message: "目前沒有可顯示的辦公位置地圖。" });
    const mapUrl = new URL("https://maps.googleapis.com/maps/api/staticmap");
    const center = centers[0]!;
    mapUrl.searchParams.set("center", `${center.latitude},${center.longitude}`);
    mapUrl.searchParams.set("zoom", centers.length === 1 ? "16" : "12");
    mapUrl.searchParams.set("size", "640x320");
    mapUrl.searchParams.set("scale", "2");
    mapUrl.searchParams.set("maptype", "roadmap");
    for (const location of centers) mapUrl.searchParams.append("markers", `color:red|${location.latitude},${location.longitude}`);
    mapUrl.searchParams.set("key", apiKey);
    const response = await fetch(mapUrl);
    if (!response.ok) throw new HTTPException(502, { message: "Google Maps 地圖服務暫時無法使用。" });
    return new Response(response.body, { headers: { "Content-Type": response.headers.get("content-type") ?? "image/png", "Cache-Control": "private, max-age=300" } });
  })
  .post("/me/clock-events", async (c) => {
    const input = await body(c);
    const latitudeE7 = coordinate(input, "latitude", "緯度", 90);
    const longitudeE7 = coordinate(input, "longitude", "經度", 180);
    if ((latitudeE7 === null) !== (longitudeE7 === null)) throw new HTTPException(400, { message: "定位座標格式不完整，請重新定位。" });
    const result = await createHrClockEvent(c.get("db"), {
      userId: c.get("user").id,
      idempotencyKey: text(input, "idempotencyKey", "請求識別碼", 200),
      latitudeE7,
      longitudeE7,
      sourceKind: c.get("lineLiffSession") ? "line" : "portal",
    }, c.get("user"));
    return c.json(result, result.idempotent ? 200 : 201);
  })
  .get("/me/overtime", async (c) => {
    const user = c.get("user");
    const allowAny = can(user, "hr:request:review");
    return c.json({ requests: await listHrOvertimeRequests(c.get("db"), user.id), reviewRequests: await listHrOvertimeReviewRequests(c.get("db"), user.id, allowAny) });
  })
  .post("/me/overtime", async (c) => c.json(await createHrOvertimeRequest(c.get("db"), overtimeInput(await body(c), c.get("user").id), c.get("user")), 201))
  .post("/me/overtime/batch", async (c) => c.json(await createHrOvertimeRequests(c.get("db"), overtimeBatchInput(await body(c), c.get("user").id), c.get("user")), 201))
  .get("/me/overtime-days", async (c) => {
    const query = { startsOn: c.req.query("startsOn"), endsOn: c.req.query("endsOn") };
    return c.json({ days: await listHrOvertimeDays(c.get("db"), { employeeUserId: c.get("user").id, startsOn: date(query, "startsOn")!, endsOn: date(query, "endsOn")! }) });
  })
  .patch("/me/overtime/:id", async (c) => c.json(await updateHrOvertimeRequest(c.get("db"), c.req.param("id"), overtimeInput(await body(c), c.get("user").id), c.get("user"))))
  .post("/me/overtime/:id/cancel", async (c) => c.json(await cancelHrOvertimeRequest(c.get("db"), c.req.param("id"), c.get("user"))))
  .post("/me/overtime/batches/:batchId/approve", async (c) => {
    const input = await body(c);
    const comment = reviewComment(input);
    return c.json(await approveHrOvertimeBatch(c.get("db"), c.req.param("batchId"), overtimeBatchExpectation(input), comment, c.get("user"), { allowAny: can(c.get("user"), "hr:request:review") }));
  })
  .post("/me/overtime/:id/review", async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "加班審核結果不正確。" });
    const comment = reviewComment(input);
    return c.json(await reviewHrOvertimeRequest(c.get("db"), c.req.param("id"), decision, comment, c.get("user"), undefined, { allowAny: can(c.get("user"), "hr:request:review"), expectedRevision: reviewerRevision(input) }));
  })
  .get("/overtime", requirePermission("hr:request:review"), async (c) => c.json({ requests: await listHrOvertimeRequests(c.get("db"), undefined, true) }))
  .get("/me/leave-types", async (c) => {
    const asOfDate = c.req.query("asOfDate");
    if (asOfDate !== undefined) date({ date: asOfDate }, "date");
    return c.json({ leaveTypes: await listHrSelfLeaveTypeOptions(c.get("db"), c.get("user").id, asOfDate) });
  })
  .get("/me/annual-leave", async (c) => c.json({ periods: await listHrSelfAnnualLeave(c.get("db"), c.get("user").id) }))
  .get("/me/leave-months", async (c) => {
    // 沒帶年份時不在這裡補「今年」：台北時間的今年由 packages/db 決定，只留一個來源。
    const rawYear = c.req.query("year");
    const year = rawYear === undefined ? undefined : calendarNumber(rawYear, 0, "年份", 1900, 9999);
    return c.json(await getHrSelfLeaveMonths(c.get("db"), c.get("user").id, { year }));
  })
  .get("/me/leave-requests", async (c) => {
    const user = c.get("user");
    const allowAny = can(user, "hr:request:review");
    return c.json({ requests: await listHrLeaveRequests(c.get("db"), user.id), reviewRequests: await listHrLeaveReviewRequests(c.get("db"), user.id, allowAny) });
  })
  .post("/me/leave-duration", async (c) => c.json(await calculateHrLeaveDuration(c.get("db"), leaveDurationInput(await body(c), c.get("user").id))))
  .post("/me/leave-end", async (c) => {
    const input = await body(c);
    return c.json(await calculateHrLeaveEnd(c.get("db"), {
      employeeUserId: c.get("user").id,
      ...(input.leaveTypeId === undefined ? {} : { leaveTypeId: text(input, "leaveTypeId", "假別", 200) }),
      startsAt: leaveDateTimeValue(input, "startsAt", "startAt", "請假開始時間"),
      durationMinutes: integerValue(input, "durationMinutes", "請假時數（分鐘）", 1, Number.MAX_SAFE_INTEGER),
    }));
  })
  .post("/me/leave-requests", async (c) => c.json(await createHrLeaveRequest(c.get("db"), leaveRequestInput(await body(c), c.get("user").id), c.get("user")), 201))
  .patch("/me/leave-requests/:id", async (c) => c.json(await updateHrLeaveRequest(c.get("db"), c.req.param("id"), leaveRequestInput(await body(c), c.get("user").id), c.get("user"))))
  .post("/me/leave-requests/:id/cancel", async (c) => c.json(await cancelHrLeaveRequest(c.get("db"), c.req.param("id"), c.get("user"))))
  .post("/me/leave-requests/:id/review", async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "請假審核結果不正確。" });
    const comment = reviewComment(input);
    return c.json(await reviewHrLeaveRequest(c.get("db"), c.req.param("id"), decision, comment, c.get("user"), { allowAny: can(c.get("user"), "hr:request:review"), expectedRevision: reviewerRevision(input) }));
  })
  .get("/leave-types", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ leaveTypes: await listHrLeaveTypes(c.get("db"), true) });
  })
  .post("/leave-types", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await createHrLeaveType(c.get("db"), leaveTypeInput(await body(c)), c.get("user")), 201);
  })
  .patch("/leave-types/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await updateHrLeaveType(c.get("db"), c.req.param("id"), leaveTypeInput(await body(c)), c.get("user")));
  })
  .post("/leave-types/:id/status", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await setHrLeaveTypeActive(c.get("db"), c.req.param("id"), booleanValue(input, "active", "啟用狀態"), c.get("user")));
  })
  .get("/leave-grants/employees", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ employees: await listHrLeaveGrantEmployees(c.get("db")) });
  })
  .get("/leave-grants", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const page = Number(c.req.query("page") ?? 1);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    const search = c.req.query("search")?.trim() ?? "";
    const rawLeaveTypeId = c.req.query("leaveTypeId") ?? "";
    const leaveTypeId = rawLeaveTypeId && rawLeaveTypeId !== "all" ? rawLeaveTypeId : null;
    const expiry = c.req.query("expiry") ?? "unexpired";
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !HR_LEAVE_GRANT_PAGE_SIZES.includes(pageSize as (typeof HR_LEAVE_GRANT_PAGE_SIZES)[number]) || search.length > 100 || rawLeaveTypeId.length > 200) {
      throw new HTTPException(400, { message: "額度發放查詢條件不正確。" });
    }
    if (expiry !== "unexpired" && expiry !== "expired" && expiry !== "all") throw new HTTPException(400, { message: "效期篩選條件不正確。" });
    return c.json(await listHrLeaveGrantBatches(c.get("db"), { page, pageSize, search, leaveTypeId, expiry, asOfDate: formatTaipeiDate(new Date()) }));
  })
  .post("/leave-grants", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    if (!Array.isArray(input.employmentIds)) throw new HTTPException(400, { message: "請選擇發放對象。" });
    const employmentIds = input.employmentIds.map((id: unknown) => {
      if (typeof id !== "string" || !id.trim() || id.length > 200) throw new HTTPException(400, { message: "發放對象格式不正確。" });
      return id;
    });
    return c.json(await createHrLeaveGrantBatch(c.get("db"), {
      leaveTypeId: text(input, "leaveTypeId", "假別", 200),
      employmentIds,
      issuedOn: date(input, "issuedOn")!,
      expiresOn: date(input, "expiresOn")!,
      amountMinutes: integerValue(input, "amountMinutes", "發放時數（分鐘）", 60, 525600),
      note: nullableText(input, "note", "備註", 1000) ?? "",
    }, c.get("user")), 201);
  })
  .post("/leave-grants/:id/revoke", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await revokeHrLeaveGrant(c.get("db"), c.req.param("id"), c.get("user")));
  })
  .get("/annual-leave/policy", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await getHrAnnualLeavePolicy(c.get("db")));
  })
  .get("/annual-leave/entitlements", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ entitlements: await listHrAnnualLeaveEntitlements(c.get("db"), { employeeUserId: c.req.query("employeeUserId") || undefined }) });
  })
  .get("/annual-leave/entitlements/:id", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ entitlement: await getHrAnnualLeaveEntitlementDetail(c.get("db"), c.req.param("id")) });
  })
  .post("/annual-leave/backfill", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await ensureHrAnnualLeaveEntitlements(c.get("db"), { createdBy: c.get("user").id }));
  })
  .post("/annual-leave/adjustments", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await createHrAnnualLeaveAdjustment(c.get("db"), {
      entitlementId: text(input, "entitlementId", "特休額度"),
      deltaHalfHours: integerValue(input, "deltaHalfHours", "調整時數（半小時）", -100_000, 100_000),
      reason: text(input, "reason", "調整原因", 1000),
    }, c.get("user")));
  })
  /* 管理端申請中心是獨立入口；目前代登直接核准，但資料仍使用 pending／approved 審核狀態。 */
  .get("/requests", requirePermission("hr:request:review"), async (c) => {
    const hasPagedQuery = ["page", "pageSize", "search", "kind", "status"].some((key) => c.req.query(key) !== undefined);
    if (!hasPagedQuery) {
      const [leaves, overtime, formRequests] = await Promise.all([
        listHrLeaveRequests(c.get("db")),
        listHrOvertimeRequests(c.get("db")),
        listHrFormRequestsForHr(c.get("db")),
      ]);
      return c.json({ leaves, overtime, clockCorrections: formRequests });
    }
    const page = calendarNumber(c.req.query("page"), 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_REQUEST_CENTER_PAGE_SIZES.includes(pageSize as (typeof HR_REQUEST_CENTER_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const search = c.req.query("search")?.trim() ?? "";
    if (search.length > 100) throw new HTTPException(400, { message: "搜尋條件不正確。" });
    const kind = c.req.query("kind") ?? "all";
    if (!(kind === "all" || kind === "leave" || kind === "overtime" || kind === "clock_correction")) throw new HTTPException(400, { message: "申請類型不正確。" });
    const status = c.req.query("status") ?? "all";
    if (!(status === "all" || status === "draft" || status === "pending" || status === "approved" || status === "rejected" || status === "cancelled")) throw new HTTPException(400, { message: "申請狀態不正確。" });
    const result = await listHrRequestCenterPage(c.get("db"), { page, pageSize, search, kind, status });
    return c.json({
      rows: result.rows,
      pagination: { page: result.page, pageSize: result.pageSize, total: result.total },
    });
  })
  .get("/requests/employees", requirePermission("hr:request:review"), async (c) => {
    const db = c.get("db");
    const query = (page: number) => listHrEmployees(db, {
      page, pageSize: 100, search: "", status: "employable", employmentStatus: "active", sortField: "employeeNumber", sortDirection: "asc",
    });
    const first = await query(1);
    if (!first.hasMore) return c.json(first);
    const remaining = await Promise.all(Array.from({ length: Math.ceil(first.total / first.pageSize) - 1 }, (_, index) => query(index + 2)));
    return c.json({ ...first, employees: [first, ...remaining].flatMap((page) => page.employees), hasMore: false });
  })
  .get("/requests/leave-types", requirePermission("hr:request:review"), async (c) => c.json({ leaveTypes: await listHrLeaveTypes(c.get("db")) }))
  .post("/requests/leave-duration", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    return c.json(await calculateHrLeaveDuration(c.get("db"), leaveDurationInput(input, text(input, "employeeUserId", "員工"))));
  })
  .post("/requests/leave", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    return c.json(await createHrLeaveRequest(c.get("db"), leaveRequestInput(input, text(input, "employeeUserId", "員工")), c.get("user"), { autoApprove: true }), 201);
  })
  .get("/requests/workers", requirePermission("hr:request:review"), async (c) => c.json({ workers: (await listHrScheduleWorkers(c.get("db"))).filter((worker) => worker.active === 1).map((worker) => ({ id: worker.id, displayName: worker.displayName })) }))
  .post("/requests/overtime", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    return c.json(await createHrOvertimeRequest(c.get("db"), overtimeInput(input), c.get("user"), { autoApprove: true }), 201);
  })
  .post("/requests/overtime/batch", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    return c.json(await createHrOvertimeRequests(c.get("db"), overtimeBatchInput(input), c.get("user"), { autoApprove: true }), 201);
  })
  .post("/requests/overtime/cancel-batch", requirePermission("hr:request:review"), async (c) => {
    const ids = overtimeRequestIds(await body(c));
    return c.json(await cancelHrOvertimeRequests(c.get("db"), ids, c.get("user")));
  })
  .post("/requests/approve-batch", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    if (!Array.isArray(input.requests) || input.requests.length < 1 || input.requests.length > 100) throw new HTTPException(400, { message: "請選擇 1～100 筆待審申請。" });
    const items = input.requests.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new HTTPException(400, { message: "批次審核資料格式不正確。" });
      const request = item as Record<string, unknown>;
      const kind = request.kind === "leave" || request.kind === "overtime" || request.kind === "clock_correction" ? request.kind : null;
      if (!kind) throw new HTTPException(400, { message: "申請類型不正確。" });
      const id = text(request, "id", "申請編號", 100);
      const revision = kind === "clock_correction" ? undefined : reviewerRevision(request);
      if (kind === "clock_correction" && request.revision !== undefined && request.revision !== null) integerValue(request, "revision", "申請版本", 1, Number.MAX_SAFE_INTEGER);
      return { kind, id, revision };
    });
    if (new Set(items.map((item) => `${item.kind}:${item.id}`)).size !== items.length) throw new HTTPException(400, { message: "批次清單含重複申請。" });
    const actor = c.get("user");
    const results: Array<{ id: string; kind: string; status: "approved" } | { id: string; kind: string; error: string }> = [];
    for (const item of items) {
      try {
        if (item.kind === "leave") await reviewHrLeaveRequest(c.get("db"), item.id, "approved", "", actor, { allowAny: true, expectedRevision: item.revision });
        else if (item.kind === "overtime") await reviewHrOvertimeRequest(c.get("db"), item.id, "approved", "", actor, undefined, { allowAny: true, expectedRevision: item.revision });
        else await reviewHrFormRequest(c.get("db"), item.id, actor.id, "approved", "", true, actor);
        results.push({ id: item.id, kind: item.kind, status: "approved" });
      } catch (error) {
        results.push({ id: item.id, kind: item.kind, error: error instanceof HrError ? error.message : "處理失敗，請稍後重試。" });
      }
    }
    return c.json({ results });
  })
  .get("/requests/overtime-days", requirePermission("hr:request:review"), async (c) => {
    const rawEmployeeUserId = c.req.query("employeeUserId");
    const rawWorkerId = c.req.query("workerId");
    const target = overtimeTarget({
      employeeUserId: rawEmployeeUserId ? text({ employeeUserId: rawEmployeeUserId }, "employeeUserId", "員工") : undefined,
      workerId: rawWorkerId ? text({ workerId: rawWorkerId }, "workerId", "支援人員") : undefined,
    });
    const query = { ...target, startsOn: c.req.query("startsOn"), endsOn: c.req.query("endsOn") };
    return c.json({ days: await listHrOvertimeDays(c.get("db"), { ...target, startsOn: date(query, "startsOn")!, endsOn: date(query, "endsOn")! }) });
  })
  .post("/requests/overtime/:id/cancel", requirePermission("hr:request:review"), async (c) => c.json(await cancelHrOvertimeRequest(c.get("db"), c.req.param("id"), c.get("user"), { allowAny: true, expectedRevision: cancellationRevision(await optionalBody(c)) })))
  .post("/requests/overtime/:id/review", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" || input.decision === "cancelled" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "加班審核結果不正確。" });
    const comment = input.comment ? text(input, "comment", "審核意見", 1000) : "";
    const actualStart = optionalDateTimeValue(input, "actualStart", "實際加班開始");
    const actualEnd = optionalDateTimeValue(input, "actualEnd", "實際加班結束");
    if ((actualStart === undefined) !== (actualEnd === undefined)) throw new HTTPException(400, { message: "實際加班開始與結束時間必須一起填寫。" });
    return c.json(await reviewHrOvertimeRequest(c.get("db"), c.req.param("id"), decision, comment, c.get("user"), actualStart && actualEnd ? { start: actualStart, end: actualEnd } : undefined, { allowAny: true, expectedRevision: decisionRevision(decision, input) }));
  })
  .post("/requests/leave/:id/review", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" || input.decision === "cancelled" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "請假審核結果不正確。" });
    const comment = reviewComment(input);
    return c.json(await reviewHrLeaveRequest(c.get("db"), c.req.param("id"), decision, comment, c.get("user"), { allowAny: true, expectedRevision: decisionRevision(decision, input) }));
  })
  .post("/requests/leave/:id/cancel", requirePermission("hr:request:review"), async (c) => c.json(await cancelHrLeaveRequest(c.get("db"), c.req.param("id"), c.get("user"), { allowAny: true, expectedRevision: cancellationRevision(await optionalBody(c)) })))
  .post("/overtime/:id/review", requirePermission("hr:request:review"), async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" || input.decision === "cancelled" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "加班審核結果不正確。" });
    const comment = input.comment ? text(input, "comment", "審核意見", 1000) : "";
    const actualStart = optionalDateTimeValue(input, "actualStart", "實際加班開始");
    const actualEnd = optionalDateTimeValue(input, "actualEnd", "實際加班結束");
    if ((actualStart === undefined) !== (actualEnd === undefined)) throw new HTTPException(400, { message: "實際加班開始與結束時間必須一起填寫。" });
    return c.json(await reviewHrOvertimeRequest(c.get("db"), c.req.param("id"), decision, comment, c.get("user"), actualStart && actualEnd ? { start: actualStart, end: actualEnd } : undefined, { allowAny: true, expectedRevision: decisionRevision(decision, input) }));
  })
  .get("/me/form-approvers", async (c) => c.json(await listHrFormApprovers(c.get("db"), c.get("user").id)))
  .get("/me/form-requests", async (c) => c.json(await listHrFormRequests(c.get("db"), c.get("user").id, can(c.get("user"), "hr:request:review"))))
  .get("/me/form-requests/:id", async (c) => c.json({ request: await getHrFormRequest(c.get("db"), c.req.param("id"), c.get("user").id, can(c.get("user"), "hr:request:review")) }))
  .post("/me/form-requests", async (c) => {
    const input = formRequestInput(await body(c), c.get("user").id);
    return c.json(await createHrFormRequest(c.get("db"), input, c.get("user")), 201);
  })
  .patch("/me/form-requests/:id", async (c) => {
    const input = formRequestInput(await body(c), c.get("user").id);
    return c.json(await updateHrFormRequest(c.get("db"), c.req.param("id"), c.get("user").id, input, c.get("user")));
  })
  .post("/me/form-requests/:id/submit", async (c) => c.json(await submitHrFormRequest(c.get("db"), c.req.param("id"), c.get("user").id, c.get("user"))))
  .post("/me/form-requests/:id/cancel", async (c) => c.json(await cancelHrFormRequest(c.get("db"), c.req.param("id"), c.get("user").id, c.get("user"))))
  .delete("/me/form-requests/:id", async (c) => c.json(await deleteHrFormRequestDraft(c.get("db"), c.req.param("id"), c.get("user").id, c.get("user"))))
  .post("/me/form-requests/:id/review", async (c) => {
    const input = await body(c);
    const decision = input.decision === "approved" || input.decision === "rejected" ? input.decision : null;
    if (!decision) throw new HTTPException(400, { message: "審核結果不正確。" });
    const comment = reviewComment(input);
    if (decision === "rejected" && !comment.trim()) throw new HTTPException(400, { message: "駁回時請填寫審核意見。" });
    return c.json(await reviewHrFormRequest(c.get("db"), c.req.param("id"), c.get("user").id, decision, comment, can(c.get("user"), "hr:request:review"), c.get("user")));
  })
  .get("/candidates", requirePermission("hr:employee:write"), async (c) => {
    const page = Number(c.req.query("page") ?? "1");
    const search = c.req.query("search")?.trim() ?? "";
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || search.length > 100) throw new HTTPException(400, { message: "查詢條件不正確。" });
    return c.json(await listHrCandidates(c.get("db"), { page, search, userId: c.req.query("userId") }));
  })
  .get("/scopes", requirePermission("hr:employee:read"), async (c) => c.json({ scopes: await listHrScopes(c.get("db")) }))
  .get("/attendance-settings/places", requirePermission("hr:office:write"), async (c) => {
    const query = c.req.query("query")?.trim() ?? "";
    if (!query || query.length > 100) throw new HTTPException(400, { message: "請輸入 1～100 字的地點搜尋關鍵字。" });
    const apiKey = c.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) throw new HTTPException(503, { message: "尚未設定 Google Maps 搜尋服務，請聯絡管理者。" });
    try {
      return c.json({ places: await searchGooglePlaces(query, apiKey) });
    } catch (error) {
      if (error instanceof GoogleMapsSearchError) throw new HTTPException(502, { message: error.message });
      throw error;
    }
  })
  .get("/attendance-settings/locations", requirePermission("hr:office:read"), async (c) => {
    const rawPage = c.req.query("page");
    if (rawPage === undefined && !c.req.query("search") && !c.req.query("scopeId") && !c.req.query("sortField")) return c.json(await listHrAttendanceLocations(c.get("db"), undefined, { activeOnly: c.req.query("active") === "1" }));
    const page = calendarNumber(rawPage, 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_ATTENDANCE_LOCATION_PAGE_SIZES.includes(pageSize as (typeof HR_ATTENDANCE_LOCATION_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const search = c.req.query("search")?.trim() ?? "";
    if (search.length > 100) throw new HTTPException(400, { message: "搜尋條件不正確。" });
    const sortField = c.req.query("sortField") ?? "name";
    if (sortField !== "name" && sortField !== "scope" && sortField !== "radius") throw new HTTPException(400, { message: "排序欄位不正確。" });
    const sortDirection = c.req.query("sortDirection") === "desc" ? "desc" : "asc";
    return c.json(await listHrAttendanceLocations(c.get("db"), { page, pageSize, search, scopeId: c.req.query("scopeId") ?? "all", sortField, sortDirection }));
  })
  .get("/attendance-settings/locations/:id", requirePermission("hr:office:write"), async (c) => c.json(await getHrAttendanceLocation(c.get("db"), c.req.param("id"))))
  .post("/attendance-settings/locations", requirePermission("hr:office:write"), async (c) => {
    const input = attendanceLocation(await body(c));
    return c.json(await createHrAttendanceLocation(c.get("db"), input, c.get("user")), 201);
  })
  .patch("/attendance-settings/locations/:id", requirePermission("hr:office:write"), async (c) => {
    const raw = await body(c);
    const input = attendanceLocation(raw);
    return c.json(await updateHrAttendanceLocation(c.get("db"), c.req.param("id"), { ...input, revision: revision(raw) }, c.get("user")));
  })
  .get("/attendance-calendar/employees", requirePermission("hr:office:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ employees: await listHrAttendanceCalendarEmployees(c.get("db")) });
  })
  .get("/attendance-calendar", requirePermission("hr:office:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const employeeUserId = text({ employeeUserId: c.req.query("employeeUserId") }, "employeeUserId", "員工");
    const fallback = currentTaipeiYearMonth();
    const year = calendarNumber(c.req.query("year"), fallback.year, "年份", 1900, 2100);
    const month = calendarNumber(c.req.query("month"), fallback.month, "月份", 1, 12);
    return c.json(await getHrAttendanceCalendar(c.get("db"), employeeUserId, year, month));
  })
  .get("/attendance-events", requirePermission("hr:office:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const page = calendarNumber(c.req.query("page"), 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_ATTENDANCE_EVENT_PAGE_SIZES.includes(pageSize as (typeof HR_ATTENDANCE_EVENT_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const search = c.req.query("search")?.trim() ?? "";
    const eventKind = c.req.query("eventKind") ?? "all";
    const sourceKind = c.req.query("sourceKind") ?? "all";
    const startDate = c.req.query("startDate") ? date({ value: c.req.query("startDate") }, "value") : null;
    const endDate = c.req.query("endDate") ? date({ value: c.req.query("endDate") }, "value") : null;
    if (endDate && startDate && endDate <= startDate) throw new HTTPException(400, { message: "結束日期必須晚於開始日期。" });
    const sortField = c.req.query("sortField") ?? "occurredAt";
    const sortDirection = c.req.query("sortDirection") === "asc" ? "asc" : "desc";
    if (search.length > 100 || !["all", "clock_in", "clock_out"].includes(eventKind) || !["all", "portal", "manual", "rfid", "line"].includes(sourceKind) || !["occurredAt", "employee", "source"].includes(sortField)) throw new HTTPException(400, { message: "出勤紀錄查詢條件不正確。" });
    return c.json(await listHrAttendanceEvents(c.get("db"), { page, pageSize, search, eventKind: eventKind as "all" | "clock_in" | "clock_out", sourceKind: sourceKind as "all" | "portal" | "manual" | "rfid" | "line", startDate, endDate, sortField: sortField as "occurredAt" | "employee" | "source", sortDirection }));
  })
  .get("/special-workdays/rules", requirePermission("hr:office:read"), async (c) => c.json({ rules: await listHrSpecialWorkdayRules(c.get("db")) }))
  .post("/special-workdays/rules", requirePermission("hr:office:write"), async (c) => c.json(await createHrSpecialWorkdayRule(c.get("db"), specialWorkdayRule(await body(c)), c.get("user")), 201))
  .post("/special-workdays/rules/:id/versions", requirePermission("hr:office:write"), async (c) => c.json(await createHrSpecialWorkdayRuleVersion(c.get("db"), c.req.param("id"), specialWorkdayRule(await body(c)), c.get("user")), 201))
  .delete("/special-workdays/rules/:id", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    return c.json(await deleteHrSpecialWorkdayRule(c.get("db"), c.req.param("id"), revision(input), c.get("user")));
  })
  .post("/special-workdays/rules/:id/versions/:versionId/void", requirePermission("hr:office:write"), async (c) => c.json(await voidHrSpecialWorkdayRuleVersion(c.get("db"), c.req.param("id"), c.req.param("versionId"), c.get("user"))))
  .post("/special-workdays/rules/:id/status", requirePermission("hr:office:write"), async (c) => { const input = await body(c); return c.json(await setHrSpecialWorkdayRuleActive(c.get("db"), c.req.param("id"), booleanValue(input, "active", "啟用狀態"), c.get("user"))); })
  .get("/special-workdays/assignments", requirePermission("hr:office:read"), async (c) => { const start = c.req.query("start"); const end = c.req.query("end"); if (start) date({ date: start }, "date"); if (end) date({ date: end }, "date"); if (start && end && end <= start) throw new HTTPException(400, { message: "查詢迄日必須晚於開始日。" }); return c.json({ assignments: await listHrSpecialWorkdayAssignments(c.get("db"), start, end) }); })
  .post("/special-workdays/assignments", requirePermission("hr:office:write"), async (c) => { const input = await body(c); const ruleId = input.ruleId !== undefined ? text(input, "ruleId", "規則") : await resolveHrSpecialWorkdayRuleId(c.get("db"), text(input, "ruleVersionId", "規則版本")); return c.json(await assignHrSpecialWorkdays(c.get("db"), { ruleId, assignments: specialAssignments(input) }, c.get("user")), 201); })
  .patch("/special-workdays/assignments/:id", requirePermission("hr:office:write"), async (c) => { const input = await body(c); const ruleId = input.ruleId !== undefined ? text(input, "ruleId", "規則") : await resolveHrSpecialWorkdayRuleId(c.get("db"), text(input, "ruleVersionId", "規則版本")); return c.json(await updateHrSpecialWorkdayAssignment(c.get("db"), c.req.param("id"), { ruleId, ...specialAssignment(input, 0) }, c.get("user"))); })
  .delete("/special-workdays/assignments/:id", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    const employmentId = input.employmentId ? text(input, "employmentId", "員工") : null;
    const workerId = input.workerId ? text(input, "workerId", "支援人員") : null;
    return c.json(await deleteHrSpecialWorkdayAssignment(c.get("db"), c.req.param("id"), { ruleId: text(input, "ruleId", "規則"), employmentId, workerId, workDate: text(input, "workDate", "套用日期", 10) }, c.get("user")));
  })
  .get("/schedules", requirePermission("hr:schedule:read"), async (c) => {
    const rawPeriod = c.req.query("periodKey");
    if (!rawPeriod || !/^\d{4}-(0[1-9]|1[0-2])$/.test(rawPeriod)) throw new HTTPException(400, { message: "排班月份必須是 YYYY-MM。" });
    const scopeId = c.req.query("scopeId");
    return c.json(await getHrSchedule(c.get("db"), rawPeriod, scopeId));
  })
  .get("/schedule-managers", requirePermission("hr:schedule:read"), async (c) => c.json(await listHrScheduleManagers(c.get("db"))))
  .put("/schedule-managers/:scopeId", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    return c.json(await setHrScheduleManager(c.get("db"), c.req.param("scopeId"), { userId: nullableText(input, "userId", "排班負責人"), revision: integerValue(input, "revision", "版本", 0, Number.MAX_SAFE_INTEGER) }, c.get("user")));
  })
  .patch("/schedules", requirePermission("hr:schedule:write"), async (c) => c.json(await saveHrScheduleChanges(c.get("db"), scheduleChangesInput(await body(c)), c.get("user"))))
  .post("/schedules", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    const scheduleVersionId = input.scheduleVersionId === undefined ? undefined : text(input, "scheduleVersionId", "排班版本");
    const expectedRevision = input.revision === undefined ? undefined : revision(input);
    return c.json(await saveHrSchedule(c.get("db"), { periodKey: periodKey(input), scheduleVersionId, revision: expectedRevision, entries: scheduleEntries(input) }, c.get("user")));
  })
  .post("/schedules/:periodKey/lock", requirePermission("hr:schedule:write"), async (c) => {
    const raw = await body(c);
    const key = c.req.param("periodKey");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new HTTPException(400, { message: "排班月份必須是 YYYY-MM。" });
    return c.json(await setHrScheduleLock(c.get("db"), key, { revision: revision(raw), locked: booleanValue(raw, "locked", "鎖定狀態") }, c.get("user")));
  })
  .get("/schedule-workers", requireAnyPermission("hr:schedule:read", "hr:office:read", "hr:payroll:read"), async (c) => {
    // 特殊上班日也需要讀取支援人員名單；出勤設定讀取者不必因此取得排班管理權限。
    if (!can(c.get("user"), "hr:office:read") && !await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ workers: await listHrScheduleWorkers(c.get("db")) });
  })
  .get("/schedule-workers/management", requirePermission("hr:schedule:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const page = calendarNumber(c.req.query("page"), 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_SCHEDULE_WORKER_PAGE_SIZES.includes(pageSize as (typeof HR_SCHEDULE_WORKER_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const status = c.req.query("status") ?? "all";
    if (status !== "all" && status !== "active" && status !== "inactive") throw new HTTPException(400, { message: "支援人員狀態不正確。" });
    const sortField = c.req.query("sortField") ?? "name";
    if (sortField !== "name" && sortField !== "status") throw new HTTPException(400, { message: "排序欄位不正確。" });
    const sortDirection = c.req.query("sortDirection") === "desc" ? "desc" : "asc";
    const search = c.req.query("search")?.trim() ?? "";
    if (search.length > 100) throw new HTTPException(400, { message: "搜尋條件不正確。" });
    return c.json(await listHrScheduleWorkersPage(c.get("db"), { page, pageSize, search, status, sortField, sortDirection }));
  })
  .post("/schedule-workers/:id/account", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await linkHrWorkerAccount(c.get("db"), c.req.param("id"), text(input, "email", "Email", 254), c.get("user")), 201);
  })
  .post("/schedule-workers", requirePermission("hr:schedule:write"), async (c) => c.json(await createHrScheduleWorker(c.get("db"), { displayName: text(await body(c), "displayName", "姓名", 100) }, c.get("user")), 201))
  .patch("/schedule-workers/:id", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    return c.json(await updateHrScheduleWorker(c.get("db"), c.req.param("id"), { displayName: text(input, "displayName", "姓名", 100), active: booleanValue(input, "active", "啟用狀態"), revision: revision(input) }, c.get("user")));
  })
  .post("/schedule-workers/:id/compensation", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理薪資資料。" });
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    const validTo = date(input, "validTo", true);
    period(validFrom, validTo);
    return c.json(await createHrWorkerCompensation(c.get("db"), {
      workerId: c.req.param("id"), validFrom, validTo, payBasis: workerPayBasis(input),
      baseAmountMinor: integerValue(input, "baseAmountMinor", "薪資金額（分）", 0, Number.MAX_SAFE_INTEGER),
      overtimeRatePpm: input.overtimeRatePpm === null || input.overtimeRatePpm === undefined || input.overtimeRatePpm === "" ? null : integerValue(input, "overtimeRatePpm", "固定加班倍率（ppm）", 1, 10_000_000),
      overtimeHourlyMinor: input.overtimeHourlyMinor === null || input.overtimeHourlyMinor === undefined || input.overtimeHourlyMinor === "" ? null : integerValue(input, "overtimeHourlyMinor", "加班固定時薪（分）", 1, Number.MAX_SAFE_INTEGER),
      note: noteValue(input),
    }, c.get("user")), 201);
  })
  // canonical employment 入口；/schedule-workers/:id/compensation 保留給舊版排班頁相容。
  .post("/employments/:id/worker-compensation", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理薪資資料。" });
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    const validTo = date(input, "validTo", true);
    period(validFrom, validTo);
    return c.json(await createHrWorkerCompensation(c.get("db"), {
      workerId: c.req.param("id"), validFrom, validTo, payBasis: workerPayBasis(input),
      baseAmountMinor: integerValue(input, "baseAmountMinor", "薪資金額（分）", 0, Number.MAX_SAFE_INTEGER),
      overtimeRatePpm: input.overtimeRatePpm === null || input.overtimeRatePpm === undefined || input.overtimeRatePpm === "" ? null : integerValue(input, "overtimeRatePpm", "固定加班倍率（ppm）", 1, 10_000_000),
      overtimeHourlyMinor: input.overtimeHourlyMinor === null || input.overtimeHourlyMinor === undefined || input.overtimeHourlyMinor === "" ? null : integerValue(input, "overtimeHourlyMinor", "加班固定時薪（分）", 1, Number.MAX_SAFE_INTEGER),
      note: noteValue(input),
    }, c.get("user")), 201);
  })
  .post("/employments/:id/worker-compensation/:versionId/void", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理薪資資料。" });
    return c.json(await voidHrWorkerCompensationVersion(c.get("db"), c.req.param("id"), c.req.param("versionId"), c.get("user")));
  })
  .get("/calendar/years/:year", requirePermission("hr:schedule:read"), async (c) => c.json({ days: await listHrCalendarYear(c.get("db"), calendarYear(c.req.param("year"))), scopes: await listHrScopes(c.get("db")) }))
  .put("/calendar/years/:year", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    return c.json(await saveHrCalendarYear(c.get("db"), calendarYear(c.req.param("year")), calendarDays(input, 366), knownDates(input), c.get("user")));
  })
  .post("/calendar/years/:year/import", requirePermission("hr:schedule:write"), async (c) => c.json(await importHrCalendarYear(c.get("db"), calendarYear(c.req.param("year")), c.get("user"))))
  .get("/calendar/:periodKey", requirePermission("hr:schedule:read"), async (c) => c.json({ days: await listHrCalendarMonth(c.get("db"), monthPeriodFromKey(c.req.param("periodKey"))), scopes: await listHrScopes(c.get("db")) }))
  .put("/calendar/:periodKey", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    return c.json(await saveHrCalendarMonth(c.get("db"), monthPeriodFromKey(c.req.param("periodKey")), calendarDays(input, 31), knownDates(input), c.get("user")));
  })
  .get("/shift-templates", requirePermission("hr:schedule:read"), async (c) => c.json(await listHrShifts(c.get("db"))))
  .patch("/shift-templates/:id", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    const requiredHeadcount = input.requiredHeadcount === undefined ? undefined : integerValue(input, "requiredHeadcount", "需求人力", 1, 100);
    return c.json(await updateHrShift(c.get("db"), c.req.param("id"), { scopeId: text(input, "scopeId", "營運據點"), name: text(input, "name", "班別名稱", 100), requiredHeadcount, allowedPersonIds: input.allowedPersonIds === undefined || input.allowedPersonIds === null ? input.allowedPersonIds : stringArray(input, "allowedPersonIds", "可排人員", 1000), times: shiftTimes(input), revision: integerValue(input, "revision", "版本", 1, Number.MAX_SAFE_INTEGER) }, c.get("user")));
  })
  .delete("/shift-templates/:id", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    return c.json(await deleteHrShift(c.get("db"), c.req.param("id"), { scopeId: text(input, "scopeId", "營運據點"), revision: integerValue(input, "revision", "版本", 1, Number.MAX_SAFE_INTEGER) }, c.get("user")));
  })
  .post("/shift-templates", requirePermission("hr:schedule:write"), async (c) => {
    const input = await body(c);
    const requiredHeadcount = input.requiredHeadcount === undefined ? 1 : integerValue(input, "requiredHeadcount", "需求人力", 1, 100);
    return c.json(await createHrShift(c.get("db"), { scopeId: text(input, "scopeId", "營運據點"), name: text(input, "name", "班別名稱", 100), requiredHeadcount, allowedPersonIds: input.allowedPersonIds === undefined || input.allowedPersonIds === null ? input.allowedPersonIds : stringArray(input, "allowedPersonIds", "可排人員", 1000), times: shiftTimes(input) }, c.get("user")), 201);
  })
  .patch("/employments/:id/attendance-scope", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    const selectedMode = attendanceMode(input);
    const monthlyRestDays = selectedMode === "scheduled" ? integerValue(input, "monthlyRestDays", "每月休假天數", 0, 31) : null;
    const validFrom = formatTaipeiDate(new Date());
    const validTo = nextTaipeiDate(validFrom);
    const locationIds = stringArray(input, "locationIds", "新增辦公位置");
    if (new Set(locationIds).size !== locationIds.length) throw new HTTPException(400, { message: "新增辦公位置不可重複。" });
    return c.json(await updateHrAttendanceScope(c.get("db"), {
      employmentId: c.req.param("id"), attendanceMode: selectedMode, monthlyRestDays, revision: revision(input), validFrom, validTo,
      // Removing a location takes effect today; validTo remains tomorrow so newly added locations stay within the same assignment day.
      assignmentValidTo: validFrom,
      locationIds, assignmentsToEnd: attendanceAssignmentsToEnd(input),
    }, c.get("user")));
  })
  .post("/employments/:id/attendance-location", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    const validTo = date(input, "validTo", true);
    period(validFrom, validTo);
    return c.json(await createHrAttendanceLocationAssignment(c.get("db"), { employmentId: c.req.param("id"), locationId: text(input, "locationId", "辦公位置"), validFrom, validTo }, c.get("user")), 201);
  })
  .post("/attendance-location-assignments/:id/primary", requirePermission("hr:office:write"), async (c) => {
    return c.json(await setHrAttendanceLocationPrimary(c.get("db"), c.req.param("id"), c.get("user")));
  })
  .patch("/attendance-location-assignments/:id/end", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    return c.json(await endHrAttendanceLocationAssignment(c.get("db"), c.req.param("id"), { validTo: date(input, "validTo")!, revision: revision(input) }, c.get("user")));
  })
  .get("/insurance-contribution-rules", requirePermission("hr:employee:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ rules: await listHrInsuranceContributionRules(c.get("db")) });
  })
  .post("/insurance-contribution-rules", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理保險負擔規則。" });
    const input = await body(c); const validFrom = date(input, "validFrom")!; const validTo = date(input, "validTo", true);
    return c.json(await createHrInsuranceContributionRule(c.get("db"), { scheme: insuranceScheme(input), component: insuranceContributionComponent(input), validFrom, validTo, employeeRatePpm: integerValue(input, "employeeRatePpm", "員工負擔費率（ppm）", 0, 1_000_000), employerRatePpm: integerValue(input, "employerRatePpm", "雇主負擔費率（ppm）", 0, 1_000_000), dependentRatePpm: integerValue(input, "dependentRatePpm", "眷屬倍率（ppm）", 0, 1_000_000), sourceKind: input.sourceKind === "official" ? "official" : "manual", note: noteValue(input) }, c.get("user")), 201);
  })
  .get("/insurance-rates", requirePermission("hr:employee:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const rawYear = c.req.query("year"); const year = rawYear ? Number(rawYear) : undefined;
    if (year !== undefined && (!Number.isSafeInteger(year) || year < 1900 || year > 9999)) throw new HTTPException(400, { message: "費率年度不正確。" });
    return c.json({ tables: await listHrInsuranceRateTables(c.get("db"), year) });
  })
  .post("/insurance-rates", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以維護級距。" });
    const input = await body(c);
    return c.json(await createHrManualInsuranceRateTable(c.get("db"), {
      scheme: insuranceScheme(input), year: integerValue(input, "year", "費率年度", 1900, 9999), sourceUrl: insuranceRateSource(input), note: noteValue(input), brackets: insuranceRateBrackets(input),
    }, c.get("user")), 201);
  })
  .post("/insurance-rates/sync", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以取得官方級距。" });
    const input = await body(c); const year = integerValue(input, "year", "費率年度", 1900, 9999);
    try {
      return c.json({ tables: await syncHrInsuranceRateTables(c.get("db"), year, c.get("user")) }, 201);
    } catch (error) {
      if (error instanceof HrInsuranceRateError) throw new HTTPException(502, { message: error.message });
      throw error;
    }
  })
  .patch("/insurance-rates/:id", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以維護級距。" });
    const input = await body(c);
    return c.json(await updateHrInsuranceRateTable(c.get("db"), c.req.param("id"), {
      sourceUrl: insuranceRateSource(input), note: noteValue(input), brackets: insuranceRateBrackets(input), expectedContentHash: expectedRateContentHash(input),
    }, c.get("user")));
  })
  .delete("/insurance-rates/:id", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以維護級距。" });
    const input = await body(c);
    return c.json(await deleteHrInsuranceRateTable(c.get("db"), c.req.param("id"), c.get("user"), expectedRateContentHash(input)));
  })
  .post("/insurance-rates/:id/activate", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以啟用級距。" });
    const input = await body(c);
    return c.json(await activateHrInsuranceRateTable(c.get("db"), c.req.param("id"), c.get("user"), expectedRateContentHash(input)));
  })
  .get("/insurance-brackets", requirePermission("hr:employee:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const fallback = currentTaipeiYearMonth().year;
    const year = calendarNumber(c.req.query("year"), fallback, "年份", 1900, 9999);
    try {
      return c.json({ tables: await fetchHrInsuranceBrackets(year) });
    } catch (error) {
      if (error instanceof HrInsuranceRateError) throw new HTTPException(502, { message: error.message });
      throw error;
    }
  })
  .get("/payroll/monthly-data/leave-types", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ leaveTypes: await listHrLeaveTypes(c.get("db"), false, "other") });
  })
  .post("/payroll/monthly-data/leave-types", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await createHrLeaveType(c.get("db"), { name: text(input, "name", "假別名稱", 80), defaultPayRatePpm: integerValue(input, "defaultPayRatePpm", "預設給薪比例（ppm）", 0, 1_000_000) }, c.get("user")), 201);
  })
  .get("/payroll/monthly-data", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await listHrMonthlyData(c.get("db"), periodKey({ periodKey: c.req.query("periodKey") ?? "" }), c.req.query("employeeUserId")));
  })
  .post("/payroll/monthly-data/leave", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await createHrMonthlyLeave(c.get("db"), {
      employmentId: text(input, "employmentId", "員工任職"), leaveTypeId: text(input, "leaveTypeId", "假別"), leaveDate: date(input, "leaveDate")!,
      hoursHalfUnits: integerValue(input, "hoursHalfUnits", "假勤時數（半小時）", 1, 48), payRatePpm: integerValue(input, "payRatePpm", "給薪比例（ppm）", 0, 1_000_000),
      deductionAmount: integerValue(input, "deductionAmount", "扣款金額（元）", 0, Number.MAX_SAFE_INTEGER), note: noteValue(input),
    }, c.get("user")), 201);
  })
  .patch("/payroll/monthly-data/leave/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await updateHrMonthlyLeave(c.get("db"), c.req.param("id"), {
      employmentId: text(input, "employmentId", "員工任職"), leaveTypeId: text(input, "leaveTypeId", "假別"), leaveDate: date(input, "leaveDate")!,
      hoursHalfUnits: integerValue(input, "hoursHalfUnits", "假勤時數（半小時）", 1, 48), payRatePpm: integerValue(input, "payRatePpm", "給薪比例（ppm）", 0, 1_000_000),
      deductionAmount: integerValue(input, "deductionAmount", "扣款金額（元）", 0, Number.MAX_SAFE_INTEGER), note: noteValue(input), revision: revision(input),
    }, c.get("user")));
  })
  .post("/payroll/monthly-data/hourly", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    const noWork = booleanValue(input, "noWork", "本期無工時", false);
    return c.json(await createHrMonthlyHourly(c.get("db"), {
      employmentId: text(input, "employmentId", "員工任職"), workDate: date(input, "workDate")!, hoursHalfUnits: integerValue(input, "hoursHalfUnits", "工時（半小時）", 0, 48), noWork, note: noteValue(input),
    }, c.get("user")), 201);
  })
  .patch("/payroll/monthly-data/hourly/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    const noWork = booleanValue(input, "noWork", "本期無工時", false);
    return c.json(await updateHrMonthlyHourly(c.get("db"), c.req.param("id"), {
      employmentId: text(input, "employmentId", "員工任職"), workDate: date(input, "workDate")!, hoursHalfUnits: integerValue(input, "hoursHalfUnits", "工時（半小時）", 0, 48), noWork, note: noteValue(input), revision: revision(input),
    }, c.get("user")));
  })
  .get("/payroll/adjustments", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const effectivePeriodKey = c.req.query("effectivePeriodKey");
    const rows = await listHrPayrollAdjustments(c.get("db"), effectivePeriodKey);
    return c.json({ adjustments: rows.map((row) => ({ ...row.adjustment, canEdit: row.canEdit, fromExpense: row.fromExpense, employeeName: row.employeeName, employeeNumber: row.employeeNumber, items: row.items })) });
  })
  .post("/payroll/adjustments", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await createHrPayrollAdjustment(c.get("db"), { employmentId: text(input, "employmentId", "人員任職"), effectivePeriodKey: text(input, "effectivePeriodKey", "生效薪資月份", 7), reason: text(input, "reason", "加扣項原因", 1000), items: adjustmentItems(input) }, c.get("user")), 201);
  })
  .patch("/payroll/adjustments/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await updateHrPayrollAdjustment(c.get("db"), c.req.param("id"), { employmentId: text(input, "employmentId", "人員任職"), effectivePeriodKey: text(input, "effectivePeriodKey", "生效薪資月份", 7), reason: text(input, "reason", "加扣項原因", 1000), items: adjustmentItems(input), revision: revision(input) }, c.get("user")));
  })
  .delete("/payroll/adjustments/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await deleteHrPayrollAdjustment(c.get("db"), c.req.param("id"), revision(input), c.get("user")));
  })
  .get("/payroll/workers", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const rawPeriodKey = c.req.query("periodKey");
    if (!rawPeriodKey) throw new HTTPException(400, { message: "計算月份必填。" });
    return c.json({ workers: await listHrPayrollWorkerCandidates(c.get("db"), periodKey({ periodKey: rawPeriodKey })) });
  })
  .get("/payroll/candidate-exclusions", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const rawPeriodKey = c.req.query("periodKey");
    if (!rawPeriodKey) throw new HTTPException(400, { message: "計算月份必填。" });
    return c.json(await listHrPayrollCandidateExclusions(c.get("db"), periodKey({ periodKey: rawPeriodKey })));
  })
  .get("/payroll/records", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const page = calendarNumber(c.req.query("page"), 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_PAYROLL_RECORD_PAGE_SIZES.includes(pageSize as (typeof HR_PAYROLL_RECORD_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const search = c.req.query("search")?.trim() ?? "";
    if (search.length > 100) throw new HTTPException(400, { message: "搜尋條件不正確。" });
    const periodKeyFilter = c.req.query("periodKey")?.trim() || "all";
    if (periodKeyFilter !== "all" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKeyFilter)) throw new HTTPException(400, { message: "薪資月份不正確。" });
    const rawStatus = c.req.query("status") ?? "all";
    if (rawStatus !== "all" && rawStatus !== "unsettled" && rawStatus !== "closed" && rawStatus !== "withdrawn") throw new HTTPException(400, { message: "薪資狀態不正確。" });
    const rawPersonKind = c.req.query("personKind") ?? "all";
    if (rawPersonKind !== "all" && rawPersonKind !== "employee" && rawPersonKind !== "worker") throw new HTTPException(400, { message: "人員類型不正確。" });
    const rawPayBasis = c.req.query("payBasis") ?? "all";
    if (rawPayBasis !== "all" && rawPayBasis !== "monthly" && rawPayBasis !== "daily" && rawPayBasis !== "hourly" && rawPayBasis !== "mixed") throw new HTTPException(400, { message: "計薪方式不正確。" });
    return c.json(await listHrPayrollRecords(c.get("db"), { page, pageSize, search, periodKey: periodKeyFilter, status: rawStatus, personKind: rawPersonKind, payBasis: rawPayBasis }));
  })
  .post("/payroll/records/:runId/:personKind/:personId/withdraw", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const personKind = c.req.param("personKind");
    if (personKind !== "employee" && personKind !== "worker") throw new HTTPException(400, { message: "人員類型不正確。" });
    const input = await body(c);
    return c.json(await withdrawHrPayrollRecord(c.get("db"), { runId: c.req.param("runId"), personKind, personId: c.req.param("personId") }, text(input, "reason", "撤回原因", 1000), c.get("user")));
  })
  .delete("/payroll/records/:runId/:personKind/:personId", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const personKind = c.req.param("personKind");
    if (personKind !== "employee" && personKind !== "worker") throw new HTTPException(400, { message: "人員類型不正確。" });
    return c.json(await deleteHrPayrollRecord(c.get("db"), { runId: c.req.param("runId"), personKind, personId: c.req.param("personId") }, c.get("user")));
  })
  .post("/payroll/records/approve", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await approveHrPayrollRecords(c.get("db"), payrollRecordReferences(input), c.get("user")));
  })
  .get("/payroll/records/:runId/:personKind/:personId", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const personKind = c.req.param("personKind");
    if (personKind !== "employee" && personKind !== "worker") throw new HTTPException(400, { message: "人員類型不正確。" });
    const detail = await getHrPayrollRecordDetail(c.get("db"), { runId: c.req.param("runId"), personKind, personId: c.req.param("personId") });
    return c.json(detail);
  })
  .get("/payroll/jobs", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ jobs: await listHrPayrollJobs(c.get("db")) });
  })
  .get("/payroll/jobs/:id", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ job: await getHrPayrollJob(c.get("db"), c.req.param("id")) });
  })
  .post("/payroll/jobs/:id/retry", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    if (!c.env.PAYROLL_QUEUE || !c.env.PAYROLL_RUN_AGENT) throw new HTTPException(503, { message: "薪資背景工作服務尚未啟用。" });
    const retried = await retryHrPayrollJob(c.get("db"), c.req.param("id"), c.get("user"));
    await enqueuePayrollJob(c.env, c.get("db"), retried.job.jobId);
    return c.json({ job: await getHrPayrollJob(c.get("db"), retried.job.jobId) }, 202);
  })
  .get("/payroll/runs", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ runs: await listHrPayrollRuns(c.get("db")) });
  })
  .get("/payroll/employee-history", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const employeeUserId = c.req.query("employeeUserId")?.trim() ?? "";
    if (!employeeUserId || employeeUserId.length > 200) throw new HTTPException(400, { message: "員工識別碼不正確。" });
    return c.json({ records: await listHrPayrollEmployeeHistory(c.get("db"), employeeUserId) });
  })
  .get("/payroll/runs/:id", requirePermission("hr:payroll:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ run: await getHrPayrollRun(c.get("db"), c.req.param("id")) });
  })
  .post("/payroll/runs/:id/close", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ run: await closeHrPayrollRun(c.get("db"), c.req.param("id"), c.get("user")) });
  })
  .post("/payroll/runs/:id/withdraw", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json({ run: await withdrawHrPayrollRun(c.get("db"), c.req.param("id"), text(input, "reason", "撤回原因", 1000), c.get("user")) });
  })
  .delete("/payroll/runs/:id", requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await deleteHrPayrollRun(c.get("db"), c.req.param("id"), c.get("user")));
  })
  .post("/payroll/calculate",  requirePermission("hr:payroll:calculate"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    const selectedUsers = payrollEmployeeUserIds(input);
    const selectedWorkers = payrollWorkerIds(input);
    const mode = input.attendanceMode === undefined || input.attendanceMode === "all" || input.attendanceMode === "general" || input.attendanceMode === "scheduled" ? input.attendanceMode : null;
    if (mode === null) throw new HTTPException(400, { message: "員工出勤方式篩選不正確。" });
    const payDate = input.payDate === undefined ? undefined : date(input, "payDate");
    const runName = input.runName === undefined ? undefined : text(input, "runName", "結算名稱", 20);
    const calculation = {
      periodKey: periodKey(input), payDate: payDate ?? undefined, runName, employeeUserIds: selectedUsers, workerIds: selectedWorkers,
      attendanceMode: mode as "all" | "general" | "scheduled" | undefined, requestId: input.requestId === undefined ? undefined : text(input, "requestId", "請求識別碼", 200),
      monthlyDivisorDays: optionalInteger(input, "monthlyDivisorDays", "月薪除數", 1, 366),
      standardDailyHours: input.standardDailyHours === undefined ? undefined : Number(input.standardDailyHours),
    };
    if (c.env.PAYROLL_QUEUE && c.env.PAYROLL_RUN_AGENT) {
      const expectedCount = input.expectedCount === undefined ? 0 : integerValue(input, "expectedCount", "試算人數", 0, 1000);
      const created = await createHrPayrollJob(c.get("db"), { calculation, expectedCount }, c.get("user"));
      // 已存在的工作若已送進 Queue，不要因重複 requestId 再製造一筆投遞；
      // 只有新工作或仍在 outbox pending 的工作需要補送，DO 另外負責抵抗 at-least-once 重複。
      if (created.created || created.job.dispatchPending) await enqueuePayrollJob(c.env, c.get("db"), created.job.jobId);
      return c.json({ job: await getHrPayrollJob(c.get("db"), created.job.jobId) }, 202);
    }
    return c.json({ run: await calculateHrPayroll(c.get("db"), calculation, c.get("user")) });
  })
  .get("/bonus/policies", requirePermission("hr:bonus:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const page = Number(c.req.query("page") ?? 1);
    const pageSize = Number(c.req.query("pageSize") ?? 25);
    const search = c.req.query("search")?.trim() ?? "";
    const scopeId = c.req.query("scopeId") ?? "all";
    const rawBonusKind = c.req.query("bonusKind") ?? "all";
    const rawPerformancePeriod = c.req.query("performancePeriod") ?? "all";
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !HR_BONUS_POLICY_PAGE_SIZES.includes(pageSize as (typeof HR_BONUS_POLICY_PAGE_SIZES)[number]) || search.length > 100) throw new HTTPException(400, { message: "獎金查詢條件不正確。" });
    if (rawBonusKind !== "all" && rawBonusKind !== "team_performance" && rawBonusKind !== "individual_performance") throw new HTTPException(400, { message: "績效歸屬篩選條件不正確。" });
    if (rawPerformancePeriod !== "all" && rawPerformancePeriod !== "current_month" && rawPerformancePeriod !== "previous_month") throw new HTTPException(400, { message: "業績期間篩選條件不正確。" });
    return c.json(await listHrBonusPolicies(c.get("db"), { page, pageSize, search, scopeId, bonusKind: rawBonusKind, performancePeriod: rawPerformancePeriod }));
  })
  .post("/bonus/policies", requirePermission("hr:bonus:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await createHrBonusPolicy(c.get("db"), {
      name: text(input, "name", "獎金名稱", 100), scopeId: input.scopeId === undefined ? undefined : text(input, "scopeId", "適用通路"), scopeIds: bonusScopeIds(input),
      bonusKind: bonusKind(input), performancePeriod: performancePeriod(input), ratePpm: integerValue(input, "ratePpm", "獎金比例（ppm）", 0, 1_000_000), guaranteeMinor: integerValue(input, "guaranteeMinor", "保底金額（分）", 0, Number.MAX_SAFE_INTEGER), employeeUserIds: employeeUserIds(input), employeeAssignments: bonusEmployeeAssignments(input), assignmentValidFrom: input.assignmentValidFrom === undefined ? undefined : date(input, "assignmentValidFrom")!,
    }, c.get("user")), 201);
  })
  .patch("/bonus/policies/:versionId", requirePermission("hr:bonus:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await updateHrBonusPolicy(c.get("db"), {
      policyVersionId: c.req.param("versionId"), name: text(input, "name", "獎金名稱", 100), scopeId: input.scopeId === undefined ? undefined : text(input, "scopeId", "適用通路"), scopeIds: bonusScopeIds(input),
      bonusKind: bonusKind(input), performancePeriod: performancePeriod(input), ratePpm: integerValue(input, "ratePpm", "獎金比例（ppm）", 0, 1_000_000), guaranteeMinor: integerValue(input, "guaranteeMinor", "保底金額（分）", 0, Number.MAX_SAFE_INTEGER), validFrom: date(input, "validFrom")!, employeeUserIds: employeeUserIds(input), employeeAssignments: bonusEmployeeAssignments(input), assignmentValidFrom: input.assignmentValidFrom === undefined ? undefined : date(input, "assignmentValidFrom")!,
    }, c.get("user")));
  })
  .delete("/bonus/policies/:versionId", requirePermission("hr:bonus:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await deleteHrBonusPolicy(c.get("db"), c.req.param("versionId"), c.get("user")));
  })
  .post("/bonus/policies/:versionId/void", requirePermission("hr:bonus:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json(await voidHrBonusPolicyVersion(c.get("db"), c.req.param("versionId"), c.get("user")));
  })
  .get("/bonus/assignments", requirePermission("hr:bonus:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    return c.json({ assignments: await listHrBonusAssignments(c.get("db")) });
  })
  .post("/bonus/policies/:versionId/members", requirePermission("hr:bonus:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw hrAdminMessage();
    const input = await body(c);
    return c.json(await assignHrBonusPolicyMember(c.get("db"), {
      policyVersionId: c.req.param("versionId"), employeeUserId: text(input, "employeeUserId", "員工"), validFrom: date(input, "validFrom")!, validTo: date(input, "validTo", true), weightUnits: input.weightUnits === undefined ? undefined : integerValue(input, "weightUnits", "權重", 1, 1000),
    }, c.get("user")), 201);
  })
  .get("/employees", requireAnyPermission("hr:employee:read", "hr:office:read"), async (c) => {
    const page = calendarNumber(c.req.query("page"), 1, "頁碼", 1, 10000);
    const rawPageSize = c.req.query("pageSize");
    const pageSize = rawPageSize === undefined ? 25 : Number(rawPageSize);
    if (!HR_EMPLOYEE_PAGE_SIZES.includes(pageSize as (typeof HR_EMPLOYEE_PAGE_SIZES)[number])) throw new HTTPException(400, { message: "每頁筆數不正確。" });
    const status = c.req.query("status") ?? "all";
    if (status !== "all" && status !== "employable" && status !== "active" && status !== "invited" && status !== "disabled") throw new HTTPException(400, { message: "帳號狀態不正確。" });
    const employmentStatus = c.req.query("employmentStatus");
    if (employmentStatus !== undefined && employmentStatus !== "active" && employmentStatus !== "inactive") throw new HTTPException(400, { message: "任職狀態不正確。" });
    const sortField = c.req.query("sortField") ?? "employeeNumber";
    if (sortField !== "employeeNumber" && sortField !== "name" && sortField !== "email" && sortField !== "status") throw new HTTPException(400, { message: "排序欄位不正確。" });
    const sortDirection = c.req.query("sortDirection") === "desc" ? "desc" : "asc";
    const search = c.req.query("search")?.trim() ?? "";
    if (search.length > 100) throw new HTTPException(400, { message: "搜尋條件不正確。" });
    const personKind = c.req.query("personKind") ?? "employee";
    if (personKind !== "all" && personKind !== "employee" && personKind !== "worker") throw new HTTPException(400, { message: "人員類型不正確。" });
    return c.json(personKind === "employee"
      ? await listHrEmployees(c.get("db"), { page, pageSize, search, status, employmentStatus, today: formatTaipeiDate(new Date()), sortField, sortDirection, includeLineBinding: true })
      : await listHrPersonnel(c.get("db"), { page, pageSize, search, status, employmentStatus, today: formatTaipeiDate(new Date()), sortField, sortDirection, personKind, includeLineBinding: true }));
  })
  .get("/supervisor-candidates", requirePermission("hr:employee:write"), async (c) => c.json({ users: await listHrSupervisorCandidates(c.get("db"), c.req.query("exclude") ?? c.get("user").id) }))
  .get("/employees/:id", requireAnyPermission("hr:employee:read", "hr:office:read"), async (c) => {
    const fullAccess = await isHrAdministrator(c.get("db"), c.get("user").id);
    return c.json(await getHrPerson(c.get("db"), c.req.param("id"), {
      // 只靠 hr:office:read 進來的人只拿員工、任職與出勤設定，營運 scope 歷史不給。
      includeScopeAssignments: can(c.get("user"), "hr:employee:read"),
      includePersonalData: fullAccess && can(c.get("user"), "hr:employee:read"),
      includeCompensation: fullAccess, includeInsurance: fullAccess, includeLeave: fullAccess, includeAttendanceEvents: fullAccess,
      includeEmploymentActions: can(c.get("user"), "hr:employee:write"),
    }));
  })
  .get("/employments/:id/rfid-card", requirePermission("hr:employee:read"), async (c) => c.json({ card: await getHrRfidCard(c.get("db"), c.req.param("id")) }))
  .post("/employments/:id/rfid-enrollments", requirePermission("hr:employee:write"), async (c) => {
    if (!c.env.RFID_GATEWAY_TOKEN?.trim()) throw new HTTPException(503, { message: "RFID Gateway 尚未完成伺服器設定，暫時無法感應綁卡。" });
    return c.json(await beginHrRfidEnrollment(c.get("db"), c.req.param("id"), c.get("user")), 201);
  })
  .get("/employments/:id/rfid-enrollments/:sessionId", requirePermission("hr:employee:write"), async (c) => c.json({ enrollment: await getHrRfidEnrollment(c.get("db"), c.req.param("id"), c.req.param("sessionId")) }))
  .post("/employments/:id/rfid-enrollments/:sessionId/confirm", requirePermission("hr:employee:write"), async (c) => c.json(await confirmHrRfidEnrollment(c.get("db"), c.req.param("id"), c.req.param("sessionId"), c.get("user"))))
  .post("/employments/:id/rfid-enrollments/:sessionId/cancel", requirePermission("hr:employee:write"), async (c) => c.json(await cancelHrRfidEnrollment(c.get("db"), c.req.param("id"), c.req.param("sessionId"), c.get("user"))))
  .delete("/employments/:id/rfid-card", requirePermission("hr:employee:write"), async (c) => c.json(await revokeHrRfidCard(c.get("db"), c.req.param("id"), c.get("user"))))
  .get("/employees/:id/photo", requirePermission("hr:employee:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以查看員工大頭貼。" });
    const person = await getHrPerson(c.get("db"), c.req.param("id"));
    return readEmployeePhoto(c, person.employee.employmentId);
  })
  .post("/employees/:id/photo", requirePermission("hr:employee:write"), employeePhotoBodyLimit, async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理員工大頭貼。" });
    return uploadEmployeePhoto(c, (await getHrPerson(c.get("db"), c.req.param("id"))).employee);
  })
  .delete("/employees/:id/photo", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理員工大頭貼。" });
    const person = await getHrPerson(c.get("db"), c.req.param("id"));
    if (person.employee.personKind !== "employee") throw new HTTPException(404, { message: "找不到正式員工資料。" });
    return removeEmployeePhoto(c, person.employee.employmentId, revision(await body(c)));
  })
  .post("/employees", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await assignHrEmployee(c.get("db"), {
      userId: text(input, "userId", "使用者"), legalName: text(input, "legalName", "正式姓名", 100), employeeNumber: text(input, "employeeNumber", "員工編號", 40),
      position: text(input, "position", "職位", 100), attendanceMode: input.attendanceMode === undefined ? undefined : attendanceMode(input), serviceStartOn: input.serviceStartOn === undefined ? undefined : date(input, "serviceStartOn")!, revision: input.revision === undefined ? undefined : revision(input),
    }, c.get("user")), 201);
  })
  .patch("/employees/:id", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    if (input.personalData !== undefined && !await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理員工個資。" });
    return c.json(await updateHrEmployee(c.get("db"), c.req.param("id"), {
      legalName: text(input, "legalName", "正式姓名", 100), employeeNumber: text(input, "employeeNumber", "員工編號", 40), position: text(input, "position", "職位", 100),
      personalData: input.personalData,
      supervisorUserId: input.supervisorUserId === undefined ? undefined : nullableText(input, "supervisorUserId", "主管"),
      serviceStartOn: input.serviceStartOn === undefined ? undefined : date(input, "serviceStartOn")!, revision: revision(input),
    }, c.get("user")));
  })
  .patch("/employees/:id/supervisor", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await updateHrEmployeeSupervisor(c.get("db"), c.req.param("id"), { supervisorUserId: nullableText(input, "supervisorUserId", "主管"), revision: revision(input) }, c.get("user")));
  })
  .patch("/employments/:id/service-period", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await updateHrEmploymentServicePeriod(c.get("db"), c.req.param("id"), { serviceStartOn: date(input, "serviceStartOn")!, revision: revision(input) }, c.get("user")));
  })
  .post("/employments/:id/compensation", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理薪資資料。" });
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    const validTo = date(input, "validTo", true);
    period(validFrom, validTo);
    return c.json(await createHrCompensationVersion(c.get("db"), {
      employmentId: c.req.param("id"), validFrom, validTo, payBasis: payBasis(input),
      baseAmountMinor: integerValue(input, "baseAmountMinor", "薪資金額（分）", 0, Number.MAX_SAFE_INTEGER),
      overtimeHourlyMinor: input.overtimeHourlyMinor === null || input.overtimeHourlyMinor === undefined || input.overtimeHourlyMinor === "" ? null : integerValue(input, "overtimeHourlyMinor", "加班固定時薪（分）", 1, Number.MAX_SAFE_INTEGER),
      note: noteValue(input), items: compensationItems(input),
    }, c.get("user")), 201);
  })
  .post("/employments/:id/compensation/:versionId/void", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理薪資資料。" });
    return c.json(await voidHrCompensationVersion(c.get("db"), c.req.param("id"), c.req.param("versionId"), c.get("user")));
  })
  .post("/employments/:id/insurance/estimate", requirePermission("hr:employee:read"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以試算勞健保金額。" });
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    if (!Array.isArray(input.versions) || input.versions.length < 1 || input.versions.length > 2) throw new HTTPException(400, { message: "試算投保版本格式不正確。" });
    const versions = input.versions.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆試算投保版本格式不正確。` });
      const item = raw as Record<string, unknown>;
      const scheme = insuranceScheme(item);
      const status = insuranceStatus(item);
      return {
        scheme, status,
        insuredAmountMinor: status === "withdrawn" ? 0 : integerValue(item, "insuredAmountMinor", "投保金額（分）", 0, Number.MAX_SAFE_INTEGER),
        dependentCount: scheme === "health" ? integerValue(item, "dependentCount", "眷屬人數", 0, 3) : 0,
      };
    });
    return c.json({ estimates: await estimateHrInsuranceContributions(c.get("db"), { validFrom, versions }) });
  })
  .post("/employments/:id/insurance", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理勞健保資料。" });
    const input = await body(c);
    // 勞保與健保在同一個 Dialog 編輯，一次送進來才能在同一個 batch 裡要嘛都寫、要嘛都不寫。
    if (!Array.isArray(input.versions) || input.versions.length < 1 || input.versions.length > 2) throw new HTTPException(400, { message: "投保版本格式不正確。" });
    const versions = input.versions.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HTTPException(400, { message: `第 ${index + 1} 筆投保版本格式不正確。` });
      const item = raw as Record<string, unknown>;
      const scheme = insuranceScheme(item);
      const status = insuranceStatus(item);
      const validFrom = date(item, "validFrom")!;
      const validTo = date(item, "validTo", true);
      period(validFrom, validTo);
      const sourceKind: "manual" | "official" | null = item.sourceKind === "manual" ? "manual" : item.sourceKind === "official" ? "official" : null;
      if (!sourceKind) throw new HTTPException(400, { message: "級距來源不正確。" });
      return {
        employmentId: c.req.param("id"), scheme, status, validFrom, validTo,
        insuredAmountMinor: status === "withdrawn" ? 0 : integerValue(item, "insuredAmountMinor", "投保金額（分）", 0, Number.MAX_SAFE_INTEGER),
        dependentCount: scheme === "health" ? integerValue(item, "dependentCount", "眷屬人數", 0, 3) : 0,
        rateYear: integerValue(item, "rateYear", "級距年度", 1900, 9999), sourceKind,
        // 人工覆寫與退保沒有官方來源，Dialog 送 ""；官方來源必填由 db 層檢查。
        sourceUrl: nullableText(item, "sourceUrl", "資料來源", 500) ?? "", note: noteValue(item),
      };
    });
    return c.json(await createHrInsuranceVersions(c.get("db"), versions, c.get("user")), 201);
  })
  .post("/employments/:id/insurance/void", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理勞健保資料。" });
    const input = await body(c);
    if (!Array.isArray(input.versionIds) || input.versionIds.length < 1 || input.versionIds.length > 2 || input.versionIds.some((value) => typeof value !== "string" || !value.trim()) || new Set(input.versionIds).size !== input.versionIds.length) throw new HTTPException(400, { message: "勞健保版本格式不正確。" });
    return c.json(await voidHrInsuranceVersions(c.get("db"), c.req.param("id"), input.versionIds as string[], c.get("user")));
  })
  .post("/employments/:id/insurance/:versionId/void", requirePermission("hr:employee:write"), async (c) => {
    if (!await isHrAdministrator(c.get("db"), c.get("user").id)) throw new HTTPException(403, { message: "只有全平台 HR 管理者可以管理勞健保資料。" });
    return c.json(await voidHrInsuranceVersions(c.get("db"), c.req.param("id"), [c.req.param("versionId")], c.get("user")));
  })
  .post("/employments", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await assignHrEmployee(c.get("db"), {
      userId: text(input, "userId", "員工"), legalName: text(input, "legalName", "正式姓名", 100), employeeNumber: text(input, "employeeNumber", "員工編號", 40),
      position: text(input, "position", "職位", 100), attendanceMode: input.attendanceMode === undefined ? undefined : attendanceMode(input), serviceStartOn: input.serviceStartOn === undefined ? undefined : date(input, "serviceStartOn")!, revision: input.revision === undefined ? undefined : revision(input),
    }, c.get("user")), 201);
  })
  .patch("/employments/:id/attendance-mode", requirePermission("hr:office:write"), async (c) => {
    const input = await body(c);
    const selectedMode = attendanceMode(input);
    // 沒帶 monthlyRestDays 的舊呼叫只改出勤方式，保留原本的月休設定，避免意外改變薪資結算基準。
    const monthlyRestDays = selectedMode === "general" ? null : input.monthlyRestDays === undefined ? undefined : integerValue(input, "monthlyRestDays", "每月休假天數", 0, 31);
    return c.json(await updateHrEmploymentAttendanceMode(c.get("db"), c.req.param("id"), { attendanceMode: selectedMode, monthlyRestDays, revision: revision(input) }, c.get("user")));
  })
  .get("/employments/:id/offboarding", requirePermission("hr:employee:read"), requirePermission("hr:payroll:read"), requireOffboardingAdmin, async (c) => {
    const lastDay = c.req.query("lastDay");
    return c.json(await getHrOffboarding(c.get("db"), c.req.param("id"), lastDay === undefined ? undefined : date({ lastDay }, "lastDay")!));
  })
  .post("/employments/:id/offboarding/bonus-estimate", requirePermission("hr:employee:read"), requirePermission("hr:payroll:read"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    return c.json(await estimateHrOffboardingBonus(c.get("db"), c.req.param("id"), date(input, "lastDay")!));
  })
  .post("/employments/:id/offboarding/severance-estimate", requirePermission("hr:employee:read"), requirePermission("hr:payroll:read"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    const reason = input.reason;
    if (reason !== "resignation" && reason !== "severance" && reason !== "other") throw new HTTPException(400, { message: "離職原因不正確。" });
    return c.json(await estimateHrSeverance(c.get("db"), c.req.param("id"), date(input, "lastDay")!, reason, severanceInput(input)));
  })
  .post("/employments/:id/offboarding", requirePermission("hr:employee:write"), requirePermission("admin:user:write"), requirePermission("hr:payroll:calculate"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    const reason = input.reason;
    if (reason !== "resignation" && reason !== "severance" && reason !== "other") throw new HTTPException(400, { message: "請選擇離職原因。" });
    return c.json(await createHrOffboarding(c.get("db"), c.req.param("id"), { ...offboardingPlan(input), lastDay: date(input, "lastDay")!, reason, note: text(input, "note", "離職說明", 1000), revision: revision(input), reviewed: booleanValue(input, "reviewed", "結算覆核聲明") }, c.get("user")), 201);
  })
  .patch("/employments/:id/offboarding", requirePermission("hr:payroll:calculate"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    return c.json(await updateHrOffboardingPlan(c.get("db"), c.req.param("id"), { ...offboardingPlan(input), revision: revision(input), reviewed: booleanValue(input, "reviewed", "結算覆核聲明") }, c.get("user")));
  })
  .post("/employments/:id/offboarding/calculate", requirePermission("hr:payroll:calculate"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    const detail = await getHrOffboarding(c.get("db"), c.req.param("id"));
    if (!detail.departure || !detail.employee.userId) throw new HTTPException(409, { message: "請先確認離職資料；完成後才能建立最後薪資試算。" });
    const payDate = date(input, "payDate")!;
    if (payDate < detail.departure.lastDay) throw new HTTPException(400, { message: "最後結算發薪日不能早於契約最後一天。" });
    return c.json({ run: await calculateHrPayroll(c.get("db"), { periodKey: detail.departure.lastDay.slice(0, 7), employeeUserIds: [detail.employee.userId], workerIds: [], payDate, runName: "離職結算" }, c.get("user")) }, 201);
  })
  .post("/employments/:id/offboarding/clock-correction", requirePermission("hr:request:review"), requirePermission("hr:employee:write"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    const eventKind = input.requestedEventKind;
    if (eventKind !== "clock_in" && eventKind !== "clock_out") throw new HTTPException(400, { message: "補打卡類型不正確。" });
    return c.json(await createHrOffboardingClockCorrection(c.get("db"), c.req.param("id"), { ...requestedAt(input), requestedEventKind: eventKind, reason: text(input, "reason", "代登核定原因", 1000) }, c.get("user")), 201);
  })
  .post("/employments/:id/offboarding/payment", requirePermission("hr:payroll:calculate"), requireOffboardingAdmin, async (c) => {
    const input = await body(c);
    return c.json(await recordHrOffboardingPayment(c.get("db"), c.req.param("id"), { runId: text(input, "runId", "薪資批次"), paidOn: date(input, "paidOn")!, paymentReference: text(input, "paymentReference", "付款憑證", 200), revision: revision(input) }, c.get("user")));
  })
  .patch("/employments/:id/end", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await archiveHrEmployment(c.get("db"), c.req.param("id"), revision(input), c.get("user")));
  })
  .post("/employments/:id/archive", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await archiveHrEmployment(c.get("db"), c.req.param("id"), revision(input), c.get("user")));
  })
  .post("/employments/:id/withdraw", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await archiveHrEmployment(c.get("db"), c.req.param("id"), revision(input), c.get("user")));
  })
  .post("/assignments", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    const validFrom = date(input, "validFrom")!;
    const validTo = date(input, "validTo", true);
    period(validFrom, validTo);
    return c.json(await createHrAssignment(c.get("db"), { employmentId: text(input, "employmentId", "任職紀錄"), scopeId: text(input, "scopeId", "營運據點"), validFrom, validTo }, c.get("user")), 201);
  })
  .patch("/assignments/:id/end", requirePermission("hr:employee:write"), async (c) => {
    const input = await body(c);
    return c.json(await endHrAssignment(c.get("db"), c.req.param("id"), { validTo: date(input, "validTo")!, revision: revision(input) }, c.get("user")));
  });
