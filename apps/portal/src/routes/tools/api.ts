import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StoreLocatorPublicationStatus, StoreLocatorPublicationResult } from "@rueisiang/db/store-locator-publication-fields";
import type { CyberbizUploadKind } from "./reports/cyberbiz-upload-parser.js";

interface PayoutStoreSummary {
  name: string;
  scopeId?: string;
  folder: string;
  folderUrl: string;
}

interface PayoutRunRecord {
  id: string;
  requestId: string;
  storesJson: string;
  startDate: string;
  endDate: string;
  actorEmail: string;
  createdAt: string;
}

export interface PayoutState {
  stores: PayoutStoreSummary[];
  defaultStart: string;
  defaultEnd: string;
  /** 目前選用的 runner 是否已具備執行設定。 */
  configured: boolean;
  runnerMode: "github" | "container";
  /** 最近一次執行；重新整理或離開再回來時，畫面靠它自己接回去問狀態。 */
  latestRequestId: string | null;
  runs: PayoutRunRecord[];
}

export interface WorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  url?: string;
  title: string;
  error?: string;
  driveUrl?: string;
  driveFileAlreadyExisted?: boolean;
  ingested?: boolean;
  salesRows?: number;
  payoutRows?: number;
  reportMarkdown?: string;
}

export interface WorkflowStep {
  name: string;
  status: string;
  conclusion: string | null;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `操作失敗（${response.status}）`);
  }
  return (await response.json()) as T;
}

export function usePayoutState() {
  return useQuery({
    queryKey: ["tools", "payout", "state"],
    queryFn: () => call<PayoutState>("/api/tools/payout/state"),
  });
}

export function useRunPayout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { stores: string[]; start: string; end: string }) =>
      call<{ requestId: string }>("/api/tools/payout/run", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["tools", "payout", "state"] }),
  });
}

interface CyberbizReportRunRecord {
  id: string;
  requestId: string;
  reportKind: "sales" | "payout";
  periodKind: "month" | "custom";
  storesJson: string;
  startDate: string;
  endDate: string;
  d1ImportEligible: number;
  actorEmail: string;
  createdAt: string;
}

export interface CyberbizSalesState {
  stores: PayoutStoreSummary[];
  defaultStart: string;
  defaultEnd: string;
  configured: boolean;
  runnerMode: "github" | "container";
  latestRequestId: string | null;
  runs: CyberbizReportRunRecord[];
}

export function useCyberbizSalesState() {
  return useQuery({
    queryKey: ["tools", "cyberbiz-sales", "state"],
    queryFn: () => call<CyberbizSalesState>("/api/tools/cyberbiz-sales/state"),
  });
}

export function useRunCyberbizSales() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { stores: string[]; start: string; end: string }) =>
      call<{ requestId: string }>("/api/tools/cyberbiz-sales/run", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["tools", "cyberbiz-sales"] }),
  });
}

export function useCyberbizSalesStatus(requestId: string | null) {
  return useQuery({
    enabled: Boolean(requestId),
    queryKey: ["tools", "cyberbiz-sales", "status", requestId],
    queryFn: () => call<{ runs: WorkflowRun[]; steps: WorkflowStep[] }>(`/api/tools/cyberbiz-sales/status?requestId=${encodeURIComponent(requestId!)}`),
    refetchInterval: (query) => query.state.data?.runs[0]?.status === "completed" ? false : 5000,
  });
}

interface ShopReportRunRecord {
  id: string;
  requestId: string;
  startMonth: string;
  endMonth: string;
  actorEmail: string;
  driveFolderUrl: string;
  driveFolderName: string;
  createdAt: string;
}

export interface ShopReportState {
  /** 對帳單是半月結算的，使用者只挑月份範圍；期間由 CYBERBIZ 決定。 */
  defaultStartMonth: string;
  defaultEndMonth: string;
  configured: boolean;
  githubConfigured: boolean;
  driveFolderUrl: string;
  driveFolderName: string;
  latestRequestId: string | null;
  runs: ShopReportRunRecord[];
}

export function useShopReportState() {
  return useQuery({
    queryKey: ["tools", "shop-report", "state"],
    queryFn: () => call<ShopReportState>("/api/tools/shop-report/state"),
  });
}

export function useRunShopReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { startMonth: string; endMonth: string }) =>
      call<{ requestId: string }>("/api/tools/shop-report/run", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["tools", "shop-report"] }),
  });
}

export function useShopReportStatus(requestId: string | null) {
  return useQuery({
    enabled: Boolean(requestId),
    queryKey: ["tools", "shop-report", "status", requestId],
    queryFn: () => call<{ runs: WorkflowRun[]; steps: WorkflowStep[] }>(`/api/tools/shop-report/status?requestId=${encodeURIComponent(requestId!)}`),
    refetchInterval: (query) => query.state.data?.runs[0]?.status === "completed" ? false : 5000,
  });
}

/**
 * 追蹤某一次執行。
 *
 * GitHub 建工作要幾秒，剛送出時清單會是空的——那不是失敗，所以照樣繼續問。
 * 跑完就停：refetchInterval 回 false，不會有分頁在那裡一直空轉。
 */
export function usePayoutStatus(requestId: string | null) {
  return useQuery({
    enabled: Boolean(requestId),
    queryKey: ["tools", "payout", "status", requestId],
    queryFn: () =>
      call<{ runs: WorkflowRun[]; steps: WorkflowStep[] }>(
        `/api/tools/payout/status?requestId=${encodeURIComponent(requestId!)}`,
      ),
    refetchInterval: (query) => {
      const latest = query.state.data?.runs[0];
      return latest && latest.status === "completed" ? false : 5000;
    },
  });
}

export interface ShopeeSalesScope {
  id: string;
  name: string;
  driveFolderUrl: string;
  driveFolderName: string;
}

export interface ShopeeSalesState {
  scopes: ShopeeSalesScope[];
  start: string;
  end: string;
  configured: boolean;
  latestRequestId: string | null;
}

export function useShopeeSalesState() {
  return useQuery({
    queryKey: ["tools", "shopee-sales", "state"],
    queryFn: () => call<ShopeeSalesState>("/api/tools/shopee-sales/state"),
  });
}

export interface ShopeePreviewRow {
  reportMonth: string;
  sku: string;
  productName: string;
  grossQuantity: number;
  returnQuantity: number;
  netQuantity: number;
  salesAmount: number;
}

export interface ShopeePreview {
  reportMonths: string[];
  dailyPayoutRows?: { businessDate: string; payoutAmount: number }[];
  sourceRowCount: number;
  rowCount: number;
  rows: ShopeePreviewRow[];
  uniqueOrders: number;
  uniqueProducts: number;
  totalPerformance: number;
  totalQuantity: number;
  totalSalesAmount: number;
  duplicateRowsExcluded: number;
  warnings: string[];
}

export function usePreviewShopeeSales() {
  return useMutation({
    mutationFn: async (input: { file: File; password: string; scopeId: string }) => {
      const form = new FormData();
      form.append("file", input.file);
      form.append("password", input.password);
      form.append("scopeId", input.scopeId);
      const response = await fetch("/api/tools/shopee-sales/preview", { method: "POST", credentials: "same-origin", body: form });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `操作失敗（${response.status}）`);
      }
      return (await response.json()) as { requestId: string; previewToken: string };
    },
  });
}

export function useConfirmShopeeSales() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { file: File; password: string; requestId: string; previewToken: string; scopeId: string }) => {
      const form = new FormData();
      form.append("file", input.file);
      form.append("password", input.password);
      form.append("requestId", input.requestId);
      form.append("previewToken", input.previewToken);
      form.append("scopeId", input.scopeId);
      const response = await fetch("/api/tools/shopee-sales/confirm", { method: "POST", credentials: "same-origin", body: form });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `操作失敗（${response.status}）`);
      }
      return (await response.json()) as { requestId: string };
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["tools", "shopee-sales"] }),
  });
}

export function useDiscardShopeePreview() {
  return useMutation({
    mutationFn: async (input: { requestId: string; token: string }) => {
      const response = await fetch(`/api/tools/shopee-sales/preview/${encodeURIComponent(input.requestId)}?token=${encodeURIComponent(input.token)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(`操作失敗（${response.status}）`);
    },
  });
}

export function useShopeePreview(requestId: string | null, token: string | null, enabled: boolean) {
  return useQuery({
    enabled: Boolean(requestId && token && enabled),
    queryKey: ["tools", "shopee-sales", "preview", requestId, token],
    queryFn: () => call<{ preview: ShopeePreview | null }>(`/api/tools/shopee-sales/preview/${encodeURIComponent(requestId!)}?token=${encodeURIComponent(token!)}`),
    refetchInterval: (query) => query.state.data?.preview ? false : 3000,
  });
}

export function useShopeeSalesStatus(requestId: string | null) {
  return useQuery({
    enabled: Boolean(requestId),
    queryKey: ["tools", "shopee-sales", "status", requestId],
    queryFn: () => call<{ runs: WorkflowRun[]; steps: WorkflowStep[] }>(`/api/tools/shopee-sales/status?requestId=${encodeURIComponent(requestId!)}`),
    refetchInterval: (query) => query.state.data?.runs[0]?.status === "completed" ? false : 5000,
  });
}

/**
 * 通路管理。
 *
 * 名稱、種類、來源、外部店名、Drive 設定與啟用狀態都在同一份資料裡——原本分散在
 * 「店別與報表設定」與「報表管理 → 管理據點」兩個入口，兩邊寫同一個欄位卻互相
 * 看不到對方。
 */
export interface ManagementScope {
  id: string;
  name: string;
  externalName: string;
  sourceType: string;
  scopeKind: "store" | "channel" | "company";
  driveFolderUrl: string;
  driveFolderName: string;
  storeLocatorCategory: string;
  storeLocatorLabel: string;
  storeLocatorShortName: string;
  storeLocatorCounty: string;
  storeLocatorAddress: string;
  storeLocatorFloorNote: string;
  storeLocatorHours: string;
  storeLocatorPhone: string;
  storeLocatorHighlight: string;
  storeLocatorImageId: string | null;
  storeLocatorImageUrl: string;
  storeLocatorMapUrl: string;
  storeLocatorPinX: number | null;
  storeLocatorPinY: number | null;
  active: boolean;
  archivedAt: string | null;
}

export function useScopes() {
  return useQuery({
    queryKey: ["tools", "scopes"],
    queryFn: () => call<{ scopes: ManagementScope[]; publication: StoreLocatorPublicationStatus }>("/api/tools/scopes"),
  });
}

export interface GoogleMapPlace {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}

/** 搜尋結果只留在 mutation state；不寫入 query cache 或通路資料。 */
export function useSearchScopePlaces() {
  return useMutation({
    mutationFn: (query: string) => call<{ places: GoogleMapPlace[] }>(`/api/tools/scopes/places?query=${encodeURIComponent(query)}`),
  });
}

export function usePublishStoreLocator() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => call<{ publication: StoreLocatorPublicationStatus }>("/api/tools/scopes/store-locator/publish", { method: "POST" }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["tools", "scopes"] }); },
  });
}

interface ScopeMutationResult { scope: ManagementScope; publication: StoreLocatorPublicationResult }

export function useSaveScope() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (scope: Partial<ManagementScope> & { id?: string; name: string }) => {
      const { id, archivedAt: _archivedAt, ...payload } = scope;
      return call<ScopeMutationResult>(
        id ? `/api/tools/scopes/${encodeURIComponent(id)}` : "/api/tools/scopes",
        { method: id ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["tools"] });
      void client.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export function useArchiveScope() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      call<ScopeMutationResult>(`/api/tools/scopes/${encodeURIComponent(id)}/archive`, { method: "POST" }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["tools"] });
      void client.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export type ReportRunKind = "cyberbiz-payout" | "cyberbiz-sales" | "cyberbiz-shop" | "shopee" | "momo-sales";

export interface ReportRunListRow {
  id: string;
  requestId: string;
  kind: ReportRunKind;
  scopeNames: string[];
  startDate: string;
  endDate: string;
  periodKind: "month" | "custom";
  status: string;
  actorEmail: string;
  createdAt: string;
}

/** 共用報表執行紀錄。不給 kind 就是全部。 */
export function useReportRuns(kind?: ReportRunKind) {
  return useQuery({
    queryKey: ["tools", "reports", "runs", kind ?? "all"],
    queryFn: () => call<{ runs: ReportRunListRow[] }>(
      `/api/tools/reports/runs${kind ? `?kind=${encodeURIComponent(kind)}` : ""}`,
    ),
  });
}

export interface CyberbizUploadResult { requestId: string }

export interface CyberbizUploadStatus {
  runs: WorkflowRun[];
  steps: WorkflowStep[];
  result?: { stores?: { sheetUrl?: string; note?: string; skippedSkus?: string[] }[] } | null;
}

export function useCyberbizUploadStatus(kind: CyberbizUploadKind, requestId: string | null) {
  return useQuery({
    queryKey: ["tools", "cyberbiz-upload-status", kind, requestId],
    queryFn: () => call<CyberbizUploadStatus>(`/api/tools/reports/cyberbiz/upload/${kind}/status?requestId=${encodeURIComponent(requestId ?? "")}`),
    enabled: Boolean(requestId),
    refetchInterval: (query) => query.state.data?.runs[0]?.status === "completed" ? false : 3000,
  });
}

export function useCyberbizUploadScopes(kind: CyberbizUploadKind) {
  return useQuery({
    queryKey: ["tools", "reports", "cyberbiz-upload", kind, "scopes"],
    queryFn: () => call<{ scopes: { id: string; name: string }[]; configured: boolean; latestRequestId: string | null }>(`/api/tools/reports/cyberbiz/upload/${kind}/scopes`),
  });
}

export function useImportCyberbizUpload(kind: CyberbizUploadKind) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { scopeId: string; file: File; start: string; end: string }) => {
      const form = new FormData();
      form.set("scopeId", input.scopeId);
      form.set("file", input.file);
      form.set("start", input.start);
      form.set("end", input.end);
      return call<CyberbizUploadResult>(`/api/tools/reports/cyberbiz/upload/${kind}/import`, { method: "POST", headers: {}, body: form });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["tools"] });
      void client.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export interface MoPlusImportResult {
  scopeId: string;
  rowCount: number;
  payoutRowCount: number;
  payoutTotal: number;
  skippedSkus: string[];
  salesTotals: { grossQuantity: number; returnQuantity: number; netQuantity: number; salesAmount: number };
  reportMonths: string[];
}

export interface MoPlusReportScope {
  id: string;
  name: string;
}

export function useMoPlusReportScopes(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ["tools", "reports", "momo", "scopes"],
    queryFn: () => call<{ scopes: MoPlusReportScope[] }>("/api/tools/reports/momo/scopes"),
  });
}

export function useImportMoPlusReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      scopeId: string;
      sourceFileName: string;
      salesRows: Array<{ reportMonth: string; sku: string; productName: string; grossQuantity: number; returnQuantity: number; netQuantity: number; salesAmount: number }>;
      payoutRows: Array<{ businessDate: string; payoutAmount: number }>;
    }) =>
      call<MoPlusImportResult>("/api/tools/reports/momo/import", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["tools", "reports"] });
      void client.invalidateQueries({ queryKey: ["reports"] });
      void client.invalidateQueries({ queryKey: ["tools", "product-sku-mappings"] });
    },
  });
}
