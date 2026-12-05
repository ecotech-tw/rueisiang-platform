import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { inJsonArray } from "./sql-lists.js";
import { normalizeReportScopeName, scopeSourceTypeFromId } from "./report-data.js";
import { reportRunScopes, reportRuns, scopes } from "./schema/reports.js";
import { SHOP_REQUEST_PREFIX, SHOP_SCOPE_ID } from "./shop-report.js";
import { listPayoutStores } from "./payout.js";
import { listReportManagementScopes } from "./report-manual.js";
import type { SalesTopSkuMetric } from "./report-analytics.js";
import type { ReportGroupBy, ReportPayoutQuery, ReportSalesQuery } from "./report-data.js";

export type CyberbizReportRunKind = "sales" | "payout" | "shop";
export interface CyberbizReportRun {
  id: string;
  requestId: string;
  reportKind: CyberbizReportRunKind;
  periodKind: "month" | "custom";
  storesJson: string;
  startDate: string;
  endDate: string;
  d1ImportEligible: number;
  actorId: string;
  actorEmail: string;
  createdAt: string;
}
export type CyberbizSalesQuery = Omit<ReportSalesQuery, "range"> & {
  period?: string;
  reportMonth?: string;
  startDate?: string;
  endDate?: string;
  groupBy?: ReportGroupBy[];
  topSkuBy?: SalesTopSkuMetric;
};
export type CyberbizPayoutQuery = Omit<ReportPayoutQuery, "range"> & {
  period?: string;
  reportMonth?: string;
  startDate?: string;
  endDate?: string;
  groupBy?: ReportGroupBy[];
};

/**
 * 舊執行 API 的回傳形狀仍由 route 使用，但資料來源已經換成 target report_runs。
 * storesJson 由 report_run_scopes 還原成人看的據點名稱，避免把舊表欄位帶進 target。
 */
async function asCyberbizReportRun(db: Database, run: typeof reportRuns.$inferSelect): Promise<CyberbizReportRun> {
  const links = await db.select({ scopeId: reportRunScopes.scopeId })
    .from(reportRunScopes)
    .where(eq(reportRunScopes.reportRunId, run.id));
  const names = links.length
    ? await db.select({ id: scopes.id, name: scopes.name })
      .from(scopes)
      .where(inJsonArray(scopes.id, links.map((link) => link.scopeId)))
      .orderBy(asc(scopes.sortOrder), asc(scopes.name))
    : [];
  return {
    id: run.id,
    requestId: run.requestId,
    reportKind: run.importsSales === 1 ? (run.importsPayout === 1 ? "shop" : "sales") : "payout",
    periodKind: run.periodKind,
    storesJson: JSON.stringify(names.map((scope) => scope.name)),
    startDate: run.startDate,
    endDate: run.endDate,
    d1ImportEligible: run.periodKind === "month" || (run.importsSales === 1 && run.importsPayout === 1) ? 1 : 0,
    actorId: "",
    actorEmail: run.actorEmail,
    createdAt: run.createdAt,
  };
}

async function listTargetRuns(db: Database, reportKind?: CyberbizReportRunKind, limit = 20, sourceType = "cyberbiz"): Promise<CyberbizReportRun[]> {
  const rows = await db.select().from(reportRuns)
    .where(and(
      eq(reportRuns.sourceType, sourceType),
      reportKind === "sales"
        ? eq(reportRuns.importsSales, 1)
        : reportKind === "payout"
          ? eq(reportRuns.importsPayout, 1)
          : undefined,
      // 執行頁只追 GitHub workflow_dispatch 建立的那筆 requestId；內部 D1 ingest
      // 也會留下 report_runs，但那些 requestId 不存在於 GitHub run-name，不能拿來當「上一次執行」。
      sql`${reportRuns.requestId} NOT LIKE 'cyberbiz-ingest:%'`,
      sql`${reportRuns.requestId} NOT LIKE 'target-import:%'`,
      // 手動上傳留在共用執行紀錄，不可被自動下載頁當成尚待追蹤的 runner 工作。
      sql`${reportRuns.requestId} NOT LIKE 'cyberbiz-upload:%'`,
      sql`${reportRuns.requestId} NOT LIKE 'cf-upload-%'`,
      // 官網對帳單同時開 imports_sales 與 imports_payout，不排除的話門市的兩個
      // 執行頁都會把它列進「最近執行」。見 shop-report.ts 的檔頭。
      sql`${reportRuns.requestId} NOT LIKE ${`${SHOP_REQUEST_PREFIX}%`}`,
      sql`${reportRuns.actorEmail} <> ''`,
    ))
    .orderBy(desc(reportRuns.createdAt))
    .limit(Math.max(1, Math.min(limit, 100)));
  return Promise.all(rows.map((run) => asCyberbizReportRun(db, run)));
}

export async function recordCyberbizReportRun(
  db: Database,
  input: {
    requestId: string;
    reportKind: CyberbizReportRunKind;
    periodKind: "month" | "custom";
    stores: string[];
    scopeIds?: string[];
    startDate: string;
    endDate: string;
    actor: { id: string; email: string };
  },
): Promise<CyberbizReportRun> {
  const id = crypto.randomUUID();
  const requestedScopeIds = input.scopeIds?.length === input.stores.length ? input.scopeIds : undefined;
  const existingScopeRows = requestedScopeIds?.length
    ? await db.select({ id: scopes.id, name: scopes.name }).from(scopes).where(inJsonArray(scopes.id, requestedScopeIds))
    : input.stores.length
      ? await db.select({ id: scopes.id, name: scopes.name })
        .from(scopes)
        .where(inJsonArray(scopes.normalizedName, input.stores.map(normalizeReportScopeName)))
      : [];
  const existingScopeIds = new Set(existingScopeRows.map((scope) => scope.id));
  const scopeIds = requestedScopeIds
    ? [...requestedScopeIds]
    : input.stores.map((name) => existingScopeRows.find((scope) => normalizeReportScopeName(scope.name) === normalizeReportScopeName(name))?.id).filter((scopeId): scopeId is string => !!scopeId);
  const scopeKind = input.reportKind === "shop" ? "channel" as const : "store" as const;

  const missingScopes = requestedScopeIds
    ? input.stores.flatMap((name, index) => {
      const id = requestedScopeIds[index];
      return id && !existingScopeIds.has(id) ? [{ id, name, sortOrder: index }] : [];
    })
    : [];
  await db.batch([
    // source_type 看 id 前綴，不看這次在跑哪種報表：出金與銷售是同一家店、
    // 同一個 driver，用 reportKind 決定會讓同一家店長出兩列。
    ...missingScopes.map((scope) => db.insert(scopes).values({
      id: scope.id,
      sourceType: scopeSourceTypeFromId(scope.id),
      scopeKind,
      name: scope.name.trim(),
      normalizedName: normalizeReportScopeName(scope.name),
      sortOrder: scope.sortOrder,
      active: 1,
    }).onConflictDoNothing()),
    db.insert(reportRuns).values({
      id,
      requestId: input.requestId,
      // report_runs.source_type 也是 driver，不是報表種類。這支路徑只建立 CYBERBIZ
      // workflow run；蝦皮同樣寫 report_runs，但由 shopee-sales.ts 指定 source_type。
      sourceType: "cyberbiz",
      importsSales: input.reportKind !== "payout" ? 1 : 0,
      importsPayout: input.reportKind !== "sales" ? 1 : 0,
      periodKind: input.periodKind,
      startDate: input.startDate,
      endDate: input.endDate,
      status: "queued",
      actorEmail: input.actor.email,
    }),
    ...scopeIds.map((scopeId) => db.insert(reportRunScopes).values({ reportRunId: id, scopeId })),
  ] as never);
  const [run] = await db.select().from(reportRuns).where(eq(reportRuns.id, id)).limit(1);
  if (!run) throw new Error("寫入 target report run 後找不到資料。");
  const result = await asCyberbizReportRun(db, run);
  // 執行請求當下仍要回傳使用者送出的完整名稱清單；target scope 尚未建立時，
  // runner 後續匯入會補 scope，不能讓這次 audit response 先少掉據點。
  return { ...result, storesJson: JSON.stringify(input.stores) };
}

export async function listCyberbizReportRuns(
  db: Database,
  reportKind?: CyberbizReportRunKind,
  limit = 20,
): Promise<CyberbizReportRun[]> {
  return listTargetRuns(db, reportKind, limit);
}

export async function listCyberbizUploadScopes(db: Database, kind: CyberbizReportRunKind) {
  if (kind !== "shop") return listPayoutStores(db, { enabledOnly: true });
  return (await listReportManagementScopes(db))
    .filter((scope) => scope.id === SHOP_SCOPE_ID && scope.sourceType === "cyberbiz" && scope.scopeKind === "channel" && scope.active && !scope.archivedAt)
    .map((scope) => ({ ...scope, externalName: "" }));
}

export async function latestCyberbizUploadRun(db: Database, kind: CyberbizReportRunKind): Promise<CyberbizReportRun | null> {
  const [run] = await db.select().from(reportRuns).where(and(
    sql`${reportRuns.requestId} LIKE 'cf-upload-%'`,
    eq(reportRuns.sourceType, "cyberbiz"),
    eq(reportRuns.importsSales, kind === "payout" ? 0 : 1),
    eq(reportRuns.importsPayout, kind === "sales" ? 0 : 1),
  )).orderBy(desc(reportRuns.createdAt), desc(sql`report_runs.rowid`)).limit(1);
  return run ? asCyberbizReportRun(db, run) : null;
}

export async function findCyberbizReportRun(db: Database, requestId: string): Promise<CyberbizReportRun | null> {
  const [run] = await db.select().from(reportRuns)
    .where(eq(reportRuns.requestId, requestId))
    .limit(1);
  return run ? asCyberbizReportRun(db, run) : null;
}
