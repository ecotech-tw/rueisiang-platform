// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, type ChangeEventHandler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttendanceDayDetail, AttendanceDaySummary, attendanceClockRanges, moveAttendanceMonth } from "./AttendanceCalendar.js";
import { HrAttendanceRecords } from "./AttendanceRecords.js";
import type { AttendanceCalendarDay, AttendanceCalendarOvertime, AttendanceCalendarResponse } from "./api.js";

const session = vi.hoisted(() => ({ allowed: true }));
vi.mock("../../auth/session.js", () => ({ useSession: () => ({ user: { isHrAdministrator: session.allowed }, permissions: new Set(session.allowed ? ["hr:office:read"] : []) }) }));
vi.mock("../../shell/usePageTitle.js", () => ({ usePageTitle: vi.fn() }));
vi.mock("../../ui/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../ui/index.js")>();
  return { ...original, DropdownSelect: ({ options, value, onChange, disabled }: { options: Array<{ value: string; label: string }>; value: string; onChange: ChangeEventHandler<HTMLSelectElement>; disabled: boolean }) => <select aria-label="員工" value={value} onChange={onChange} disabled={disabled}><option value="">選擇員工</option>{options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select> };
});

const overtime = (id: string, status: AttendanceCalendarOvertime["status"]): AttendanceCalendarOvertime => ({ id, status, requestedStart: "2026-07-15 10:00:00", requestedEnd: "2026-07-15 11:00:00", actualStart: null, actualEnd: null, reason: "盤點", settlementKind: "pay", reviewedAt: null, decisionReason: "" });
const day: AttendanceCalendarDay = {
  date: "2026-07-15", weekday: 3, dayType: "weekday",
  events: [{ id: "in", eventKind: "clock_in", occurredAt: "2026-07-15 01:02:00", locationName: "台北店", sourceKind: "manual", manualReason: "補登原因", distanceMeters: null }, { id: "out", eventKind: "clock_out", occurredAt: "2026-07-15 11:12:00", locationName: "台北店", distanceMeters: null }],
  attendanceEvents: [], overtime: [overtime("approved", "approved"), overtime("pending", "pending"), overtime("rejected", "rejected"), overtime("cancelled", "cancelled")],
};
day.attendanceEvents = day.events;
function calendar(employee = "a", period = "2026-07"): AttendanceCalendarResponse {
  const [year, month] = period.split("-").map(Number);
  const events = day.events.map((event) => ({ ...event, occurredAt: event.occurredAt.replace("2026-07", period) }));
  return { employee: { userId: employee, employeeNumber: employee, name: employee === "a" ? "王小明" : "李小華" }, year: year!, month: month!, today: `${period}-15`, days: [{ ...day, date: `${period}-15`, events, attendanceEvents: events, overtime: day.overtime.map((request) => ({ ...request, requestedStart: request.requestedStart.replace("2026-07", period), requestedEnd: request.requestedEnd.replace("2026-07", period) })) }] };
}
let client: QueryClient;
let root: Root | undefined;
let container: HTMLDivElement;
let calls: string[];
let gate: Promise<void> | undefined;
let release: (() => void) | undefined;
let failCalendar: boolean;
let listGate: Promise<void> | undefined;
let releaseList: (() => void) | undefined;
let failList: boolean;
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function selectEmployee(value: string) {
  await act(async () => {
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="員工"]')!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function mount() {
  root = createRoot(container);
  await act(async () => root!.render(<QueryClientProvider client={client}><HrAttendanceRecords /></QueryClientProvider>));
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  notifyManager.setScheduler(queueMicrotask);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  session.allowed = true;
  calls = []; gate = undefined; release = undefined; failCalendar = false;
  listGate = undefined; releaseList = undefined; failList = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  container = document.createElement("div"); document.body.append(container);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost"); calls.push(url.pathname + url.search);
    if (url.pathname.endsWith("/attendance-events")) {
      if (listGate) await listGate;
      if (failList) return Response.json({ error: "列表讀取失敗" }, { status: 500 });
      return Response.json({ events: [], total: 0, page: 1, pageSize: 25 });
    }
    if (url.pathname.endsWith("/attendance-calendar/employees")) return Response.json({ employees: [{ userId: "a", employeeNumber: "E1", name: "王小明" }, { userId: "b", employeeNumber: "E2", name: "李小華" }] });
    if (gate) await gate;
    if (failCalendar) return Response.json({ error: "月曆讀取失敗" }, { status: 500 });
    return Response.json(calendar(url.searchParams.get("employeeUserId")!, `${url.searchParams.get("year")}-${url.searchParams.get("month")!.padStart(2, "0")}`));
  });
});
afterEach(async () => {
  if (root) await act(async () => { release?.(); releaseList?.(); root!.unmount(); });
  root = undefined; client.clear(); container.remove(); vi.unstubAllGlobals(); notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

describe("出勤月曆顯示", () => {
  it("月份切換支援跨年與閏年，不以當天日期溢位計算", () => {
    expect(moveAttendanceMonth("2026-01", -1)).toBe("2025-12");
    expect(moveAttendanceMonth("2026-12", 1)).toBe("2027-01");
    expect(moveAttendanceMonth("2024-03", -1)).toBe("2024-02");
  });
  it("台北時段、漏卡及跨日標籤不靠首末時間猜一段", () => {
    expect(attendanceClockRanges(day.events, day.date)).toEqual(["09:02–19:12"]);
    expect(attendanceClockRanges(day.events.slice(0, 1), day.date)).toEqual(["09:02–未打下班卡"]);
    expect(attendanceClockRanges([day.events[1]!], day.date)).toEqual(["缺上班卡–19:12"]);
    expect(attendanceClockRanges([day.events[0]!, { ...day.events[1]!, occurredAt: "2026-07-15 18:00:00" }], day.date)[0]).toContain("07/16（翌日）02:00");
  });
  it("同日並列打卡與加班，狀態有文字；預設不顯示駁回取消，更多筆數可見", () => {
    const markup = renderToStaticMarkup(<AttendanceDaySummary day={day} showClock showOvertime showInactive={false} />);
    expect(markup).toContain("打卡 09:02–19:12");
    expect(markup).toContain("加班 18:00–19:00");
    expect(markup).toContain("待審核"); expect(markup).toContain("已核准");
    expect(markup).not.toContain("已駁回"); expect(markup).not.toContain("已取消");
    expect(renderToStaticMarkup(<AttendanceDaySummary day={day} showClock showOvertime showInactive />)).toContain("另有 2 筆加班");
    expect(renderToStaticMarkup(<AttendanceDaySummary day={day} showClock={false} showOvertime={false} showInactive />)).toContain("無顯示紀錄");
  });
  it("詳情完整顯示所有申請、核定時段與補登原因，不把申請當成計薪時數", () => {
    const markup = renderToStaticMarkup(<AttendanceDayDetail day={{ ...day, overtime: [{ ...overtime("reviewed", "approved"), actualStart: "2026-07-15 10:30:00", actualEnd: "2026-07-15 11:00:00", reviewedAt: "2026-07-16 01:00:00", decisionReason: "核准半小時" }, ...day.overtime] }} />);
    for (const expected of ["補登原因", "核定時段", "18:30", "核准半小時", "已駁回", "已取消", "不等於實際或計薪時數"]) expect(markup).toContain(expected);
    expect(renderToStaticMarkup(<AttendanceDayDetail day={{ ...day, events: [], attendanceEvents: [], overtime: [] }} />)).toContain("當日沒有打卡紀錄");
  });
});

describe("出勤月曆互動與查詢隔離", () => {
  it("工具列移除可見欄名並置中對齊，保留員工與月份的可存取名稱", async () => {
    await mount(); await click(button("月曆"));
    const toolbar = container.querySelector("form")!;
    expect(toolbar.querySelector("[data-field]")).toBeNull();
    expect(toolbar.querySelector('select[aria-label="員工"]')).not.toBeNull();
    const month = toolbar.querySelector<HTMLInputElement>('input[type="month"][aria-label="月份"]')!;
    expect(month).not.toBeNull();
    expect(month.parentElement?.classList.contains("items-center")).toBe(true);
    expect(month.parentElement?.classList.contains("items-end")).toBe(false);
    expect([...toolbar.querySelectorAll("label, span")].some((element) => element.textContent === "員工" || element.textContent === "月份")).toBe(false);
  });
  it("月曆不重複顯示員工與月份統計，星期列在日期捲動區內固定且有實色底", async () => {
    await mount(); await click(button("月曆")); await selectEmployee("a");
    const calendarSection = container.querySelector('section[aria-label$="出勤月曆"]')!;
    expect(calendarSection.textContent).not.toContain("王小明");
    expect(calendarSection.textContent).not.toContain("天有打卡");
    const weekdayHeader = calendarSection.querySelector<HTMLDivElement>('[aria-hidden="true"]')!;
    expect(weekdayHeader.textContent).toBe("日一二三四五六");
    for (const name of ["sticky", "top-0", "z-2", "bg-canvas", "max-[760px]:hidden"]) expect(weekdayHeader.classList.contains(name)).toBe(true);
    const scroller = weekdayHeader.closest(".overflow-auto")!;
    expect(scroller).not.toBeNull();
    expect(scroller.classList.contains("mt-4")).toBe(true);
    expect(scroller.classList.contains("pt-4")).toBe(false);
    await click(container.querySelector<HTMLButtonElement>('button[aria-label*="查看出勤明細"]')!);
    expect(weekdayHeader.closest(".overflow-auto")).not.toBeNull();
    expect(container.querySelector("aside")).not.toBeNull();
  });
  it.each(["pending", "error"] as const)("列表 %s 時仍能切換並載入月曆，不依賴列表成功", async (state) => {
    if (state === "pending") listGate = new Promise<void>((resolve) => { releaseList = resolve; });
    else failList = true;
    await mount();
    expect(button("列表").getAttribute("aria-pressed")).toBe("true");
    expect(button("月曆").disabled).toBe(false);
    expect(container.textContent).toContain(state === "pending" ? "載入出勤列表中" : "列表讀取失敗");
    if (state === "error") expect(button("重新載入列表")).toBeDefined();
    await click(button("月曆"));
    await selectEmployee("a");
    expect(container.textContent).toContain("打卡 09:02–19:12");
    expect(button("月曆").getAttribute("aria-pressed")).toBe("true");
  });
  it("列表失敗可直接重試並恢復，重試期間仍保留檢視切換", async () => {
    failList = true;
    await mount();
    expect(container.textContent).toContain("列表讀取失敗");
    failList = false;
    listGate = new Promise<void>((resolve) => { releaseList = resolve; });
    await click(button("重新載入列表"));
    expect(container.textContent).toContain("載入出勤列表中");
    expect(button("月曆").disabled).toBe(false);
    await act(async () => { releaseList!(); });
    expect(container.textContent).toContain("沒有符合條件的打卡紀錄");
    expect(container.textContent).not.toContain("列表讀取失敗");
    expect(calls.filter((url) => url.startsWith("/api/hr/attendance-events?"))).toHaveLength(2);
  });
  it("保留列表入口；選人以前不請求月曆，點日顯示明細，圖層可切換", async () => {
    await mount();
    expect(button("列表").getAttribute("aria-pressed")).toBe("true");
    await click(button("月曆"));
    expect(calls.filter((url) => url.startsWith("/api/hr/attendance-calendar?"))).toEqual([]);
    expect(container.textContent).toContain("請選擇一位員工");
    await selectEmployee("a");
    expect(container.textContent).toContain("打卡 09:02–19:12");
    await click(container.querySelector<HTMLButtonElement>('button[aria-label*="查看出勤明細"]')!);
    expect(container.querySelector("aside")?.textContent).toContain("補登原因");
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(checkbox);
    expect(container.querySelector('section[aria-label$="出勤月曆"]')?.textContent).not.toContain("打卡 09:02–19:12");
    await click(button("列表"));
    expect(container.textContent).toContain("沒有符合條件的打卡紀錄");
  });
  it.each(["employee", "month"])("換%s 時立即清掉舊月曆與明細，載入完成才顯示新資料", async (kind) => {
    await mount(); await click(button("月曆")); await selectEmployee("a");
    await click(container.querySelector<HTMLButtonElement>('button[aria-label*="查看出勤明細"]')!);
    gate = new Promise<void>((resolve) => { release = resolve; });
    if (kind === "employee") await selectEmployee("b");
    else await click(container.querySelector<HTMLButtonElement>('button[aria-label="下一個月"]')!);
    expect(container.querySelector("aside")).toBeNull();
    expect(container.textContent).not.toContain("打卡 09:02–19:12");
    expect(container.textContent).toContain("出勤月曆中");
    await act(async () => { release!(); });
    expect(container.textContent).toContain("打卡 09:02–19:12");
    if (kind === "employee") expect(container.textContent).toContain("李小華");
  });
  it("窄螢幕的日期明細可用 Escape 關閉，焦點回到日期按鈕", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    await mount(); await click(button("月曆")); await selectEmployee("a");
    const dateButton = container.querySelector<HTMLButtonElement>('button[aria-label*="查看出勤明細"]')!;
    dateButton.focus(); await click(dateButton);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("補登原因");
    expect(container.querySelector("aside")).toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(dateButton);
  });
  it("載入失敗可重試，不把失敗當作空月；無權限不發任何出勤請求", async () => {
    await mount(); await click(button("月曆")); failCalendar = true; await selectEmployee("a");
    expect(container.textContent).toContain("月曆讀取失敗");
    expect(container.textContent).not.toContain("這個月沒有打卡");
    failCalendar = false; await click(button("重新載入"));
    expect(container.textContent).toContain("打卡 09:02–19:12");
    await act(async () => root!.unmount()); root = undefined;
    calls = []; session.allowed = false; await mount();
    expect(container.textContent).toContain("僅限全平台 HR 管理者"); expect(calls).toEqual([]);
  });
});
