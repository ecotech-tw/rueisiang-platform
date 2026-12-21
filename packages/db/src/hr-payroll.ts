import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import type { Database } from "./client.js";
import { toDbTimestamp } from "./db-timestamp.js";
import { inJsonArray } from "./sql-lists.js";
import { HrError, writeHrMutation, type HrActor } from "./hr-people.js";
import { hrCompensationVersions, hrInsuranceContributionRules, hrInsuranceRateTables, hrInsuranceVersions } from "./schema/hr-payroll.js";

export type HrInsuranceScheme = "labor" | "health";
export type HrInsuranceContributionComponent = "ordinary_accident" | "employment";
export type HrInsuranceBracket = {
  level: number;
  lowerSalary: number;
  upperSalary: number | null;
  insuredAmount: number;
};

export interface HrInsuranceBracketTable {
  scheme: HrInsuranceScheme;
  year: number;
  sourceUrl: string;
  fetchedAt: string;
  brackets: HrInsuranceBracket[];
}

export class HrInsuranceRateError extends Error {}

const LABOR_SOURCE_URL = "https://apiservice.mol.gov.tw/OdService/download/A17000000J-020014-rpF";
const NHI_DATASET_METADATA_URL = "https://info.nhi.gov.tw/api/iode0010/v1/rest/dataset/A21030000I-B1000A";
const NHI_DATASET_URL = "https://info.nhi.gov.tw/api/iode0000s01/Dataset";
// 勞動部 resource 會更新成最新年度，解析時用「適用起日」驗證，避免把最新資料冒充成指定年度。
// 健保署的 resource ID 每年遞增，不能把某一年的尾碼當成下一年的規則，改由官方資料集索引查找。

function numberValue(value: string): number {
  const parsed = Number(value.replaceAll(",", "").replaceAll("元", "").trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new HrInsuranceRateError("官方級距資料格式不正確。");
  return parsed;
}

function salaryRange(value: string): { lowerSalary: number; upperSalary: number | null } {
  const numbers = [...value.matchAll(/\d[\d,]*/g)].map((match) => numberValue(match[0]));
  if (!numbers.length) throw new HrInsuranceRateError("官方級距資料缺少薪資範圍。");
  if (/以下/.test(value)) return { lowerSalary: 0, upperSalary: numbers[0]! };
  if (/以上/.test(value)) return { lowerSalary: numbers[0]!, upperSalary: null };
  if (numbers.length < 2) throw new HrInsuranceRateError("官方級距資料的薪資範圍不完整。");
  return { lowerSalary: numbers[0]!, upperSalary: numbers[1]! };
}

function parseLaborRows(value: unknown, sourceUrl: string, year: number): HrInsuranceBracketTable {
  if (!Array.isArray(value)) throw new HrInsuranceRateError("勞動部級距資料格式不正確。");
  const effectiveDate = `${year - 1911}0101`;
  const rows = value.filter((row): row is Record<string, string> => Boolean(row) && typeof row === "object"
    && (row as Record<string, unknown>)["適用起日"] === effectiveDate);
  const parseBracket = (row: Record<string, string>) => ({
    level: numberValue(row["投保薪資等級"] ?? ""),
    ...salaryRange(row["月薪資總額"] ?? ""),
    insuredAmount: numberValue(row["月投保薪資"] ?? ""),
  });
  const generalBrackets = rows.filter((row) => row["身分別"] === "一般勞工").map(parseBracket);
  const partTimeBrackets = rows.filter((row) => row["身分別"] === "部分工時勞工").map(parseBracket);
  if (!generalBrackets.length) throw new HrInsuranceRateError(`勞動部沒有民國 ${year - 1911} 年一般勞工級距資料。`);

  // 一般勞工資料從基本工資起算；不高於基本工資的投保級距在同一份官方資料的部分工時表中。
  // 合併兩段後，月薪低於基本工資的員工才不會被錯套到第一個一般勞工級距。
  const generalMinimum = generalBrackets.find((bracket) => bracket.lowerSalary === 0)?.upperSalary;
  const lowerPartTimeBrackets = generalMinimum === undefined || generalMinimum === null
    ? []
    : partTimeBrackets.filter((bracket) => bracket.upperSalary !== null && bracket.upperSalary <= generalMinimum);
  const generalBracketsAfterMinimum = generalMinimum === undefined || generalMinimum === null
    ? generalBrackets
    : generalBrackets.filter((bracket) => bracket.lowerSalary > generalMinimum);
  const brackets = (lowerPartTimeBrackets.length
    ? [...lowerPartTimeBrackets, ...generalBracketsAfterMinimum]
    : generalBrackets
  ).map((bracket, index) => ({ ...bracket, level: index + 1 }));
  if (!brackets.length) throw new HrInsuranceRateError(`勞動部沒有民國 ${year - 1911} 年一般勞工級距資料。`);
  return { scheme: "labor", year, sourceUrl, fetchedAt: toDbTimestamp(), brackets };
}

function csvRows(value: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === '"') {
      if (quoted && value[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell); cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && value[index + 1] === "\n") index += 1;
      row.push(cell); cell = "";
      if (row.some((part) => part.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseHealthCsv(value: string, sourceUrl: string, year: number): HrInsuranceBracketTable {
  const rows = csvRows(value.replace(/^\uFEFF/, ""));
  const header = rows[0] ?? [];
  const insuredIndex = header.findIndex((part) => part.includes("月投保金額"));
  const salaryIndex = header.findIndex((part) => part.includes("實際薪資月額"));
  const levelIndex = header.findIndex((part) => part.includes("投保等級"));
  if (insuredIndex < 0 || salaryIndex < 0 || levelIndex < 0) throw new HrInsuranceRateError("健保署級距資料欄位不正確。");
  const brackets = rows.slice(1).map((row) => ({
    level: numberValue(row[levelIndex] ?? ""),
    ...salaryRange(row[salaryIndex] ?? ""),
    insuredAmount: numberValue(row[insuredIndex] ?? ""),
  }));
  if (!brackets.length) throw new HrInsuranceRateError("健保署級距資料沒有級距。");
  return { scheme: "health", year, sourceUrl, fetchedAt: toDbTimestamp(), brackets };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function healthSourceUrl(value: unknown, year: number): string {
  if (!isRecord(value) || !Array.isArray(value.distribution)) throw new HrInsuranceRateError("健保署級距資料索引格式不正確。");
  const description = `${year - 1911}年1月全民健康保險投保金額分級表`;
  const resource = value.distribution.find((item): item is Record<string, unknown> => isRecord(item)
    && item.resourceDescription === description && typeof item.resourceID === "string");
  if (!resource) throw new HrInsuranceRateError(`健保署尚未發布民國 ${year - 1911} 年的級距資料。`);
  return `${NHI_DATASET_URL}?rId=${encodeURIComponent(resource.resourceID as string)}`;
}

async function resolveHealthSourceUrl(year: number, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(NHI_DATASET_METADATA_URL, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new HrInsuranceRateError(`健保署級距資料索引服務回應 ${response.status}。`);
  try {
    const parsed = JSON.parse(await response.text()) as unknown;
    return healthSourceUrl(typeof parsed === "string" ? JSON.parse(parsed) as unknown : parsed, year);
  } catch (error) {
    if (error instanceof HrInsuranceRateError) throw error;
    throw new HrInsuranceRateError("健保署級距資料索引無法解析。");
  }
}

/** 從官方開放資料即時取得級距；資料失敗時不自行猜測法定金額。 */
export async function fetchHrInsuranceBrackets(year: number, fetcher: typeof fetch = fetch): Promise<HrInsuranceBracketTable[]> {
  const sources: Array<[HrInsuranceScheme, string]> = [
    ["labor", LABOR_SOURCE_URL],
    ["health", await resolveHealthSourceUrl(year, fetcher)],
  ];
  const results = await Promise.all(sources.map(async ([scheme, url]) => {
    const response = await fetcher(url, { headers: { Accept: "application/json, text/csv" } });
    if (!response.ok) throw new HrInsuranceRateError(`官方${scheme === "labor" ? "勞保" : "健保"}級距服務回應 ${response.status}。`);
    const text = await response.text();
    try {
      return scheme === "labor" ? parseLaborRows(JSON.parse(text) as unknown, url, year) : parseHealthCsv(text, url, year);
    } catch (error) {
      if (error instanceof HrInsuranceRateError) throw error;
      throw new HrInsuranceRateError(`官方${scheme === "labor" ? "勞保" : "健保"}級距資料無法解析。`);
    }
  }));
  return results;
}

export interface HrCompensationInput {
  employmentId: string;
  validFrom: string;
  validTo: string | null;
  payBasis: "monthly" | "daily" | "hourly";
  baseAmountMinor: number;
  /** 加班每小時固定金額；省略或 null 表示照制度倍率計算。 */
  overtimeHourlyMinor?: number | null;
  note: string;
  items?: Array<{ itemName: string; amountMinor: number; itemKind: "fixed" | "variable"; amountBasis: "monthly" | "daily" | "hourly"; includeOvertime: boolean; includeInsurance: boolean; includeTax: boolean }>;
}

function validateCompensationInput(input: HrCompensationInput) {
  if (!isDateOnly(input.validFrom) || (input.validTo !== null && (!isDateOnly(input.validTo) || input.validTo <= input.validFrom))) throw new HrError(400, "敘薪生效／迄日不正確。 ");
  if (!Number.isSafeInteger(input.baseAmountMinor) || input.baseAmountMinor < 0 || input.note.length > 1000) throw new HrError(400, "敘薪資料不正確。 ");
  /*
   * 0 不是「不適用」而是「加班每小時給 0 元」，而且薪資明細只列金額大於 0 的算式，事後看不出原因；
   * 不適用一律用 null 表達。限整數元是因為敘薪畫面只能輸入整數元，帶角分的值會讓下一次更新存不了。
   */
  if (input.overtimeHourlyMinor !== undefined && input.overtimeHourlyMinor !== null && (!Number.isSafeInteger(input.overtimeHourlyMinor) || input.overtimeHourlyMinor <= 0 || input.overtimeHourlyMinor % 100 !== 0)) throw new HrError(400, "加班固定時薪必須是大於 0 的整數元；不適用請留空。 ");
  if (input.items && (input.items.length > 50 || input.items.some((item) => !item.itemName.trim() || item.itemName.length > 100 || !Number.isSafeInteger(item.amountMinor) || item.amountMinor < 0 || (item.itemKind !== "fixed" && item.itemKind !== "variable") || !["monthly", "daily", "hourly"].includes(item.amountBasis) || typeof item.includeOvertime !== "boolean" || typeof item.includeInsurance !== "boolean" || typeof item.includeTax !== "boolean"))) throw new HrError(400, "薪資項目不正確。 ");
  if (input.items) {
    const itemNames = input.items.map((item) => item.itemName.trim());
    if (new Set(itemNames).size !== itemNames.length) throw new HrError(400, "同一敘薪版本不可有重複的薪資項目名稱。 ");
  }
}

function compensationItemStatements(versionId: string, items: HrCompensationInput["items"], actor: HrActor) {
  return (items ?? []).map((item) => {
    const itemId = crypto.randomUUID();
    return sql`INSERT INTO hr_compensation_items (id, compensation_version_id, item_name, amount_minor, item_kind, amount_basis, include_overtime, include_insurance, include_tax, created_by)
      VALUES (${itemId}, ${versionId}, ${item.itemName.trim()}, ${item.amountMinor}, ${item.itemKind}, ${item.amountBasis}, ${item.includeOvertime ? 1 : 0}, ${item.includeInsurance ? 1 : 0}, ${item.includeTax ? 1 : 0}, ${actor.id}) RETURNING id`;
  });
}

export async function createHrCompensationVersion(db: Database, input: HrCompensationInput, actor: HrActor) {
  validateCompensationInput(input);
  const [latest] = await db.select({ id: hrCompensationVersions.id, validFrom: hrCompensationVersions.validFrom, validTo: hrCompensationVersions.validTo, versionNumber: hrCompensationVersions.versionNumber }).from(hrCompensationVersions)
    .where(and(eq(hrCompensationVersions.employmentId, input.employmentId), sql`${hrCompensationVersions.voidedAt} IS NULL`))
    .orderBy(desc(hrCompensationVersions.validFrom), desc(hrCompensationVersions.versionNumber)).limit(1);
  if (latest && input.validFrom <= latest.validFrom) throw new HrError(400, `敘薪更新的生效日必須晚於上一筆 ${latest.validFrom}；若要修正上一筆，請先解除最新敘薪。 `);
  const current = latest && latest.validTo === null ? latest : undefined;
  const id = crypto.randomUUID();
  const closePrevious = current && current.validFrom < input.validFrom
    ? [sql`UPDATE hr_compensation_versions SET valid_to=${input.validFrom}
      WHERE id=${current.id} AND valid_to IS NULL AND voided_at IS NULL AND valid_from < ${input.validFrom} RETURNING id`]
    : [];
  const insert = sql`INSERT INTO hr_compensation_versions
    (id, employment_id, version_number, valid_from, valid_to, pay_basis, base_amount_minor, overtime_hourly_minor, note, created_by)
    SELECT ${id}, ${input.employmentId}, coalesce((SELECT max(version_number) + 1 FROM hr_compensation_versions WHERE employment_id=${input.employmentId}), 1),
      ${input.validFrom}, ${input.validTo}, ${input.payBasis}, ${input.baseAmountMinor}, ${input.overtimeHourlyMinor ?? null}, ${input.note}, ${actor.id}
    WHERE EXISTS (SELECT 1 FROM hr_employments WHERE id=${input.employmentId} AND person_kind='employee' AND archived_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM hr_compensation_versions WHERE employment_id=${input.employmentId} AND voided_at IS NULL
        AND (${input.validTo} IS NULL OR valid_from < ${input.validTo}) AND (valid_to IS NULL OR valid_to > ${input.validFrom}))
    RETURNING id`;
  return writeHrMutation(db, [...closePrevious, insert, ...compensationItemStatements(id, input.items, actor)], id, actor, "compensation_version_created", "員工主檔不存在、敘薪生效日順序不正確、薪資期間重疊或資料不合法，請重新整理。 ");
}

/** 解除最新敘薪但不刪除資料；重複呼叫可依序撤回到第一版，且不影響既有薪資快照。 */
export async function voidHrCompensationVersion(db: Database, employmentId: string, versionId: string, actor: HrActor) {
  const [version] = await db.select({ id: hrCompensationVersions.id, versionNumber: hrCompensationVersions.versionNumber, validFrom: hrCompensationVersions.validFrom, voidedAt: hrCompensationVersions.voidedAt }).from(hrCompensationVersions)
    .where(and(eq(hrCompensationVersions.id, versionId), eq(hrCompensationVersions.employmentId, employmentId))).limit(1);
  if (!version) throw new HrError(404, "找不到這個敘薪版本。 ");
  if (version.voidedAt !== null) throw new HrError(409, "這個敘薪版本已經解除。 ");
  const [latest] = await db.select({ id: hrCompensationVersions.id }).from(hrCompensationVersions)
    .where(and(eq(hrCompensationVersions.employmentId, employmentId), sql`${hrCompensationVersions.voidedAt} IS NULL`)).orderBy(desc(hrCompensationVersions.validFrom), desc(hrCompensationVersions.versionNumber)).limit(1);
  if (latest?.id !== version.id) throw new HrError(409, "只能解除最新的敘薪版本；歷史薪資請保留不變。請先依序解除較新的版本。 ");
  await writeHrMutation(db, sql`UPDATE hr_compensation_versions SET voided_at=CURRENT_TIMESTAMP, voided_by=${actor.id}
    WHERE id=${versionId} AND employment_id=${employmentId} AND voided_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM hr_compensation_versions AS newer
        WHERE newer.employment_id=${employmentId} AND newer.voided_at IS NULL
          AND (newer.valid_from > ${version.validFrom} OR (newer.valid_from = ${version.validFrom} AND newer.version_number > ${version.versionNumber})))
    RETURNING id`, versionId, actor, "compensation_version_voided", "敘薪版本已被其他人變更，請重新整理。 ");
  return { id: versionId, status: "voided" as const };
}

export interface HrInsuranceInput {
  employmentId: string;
  scheme: HrInsuranceScheme;
  status: "enrolled" | "withdrawn";
  validFrom: string;
  validTo: string | null;
  insuredAmountMinor: number;
  dependentCount: number;
  rateYear: number;
  sourceKind: "official" | "manual";
  sourceUrl: string;
  note: string;
}

/** 新狀態與關閉前一個開放版本放在同一個 D1 batch，避免歷史出現半截。 */
export interface HrInsuranceContributionInput {
  scheme: HrInsuranceScheme; component?: HrInsuranceContributionComponent | null; validFrom: string; validTo: string | null; employeeRatePpm: number; employerRatePpm: number; dependentRatePpm: number; sourceKind: "official" | "manual"; note: string;
}
export interface HrInsuranceContributionRuleRecord {
  id: string; scheme: HrInsuranceScheme; component: HrInsuranceContributionComponent | null; validFrom: string; validTo: string | null; employeeRatePpm: number; employerRatePpm: number; dependentRatePpm: number; sourceKind: "official" | "manual"; note: string;
  /** 系統預設另外保存基金總費率與分攤比例，讓制度設定不把兩種百分比混在一起。 */
  totalRatePpm?: number; employeeSharePpm?: number; employerSharePpm?: number;
  createdBy?: string; createdAt?: string; sourceUrl?: string; isSystemDefault?: boolean;
}

/*
 * 一般受僱者的法定分攤比例由系統提供，不需要每家公司重新輸入。
 * 115 年（2026）標準：勞保普通事故 11.5%＋就業保險 1%，兩個基金各自計算後才四捨五入；
 * 健保 5.17%，受僱者負擔 30%，眷屬按本人保費 100% 計。職災保險與特殊身分
 * 不在這個一般受僱者預設內；若公司適用特殊規則，仍可在制度設定建立覆核版本。
 */
const SYSTEM_INSURANCE_CONTRIBUTION_RULES: HrInsuranceContributionRuleRecord[] = [
  {
    id: "system-insurance-contribution-labor-ordinary-accident-2026", scheme: "labor", component: "ordinary_accident", validFrom: "2026-01-01", validTo: null,
    employeeRatePpm: 23_000, employerRatePpm: 80_500, dependentRatePpm: 0, totalRatePpm: 115_000, employeeSharePpm: 200_000, employerSharePpm: 700_000, sourceKind: "official",
    sourceUrl: "https://www.bli.gov.tw/0102422.html", note: "系統預設／一般受僱者：勞保普通事故保險 11.5%，勞工負擔 20%、雇主負擔 70%；職災保險另計。", isSystemDefault: true,
  },
  {
    id: "system-insurance-contribution-labor-employment-2026", scheme: "labor", component: "employment", validFrom: "2026-01-01", validTo: null,
    employeeRatePpm: 2_000, employerRatePpm: 7_000, dependentRatePpm: 0, totalRatePpm: 10_000, employeeSharePpm: 200_000, employerSharePpm: 700_000, sourceKind: "official",
    sourceUrl: "https://www.bli.gov.tw/0102422.html", note: "系統預設／一般受僱者：就業保險 1%，勞工負擔 20%、雇主負擔 70%。", isSystemDefault: true,
  },
  {
    id: "system-insurance-contribution-health-2026", scheme: "health", component: null, validFrom: "2026-01-01", validTo: null,
    employeeRatePpm: 15_510, employerRatePpm: 31_020, dependentRatePpm: 1_000_000, totalRatePpm: 51_700, employeeSharePpm: 300_000, employerSharePpm: 600_000, sourceKind: "official",
    sourceUrl: "https://www.nhi.gov.tw/ch/cp-19418-9eefb-2576-1.html", note: "系統預設／一般受僱者：健保費率 5.17%，受僱者負擔 30%，眷屬按本人保費 100% 計。", isSystemDefault: true,
  },
];

export interface HrInsuranceEstimateVersionInput {
  scheme: HrInsuranceScheme; status: "enrolled" | "withdrawn"; insuredAmountMinor: number; dependentCount: number;
}
export interface HrInsuranceContributionComponentEstimate {
  component: HrInsuranceContributionComponent | null; ruleId: string; employeeRatePpm: number; employeeAmountMinor: number;
  totalRatePpm?: number; employeeSharePpm?: number;
}
export interface HrInsuranceContributionEstimate {
  scheme: HrInsuranceScheme; status: "enrolled" | "withdrawn"; insuredAmountMinor: number; dependentCount: number; employeeAmountMinor: number | null;
  ruleId: string | null; ruleIds: string[]; employeeRatePpm: number | null; dependentRatePpm: number | null; components: HrInsuranceContributionComponentEstimate[];
}

const LABOR_CONTRIBUTION_COMPONENTS: HrInsuranceContributionComponent[] = ["ordinary_accident", "employment"];

function applicableContributionRules(rules: HrInsuranceContributionRuleRecord[], scheme: HrInsuranceScheme, validOn: string) {
  return rules.filter((rule) => rule.scheme === scheme && rule.validFrom <= validOn && (rule.validTo === null || validOn < rule.validTo));
}

/**
 * 優先選公司覆核版本；新資料以兩個 component 各自找版本，讓只調整其中一個基金時另一個仍沿用系統規則。
 * 舊資料 component=NULL 代表尚未拆項，只有在該期間沒有任何拆項規則時才作為相容的合併規則。
 */
export function resolveHrInsuranceContributionRules(rules: HrInsuranceContributionRuleRecord[], scheme: HrInsuranceScheme, validOn: string): HrInsuranceContributionRuleRecord[] {
  const applicable = applicableContributionRules(rules, scheme, validOn);
  const priority = (left: HrInsuranceContributionRuleRecord, right: HrInsuranceContributionRuleRecord) => Number(Boolean(left.isSystemDefault)) - Number(Boolean(right.isSystemDefault));
  const first = (candidates: HrInsuranceContributionRuleRecord[]) => candidates.sort((left, right) => priority(left, right))[0];
  if (scheme === "health") return applicable.filter((rule) => rule.component === null).sort(priority).slice(0, 1);
  const storedComponentRules = applicable.filter((rule) => rule.component !== null && !rule.isSystemDefault);
  const legacy = first(applicable.filter((rule) => rule.component === null && !rule.isSystemDefault));
  if (!storedComponentRules.length && legacy) return [legacy];
  return LABOR_CONTRIBUTION_COMPONENTS.flatMap((component) => {
    const rule = first(applicable.filter((item) => item.component === component));
    return rule ? [rule] : [];
  });
}

export function hasCompleteHrInsuranceContributionRules(scheme: HrInsuranceScheme, rules: HrInsuranceContributionRuleRecord[]) {
  return scheme === "health" ? rules.length === 1 : rules.length === 1 ? rules[0]?.component === null : rules.length === LABOR_CONTRIBUTION_COMPONENTS.length && new Set(rules.map((rule) => rule.component)).size === LABOR_CONTRIBUTION_COMPONENTS.length;
}

function roundedInsuranceEmployeeAmount(insuredAmountMinor: number, employeeRatePpm: number, coverageDays = 30) {
  const monthlyEmployeeAmountMinor = Math.floor(insuredAmountMinor * employeeRatePpm / 1_000_000);
  const baseEmployeeAmountMinor = Math.floor(monthlyEmployeeAmountMinor * coverageDays / 30);
  const baseEmployeeAmountYuan = Math.round(baseEmployeeAmountMinor / 100);
  return { baseEmployeeAmountMinor, baseEmployeeAmountYuan, employeeAmountMinor: baseEmployeeAmountYuan * 100 };
}

export interface HrInsuranceEmployeeAmountPart {
  component: HrInsuranceContributionComponent | null; ruleId: string | null; employeeRatePpm: number;
  baseEmployeeAmountMinor: number; baseEmployeeAmountYuan: number; employeeAmountMinor: number;
  totalRatePpm?: number; employeeSharePpm?: number;
}
export function calculateHrInsuranceEmployeeBreakdown(input: { scheme: HrInsuranceScheme; insuredAmountMinor: number; dependentCount: number; coverageDays?: number; rules: Array<Pick<HrInsuranceContributionRuleRecord, "id" | "component" | "employeeRatePpm" | "dependentRatePpm" | "totalRatePpm" | "employeeSharePpm">> }): { employeeAmountMinor: number; dependentMultiplier: number; parts: HrInsuranceEmployeeAmountPart[] } {
  const coverageDays = input.scheme === "labor" ? input.coverageDays ?? 30 : 30;
  if (!Number.isSafeInteger(coverageDays) || coverageDays < 0 || coverageDays > 30) throw new HrError(400, "勞保計費日數必須介於 0～30 日。 ");
  const baseParts = input.rules.map((rule) => ({ ...rule, ...roundedInsuranceEmployeeAmount(input.insuredAmountMinor, rule.employeeRatePpm, coverageDays) }));
  if (input.scheme !== "health") return { employeeAmountMinor: baseParts.reduce((sum, part) => sum + part.employeeAmountMinor, 0), dependentMultiplier: 1, parts: baseParts.map((part) => ({ component: part.component, ruleId: part.id, employeeRatePpm: part.employeeRatePpm, baseEmployeeAmountMinor: part.baseEmployeeAmountMinor, baseEmployeeAmountYuan: part.baseEmployeeAmountYuan, employeeAmountMinor: part.employeeAmountMinor, totalRatePpm: part.totalRatePpm, employeeSharePpm: part.employeeSharePpm })) };
  const rule = baseParts[0];
  const dependentMultiplier = 1 + input.dependentCount * (rule?.dependentRatePpm ?? 1_000_000) / 1_000_000;
  const employeeAmountMinor = Math.round((rule?.baseEmployeeAmountYuan ?? 0) * dependentMultiplier) * 100;
  return { employeeAmountMinor, dependentMultiplier, parts: rule ? [{ component: rule.component, ruleId: rule.id, employeeRatePpm: rule.employeeRatePpm, baseEmployeeAmountMinor: rule.baseEmployeeAmountMinor, baseEmployeeAmountYuan: rule.baseEmployeeAmountYuan, employeeAmountMinor, totalRatePpm: rule.totalRatePpm, employeeSharePpm: rule.employeeSharePpm }] : [] };
}

/**
 * 勞保兩個基金各自先四捨五入到元再加總；健保則先算本人保費四捨五入，再套用眷屬倍率。
 * 例如 40,100 級距的 11.5% × 20% 與 1% × 20% 分別是 922.3、80.2，結果為 922＋80＝1,002。
 */
export function calculateHrInsuranceEmployeeAmount(input: { scheme: HrInsuranceScheme; insuredAmountMinor: number; employeeRatePpm: number; dependentRatePpm: number; dependentCount: number; coverageDays?: number; components?: Array<{ employeeRatePpm: number }> }): number {
  const coverageDays = input.scheme === "labor" ? input.coverageDays ?? 30 : 30;
  if (!Number.isSafeInteger(coverageDays) || coverageDays < 0 || coverageDays > 30) throw new HrError(400, "勞保計費日數必須介於 0～30 日。 ");
  if (input.scheme === "labor" && input.components?.length) {
    return input.components.reduce((sum, component) => sum + roundedInsuranceEmployeeAmount(input.insuredAmountMinor, component.employeeRatePpm, coverageDays).employeeAmountMinor, 0);
  }
  const monthlyEmployeeAmountMinor = Math.floor(input.insuredAmountMinor * input.employeeRatePpm / 1_000_000);
  const employeeAmountMinor = Math.floor(monthlyEmployeeAmountMinor * coverageDays / 30);
  const employeeAmountYuan = Math.round(employeeAmountMinor / 100);
  const dependentMultiplier = input.scheme === "health" ? 1 + input.dependentCount * input.dependentRatePpm / 1_000_000 : 1;
  return Math.round(employeeAmountYuan * dependentMultiplier) * 100;
}

export async function listHrInsuranceContributionRules(db: Database, validOn?: string): Promise<HrInsuranceContributionRuleRecord[]> {
  const rows = await db.select().from(hrInsuranceContributionRules).orderBy(desc(hrInsuranceContributionRules.validFrom), hrInsuranceContributionRules.scheme);
  const stored = rows.filter((row) => validOn === undefined || (row.validFrom <= validOn && (row.validTo === null || validOn < row.validTo)))
    .map((row) => ({ ...row, component: row.component ?? null, isSystemDefault: false }));
  const system = SYSTEM_INSURANCE_CONTRIBUTION_RULES.filter((rule) => validOn === undefined || (rule.validFrom <= validOn && (rule.validTo === null || validOn < rule.validTo)));
  return [...stored, ...system];
}

export async function estimateHrInsuranceContributions(db: Database, input: { validFrom: string; versions: HrInsuranceEstimateVersionInput[] }): Promise<HrInsuranceContributionEstimate[]> {
  if (!isDateOnly(input.validFrom)) throw new HrError(400, "試算生效日不正確。 ");
  if (!input.versions.length || input.versions.length > 2 || new Set(input.versions.map((version) => version.scheme)).size !== input.versions.length) throw new HrError(400, "試算投保版本格式不正確。 ");
  for (const version of input.versions) {
    if (!Number.isSafeInteger(version.insuredAmountMinor) || version.insuredAmountMinor < 0 || !Number.isSafeInteger(version.dependentCount) || version.dependentCount < 0 || version.dependentCount > 3) throw new HrError(400, "試算投保資料不正確。 ");
  }
  const rules = await listHrInsuranceContributionRules(db, input.validFrom);
  return input.versions.map((version) => {
    if (version.status === "withdrawn") return { ...version, employeeAmountMinor: 0, ruleId: null, ruleIds: [], employeeRatePpm: null, dependentRatePpm: null, components: [] };
    const selectedRules = resolveHrInsuranceContributionRules(rules, version.scheme, input.validFrom);
    if (!hasCompleteHrInsuranceContributionRules(version.scheme, selectedRules)) return { ...version, employeeAmountMinor: null, ruleId: null, ruleIds: [], employeeRatePpm: null, dependentRatePpm: null, components: [] };
    const breakdown = calculateHrInsuranceEmployeeBreakdown({ scheme: version.scheme, insuredAmountMinor: version.insuredAmountMinor, dependentCount: version.dependentCount, rules: selectedRules });
    const components = breakdown.parts.map((part) => ({ component: part.component, ruleId: part.ruleId!, employeeRatePpm: part.employeeRatePpm, employeeAmountMinor: part.employeeAmountMinor, totalRatePpm: part.totalRatePpm, employeeSharePpm: part.employeeSharePpm }));
    return { ...version, employeeAmountMinor: breakdown.employeeAmountMinor, ruleId: selectedRules.length === 1 ? selectedRules[0]!.id : null, ruleIds: selectedRules.map((rule) => rule.id), employeeRatePpm: selectedRules.reduce((sum, rule) => sum + rule.employeeRatePpm, 0), dependentRatePpm: version.scheme === "health" ? selectedRules[0]!.dependentRatePpm : 0, components };
  });
}

export async function createHrInsuranceContributionRule(db: Database, input: HrInsuranceContributionInput, actor: HrActor) {
  const component = input.component ?? null;
  if (!isDateOnly(input.validFrom) || (input.validTo !== null && (!isDateOnly(input.validTo) || input.validTo <= input.validFrom))) throw new HrError(400, "費率生效／迄日不正確。 ");
  if (input.scheme === "health" && component !== null || input.scheme === "labor" && component !== null && !LABOR_CONTRIBUTION_COMPONENTS.includes(component)) throw new HrError(400, "保險費項目不正確。 ");
  if (![input.employeeRatePpm, input.employerRatePpm, input.dependentRatePpm].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000)) throw new HrError(400, "保險負擔費率必須是 0～100% 的整數 ppm。 ");
  if (input.note.length > 1000 || (input.sourceKind !== "official" && input.sourceKind !== "manual")) throw new HrError(400, "保險負擔規則資料不正確。 ");
  if (input.sourceKind === "manual" && !input.note.trim()) throw new HrError(400, "人工保險負擔規則必須留下覆核備註。 ");
  const id = crypto.randomUUID();
  return writeHrMutation(db, sql`INSERT INTO hr_insurance_contribution_rules
    (id, scheme, component, valid_from, valid_to, employee_rate_ppm, employer_rate_ppm, dependent_rate_ppm, source_kind, note, created_by)
    SELECT ${id}, ${input.scheme}, ${component}, ${input.validFrom}, ${input.validTo}, ${input.employeeRatePpm}, ${input.employerRatePpm}, ${input.dependentRatePpm}, ${input.sourceKind}, ${input.note}, ${actor.id}
    WHERE NOT EXISTS (SELECT 1 FROM hr_insurance_contribution_rules WHERE scheme=${input.scheme}
      AND ((component IS NULL AND ${component} IS NULL) OR component=${component})
      AND (${input.validTo} IS NULL OR valid_from < ${input.validTo}) AND (valid_to IS NULL OR valid_to > ${input.validFrom}))
    RETURNING id`, id, actor, "insurance_contribution_rule_created", "保險負擔規則已變更或期間重疊，請重新整理。 ");
}

export type HrInsuranceRateTableSourceKind = "official" | "manual";
export type HrInsuranceBracketView = HrInsuranceBracket & { employeeAmountMinor: number | null };
export interface HrInsuranceRateTableRecord {
  id: string; scheme: HrInsuranceScheme; year: number; status: "draft" | "active" | "archived"; sourceKind: HrInsuranceRateTableSourceKind; sourceUrl: string; fetchedAt: string; contentHash: string; note: string; brackets: HrInsuranceBracketView[]; activatedAt: string | null;
}

type HrInsuranceRateTableData = { sourceKind: HrInsuranceRateTableSourceKind; note: string; brackets: HrInsuranceBracket[] };
const MANUAL_SOURCE_URL = "manual";

function rateTableData(dataJson: string): HrInsuranceRateTableData {
  const raw = JSON.parse(dataJson) as { sourceKind?: unknown; note?: unknown; brackets?: unknown };
  return {
    sourceKind: raw.sourceKind === "manual" ? "manual" : "official",
    note: typeof raw.note === "string" ? raw.note : "",
    brackets: Array.isArray(raw.brackets) ? raw.brackets as HrInsuranceBracket[] : [],
  };
}

function normalizeInsuranceBrackets(brackets: HrInsuranceBracket[]): HrInsuranceBracket[] {
  if (!Array.isArray(brackets) || brackets.length > 500) throw new HrError(400, "級距資料不正確。 ");
  const levels = new Set<number>();
  for (const bracket of brackets) {
    if (!Number.isSafeInteger(bracket.level) || bracket.level < 1 || levels.has(bracket.level)
      || !Number.isSafeInteger(bracket.lowerSalary) || bracket.lowerSalary < 0
      || (bracket.upperSalary !== null && (!Number.isSafeInteger(bracket.upperSalary) || bracket.upperSalary < bracket.lowerSalary))
      || !Number.isSafeInteger(bracket.insuredAmount) || bracket.insuredAmount <= 0) {
      throw new HrError(400, "級距資料不正確。 ");
    }
    levels.add(bracket.level);
  }
  const bySalary = [...brackets].sort((left, right) => left.lowerSalary - right.lowerSalary || left.level - right.level);
  for (let index = 1; index < bySalary.length; index += 1) {
    const previous = bySalary[index - 1]!;
    const current = bySalary[index]!;
    if (previous.upperSalary === null || previous.upperSalary >= current.lowerSalary) throw new HrError(400, "級距薪資範圍不可重疊。 ");
  }
  return [...brackets].sort((left, right) => left.level - right.level);
}

function rateTableJson(brackets: HrInsuranceBracket[], sourceKind: HrInsuranceRateTableSourceKind, note: string) {
  return JSON.stringify({ sourceKind, note, brackets });
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function bracketsHash(brackets: HrInsuranceBracket[]) {
  return sha256(JSON.stringify({ brackets }));
}
async function manualRateHash(dataJson: string) {
  // 人工版本的備註與來源也是可追溯內容；納入 hash 才能偵測只改備註的並行編輯。
  return sha256(dataJson);
}

export async function listHrInsuranceRateTables(db: Database, year?: number): Promise<HrInsuranceRateTableRecord[]> {
  const rows = await db.select().from(hrInsuranceRateTables).where(year === undefined ? undefined : eq(hrInsuranceRateTables.year, year)).orderBy(desc(hrInsuranceRateTables.year), desc(hrInsuranceRateTables.fetchedAt));
  const contributionRules = await listHrInsuranceContributionRules(db);
  const employeeAmountFor = (scheme: HrInsuranceScheme, rateYear: number, insuredAmount: number) => {
    const rules = resolveHrInsuranceContributionRules(contributionRules, scheme, `${rateYear}-01-01`);
    if (!hasCompleteHrInsuranceContributionRules(scheme, rules)) return null;
    return calculateHrInsuranceEmployeeBreakdown({ scheme, insuredAmountMinor: insuredAmount * 100, dependentCount: 0, rules }).employeeAmountMinor;
  };
  return rows.map((row) => {
    const data = rateTableData(row.dataJson);
    return {
      id: row.id, scheme: row.scheme, year: row.year, status: row.status, sourceKind: data.sourceKind, sourceUrl: row.sourceUrl,
      fetchedAt: row.fetchedAt, contentHash: row.contentHash, note: data.note, activatedAt: row.activatedAt,
      brackets: data.brackets.map((bracket) => ({ ...bracket, employeeAmountMinor: employeeAmountFor(row.scheme, row.year, bracket.insuredAmount) })),
    };
  });
}

export async function syncHrInsuranceRateTables(db: Database, year: number, actor: HrActor, fetcher: typeof fetch = fetch) {
  const tables = await fetchHrInsuranceBrackets(year, fetcher);
  const existingRows = await db.select({ scheme: hrInsuranceRateTables.scheme, status: hrInsuranceRateTables.status, contentHash: hrInsuranceRateTables.contentHash, dataJson: hrInsuranceRateTables.dataJson }).from(hrInsuranceRateTables).where(eq(hrInsuranceRateTables.year, year));
  const existing = existingRows.map((row) => ({ ...row, sourceKind: rateTableData(row.dataJson).sourceKind }));
  const statements = [];
  for (const table of tables) {
    const dataJson = rateTableJson(table.brackets, "official", "");
    const contentHash = await bracketsHash(table.brackets);
    // 同一年度、同一份官方內容不重建版本；人工草稿不可被官方同步默默覆蓋。
    if (existing.some((row) => row.scheme === table.scheme && row.status === "draft" && row.sourceKind === "manual")) continue;
    if (existing.some((row) => row.scheme === table.scheme && row.sourceKind === "official" && row.contentHash === contentHash)) continue;
    const id = crypto.randomUUID();
    const activityId = `insurance-rate-sync-${year}-${table.scheme}-${contentHash}`;
    statements.push(sql`UPDATE hr_insurance_rate_tables
      SET status='archived'
      WHERE scheme=${table.scheme} AND year=${year} AND status='draft'
        AND NOT EXISTS (SELECT 1 FROM hr_insurance_rate_tables WHERE scheme=${table.scheme} AND year=${year} AND content_hash=${contentHash}
          AND COALESCE(json_extract(data_json, '$.sourceKind'), 'official') = 'official')`);
    statements.push(sql`INSERT INTO hr_insurance_rate_tables
      (id, scheme, year, status, source_url, fetched_at, data_json, content_hash, created_by)
      SELECT ${id}, ${table.scheme}, ${year}, 'draft', ${table.sourceUrl}, ${table.fetchedAt}, ${dataJson}, ${contentHash}, ${actor.id}
      WHERE NOT EXISTS (SELECT 1 FROM hr_insurance_rate_tables WHERE scheme=${table.scheme} AND year=${year} AND content_hash=${contentHash}
        AND COALESCE(json_extract(data_json, '$.sourceKind'), 'official') = 'official')`);
    statements.push(sql`INSERT OR IGNORE INTO activity_events
      (id, entity_type, entity_id, entity_label, event_type, summary, field, old_value, new_value, payload_json, actor_type, actor_id, actor_email, source, status, error)
      VALUES (${activityId}, 'hr_payroll', ${`insurance-rates-${year}`}, '', 'insurance_rate_tables_synced', '官方勞健保級距已同步待審閱', '', NULL, NULL,
        ${JSON.stringify({ year, schemes: [table.scheme], contentHash })}, 'user', ${actor.id}, ${actor.email}, 'hr', 'succeeded', NULL)`);
  }
  if (statements.length) {
    const dialect = new SQLiteAsyncDialect({ casing: "snake_case" });
    const prepared = statements.map((query) => {
      const compiled = dialect.sqlToQuery(query);
      return db.$client.prepare(compiled.sql).bind(...compiled.params);
    });
    try { await db.$client.batch(prepared); }
    catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed|FOREIGN KEY constraint failed|CHECK constraint failed/.test(error.message)) throw new HrError(409, "官方級距同步版本已變更，請重新整理後再試。 ");
      throw error;
    }
  }
  return listHrInsuranceRateTables(db, year);
}
export interface HrManualInsuranceRateTableInput {
  scheme: HrInsuranceScheme;
  year: number;
  sourceUrl: string;
  note: string;
  brackets: HrInsuranceBracket[];
}
export interface HrInsuranceRateTableUpdateInput {
  sourceUrl: string;
  note: string;
  brackets: HrInsuranceBracket[];
  expectedContentHash?: string;
}

function validateManualRateTableMetadata(input: { year: number; sourceUrl: string; note: string }) {
  if (!Number.isSafeInteger(input.year) || input.year < 1900 || input.year > 9999 || input.sourceUrl.length > 500 || input.note.length > 1000) {
    throw new HrError(400, "人工級距資料不正確。 ");
  }
  if (!input.note.trim()) throw new HrError(400, "人工級距必須留下來源或覆核備註。 ");
}

async function getDraftRateTable(db: Database, id: string) {
  const [table] = await db.select().from(hrInsuranceRateTables).where(eq(hrInsuranceRateTables.id, id)).limit(1);
  if (!table) throw new HrError(404, "找不到級距版本。 ");
  if (table.status !== "draft") throw new HrError(409, "已啟用或封存的級距版本不可直接修改，請建立新的人工版本。 ");
  return table;
}

export async function createHrManualInsuranceRateTable(db: Database, input: HrManualInsuranceRateTableInput, actor: HrActor) {
  validateManualRateTableMetadata(input);
  const brackets = normalizeInsuranceBrackets(input.brackets);
  if (!brackets.length) throw new HrError(400, "至少要有一筆級距。 ");
  const id = crypto.randomUUID();
  const sourceUrl = input.sourceUrl.trim() || MANUAL_SOURCE_URL;
  const dataJson = rateTableJson(brackets, "manual", input.note);
  const contentHash = await manualRateHash(dataJson);
  return writeHrMutation(db, sql`INSERT INTO hr_insurance_rate_tables
    (id, scheme, year, status, source_url, fetched_at, data_json, content_hash, created_by)
    VALUES (${id}, ${input.scheme}, ${input.year}, 'draft', ${sourceUrl}, ${toDbTimestamp()}, ${dataJson}, ${contentHash}, ${actor.id})
    RETURNING id`, id, actor, "insurance_rate_table_created", "該年度已有待審閱級距版本，請重新整理後再試。 ");
}

export async function updateHrInsuranceRateTable(db: Database, id: string, input: HrInsuranceRateTableUpdateInput, actor: HrActor) {
  const table = await getDraftRateTable(db, id);
  validateManualRateTableMetadata({ year: table.year, sourceUrl: input.sourceUrl, note: input.note });
  if (input.expectedContentHash && input.expectedContentHash !== table.contentHash) throw new HrError(409, "級距版本已被其他人變更，請重新整理後再試。 ");
  const brackets = normalizeInsuranceBrackets(input.brackets);
  if (!brackets.length) throw new HrError(400, "至少要有一筆級距。 ");
  const sourceUrl = input.sourceUrl.trim() || MANUAL_SOURCE_URL;
  const dataJson = rateTableJson(brackets, "manual", input.note);
  const contentHash = await manualRateHash(dataJson);
  const expected = input.expectedContentHash ? sql` AND content_hash=${input.expectedContentHash}` : sql``;
  return writeHrMutation(db, sql`UPDATE hr_insurance_rate_tables SET source_url=${sourceUrl}, fetched_at=${toDbTimestamp()}, data_json=${dataJson}, content_hash=${contentHash}
    WHERE id=${id} AND status='draft'${expected} RETURNING id`, id, actor, "insurance_rate_table_updated", "級距版本已被其他人變更，請重新整理後再試。 ");
}

export async function deleteHrInsuranceRateTable(db: Database, id: string, actor: HrActor, expectedContentHash?: string) {
  const table = await getDraftRateTable(db, id);
  if (expectedContentHash && expectedContentHash !== table.contentHash) throw new HrError(409, "級距版本已被其他人變更，請重新整理後再試。 ");
  const expected = expectedContentHash ? sql` AND content_hash=${expectedContentHash}` : sql``;
  return writeHrMutation(db, sql`DELETE FROM hr_insurance_rate_tables WHERE id=${id} AND status='draft'${expected} RETURNING id`, id, actor, "insurance_rate_table_deleted", "級距版本已被其他人變更，請重新整理後再試。 ");
}

export async function activateHrInsuranceRateTable(db: Database, id: string, actor: HrActor, expectedContentHash?: string) {
  const [draft] = await db.select().from(hrInsuranceRateTables).where(and(eq(hrInsuranceRateTables.id, id), eq(hrInsuranceRateTables.status, "draft"))).limit(1);
  if (!draft) throw new HrError(404, "找不到待審閱的級距版本。 ");
  if (expectedContentHash && expectedContentHash !== draft.contentHash) throw new HrError(409, "級距版本已被其他人變更，請重新整理後再試。 ");
  const data = rateTableData(draft.dataJson);
  const brackets = normalizeInsuranceBrackets(data.brackets);
  if (!brackets.length) throw new HrError(400, "至少要有一筆級距才能啟用。 ");
  const expected = expectedContentHash ? sql` AND content_hash=${expectedContentHash}` : sql``;
  await writeHrMutation(db, [
    sql`UPDATE hr_insurance_rate_tables SET status='archived' WHERE scheme=${draft.scheme} AND year=${draft.year} AND status='active' RETURNING id`,
    sql`UPDATE hr_insurance_rate_tables SET status='active', activated_at=CURRENT_TIMESTAMP, activated_by=${actor.id}
      WHERE id=${id} AND status='draft'${expected} RETURNING id`,
  ], id, actor, "insurance_rate_table_activated", "級距版本已被其他人啟用，請重新整理。 ", { allowEmptyMutationIndexes: new Set([0]) });
  return { id, status: "active" as const, sourceKind: data.sourceKind };
}

function isDateOnly(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * 勞保與健保一起存：每個險別的「關閉前一個開放版本＋新版本」全部放進同一個 D1 batch。
 *
 * 分成兩次送的話，勞保成功、健保失敗時勞保已經寫進去；使用者再按一次儲存，勞保會撞上
 * 自己剛建的版本（期間重疊）而失敗，健保就永遠存不進去。
 */
export async function createHrInsuranceVersions(db: Database, inputs: HrInsuranceInput[], actor: HrActor) {
  if (!inputs.length || inputs.length > 2 || new Set(inputs.map((input) => input.scheme)).size !== inputs.length || new Set(inputs.map((input) => input.employmentId)).size !== 1) {
    throw new HrError(400, "一次只能為同一位員工各建立一筆勞保、健保版本。 ");
  }
  const mutations: SQL[] = [];
  // 沒有上一個開放版本時，關閉舊版本這一步不存在是合法情況；新版本 INSERT 仍必須成功。
  const allowEmptyMutationIndexes = new Set<number>();
  const ids: string[] = [];
  for (const input of inputs) {
    const version = await insuranceVersionStatements(db, input, actor);
    if (version.closePrevious) {
      allowEmptyMutationIndexes.add(mutations.length);
      mutations.push(version.closePrevious);
    }
    mutations.push(version.insert);
    if (version.markPrevious) mutations.push(version.markPrevious);
    ids.push(version.id);
  }
  await writeHrMutation(db, mutations, inputs[0]!.employmentId, actor, "insurance_version_created", "保險版本已變更、期間重疊或資料不合法，請重新整理。 ", { allowEmptyMutationIndexes });
  return { ids };
}

/** 解除最新勞健保版本但不刪除資料；重複呼叫可依序撤回到第一版，讓 HR 能在原生效日重建修正版。 */
export async function voidHrInsuranceVersions(db: Database, employmentId: string, versionIds: string[], actor: HrActor) {
  if (!versionIds.length || versionIds.length > 2 || new Set(versionIds).size !== versionIds.length) throw new HrError(400, "一次只能撤回一至兩筆勞健保版本。 ");
  const versions = await db.select({
    id: hrInsuranceVersions.id, scheme: hrInsuranceVersions.scheme, versionNumber: hrInsuranceVersions.versionNumber,
    validFrom: hrInsuranceVersions.validFrom, voidedAt: hrInsuranceVersions.voidedAt,
  }).from(hrInsuranceVersions).where(and(eq(hrInsuranceVersions.employmentId, employmentId), inJsonArray(hrInsuranceVersions.id, versionIds)));
  if (versions.length !== versionIds.length) throw new HrError(404, "找不到這個勞健保版本。 ");
  if (versions.some((version) => version.voidedAt !== null)) throw new HrError(409, "這個勞健保版本已經撤回。 ");

  const activeVersions = await db.select({
    id: hrInsuranceVersions.id, scheme: hrInsuranceVersions.scheme, versionNumber: hrInsuranceVersions.versionNumber,
    validFrom: hrInsuranceVersions.validFrom,
  }).from(hrInsuranceVersions)
    .where(and(eq(hrInsuranceVersions.employmentId, employmentId), sql`${hrInsuranceVersions.voidedAt} IS NULL`))
    .orderBy(desc(hrInsuranceVersions.validFrom), desc(hrInsuranceVersions.versionNumber));
  const latestByScheme = new Map<HrInsuranceScheme, string>();
  for (const version of activeVersions) if (!latestByScheme.has(version.scheme)) latestByScheme.set(version.scheme, version.id);
  if (versions.some((version) => latestByScheme.get(version.scheme) !== version.id)) throw new HrError(409, "只能撤回最新的勞健保版本；請先依序撤回較新的版本。 ");

  const statements: SQL[] = [];
  const allowEmptyMutationIndexes = new Set<number>();
  for (const version of versions) {
    statements.push(sql`UPDATE hr_insurance_versions SET voided_at=CURRENT_TIMESTAMP, voided_by=${actor.id}
      WHERE id=${version.id} AND employment_id=${employmentId} AND voided_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM hr_insurance_versions AS newer
          WHERE newer.employment_id=${employmentId} AND newer.scheme=${version.scheme} AND newer.voided_at IS NULL
            AND (newer.valid_from > ${version.validFrom} OR (newer.valid_from = ${version.validFrom} AND newer.version_number > ${version.versionNumber})))
      RETURNING id`);
    const previous = activeVersions.find((candidate) => candidate.scheme === version.scheme && candidate.id !== version.id);
    if (previous) {
      allowEmptyMutationIndexes.add(statements.length);
      // 舊版本沒有記錄是哪一版收尾；valid_to 也可能是人工設定，不能用日期猜測並延長歷史期間。
      statements.push(sql`UPDATE hr_insurance_versions SET valid_to=superseded_valid_to, superseded_valid_to=NULL, superseded_by_version_id=NULL
        WHERE id=${previous.id} AND employment_id=${employmentId} AND voided_at IS NULL AND superseded_by_version_id=${version.id}
        RETURNING id`);
    }
  }
  await writeHrMutation(db, statements, employmentId, actor, "insurance_version_voided", "勞健保版本已被其他人變更，請重新整理。 ", { allowEmptyMutationIndexes });
  return { ids: versionIds, status: "voided" as const };
}

async function insuranceVersionStatements(db: Database, input: HrInsuranceInput, actor: HrActor) {
  if (!isDateOnly(input.validFrom) || (input.validTo !== null && (!isDateOnly(input.validTo) || input.validTo <= input.validFrom))) throw new HrError(400, "保險生效／迄日不正確。 ");
  if (!Number.isSafeInteger(input.insuredAmountMinor) || input.insuredAmountMinor < 0 || !Number.isSafeInteger(input.dependentCount) || input.dependentCount < 0 || input.dependentCount > 3 || !Number.isSafeInteger(input.rateYear) || input.rateYear < 1900 || input.rateYear > 9999) throw new HrError(400, "保險級距資料不正確。 ");
  if (input.status !== "enrolled" && input.status !== "withdrawn") throw new HrError(400, "保險狀態不正確。 ");
  if (input.status === "withdrawn" && input.insuredAmountMinor !== 0) throw new HrError(400, "退保版本的投保金額必須為 0。 ");
  if (input.status === "enrolled" && input.insuredAmountMinor <= 0) throw new HrError(400, "加保版本的投保金額必須大於 0。 ");
  if (input.sourceKind !== "official" && input.sourceKind !== "manual") throw new HrError(400, "保險來源不正確。 ");
  if (input.sourceUrl.length > 500 || input.note.length > 1000) throw new HrError(400, "保險來源或備註過長。 ");
  if (input.sourceKind === "manual" && input.status === "enrolled" && !input.note.trim()) throw new HrError(400, "人工來源必須留下覆核備註。 ");
  if (input.sourceKind === "official" && input.status === "enrolled") {
    if (!input.sourceUrl.trim()) throw new HrError(400, "官方來源版本必須保存官方級距來源網址。 ");
    const officialTables = await db.select({ sourceUrl: hrInsuranceRateTables.sourceUrl, dataJson: hrInsuranceRateTables.dataJson }).from(hrInsuranceRateTables)
      .where(and(eq(hrInsuranceRateTables.scheme, input.scheme), eq(hrInsuranceRateTables.year, input.rateYear), eq(hrInsuranceRateTables.status, "active"), sql`COALESCE(json_extract(${hrInsuranceRateTables.dataJson}, '$.sourceKind'), 'official') = 'official'`));
    const officialTable = officialTables.find((table) => {
      if (table.sourceUrl !== input.sourceUrl) return false;
      try {
        const data = rateTableData(table.dataJson);
        if (data.sourceKind === "manual") return false;
        return data.brackets.some((bracket) => bracket.insuredAmount * 100 === input.insuredAmountMinor);
      } catch { return false; }
    });
    if (!officialTable) throw new HrError(officialTables.length ? 400 : 409, officialTables.length ? "投保金額必須對應已啟用官方級距與來源。 " : "指定年度尚未有已審閱啟用的官方級距，不能標記為官方來源。 ");
  }
  const [current] = await db.select({ id: hrInsuranceVersions.id, validFrom: hrInsuranceVersions.validFrom }).from(hrInsuranceVersions)
    .where(and(eq(hrInsuranceVersions.employmentId, input.employmentId), eq(hrInsuranceVersions.scheme, input.scheme), sql`${hrInsuranceVersions.validTo} IS NULL`, sql`${hrInsuranceVersions.voidedAt} IS NULL`))
    .orderBy(desc(hrInsuranceVersions.validFrom)).limit(1);
  const id = crypto.randomUUID();
  const closePrevious = current && current.validFrom < input.validFrom
    ? sql`UPDATE hr_insurance_versions SET valid_to=${input.validFrom}, superseded_valid_to=valid_to
      WHERE id=${current.id} AND valid_to IS NULL AND voided_at IS NULL AND valid_from < ${input.validFrom} RETURNING id`
    : null;
  const markPrevious = current && closePrevious
    ? sql`UPDATE hr_insurance_versions SET superseded_by_version_id=${id}
      WHERE id=${current.id} AND valid_to=${input.validFrom} AND voided_at IS NULL AND superseded_by_version_id IS NULL RETURNING id`
    : null;
  const insert = sql`INSERT INTO hr_insurance_versions
    (id, employment_id, scheme, version_number, status, valid_from, valid_to, insured_amount_minor, dependent_count, rate_year, source_kind, source_url, note, created_by)
    SELECT ${id}, ${input.employmentId}, ${input.scheme}, coalesce((SELECT max(version_number) + 1 FROM hr_insurance_versions WHERE employment_id=${input.employmentId} AND scheme=${input.scheme}), 1),
      ${input.status}, ${input.validFrom}, ${input.validTo}, ${input.insuredAmountMinor}, ${input.dependentCount}, ${input.rateYear}, ${input.sourceKind}, ${input.sourceUrl}, ${input.note}, ${actor.id}
    WHERE EXISTS (SELECT 1 FROM hr_employments WHERE id=${input.employmentId} AND person_kind='employee' AND (archived_at IS NULL OR EXISTS (SELECT 1 FROM hr_offboardings WHERE employment_id=${input.employmentId} AND ${input.validFrom} <= last_day)))
      -- 跟上面的 JS 檢查一致：只有加保要對得上官方級距。退保金額固定是 0，永遠對不上任何一級。
      AND (${input.sourceKind} <> 'official' OR ${input.status} = 'withdrawn' OR EXISTS (
        SELECT 1 FROM hr_insurance_rate_tables AS official_table
        WHERE official_table.scheme=${input.scheme} AND official_table.year=${input.rateYear} AND official_table.status='active'
          AND COALESCE(json_extract(official_table.data_json, '$.sourceKind'), 'official') = 'official'
          AND official_table.source_url=${input.sourceUrl}
          AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(official_table.data_json) THEN json_extract(official_table.data_json, '$.brackets') ELSE '[]' END) AS official_bracket
            WHERE CAST(json_extract(official_bracket.value, '$.insuredAmount') AS INTEGER) * 100 = ${input.insuredAmountMinor})
      ))
      AND NOT EXISTS (SELECT 1 FROM hr_insurance_versions WHERE employment_id=${input.employmentId} AND scheme=${input.scheme} AND voided_at IS NULL
        AND (${input.validTo} IS NULL OR valid_from < ${input.validTo}) AND (valid_to IS NULL OR valid_to > ${input.validFrom}))
    RETURNING id`;
  return { id, closePrevious, markPrevious, insert };
}
