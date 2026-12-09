import { useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "../../shell/Toast.js";
import { ConfirmDialog } from "../../shell/ConfirmDialog.js";
import { Alert, Button, Dialog, Field, FieldGrid, SelectField, SegmentedControl, TextField } from "../../ui/index.js";
import { useHrInsuranceEstimate, useHrQuery, useHrWrite, type Employment, type InsuranceBracket, type InsuranceContributionEstimate, type InsuranceEstimateRequest, type InsuranceRateTableRecord, type InsuranceVersion } from "./api.js";

const INSURANCE_LABEL: Record<"labor" | "health", string> = { labor: "勞保", health: "健保" };
const SCHEMES = ["labor", "health"] as const;
const ESTIMATE_DEBOUNCE_MS = 180;
const AUTO_BRACKET = "__auto__";
const ESTIMATE_NOTE = "text-muted text-[11px]";
const ESTIMATE_ROW = "flex items-center justify-between gap-4 border-b border-b-ink/7 py-2";
const ESTIMATE_AMOUNT = "text-[16px] tracking-[-.01em] text-brand-dark";

type InsuranceScheme = typeof SCHEMES[number];

function latestVersion(versions: InsuranceVersion[], scheme: InsuranceScheme) {
  return versions.filter((version) => version.scheme === scheme).sort((left, right) => right.versionNumber - left.versionNumber || right.validFrom.localeCompare(left.validFrom))[0];
}

function activeLatestVersions(versions: InsuranceVersion[]) {
  const activeVersions = versions.filter((version) => !version.voidedAt);
  return SCHEMES.map((scheme) => latestVersion(activeVersions, scheme)).filter((version): version is InsuranceVersion => Boolean(version));
}

export function currentInsuranceVersionDate(versions: InsuranceVersion[]) {
  return activeLatestVersions(versions).map((version) => version.validFrom).sort((left, right) => right.localeCompare(left))[0];
}

export function insuranceVersionDateSummary(versions: InsuranceVersion[]) {
  return activeLatestVersions(versions).map((version) => `${INSURANCE_LABEL[version.scheme]} ${version.validFrom}`);
}

function taipeiToday(): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function bracketForSalary(brackets: InsuranceBracket[] | undefined, salary: string) {
  // Number("") 是 0，會落在第 1 級；還沒填月薪時要顯示「請輸入月薪」，不能先帶出最低級距。
  if (!salary.trim()) return undefined;
  const value = Number(salary);
  if (!Number.isSafeInteger(value) || value < 0) return undefined;
  return brackets?.find((bracket) => value >= bracket.lowerSalary && (bracket.upperSalary === null || value <= bracket.upperSalary));
}

function amountLabel(amount: number | undefined) {
  return amount === undefined ? "尚未決定" : `NT$ ${amount.toLocaleString("zh-TW")}`;
}

function premiumLabel(amountMinor: number) {
  return `-NT$ ${Math.round(amountMinor / 100).toLocaleString("zh-TW")}`;
}

function bracketEmployeeAmountLabel(amountMinor: number | null | undefined, scheme: InsuranceScheme) {
  if (amountMinor === null || amountMinor === undefined) return "";
  const dependentHint = scheme === "health" ? "（0 眷屬）" : "";
  return `／員工負擔${dependentHint} NT$ ${Math.round(amountMinor / 100).toLocaleString("zh-TW")}`;
}
function componentLabel(component: InsuranceContributionEstimate["components"][number]["component"]) {
  if (component === "ordinary_accident") return "普通事故";
  if (component === "employment") return "就業保險";
  return "本人";
}
function estimateRateLabel(estimate: InsuranceContributionEstimate | undefined, includeDependents: boolean, dependentCount: number) {
  if (!estimate || estimate.employeeRatePpm === null) return "—";
  const components = estimate.components?.length ? estimate.components : [{ component: null, employeeRatePpm: estimate.employeeRatePpm, totalRatePpm: undefined, employeeSharePpm: undefined }];
  const rates = components.map((component) => component.totalRatePpm !== undefined && component.employeeSharePpm !== undefined
    ? `${componentLabel(component.component)} ${(component.totalRatePpm / 10_000).toFixed(2)}% × ${(component.employeeSharePpm / 10_000).toFixed(0)}%`
    : `${componentLabel(component.component)} ${(component.employeeRatePpm / 10_000).toFixed(2)}%`);
  return `${rates.join(" ＋ ")}${includeDependents && dependentCount > 0 ? `・含 ${dependentCount} 位眷屬` : ""}`;
}

/**
 * 生效日只提供預設值，儲存時仍以表單目前的值為準：初次加保沿用服務年資起算日，
 * 既有版本先帶入目前生效日，建立新版本前可改成新的日期；撤回後沿用被撤回版本的生效日，才能直接建立修正版。
 */
export function InsuranceEditor({ employment, existing, insuranceVersions, defaultSalary, defaultDependentCount, onClose }: { employment: Employment; existing: boolean; insuranceVersions: InsuranceVersion[]; defaultSalary?: number; defaultDependentCount?: number; onClose: () => void }) {
  const latestInsuranceVersions = SCHEMES.map((scheme) => latestVersion(insuranceVersions, scheme)).filter((version): version is InsuranceVersion => Boolean(version));
  const activeInsuranceVersions = insuranceVersions.filter((version) => !version.voidedAt);
  const allVoided = insuranceVersions.length > 0 && activeInsuranceVersions.length === 0;
  const voidableVersions = SCHEMES.map((scheme) => latestVersion(activeInsuranceVersions, scheme)).filter((version): version is InsuranceVersion => Boolean(version));
  const firstInsuranceVersion = insuranceVersions.slice().sort((left, right) => left.validFrom.localeCompare(right.validFrom) || left.versionNumber - right.versionNumber)[0];
  const latestVoidedVersion = latestInsuranceVersions.filter((version) => version.voidedAt).sort((left, right) => right.versionNumber - left.versionNumber || right.validFrom.localeCompare(left.validFrom))[0];
  const isCorrection = allVoided || Boolean(latestVoidedVersion);
  const currentVersionValidFrom = currentInsuranceVersionDate(insuranceVersions);
  const initialValidFrom = allVoided
    ? firstInsuranceVersion?.validFrom ?? taipeiToday()
    : latestVoidedVersion?.validFrom ?? (!existing ? employment.serviceStartOn ?? taipeiToday() : currentVersionValidFrom ?? taipeiToday());
  const validFromLabel = !existing ? "生效日" : isCorrection ? "修正版生效日" : "新版本生效日";
  const validFromHint = existing && !isCorrection ? "目前版本生效日已帶入；建立新版本請選擇新的日期。若要以原日期修正，請先撤回最新版本。" : undefined;
  const currentYear = taipeiToday().slice(0, 4);
  const [statuses, setStatuses] = useState<Record<InsuranceScheme, InsuranceVersion["status"]>>(() => ({
    labor: latestVersion(insuranceVersions, "labor")?.status ?? "enrolled",
    health: latestVersion(insuranceVersions, "health")?.status ?? "enrolled",
  }));
  const hasEnrolled = SCHEMES.some((scheme) => statuses[scheme] === "enrolled");
  const [validFrom, setValidFrom] = useState(initialValidFrom);
  const [salary, setSalary] = useState(defaultSalary === undefined ? "" : String(defaultSalary));
  const [bracketSelections, setBracketSelections] = useState<Record<InsuranceScheme, string>>({ labor: AUTO_BRACKET, health: AUTO_BRACKET });
  const [dependents, setDependents] = useState(String(defaultDependentCount ?? 0));
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [voidConfirmation, setVoidConfirmation] = useState(false);
  const table = useHrQuery<{ tables: InsuranceRateTableRecord[] }>(`/insurance-rates?year=${encodeURIComponent(currentYear)}`);
  const save = useHrWrite<{ ids: string[] }>();
  const voidInsurance = useHrWrite<{ ids: string[] }>();
  const toast = useToast();
  const closeRequestRef = useRef<(() => void) | null>(null);
  const activeTables = useMemo(() => new Map(table.data?.tables.filter((item) => item.status === "active").map((item) => [item.scheme, item])), [table.data?.tables]);
  const selected = useMemo(() => ({
    labor: bracketForSalary(activeTables.get("labor")?.brackets, salary),
    health: bracketForSalary(activeTables.get("health")?.brackets, salary),
  }), [activeTables, salary]);

  const selectedBrackets = useMemo(() => ({
    labor: bracketSelections.labor === AUTO_BRACKET ? selected.labor : activeTables.get("labor")?.brackets.find((bracket) => String(bracket.level) === bracketSelections.labor),
    health: bracketSelections.health === AUTO_BRACKET ? selected.health : activeTables.get("health")?.brackets.find((bracket) => String(bracket.level) === bracketSelections.health),
  }), [activeTables, bracketSelections.health, bracketSelections.labor, selected]);

  useEffect(() => { setMessage(""); }, [statuses, validFrom, salary, bracketSelections, dependents, note]);

  const usesManualSource = (scheme: InsuranceScheme) => activeTables.get(scheme)?.sourceKind === "manual";
  const requiresManualNote = SCHEMES.some((scheme) => statuses[scheme] === "enrolled" && usesManualSource(scheme));
  const amount = (scheme: InsuranceScheme) => statuses[scheme] === "withdrawn" ? 0 : selectedBrackets[scheme]?.insuredAmount;

  const updateBracketSelection = (scheme: InsuranceScheme, value: string) => setBracketSelections((current) => ({ ...current, [scheme]: value }));
  const dependentCount = statuses.health === "enrolled" ? Number(dependents) : 0;
  const estimateValues = useMemo<InsuranceEstimateRequest>(() => ({
    validFrom,
    versions: SCHEMES.map((scheme) => ({ scheme, status: statuses[scheme], insuredAmountMinor: (amount(scheme) ?? 0) * 100, dependentCount: scheme === "health" ? dependentCount : 0 })),
  }), [activeTables, bracketSelections, dependentCount, selected, selectedBrackets, statuses, validFrom]);
  const estimateSignature = JSON.stringify(estimateValues);
  const estimateReady = Boolean(validFrom) && Number.isSafeInteger(dependentCount) && dependentCount >= 0 && dependentCount <= 3 && SCHEMES.every((scheme) => {
    if (statuses[scheme] === "withdrawn") return true;
    const nextAmount = amount(scheme);
    return Number.isSafeInteger(nextAmount) && (nextAmount ?? 0) > 0;
  });
  const [debouncedEstimateValues, setDebouncedEstimateValues] = useState<InsuranceEstimateRequest | null>(null);
  useEffect(() => {
    if (!estimateReady) { setDebouncedEstimateValues(null); return; }
    const timeout = window.setTimeout(() => setDebouncedEstimateValues(estimateValues), ESTIMATE_DEBOUNCE_MS);
    return () => window.clearTimeout(timeout);
  }, [estimateReady, estimateSignature, estimateValues]);
  const estimateQuery = useHrInsuranceEstimate(employment.id, debouncedEstimateValues);
  const debouncedEstimateSignature = debouncedEstimateValues ? JSON.stringify(debouncedEstimateValues) : "";
  const estimateIsCurrent = estimateReady && debouncedEstimateSignature === estimateSignature;
  const calculationPending = estimateReady && (!estimateIsCurrent || estimateQuery.isPending || estimateQuery.isFetching);
  const calculationError = estimateIsCurrent ? estimateQuery.error : undefined;
  const calculated = estimateIsCurrent ? estimateQuery.data?.estimates : undefined;
  const laborEstimate = calculated?.find((estimate) => estimate.scheme === "labor");
  const healthEstimate = calculated?.find((estimate) => estimate.scheme === "health");
  const totalPremium = laborEstimate?.employeeAmountMinor !== null && laborEstimate?.employeeAmountMinor !== undefined && healthEstimate?.employeeAmountMinor !== null && healthEstimate?.employeeAmountMinor !== undefined
    ? laborEstimate.employeeAmountMinor + healthEstimate.employeeAmountMinor
    : undefined;
  const voidLatest = () => {
    if (!voidableVersions.length) return;
    voidInsurance.mutate({ path: `/employments/${employment.id}/insurance/void`, method: "POST", values: { versionIds: voidableVersions.map((version) => version.id) } }, {
      onSuccess: () => { setVoidConfirmation(false); toast.show("已撤回最新勞健保版本。"); onClose(); },
    });
  };

  return <>
    <Dialog title={existing ? "建立勞健保新版本" : "新增加保資料"} titleMeta="勞保與健保可分別設定是否投保" onClose={onClose} closeRequestRef={closeRequestRef} closeDisabled={save.isPending || voidInsurance.isPending} formProps={{ onSubmit: (event) => {
    event.preventDefault();
    const submittedValidFrom = new FormData(event.currentTarget).get("validFrom");
    if (typeof submittedValidFrom !== "string" || !submittedValidFrom) { setMessage("請填寫生效日。"); return; }
    if (existing && !isCorrection && activeInsuranceVersions.some((version) => version.validFrom === submittedValidFrom)) {
      setMessage("目前版本已使用此生效日；若要建立新版本，請選擇新的日期。若要修正原版本，請先撤回最新版本。");
      return;
    }
    const healthDependents = dependentCount;
    for (const scheme of SCHEMES) {
      if (statuses[scheme] === "withdrawn") continue;
      const nextAmount = amount(scheme);
      if (!Number.isSafeInteger(nextAmount) || (nextAmount ?? 0) <= 0) { setMessage(`請輸入實際月薪，讓系統依目前啟用的${INSURANCE_LABEL[scheme]}級距帶入投保金額。`); return; }
    }
    if (!Number.isSafeInteger(healthDependents) || healthDependents < 0 || healthDependents > 3) { setMessage("眷屬人數必須介於 0～3。"); return; }
    if (requiresManualNote && !note.trim()) { setMessage("人工來源必須留下覆核備註。"); return; }
    setMessage("");
    const valuesFor = (scheme: InsuranceScheme) => {
      const activeTable = activeTables.get(scheme);
      const manual = statuses[scheme] === "enrolled" && usesManualSource(scheme);
      return {
        scheme,
        status: statuses[scheme],
        validFrom: submittedValidFrom,
        // 員工封存不改寫既有版本；版本自己的有效期間仍由敘薪／投保資料管理。
        validTo: null,
        insuredAmountMinor: (amount(scheme) ?? 0) * 100,
        dependentCount: scheme === "health" ? healthDependents : 0,
        rateYear: Number(currentYear),
        sourceKind: manual ? "manual" : "official",
        sourceUrl: statuses[scheme] === "withdrawn" || manual ? "" : activeTable?.sourceUrl ?? "",
        note,
      };
    };
    save.mutate({ path: `/employments/${employment.id}/insurance`, method: "POST", values: { versions: SCHEMES.map(valuesFor) } }, { onSuccess: () => { toast.show(existing ? "勞健保新版本已建立" : "加保資料已建立"); (closeRequestRef.current ?? onClose)(); } });
  } }} actions={<>
    {voidableVersions.length ? <Button variant="danger" icon="history" disabled={save.isPending || voidInsurance.isPending} onClick={() => setVoidConfirmation(true)}>撤回最新版本</Button> : null}
    <Button type="submit" tone="success" loading={save.isPending} disabled={voidInsurance.isPending}>儲存</Button>
  </>}>
    <p>{allVoided ? "所有勞健保版本已撤回；請重新填寫要建立的版本，生效日已帶入最初版本日期。" : existing ? "這裡會建立新的勞健保版本，不會覆寫既有紀錄；若上一筆輸入錯誤，可先撤回最新版本，再以原生效日建立修正版。" : "系統會用目前啟用的官方級距依實際月薪自動帶入勞保與健保投保金額；每年級距調整後，再由系統整理需要調整的人員提醒管理者。"}</p>
    <TextField name="validFrom" label={validFromLabel} type="date" value={validFrom} required onChange={(event) => setValidFrom(event.target.value)} hint={validFromHint} />
    <p className="text-muted">勞保與健保共用本次生效日，可分別設定是否在公司投保；原已加保的險別選擇「不投保／退保」會建立退保版本，薪資依各險別計費規則結算。</p>
    {hasEnrolled ? <TextField label="實際月薪（元）" type="number" min="0" step="1" value={salary} required onChange={(event) => setSalary(event.target.value)} hint="投保險別的級距會依月薪自動帶入，也可以從下拉選單選擇其他級距。" /> : null}
      <FieldGrid columns={2}>
        {SCHEMES.map((scheme) => {
          const activeTable = activeTables.get(scheme);
          const selection = bracketSelections[scheme];
          const selectedBracket = selectedBrackets[scheme];
          const bracketOptions = [
            { value: "", label: activeTable ? "請輸入實際月薪" : "尚未有可用級距", disabled: true },
            ...(activeTable?.brackets ?? []).map((bracket) => ({ value: String(bracket.level), label: `第 ${bracket.level} 級／${amountLabel(bracket.insuredAmount)}${bracketEmployeeAmountLabel(bracket.employeeAmountMinor, scheme)}` })),
          ];
          const displayedSelection = selection === AUTO_BRACKET ? String(selectedBracket?.level ?? "") : selection;
          return <section className="grid gap-3 self-stretch rounded-[18px] bg-paper/26 p-[14px] [box-shadow:0_1px_0_--alpha(var(--color-paper)/58%)_inset,0_0_0_1px_--alpha(var(--color-paper)/18%)_inset,0_10px_24px_--alpha(var(--color-ink)/6%)] [-webkit-backdrop-filter:blur(7px)_saturate(150%)] [backdrop-filter:blur(7px)_saturate(150%)]" key={scheme}>
            <Field as="div" label={INSURANCE_LABEL[scheme]}><SegmentedControl
              aria-label={`${INSURANCE_LABEL[scheme]}投保狀態`}
              value={statuses[scheme]}
              options={[{ value: "enrolled", label: "投保" }, { value: "withdrawn", label: "不投保／退保" }]}
              disabled={save.isPending || voidInsurance.isPending}
              onChange={(value) => { if (value === "enrolled" || value === "withdrawn") setStatuses((current) => ({ ...current, [scheme]: value })); }}
            /></Field>
            {statuses[scheme] === "enrolled"
              ? <SelectField label={`${INSURANCE_LABEL[scheme]}級距`} value={displayedSelection} options={bracketOptions} onChange={(event) => updateBracketSelection(scheme, event.target.value)} />
              : <p className="text-muted">不在公司投保，投保金額記錄為 NT$ 0。</p>}
          </section>;
        })}
      </FieldGrid>
      {statuses.health === "enrolled" ? <TextField label="健保眷屬人數（0～3）" type="number" min="0" max="3" step="1" value={dependents} onChange={(event) => setDependents(event.target.value)} /> : null}
      <div className="grid gap-0.5 rounded-[10px] bg-paper/46 px-3 py-[10px] [box-shadow:0_1px_0_--alpha(var(--color-paper)/64%)_inset,0_0_0_1px_--alpha(var(--color-ink)/6%)_inset]" aria-live="polite">
        <div className="text-[11px] font-extrabold tracking-[.02em] text-muted">員工每月扣款試算</div>
        {calculationPending ? <span className={ESTIMATE_NOTE}>試算中…</span> : calculationError ? <span className={ESTIMATE_NOTE}>暫時無法取得試算</span> : calculated ? <>
          <div className="mt-1 grid gap-2">
            <div className={ESTIMATE_ROW}><span className="grid gap-0.5">勞保<small className="text-muted text-[11px] font-medium">{statuses.labor === "withdrawn" ? "不投保／退保" : estimateRateLabel(laborEstimate, false, 0)}</small></span>{laborEstimate?.employeeAmountMinor !== null && laborEstimate?.employeeAmountMinor !== undefined ? <strong className={ESTIMATE_AMOUNT}>{premiumLabel(laborEstimate.employeeAmountMinor)}</strong> : <span className={`grid gap-0.5 ${ ESTIMATE_NOTE }`}>尚未設定有效規則</span>}</div>
            <div className={ESTIMATE_ROW}><span className="grid gap-0.5">健保<small className="text-muted text-[11px] font-medium">{statuses.health === "withdrawn" ? "不投保／退保" : estimateRateLabel(healthEstimate, true, dependentCount)}</small></span>{healthEstimate?.employeeAmountMinor !== null && healthEstimate?.employeeAmountMinor !== undefined ? <strong className={ESTIMATE_AMOUNT}>{premiumLabel(healthEstimate.employeeAmountMinor)}</strong> : <span className={`grid gap-0.5 ${ ESTIMATE_NOTE }`}>尚未設定有效規則</span>}</div>
          </div>
          {totalPremium !== undefined ? <div className="mt-1 flex items-center justify-between gap-3 pt-[10px] pb-0.5 text-[13px] font-bold text-brand-dark"><span>合計</span><strong className="text-[17px] tracking-[-.01em] text-brand-dark">{premiumLabel(totalPremium)}</strong></div> : null}
        </> : Number.isSafeInteger(dependentCount) && dependentCount >= 0 && dependentCount <= 3 ? <span className={ESTIMATE_NOTE}>選擇級距後即可計算</span> : <span className={ESTIMATE_NOTE}>請輸入有效的眷屬人數</span>}
      </div>
    <TextField label="備註" required={requiresManualNote} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} hint={requiresManualNote ? "人工來源必須留下覆核備註。" : undefined} />
    {table.error && hasEnrolled ? <Alert tone="danger">{table.error.message}；請取得並啟用投保險別的級距後再儲存。</Alert> : null}
    {!table.isPending && SCHEMES.some((scheme) => statuses[scheme] === "enrolled" && !activeTables.get(scheme)) ? <Alert tone="warning">投保險別尚未有目前年度已啟用的級距；請先按「取得級距」並啟用後再儲存。不投保的險別不需要級距。</Alert> : null}
    {message || save.error || voidInsurance.error || calculationError ? <Alert tone="danger">{message || save.error?.message || voidInsurance.error?.message || calculationError?.message}</Alert> : null}
    </Dialog>
    {voidConfirmation ? <ConfirmDialog
      title="撤回最新勞健保版本？"
      confirmLabel="撤回版本"
      pending={voidInsurance.isPending}
      onCancel={() => setVoidConfirmation(false)}
      onConfirm={voidLatest}
    >
      <p>這會撤回 <strong>{voidableVersions.length === 2 ? "最新勞保與健保版本" : "最新勞健保版本"}</strong>；資料不會刪除，既有月份的薪資快照也不會被改動。</p>
      <p className="text-muted">撤回後會回到上一個仍有效的版本；可重複撤回，直到第一版，再用原生效日建立修正版。</p>
    </ConfirmDialog> : null}
  </>;
}
