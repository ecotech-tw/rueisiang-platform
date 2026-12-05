import { parseDbDate } from "@rueisiang/db/db-timestamp";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Dialog, DropdownSelect, EmptyState, Field, FilterToolbar, FormHint, Page, PageHeader, Panel, StatusBadge, TextField } from "../../ui/index.js";
import { useHrQuery, type AttendanceCalendarDay, type AttendanceCalendarEmployee, type AttendanceCalendarOvertime, type AttendanceCalendarResponse, type AttendanceEvent, type FormRequestStatus } from "./api.js";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const STATUS_LABEL: Record<FormRequestStatus, string> = { draft: "草稿", pending: "待審核", approved: "已核准", rejected: "已駁回", cancelled: "已取消" };
const SOURCE_LABEL: Record<string, string> = { portal: "本人打卡", manual: "手動補登", rfid: "RFID", line: "LINE" };
const CLOCK_TONE = "rounded-[6px] bg-info/10 px-1.5 py-1 text-info";
const OVERTIME_TONE = "rounded-[6px] bg-warn/10 px-1.5 py-1 text-ink";

function taipeiMonth() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" }).format(new Date());
}
export function moveAttendanceMonth(period: string, delta: number) {
  const [year, month] = period.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month! - 1 + delta, 1));
  return next.toISOString().slice(0, 7);
}
function taipeiDate(value: string) {
  const date = parseDbDate(value);
  return date ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : "";
}
function time(value: string, date: string) {
  const parsed = parseDbDate(value);
  if (!parsed) return "時間格式異常";
  const localDate = taipeiDate(value);
  const followingDate = new Date(`${date}T00:00:00Z`);
  followingDate.setUTCDate(followingDate.getUTCDate() + 1);
  const prefix = localDate === date ? "" : localDate === followingDate.toISOString().slice(0, 10) ? `${localDate.slice(5).replace("-", "/")}（翌日）` : `${localDate.slice(5).replace("-", "/")} `;
  return prefix + parsed.toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, hour: "2-digit", minute: "2-digit" });
}
export function attendanceClockRanges(events: AttendanceEvent[], date: string): string[] {
  const ranges: string[] = [];
  let start: AttendanceEvent | null = null;
  for (const event of events) {
    if (event.eventKind === "clock_in") {
      if (start) ranges.push(`${time(start.occurredAt, date)}–未打下班卡`);
      start = event;
    } else if (event.eventKind === "clock_out") {
      ranges.push(`${start ? time(start.occurredAt, date) : "缺上班卡"}–${time(event.occurredAt, date)}`);
      start = null;
    }
  }
  if (start) ranges.push(`${time(start.occurredAt, date)}–未打下班卡`);
  return ranges;
}
function overtimeLabel(request: AttendanceCalendarOvertime, date: string) {
  return `${time(request.requestedStart, date)}–${time(request.requestedEnd, date)}`;
}
function visibleOvertime(day: AttendanceCalendarDay, showInactive: boolean) {
  return day.overtime.filter((request) => showInactive || request.status === "pending" || request.status === "approved");
}

export function AttendanceDaySummary({ day, showClock, showOvertime, showInactive }: { day: AttendanceCalendarDay; showClock: boolean; showOvertime: boolean; showInactive: boolean }) {
  const ranges = showClock ? attendanceClockRanges(day.attendanceEvents, day.date) : [];
  const overtime = showOvertime ? visibleOvertime(day, showInactive) : [];
  return <span className="grid gap-1 text-[12px] leading-relaxed tabular-nums">
    {ranges.map((range, index) => <span key={index} className={CLOCK_TONE}>打卡 {range}</span>)}
    {showClock && !ranges.length && day.events.length > 0 ? <span className={CLOCK_TONE}>前日班次下班 {time(day.events[0]!.occurredAt, day.date)}</span> : null}
    {overtime.slice(0, 2).map((request) => <span key={request.id} className={OVERTIME_TONE}>加班 {overtimeLabel(request, day.date)}<span className="block font-medium">{STATUS_LABEL[request.status]}</span></span>)}
    {overtime.length > 2 ? <span className="text-muted">另有 {overtime.length - 2} 筆加班</span> : null}
    {!ranges.length && !(showClock && day.events.length) && !overtime.length ? <span className="text-muted">無顯示紀錄</span> : null}
  </span>;
}

export function AttendanceDayDetail({ day }: { day: AttendanceCalendarDay }) {
  // 跨日下班卡既可在當日看到，也可在所屬班次的日期查到；依 ID 合併避免重複列出。
  const events = [...new Map([...day.events, ...day.attendanceEvents].map((event) => [event.id, event])).values()]
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  return <div className="grid gap-5">
    <section aria-label="打卡紀錄" className="grid gap-2">
      <h3 className="m-0 text-[15px]">打卡紀錄</h3>
      <p className="m-0 text-[12px] text-muted">每日首末筆判定上下班；中間刷卡保留為明細。跨日依已發布班表歸屬。</p>
      {events.length ? events.map((event) => <div key={event.id} className="grid gap-1 border-b border-soft-line py-2 last:border-0">
        <div className="flex flex-wrap justify-between gap-2 text-[14px]"><strong className="tabular-nums">{time(event.occurredAt, day.date)}</strong><span>{event.eventKind === "clock_in" ? "上班" : event.eventKind === "clock_out" ? "下班" : "中間刷卡"}</span></div>
        <span className="text-[12px] text-muted">{event.sourceKind ? SOURCE_LABEL[event.sourceKind] ?? event.sourceKind : "未知來源"} · {event.locationName ?? "未指定位置"}</span>
        {event.manualReason ? <p className="m-0 text-[12px] whitespace-pre-wrap">補登原因：{event.manualReason}</p> : null}
      </div>) : <p className="m-0 text-[13px] text-muted">當日沒有打卡紀錄。</p>}
    </section>
    <section aria-label="加班申請" className="grid gap-2">
      <h3 className="m-0 text-[15px]">加班申請</h3>
      {day.overtime.length ? day.overtime.map((request) => <div key={request.id} className="grid gap-2 rounded-[10px] bg-warn/7 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-[13px] tabular-nums">{overtimeLabel(request, day.date)}</strong><StatusBadge tone={request.status === "approved" ? "success" : request.status === "pending" ? "warning" : request.status === "rejected" ? "danger" : "neutral"}>{STATUS_LABEL[request.status]}</StatusBadge></div>
        <p className="m-0 text-[12px] whitespace-pre-wrap">原因：{request.reason || "未填寫"}</p>
        <p className="m-0 text-[12px] text-muted">{request.settlementKind === "pay" ? "申請加班費" : "申請補休"}</p>
        {request.actualStart && request.actualEnd ? <p className="m-0 text-[12px] tabular-nums">核定時段：{time(request.actualStart, day.date)}–{time(request.actualEnd, day.date)}</p> : null}
        {request.reviewedAt ? <p className="m-0 text-[12px] text-muted">審核時間：{taipeiDate(request.reviewedAt)} {time(request.reviewedAt, taipeiDate(request.reviewedAt))}</p> : null}
        {request.decisionReason ? <p className="m-0 text-[12px] whitespace-pre-wrap">審核／取消說明：{request.decisionReason}</p> : null}
      </div>) : <p className="m-0 text-[13px] text-muted">當日沒有加班申請。</p>}
    </section>
    <p className="m-0 text-[12px] text-muted">打卡起訖不等於扣除休息後工時；加班申請不等於實際或計薪時數。</p>
  </div>;
}

export function HrAttendanceCalendar({ actions }: { actions: ReactNode }) {
  const [employeeUserId, setEmployeeUserId] = useState("");
  const [period, setPeriod] = useState(taipeiMonth);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [showClock, setShowClock] = useState(true);
  const [showOvertime, setShowOvertime] = useState(true);
  const [showInactive, setShowInactive] = useState(false);
  const [wide, setWide] = useState(false);
  const dayButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeDay = () => { setSelectedDate(null); dayButtonRef.current?.focus(); };
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1280px)");
    const update = () => setWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const employees = useHrQuery<{ employees: AttendanceCalendarEmployee[] }>("/attendance-calendar/employees", true, { keepPreviousData: false });
  const [year, month] = period.split("-").map(Number);
  const calendar = useHrQuery<AttendanceCalendarResponse>(`/attendance-calendar?employeeUserId=${encodeURIComponent(employeeUserId)}&year=${year}&month=${month}`, Boolean(employeeUserId), { keepPreviousData: false });
  const changePeriod = (next: string) => { setPeriod(next); setSelectedDate(null); };
  const days = calendar.data?.days ?? [];
  const selected = days.find((day) => day.date === selectedDate);
  const offset = days[0]?.weekday ?? 0;
  const filters = { showClock, showOvertime, showInactive };
  const detailTitle = selected ? `${selected.date}（${WEEKDAYS[selected.weekday]}）出勤明細` : "當日明細";

  return <Page layout="fills">
    <PageHeader title="出勤紀錄" description="以員工月曆並列打卡與加班申請；所有時間均為台北時間。" actions={actions} />
    <Panel grows>
      <FilterToolbar>
        <Field as="div" label="員工" className="min-w-[240px] max-[760px]:w-full">
          <DropdownSelect aria-label="員工" searchable value={employeeUserId} placeholder="搜尋姓名或員工編號" disabled={employees.isPending || Boolean(employees.error)} options={(employees.data?.employees ?? []).map((employee) => ({ value: employee.userId, label: `${employee.employeeNumber} ${employee.name}` }))} onChange={(event) => { setEmployeeUserId(event.target.value); setSelectedDate(null); }} />
        </Field>
        <div className="flex min-w-0 items-end gap-1 max-[760px]:w-full">
          <Button variant="icon" icon="chevronLeft" aria-label="上一個月" disabled={period <= "1900-01"} onClick={() => changePeriod(moveAttendanceMonth(period, -1))} />
          <TextField className="min-w-0 flex-1" label="月份" aria-label="月份" type="month" min="1900-01" max="2100-12" value={period} onChange={(event) => { if (/^\d{4}-\d{2}$/.test(event.target.value) && event.target.value >= "1900-01" && event.target.value <= "2100-12") changePeriod(event.target.value); }} />
          <Button variant="icon" icon="chevronRight" aria-label="下一個月" disabled={period >= "2100-12"} onClick={() => changePeriod(moveAttendanceMonth(period, 1))} />
          <Button variant="secondary" onClick={() => changePeriod(taipeiMonth())}>本月</Button>
        </div>
      </FilterToolbar>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-soft-line py-3 text-[13px]">
        <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" checked={showClock} onChange={(event) => setShowClock(event.target.checked)} />顯示打卡</label>
        <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" checked={showOvertime} onChange={(event) => setShowOvertime(event.target.checked)} />顯示加班申請</label>
        <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />包含草稿、駁回與取消</label>
        <span className="text-[12px] text-muted">台北時間 · 點選日期查看完整明細（含所有申請狀態）</span>
      </div>
      {employees.error ? <Alert tone="danger">{employees.error.message}<Button variant="link" onClick={() => void employees.refetch()}>重試名單</Button></Alert> : employees.isPending ? <FormHint>載入員工名單中…</FormHint> : !employees.data?.employees.length ? <EmptyState>沒有可查詢的員工。</EmptyState> : null}
      {!employeeUserId ? <EmptyState>請選擇一位員工，查看整個月份的打卡與加班申請。</EmptyState>
        : calendar.isPending ? <div role="status" className="py-8 text-center text-muted">載入 {period} 出勤月曆中…</div>
        : calendar.error ? <Alert tone="danger">{calendar.error.message}<Button variant="link" onClick={() => void calendar.refetch()}>重新載入</Button></Alert>
        : <div className={`min-h-0 flex-1 overflow-auto pt-4 ${selected && wide ? "grid grid-cols-[minmax(0,1fr)_320px] items-start gap-4" : ""}`}>
          <section aria-label={`${calendar.data?.employee.name ?? ""} ${period} 出勤月曆`}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><strong>{calendar.data?.employee.employeeNumber} {calendar.data?.employee.name}</strong><span className="text-[12px] text-muted" role="status">{calendar.isFetching ? "更新中…" : `${period} · ${days.filter((day) => day.events.length).length} 天有打卡`}</span></div>
            {!days.some((day) => day.events.length || day.overtime.length) ? <p className="text-[13px] text-muted">這個月沒有打卡或加班申請。</p> : null}
            {!showClock && !showOvertime ? <FormHint>目前已隱藏兩類紀錄；仍可點選日期查看完整明細。</FormHint> : null}
            <div className="mb-2 grid grid-cols-7 text-center text-[12px] text-muted max-[760px]:hidden" aria-hidden="true">{WEEKDAYS.map((day) => <span key={day}>{day}</span>)}</div>
            <div className="grid grid-cols-7 gap-1.5 max-[760px]:grid-cols-1">
              {Array.from({ length: offset }, (_, index) => <span key={`offset-${index}`} className="max-[760px]:hidden" aria-hidden="true" />)}
              {days.map((day) => <button key={day.date} type="button" aria-label={`${day.date} 星期${WEEKDAYS[day.weekday]}，查看出勤明細`} aria-pressed={selectedDate === day.date} aria-current={day.date === calendar.data?.today ? "date" : undefined}
                className={`grid min-h-[130px] min-w-0 cursor-pointer content-start gap-2 rounded-[14px] border p-2 text-left transition-[background-color,border-color] duration-150 ease-out motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand max-[760px]:min-h-0 max-[760px]:grid-cols-[68px_minmax(0,1fr)] ${selectedDate === day.date ? "border-brand bg-brand-soft" : "border-soft-line bg-paper hover:bg-brand/4 active:bg-brand/8"}`}
                onClick={(event) => { dayButtonRef.current = event.currentTarget; setSelectedDate(day.date); }}>
                <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold tabular-nums"><span className="max-[760px]:hidden">{Number(day.date.slice(-2))}</span><span className="min-[760px]:hidden">{day.date.slice(5).replace("-", "/")}（{WEEKDAYS[day.weekday]}）</span>{day.dayType === "holiday" ? <span className="text-[11px] font-normal text-muted">國定假日</span> : null}{day.date === calendar.data?.today ? <span className="text-[11px] text-brand-dark">今天</span> : null}</span>
                <AttendanceDaySummary day={day} {...filters} />
              </button>)}
            </div>
          </section>
          {selected && wide ? <aside aria-label={detailTitle} className="sticky top-0 grid gap-3 rounded-[14px] bg-canvas p-4 [box-shadow:var(--shadow-panel)]"><div className="flex items-center justify-between gap-2"><h2 className="m-0 text-[15px]">{detailTitle}</h2><Button variant="icon" icon="close" aria-label="關閉當日明細" onClick={closeDay} /></div><AttendanceDayDetail day={selected} /></aside> : null}
        </div>}
    </Panel>
    {selected && !wide ? <Dialog manageFocus title={detailTitle} onClose={closeDay}><AttendanceDayDetail day={selected} /></Dialog> : null}
  </Page>;
}
