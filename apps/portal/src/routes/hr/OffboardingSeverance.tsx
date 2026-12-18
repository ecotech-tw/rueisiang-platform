import type { HrSeveranceEstimate, HrSeveranceInput, HrSeveranceSnapshot } from "@rueisiang/db/hr-severance-fields";
import { Alert, Button, DataTable, FieldGrid, SelectField, TextField } from "../../ui/index.js";

function money(minor: number) { return `NT$ ${(minor / 100).toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`; }
function service(value: HrSeveranceEstimate["oldService"]) { return `${value.years} 年 ${value.months} 月 ${value.days} 日`; }
export function severanceSnapshot(json?: string | null): HrSeveranceSnapshot | null {
  if (!json) return null;
  try { const value = JSON.parse(json) as HrSeveranceSnapshot; return value.version === "tw-severance-v1" ? value : null; } catch { return null; }
}
export function SeveranceSummary({ estimate }: { estimate: HrSeveranceEstimate }) {
  return <div className="grid gap-3 rounded-field border border-soft-line bg-brand/5 p-4" aria-label="資遣費試算依據">
    <dl className="m-0 grid grid-cols-2 gap-3 max-[760px]:grid-cols-1 [&_dt]:text-[12px] [&_dt]:text-muted [&_dd]:m-0 [&_dd]:mt-1">
      <div><dt>年資範圍（含最後一天）</dt><dd>{estimate.serviceStartOn} ～ {estimate.lastDay}</dd></div>
      <div><dt>系統原試算</dt><dd className="font-semibold">{estimate.automaticMinor === null ? "資料不足，尚無試算金額" : money(estimate.automaticMinor)}</dd></div>
      {estimate.entitled ? <><div><dt>舊制年資</dt><dd>{service(estimate.oldService)}</dd></div><div><dt>新制年資</dt><dd>{service(estimate.newService)}</dd></div>
      <div><dt>月平均工資</dt><dd>{estimate.monthlyAverageWageMinor === null ? "尚待補入覆核值" : money(estimate.monthlyAverageWageMinor)} · {estimate.averageWageSource === "manual" ? "HR 覆核輸入" : "已核定薪資"}</dd></div>
      <div><dt>平均工資期間（不含末日）</dt><dd>{estimate.averagePeriod.start} ～ {estimate.averagePeriod.endExclusive}</dd></div></> : null}
    </dl>
    <p className="m-0 break-words text-[13px]">{estimate.formula}</p>
    <p className="m-0 break-words text-[13px] text-muted">工資依據：{estimate.averageWageBasis}</p>
    {estimate.wageMonths.length ? <details><summary className="cursor-pointer text-[13px] text-brand-dark focus-visible:outline-2 focus-visible:outline-secondary">查看薪資來源（非直接以實領金額計算）</summary><DataTable><thead><tr><th>薪資月份</th><th className="numeric">工資項目小計</th><th>來源狀態</th></tr></thead><tbody>{estimate.wageMonths.map((month) => <tr key={month.periodKey}><td data-label="薪資月份">{month.periodKey}</td><td data-label="工資項目小計" className="numeric">{month.wageMinor === null ? "無法自動判定" : money(month.wageMinor)}</td><td data-label="來源狀態">{month.issue ?? "本人薪資已核定"}</td></tr>)}</tbody></DataTable></details> : null}
    {estimate.warnings.map((warning) => <Alert key={warning} tone="warning">{warning}</Alert>)}
  </div>;
}

export function OffboardingSeverance({ reason, value, onChange, averageWage, onAverageWage, amount, onAmount, estimate, onEstimate, pending, error }: {
  reason: "resignation" | "severance" | "other"; value: HrSeveranceInput; onChange: (value: HrSeveranceInput) => void;
  averageWage: string; onAverageWage: (value: string) => void; amount: string; onAmount: (value: string) => void;
  estimate: HrSeveranceEstimate | null; onEstimate: () => void; pending: boolean; error: string | null;
}) {
  const entitled = reason === "severance" || reason === "other" && value.entitled;
  const automatic = !entitled ? 0 : estimate?.automaticMinor ?? null;
  return <section className="grid min-w-0 gap-3 rounded-field border border-soft-line p-4" aria-labelledby="offboarding-severance-title">
    <h4 id="offboarding-severance-title" className="m-0">資遣費：系統試算與 HR 調整</h4>
    <p className="m-0 text-[13px] text-muted">自動按年資計算新制每年半個月（最多六個月）、舊制每年一個月及分段年資；平均工資不等於最後底薪。試算不代表已核定或付款。</p>
    {reason === "other" ? <label className="flex cursor-pointer items-start gap-3 text-[13px]"><input className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-secondary" type="checkbox" checked={value.entitled ?? false} onChange={(event) => onChange({ ...value, entitled: event.target.checked })} /><span>此法定終止事由應給付資遣費（依實際事由覆核，不只看離職原因名稱）</span></label> : null}
    {entitled ? <>
      <FieldGrid columns={2}><SelectField label="資遣年資制度" value={value.regime} options={[{ value: "new", label: "全期新制" }, { value: "old", label: "全期舊制" }, { value: "mixed", label: "新舊制分段" }]} onChange={(event) => onChange({ ...value, regime: event.target.value as HrSeveranceInput["regime"] })} />
        {value.regime === "mixed" ? <TextField label="轉換新制日（當日起算新制）" type="date" required min="2005-07-01" value={value.newSystemStartOn ?? ""} onChange={(event) => onChange({ ...value, newSystemStartOn: event.target.value })} /> : null}
      </FieldGrid>
      <FieldGrid columns={2}><TextField label="HR 覆核月平均工資（選填）" type="number" min="0.01" step="0.01" value={averageWage} onChange={(event) => onAverageWage(event.target.value)} hint="留白嘗試採完整六個月已核定薪資；不足、畸零月或有排除期間時，請補覆核值，不以底薪補齊。按日／時／件工資須另核對 60% 保障。" />
        <TextField label="平均工資覆核依據" value={value.averageWageBasis ?? ""} maxLength={1000} required={Boolean(averageWage)} onChange={(event) => onChange({ ...value, averageWageBasis: event.target.value })} hint="人工輸入時必填：採計期間、工資項目、排除期日、來源或計算表。" />
      </FieldGrid>
      <div className="flex justify-start"><Button variant="secondary" icon="check" loading={pending} onClick={onEstimate}>自動試算資遣費</Button></div>
      {pending ? <p role="status" className="m-0 text-[13px] text-muted">正在核對年資與薪資來源…</p> : error ? <Alert tone="danger">{error}</Alert> : estimate ? <SeveranceSummary estimate={estimate} /> : <Alert tone="info">請先試算；年資、制度、日期或平均工資變更後，須重新試算，不能沿用舊金額。</Alert>}
    </> : <Alert tone="info">此事由不自動給付法定資遣費，系統試算為 0 元。若有另行約定給付，請切換手動調整並記錄原因。</Alert>}
    <FieldGrid columns={2}><SelectField label="資遣費金額模式" value={value.mode} options={[{ value: "auto", label: "採用系統試算" }, { value: "manual", label: "手動調整（保留原試算）" }]} onChange={(event) => onChange({ ...value, mode: event.target.value as HrSeveranceInput["mode"] })} />
      <TextField label="資遣費" type="number" min="0" step="0.01" value={value.mode === "auto" ? automatic === null ? "" : String(automatic / 100) : amount} readOnly={value.mode === "auto"} required hint={value.mode === "auto" ? "隨本次已完成的試算帶入；未取得試算值不當成零。" : "手動金額不覆蓋系統原試算；低於原試算時請再次確認法定最低給付。"} onChange={(event) => onAmount(event.target.value)} />
    </FieldGrid>
    {value.mode === "manual" ? <><TextField label="資遣費手動調整原因" value={value.adjustmentReason ?? ""} maxLength={1000} required onChange={(event) => onChange({ ...value, adjustmentReason: event.target.value })} hint="記錄協議／法定差異、來源與覆核理由；資料不足時亦須說明如何核定，不自動認定零元。" />
      {estimate?.automaticMinor !== undefined && estimate.automaticMinor !== null && Number(amount) * 100 < estimate.automaticMinor ? <Alert tone="warning">手動金額低於系統原試算，請確認未低於法定給付。儲存將保留原試算及調整原因。</Alert> : null}</> : null}
  </section>;
}
