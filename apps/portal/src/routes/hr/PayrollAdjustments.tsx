import { useRef, useState, type FormEvent } from "react";
import { useSession } from "../../auth/session.js";
import { ConfirmDialog } from "../../shell/ConfirmDialog.js";
import { Icon } from "../../shell/icons.js";
import { useToast } from "../../shell/Toast.js";
import { usePageTitle } from "../../shell/usePageTitle.js";
import { Alert, Button, Chip, DataTable, Dialog, EmptyState, FieldGrid, FilterInput, FilterToolbar, FormHint, Page, PageHeader, Panel, SelectField, TextField, Tooltip } from "../../ui/index.js";
import { hrEmployeeLabel, useHrPersonnelRoster, useHrQuery, useHrWrite, type Employee, type PayrollAdjustment } from "./api.js";
import { HrPageSkeleton } from "./HrSkeleton.js";

interface PayrollAdjustmentsResponse { adjustments: PayrollAdjustment[] }
interface AdjustmentItemDraft { key: string; itemName: string; direction: "earning" | "deduction"; amount: string }

type PersonnelWithEmployment = Employee & { employmentId: string };

export function payrollAdjustmentPersonnelLabel(person: Pick<Employee, "personKind" | "employeeNumber" | "legalName">): string {
  if (person.personKind !== "worker") return hrEmployeeLabel(person);
  const name = person.legalName.trim();
  return name ? `${name}（支援人員）・${person.employeeNumber}` : `${person.employeeNumber}（支援人員）`;
}

function taipeiMonth() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((item) => item.type === "year")?.value ?? ""}-${parts.find((item) => item.type === "month")?.value ?? ""}`;
}
function periodLabel(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match ? `${match[1]} 年 ${Number(match[2])} 月` : value;
}
function signedMoney(minor: number) {
  const sign = minor < 0 ? "-" : "+";
  return `${sign}NT$ ${Math.abs(Math.round(minor / 100)).toLocaleString("zh-TW")}`;
}
function totalMinor(adjustment: PayrollAdjustment) {
  return adjustment.items.reduce((sum, item) => sum + item.amountMinor, 0);
}
function asPersonnelOptions(employees: Employee[]): PersonnelWithEmployment[] {
  return employees.filter((person): person is PersonnelWithEmployment => Boolean(person.employmentId)
    && (person.personKind === "worker" || person.userStatus === "active" || person.userStatus === "invited" || person.employmentStatus === "inactive"));
}
function initialItems(adjustment?: PayrollAdjustment): AdjustmentItemDraft[] {
  if (adjustment?.items.length) return adjustment.items.map((item, index) => ({
    key: `${item.id}-${index}`,
    itemName: item.itemName,
    direction: item.amountMinor < 0 ? "deduction" : "earning",
    amount: String(Math.abs(item.amountMinor) / 100),
  }));
  return [{ key: crypto.randomUUID(), itemName: "", direction: "earning", amount: "" }];
}

export function PayrollAdjustmentDialog({
  employees,
  employeesPending,
  employeesError,
  adjustment,
  initialEmploymentId,
  initialPeriodKey,
  onClose,
  onSuccess,
}: {
  employees: Employee[];
  employeesPending: boolean;
  employeesError: Error | null;
  adjustment?: PayrollAdjustment;
  initialEmploymentId?: string;
  initialPeriodKey?: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const personnelOptions = asPersonnelOptions(employees);
  const currentPeriod = taipeiMonth();
  const defaultEffective = adjustment?.effectivePeriodKey ?? initialPeriodKey ?? currentPeriod;
  const [employmentId, setEmploymentId] = useState(adjustment?.employmentId ?? initialEmploymentId ?? "");
  const [effectivePeriodKey, setEffectivePeriodKey] = useState(defaultEffective);
  const [reason, setReason] = useState(adjustment?.reason ?? "");
  const [items, setItems] = useState<AdjustmentItemDraft[]>(() => initialItems(adjustment));
  const [validationError, setValidationError] = useState<string | null>(null);
  const save = useHrWrite();
  const toast = useToast();
  const closeRequestRef = useRef<(() => void) | null>(null);

  function updateItem(key: string, patch: Partial<AdjustmentItemDraft>) {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }
  function addItem() {
    setItems((current) => [...current, { key: crypto.randomUUID(), itemName: "", direction: "earning", amount: "" }]);
  }
  function removeItem(key: string) {
    setItems((current) => current.length > 1 ? current.filter((item) => item.key !== key) : current);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!employmentId) { setValidationError("請選擇人員。"); return; }
    if (!effectivePeriodKey) { setValidationError("請選擇生效薪資月份。"); return; }
    if (!reason.trim()) { setValidationError("請填寫加扣項原因。"); return; }
    const payloadItems: Array<{ itemName: string; amountMinor: number }> = [];
    for (const item of items) {
      const amount = Number(item.amount);
      if (!item.itemName.trim()) { setValidationError("每個薪資加扣項都要有名稱。"); return; }
      if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(amount * 100)) { setValidationError(`「${item.itemName || "未命名項目"}」的金額必須是正整數元。`); return; }
      payloadItems.push({ itemName: item.itemName.trim(), amountMinor: (item.direction === "deduction" ? -1 : 1) * amount * 100 });
    }
    setValidationError(null);
    save.mutate({
      path: adjustment ? `/payroll/adjustments/${encodeURIComponent(adjustment.id)}` : "/payroll/adjustments",
      method: adjustment ? "PATCH" : "POST",
      values: { employmentId, effectivePeriodKey, reason: reason.trim(), items: payloadItems, ...(adjustment ? { revision: adjustment.revision } : {}) },
    }, { onSuccess: () => { toast.show(adjustment ? "已保存薪資加扣項修改。" : "已新增薪資加扣項。", "success"); onSuccess(); (closeRequestRef.current ?? onClose)(); } });
  }

  return <Dialog
    width={760}
    title={adjustment ? "編輯薪資加扣項" : "新增薪資加扣項"}
    titleMeta={personnelOptions.find((person) => person.employmentId === employmentId)?.legalName ?? "選擇人員"}
    onClose={onClose}
    closeRequestRef={closeRequestRef}
    closeDisabled={save.isPending}
    formProps={{ onSubmit: submit }}
    actions={<><Button variant="secondary" onClick={onClose} disabled={save.isPending}>取消</Button><Button type="submit" icon="check" tone={adjustment ? "info" : "success"} loading={save.isPending} disabled={employeesPending || !personnelOptions.length}>{adjustment ? "保存加扣項" : "建立加扣項"}</Button></>}
  >
    <FormHint className="m-0">這筆加扣項會在生效月份試算時自動帶入，可用於一次性獎金、補發或扣款。</FormHint>
    <FieldGrid columns={2}>
      <SelectField label="人員" value={employmentId} required searchable options={[{ value: "", label: employeesPending ? "正在載入人員…" : "請選擇人員" }, ...personnelOptions.map((person) => ({ value: person.employmentId, label: payrollAdjustmentPersonnelLabel(person) }))]} onChange={(event) => setEmploymentId(event.target.value)} />
      <TextField label="生效薪資月份" type="month" value={effectivePeriodKey} required onChange={(event) => setEffectivePeriodKey(event.target.value)} />
    </FieldGrid>
    <div className="grid gap-2.5">
      <div className="flex items-center justify-between gap-3"><div className="grid min-w-0 gap-0.5"><strong>薪資加扣項</strong><small className="text-[12px] text-muted">正數為補發／加給，負數為扣款。</small></div><Chip variant="action" tone="success" type="button" icon="plus" onClick={addItem}>新增項目</Chip></div>
      <div className="grid gap-2.5">
        {items.map((item) => <div className="grid grid-cols-[132px_minmax(0,1fr)_132px_40px] items-end gap-2.5 rounded-[12px] border border-soft-line bg-canvas p-2.5 max-[760px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" key={item.key}>
          <SelectField label="類型" value={item.direction} options={[{ value: "earning", label: "補發／加給" }, { value: "deduction", label: "扣款" }]} onChange={(event) => updateItem(item.key, { direction: event.target.value as AdjustmentItemDraft["direction"] })} />
          <TextField className="max-[760px]:col-span-full" label="項目名稱" value={item.itemName} required placeholder="例如：一次性獎金" onChange={(event) => updateItem(item.key, { itemName: event.target.value })} />
          <TextField label="金額（元）" type="number" min="1" step="1" value={item.amount} required onChange={(event) => updateItem(item.key, { amount: event.target.value })} />
          <Tooltip label="移除薪資加扣項" focusable={false}><Button type="button" variant="icon" icon="trash" aria-label="移除薪資加扣項" onClick={() => removeItem(item.key)} disabled={items.length === 1} /></Tooltip>
        </div>)}
      </div>
    </div>
    <TextField label="加扣項原因" value={reason} maxLength={1000} required placeholder="例如：一次性獎金" onChange={(event) => setReason(event.target.value)} />
    {employeesError ? <Alert tone="danger">人員名單載入失敗：{employeesError.message}</Alert> : null}
    {validationError || save.error ? <Alert tone="danger">{validationError ?? save.error?.message}</Alert> : null}
  </Dialog>;
}

export function HrPayrollAdjustments() {
  usePageTitle("薪資加扣項");
  const { permissions, user } = useSession();
  const canRead = Boolean(user?.isHrAdministrator && permissions.has("hr:payroll:read"));
  const canCalculate = Boolean(user?.isHrAdministrator && permissions.has("hr:payroll:calculate"));
  const [effectivePeriodKey, setEffectivePeriodKey] = useState("");
  const [editing, setEditing] = useState<PayrollAdjustment | null>(null);
  const [deleting, setDeleting] = useState<PayrollAdjustment | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const remove = useHrWrite();
  const toast = useToast();
  const adjustments = useHrQuery<PayrollAdjustmentsResponse>(`/payroll/adjustments${effectivePeriodKey ? `?effectivePeriodKey=${encodeURIComponent(effectivePeriodKey)}` : ""}`, canRead);
  const employees = useHrPersonnelRoster(canCalculate);

  if (!canRead) return <Alert tone="danger">薪資資料僅限全平台 HR 管理者查看。</Alert>;
  if (adjustments.isPending) return <HrPageSkeleton variant="table" />;

  function openCreate() {
    setEditing(null);
    setDialogOpen(true);
  }
  function openEdit(adjustment: PayrollAdjustment) {
    setEditing(adjustment);
    setDialogOpen(true);
  }
  function closeDialog() {
    setDialogOpen(false);
    setEditing(null);
  }
  function confirmRemove() {
    if (!deleting) return;
    remove.mutate({ path: `/payroll/adjustments/${encodeURIComponent(deleting.id)}`, method: "DELETE", values: { revision: deleting.revision } }, {
      onSuccess: () => { toast.show("已刪除薪資加扣項。", "success"); setDeleting(null); void adjustments.refetch(); },
    });
  }

  return <Page layout="fills" className="hr-payroll-page">
    <PageHeader title="薪資加扣項" description="登記指定薪資月份的補發與扣款，於試算時自動帶入。" fab={canCalculate ? <Button icon="plus" tone="success" mobileIconOnly onClick={openCreate}>新增薪資加扣項</Button> : null} />
    {!canCalculate ? <Alert tone="info">目前只有薪資檢視權限；新增、編輯與刪除需要「執行薪資試算」權限。</Alert> : null}
    <Panel grows className="gap-[14px]">
      <FilterToolbar>
        <FilterInput label="生效薪資月份" type="month" value={effectivePeriodKey} onChange={(event) => setEffectivePeriodKey(event.target.value)} />
      </FilterToolbar>
      {adjustments.error ? <Alert tone="danger">薪資加扣項載入失敗：{adjustments.error.message}</Alert> : null}
      <div className="relative flex min-h-0 min-w-0 flex-auto overflow-hidden">
        <DataTable containerClassName="min-h-0 flex-auto overflow-auto" className="min-w-[900px] max-[760px]:min-w-0 [&_td[data-label=原因]]:max-w-[280px] [&_td[data-label=原因]]:whitespace-normal max-[760px]:[&_td[data-label=原因]]:max-w-none">
            <thead><tr><th>生效月份</th><th>人員</th><th>加扣項目</th><th className="numeric">加扣金額</th><th>原因</th><th>操作</th></tr></thead>
            <tbody>{(adjustments.data?.adjustments ?? []).map((adjustment) => <tr key={adjustment.id}>
              <td data-label="生效月份"><strong>{periodLabel(adjustment.effectivePeriodKey)}</strong></td>
              <td data-label="人員"><div className="flex items-baseline gap-2"><strong>{adjustment.employeeName}</strong><small className="text-[12px] text-muted whitespace-nowrap">{adjustment.employeeNumber ?? adjustment.employmentId}</small></div></td>
              <td data-label="加扣項目"><div className="grid min-w-[150px] gap-[3px]">{adjustment.items.map((item) => <span key={item.id} className="flex items-baseline gap-2"><strong>{item.itemName}</strong><small className="text-[12px] whitespace-nowrap text-muted">{item.amountMinor < 0 ? "扣款" : "補發／加給"}</small></span>)}</div></td>
              <td data-label="加扣金額" className="numeric"><strong>{signedMoney(totalMinor(adjustment))}</strong></td>
              <td data-label="原因">{adjustment.reason}</td>
              <td data-label="操作"><div className="flex flex-wrap items-center justify-start gap-2">{adjustment.fromExpense ? <span className="grid text-[12px] leading-4 text-muted whitespace-nowrap"><span>來自報帳</span><span>請由會計處理</span></span> : !canCalculate || !adjustment.canEdit ? <Tooltip label={canCalculate ? "已發放或月份結帳，不能編輯或刪除" : "需要薪資試算權限才能編輯或刪除"}><span role="img" aria-label={canCalculate ? "不能編輯或刪除" : "需要薪資試算權限才能編輯或刪除"} className="inline-flex size-6 shrink-0 items-center text-muted"><Icon name="block" className="size-6 shrink-0" /></span></Tooltip> : <><Button variant="secondary" icon="edit" tone="info" onClick={() => openEdit(adjustment)}>編輯</Button><Button variant="danger" icon="trash" onClick={() => { remove.reset(); setDeleting(adjustment); }}>刪除</Button></>}</div></td>
            </tr>)}</tbody>
        </DataTable>
      </div>
      {adjustments.data && !adjustments.data.adjustments.length ? <EmptyState className="mt-[18px]">目前沒有符合條件的薪資加扣項。</EmptyState> : null}
    </Panel>
    {dialogOpen ? <PayrollAdjustmentDialog key={editing?.id ?? "new"} employees={employees.data?.employees ?? []} employeesPending={employees.isPending} employeesError={employees.error instanceof Error ? employees.error : null} adjustment={editing ?? undefined} onClose={closeDialog} onSuccess={() => { closeDialog(); void adjustments.refetch(); }} /> : null}
    {deleting ? <ConfirmDialog title="刪除這筆薪資加扣項？" confirmLabel="刪除加扣項" pending={remove.isPending} onCancel={() => { if (!remove.isPending) setDeleting(null); }} onConfirm={confirmRemove}>
      <p><strong>{deleting.employeeName}</strong>（{periodLabel(deleting.effectivePeriodKey)}）的加扣項及其項目會一併刪除。</p>
      <p>已建立的薪資試算會保留當時保存的明細快照，不會因刪除而改寫；已結帳月份不可刪除。</p>
      {remove.error ? <Alert tone="danger">刪除失敗：{remove.error.message}</Alert> : null}
    </ConfirmDialog> : null}
  </Page>;
}
