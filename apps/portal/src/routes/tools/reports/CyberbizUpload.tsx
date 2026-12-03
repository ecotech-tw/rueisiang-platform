import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useSession } from "../../../auth/session.js";
import { useToast } from "../../../shell/Toast.js";
import { Alert, Button, DataTable, Field, FORM_ROW_SPACING, FormHint, FormRow, Input, Panel, ReportSummary, SelectField, WorkflowRunPanel } from "../../../ui/index.js";
import { useCyberbizUploadScopes, useCyberbizUploadStatus, useImportCyberbizUpload } from "../api.js";
import { isWholeReportMonth } from "../../../../../../tools/cyberbiz-reports/lib/report-cells.mjs";
import { parseCyberbizUpload, type CyberbizUploadKind, type ParsedCyberbizUpload, type ReportUploadPreview } from "./cyberbiz-upload-parser.js";

function amount(value: number): string {
  return `NT$${value.toLocaleString("zh-TW")}`;
}

function UploadPreview({ preview }: { preview: ReportUploadPreview }) {
  if (preview.kind === "shop") return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-muted">期間：{preview.coverageStart} ～ {preview.coverageEnd}</p>
      <ReportSummary items={[
        { label: "官網營業額（含運費與退款）", value: amount(preview.revenueAmount) },
        { label: "半月撥款金額", value: amount(preview.settlementAmount) },
        { label: "商品明細", value: `${preview.items.length} 個 SKU` },
      ]} />
      <DataTable aria-label="官網商品銷售預覽">
        <thead><tr><th>SKU</th><th>商品名稱</th><th className="numeric">淨數量</th><th className="numeric">交易金額</th></tr></thead>
        <tbody>{preview.items.slice(0, 100).map((item) => <tr key={item.sku}>
          <td data-label="SKU"><code>{item.sku}</code></td><td data-label="商品名稱">{item.productName}</td>
          <td data-label="淨數量" className="numeric">{item.quantity.toLocaleString("zh-TW")}</td>
          <td data-label="交易金額" className="numeric">{amount(item.salesAmount)}</td>
        </tr>)}</tbody>
      </DataTable>
      {preview.items.length > 100 ? <FormHint>僅預覽前 100 個 SKU，確認後會匯入全部 {preview.items.length} 個 SKU。</FormHint> : null}
      <DataTable aria-label="官網每日淨入帳預覽">
        <thead><tr><th>入帳日期</th><th className="numeric">可分配淨額</th></tr></thead>
        <tbody>{preview.dailyPayouts.map((row) => <tr key={row.businessDate}>
          <td data-label="入帳日期">{row.businessDate}</td><td data-label="可分配淨額" className="numeric">{amount(row.payoutAmount)}</td>
        </tr>)}</tbody>
      </DataTable>
      <FormHint>每日淨入帳依訂單入帳日期與費用整理，不代表銀行逐日撥款；半月撥款仍以對帳單總額為準。</FormHint>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-muted">期間：{preview.coverageStart} ～ {preview.coverageEnd}</p>
      <ReportSummary items={preview.kind === "payout" ? [
        { label: "每日出金合計", value: amount(preview.total) },
        { label: "出金日數", value: `${preview.rows.length} 日` },
      ] : [
        { label: "來源檔商品銷售額（含未對應 SKU）", value: amount(preview.totals.salesAmount) },
        { label: "商品明細", value: `${preview.rows.length} 列` },
      ]} />
      {preview.kind === "payout" ? (
        <DataTable aria-label="CYBERBIZ 每日出金預覽">
          <thead><tr><th>出金日期</th><th className="numeric">出金金額</th></tr></thead>
          <tbody>{preview.rows.map((row) => (
            <tr key={row.businessDate}>
              <td data-label="出金日期">{row.businessDate}</td>
              <td data-label="出金金額" className="numeric">{amount(row.payoutAmount)}</td>
            </tr>
          ))}</tbody>
        </DataTable>
      ) : (
        <>
          <DataTable aria-label="CYBERBIZ 商品銷售預覽">
            <thead><tr><th>SKU</th><th>商品名稱</th><th className="numeric">銷售數量</th><th className="numeric">退回數量</th><th className="numeric">淨銷售數量</th><th className="numeric">售額總計</th></tr></thead>
            <tbody>{preview.rows.slice(0, 100).map((row, index) => (
              <tr key={`${row.sku}:${index}`}>
                <td data-label="SKU"><code>{row.sku}</code></td>
                <td data-label="商品名稱">{row.productName}</td>
                <td data-label="銷售數量" className="numeric">{row.grossQuantity.toLocaleString("zh-TW")}</td>
                <td data-label="退回數量" className="numeric">{row.returnQuantity.toLocaleString("zh-TW")}</td>
                <td data-label="淨銷售數量" className="numeric">{row.netQuantity.toLocaleString("zh-TW")}</td>
                <td data-label="售額總計" className="numeric">{amount(row.salesAmount)}</td>
              </tr>
            ))}</tbody>
          </DataTable>
          {preview.rows.length > 100 ? <FormHint>僅預覽前 100 列，確認後會匯入全部 {preview.rows.length} 列。</FormHint> : null}
        </>
      )}
    </div>
  );
}

function CyberbizUploadForm({ kind, kinds, onKindChange, sourceField }: {
  kind: CyberbizUploadKind;
  kinds: { value: CyberbizUploadKind; label: string }[];
  onKindChange: (kind: CyberbizUploadKind) => void;
  sourceField?: ReactNode;
}) {
  const scopesQuery = useCyberbizUploadScopes(kind);
  const importReport = useImportCyberbizUpload(kind);
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [scopeId, setScopeId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [parsedFile, setParsed] = useState<(ParsedCyberbizUpload & { scopeId: string }) | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState("");
  const [submittedRequestId, setSubmittedRequestId] = useState<string | null>(null);
  const requestId = submittedRequestId ?? scopesQuery.data?.latestRequestId ?? null;
  const statusQuery = useCyberbizUploadStatus(kind, requestId);
  const latest = statusQuery.data?.runs[0];
  const completed = latest?.status === "completed";
  const stores = statusQuery.data?.result?.stores ?? [];
  const monthly = parsedFile ? isWholeReportMonth({ start: parsedFile.preview.coverageStart, end: parsedFile.preview.coverageEnd }) : false;
  const scopes = scopesQuery.data?.scopes ?? [];
  const selectedScopeId = scopeId ? scopes.find((scope) => scope.id === scopeId)?.id ?? "" : scopes[0]?.id ?? "";
  const parsed = parsedFile?.scopeId === selectedScopeId ? parsedFile : null;
  const busy = parsing || importReport.isPending;
  const fileTooLarge = Boolean(file && file.size > 25 * 1024 * 1024);

  useEffect(() => {
    if (parsedFile && parsedFile.scopeId !== selectedScopeId) setParsed(null);
  }, [parsedFile, selectedScopeId]);

  function resetPreview() {
    setParsed(null);
    setError("");
    importReport.reset();
  }

  async function execute() {
    if (busy || !selectedScopeId || !file || fileTooLarge) return;
    if (!parsed) {
      setError("");
      setParsing(true);
      // 選項背景更新時不可偷偷改投另一家店；即使預設店別也要在解析開始時固定下來。
      setScopeId(selectedScopeId);
      try {
        setParsed({ ...await parseCyberbizUpload(file, kind), scopeId: selectedScopeId });
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "無法解析這份 CYBERBIZ 報表。");
      } finally {
        setParsing(false);
      }
      return;
    }
    importReport.mutate({ scopeId: selectedScopeId, file, start: parsed.preview.coverageStart, end: parsed.preview.coverageEnd }, {
      onSuccess: (result) => {
        setSubmittedRequestId(result.requestId);
        setParsed(null);
        setFile(null);
        if (inputRef.current) inputRef.current.value = "";
        toast.show("報表已排入背景處理，可關閉頁面後回來查看進度。");
      },
    });
  }

  return (
    <Panel grows title="CYBERBIZ 報表" description="上傳手動下載的 POS 出金表、商品銷售總表或官網半月對帳單，先預覽再確認匯入。">
      {scopesQuery.error ? <Alert tone="danger">{scopesQuery.error.message}</Alert> : null}
      {!scopesQuery.isPending && !scopesQuery.error && !scopes.length ? <Alert tone="warning">尚未建立啟用中的 CYBERBIZ {kind === "shop" ? "官網通路" : "店別"}，請先到通路管理設定。</Alert> : null}
      <FormRow as="form" className={`${FORM_ROW_SPACING} flex-none`} onSubmit={(event) => { event.preventDefault(); void execute(); }}>
        {sourceField}
        <SelectField className="min-w-[180px] flex-[1_1_190px]" label="報表類型" value={kind} options={kinds} onChange={(event) => onKindChange(event.target.value as CyberbizUploadKind)} disabled={busy} />
        <SelectField
          className="min-w-[180px] flex-[1_1_190px]" label={kind === "shop" ? "通路" : "店別"} required
          value={selectedScopeId} options={scopes.map((scope) => ({ label: scope.name, value: scope.id }))}
          placeholder="請選擇店別" disabled={busy || !scopes.length}
          onChange={(event) => { setScopeId(event.target.value); resetPreview(); }}
        />
        <Field className="min-w-[260px] flex-[1.6_1_280px]" label="報表檔案" required>
          <Input ref={inputRef} className="w-full" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); resetPreview(); }} />
        </Field>
        <Button className="shrink-0" type="submit" size="lg" icon={parsed ? "download" : "analytics"}
          loading={busy} loadingLabel={parsing ? "解析中…" : "匯入中…"}
          disabled={!selectedScopeId || !file || fileTooLarge || busy || scopesQuery.data?.configured === false}>
          {parsed ? "確認匯入" : "解析並預覽"}
        </Button>
      </FormRow>
      <div className="mt-4 flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
        <FormHint>{kind === "shop"
          ? "請至 CYBERBIZ 管理中心 → 對帳中心 → 對帳單列表，下載「對帳單」，不是「訂單明細」。保留完整活頁簿，每次上傳一期（1–15 日或 16 日至月底）。背景工作會驗算並保存原始 XLSX 至官網 Drive，再匯入商品與每日淨入帳；不會確認 CYBERBIZ 帳款。"
          : "請確認檔案屬於所選店別；報表內容無法驗證店名。原始 XLSX 由背景工作驗證後上傳 Drive，出金表會補上對帳欄位與公式並驗算；完整月份才匯入平台，平台數值沿用逐列四捨五入；自訂區間只存 Drive。出金同名月報另存新版本，不覆蓋人工對帳內容。"}</FormHint>
        {scopesQuery.data?.configured === false ? <Alert tone="warning">報表背景執行環境或 Google Drive 憑證尚未設定，請聯絡管理者。</Alert> : null}
        {fileTooLarge ? <Alert tone="danger">檔案不能超過 25 MB。</Alert> : null}
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {importReport.error ? <Alert tone="danger">{importReport.error.message}</Alert> : null}
        {parsed ? (
          <>
            <strong>匯入預覽：{scopes.find((scope) => scope.id === selectedScopeId)?.name}</strong>
            <Alert tone="warning">{kind === "shop" ? "確認後會取代官網同一期的系統匯入資料，兩期自動加總月報，不會重複累加；人工修訂資料仍優先。Drive 同名檔新增保存，不覆寫舊檔。" : !monthly ? "此檔不是單一完整月份，只會上傳 Drive，不會變更平台報表。" : kind === "sales"
              ? "確認後會取代此店此月份的系統匯入資料。未對應 SKU 不會納入銷售統計；人工修訂資料仍優先。"
              : "確認後會更新檔案所列日期的出金金額，不會重複累加；人工修訂資料仍優先。"}</Alert>
            {parsed.preview.kind === "sales" && parsed.preview.skippedRows?.length ? <Alert tone="warning">有 {parsed.preview.skippedRows.length} 列缺少 SKU；原檔仍會保存，其餘資料會繼續處理，但本次工作將標示未完成，需補正後重傳。</Alert> : null}
            <UploadPreview preview={parsed.preview} />
          </>
        ) : null}
        {statusQuery.error ? <Alert tone="danger">{statusQuery.error.message}</Alert> : null}
        {requestId ? <WorkflowRunPanel tracking={!completed} latest={latest} steps={statusQuery.data?.steps ?? []} successLabel="處理完成" artifactNote={kind === "shop" ? "完整對帳單保存在 Drive；CYBERBIZ 帳款需人工確認。" : "原始報表保存在 Drive；櫃位 POS 與備註仍由人工填寫。"} /> : null}
        {stores.map((store, index) => <div key={index} className="flex flex-col gap-2">
          {store.sheetUrl && /^https:\/\/(drive|docs)\.google\.com\//.test(store.sheetUrl) ? <a className="link" href={store.sheetUrl} target="_blank" rel="noopener noreferrer">開啟 Drive 報表</a> : null}
          {store.note ? <Alert tone="info">{store.note}</Alert> : null}
          {store.skippedSkus?.length ? <Alert tone="warning">以下 SKU 尚未對應，未納入銷售統計：{store.skippedSkus.join("、")}。請到 <Link className="link" to="/items/sku-mappings">SKU 對應</Link> 完成設定後重新上傳。</Alert> : null}
        </div>)}
      </div>
    </Panel>
  );
}

export function CyberbizUpload({ sourceField }: { sourceField?: ReactNode }) {
  const { permissions } = useSession();
  const kinds: { value: CyberbizUploadKind; label: string }[] = [];
  if (permissions.has("tools:payout:run")) kinds.push({ value: "payout", label: "出金表" });
  if (permissions.has("tools:cyberbiz-sales:run")) kinds.push({ value: "sales", label: "商品銷售總表" });
  if (permissions.has("tools:shop-report:run")) kinds.push({ value: "shop", label: "官網對帳單" });
  const [selectedKind, setSelectedKind] = useState<CyberbizUploadKind>(kinds[0]?.value ?? "payout");
  const kind = kinds.find((option) => option.value === selectedKind)?.value ?? kinds[0]?.value;
  if (!kind) return <Alert tone="warning">你沒有 CYBERBIZ 報表執行權限。</Alert>;
  return <CyberbizUploadForm key={kind} kind={kind} kinds={kinds} onKindChange={setSelectedKind} sourceField={sourceField} />;
}
