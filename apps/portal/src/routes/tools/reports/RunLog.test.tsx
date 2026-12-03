// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ runs: [] as { id: string; kind: string; startDate: string; endDate: string; createdAt: string; scopeNames: string[]; actorEmail: string }[] }));
vi.mock("../../../shell/usePageTitle.js", () => ({ usePageTitle: () => undefined }));
vi.mock("../api.js", () => ({ useReportRuns: () => ({ data: { runs: mocks.runs }, isPending: false, error: null }) }));
vi.mock("./ReportsLayout.js", () => ({ useReportTabs: () => ({ runKinds: ["cyberbiz-shop"] }) }));

import { RunLog } from "./RunLog.js";

let root: Root;
let host: HTMLDivElement;
const ranges = () => [...host.querySelectorAll('td[data-label="區間"]')].map((cell) => cell.textContent);

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  mocks.runs = [
    ["2026-07-01", "2026-07-15"], ["2026-07-16", "2026-07-31"],
    ["2026-07-01", "2026-07-31"], ["2026-07-01", "2026-08-31"],
    ["2028-02-16", "2028-02-29"],
  ].map(([startDate, endDate], index) => ({ id: String(index), kind: "cyberbiz-shop", startDate: startDate!, endDate: endDate!,
    createdAt: "2026-08-01 10:00:00", scopeNames: ["官網"], actorEmail: "report@example.com" }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

async function mount() {
  await act(async () => root.render(<RunLog />));
}

describe("官網上傳執行紀錄的期間", () => {
  it("上下半月與閏年單期顯示完整日期，完整月份範圍仍縮寫", async () => {
    await mount();
    expect(ranges()).toEqual(["2026-07-01 ~ 2026-07-15", "2026-07-16 ~ 2026-07-31", "2026-07", "2026-07 ~ 2026-08", "2028-02-16 ~ 2028-02-29"]);
  });

  it("完整日期可搜尋到對應半月，不會混入另一半月", async () => {
    await mount();
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2026-07-16");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(ranges()).toEqual(["2026-07-16 ~ 2026-07-31"]);
  });
});
