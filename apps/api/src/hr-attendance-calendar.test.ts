import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { createDatabase, syncSystemRoles } from "@rueisiang/db";
import { hrClockEvents, hrEmployments, hrEmploymentAttendanceSettings, hrOvertimeRequests, hrScheduleEntries, hrScheduleVersions, hrShiftTemplates, hrShiftVersions, scopes, userPermissionGrants, userRoleAssignments, users } from "@rueisiang/db/schema";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";

const SECRET = "attendance-calendar-test-secret-test-secret";
let d1: LocalD1;
let db: ReturnType<typeof createDatabase>;
let cookie: string;
interface CalendarResult {
  employee: { userId: string; name: string; employeeNumber: string };
  days: Array<{ date: string; weekday: number; events: Array<{ id: string; eventKind: string | null; occurredAt: string; sourceKind: string; manualReason: string }>; attendanceEvents: Array<{ id: string; eventKind: string | null }>; overtime: Array<{ id: string; status: string; reason: string; actualStart: string | null; actualEnd: string | null }> }>;
}
async function signIn(id: string) {
  cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id, email: `${id}@example.test`, name: id, pictureUrl: "" }), SECRET))}`;
}
function request(query = "?employeeUserId=employee&year=2026&month=7", auth = cookie) {
  return app.fetch(new Request(`https://test.local/api/hr/attendance-calendar${query}`, { headers: { Cookie: auth } }), { DB: d1, AUTH_SESSION_SECRET: SECRET, GOOGLE_OAUTH_CLIENT_ID: "test", GOOGLE_OAUTH_CLIENT_SECRET: "test" } as never);
}
async function calendar(query?: string) {
  const response = await request(query);
  expect(response.status, await response.clone().text()).toBe(200);
  return await response.json() as CalendarResult;
}
async function punch(id: string, occurredAt: string, eventKind: "clock_in" | "clock_out" = "clock_in", employeeUserId = "employee") {
  await db.insert(hrClockEvents).values({ id, employeeUserId, employmentId: employeeUserId === "employee" ? "employment" : "other-employment", idempotencyKey: id, occurredAt, eventKind, sourceKind: "manual", manualReason: "補登原因", locationNameSnapshot: "原辦公室" });
}
async function overtime(id: string, requestedStart: string, requestedEnd: string, status: "pending" | "approved" | "rejected" | "cancelled" | "draft" = "pending", employmentId = "employment") {
  await db.insert(hrOvertimeRequests).values({ id, employmentId, requestedStart, requestedEnd, status, settlementKind: "pay", reason: "盤點", createdBy: "admin" });
}
beforeEach(async () => {
  d1 = createTargetOnlyD1();
  db = createDatabase(d1 as never);
  await syncSystemRoles(db);
  await db.insert(users).values(["admin", "employee", "other"].map((id) => ({ id, email: `${id}@example.test`, displayName: id, status: "active" })));
  await db.insert(userRoleAssignments).values({ userId: "admin", roleId: "role-admin" });
  await db.insert(hrEmployments).values([
    { id: "employment", employeeUserId: "employee", employeeNumber: "E2", legalName: "王小明" },
    { id: "other-employment", employeeUserId: "other", employeeNumber: "E10", legalName: "其他員工" },
  ]);
  await signIn("admin");
});
afterEach(() => d1.sqlite.close());

describe("管理端員工出勤月曆", () => {
  it("同時載入整月打卡與加班，首末筆判定上下班，中間刷卡完整保留", async () => {
    await punch("in", "2026-07-15 01:02:00");
    await punch("middle", "2026-07-15 04:00:00", "clock_out");
    await punch("out", "2026-07-15 11:12:00", "clock_out");
    await overtime("approved", "2026-07-15 10:00:00", "2026-07-15 11:00:00", "approved");
    await overtime("pending", "2026-07-15 11:00:00", "2026-07-15 12:00:00");
    await punch("other-clock", "2026-07-15 01:00:00", "clock_in", "other");
    await overtime("other-request", "2026-07-15 10:00:00", "2026-07-15 11:00:00", "approved", "other-employment");
    const result = await calendar();
    expect(result.employee).toEqual({ userId: "employee", name: "王小明", employeeNumber: "E2" });
    expect(result.days).toHaveLength(31);
    expect(result.days.find((day) => day.date === "2026-07-15")).toMatchObject({
      events: [{ id: "in", eventKind: "clock_in", sourceKind: "manual", manualReason: "補登原因" }, { id: "middle", eventKind: null }, { id: "out", eventKind: "clock_out" }],
      attendanceEvents: [{ id: "in", eventKind: "clock_in" }, { id: "out", eventKind: "clock_out" }],
      overtime: [{ id: "approved", status: "approved" }, { id: "pending", status: "pending" }],
    });
    expect(JSON.stringify(result)).not.toContain("other-clock");
    expect(JSON.stringify(result)).not.toContain("other-request");
  });

  it("使用台北月界及半開區間：帶入上月跨午夜加班，但不帶入剛好於月初結束者", async () => {
    await punch("before", "2026-06-30 15:59:59");
    await punch("start", "2026-06-30 16:00:00");
    await punch("last", "2026-07-31 15:59:59");
    await punch("after", "2026-07-31 16:00:00");
    await overtime("cross-start", "2026-06-30 15:00:00", "2026-06-30 17:00:00");
    await overtime("ends-at-start", "2026-06-30 14:00:00", "2026-06-30 16:00:00", "rejected");
    await overtime("cross-end", "2026-07-31 15:00:00", "2026-07-31 17:00:00");
    await overtime("starts-at-end", "2026-07-31 16:00:00", "2026-07-31 18:00:00", "rejected");
    const result = await calendar();
    expect(result.days[0]?.events.map((event) => event.id)).toEqual(["start"]);
    expect(result.days[0]?.overtime.map((item) => item.id)).toEqual(["cross-start"]);
    expect(result.days.at(-1)?.events.map((event) => event.id)).toEqual(["last"]);
    expect(result.days.at(-1)?.overtime.map((item) => item.id)).toEqual(["cross-end"]);
    expect((await calendar("?employeeUserId=employee&year=2024&month=2")).days).toHaveLength(29);
  });

  it("跨日加班在兩個日期都出現，午夜結束不多佔隔日；漏卡不補時段，空日保留", async () => {
    await punch("incomplete", "2026-07-15 01:00:00");
    await overtime("overnight", "2026-07-15 15:00:00", "2026-07-15 17:00:00");
    await overtime("midnight", "2026-07-16 14:00:00", "2026-07-16 16:00:00");
    const result = await calendar();
    expect(result.days[14]?.attendanceEvents).toEqual([expect.objectContaining({ id: "incomplete", eventKind: "clock_in" })]);
    expect(result.days[14]?.overtime.map((item) => item.id)).toEqual(["overnight"]);
    expect(result.days[15]?.overtime.map((item) => item.id)).toEqual(["overnight", "midnight"]);
    expect(result.days[16]?.overtime).toEqual([]);
    expect(result.days[1]).toMatchObject({ events: [], attendanceEvents: [], overtime: [] });
  });

  it("封存與停用不丟歷史：名單每人一列、不洩漏個資或薪資欄位，回傳所有申請狀態", async () => {
    await db.update(hrEmployments).set({ archivedAt: "2026-08-01 00:00:00" }).where(eq(hrEmployments.id, "employment"));
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, "employee"));
    for (const [index, status] of (["draft", "pending", "approved", "rejected", "cancelled"] as const).entries()) {
      await overtime(status, `2026-07-15 ${String(index + 8).padStart(2, "0")}:00:00`, `2026-07-15 ${String(index + 9).padStart(2, "0")}:00:00`, status);
    }
    await punch("history", "2026-07-15 01:00:00");
    await db.insert(hrEmployments).values({ id: "old-employment", employeeUserId: "other", employeeNumber: "OLD", archivedAt: "2020-01-01 00:00:00" });
    const roster = await request("/employees");
    expect(await roster.json()).toEqual({ employees: [{ userId: "employee", employeeNumber: "E2", name: "王小明" }, { userId: "other", employeeNumber: "E10", name: "其他員工" }] });
    const result = await calendar();
    expect(result.days[14]?.overtime.map((item) => item.status)).toEqual(["draft", "pending", "approved", "rejected", "cancelled"]);
    expect(result.days[14]?.events).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("ratePpm");
  });

  it("月底跨日已發布班表帶入次月下班卡；不把隔日單筆下班卡當新班次", async () => {
    await db.insert(hrEmploymentAttendanceSettings).values({ employmentId: "employment", attendanceMode: "scheduled", monthlyRestDays: 8 });
    await db.insert(scopes).values({ id: "scope", name: "門市", normalizedName: "門市", scopeKind: "store", sourceType: "manual" });
    await db.insert(hrShiftTemplates).values({ id: "shift", code: "night", name: "晚班", createdBy: "admin" });
    await db.insert(hrShiftVersions).values({ id: "shift-version", shiftTemplateId: "shift", versionNumber: 1, dayType: "weekday", startSecond: 22 * 3600, endSecond: 2 * 3600, endDayOffset: 1, standardMinutes: 240, breakMinutes: 0, createdBy: "admin" });
    await db.insert(hrScheduleVersions).values({ id: "schedule", periodStart: "2026-07-01", periodEnd: "2026-08-01", versionNumber: 1, status: "published", submittedBy: "admin", approvedBy: "admin" });
    await db.insert(hrScheduleEntries).values({ id: "entry", scheduleVersionId: "schedule", employmentId: "employment", scopeId: "scope", shiftVersionId: "shift-version", workDate: "2026-07-31", startsAt: "2026-07-31 22:00:00", endsAt: "2026-08-01 02:00:00", standardMinutes: 240, breakMinutes: 0, createdBy: "admin" });
    await punch("night-in", "2026-07-31 14:00:00");
    await punch("night-out", "2026-07-31 18:00:00", "clock_out");
    expect((await calendar()).days.at(-1)?.attendanceEvents.map((event) => [event.id, event.eventKind])).toEqual([["night-in", "clock_in"], ["night-out", "clock_out"]]);
    const august = await calendar("?employeeUserId=employee&year=2026&month=8");
    expect(august.days[0]?.events.map((event) => [event.id, event.eventKind])).toEqual([["night-out", "clock_out"]]);
    expect(august.days[0]?.attendanceEvents).toEqual([]);

    await db.insert(hrScheduleVersions).values({ id: "august-schedule", periodStart: "2026-08-01", periodEnd: "2026-09-01", versionNumber: 1, status: "published", submittedBy: "admin", approvedBy: "admin" });
    await db.insert(hrScheduleEntries).values({ id: "august-entry", scheduleVersionId: "august-schedule", employmentId: "employment", scopeId: "scope", shiftVersionId: "shift-version", workDate: "2026-08-01", startsAt: "2026-08-01 22:00:00", endsAt: "2026-08-02 02:00:00", standardMinutes: 240, breakMinutes: 0, createdBy: "admin" });
    await punch("second-night-in", "2026-08-01 14:00:00");
    await punch("second-night-out", "2026-08-01 18:00:00", "clock_out");
    // 首筆是前晚下班、末筆是今晚開班，不能沿用整個自然日的首末類型。
    const secondNight = await calendar("?employeeUserId=employee&year=2026&month=8");
    expect(secondNight.days[0]?.attendanceEvents.map((event) => [event.id, event.eventKind])).toEqual([["second-night-in", "clock_in"], ["second-night-out", "clock_out"]]);
    await db.update(hrEmployments).set({ archivedAt: "2026-09-01 00:00:00" }).where(eq(hrEmployments.id, "employment"));
    const archived = await calendar("?employeeUserId=employee&year=2026&month=8");
    expect(archived.days[0]?.attendanceEvents.map((event) => event.id)).toEqual(["second-night-in", "second-night-out"]);
  });

  it("未登入、一般員工及只有出勤讀取權限的人皆不可讀月曆與名單，撤銷角色即時生效", async () => {
    expect((await request(undefined, "")).status).toBe(401);
    expect((await request("/employees", "")).status).toBe(401);
    await signIn("employee");
    expect((await request()).status).toBe(403);
    await db.insert(userPermissionGrants).values({ userId: "employee", permission: "hr:office:read" });
    expect((await request()).status).toBe(403);
    expect((await request("/employees")).status).toBe(403);
    await signIn("admin");
    await db.delete(userRoleAssignments).where(eq(userRoleAssignments.userId, "admin"));
    expect((await request()).status).toBe(403);
  });

  it.each(["?year=2026&month=7", "?employeeUserId=employee&year=2026&month=13", "?employeeUserId=employee&year=2026&month=1.5", "?employeeUserId=employee&year=2101&month=7"]) ("拒絕不合法參數 %s", async (query) => {
    expect((await request(query)).status).toBe(400);
  });
  it("不存在的員工回 404", async () => { expect((await request("?employeeUserId=missing&year=2026&month=7")).status).toBe(404); });
});
