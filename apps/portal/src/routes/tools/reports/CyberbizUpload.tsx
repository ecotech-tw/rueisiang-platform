import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useSession } from "../../../auth/session.js";
import { useToast } from "../../../shell/Toast.js";
import { Alert, Button, DataTable, Field, FORM_ROW_SPACING, FormHint, FormRow, Input, Panel, ReportSummary, SelectField } from "../../../ui/index.js";
import { useCyberbizUploadScopes, useImportCyberbizUpload, type CyberbizUploadResult } from "../api.js";
import { parseCyberbizUpload, type CyberbizUploadKind, type ParsedCyberbizUpload, type ReportUploadPreview } from "./cyberbiz-upload-parser.js";

function amount(value: number): string {
  return `NT$${value.toLocaleString("zh-TW")}`;
}

function UploadPreview({ preview }: { preview: ReportUploadPreview }) {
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
  const [completed, setCompleted] = useState<{ result: CyberbizUploadResult; preview: ReportUploadPreview; scopeName: string } | null>(null);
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
    setCompleted(null);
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
    const scopeName = scopes.find((scope) => scope.id === selectedScopeId)?.name ?? "";
    importReport.mutate({ scopeId: selectedScopeId, sourceFileName: file.name, ...parsed.sheet }, {
      onSuccess: (result) => {
        setCompleted({ result, preview: parsed.preview, scopeName });
        setParsed(null);
        setFile(null);
        if (inputRef.current) inputRef.current.value = "";
        toast.show(`CYBERBIZ ${kind === "payout" ? "出金" : "商品銷售"}報表已匯入`);
      },
    });
  }

  return (
    <Panel grows title="CYBERBIZ 報表" description="上傳手動下載的 POS 出金表或商品銷售總表，先預覽再確認匯入。">
      {scopesQuery.error ? <Alert tone="danger">{scopesQuery.error.message}</Alert> : null}
      {!scopesQuery.isPending && !scopesQuery.error && !scopes.length ? <Alert tone="warning">尚未建立啟用中的 CYBERBIZ 店別，請先到通路管理設定。</Alert> : null}
      <FormRow as="form" className={`${FORM_ROW_SPACING} flex-none`} onSubmit={(event) => { event.preventDefault(); void execute(); }}>
        {sourceField}
        <SelectField className="min-w-[180px] flex-[1_1_190px]" label="報表類型" value={kind} options={kinds} onChange={(event) => onKindChange(event.target.value as CyberbizUploadKind)} disabled={busy} />
        <SelectField
          className="min-w-[180px] flex-[1_1_190px]" label="店別" required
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
          disabled={!selectedScopeId || !file || fileTooLarge || busy}>
          {parsed ? "確認匯入" : "解析並預覽"}
        </Button>
      </FormRow>
      <div className="mt-4 flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
        <FormHint>請確認檔案屬於所選店別；報表內容無法驗證店名。此入口只匯入平台資料，不會上傳或修改 Drive 原始檔。</FormHint>
        {fileTooLarge ? <Alert tone="danger">檔案不能超過 25 MB。</Alert> : null}
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {importReport.error ? <Alert tone="danger">{importReport.error.message}</Alert> : null}
        {parsed ? (
          <>
            <strong>匯入預覽：{scopes.find((scope) => scope.id === selectedScopeId)?.name}</strong>
            <Alert tone="warning">{kind === "sales"
              ? "確認後會取代此店此月份的系統匯入資料。未對應 SKU 不會納入銷售統計；人工修訂資料仍優先。"
              : "確認後會更新檔案所列日期的出金金額，不會重複累加；人工修訂資料仍優先。"}</Alert>
            <UploadPreview preview={parsed.preview} />
          </>
        ) : null}
        {completed ? (
          <>
            <Alert tone="success">{completed.scopeName}已匯入 {completed.result.rowCount} 筆{kind === "payout" ? "每日出金" : "商品銷售"}資料。{completed.result.salesTotals ? `已對應商品銷售額：${amount(completed.result.salesTotals.salesAmount)}。` : ""}</Alert>
            {completed.result.skippedSkus?.length ? <Alert tone="warning">以下 SKU 尚未對應，未納入銷售統計：{completed.result.skippedSkus.join("、")}。請到 <Link className="link" to="/items/sku-mappings">SKU 對應</Link> 完成設定後重新匯入。</Alert> : null}
            <UploadPreview preview={completed.preview} />
          </>
        ) : null}
      </div>
    </Panel>
  );
}

export function CyberbizUpload({ sourceField }: { sourceField?: ReactNode }) {
  const { permissions } = useSession();
  const kinds: { value: CyberbizUploadKind; label: string }[] = [];
  if (permissions.has("tools:payout:run")) kinds.push({ value: "payout", label: "出金表" });
  if (permissions.has("tools:cyberbiz-sales:run")) kinds.push({ value: "sales", label: "商品銷售總表" });
  const [selectedKind, setSelectedKind] = useState<CyberbizUploadKind>(kinds[0]?.value ?? "payout");
  const kind = kinds.find((option) => option.value === selectedKind)?.value ?? kinds[0]?.value;
  if (!kind) return <Alert tone="warning">你沒有 CYBERBIZ 報表執行權限。</Alert>;
  return <CyberbizUploadForm key={kind} kind={kind} kinds={kinds} onKindChange={setSelectedKind} sourceField={sourceField} />;
}
