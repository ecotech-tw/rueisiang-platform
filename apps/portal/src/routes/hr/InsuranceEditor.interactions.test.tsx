// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InsuranceEditor } from "./InsuranceEditor.js";
import type { InsuranceEstimateRequest, InsuranceRateTableRecord, InsuranceVersion } from "./api.js";

vi.mock("../../shell/Toast.js", () => ({ useToast: () => ({ show: vi.fn() }) }));

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let tables: InsuranceRateTableRecord[];
let saves: Array<{ versions: InsuranceVersion[] }>;
let estimates: InsuranceEstimateRequest[];
let saveResponse: () => Response | Promise<Response>;
const onClose = vi.fn();

function rateTable(scheme: "labor" | "health", sourceKind: "official" | "manual" = "official"): InsuranceRateTableRecord {
  return {
    id: scheme, scheme, sourceKind, year: 2026, status: "active", sourceUrl: `https://example.com/${scheme}`,
    fetchedAt: "2026-01-01", contentHash: scheme, note: "", activatedAt: "2026-01-01",
    brackets: [{ level: 1, lowerSalary: 0, upperSalary: null, insuredAmount: 45800, employeeAmountMinor: 10000 }],
  };
}
function version(scheme: "labor" | "health", status: "enrolled" | "withdrawn", overrides: Partial<InsuranceVersion> = {}): InsuranceVersion {
  return {
    id: scheme, employmentId: "employment-1", scheme, status, versionNumber: 1, validFrom: "2026-01-01", validTo: null,
    insuredAmountMinor: status === "enrolled" ? 4580000 : 0, dependentCount: 0, rateYear: 2026,
    sourceKind: "official", sourceUrl: "", note: "", voidedAt: null, createdAt: "2026-01-01", createdBy: "admin", ...overrides,
  };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  notifyManager.setScheduler(queueMicrotask);
  tables = [rateTable("labor"), rateTable("health")];
  saves = [];
  estimates = [];
  saveResponse = () => Response.json({ ids: ["labor", "health"] });
  onClose.mockClear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes("/insurance-rates?")) return Response.json({ tables });
    if (path.endsWith("/insurance/estimate")) {
      const payload = JSON.parse(String(init?.body)) as InsuranceEstimateRequest;
      estimates.push(payload);
      return Response.json({ estimates: payload.versions.map((item) => ({ ...item, employeeAmountMinor: item.status === "withdrawn" ? 0 : item.scheme === "labor" ? 10000 : 20000, employeeRatePpm: null, components: [] })) });
    }
    if (path.endsWith("/insurance")) { saves.push(JSON.parse(String(init?.body))); return saveResponse(); }
    throw new Error(`未預期的請求：${path}`);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

async function mount(props: Partial<ComponentProps<typeof InsuranceEditor>> = {}) {
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}><InsuranceEditor
    employment={{ id: "employment-1", employeeUserId: "user-1", employeeNumber: "E001", position: "同仁", supervisorUserId: null, serviceStartOn: "2026-01-01", archivedAt: null, revision: 1 }}
    existing={false} insuranceVersions={[]} defaultSalary={45800} onClose={onClose} {...props}
  /></QueryClientProvider></MemoryRouter>));
}
function bracketControl(scheme: "labor" | "health") {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${scheme === "labor" ? "勞保" : "健保"}級距"]`);
  expect(button).not.toBeNull();
  return button!;
}
async function selectBracket(scheme: "labor" | "health", label: string) {
  const button = bracketControl(scheme);
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  // 退場中的 portal 可能尚未卸載，不能從整頁挑第一個同名選項。
  const listboxId = button.getAttribute("aria-controls");
  expect(listboxId).toBeTruthy();
  const listbox = document.getElementById(listboxId!);
  expect(listbox?.getAttribute("role")).toBe("listbox");
  const option = [...listbox!.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => node.textContent?.startsWith(label));
  expect(option, `找不到級距選項：${label}`).toBeDefined();
  await act(async () => option!.click());
  expect(button.textContent).toContain(label);
  expect(button.getAttribute("aria-expanded")).toBe("false");
}
async function setStatus(scheme: "labor" | "health", enrolled: boolean) {
  await selectBracket(scheme, enrolled ? "第 1 級" : "不在本公司投保");
}
async function input(label: string, value: string) {
  const field = [...document.querySelectorAll<HTMLLabelElement>("label")].find((node) => node.querySelector("span")?.childNodes[0]?.textContent === label);
  const control = field?.querySelector<HTMLInputElement>("input");
  expect(control, `找不到欄位：${label}`).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(control, value);
    control!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

it.each([[true, false], [false, true], [true, true], [false, false]])("勞保投保 %s、健保投保 %s 可一次儲存並分別試算", async (labor, health) => {
  await mount();
  await setStatus("labor", labor!);
  await setStatus("health", health!);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
  const expected = [
    { scheme: "labor", status: labor ? "enrolled" : "withdrawn", insuredAmountMinor: labor ? 4580000 : 0, dependentCount: 0 },
    { scheme: "health", status: health ? "enrolled" : "withdrawn", insuredAmountMinor: health ? 4580000 : 0, dependentCount: 0 },
  ];
  expect(estimates.at(-1)?.versions).toEqual(expected);
  const total = (labor ? 100 : 0) + (health ? 200 : 0);
  expect(document.body.textContent).toContain(`合計-NT$ ${total}`);
  expect(document.querySelector('input[type="number"]') !== null).toBe(labor || health);
  await submit();
  expect(saves).toHaveLength(1);
  expect(saves[0]?.versions).toEqual(expected.map((item) => expect.objectContaining({ ...item, validFrom: "2026-01-01" })));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(["labor", "health"] as const)("只保 %s 時不要求另一險別的級距、來源或備註", async (scheme) => {
  tables = [rateTable(scheme), rateTable(scheme === "labor" ? "health" : "labor", "manual")];
  await mount({ defaultDependentCount: 9 });
  await setStatus(scheme === "labor" ? "health" : "labor", false);
  if (scheme === "health") await input("健保眷屬人數（0～3）", "1");
  await submit();
  expect(saves).toHaveLength(1);
  expect(saves[0]?.versions.find((item) => item.scheme !== scheme)).toMatchObject({ status: "withdrawn", insuredAmountMinor: 0, dependentCount: 0, sourceKind: "official", sourceUrl: "" });
});

it("前一個下拉仍留在 DOM 時，只操作目前欄位對應的選單", async () => {
  const staleListbox = document.createElement("div");
  staleListbox.setAttribute("role", "listbox");
  staleListbox.hidden = true;
  const staleOption = document.createElement("button");
  staleOption.setAttribute("role", "option");
  staleOption.textContent = "不在本公司投保";
  const staleClick = vi.fn();
  staleOption.addEventListener("click", staleClick);
  staleListbox.append(staleOption);
  document.body.prepend(staleListbox);
  try {
    await mount();
    await setStatus("health", false);
    expect(staleClick).not.toHaveBeenCalled();
    await submit();
    expect(saves[0]?.versions.find((item) => item.scheme === "health")).toMatchObject({ status: "withdrawn", insuredAmountMinor: 0, dependentCount: 0 });
  } finally {
    staleListbox.remove();
  }
});

it("不投保的險別缺少級距，不顯示缺漏提醒也不阻擋儲存", async () => {
  tables = [rateTable("labor")];
  await mount();
  expect(document.body.textContent).toContain("尚未有目前年度已啟用的級距");
  await setStatus("health", false);
  expect(document.body.textContent).not.toContain("尚未有目前年度已啟用的級距");
  await submit();
  expect(saves).toHaveLength(1);
});

it("兩者均不投保時不用月薪、級距、眷屬或人工備註", async () => {
  tables = [];
  await mount({ defaultSalary: undefined, defaultDependentCount: 9 });
  await setStatus("labor", false);
  await setStatus("health", false);
  await submit();
  expect(saves).toHaveLength(1);
  expect(saves[0]?.versions.every((item) => item.insuredAmountMinor === 0 && item.dependentCount === 0)).toBe(true);
});

it("投保險別仍驗證級距、健保眷屬及人工備註", async () => {
  tables = [rateTable("health", "manual")];
  await mount({ defaultSalary: undefined, defaultDependentCount: 9 });
  await setStatus("labor", false);
  await submit();
  expect(saves).toHaveLength(0);
  expect(document.body.textContent).toContain("請輸入實際月薪");
  await input("實際月薪（元）", "45800");
  await submit();
  expect(saves).toHaveLength(0);
  expect(document.body.textContent).toContain("眷屬人數必須介於 0～3");
  await input("健保眷屬人數（0～3）", "1");
  await submit();
  expect(saves).toHaveLength(0);
  expect(document.body.textContent).toContain("人工來源必須留下覆核備註");
  await input("備註", "已覆核");
  await submit();
  expect(saves).toHaveLength(1);
});

it.each(["labor", "health"] as const)("重新開啟只有 %s 投保的資料，不會自動替另一險別加保", async (scheme) => {
  await mount({ existing: true, insuranceVersions: [version("labor", scheme === "labor" ? "enrolled" : "withdrawn"), version("health", scheme === "health" ? "enrolled" : "withdrawn")] });
  expect(bracketControl(scheme === "labor" ? "health" : "labor").textContent).toContain("不在本公司投保");
  await input("新版本生效日", "2026-02-01");
  await submit();
  expect(saves[0]?.versions.find((item) => item.scheme !== scheme)).toMatchObject({ status: "withdrawn", insuredAmountMinor: 0 });
});

it.each(["labor", "health"] as const)("點擊 %s 級距標題不會將不投保意外切回投保", async (scheme) => {
  await mount();
  await setStatus(scheme, false);
  const button = bracketControl(scheme);
  const heading = button.closest("label")!.querySelector<HTMLElement>("span")!;
  await act(async () => heading.click());
  expect(button.textContent).toContain("不在本公司投保");
  expect(saves).toHaveLength(0);
});

it("儲存期間鎖定兩個投保切換，失敗後保留分開設定並顯示錯誤", async () => {
  let resolve!: (value: Response) => void;
  saveResponse = () => new Promise<Response>((done) => { resolve = done; });
  await mount();
  await setStatus("health", false);
  await submit();
  expect(saves).toHaveLength(1);
  const buttons = [bracketControl("labor"), bracketControl("health")];
  expect(document.querySelector('[aria-label$="投保狀態"]')).toBeNull();
  expect(buttons.every((button) => button.disabled)).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => resolve(Response.json({ error: "保險版本已變更，請重新整理。" }, { status: 409 })));
  expect(buttons.every((button) => !button.disabled)).toBe(true);
  expect(document.body.textContent).toContain("保險版本已變更，請重新整理。");
  expect(bracketControl("health").textContent).toContain("不在本公司投保");
  expect(onClose).not.toHaveBeenCalled();
});

it.each(["labor", "health"] as const)("%s 從不投保選回指定級距即重新投保，月薪變更不覆蓋手選級距", async (scheme) => {
  tables = [rateTable("labor"), rateTable("health")].map((table) => ({ ...table, brackets: [...table.brackets.map((bracket) => ({ ...bracket, upperSalary: 50000 })), { level: 2, lowerSalary: 50001, upperSalary: null, insuredAmount: 52800, employeeAmountMinor: 12000 }] }));
  await mount({ existing: true, insuranceVersions: [version("labor", scheme === "labor" ? "withdrawn" : "enrolled"), version("health", scheme === "health" ? "withdrawn" : "enrolled")], defaultDependentCount: 2 });
  expect(bracketControl(scheme).textContent).toContain("不在本公司投保");
  await selectBracket(scheme, "第 2 級");
  await input("實際月薪（元）", "40000");
  expect(bracketControl(scheme).textContent).toContain("第 2 級");
  await input("新版本生效日", "2026-02-01");
  await submit();
  expect(saves[0]?.versions.find((item) => item.scheme === scheme)).toMatchObject({ status: "enrolled", insuredAmountMinor: 5280000, dependentCount: scheme === "health" ? 2 : 0 });
});

it("變更月薪不會把不投保的險別自動選回級距", async () => {
  await mount();
  await setStatus("health", false);
  await input("實際月薪（元）", "60000");
  expect(bracketControl("health").textContent).toContain("不在本公司投保");
  expect(document.body.textContent).not.toContain("健保眷屬人數（0～3）");
  await submit();
  expect(saves[0]?.versions.find((item) => item.scheme === "health")).toMatchObject({ status: "withdrawn", insuredAmountMinor: 0, dependentCount: 0 });
});

it("已撤回的混合狀態版本可沿用原日期建立修正版", async () => {
  await mount({ existing: true, insuranceVersions: [version("labor", "enrolled", { voidedAt: "2026-02-01" }), version("health", "withdrawn", { voidedAt: "2026-02-01" })] });
  await submit();
  expect(saves).toHaveLength(1);
  expect(saves[0]?.versions).toEqual(expect.arrayContaining([expect.objectContaining({ scheme: "health", status: "withdrawn", validFrom: "2026-01-01" })]));
});
