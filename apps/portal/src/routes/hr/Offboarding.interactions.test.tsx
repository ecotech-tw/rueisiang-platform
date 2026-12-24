// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OffboardingPanel, OffboardingPlanDialog, type OffboardingDetail } from "./Offboarding.js";
import { HrEmployeeDetail } from "./Employees.js";
import type { Profile } from "./api.js";
import type { HrOffboardingBonusEstimate } from "@rueisiang/db/hr-offboarding-bonus-fields";
import type { HrSeveranceEstimate } from "@rueisiang/db/hr-severance-fields";

vi.mock("../../shell/Toast.js", () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock("../../auth/session.js", () => ({ useSession: () => ({ user: { id: "admin", isHrAdministrator: true }, permissions: new Set(["hr:employee:read", "hr:employee:write", "hr:payroll:read", "hr:payroll:calculate", "admin:user:write"]) }) }));
const profile: Profile = {
  employee: { userId: "user", personKind: "employee", employmentId: "employment", employeeNumber: "E001", legalName: "測試員工", accountName: "測試", displayName: "測試", email: "employee@example.test", position: "職員", userStatus: "active", employmentStatus: "active", revision: 1 },
  employments: [{ id: "employment", employeeUserId: "user", employeeNumber: "E001", position: "職員", supervisorUserId: null, serviceStartOn: "2026-01-01", archivedAt: null, revision: 1 }],
};
let detail: OffboardingDetail;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let writes: Array<{ url: string; method: string; values: Record<string, unknown> }>;
let saveResponse: () => Response;
let severanceResponse: () => Response | Promise<Response>;
let bonusResponse: (values: Record<string, unknown>) => Response | Promise<Response>;
function bonusEstimate(lastDay: string, amount = 0): HrOffboardingBonusEstimate {
  return { version: "hr-offboarding-bonus-v1", employmentId: "employment", lastDay, periodKey: lastDay.slice(0, 7), sourceHash: `${"a".repeat(56)}${lastDay.replaceAll("-", "")}`, calculatedMinor: amount, automaticMinor: amount, deferredCount: 0, items: [], warnings: [] };
}
const severanceEstimate: HrSeveranceEstimate = {
  version: "tw-severance-v1", serviceStartOn: "2026-01-01", lastDay: "2026-04-15", regime: "new", newSystemStartOn: null, entitled: true,
  averagePeriod: { start: "2026-01-01", endExclusive: "2026-04-15" }, wageMonths: [], monthlyAverageWageMinor: 4000000, averageWageFraction: { numeratorMinor: 4000000, denominator: 1 },
  averageWageSource: "manual", averageWageBasis: "實際期間工資覆核表", oldService: { years: 0, months: 0, days: 0 }, newService: { years: 0, months: 3, days: 15 },
  oldBaseTwelfths: 0, newBase720ths: 105, automaticMinor: 583400, formula: "月平均工資 × 新制 105/720", warnings: [],
};
const onClose = vi.fn();
const onSaved = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  notifyManager.setScheduler(queueMicrotask);
  detail = { departure: null, lastDay: "2026-04-15", suggestedAnnualLeaveMonthlyWageMinor: 3_600_000, checks: [], runs: [] };
  writes = [];
  saveResponse = () => Response.json({ id: "employment" });
  severanceResponse = () => Response.json(severanceEstimate);
  bonusResponse = (values) => Response.json(bonusEstimate(String(values.lastDay)));
  onClose.mockClear(); onSaved.mockClear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/bonus-estimate")) return bonusResponse(JSON.parse(String(init?.body)));
    if (init?.method && init.method !== "GET") {
      writes.push({ url, method: init.method, values: JSON.parse(String(init.body)) });
      if (url.endsWith("/severance-estimate")) return severanceResponse();
      return saveResponse();
    }
    if (url.endsWith("/api/hr/employees/employment")) return Response.json(profile);
    if (url.includes("/offboarding")) return Response.json(detail);
    if (url.includes("/payroll/runs/")) return Response.json({ run: { employees: [{ employmentId: "employment", lines: [{ lineKey: "base_salary", direction: "earning", amountMinor: 1_800_000, explanation: { formulaDetail: "36,000 ÷ 30 × 15 天" } }] }], warnings: [], workers: [] } });
    throw new Error(`未預期的請求：${url}`);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});
async function render(node: React.ReactNode, initialEntries = ["/"]) {
  await act(async () => root.render(<MemoryRouter initialEntries={initialEntries}><QueryClientProvider client={client}>{node}</QueryClientProvider></MemoryRouter>));
}
async function mountDialog() {
  await render(<OffboardingPlanDialog profile={profile} employment={profile.employments[0]!} detail={detail} onClose={onClose} onSaved={onSaved} />);
}
function control(label: string) {
  const field = [...document.querySelectorAll<HTMLLabelElement>("label")].find((node) => node.querySelector("span")?.childNodes[0]?.textContent === label);
  const input = field?.querySelector<HTMLInputElement>("input");
  expect(input, `找不到欄位：${label}`).toBeTruthy();
  return input!;
}
async function setInput(label: string, value: string) {
  const input = control(label);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function selectValue(label: string, optionText: string) {
  const field = [...document.querySelectorAll<HTMLLabelElement>("label")].find((node) => node.querySelector("span")?.childNodes[0]?.textContent === label);
  const trigger = field?.querySelector<HTMLButtonElement>("button");
  expect(trigger, `找不到選單：${label}`).toBeTruthy();
  await act(async () => trigger!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => node.textContent?.startsWith(optionText));
  expect(option, `找不到選項：${optionText}`).toBeTruthy();
  await act(async () => option!.click());
}
async function prepareSeverance() {
  await mountDialog();
  await setInput("契約最後一天（含當天）", "2026-04-15");
  await selectValue("離職原因", "資遣");
  await setInput("HR 覆核月平均工資（選填）", "40000");
  await setInput("平均工資覆核依據", "實際期間工資覆核表");
  await setInput("離職說明／法定事由", "業務緊縮");
  await setInput("結算覆核依據", "各項給付已核對");
}
async function submit() { await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); }
function button(text: string) { return [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text)!; }
function departure() {
  detail.departure = { employmentId: "employment", lastDay: "2026-04-15", reason: "resignation", note: "自願離職", annualLeaveMonthlyWageMinor: 3_600_000, bonusMinor: 0, severanceMinor: 0, noticePayMinor: 0, calculationBasis: "已覆核", deferredBonusNote: "四月績效待結，負責人王員", deferredBonusDueOn: "2026-05-10", revision: 1, paidOn: null, paidRunId: null, paymentReference: null };
}
async function mountPanel(props: Partial<ComponentProps<typeof OffboardingPanel>> = {}) {
  await render(<OffboardingPanel profile={profile} employment={profile.employments[0]!} open={false} onClose={onClose} onOpen={() => {}} onSaved={onSaved} {...props} />);
}

describe("離職作業互動", () => {
  it("完整員工內頁的導覽與離職區塊使用不同 key，不產生重複 key 警告", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await render(<Routes><Route path="/hr/employees/:id" element={<HrEmployeeDetail />} /></Routes>, ["/hr/employees/employment"]);
      expect(document.querySelector("#employee-offboarding")).toBeTruthy();
      expect(document.querySelector('nav[aria-label="員工檔案區塊導覽"]')).toBeTruthy();
      expect(error.mock.calls.some((args) => args.some((value) => String(value).includes("same key")))).toBe(false);
    } finally { error.mockRestore(); }
  });

  it("未確認覆核聲明不能送出，畫面清楚警告立即停權及不會自動付款", async () => {
    await mountDialog();
    expect(button("確認離職並停用帳號").disabled).toBe(true);
    expect(document.body.textContent).toContain("不是薪資付款");
    expect(document.body.textContent).toContain("不提供未來日期預約");
    await submit();
    expect(writes).toHaveLength(0);
  });

  it("送出真實離職日與分幣金額；不是前端直接把員工封存", async () => {
    await mountDialog();
    await setInput("契約最後一天（含當天）", "2026-04-15");
    await setInput("離職說明／法定事由", "個人生涯規劃");
    await setInput("結算覆核依據", "工資、特休與稅款已核定");
    await selectValue("績效／獎金金額模式", "手動調整");
    await setInput("本次績效／獎金調整原因", "本次協議獎金，已核對明細");
    await setInput("本次已核定績效／獎金", "1234.56");
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method: "POST", url: "/api/hr/employments/employment/offboarding", values: { lastDay: "2026-04-15", bonusMinor: 123456, annualLeaveMonthlyWageMinor: 3600000, reviewed: true, revision: 1 } });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("儲存衝突保留輸入，待補發必須指定核算日期", async () => {
    saveResponse = () => Response.json({ error: "版本已過期，請重新整理" }, { status: 409 });
    await mountDialog();
    await setInput("尚未確定的待補發項目（選填）", "待業績匯入，負責人王員");
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(writes).toHaveLength(0);
    expect(document.body.textContent).toContain("必須一起填寫");
    await setInput("預計核算日期", "2027-01-10");
    await submit();
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("版本已過期");
    expect(control("尚未確定的待補發項目（選填）").value).toContain("王員");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("待審加班阻止試算，但明確說明帳號仍停用；不把未知獎金顯示為已結清", async () => {
    departure();
    detail.checks = [{ key: "overtime", label: "未完成加班申請", count: 2, blocking: true, href: "/hr/requests" }];
    await mountPanel({ profile: { ...profile, employee: { ...profile.employee, userStatus: "disabled" } } });
    expect(button("試算最後薪資").disabled).toBe(true);
    expect(document.body.textContent).toContain("2 筆待處理");
    expect(document.body.textContent).toContain("尚有待補發");
    expect(document.body.textContent).toContain("帳號仍維持停用");
  });

  it("已核定與已付款分開呈現；付款後仍保留待補發警示", async () => {
    departure();
    detail.runs = [{ runId: "run", status: "closed", netMinor: 1_800_000, closed: 1, withdrawn: 0 }];
    await mountPanel();
    expect(document.body.textContent).toContain("已核定，待實際付款");
    expect(button("登記實際付款")).toBeTruthy();
    expect(button("確認本筆結算")).toBeUndefined();
    detail.departure!.paidOn = "2026-04-15";
    detail.departure!.paidRunId = "run";
    detail.departure!.paymentReference = "BANK-001";
    await act(async () => client.invalidateQueries({ queryKey: ["hr"] }));
    expect(document.body.textContent).toContain("BANK-001");
    expect(document.body.textContent).toContain("本次已付款");
    expect(document.body.textContent).toContain("不代表全部付清");
    expect(button("登記實際付款")).toBeUndefined();
  });

  it("離職後漏卡提供可操作的 HR 歷史補登，不必恢復帳號", async () => {
    departure();
    detail.checks = [{ key: "missing_punch", label: "當月只有單次打卡的日期", count: 1, blocking: true, href: "/hr/attendance-records" }];
    await mountPanel();
    await act(async () => button("HR 補登歷史打卡").click());
    expect(document.body.textContent).toContain("不需要恢復帳號");
    await setInput("補登日期", "2026-04-14");
    await setInput("補登時間（台北時間）", "18:00");
    await setInput("代登核定原因", "核對門禁後補登");
    await submit();
    expect(writes[0]).toMatchObject({ url: "/api/hr/employments/employment/offboarding/clock-correction", values: { correctionDate: "2026-04-14", requestedTime: "18:00", requestedEventKind: "clock_out", reason: "核對門禁後補登" } });
  });

  it("舊流程封存者不偽裝為已辦妥離職", async () => {
    await mountPanel({ employment: { ...profile.employments[0]!, archivedAt: "2026-04-16 00:00:00" } });
    expect(document.body.textContent).toContain("尚無正式離職結算資料");
    expect(document.body.textContent).toContain("帳號狀態仍須另外確認");
  });

  it("自動帶入資遣費，顯示年資、工資來源及算式；試算和停權是不同請求", async () => {
    await prepareSeverance();
    expect(control("資遣費").value).toBe("");
    await act(async () => button("自動試算資遣費").click());
    expect(control("資遣費").value).toBe("5834");
    expect(control("資遣費").readOnly).toBe(true);
    expect(document.body.textContent).toContain("0 年 3 月 15 日");
    expect(document.body.textContent).toContain("月平均工資 × 新制 105/720");
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.values).toMatchObject({ severanceMinor: 583400, severanceCalculation: { mode: "auto", regime: "new", monthlyAverageWageMinor: 4000000, averageWageBasis: "實際期間工資覆核表" } });
  });

  it("手動調整保留原試算；原因必填，低於試算值有明確警告", async () => {
    await prepareSeverance();
    await act(async () => button("自動試算資遣費").click());
    await selectValue("資遣費金額模式", "手動調整");
    await setInput("資遣費", "5000");
    await submit();
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("請填寫資遣費手動調整原因");
    expect(document.body.textContent).toContain("手動金額低於系統原試算");
    expect(document.body.textContent).toContain("5,834");
    await setInput("資遣費手動調整原因", "依外部覆核表調整，已核對法定最低給付");
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(writes[1]!.values).toMatchObject({ severanceMinor: 500000, severanceCalculation: { mode: "manual", adjustmentReason: "依外部覆核表調整，已核對法定最低給付" } });
  });

  it("資料不足不呈現假零；可補平均工資或明確人工核定", async () => {
    severanceResponse = () => Response.json({ ...severanceEstimate, monthlyAverageWageMinor: null, averageWageFraction: null, automaticMinor: null, averageWageSource: "payroll", warnings: ["薪資來源不完整，不以底薪或零元代替。"] });
    await prepareSeverance();
    await setInput("HR 覆核月平均工資（選填）", "");
    await act(async () => button("自動試算資遣費").click());
    expect(control("資遣費").value).toBe("");
    expect(document.body.textContent).toContain("資料不足，尚無試算金額");
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(button("確認離職並停用帳號").disabled).toBe(true);
    await selectValue("資遣費金額模式", "手動調整");
    await setInput("資遣費", "8000");
    await setInput("資遣費手動調整原因", "已依外部法務核算表核定");
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(writes[1]!.values).toMatchObject({ severanceMinor: 800000, severanceCalculation: { mode: "manual", monthlyAverageWageMinor: null } });
  });

  it("修改工資後忽略晚到的舊試算，不讓舊金額通過覆核", async () => {
    let finish!: (response: Response) => void;
    severanceResponse = () => new Promise<Response>((resolve) => { finish = resolve; });
    await prepareSeverance();
    await act(async () => button("自動試算資遣費").click());
    expect(document.body.textContent).toContain("正在核對年資與薪資來源");
    await setInput("HR 覆核月平均工資（選填）", "50000");
    await act(async () => finish(Response.json(severanceEstimate)));
    expect(control("資遣費").value).toBe("");
    expect(button("確認離職並停用帳號").disabled).toBe(true);
    expect(document.body.textContent).toContain("變更後，須重新試算");
    await submit();
    expect(writes).toHaveLength(1);
    expect(onSaved).not.toHaveBeenCalled();
  });
});

function populatedBonus(lastDay: string, deferred = false): HrOffboardingBonusEstimate {
  const base = bonusEstimate(lastDay, 123_400);
  const item = { policyId: "policy", policyVersionId: "version", policyMemberId: "member", policyName: "前月團體績效", bonusKind: "team_performance" as const, performancePeriod: "previous_month" as const, sourceMonth: "2026-03", sourceStart: "2026-03-01", sourceEnd: "2026-04-01", scopeIds: ["test:store:a"], status: "calculated" as const, automaticMinor: 123_400, reason: "", formulaDetail: "（出金 − 保底）× 10% × 本人權重 ÷ 全體權重 = NT$ 1,234", revenueMinor: 1_234_000, revenueByScopeMinor: { "test:store:a": 1_234_000 }, poolAmountMinor: 123_400, ratePpm: 100_000, guaranteeMinor: 0, weightUnits: 1, weightedTotal: 1, scheduledDays: null, covered: false, settledIn: [] };
  return { ...base, automaticMinor: deferred ? null : base.automaticMinor, deferredCount: deferred ? 1 : 0, items: deferred ? [item, { ...item, policyId: "unknown", policyMemberId: "unknown-member", policyName: "當月整月團體績效", performancePeriod: "current_month", sourceMonth: "2026-04", sourceStart: "2026-04-01", sourceEnd: "2026-05-01", status: "deferred", automaticMinor: null, reason: "整月來源尚未結束", formulaDetail: "出金 × 比例 × 權重" }] : [item] };
}
async function reviewStatement() {
  const checkbox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((node) => node.closest("label")?.textContent?.includes("我已確認"));
  expect(checkbox).toBeTruthy(); await act(async () => checkbox!.click());
}
async function prepareBonus(deferred = false) {
  bonusResponse = (values) => Response.json(populatedBonus(String(values.lastDay), deferred));
  await mountDialog(); await setInput("契約最後一天（含當天）", "2026-04-15");
  await setInput("離職說明／法定事由", "個人生涯規劃"); await setInput("結算覆核依據", "已核對出金、政策及未齊項目");
}
describe("離職獎金自動試算互動", () => {
  it("自動帶入前月應發績效，顯示來源與算式，送出來源版本而非只有手填總額", async () => {
    await prepareBonus();
    expect(control("本次已核定績效／獎金").value).toBe("1234");
    expect(control("本次已核定績效／獎金").readOnly).toBe(true);
    expect(document.body.textContent).toContain("前月團體績效");
    expect(document.body.textContent).toContain("2026-03-01 ～ 2026-04-01");
    expect(document.body.textContent).toContain("本人權重 ÷ 全體權重");
    expect(writes).toHaveLength(0);
    await reviewStatement(); await submit();
    expect(writes[0]!.values).toMatchObject({ bonusMinor: 123_400, bonusCalculation: { mode: "auto", sourceHash: populatedBonus("2026-04-15").sourceHash } });
  });

  it("手動調整原因必填，低於系統小計有警告且原試算仍可見", async () => {
    await prepareBonus(); await selectValue("績效／獎金金額模式", "手動調整");
    expect(control("本次已核定績效／獎金").value).toBe("1234");
    await setInput("本次已核定績效／獎金", "1000"); await submit();
    expect(writes).toHaveLength(0); expect(document.body.textContent).toContain("請填寫本次績效／獎金調整原因");
    expect(document.body.textContent).toContain("人工獎金低於系統已可計算小計");
    expect(document.body.textContent).toContain("NT$ 1,234");
    await setInput("本次績效／獎金調整原因", "財務已核對外部明細及差額"); await reviewStatement(); await submit();
    expect(writes[0]!.values).toMatchObject({ bonusMinor: 100_000, bonusCalculation: { mode: "manual", adjustmentReason: "財務已核對外部明細及差額" } });
  });

  it("未知項目顯示待核算，待補發及日期未填不能儲存，已齊小計仍自動帶入", async () => {
    await prepareBonus(true); await reviewStatement();
    expect(control("本次已核定績效／獎金").value).toBe("1234");
    expect(document.body.textContent).toContain("待核算"); expect(document.body.textContent).toContain("未作零元結清");
    expect(button("確認離職並停用帳號").disabled).toBe(true); await submit(); expect(writes).toHaveLength(0);
    await setInput("待補發項目／負責人（必填）", "四月團體獎金，財務王員負責"); await setInput("預計核算日期", "2026-05-10");
    expect(button("確認離職並停用帳號").disabled).toBe(false); await submit();
    expect(writes[0]!.values).toMatchObject({ bonusMinor: 123_400, deferredBonusNote: "四月團體獎金，財務王員負責", deferredBonusDueOn: "2026-05-10", bonusCalculation: { mode: "auto", resolveDeferred: false } });
  });

  it("人工完整核定未齊項目必須另外聲明，不能只填金額就清掉待補發", async () => {
    await prepareBonus(true); await selectValue("績效／獎金金額模式", "手動調整"); await setInput("本次已核定績效／獎金", "2000"); await setInput("本次績效／獎金調整原因", "全部未齊項目依財務外部明細核定");
    await reviewStatement(); expect(button("確認離職並停用帳號").disabled).toBe(true);
    const declaration = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((node) => node.closest("label")?.textContent?.includes("我已依外部明細"));
    await act(async () => declaration!.click()); await reviewStatement(); await submit();
    expect(writes[0]!.values).toMatchObject({ bonusMinor: 200_000, bonusCalculation: { mode: "manual", resolveDeferred: true } });
  });

  it("讀取失敗不顯示假零，重新試算成功前即使程序送出也不能停權", async () => {
    bonusResponse = () => Response.json({ error: "績效來源暫時無法讀取" }, { status: 503 });
    await mountDialog(); expect(control("本次已核定績效／獎金").value).toBe("");
    expect(document.body.textContent).toContain("績效來源暫時無法讀取"); await reviewStatement(); await submit(); expect(writes).toHaveLength(0);
    bonusResponse = (values) => Response.json(populatedBonus(String(values.lastDay)));
    await act(async () => button("重新試算獎金").click());
    expect(control("本次已核定績效／獎金").value).toBe("1234"); expect(button("確認離職並停用帳號").disabled).toBe(true);
  });

  it("日期更改後忽略晚到的舊獎金預覽，不能以另一個來源日期核定", async () => {
    let finish!: (response: Response) => void;
    bonusResponse = (values) => values.lastDay === "2026-04-10" ? new Promise<Response>((resolve) => { finish = resolve; }) : Response.json(populatedBonus(String(values.lastDay)));
    await mountDialog(); await setInput("契約最後一天（含當天）", "2026-04-10");
    expect(control("本次已核定績效／獎金").value).toBe(""); expect(button("確認離職並停用帳號").disabled).toBe(true);
    await setInput("契約最後一天（含當天）", "2026-04-15");
    await act(async () => finish(Response.json({ ...populatedBonus("2026-04-10"), calculatedMinor: 900_000 })));
    expect(control("本次已核定績效／獎金").value).toBe("1234");
    await reviewStatement(); await submit(); expect(writes[0]!.values.bonusCalculation).toMatchObject({ sourceHash: populatedBonus("2026-04-15").sourceHash });
  });

  it("儲存來源衝突可原地重試預覽；新版本到達後重設覆核，不默默改金額就送出", async () => {
    await prepareBonus(); saveResponse = () => Response.json({ error: "獎金來源已變更，請重新試算" }, { status: 409 });
    await reviewStatement(); await submit(); expect(document.body.textContent).toContain("獎金來源已變更"); expect(writes).toHaveLength(1);
    bonusResponse = (values) => Response.json({ ...populatedBonus(String(values.lastDay)), sourceHash: "b".repeat(64), calculatedMinor: 200_000 });
    await act(async () => button("重新試算獎金").click());
    expect(control("本次已核定績效／獎金").value).toBe("2000"); expect(button("確認離職並停用帳號").disabled).toBe(true);
    expect(control("離職說明／法定事由").value).toBe("個人生涯規劃");
    await submit(); expect(writes).toHaveLength(1);
  });
});
