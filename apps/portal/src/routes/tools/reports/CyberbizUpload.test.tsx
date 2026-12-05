// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  permissions: new Set<string>(),
  parse: vi.fn(),
  mutate: vi.fn(),
  toast: vi.fn(),
  pending: false,
  scopeKind: "",
  latestRequestId: null as string | null,
  job: null as any,
  statusRequestId: null as string | null,
  scopes: [{ id: "store-a", name: "甲店" }, { id: "store-b", name: "乙店" }],
}));
vi.mock("../../../auth/session.js", () => ({ useSession: () => ({ permissions: mocks.permissions }) }));
vi.mock("../../../shell/Toast.js", () => ({ useToast: () => ({ show: mocks.toast }) }));
vi.mock("../../../shell/usePageTitle.js", () => ({ usePageTitle: () => undefined }));
vi.mock("../api.js", () => ({
  useCyberbizUploadScopes: (kind: string) => {
    mocks.scopeKind = kind;
    return { isPending: false, error: null, data: { scopes: mocks.scopes, configured: true, latestRequestId: mocks.latestRequestId } };
  },
  useCyberbizUploadStatus: (_kind: string, requestId: string | null) => {
    mocks.statusRequestId = requestId;
    return { data: mocks.job, error: null };
  },
  useImportCyberbizUpload: () => ({ isPending: mocks.pending, error: null, mutate: mocks.mutate, reset: vi.fn() }),
}));
vi.mock("./cyberbiz-upload-parser.js", () => ({ parseCyberbizUpload: mocks.parse }));
vi.mock("./MoPlusUpload.js", () => ({ MoPlusUpload: () => <div>Mo+ 表單</div> }));
vi.mock("../ShopeeSales.js", () => ({ ShopeeSales: () => <div>蝦皮表單</div> }));

import { UploadReports } from "./UploadReports.js";
import { useReportTabs } from "./ReportsLayout.js";

let root: Root;
let host: HTMLDivElement;
const parsed = {
  sheet: { cells: [["A1", "報表內容"]], maxRow: 3 },
  preview: { kind: "payout", coverageStart: "2026-07-01", coverageEnd: "2026-07-31", rows: [{ businessDate: "2026-07-02", payoutAmount: 300 }], total: 300 },
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.permissions = new Set(["tools:payout:run", "tools:cyberbiz-sales:run"]);
  mocks.pending = false;
  mocks.latestRequestId = null;
  mocks.job = null;
  mocks.scopes = [{ id: "store-a", name: "甲店" }, { id: "store-b", name: "乙店" }];
  mocks.parse.mockReset().mockResolvedValue(parsed);
  mocks.mutate.mockReset();
  mocks.toast.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

async function mount() {
  await act(async () => root.render(<MemoryRouter><UploadReports /></MemoryRouter>));
}
async function chooseFile(name = "payout.xlsx") {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["data"], name)] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}
async function submit() {
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}
async function chooseOption(buttonText: string, optionText: string) {
  const button = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes(buttonText))!;
  await act(async () => button.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.includes(optionText))!;
  await act(async () => option.click());
}

function Tabs() {
  const { tabs } = useReportTabs();
  return <div>{tabs.map((tab) => <span key={tab.to}>{tab.label}</span>)}</div>;
}

describe("上傳報表頁的 CYBERBIZ 入口", () => {
  it("有出金執行權限即可在原上傳頁與分頁找到 CYBERBIZ", async () => {
    mocks.permissions = new Set(["tools:payout:run"]);
    await mount();
    expect(host.textContent).toContain("上傳報表");
    expect(host.textContent).toContain("CYBERBIZ 報表");
    expect(mocks.scopeKind).toBe("payout");
    await act(async () => root.render(<Tabs />));
    expect(host.textContent).toContain("上傳報表");
  });

  it("僅有銷售權限時不查出金資料，沒有執行權限時不顯示上傳表單", async () => {
    mocks.permissions = new Set(["tools:cyberbiz-sales:run"]);
    await mount();
    expect(mocks.scopeKind).toBe("sales");
    expect(host.textContent).toContain("商品銷售總表");
    mocks.permissions = new Set();
    await mount();
    expect(host.textContent).toContain("沒有任何上傳報表的執行權限");
    expect(host.querySelector('input[type="file"]')).toBeNull();
  });

  it("只有官網權限也能上傳、預覽半月銷售與撥款，不誤稱半月只能存 Drive", async () => {
    mocks.permissions = new Set(["tools:shop-report:run"]);
    mocks.scopes = [{ id: "cyberbiz:channel:shop", name: "官網" }];
    mocks.parse.mockResolvedValueOnce({ sheet: { cells: [], maxRow: 0 }, preview: {
      kind: "shop", coverageStart: "2026-07-01", coverageEnd: "2026-07-15", revenueAmount: 1000, settlementAmount: 900,
      items: [{ sku: "SOAP", productName: "香皂", quantity: 2, salesAmount: 1000 }], dailyPayouts: [{ businessDate: "2026-07-02", payoutAmount: 900 }],
    } });
    await mount();
    expect(mocks.scopeKind).toBe("shop");
    expect(host.textContent).toContain("不會確認 CYBERBIZ 帳款");
    await chooseFile("shop.xlsx");
    await submit();
    expect(mocks.parse).toHaveBeenCalledWith(expect.objectContaining({ name: "shop.xlsx" }), "shop");
    expect(host.textContent).toContain("半月撥款金額");
    expect(host.textContent).toContain("NT$900");
    expect(host.textContent).toContain("同一期");
    expect(host.textContent).not.toContain("只會上傳 Drive，不會變更平台報表");
    await submit();
    expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ scopeId: "cyberbiz:channel:shop", start: "2026-07-01", end: "2026-07-15" }), expect.any(Object));
    await act(async () => root.render(<Tabs />));
    expect(host.textContent).toContain("上傳報表");
  });

  it("先解析預覽；確認才送原始檔排隊，不提前宣稱已匯入",  async () => {
    mocks.mutate.mockImplementation((_input, options) => options.onSuccess({ requestId: "cf-upload-test" }));
    await mount();
    await chooseFile();
    await submit();
    expect(mocks.parse).toHaveBeenCalledWith(expect.objectContaining({ name: "payout.xlsx" }), "payout");
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(host.textContent).toContain("確認匯入");
    expect(host.textContent).toContain("NT$300");
    await submit();
    expect(mocks.mutate).toHaveBeenCalledWith({ scopeId: "store-a", file: expect.objectContaining({ name: "payout.xlsx" }), start: "2026-07-01", end: "2026-07-31" }, expect.any(Object));
    expect(mocks.statusRequestId).toBe("cf-upload-test");
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("背景處理"));
    expect(host.textContent).not.toContain("已匯入 1 筆");
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });

  it("重開頁後恢復工作狀態、Drive 連結與未對應 SKU", async () => {
    mocks.latestRequestId = "cf-upload-previous";
    mocks.job = { runs: [{ status: "completed", conclusion: "failure", error: "仍有未對應 SKU" }], steps: [{ name: "公式驗算", status: "completed", conclusion: "success" }], result: { stores: [{ sheetUrl: "https://drive.google.com/file/d/result/view", skippedSkus: ["UNKNOWN"] }] } };
    await mount();
    expect(mocks.statusRequestId).toBe("cf-upload-previous");
    expect(host.textContent).toContain("仍有未對應 SKU");
    expect(host.textContent).toContain("公式驗算");
    expect(host.textContent).toContain("UNKNOWN");
    expect(host.querySelector('a[href="https://drive.google.com/file/d/result/view"]')).not.toBeNull();
  });

  it("自訂區間只存 Drive 的提醒會在確認前顯示", async () => {
    mocks.parse.mockResolvedValueOnce({ ...parsed, preview: { ...parsed.preview, coverageStart: "2026-07-02" } });
    await mount();
    await chooseFile();
    await submit();
    expect(host.textContent).toContain("只會上傳 Drive，不會變更平台報表");
  });

  it("更換檔案、店別或報表類型都作廢舊預覽", async () => {
    await mount();
    await chooseFile();
    await submit();
    await chooseFile("replacement.xlsx");
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
    await submit();
    await chooseOption("甲店", "乙店");
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
    await submit();
    await chooseOption("出金表", "商品銷售總表");
    expect(mocks.scopeKind).toBe("sales");
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("背景更新移除原店別時作廢預覽，不自動改匯入另一家店", async () => {
    await mount();
    await chooseFile();
    await submit();
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("確認匯入");
    mocks.scopes = [{ id: "store-b", name: "乙店" }];
    await mount();
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await submit();
    expect(mocks.mutate).not.toHaveBeenCalled();
    mocks.scopes = [{ id: "store-a", name: "甲店" }, { id: "store-b", name: "乙店" }];
    await mount();
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
  });

  it("解析錯誤不保留可確認狀態，匯入處理中會停用表單", async () => {
    mocks.parse.mockRejectedValueOnce(new Error("商品銷售報表必須是單一完整月份"));
    await mount();
    await chooseFile();
    await submit();
    expect(host.textContent).toContain("單一完整月份");
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe("解析並預覽");
    mocks.pending = true;
    await mount();
    expect(host.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });
});
