import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { HrError } from "./hr-people.js";
import { hrEmployments, hrEmploymentServicePeriods } from "./schema/hr-people.js";
import { hrPayslips, hrPayslipLines, hrPayslipCompensationLinks, hrPayrollPeriods, hrPayrollRuns } from "./schema/hr-payroll-runs.js";
import { hrCompensationVersions } from "./schema/hr-payroll.js";

import type { HrSeveranceInput, HrSeveranceService, HrSeveranceEstimate, HrSeveranceSnapshot } from "./hr-severance-fields.js";
export type { HrSeveranceInput, HrSeveranceEstimate, HrSeveranceSnapshot } from "./hr-severance-fields.js";

function dateParts(value: string) { return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)), day: Number(value.slice(8, 10)) }; }
function dateKey(value: { year: number; month: number; day: number }) { return value.year * 10_000 + value.month * 100 + value.day; }
function monthDays(year: number, month: number) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }
function validDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-01-01" && value <= "9998-12-31" && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function nextDay(value: string) { return new Date(Date.parse(`${value}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); }
function shiftMonths(value: string, months: number) {
  const date = dateParts(value);
  const first = new Date(Date.UTC(date.year, date.month - 1 + months, 1));
  first.setUTCDate(Math.min(date.day, monthDays(first.getUTCFullYear(), first.getUTCMonth() + 1)));
  return first.toISOString().slice(0, 10);
}

/** 曆年月日與月底借位沿用勞動部試算表算法；法源及邊界案例見 PRD。
 * https://calcr2.mol.gov.tw/js/zhHantTW/commonUse.js (Func_Seniority)
 * 不以總天數除以 365 代替曆年月日；Gregorian 閏年以 UTC 實際月長判斷。
 */
export function severanceService(start: string, endExclusive: string): HrSeveranceService {
  if (!validDate(start) || !validDate(endExclusive) || endExclusive < start) throw new HrError(400, "資遣年資日期不正確。 ");
  if (start === endExclusive) return { years: 0, months: 0, days: 0 };
  const from = dateParts(start), end = dateParts(endExclusive);
  let years = end.year - from.year;
  if (end.month * 100 + end.day < from.month * 100 + from.day) years -= 1;
  let months = (end.year - from.year - years) * 12 + end.month - from.month;
  if (end.day < from.day) months -= 1;
  const totalMonths = (from.year + years) * 12 + from.month - 1 + months;
  const cursor = { year: Math.floor(totalMonths / 12), month: totalMonths % 12 + 1, day: from.day };
  const previousEnd = dateParts(new Date(Date.parse(`${endExclusive}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
  if (end.day === 1 && cursor.day > monthDays(previousEnd.year, previousEnd.month)) return { years, months, days: 0 };
  let days = 0;
  for (let step = 0; step < 40; step += 1) {
    cursor.day += 1;
    const leap = monthDays(cursor.year, 2) === 29;
    if (cursor.day === 32) { cursor.day = [2, 4, 6, 9, 11].includes(cursor.month) ? 2 : 1; cursor.month += 1; }
    else if (cursor.day === 31 && [2, 4, 6, 9, 11].includes(cursor.month)) { cursor.day = cursor.month === 2 ? 2 : 1; cursor.month += 1; }
    else if (cursor.month === 2 && cursor.day === 30) { cursor.day = leap ? 1 : 2; cursor.month = 3; }
    else if (cursor.month === 2 && cursor.day === 29 && !leap) { cursor.day = 1; cursor.month = 3; }
    if (cursor.month === 13) { cursor.month = 1; cursor.year += 1; }
    if (dateKey(cursor) > dateKey(end)) return { years, months, days };
    days += 1;
  }
  throw new HrError(400, "無法判斷資遣年資，請確認日期。 ");
}

export function calculateSeveranceBases(serviceStartOn: string, lastDay: string, regime: HrSeveranceInput["regime"], newSystemStartOn?: string | null) {
  if (!validDate(serviceStartOn) || !validDate(lastDay) || serviceStartOn > lastDay || !["new", "old", "mixed"].includes(regime)) throw new HrError(400, "資遣年資或制度不正確。 ");
  const end = nextDay(lastDay);
  const zero = { years: 0, months: 0, days: 0 };
  let oldService = zero, newService = zero;
  if (regime === "new") {
    if (serviceStartOn < "2005-07-01") throw new HrError(400, "2005-07-01 前到職者請確認舊制保留年資，選擇舊制或新舊制分段，不可直接將全期當新制。 ");
    newService = severanceService(serviceStartOn, end);
  } else if (regime === "old") oldService = severanceService(serviceStartOn, end);
  else {
    if (!newSystemStartOn || !validDate(newSystemStartOn) || newSystemStartOn < "2005-07-01" || newSystemStartOn <= serviceStartOn || newSystemStartOn > lastDay) throw new HrError(400, "新制轉換日須在到職日之後、離職日以內，且不早於 2005-07-01。 ");
    oldService = severanceService(serviceStartOn, newSystemStartOn);
    newService = severanceService(newSystemStartOn, end);
  }
  const oldBaseTwelfths = oldService.years * 12 + oldService.months + (oldService.days > 0 ? 1 : 0);
  const newBase720ths = Math.min(4320, newService.years * 360 + newService.months * 30 + newService.days);
  return { oldService, newService, oldBaseTwelfths, newBase720ths };
}
function ceilSeveranceDollars(averageNumeratorMinor: number, averageDenominator: number, oldBaseTwelfths: number, newBase720ths: number) {
  // 比照勞動部試算表，新舊制各自進位至元後合計；BigInt 避免先捨入平均工資而少給。
  const denominator = 720n * BigInt(averageDenominator) * 100n;
  const amount = (units: number) => ((BigInt(averageNumeratorMinor) * BigInt(units) + denominator - 1n) / denominator) * 100n;
  return Number(amount(oldBaseTwelfths * 60) + amount(newBase720ths));
}

/** 只對完整、已核定、可辨識工資且無假勤排除疑慮的六個月自動取平均；不以最後底薪補缺月。 */
export async function estimateHrSeverance(db: Database, employmentId: string, lastDay: string, reason: "resignation" | "severance" | "other", input: HrSeveranceInput): Promise<HrSeveranceEstimate> {
  if (!input || typeof input !== "object" || !["resignation", "severance", "other"].includes(reason)) throw new HrError(400, "請提供資遣費試算資料與離職原因。 ");
  const [employee] = await db.select({ serviceStartOn: hrEmploymentServicePeriods.serviceStartOn }).from(hrEmployments)
    .leftJoin(hrEmploymentServicePeriods, eq(hrEmploymentServicePeriods.employmentId, hrEmployments.id)).where(eq(hrEmployments.id, employmentId)).limit(1);
  if (!employee?.serviceStartOn) throw new HrError(409, "請先設定服務年資起算日，再試算資遣費。 ");
  if (!validDate(lastDay) || lastDay < employee.serviceStartOn) throw new HrError(400, "資遣試算的離職日不正確。 ");
  const entitled = reason === "severance" || reason === "other" && input.entitled === true;
  if (!["auto", "manual"].includes(input.mode) || !["new", "old", "mixed"].includes(input.regime)) throw new HrError(400, "請選擇資遣試算制度與金額模式。 ");
  const sixMonthsStart = shiftMonths(lastDay, -6);
  const start = employee.serviceStartOn > sixMonthsStart ? employee.serviceStartOn : sixMonthsStart;
  const bases = entitled ? calculateSeveranceBases(employee.serviceStartOn, lastDay, input.regime, input.newSystemStartOn) : { oldService: { years: 0, months: 0, days: 0 }, newService: { years: 0, months: 0, days: 0 }, oldBaseTwelfths: 0, newBase720ths: 0 };
  const warnings: string[] = [];
  const wageMonths: HrSeveranceEstimate["wageMonths"] = [];
  let monthlyAverageWageMinor: number | null = null;
  let averageWageFraction: HrSeveranceEstimate["averageWageFraction"] = null;
  let averageWageSource: HrSeveranceEstimate["averageWageSource"] = "not_applicable";
  let averageWageBasis = "一般自願離職或未確認法定給付事由，不自動給付資遣費。";
  if (entitled) {
    const slips = await db.select({ runId: hrPayrollRuns.id, periodKey: hrPayrollPeriods.periodKey, payslipId: hrPayslips.id }).from(hrPayslips)
      .innerJoin(hrPayrollRuns, eq(hrPayrollRuns.id, hrPayslips.payrollRunId)).innerJoin(hrPayrollPeriods, eq(hrPayrollPeriods.id, hrPayrollRuns.payrollPeriodId))
      .where(and(eq(hrPayslips.employmentId, employmentId), sql`${hrPayrollPeriods.periodKey} >= ${start.slice(0, 7)} AND ${hrPayrollPeriods.periodKey} <= ${lastDay.slice(0, 7)}`,
        sql`EXISTS (SELECT 1 FROM hr_payroll_closed_employees c WHERE c.employment_id=${employmentId} AND c.payroll_run_id=${hrPayrollRuns.id} AND c.period_key=${hrPayrollPeriods.periodKey})`,
        sql`NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=${hrPayrollRuns.id}) AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=${hrPayrollRuns.id} AND w.person_kind='employee' AND w.person_id=${employmentId})`));
    for (let month = `${start.slice(0, 7)}-01`; month < lastDay; month = shiftMonths(month, 1)) {
      const periodKey = month.slice(0, 7);
      const candidates = slips.filter((slip) => slip.periodKey === periodKey);
      let issue: string | null = candidates.length !== 1 ? "缺少唯一已核定薪資" : null;
      let wageMinor = 0;
      if (!issue) {
        const lines = await db.select().from(hrPayslipLines).where(eq(hrPayslipLines.payslipId, candidates[0]!.payslipId));
        if (!lines.some((line) => line.lineKey === "base_salary")) issue = "缺少本薪明細";
        if (!lines.some((line) => line.lineKey === "attendance_summary")) issue = "缺少可覆核的出勤摘要";
        // 本薪的 payBasis 是月初標籤，零收入的月中時薪／日薪區段也必須納入資格判斷。
        const versions = await db.select({ payBasis: hrCompensationVersions.payBasis, validFrom: hrCompensationVersions.validFrom, validTo: hrCompensationVersions.validTo, voidedAt: hrCompensationVersions.voidedAt })
          .from(hrPayslipCompensationLinks).innerJoin(hrCompensationVersions, eq(hrCompensationVersions.id, hrPayslipCompensationLinks.compensationVersionId))
          .where(and(eq(hrPayslipCompensationLinks.payslipId, candidates[0]!.payslipId), eq(hrCompensationVersions.employmentId, employmentId)));
        const monthEnd = shiftMonths(month, 1);
        if (versions.some((version) => version.payBasis !== "monthly" || version.voidedAt !== null)) issue = "全月敘薪含非月薪或已作廢來源，須人工覆核平均工資";
        for (let day = month; day < monthEnd; day = nextDay(day)) {
          if (versions.filter((version) => version.validFrom <= day && (version.validTo === null || version.validTo > day) && version.voidedAt === null).length !== 1) { issue = "無法確認全月唯一且完整的敘薪來源"; break; }
        }
        for (const line of lines) {
          if (line.lineKey === "attendance_summary") {
            try {
              const explanation = JSON.parse(line.explanationJson) as { missingPunchDays?: number } | null;
              if (explanation?.missingPunchDays !== 0) issue = "歷史薪資有缺卡或未確認的出勤摘要，須人工覆核平均工資";
            } catch { issue = "歷史薪資出勤摘要無法解析"; }
            continue;
          }
          if (line.lineKey === "labor_insurance" || line.lineKey === "health_insurance") continue;
          if (line.lineKey === "base_salary") {
            try {
              const explanation = JSON.parse(line.explanationJson) as { payBasis?: string };
              if (explanation.payBasis !== "monthly") issue = "非單純月薪，須核對平均工資最低保障";
            } catch { issue = "薪資來源說明無法解析"; }
          }
          if (/^(base_salary|monthly_rest_adjustment|overtime|booth_bonus|typhoon_stop_pay|special_workday)$/.test(line.lineKey) || /^(salary_item_|bonus_|special_allowance_)/.test(line.lineKey)) wageMinor += line.direction === "earning" ? line.amountMinor : -line.amountMinor;
          else if (line.amountMinor !== 0) issue = "含加扣項、未休特休或其他須核對歸屬的金額";
        }
      }
      if (wageMinor < 0) issue = "工資項目合計為負，請覆核來源";
      wageMonths.push({ periodKey, runId: candidates.length === 1 ? candidates[0]!.runId : null, wageMinor: issue ? null : wageMinor, issue });
    }
    const [leave] = await db.all<{ n: number }>(sql`SELECT
      (SELECT count(*) FROM hr_leave_requests WHERE employment_id=${employmentId} AND status='approved' AND starts_on < ${lastDay} AND ends_on > ${start})
      + (SELECT count(*) FROM hr_monthly_leave_entries WHERE employment_id=${employmentId} AND leave_date >= ${start} AND leave_date < ${lastDay}) AS n`);
    const fullSixMonths = start === sixMonthsStart && start.endsWith("-01") && lastDay.endsWith("-01") && wageMonths.length === 6;
    if (!fullSixMonths) warnings.push("計算期間包含畸零月份或任職未滿六個月；月薪資單無法精確拆出法定期間，請補入覆核的月平均工資。");
    if (leave?.n) warnings.push("期間內有請假／月度假勤，須核對法定排除期日及工資，不直接套用六個月除以六。");
    if (wageMonths.some((month) => month.issue)) warnings.push("薪資來源不完整或含須人工判定的工資項目，不以底薪或零元代替。");
    if (input.monthlyAverageWageMinor !== undefined && input.monthlyAverageWageMinor !== null) {
      if (!Number.isSafeInteger(input.monthlyAverageWageMinor) || input.monthlyAverageWageMinor <= 0 || input.monthlyAverageWageMinor > 100_000_000_000 || !input.averageWageBasis?.trim() || input.averageWageBasis.length > 1000) throw new HrError(400, "人工月平均工資須為正數，並填寫期間、工資項目及排除期日的覆核依據。 ");
      monthlyAverageWageMinor = input.monthlyAverageWageMinor;
      averageWageFraction = { numeratorMinor: input.monthlyAverageWageMinor, denominator: 1 };
      averageWageSource = "manual";
      averageWageBasis = input.averageWageBasis.trim();
    } else {
      averageWageSource = "payroll";
      averageWageBasis = "計算事由發生日前完整六個月、本人已核定薪資的工資項目合計 ÷ 6（保費不扣除）；薪資項目假設均屬本期工作對價，非工資或跨期給付須另行覆核。";
      if (fullSixMonths && !leave?.n && wageMonths.every((month) => month.issue === null)) {
        const total = wageMonths.reduce((sum, month) => sum + month.wageMinor!, 0);
        if (Number.isSafeInteger(total) && total > 0 && total <= 600_000_000_000) {
          averageWageFraction = { numeratorMinor: total, denominator: 6 };
          monthlyAverageWageMinor = Math.round(total / 6);
        } else warnings.push("工資合計無效，請覆核月平均工資，不自動以零元試算。");
      }
    }
    if (bases.oldBaseTwelfths > 0) warnings.push("舊制試算假設計算年資均適用勞基法；適用前約定、退休資格或其他特殊年資須另行覆核，不以本試算取代退休金判斷。");
  }
  const automaticMinor = !entitled ? 0 : averageWageFraction === null ? null : ceilSeveranceDollars(averageWageFraction.numeratorMinor, averageWageFraction.denominator, bases.oldBaseTwelfths, bases.newBase720ths);
  return { version: "tw-severance-v1", serviceStartOn: employee.serviceStartOn, lastDay, regime: input.regime, newSystemStartOn: input.regime === "mixed" ? input.newSystemStartOn! : null, entitled, averagePeriod: { start, endExclusive: lastDay }, wageMonths, monthlyAverageWageMinor, averageWageFraction, averageWageSource, averageWageBasis, ...bases, automaticMinor,
    formula: !entitled ? "無法定資遣給付事由：0 元" : `月平均工資 ×（舊制 ${bases.oldBaseTwelfths}/12 ＋ 新制 ${bases.newBase720ths}/720）；新制最多 6 個月，舊制畸零日進位一個月；新舊制各自無條件進位至元後合計。`, warnings };
}

/** 保存的 HR 覆核值不因本次結帳回寫而漂移；年資或自動取用的歷史薪資異動則要求重新覆核。 */
export async function hrSeveranceNeedsReview(db: Database, employmentId: string, reason: "resignation" | "severance" | "other", lastDay: string, json: string | null) {
  if (!json) return false; // 舊案原人工核定值不追溯改算。
  let snapshot: HrSeveranceSnapshot;
  try { snapshot = JSON.parse(json) as HrSeveranceSnapshot; } catch { return true; }
  if (snapshot.version !== "tw-severance-v1") return true;
  try {
    const current = await estimateHrSeverance(db, employmentId, lastDay, reason, { regime: snapshot.regime, newSystemStartOn: snapshot.newSystemStartOn, entitled: snapshot.entitled, mode: "auto",
      ...(snapshot.averageWageSource === "manual" ? { monthlyAverageWageMinor: snapshot.monthlyAverageWageMinor, averageWageBasis: snapshot.averageWageBasis } : {}) });
    return current.serviceStartOn !== snapshot.serviceStartOn || current.automaticMinor !== snapshot.automaticMinor ||
      snapshot.averageWageSource === "payroll" && snapshot.automaticMinor !== null && JSON.stringify(current.wageMonths) !== JSON.stringify(snapshot.wageMonths);
  } catch (error) { if (error instanceof HrError) return true; throw error; }
}

export async function resolveHrSeverance(db: Database, employmentId: string, lastDay: string, reason: "resignation" | "severance" | "other", input: HrSeveranceInput, finalMinor: number): Promise<HrSeveranceSnapshot> {
  const estimate = await estimateHrSeverance(db, employmentId, lastDay, reason, input);
  const adjustmentReason = input.adjustmentReason?.trim() ?? "";
  if (input.mode === "auto" && (estimate.automaticMinor === null || finalMinor !== estimate.automaticMinor)) throw new HrError(409, "資遣費資料不足或試算已變更，請補平均工資／重新試算；手動調整須明確切換模式並填原因。 ");
  if (input.mode === "manual" && (!adjustmentReason || adjustmentReason.length > 1000)) throw new HrError(400, "手動調整資遣費須填寫原因（最多 1000 字）。 ");
  if (!Number.isSafeInteger(finalMinor) || finalMinor < 0 || finalMinor > 100_000_000_000) throw new HrError(400, "資遣費核定金額不正確。 ");
  return { ...estimate, mode: input.mode, finalMinor, adjustmentReason };
}
