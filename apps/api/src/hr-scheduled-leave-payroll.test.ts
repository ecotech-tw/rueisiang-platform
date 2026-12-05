import { calculateHrPayroll, closeHrPayrollRun, createDatabase, createHrLeaveRequest, deleteHrPayrollRun, getHrSelfLeaveMonths } from "@rueisiang/db";
import { hrLeaveRequests } from "@rueisiang/db/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedDevData } from "./dev/fixtures.js";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";

let d1: LocalD1;
const actor = { id: "dev-eli-lin@ecotech.tw", email: "eli-lin@ecotech.tw" };
const employeeUserId = "dev-wang@ecotech.tw";

function utc(value: string) {
  return new Date(`${value}:00+08:00`).toISOString().slice(0, 19).replace("T", " ");
}

async function leave(start: string, end: string, leaveTypeId = "dev-leave-type-personal") {
  return createHrLeaveRequest(createDatabase(d1 as never), {
    employeeUserId, leaveTypeId, startsAt: utc(start), endsAt: utc(end), reason: "排班制請假薪資回歸",
  }, actor, { autoApprove: true });
}

async function payroll(periodKey = "2026-08") {
  const result = await calculateHrPayroll(createDatabase(d1 as never), {
    periodKey, employeeUserIds: [employeeUserId], workerIds: [], requestId: crypto.randomUUID(),
  }, actor);
  const employee = result.employees[0]!;
  const deduction = employee.lines.find((line) => line.lineKey === "unpaid_leave");
  return { result, employee, deduction: deduction?.amountMinor ?? 0, explanation: deduction?.explanation };
}

function nextMonthSchedule(start: string, end: string, minutes: number) {
  d1.sqlite.exec(`
    INSERT INTO hr_schedule_versions (id, period_start, period_end, version_number, status, submitted_by, approved_by)
      VALUES ('regression-september', '2026-09-01', '2026-10-01', 1, 'published', '${actor.id}', '${actor.id}');
    INSERT INTO hr_schedule_entries
      (id,schedule_version_id,employment_id,scope_id,shift_version_id,work_date,starts_at,ends_at,standard_minutes,break_minutes,created_by)
      SELECT 'regression-september-entry','regression-september',employment_id,scope_id,shift_version_id,
        '2026-09-01','2026-09-01 ${start}:00','2026-09-01 ${end}:00',${minutes},0,created_by
      FROM hr_schedule_entries WHERE id='dev-schedule-entry-wang-31';
  `);
}

beforeEach(async () => {
  d1 = createTargetOnlyD1();
  await seedDevData(d1);
  // 排除獎金與加班，只驗證本薪是否足以支應請假扣款。
  d1.sqlite.exec(`DELETE FROM hr_bonus_policy_members WHERE employment_id='dev-employment-wang';
    DELETE FROM hr_overtime_requests WHERE employment_id='dev-employment-wang';`);
});
afterEach(() => d1.sqlite.close());

describe("排班制請假與薪資分攤邊界", () => {
  it.each([
    { intervals: [["00:00", "16:00"]] },
    { intervals: [["00:00", "08:00"], ["08:00", "16:00"]] },
    { intervals: [["00:00", "06:00"], ["06:00", "12:00"], ["12:00", "16:00"]] },
  ])("半薪假按完整時數計算後才套用同日金額上限：%j", async ({ intervals }) => {
    for (const [start, end] of intervals) await leave(`2026-08-10T${start}`, `2026-08-10T${end}`, "dev-leave-type-sick");
    const result = await payroll();
    expect(result.deduction).toBe(150_000);
    expect(result.explanation?.leaveHours).toEqual([{ leaveType: "病假", hours: 16 }]);
  });

  it.each(["沒有班表", "全部未出勤"])("日薪不扣尚未取得的本薪：%s", async (state) => {
    d1.sqlite.exec("UPDATE hr_compensation_versions SET pay_basis='daily',base_amount_minor=150000 WHERE id='dev-comp-wang-2026'");
    if (state === "沒有班表") d1.sqlite.exec("DELETE FROM hr_schedule_entries WHERE employment_id='dev-employment-wang'");
    else d1.sqlite.exec("UPDATE hr_schedule_entries SET attendance_status='absent' WHERE employment_id='dev-employment-wang'");
    await leave("2026-08-10T11:00", "2026-08-10T12:00");
    const result = await payroll();
    expect(result.employee.earningMinor).toBe(0);
    expect(result.deduction).toBe(0);
    expect(result.employee.netMinor).toBe(0);
  });

  it("時薪當日明確無工時也不扣尚未給付的本薪", async () => {
    d1.sqlite.exec("UPDATE hr_compensation_versions SET pay_basis='hourly',base_amount_minor=20000 WHERE id='dev-comp-wang-2026'");
    for (let day = 1; day <= 31; day += 1) {
      d1.sqlite.prepare(`INSERT INTO hr_monthly_hourly_entries (id,employment_id,work_date,hours_half_units,no_work,created_by,updated_by)
        VALUES (?, 'dev-employment-wang', ?, 0, 1, ?, ?)`).run(`no-work-${day}`, `2026-08-${String(day).padStart(2, "0")}`, actor.id, actor.id);
    }
    await leave("2026-08-10T11:00", "2026-08-10T12:00");
    const result = await payroll();
    expect(result.employee.earningMinor).toBe(0);
    expect(result.employee.netMinor).toBe(0);
  });

  it.each([false, true])("舊假單沿用工作區段分配，不把八月扣款移到九月（九月有班：%s）", async (septemberShift) => {
    d1.sqlite.exec(`UPDATE hr_schedule_entries SET starts_at='2026-08-31 09:00:00',ends_at='2026-08-31 17:00:00',standard_minutes=480,break_minutes=0
      WHERE id='dev-schedule-entry-wang-31'`);
    if (septemberShift) nextMonthSchedule("09:00", "17:00", 480);
    await createDatabase(d1 as never).insert(hrLeaveRequests).values({
      id: "old-leave", employmentId: "dev-employment-wang", leaveTypeId: "dev-leave-type-personal", leaveType: "事假", status: "approved",
      startsAt: utc("2026-08-31T09:00"), endsAt: utc("2026-09-01T17:00"), startsOn: "2026-08-31", endsOn: "2026-09-02",
      durationMinutes: septemberShift ? 960 : 480, payRatePpm: 0, reason: "既有核准資料", createdBy: actor.id,
    });
    expect((await payroll()).deduction).toBe(150_000);
    expect((await payroll("2026-09")).deduction).toBe(septemberShift ? 150_000 : 0);
    const months = await getHrSelfLeaveMonths(createDatabase(d1 as never), employeeUserId, { year: 2026 });
    expect(months.months.find((month) => month.month === "2026-08")?.totalMinutes).toBe(480);
    expect(months.months.find((month) => month.month === "2026-09")?.totalMinutes ?? 0).toBe(septemberShift ? 480 : 0);
  });

  it.each([
    { start: "2026-08-31T22:00", minutes: 480, amount: 150_000 },
    { start: "2026-09-01T00:00", minutes: 360, amount: 112_500 },
  ])("跨月夜班仍歸原工作日，不套用隔天短班分母（$start）", async ({ start, minutes, amount }) => {
    d1.sqlite.exec(`UPDATE hr_schedule_entries SET starts_at='2026-08-31 22:00:00',ends_at='2026-09-01 06:00:00',standard_minutes=480,break_minutes=0
      WHERE id='dev-schedule-entry-wang-31'`);
    nextMonthSchedule("14:00", "18:00", 240);
    const request = await leave(start, "2026-09-01T06:00");
    expect(d1.sqlite.prepare("SELECT duration_minutes,calculation_mode FROM hr_leave_requests WHERE id=?").get(request.id))
      .toMatchObject({ duration_minutes: minutes, calculation_mode: "elapsed" });
    const august = await payroll();
    const september = await payroll("2026-09");
    expect(august.deduction).toBe(amount);
    expect(september.deduction).toBe(0);
    const sourceCount = (runId: string) => d1.sqlite.prepare("SELECT count(*) AS total FROM hr_payroll_request_sources WHERE payroll_run_id=? AND source_id=?").get(runId, request.id);
    expect(sourceCount(august.result.runId)).toMatchObject({ total: 1 });
    expect(sourceCount(september.result.runId)).toMatchObject({ total: 0 });
  });

  it("本月試算不鎖定次月沒有跨夜班關聯的請假", async () => {
    const request = await leave("2026-09-01T11:00", "2026-09-01T12:00");
    const result = await payroll();
    expect(d1.sqlite.prepare("SELECT count(*) AS total FROM hr_payroll_request_sources WHERE payroll_run_id=? AND source_id=?").get(result.result.runId, request.id))
      .toMatchObject({ total: 0 });
  });

  it("跨月班表變更必須使既有試算失效，不能只比對本月班表與原假單", async () => {
    d1.sqlite.exec(`UPDATE hr_schedule_entries SET starts_at='2026-08-31 22:00:00',ends_at='2026-09-01 06:00:00',standard_minutes=480,break_minutes=0
      WHERE id='dev-schedule-entry-wang-31'`);
    nextMonthSchedule("14:00", "18:00", 240);
    await leave("2026-09-01T00:00", "2026-09-01T07:00");
    const september = await payroll("2026-09");
    expect(september.deduction).toBe(37_500);
    d1.sqlite.exec("DELETE FROM hr_schedule_entries WHERE id='dev-schedule-entry-wang-31'");
    await expect(closeHrPayrollRun(createDatabase(d1 as never), september.result.runId, actor))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("來源已變更") });
    await deleteHrPayrollRun(createDatabase(d1 as never), september.result.runId, actor);
    expect((await payroll("2026-09")).deduction).toBe(150_000);
  });

  it.each([false, true])("舊薪資快照缺少計算模式不算變更，但真正改成 elapsed 仍會擋結帳（改模式：%s）", async (changedMode) => {
    await createDatabase(d1 as never).insert(hrLeaveRequests).values({
      id: "legacy-snapshot-leave", employmentId: "dev-employment-wang", leaveTypeId: "dev-leave-type-personal", leaveType: "事假", status: "approved",
      startsAt: utc("2026-08-10T09:00"), endsAt: utc("2026-08-10T10:00"), startsOn: "2026-08-10", endsOn: "2026-08-11",
      durationMinutes: 60, payRatePpm: 0, reason: "部署前假單", createdBy: actor.id,
    });
    const august = await payroll();
    const stored = d1.sqlite.prepare("SELECT source_snapshot_json FROM hr_payroll_runs WHERE id=?").get(august.result.runId) as { source_snapshot_json: string };
    const snapshot = JSON.parse(stored.source_snapshot_json) as { leaves: Array<Record<string, unknown>> };
    for (const row of snapshot.leaves) delete row.calculationMode;
    d1.sqlite.prepare("UPDATE hr_payroll_runs SET source_snapshot_json=? WHERE id=?").run(JSON.stringify(snapshot), august.result.runId);
    if (changedMode) {
      d1.sqlite.exec("UPDATE hr_leave_requests SET calculation_mode='elapsed' WHERE id='legacy-snapshot-leave'");
      await expect(closeHrPayrollRun(createDatabase(d1 as never), august.result.runId, actor))
        .rejects.toMatchObject({ status: 409, message: expect.stringContaining("來源已變更") });
    } else {
      await expect(closeHrPayrollRun(createDatabase(d1 as never), august.result.runId, actor)).resolves.toMatchObject({ status: "closed" });
    }
  });

  it("新單保存 elapsed 模式，不因事後改為一般辦公而扣掉午休", async () => {
    const request = await leave("2026-08-11T11:00", "2026-08-11T14:00");
    d1.sqlite.exec("UPDATE hr_employment_attendance_settings SET attendance_mode='general' WHERE employment_id='dev-employment-wang'");
    expect((await payroll()).deduction).toBe(56_250);
    expect(d1.sqlite.prepare("SELECT calculation_mode FROM hr_leave_requests WHERE id=?").get(request.id)).toMatchObject({ calculation_mode: "elapsed" });
  });
});
