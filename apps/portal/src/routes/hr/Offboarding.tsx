import type { HrSeveranceEstimate, HrSeveranceInput } from "@rueisiang/db/hr-severance-fields";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert, Button, DataTable, Dialog, FieldGrid, Panel, SelectField, StatusBadge, TextField } from "../../ui/index.js";
import { ConfirmDialog } from "../../shell/ConfirmDialog.js";
import { useHrQuery, useHrWrite, useHrOffboardingBonusEstimate, type Employment, type PayrollRun, type Profile } from "./api.js";
import { InsuranceEditor } from "./InsuranceEditor.js";
import { PayrollAdjustmentDialog } from "./PayrollAdjustments.js";
import { payrollLineLabel } from "./PayrollRecordDetail.js";
import { OffboardingSeverance, SeveranceSummary, severanceSnapshot } from "./OffboardingSeverance.js";
import { OffboardingBonus, OffboardingBonusSummary, offboardingBonusSnapshot } from "./OffboardingBonus.js";
import type { HrOffboardingBonusInput } from "@rueisiang/db/hr-offboarding-bonus-fields";

interface OffboardingPlan {
  annualLeaveMonthlyWageMinor: number; bonusMinor: number; severanceMinor: number; noticePayMinor: number;
  calculationBasis: string; deferredBonusNote: string; deferredBonusDueOn: string | null;
}
interface Departure extends OffboardingPlan {
  employmentId: string; lastDay: string; reason: "resignation" | "severance" | "other"; note: string; revision: number;
  paidOn: string | null; paymentReference: string | null; paidRunId: string | null;
  severanceCalculationJson?: string | null;
  bonusCalculationJson?: string | null;
}
export interface OffboardingCheck { key: string; label: string; count: number; blocking: boolean; href: string }
export interface OffboardingDetail {
  departure: Departure | null; lastDay: string; suggestedAnnualLeaveMonthlyWageMinor: number | null;
  checks: OffboardingCheck[];
  runs: Array<{ runId: string; status: string; netMinor: number; closed: number; withdrawn: number }>;
}
function today() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value ?? "").join("-");
}
function money(minor: number) { return `NT$ ${(minor / 100).toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`; }
const REASON_LABEL = { resignation: "自願離職", severance: "資遣", other: "其他法定終止事由" } as const;

export function OffboardingChecks({ checks, onCorrectClock }: { checks: OffboardingCheck[]; onCorrectClock?: () => void }) {
  return <ul className="m-0 grid list-none gap-0 p-0 divide-y divide-soft-line" aria-label="離職結算待辦">
    {checks.map((check) => <li key={check.key} className="flex items-center justify-between gap-4 py-3 max-[760px]:items-start">
      <span className="min-w-0 text-[13px]">{check.label}{check.count > 0 ? check.key === "missing_punch" && onCorrectClock ? <Button variant="text" onClick={onCorrectClock}>HR 補登歷史打卡</Button> : <Link className="ml-2 text-brand-dark underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-secondary" to={check.href}>前往處理</Link> : null}</span>
      <StatusBadge tone={check.count ? check.blocking ? "danger" : "warning" : "success"}>{check.count ? `${check.count} 筆${check.blocking ? "待處理" : "須覆核"}` : "無待辦"}</StatusBadge>
    </li>)}
  </ul>;
}

export function OffboardingPlanDialog({ profile, employment, detail, onClose, onSaved }: { profile: Profile; employment: Employment; detail: OffboardingDetail; onClose: () => void; onSaved: () => void }) {
  const [departure] = useState(detail.departure);
  const [lastDay, setLastDay] = useState(departure?.lastDay ?? today());
  const [reason, setReason] = useState<Departure["reason"]>(departure?.reason ?? "resignation");
  const [note, setNote] = useState(departure?.note ?? "");
  const [normalWage, setNormalWage] = useState(String((departure?.annualLeaveMonthlyWageMinor ?? detail.suggestedAnnualLeaveMonthlyWageMinor ?? 0) / 100));
  const [manualBonus, setManualBonus] = useState(String((departure?.bonusMinor ?? 0) / 100));
  const [storedBonus] = useState(() => offboardingBonusSnapshot(departure?.bonusCalculationJson));
  const [bonusSettings, setBonusSettings] = useState<Pick<HrOffboardingBonusInput, "mode" | "adjustmentReason" | "resolveDeferred">>({ mode: storedBonus?.mode ?? (departure ? "manual" : "auto"), adjustmentReason: storedBonus?.adjustmentReason ?? (departure ? departure.calculationBasis : ""), resolveDeferred: storedBonus?.resolveDeferred ?? false });
  const bonusEstimate = useHrOffboardingBonusEstimate(employment.id, lastDay);
  const currentBonus = bonusEstimate.data?.employmentId === employment.id && bonusEstimate.data.lastDay === lastDay ? bonusEstimate.data : null;
  const bonusReady = Boolean(currentBonus && !bonusEstimate.isFetching && !bonusEstimate.error);
  const bonus = bonusSettings.mode === "manual" ? manualBonus : currentBonus ? String(currentBonus.calculatedMinor / 100) : "";
  const manualBonusStarted = useRef(bonusSettings.mode === "manual");
  const [manualSeverance, setManualSeverance] = useState(String((departure?.severanceMinor ?? 0) / 100));
  const [storedSeverance] = useState(() => severanceSnapshot(departure?.severanceCalculationJson));
  const [severanceSettings, setSeveranceSettings] = useState<HrSeveranceInput>(() => ({
    regime: storedSeverance?.regime ?? (employment.serviceStartOn && employment.serviceStartOn < "2005-07-01" ? "mixed" : "new"),
    newSystemStartOn: storedSeverance?.newSystemStartOn ?? "2005-07-01", entitled: storedSeverance?.entitled ?? false,
    mode: storedSeverance?.mode ?? (departure ? "manual" : "auto"),
    averageWageBasis: storedSeverance?.averageWageSource === "manual" ? storedSeverance.averageWageBasis : "",
    adjustmentReason: storedSeverance?.adjustmentReason ?? (departure ? "沿用既有人工核定，請核對原始結算依據" : ""),
  }));
  const [averageWage, setAverageWage] = useState(storedSeverance?.averageWageSource === "manual" ? String(storedSeverance.monthlyAverageWageMinor! / 100) : "");
  const [trial, setTrial] = useState<{ signature: string; estimate: HrSeveranceEstimate } | null>(null);
  const severanceCalculation: HrSeveranceInput = { ...severanceSettings, monthlyAverageWageMinor: averageWage ? Math.round(Number(averageWage) * 100) : null };
  const trialValues = { lastDay, reason, severanceCalculation: { ...severanceCalculation, mode: "auto", adjustmentReason: "" } };
  const trialSignature = JSON.stringify(trialValues);
  const latestTrialSignature = useRef(trialSignature);
  latestTrialSignature.current = trialSignature;
  const currentEstimate = trial?.signature === trialSignature ? trial.estimate : null;
  const entitled = reason === "severance" || reason === "other" && severanceSettings.entitled === true;
  const automaticMinor = entitled ? currentEstimate?.automaticMinor ?? null : 0;
  const severance = severanceSettings.mode === "manual" ? manualSeverance : automaticMinor === null ? "" : String(automaticMinor / 100);
  const estimate = useHrWrite<HrSeveranceEstimate>({ invalidate: false });
  const [noticePay, setNoticePay] = useState(String((departure?.noticePayMinor ?? 0) / 100));
  const [basis, setBasis] = useState(departure?.calculationBasis ?? "");
  const [deferred, setDeferred] = useState(departure?.deferredBonusNote ?? "");
  const [dueOn, setDueOn] = useState(departure?.deferredBonusDueOn ?? "");
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => {
    setReviewed(false);
    if (currentBonus && currentBonus.sourceHash !== storedBonus?.sourceHash) setBonusSettings((value) => value.resolveDeferred ? { ...value, resolveDeferred: false } : value);
  }, [currentBonus?.sourceHash, storedBonus?.sourceHash]);
  const pendingBonus = Boolean(currentBonus?.deferredCount && !(bonusSettings.mode === "manual" && bonusSettings.resolveDeferred));
  const [message, setMessage] = useState("");
  const save = useHrWrite();
  const closeRef = useRef<(() => void) | null>(null);
  const checks = useHrQuery<OffboardingDetail>(`/employments/${encodeURIComponent(employment.id)}/offboarding?lastDay=${encodeURIComponent(lastDay)}`, Boolean(lastDay), { keepPreviousData: false });
  function runSeveranceEstimate() {
    if (averageWage && (!/^\d+(\.\d{1,2})?$/.test(averageWage) || !Number.isSafeInteger(severanceCalculation.monthlyAverageWageMinor) || severanceCalculation.monthlyAverageWageMinor! <= 0 || !severanceCalculation.averageWageBasis?.trim())) { setMessage("補入月平均工資須為正數、最多兩位小數，並記錄覆核依據。"); return; }
    setMessage("");
    estimate.mutate({ path: `/employments/${encodeURIComponent(employment.id)}/offboarding/severance-estimate`, method: "POST", values: trialValues }, { onSuccess: (result) => {
      if (latestTrialSignature.current === trialSignature) { setTrial({ signature: trialSignature, estimate: result }); setReviewed(false); }
    } });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bonusReady || !currentBonus) { setMessage("獎金來源尚未準備完成，請重新試算後覆核。"); return; }
    if (bonusSettings.mode === "manual" && !bonusSettings.adjustmentReason?.trim()) { setMessage("請填寫本次績效／獎金調整原因。"); return; }
    if (pendingBonus && (!deferred.trim() || !dueOn)) { setMessage("獎金尚有未齊資料，請列明待補發項目、負責人及預計核算日期。"); return; }
    if (entitled && !currentEstimate) { setMessage("資遣費資料已變更，請重新自動試算後覆核。"); return; }
    if (severanceSettings.mode === "auto" && automaticMinor === null) { setMessage("平均工資資料不足，請補覆核值；若改以人工核定，須切換手動調整並填寫原因。"); return; }
    if (severanceSettings.mode === "manual" && !severanceSettings.adjustmentReason?.trim()) { setMessage("請填寫資遣費手動調整原因。"); return; }
    if (averageWage && (!/^\d+(\.\d{1,2})?$/.test(averageWage) || !severanceCalculation.averageWageBasis?.trim())) { setMessage("請核對月平均工資與覆核依據。"); return; }
    const amounts = [normalWage, bonus, severance, noticePay].map((value) => Math.round(Number(value) * 100));
    if ([normalWage, bonus, severance, noticePay].some((value) => !/^\d+(\.\d{1,2})?$/.test(value)) || amounts.some((value) => !Number.isSafeInteger(value) || value < 0)) { setMessage("金額請輸入非負數，最多兩位小數。"); return; }
    if (Boolean(deferred.trim()) !== Boolean(dueOn)) { setMessage("待補發項目與預計核算日期必須一起填寫。"); return; }
    if (!reviewed) { setMessage("請先完成結算覆核聲明。"); return; }
    setMessage("");
    save.mutate({ path: `/employments/${encodeURIComponent(employment.id)}/offboarding`, method: departure ? "PATCH" : "POST", values: {
      lastDay, reason, note, revision: departure?.revision ?? employment.revision, reviewed,
      annualLeaveMonthlyWageMinor: amounts[0]!, bonusMinor: amounts[1]!, bonusCalculation: { ...bonusSettings, sourceHash: currentBonus.sourceHash }, severanceMinor: amounts[2]!, severanceCalculation, noticePayMinor: amounts[3]!, calculationBasis: basis,
      deferredBonusNote: deferred, deferredBonusDueOn: dueOn || null,
    } }, { onSuccess: () => { onSaved(); (closeRef.current ?? onClose)(); } });
  }
  return <Dialog title={departure ? "覆核離職結算金額" : "辦理離職"} titleMeta={`${profile.employee.employeeNumber} · ${profile.employee.legalName}`} width={780} manageFocus onClose={onClose} closeRequestRef={closeRef} closeDisabled={save.isPending} formProps={{ onSubmit: submit }} actions={<>
    <Button variant="secondary" disabled={save.isPending} onClick={onClose}>取消</Button>
    <Button type="submit" tone={departure ? "info" : "danger"} icon={departure ? "check" : "archive"} loading={save.isPending} disabled={!reviewed || !bonusReady || Boolean(pendingBonus && (!deferred.trim() || !dueOn)) || Boolean(entitled && !currentEstimate) || (severanceSettings.mode === "auto" && automaticMinor === null)}>{departure ? "儲存覆核金額" : "確認離職並停用帳號"}</Button>
  </>}>
    {!departure ? <Alert tone="warning">確認後立即設為未在職、停用登入帳號並撤銷已記住的手機；保留所有人事與薪資歷史。此操作不是薪資付款，也不提供未來日期預約或沿用原任職復職。</Alert> : <Alert tone="info">修改後舊試算會失效，請刪除舊試算再重新計算。已確定發放或登記付款後不能修改。</Alert>}
    <fieldset disabled={save.isPending} className="m-0 grid min-w-0 gap-5 border-0 p-0">
      <section className="grid gap-3" aria-labelledby="offboarding-dates"><h3 id="offboarding-dates" className="m-0">1. 離職資料</h3>
        <FieldGrid columns={2}>
          <TextField label="契約最後一天（含當天）" type="date" required min={employment.serviceStartOn ?? undefined} max={today()} value={lastDay} disabled={Boolean(departure)} hint="不一定等於最後出勤日；薪資及年資計算包含當天。" onChange={(event) => setLastDay(event.target.value)} />
          <SelectField label="離職原因" value={reason} disabled={Boolean(departure)} options={Object.entries(REASON_LABEL).map(([value, label]) => ({ value, label }))} onChange={(event) => setReason(event.target.value as Departure["reason"])} />
        </FieldGrid>
        <TextField label="離職說明／法定事由" value={note} required maxLength={1000} disabled={Boolean(departure)} onChange={(event) => setNote(event.target.value)} />
      </section>
      <section className="grid gap-3 border-t border-soft-line pt-4" aria-labelledby="offboarding-amounts"><h3 id="offboarding-amounts" className="m-0">2. 已核定給付（元）</h3>
        <p className="m-0 text-[13px] text-muted">本薪、敘薪津貼、核准付薪加班及特休餘額沿用薪資引擎。績效／獎金及資遣費提供系統試算，HR 可覆核採用或手動調整；未齊資料另列待補發，其他欄位仍為 HR 核定值。</p>
        <FieldGrid columns={2}>
          <TextField label="特休折現正常工時月工資" type="number" min="0" step="0.01" value={normalWage} required onChange={(event) => setNormalWage(event.target.value)} hint="預帶本薪與固定月給項目，請核對所有正常工時工資。非月薪／未建額度者須另行核算加扣項。" />
          <TextField label="預告工資" type="number" min="0" step="0.01" value={noticePay} required onChange={(event) => setNoticePay(event.target.value)} />
        </FieldGrid>
        <OffboardingBonus estimate={currentBonus} pending={bonusEstimate.isFetching} error={bonusEstimate.error?.message ?? null} onRetry={() => void bonusEstimate.refetch()} value={bonusSettings} onChange={(value) => { if (value.mode === "manual" && !manualBonusStarted.current) { setManualBonus(bonus); manualBonusStarted.current = true; } setBonusSettings(value); setReviewed(false); }} amount={manualBonus} onAmount={(value) => { setManualBonus(value); setReviewed(false); }} />
        <OffboardingSeverance reason={reason} value={severanceCalculation} onChange={(value) => { setSeveranceSettings(value); setReviewed(false); }} averageWage={averageWage} onAverageWage={(value) => { setAverageWage(value); setReviewed(false); }} amount={manualSeverance} onAmount={(value) => { setManualSeverance(value); setReviewed(false); }} estimate={currentEstimate} onEstimate={runSeveranceEstimate} pending={estimate.isPending} error={estimate.error?.message ?? null} />
        <TextField label="結算覆核依據" value={basis} required maxLength={1000} onChange={(event) => setBasis(event.target.value)} hint="記錄工資基準、獎金來源、資遣費算式、補休使用及折現、前期未付款、保費與稅款。額外給付及扣繳請登記薪資加扣項。" />
        <FieldGrid columns={2}>
          <TextField label={pendingBonus ? "待補發項目／負責人（必填）" : "尚未確定的待補發項目（選填）"} value={deferred} required={pendingBonus} maxLength={1000} onChange={(event) => setDeferred(event.target.value)} hint="填寫項目、待確認原因及負責人；未知金額不當成零，也不表示已結清。" />
          <TextField label="預計核算日期" type="date" min={lastDay} required={pendingBonus || Boolean(deferred.trim())} value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
        </FieldGrid>
      </section>
      <section className="grid gap-2 border-t border-soft-line pt-4" aria-labelledby="offboarding-checks"><h3 id="offboarding-checks" className="m-0">3. 結算前檢查</h3>
        <p className="m-0 text-[13px] text-muted">待辦不影響立即停權；需處理後才能試算及確定發放。歷史補休、整日無打卡及前期未付款仍須人工覆核。</p>
        {checks.isPending ? <p role="status">正在檢查假勤與投保資料…</p> : checks.error ? <Alert tone="danger">{checks.error.message}</Alert> : checks.data ? <OffboardingChecks checks={checks.data.checks} /> : null}
        <label className="flex cursor-pointer items-start gap-3 rounded-field bg-brand/5 p-3 text-[13px]"><input className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-secondary" type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} required /><span>我已確認法定給付事由、勞退新舊制年資與平均工資，並核對已知給付、特休適用與額度、補休、前期未付款、保費及稅款；尚未確定的款項已另外列明。確認離職後帳號立即停用，薪資仍需另行試算、覆核及付款。</span></label>
      </section>
    </fieldset>
    {message || save.error ? <Alert tone="danger">{message || save.error?.message}</Alert> : null}
  </Dialog>;
}

function HistoricalClockDialog({ employment, departure, onClose, onSaved }: { employment: Employment; departure: Departure; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(departure.lastDay);
  const [time, setTime] = useState("18:00");
  const [kind, setKind] = useState("clock_out");
  const [reason, setReason] = useState("");
  const save = useHrWrite();
  const closeRef = useRef<(() => void) | null>(null);
  return <Dialog title="HR 補登離職前歷史打卡" width={560} manageFocus onClose={onClose} closeRequestRef={closeRef} closeDisabled={save.isPending} formProps={{ onSubmit: (event) => {
    event.preventDefault();
    save.mutate({ path: `/employments/${encodeURIComponent(employment.id)}/offboarding/clock-correction`, method: "POST", values: { correctionDate: date, requestedTime: time, requestedEventKind: kind, reason } }, { onSuccess: () => { onSaved(); (closeRef.current ?? onClose)(); } });
  } }} actions={<Button type="submit" tone="info" icon="check" loading={save.isPending}>核定並新增歷史打卡</Button>}>
    <Alert tone="warning">僅限原任職期間已發生的出勤，由 HR 代登並直接核定，保留原因、操作人與原始事件，不需要恢復帳號。不得填寫未來時間或已確定發放月份；已有試算需刪除重算。</Alert>
    <fieldset disabled={save.isPending} className="m-0 grid min-w-0 gap-4 border-0 p-0"><FieldGrid columns={2}><TextField label="補登日期" type="date" required min={employment.serviceStartOn ?? undefined} max={departure.lastDay} value={date} onChange={(event) => setDate(event.target.value)} /><TextField label="補登時間（台北時間）" type="time" required value={time} onChange={(event) => setTime(event.target.value)} /></FieldGrid>
    <SelectField label="打卡類型" value={kind} options={[{ value: "clock_in", label: "上班" }, { value: "clock_out", label: "下班" }]} onChange={(event) => setKind(event.target.value)} />
    <TextField label="代登核定原因" required maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></fieldset>
    {save.error ? <Alert tone="danger">{save.error.message}</Alert> : null}
  </Dialog>;
}

function PaymentDialog({ employmentId, departure, runId, amountMinor, onClose, onSaved }: { employmentId: string; departure: Departure; runId: string; amountMinor: number; onClose: () => void; onSaved: () => void }) {
  const save = useHrWrite();
  const [paidOn, setPaidOn] = useState(today());
  const [reference, setReference] = useState("");
  const closeRef = useRef<(() => void) | null>(null);
  return <Dialog title="登記本次實際付款" width={560} manageFocus onClose={onClose} closeRequestRef={closeRef} closeDisabled={save.isPending} formProps={{ onSubmit: (event) => { event.preventDefault(); save.mutate({ path: `/employments/${encodeURIComponent(employmentId)}/offboarding/payment`, method: "POST", values: { runId, paidOn, paymentReference: reference, revision: departure.revision } }, { onSuccess: () => { onSaved(); (closeRef.current ?? onClose)(); } }); } }} actions={<Button type="submit" icon="check" tone="success" loading={save.isPending}>確認已付款</Button>}>
    <Alert tone="info">本次核定實付 {money(amountMinor)}。這裡只登記財務已完成的付款，不會自動轉帳；登記後原薪資不可撤回或刪除。{departure.deferredBonusNote ? "尚有待補發項目，不會標示全部付清。" : ""}</Alert>
    <fieldset disabled={save.isPending} className="m-0 grid min-w-0 gap-4 border-0 p-0"><TextField label="實際付款日" type="date" required min={departure.lastDay} max={today()} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} />
    <TextField label="付款憑證／銀行交易編號" required value={reference} maxLength={200} onChange={(event) => setReference(event.target.value)} /></fieldset>
    {save.error ? <Alert tone="danger">{save.error.message}</Alert> : null}
  </Dialog>;
}

export function OffboardingPanel({ profile, employment, open, onClose, onOpen, onSaved }: { profile: Profile; employment: Employment; open: boolean; onClose: () => void; onOpen: () => void; onSaved: () => void }) {
  const path = `/employments/${encodeURIComponent(employment.id)}/offboarding`;
  const detail = useHrQuery<OffboardingDetail>(path, true, { keepPreviousData: false });
  const calculate = useHrWrite<{ run: PayrollRun }>();
  const approve = useHrWrite();
  const remove = useHrWrite();
  const [insuranceOpen, setInsuranceOpen] = useState(false);
  const [clockOpen, setClockOpen] = useState(false);
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const closeApproveRef = useRef<((afterClose?: () => void) => void) | null>(null);
  const [payDate, setPayDate] = useState(today());
  const data = detail.data;
  const departure = data?.departure;
  const savedSeverance = severanceSnapshot(departure?.severanceCalculationJson);
  const savedBonus = offboardingBonusSnapshot(departure?.bonusCalculationJson);
  const run = data?.runs.find((item) => item.closed) ?? data?.runs.find((item) => item.status === "ready" && !item.withdrawn);
  const payroll = useHrQuery<{ run: PayrollRun }>(`/payroll/runs/${encodeURIComponent(run?.runId ?? "")}`, Boolean(run), { keepPreviousData: false });
  const statement = payroll.data?.run.employees.find((employee) => employee.employmentId === employment.id);
  const blockers = data?.checks.some((check) => check.blocking && check.count > 0) ?? true;
  const pending = calculate.isPending || approve.isPending || remove.isPending;
  const refresh = () => { void detail.refetch(); onSaved(); };
  return <Panel id="employee-offboarding" title="離職與最後薪資" description="任職、帳號存取、薪資結算與實際付款分開記錄；停權後 HR 仍可完成歷史申請與給付。" actions={data && !departure && !employment.archivedAt ? <Button icon="archive" tone="danger" onClick={onOpen}>辦理離職</Button> : null}>
    {detail.isPending ? <p role="status">正在讀取離職結算資料…</p> : detail.error ? <Alert tone="danger">{detail.error.message}<Button variant="text" onClick={() => void detail.refetch()}>重新讀取</Button></Alert> : data ? <div className="grid gap-5">
      {departure ? <>
        <dl className="m-0 grid grid-cols-3 gap-4 max-[760px]:grid-cols-1 [&_dt]:text-[12px] [&_dt]:text-muted [&_dd]:m-0 [&_dd]:mt-1 [&_dd]:font-semibold">
          <div><dt>契約最後一天</dt><dd>{departure.lastDay} · {REASON_LABEL[departure.reason]}</dd></div>
          <div><dt>帳號存取</dt><dd><StatusBadge tone={profile.employee.userStatus === "disabled" ? "success" : "danger"}>{profile.employee.userStatus === "disabled" ? "已停用" : "帳號仍可使用，請立即確認"}</StatusBadge></dd></div>
          <div><dt>本次款項</dt><dd><StatusBadge tone={departure.paidOn ? "success" : "warning"}>{departure.paidOn ? "本次已付款" : run?.closed ? "已核定，待實際付款" : "待結算"}</StatusBadge></dd></div>
        </dl>
        <p className="m-0 text-[13px] text-muted">離職說明：{departure.note}</p>
        {savedBonus && (savedBonus.items.length > 0 || savedBonus.finalMinor > 0) ? <section className="grid gap-3" aria-label="離職獎金核定紀錄"><h3 className="m-0">本次績效／獎金核定 {money(savedBonus.finalMinor)}</h3><OffboardingBonusSummary estimate={savedBonus} />{savedBonus.mode === "manual" ? <Alert tone="info">獎金調整依據：{savedBonus.adjustmentReason}。原試算與本次核定均保留，不代表已完成付款。</Alert> : null}</section> : null}
        {savedSeverance && (savedSeverance.entitled || savedSeverance.finalMinor > 0) ? <section className="grid gap-3" aria-label="資遣費核定紀錄"><h3 className="m-0">資遣費核定 {money(savedSeverance.finalMinor)}</h3><SeveranceSummary estimate={savedSeverance} />{savedSeverance.mode === "manual" ? <Alert tone="info">手動調整原因：{savedSeverance.adjustmentReason}。保留系統原試算，不視為自動核定或已付款。</Alert> : null}</section> : null}
        {departure.deferredBonusNote ? <Alert tone="warning">尚有待補發：{departure.deferredBonusNote}。預計 {departure.deferredBonusDueOn} 核算；本次付款不代表全部付清，第一版保留追蹤紀錄，補發須另外辦理。</Alert> : null}
        <div><h3 className="m-0">結算待辦</h3><OffboardingChecks checks={data.checks} onCorrectClock={!run?.closed && !departure.paidOn ? () => setClockOpen(true) : undefined} /></div>
        <div className="flex flex-wrap gap-2">
          {!run?.closed && !departure.paidOn ? <><Button variant="secondary" icon="edit" onClick={onOpen} disabled={pending}>覆核結算金額</Button><Button variant="secondary" onClick={() => setInsuranceOpen(true)} disabled={pending}>處理勞健保</Button><Button variant="secondary" onClick={() => setAdjustmentOpen(true)} disabled={pending}>登記補休折現／稅款等加扣項</Button></> : null}
          <Button variant="secondary" onClick={() => void detail.refetch()} disabled={pending}>重新檢查待辦</Button>
        </div>
        {run ? <section className="grid gap-3 border-t border-soft-line pt-4" aria-label="最後薪資試算">
          <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="m-0">最後薪資 · {money(run.netMinor)}</h3><Link to={`/hr/payroll-settlement/${encodeURIComponent(run.runId)}/employee/${encodeURIComponent(employment.id)}`} className="text-[13px] text-brand-dark underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-secondary">查看完整薪資單</Link></div>
          {payroll.isPending ? <p role="status">讀取薪資明細…</p> : payroll.error ? <Alert tone="danger">{payroll.error.message}</Alert> : statement ? <DataTable><thead><tr><th>項目</th><th>計算依據</th><th className="numeric">金額</th></tr></thead><tbody>{statement.lines.filter((line) => line.lineKey !== "attendance_summary").map((line) => <tr key={line.lineKey}><td data-label="項目">{payrollLineLabel(line)}</td><td data-label="計算依據">{String(line.explanation.formulaDetail ?? line.explanation.rule ?? "依薪資單保存明細")}</td><td data-label="金額" className="numeric">{line.direction === "deduction" ? "−" : ""}{money(line.amountMinor)}</td></tr>)}</tbody></DataTable> : <Alert tone="danger">找不到這位員工的薪資明細，請重新整理後確認。</Alert>}
          {payroll.data?.run.warnings.map((warning, index) => <Alert key={index} tone="warning">{warning}</Alert>)}
          {!run.closed ? <div className="flex flex-wrap justify-end gap-2"><Button variant="secondary" tone="danger" disabled={pending} loading={remove.isPending} onClick={() => remove.mutate({ path: `/payroll/records/${encodeURIComponent(run.runId)}/employee/${encodeURIComponent(employment.id)}`, method: "DELETE", values: {} }, { onSuccess: refresh })}>刪除試算重算</Button><Button icon="check" disabled={pending || blockers || !statement || Boolean(payroll.error)} onClick={() => setConfirmApprove(true)}>確認本筆結算</Button></div> : null}
          {run.closed && !departure.paidOn ? <div className="flex justify-end"><Button tone="success" icon="check" onClick={() => setPaymentOpen(true)}>登記實際付款</Button></div> : null}
        </section> : <section className="grid gap-3 border-t border-soft-line pt-4"><TextField label="預計發薪日" type="date" value={payDate} required min={departure.lastDay} onChange={(event) => setPayDate(event.target.value)} /><p className="m-0 text-[13px] text-muted">只試算這位員工，不等待月底；試算不扣特休，確認結算才結清。付款須遵守法定期限。</p><div className="flex justify-end"><Button icon="check" loading={calculate.isPending} disabled={pending || blockers || !payDate} onClick={() => calculate.mutate({ path: `${path}/calculate`, method: "POST", values: { payDate } }, { onSuccess: refresh })}>試算最後薪資</Button></div>{blockers ? <Alert tone="warning">請先處理上方待辦，再試算最後薪資；帳號仍維持停用。</Alert> : null}</section>}
        {departure.paidOn ? <Alert tone="success">本次已於 {departure.paidOn} 付款，憑證：{departure.paymentReference}。{departure.deferredBonusNote ? "尚有待補發，不代表全部付清。" : "請保留付款與薪資單供稽核。"}</Alert> : null}
      </> : employment.archivedAt ? <Alert tone="warning">此員工由舊流程設為未在職，尚無正式離職結算資料。請先確認實際離職日及既有薪資，勿直接當作已結清；帳號狀態仍須另外確認。</Alert> : <><p className="m-0 text-muted">先確認契約最後一天及已核定金額，再停用帳號與試算最後薪資。尚未確定的獎金可列為待補發，不會誤標為全部付清。</p><OffboardingChecks checks={data.checks} /></>}
      {calculate.error || approve.error || remove.error ? <Alert tone="danger">{calculate.error?.message ?? approve.error?.message ?? remove.error?.message}</Alert> : null}
    </div> : null}
    {open && data ? <OffboardingPlanDialog profile={profile} employment={employment} detail={data} onClose={onClose} onSaved={refresh} /> : null}
    {insuranceOpen ? <InsuranceEditor employment={employment} existing={Boolean(profile.insurance?.length)} insuranceVersions={profile.insurance ?? []} withdrawOn={departure?.lastDay} onClose={() => { setInsuranceOpen(false); refresh(); }} /> : null}
    {adjustmentOpen && departure ? <PayrollAdjustmentDialog employees={[{ ...profile.employee, employmentId: employment.id }]} employeesPending={false} employeesError={null} initialEmploymentId={employment.id} initialPeriodKey={departure.lastDay.slice(0, 7)} onClose={() => setAdjustmentOpen(false)} onSuccess={refresh} /> : null}
    {clockOpen && departure ? <HistoricalClockDialog employment={employment} departure={departure} onClose={() => setClockOpen(false)} onSaved={refresh} /> : null}
    {paymentOpen && departure && run ? <PaymentDialog employmentId={employment.id} departure={departure} runId={run.runId} amountMinor={run.netMinor} onClose={() => setPaymentOpen(false)} onSaved={refresh} /> : null}
    {confirmApprove && run ? <ConfirmDialog title="確認最後薪資結算？" confirmLabel="確認本筆結算" pending={approve.isPending} closeRequestRef={closeApproveRef} onCancel={() => setConfirmApprove(false)} onConfirm={() => approve.mutate({ path: "/payroll/records/approve", method: "POST", values: { records: [{ runId: run.runId, personKind: "employee", personId: employment.id }] } }, { onSuccess: () => { refresh(); (closeApproveRef.current ?? ((after?: () => void) => { setConfirmApprove(false); after?.(); }))(); } })}><p>本次實付 <strong>{money(run.netMinor)}</strong>。確認後結清本次特休、鎖定這位員工當月結果，月底批次不會重複發放。這不代表銀行已完成付款。</p>{departure?.deferredBonusNote ? <Alert tone="warning">尚有待補發項目，本次不代表全部結清。</Alert> : null}{approve.error ? <Alert tone="danger">{approve.error.message}</Alert> : null}</ConfirmDialog> : null}
  </Panel>;
}
