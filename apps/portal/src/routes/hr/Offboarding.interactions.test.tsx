// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OffboardingPanel, OffboardingPlanDialog, type OffboardingDetail } from "./Offboarding.js";
import type { Profile } from "./api.js";

vi.mock("../../shell/Toast.js", () => ({ useToast: () => ({ show: vi.fn() }) }));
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
const onClose = vi.fn();
const onSaved = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  notifyManager.setScheduler(queueMicrotask);
  detail = { departure: null, lastDay: "2026-04-15", suggestedAnnualLeaveMonthlyWageMinor: 3_600_000, checks: [], runs: [] };
  writes = [];
  saveResponse = () => Response.json({ id: "employment" });
  onClose.mockClear(); onSaved.mockClear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      writes.push({ url, method: init.method, values: JSON.parse(String(init.body)) });
      return saveResponse();
    }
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
async function render(node: React.ReactNode) {
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}>{node}</QueryClientProvider></MemoryRouter>));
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
async function submit() { await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); }
function button(text: string) { return [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text)!; }
function departure() {
  detail.departure = { employmentId: "employment", lastDay: "2026-04-15", reason: "resignation", note: "自願離職", annualLeaveMonthlyWageMinor: 3_600_000, bonusMinor: 0, severanceMinor: 0, noticePayMinor: 0, calculationBasis: "已覆核", deferredBonusNote: "四月績效待結，負責人王員", deferredBonusDueOn: "2026-05-10", revision: 1, paidOn: null, paidRunId: null, paymentReference: null };
}
async function mountPanel(props: Partial<ComponentProps<typeof OffboardingPanel>> = {}) {
  await render(<OffboardingPanel profile={profile} employment={profile.employments[0]!} open={false} onClose={onClose} onOpen={() => {}} onSaved={onSaved} {...props} />);
}

describe("離職作業互動", () => {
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
});
