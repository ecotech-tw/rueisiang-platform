import type { HrOffboardingBonusEstimate, HrOffboardingBonusInput, HrOffboardingBonusSnapshot } from "@rueisiang/db/hr-offboarding-bonus-fields";
import { Alert, Button, DataTable, FieldGrid, SelectField, StatusBadge, TextField } from "../../ui/index.js";

function money(minor: number) { return `NT$ ${(minor / 100).toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`; }
export function offboardingBonusSnapshot(json?: string | null): HrOffboardingBonusSnapshot | null {
  if (!json) return null;
  try { const result = JSON.parse(json) as HrOffboardingBonusSnapshot; return result.version === "hr-offboarding-bonus-v1" ? result : null; } catch { return null; }
}
export function OffboardingBonusSummary({ estimate }: { estimate: HrOffboardingBonusEstimate }) {
  const manuallyResolved = "resolveDeferred" in estimate && estimate.resolveDeferred === true;
  return <div className="grid min-w-0 gap-3 rounded-field border border-soft-line bg-brand/5 p-4" aria-label="離職獎金試算依據">
    <p className="m-0 text-[13px]">系統已可計算小計：<strong>{money(estimate.calculatedMinor)}</strong>{estimate.deferredCount ? `；另有 ${estimate.deferredCount} 項系統資料未齊${manuallyResolved ? "（已依人工明細核定）" : "，未作零元結清"}` : ""}。薪資月份：{estimate.periodKey}。</p>
    {estimate.items.length ? <DataTable><thead><tr><th>獎金／來源期間（不含末日）</th><th>試算依據</th><th className="numeric">系統試算</th><th>狀態</th></tr></thead><tbody>{estimate.items.map((item) => <tr key={item.policyMemberId}>
      <td data-label="獎金／來源期間（不含末日）"><strong>{item.policyName}</strong><br />{item.sourceStart} ～ {item.sourceEnd}<br /><span className="text-[12px] text-muted">{item.performancePeriod === "previous_month" ? "前月" : "當月"} · {item.bonusKind === "team_performance" ? "團體績效" : "個人績效"}<br />{item.scopeIds.join("、")}</span></td>
      <td data-label="試算依據"><span className="break-words">{item.formulaDetail}</span><p className="m-0 mt-1 break-all text-[12px] text-muted">來源出金{item.status === "deferred" ? "（目前資料，非核定值）" : ""}：{Object.entries(item.revenueByScopeMinor ?? {}).map(([scopeId, minor]) => `${scopeId} ${money(minor)}`).join("；") || "尚無資料"}</p>{item.reason ? <p className="m-0 mt-1 text-[12px] text-muted">{item.reason}</p> : null}{item.settledIn.map((source) => <p key={source.runId} className="m-0 mt-1 text-[12px] text-muted">已核定期間：{source.periodKey} · 批次 {source.runId}</p>)}</td>
      <td data-label="系統試算" className="numeric">{item.status === "already_settled" ? "本次排除" : item.automaticMinor === null ? "待核算" : money(item.automaticMinor)}</td>
      <td data-label="狀態"><StatusBadge tone={item.status === "deferred" ? "warning" : item.status === "manual" ? "info" : "success"}>{item.status === "deferred" ? "待補發／覆核" : item.status === "manual" ? "人工明細核定" : item.status === "already_settled" ? "已核定，不重發" : "可計算"}</StatusBadge></td>
    </tr>)}</tbody></DataTable> : <p className="m-0 text-[13px] text-muted">未套用本期獎金政策；如有其他協議給付，請選人工核定並填寫依據。</p>}
    {!manuallyResolved ? estimate.warnings.map((warning) => <Alert tone="warning" key={warning}>{warning}</Alert>) : <Alert tone="info">系統來源仍未齊；本次已依外部明細人工核定，請保留核定依據，不把原試算改寫為零。</Alert>}
  </div>;
}

export function OffboardingBonus({ estimate, pending, error, onRetry, value, onChange, amount, onAmount }: {
  estimate: HrOffboardingBonusEstimate | null; pending: boolean; error: string | null; onRetry: () => void;
  value: Pick<HrOffboardingBonusInput, "mode" | "adjustmentReason" | "resolveDeferred">; onChange: (value: Pick<HrOffboardingBonusInput, "mode" | "adjustmentReason" | "resolveDeferred">) => void;
  amount: string; onAmount: (value: string) => void;
}) {
  return <section className="grid min-w-0 gap-3 rounded-field border border-soft-line p-4" aria-labelledby="offboarding-bonus-title">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 id="offboarding-bonus-title" className="m-0 font-semibold">績效／獎金：自動試算與 HR 覆核</h4><Button variant="text" disabled={pending} onClick={onRetry}>{pending ? "獎金試算中…" : "重新試算獎金"}</Button></div>
    <p className="m-0 text-[13px] text-muted">沿用薪資引擎的出金、已發布排班、比例、保底與權重；前月應發績效不因離職而停算。整月團體績效未結束或資料未齊時另列待補發，已核定的同來源政策不重發。</p>
    {pending ? <p role="status" className="m-0 text-[13px] text-muted">正在讀取獎金政策與績效來源…</p> : error ? <Alert tone="danger">{error}</Alert> : estimate ? <OffboardingBonusSummary estimate={estimate} /> : <Alert tone="info">請先填寫契約最後一天；試算未完成前不把獎金當成零元。</Alert>}
    <FieldGrid columns={2}>
      <SelectField label="績效／獎金金額模式" disabled={pending || !estimate} value={value.mode} options={[{ value: "auto", label: "採用系統已可計算小計" }, { value: "manual", label: "手動調整（保留獎金原試算）" }]} onChange={(event) => onChange({ ...value, mode: event.target.value as "auto" | "manual", resolveDeferred: event.target.value === "manual" ? value.resolveDeferred : false })} />
      <TextField label="本次已核定績效／獎金" type="number" min="0" step="0.01" required readOnly={value.mode === "auto"} value={value.mode === "auto" ? estimate ? String(estimate.calculatedMinor / 100) : "" : amount} onChange={(event) => onAmount(event.target.value)} hint="只包含本次核定款項；未齊項目另列追蹤。固定敘薪津貼另計，不重複輸入。" />
    </FieldGrid>
    {value.mode === "manual" ? <>
      <TextField label="本次績效／獎金調整原因" required maxLength={1000} value={value.adjustmentReason ?? ""} onChange={(event) => onChange({ ...value, adjustmentReason: event.target.value })} hint="記錄差額、協議或外部核算明細。不得把已核定的同來源款項再填一次；額外給付須說明。" />
      {estimate?.deferredCount ? <label className="flex cursor-pointer items-start gap-3 rounded-field bg-brand/5 p-3 text-[13px]"><input className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-secondary" type="checkbox" checked={value.resolveDeferred ?? false} onChange={(event) => onChange({ ...value, resolveDeferred: event.target.checked })} /><span>我已依外部明細完整核定上述未齊項目，且全部包含於本次金額；來源與依據已記入調整原因。未勾選則仍須填待補發項目及日期。</span></label> : null}
      {estimate && /^\d+(\.\d{1,2})?$/.test(amount) && Math.round(Number(amount) * 100) < estimate.calculatedMinor ? <Alert tone="warning">人工獎金低於系統已可計算小計，請確認差額與給付依據；原試算及原因將一併保留。</Alert> : null}
    </> : null}
    {estimate?.deferredCount && !(value.mode === "manual" && value.resolveDeferred) ? <Alert tone="warning">尚有 {estimate.deferredCount} 項待核算，請於下方填寫待補發項目、負責人與預計核算日期；未知金額不直接視為零元。</Alert> : null}
  </section>;
}
