import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE, newSessionClaims, signSession } from "@rueisiang/auth";
import { eq } from "drizzle-orm";
import { calculateHrPayroll, chunks, createDatabase } from "@rueisiang/db";
import { hrCalendarDayScopes, hrCalendarDays, hrClockEvents, hrCompensationVersions, hrLeaveRequests, hrLeaveTypes, hrMonthlyHourlyEntries, hrMonthlyLeaveEntries, hrOvertimeRequests, hrPayrollRecordItems, hrScheduleEntries, hrSpecialWorkdayAssignments, hrSpecialWorkdayRuleVersions, hrSpecialWorkdayRules, reportPayoutDaily } from "@rueisiang/db/schema";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import app from "./index.js";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";
import { seedDevData } from "./dev/fixtures.js";

const SECRET = "hr-payroll-calculation-test-secret";
let d1: LocalD1;
let cookie: string;

async function request(path: string, method = "GET", payload?: unknown) {
  return app.fetch(new Request(`https://test.local/api${path}`, {
    method,
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }), {
    DB: d1,
    AUTH_SESSION_SECRET: SECRET,
    GOOGLE_OAUTH_CLIENT_ID: "test",
    GOOGLE_OAUTH_CLIENT_SECRET: "test",
  } as never);
}

beforeEach(async () => {
  d1 = createTargetOnlyD1();
  await seedDevData(d1);
  cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-eli-lin@ecotech.tw", email: "eli-lin@ecotech.tw", name: "林瑞翔", pictureUrl: "" }), SECRET))}`;
});
afterEach(() => d1.sqlite.close());

describe("HR 薪資與櫃點獎金試算", () => {
  it("提供 HRIS 概覽的四個待辦摘要", async () => {
    const response = await request("/hr/overview");
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { periodKey: string; attendance: { anomalyCount: number }; schedule: { status: string; missingEmployeeCount: number }; insurance: { totalEmployeeCount: number; missingEmployeeCount: number }; payroll: { status: string; runId: string | null } };
    expect(body.periodKey).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    expect(body.attendance.anomalyCount).toBeGreaterThanOrEqual(0);
    expect(body.schedule.missingEmployeeCount).toBeGreaterThanOrEqual(0);
    expect(body.insurance.totalEmployeeCount).toBeGreaterThanOrEqual(0);
    expect(body.payroll).toEqual(expect.objectContaining({ status: expect.any(String) }));
  });

  it("薪資紀錄列表預設可查全部人員，並依月份、狀態與姓名篩選", async () => {
    const calculation = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-record-list-2026-08",
    });
    expect(calculation.status, await calculation.clone().text()).toBe(200);
    const calculated = await calculation.json() as { run: { runId: string; runName: string } };
    const unsettled = await request("/hr/payroll/records?page=1&pageSize=10&periodKey=2026-08&status=unsettled&search=%E6%9E%97%E7%91%9E%E7%BF%94");
    expect(unsettled.status, await unsettled.clone().text()).toBe(200);
    const unsettledBody = await unsettled.json() as { records: Array<{ personName: string; status: string; runId: string; payBasis: string | null }>; total: number; counts: { unsettled: number; closed: number } };
    expect(unsettledBody.records).toEqual(expect.arrayContaining([expect.objectContaining({ personName: "林瑞翔", status: "unsettled", runId: calculated.run.runId, payBasis: "monthly" })]));
    expect(unsettledBody.counts.unsettled).toBeGreaterThanOrEqual(1);
    expect(unsettledBody.counts.closed).toBe(0);
    expect((await request("/hr/payroll/records?periodKey=not-a-month")).status).toBe(400);
    const closed = await request(`/hr/payroll/runs/${calculated.run.runId}/close`, "POST", {});
    expect(closed.status, await closed.clone().text()).toBe(200);
    const closedList = await request("/hr/payroll/records?periodKey=2026-08&status=closed");
    expect(closedList.status, await closedList.clone().text()).toBe(200);
    const closedBody = await closedList.json() as { records: Array<{ runId: string; status: string }>; counts: { closed: number } };
    expect(closedBody.records).toEqual(expect.arrayContaining([expect.objectContaining({ runId: calculated.run.runId, status: "closed" })]));
    expect(closedBody.counts.closed).toBeGreaterThanOrEqual(1);
  });

  it("同月只有已發放人員的加扣項鎖定，尚未發放的人員仍可修改", async () => {
    const removable = await request("/hr/payroll/adjustments", "POST", {
      employmentId: "dev-employment-lin", effectivePeriodKey: "2026-09", reason: "刪除測試", items: [{ itemName: "測試補發", amountMinor: 100 }],
    });
    expect(removable.status, await removable.clone().text()).toBe(201);
    const removableId = (await removable.json() as { id: string }).id;
    expect((await request(`/hr/payroll/adjustments/${removableId}`, "DELETE", { revision: 2 })).status).toBe(409);
    expect((await request(`/hr/payroll/adjustments/${removableId}`, "DELETE", { revision: 1 })).status).toBe(200);
    await expect((await request("/hr/payroll/adjustments?effectivePeriodKey=2026-09")).json()).resolves.toMatchObject({ adjustments: [] });

    const protectedAdjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: "dev-employment-lin", effectivePeriodKey: "2026-08", reason: "結帳後保護測試", items: [{ itemName: "保留項目", amountMinor: 100 }],
    });
    expect(protectedAdjustment.status, await protectedAdjustment.clone().text()).toBe(201);
    const protectedId = (await protectedAdjustment.json() as { id: string }).id;
    const unpaidAdjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: "dev-employment-wang", effectivePeriodKey: "2026-08", reason: "尚未發放測試", items: [{ itemName: "未發放項目", amountMinor: 100 }],
    });
    expect(unpaidAdjustment.status, await unpaidAdjustment.clone().text()).toBe(201);
    const unpaidId = (await unpaidAdjustment.json() as { id: string }).id;
    const beforeClose = await request("/hr/payroll/adjustments?effectivePeriodKey=2026-08");
    const beforeCloseRows = (await beforeClose.json() as { adjustments: Array<{ id: string; canEdit: boolean }> }).adjustments;
    expect(beforeCloseRows.find((row) => row.id === protectedId)?.canEdit).toBe(true);
    expect(beforeCloseRows.find((row) => row.id === unpaidId)?.canEdit).toBe(true);
    const calculation = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-adjustment-delete-closed-period",
    });
    expect(calculation.status, await calculation.clone().text()).toBe(200);
    const runId = (await calculation.json() as { run: { runId: string } }).run.runId;
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);
    const afterClose = await request("/hr/payroll/adjustments?effectivePeriodKey=2026-08");
    const afterCloseRows = (await afterClose.json() as { adjustments: Array<{ id: string; canEdit: boolean }> }).adjustments;
    expect(afterCloseRows.find((row) => row.id === protectedId)?.canEdit).toBe(false);
    expect(afterCloseRows.find((row) => row.id === unpaidId)?.canEdit).toBe(true);
    expect((await request(`/hr/payroll/adjustments/${protectedId}`, "PATCH", {
      employmentId: "dev-employment-lin", effectivePeriodKey: "2026-08", reason: "已發放不可編輯", revision: 1, items: [{ itemName: "保留項目", amountMinor: 100 }],
    })).status).toBe(409);
    expect((await request(`/hr/payroll/adjustments/${protectedId}`, "DELETE", { revision: 1 })).status).toBe(409);
    const updatedUnpaid = await request(`/hr/payroll/adjustments/${unpaidId}`, "PATCH", {
      employmentId: "dev-employment-wang", effectivePeriodKey: "2026-08", reason: "未發放仍可修改", revision: 1, items: [{ itemName: "未發放項目", amountMinor: 200 }],
    });
    expect(updatedUnpaid.status, await updatedUnpaid.clone().text()).toBe(200);
    expect((await request(`/hr/payroll/adjustments/${unpaidId}`, "DELETE", { revision: 2 })).status).toBe(200);
  });

  it("員工薪資袋只提供本人已發放的薪資單與明細", async () => {
    const calculation = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-own-payroll-history-2026-08",
    });
    expect(calculation.status, await calculation.clone().text()).toBe(200);
    const runId = (await calculation.json() as { run: { runId: string } }).run.runId;
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);

    const history = await request("/hr/me/payroll-history?employeeUserId=dev-wang%40ecotech.tw");
    expect(history.status, await history.clone().text()).toBe(200);
    const records = (await history.json() as { records: Array<{ runId: string; employmentId: string }> }).records.filter((record) => record.runId === runId);
    expect(records).toEqual([expect.objectContaining({ runId, employmentId: "dev-employment-lin" })]);

    const detail = await request(`/hr/me/payroll-history/${runId}/dev-employment-lin`);
    expect(detail.status, await detail.clone().text()).toBe(200);
    expect((await detail.json() as { detail: { record: { netMinor: number }; lines: Array<{ direction: string }> } }).detail).toMatchObject({ record: { netMinor: expect.any(Number) }, lines: expect.any(Array) });
    expect((await request(`/hr/me/payroll-history/${runId}/dev-employment-wang`)).status).toBe(404);
  });

  it("已確定發放的薪資批次可填寫原因撤回，但同月員工仍不可重複試算", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-withdraw-2026-08-first",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    const closed = await request(`/hr/payroll/runs/${runId}/close`, "POST", {});
    expect(closed.status, await closed.clone().text()).toBe(200);
    const withdrawn = await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "來源資料需要更正，重新試算" });
    expect(withdrawn.status, await withdrawn.clone().text()).toBe(200);
    const withdrawnBody = await withdrawn.json() as { run: { runId: string; status: string; withdrawal: { reason: string } | null } };
    expect(withdrawnBody.run).toMatchObject({ runId, status: "ready", withdrawal: { reason: "來源資料需要更正，重新試算" } });

    const unsettledAgain = await request("/hr/payroll/records?periodKey=2026-08&status=unsettled&pageSize=100");
    expect(unsettledAgain.status, await unsettledAgain.clone().text()).toBe(200);
    expect((await unsettledAgain.json() as { records: Array<{ runId: string; status: string }> }).records).toEqual(expect.arrayContaining([expect.objectContaining({ runId, status: "unsettled" })]));
    const withdrawnRecords = await request("/hr/payroll/records?periodKey=2026-08&status=withdrawn&pageSize=100");
    expect(withdrawnRecords.status, await withdrawnRecords.clone().text()).toBe(200);
    expect((await withdrawnRecords.json() as { records: unknown[] }).records).toHaveLength(0);
    const historicalDetail = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`);
    expect(historicalDetail.status, await historicalDetail.clone().text()).toBe(200);
    expect((await historicalDetail.json() as { record: { status: string }; run: { canDelete: boolean } })).toMatchObject({ record: { status: "unsettled" }, run: { canDelete: true } });
    const adjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: "dev-employment-lin", effectivePeriodKey: "2026-08", reason: "撤回後重新試算前修正", items: [{ itemName: "撤回後修正", amountMinor: 100 }],
    });
    expect(adjustment.status, await adjustment.clone().text()).toBe(201);

    const exclusions = await request("/hr/payroll/candidate-exclusions?periodKey=2026-08");
    expect(exclusions.status, await exclusions.clone().text()).toBe(200);
    expect((await exclusions.json() as { employeeUserIds: string[] }).employeeUserIds).toEqual(expect.arrayContaining(["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"]));

    const recalculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-withdraw-2026-08-second",
    });
    expect(recalculated.status, await recalculated.clone().text()).toBe(409);
    expect((await recalculated.json() as { error: string }).error).toContain("已有試算結果");
    const recordsAfterWithdrawal = await request("/hr/payroll/records?periodKey=2026-08&status=all&pageSize=100");
    const recordsAfterWithdrawalBody = await recordsAfterWithdrawal.json() as { records: Array<{ runId: string; personId: string; status: string }> };
    expect(recordsAfterWithdrawalBody.records).toEqual(expect.arrayContaining([expect.objectContaining({ runId, personId: "dev-employment-lin", status: "unsettled" })]));
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(409);
    expect((await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "不可重複撤回" })).status).toBe(409);
  });

  it("可刪除一筆未發放試算而保留同批次其他人員，並只重新開放該員工", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-record-delete-independent",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    const deleted = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`, "DELETE");
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect((await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`)).status).toBe(404);
    expect((await request(`/hr/payroll/records/${runId}/employee/dev-employment-wang`)).status).toBe(200);
    const exclusions = await request("/hr/payroll/candidate-exclusions?periodKey=2026-08");
    expect((await exclusions.json() as { employeeUserIds: string[] }).employeeUserIds).not.toContain("dev-eli-lin@ecotech.tw");
    expect((await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-record-delete-recalculate" })).status).toBe(200);
  });

  it("個人撤回只釋放本人的發放 claim 與重算資格，保留同批次其他人的已發放歷史", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-record-withdraw-independent",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    expect((await (await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`)).json() as { record: { versionNumber: number } }).record.versionNumber).toBe(1);
    const approved = await request("/hr/payroll/records/approve", "POST", { records: [
      { runId, personKind: "employee", personId: "dev-employment-lin" },
      { runId, personKind: "employee", personId: "dev-employment-wang" },
    ] });
    expect(approved.status, await approved.clone().text()).toBe(200);
    const withdrawn = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin/withdraw`, "POST", { reason: "僅此員工資料需重新核算" });
    expect(withdrawn.status, await withdrawn.clone().text()).toBe(200);
    const lin = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`);
    expect((await lin.json() as { record: { status: string; withdrawal: { reason: string } } }).record).toMatchObject({ status: "withdrawn", withdrawal: { reason: "僅此員工資料需重新核算" } });
    const wang = await request(`/hr/payroll/records/${runId}/employee/dev-employment-wang`);
    expect((await wang.json() as { record: { status: string } }).record.status).toBe("closed");
    expect((await request(`/hr/payroll/records/${runId}/employee/dev-employment-wang`, "DELETE")).status).toBe(409);
    const exclusions = await request("/hr/payroll/candidate-exclusions?periodKey=2026-08");
    expect((await exclusions.json() as { employeeUserIds: string[] }).employeeUserIds).toEqual(["dev-wang@ecotech.tw"]);
    const recalculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-record-withdraw-recalculate",
    });
    expect(recalculated.status, await recalculated.clone().text()).toBe(200);
    const recalculatedRunId = (await recalculated.json() as { run: { runId: string } }).run.runId;
    expect((await (await request(`/hr/payroll/records/${recalculatedRunId}/employee/dev-employment-lin`)).json() as { record: { versionNumber: number } }).record.versionNumber).toBe(2);
    expect((await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin/withdraw`, "POST", { reason: "重複撤回" })).status).toBe(409);
    const deleted = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`, "DELETE");
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_record_withdrawals WHERE payroll_run_id=? AND person_id='dev-employment-lin'").get(runId)).toEqual({ count: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_runs WHERE id=?").get(runId)).toEqual({ count: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_closed_employees WHERE payroll_run_id=? AND employment_id='dev-employment-wang'").get(runId)).toEqual({ count: 1 });
    const deletionActivity = d1.sqlite.prepare("SELECT payload_json FROM activity_events WHERE entity_id=? AND event_type='payroll_record_deleted'").get(`${runId}:employee:dev-employment-lin`) as { payload_json: string };
    expect(JSON.parse(deletionActivity.payload_json)).toMatchObject({ withdrawalReason: "僅此員工資料需重新核算" });
  });

  it("已結帳或撤回後又有人確定發放的批次不能刪除，撤回 marker 保留", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-withdrawn-delete-2026-08",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);
    expect((await request(`/hr/payroll/runs/${runId}`, "DELETE")).status).toBe(409);
    expect((await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "整批算錯，撤回後刪除" })).status).toBe(200);

    // 撤回後又有人確定發放時，這批重新成為歷史文件，不能刪除。
    const approved = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: "dev-employment-lin" }] });
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect((await request(`/hr/payroll/runs/${runId}`, "DELETE")).status).toBe(409);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_withdrawals WHERE payroll_run_id=?").get(runId)).toEqual({ count: 1 });
  });

  it("撤回後未再確定發放的批次刪除時一併清除撤回 marker", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-withdrawn-delete-clean-2026-08",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);
    expect((await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "整批算錯，撤回後刪除" })).status).toBe(200);

    const deleted = await request(`/hr/payroll/runs/${runId}`, "DELETE");
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_runs WHERE id=?").get(runId)).toEqual({ count: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_withdrawals WHERE payroll_run_id=?").get(runId)).toEqual({ count: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payslips WHERE payroll_run_id=?").get(runId)).toEqual({ count: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_mutation_guards").get()).toEqual({ count: 0 });
    const activity = d1.sqlite.prepare("SELECT payload_json FROM activity_events WHERE entity_id=? AND event_type='payroll_run_deleted'").get(runId) as { payload_json: string };
    expect(JSON.parse(activity.payload_json)).toMatchObject({ periodKey: "2026-08", withdrawal: { reason: "整批算錯，撤回後刪除" } });
    expect((await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`)).status).toBe(404);

    const recalculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-withdrawn-delete-clean-2026-08-again",
    });
    expect(recalculated.status, await recalculated.clone().text()).toBe(200);
  });

  it("逐筆刪除舊版批次撤回結果的最後一筆時，通過受控 marker 清理並刪除空批次", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-withdrawn-record-delete-final",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);
    expect((await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "舊版整批撤回後逐筆清除" })).status).toBe(200);

    const deleted = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`, "DELETE");
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_runs WHERE id=?").get(runId)).toEqual({ count: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_withdrawals WHERE payroll_run_id=?").get(runId)).toEqual({ count: 0 });
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_mutation_guards").get()).toEqual({ count: 0 });
  });

  it("部分確定發放的批次撤回後會回到尚未結算並可重新結帳", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-withdraw-partial-ready-first",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    const approved = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: "dev-employment-lin" }] });
    expect(approved.status, await approved.clone().text()).toBe(200);
    const withdrawn = await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "部分發放批次重新試算" });
    expect(withdrawn.status, await withdrawn.clone().text()).toBe(200);

    const approveWithdrawn = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: "dev-employment-wang" }] });
    expect(approveWithdrawn.status, await approveWithdrawn.clone().text()).toBe(200);
    const approveRemaining = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: "dev-employment-lin" }] });
    expect(approveRemaining.status, await approveRemaining.clone().text()).toBe(200);
    const settledAgain = await request(`/hr/payroll/records/${runId}/employee/dev-employment-lin`);
    expect((await settledAgain.json() as { record: { status: string } }).record.status).toBe("closed");
  });

  it("歷史薪資紀錄仍會讀取舊版薪資加扣項", async () => {
    const calculation = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-legacy-payroll-record-item-2026-08",
    });
    expect(calculation.status, await calculation.clone().text()).toBe(200);
    const runId = (await calculation.json() as { run: { runId: string } }).run.runId;
    const before = await request(`/hr/payroll/records?periodKey=2026-08&status=unsettled&pageSize=100`);
    const beforeBody = await before.json() as { records: Array<{ runId: string; personId: string; earningMinor: number; deductionMinor: number; netMinor: number }> };
    const baseRecord = beforeBody.records.find((record) => record.runId === runId)!;
    const db = createDatabase(d1 as never);
    await db.insert(hrPayrollRecordItems).values({ id: "legacy-record-item-test", payrollRunId: runId, personKind: "employee", employmentId: baseRecord.personId, workerId: null, itemName: "歷史覆核扣款", direction: "deduction", amountMinor: 2_500, reason: "既有資料相容性測試", createdBy: "dev-eli-lin@ecotech.tw" });

    const list = await request(`/hr/payroll/records?periodKey=2026-08&status=unsettled&pageSize=100`);
    const listBody = await list.json() as { records: Array<{ runId: string; personId: string; earningMinor: number; deductionMinor: number; netMinor: number }> };
    const listed = listBody.records.find((record) => record.runId === runId && record.personId === baseRecord.personId)!;
    expect(listed.deductionMinor).toBe(baseRecord.deductionMinor + 2_500);
    expect(listed.netMinor).toBe(baseRecord.netMinor - 2_500);

    const detail = await request(`/hr/payroll/records/${runId}/employee/${baseRecord.personId}`);
    const detailBody = await detail.json() as { record: { deductionMinor: number; netMinor: number }; items: Array<{ itemName: string; amountMinor: number }> };
    expect(detailBody.record.deductionMinor).toBe(baseRecord.deductionMinor + 2_500);
    expect(detailBody.record.netMinor).toBe(baseRecord.netMinor - 2_500);
    expect(detailBody.items).toEqual(expect.arrayContaining([expect.objectContaining({ itemName: "歷史覆核扣款", amountMinor: 2_500 })]));
  });

  it("薪資加扣項與薪資單使用同一份試算快照，並可逐筆確定發放", async () => {
    const adjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: "dev-employment-lin", effectivePeriodKey: "2026-08", reason: "測試薪資加扣項", items: [{ itemName: "薪資覆核扣款", amountMinor: -1234 }],
    });
    expect(adjustment.status, await adjustment.clone().text()).toBe(201);
    const calculation = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-record-approval-2026-08",
    });
    expect(calculation.status, await calculation.clone().text()).toBe(200);
    const runId = (await calculation.json() as { run: { runId: string } }).run.runId;
    const before = await request("/hr/payroll/records?periodKey=2026-08&status=unsettled&pageSize=100");
    const beforeBody = await before.json() as { records: Array<{ runId: string; personKind: string; personId: string; personName: string; earningMinor: number; deductionMinor: number; netMinor: number }> };
    const runRecords = beforeBody.records.filter((record) => record.runId === runId);
    expect(runRecords).toHaveLength(2);
    const adjustedRecord = runRecords.find((record) => record.personId === "dev-employment-lin")!;
    const otherRecord = runRecords.find((record) => record.personId !== adjustedRecord.personId)!;

    const detail = await request(`/hr/payroll/records/${runId}/employee/${adjustedRecord.personId}`);
    expect(detail.status, await detail.clone().text()).toBe(200);
    const detailBody = await detail.json() as { record: { deductionMinor: number; netMinor: number }; run: { canDelete: boolean }; employee: { lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> } };
    expect(detailBody.run.canDelete).toBe(true);
    expect(detailBody.record.deductionMinor).toBe(adjustedRecord.deductionMinor);
    expect(detailBody.record.netMinor).toBe(adjustedRecord.netMinor);
    expect(detailBody.employee.lines).toEqual(expect.arrayContaining([expect.objectContaining({ lineKey: "adjustment_1", amountMinor: 1234, explanation: expect.objectContaining({ itemName: "薪資覆核扣款" }) })]));

    const approveOne = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: adjustedRecord.personId }] });
    expect(approveOne.status, await approveOne.clone().text()).toBe(200);
    const blockedAdjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: adjustedRecord.personId, effectivePeriodKey: "2026-08", reason: "已發放紀錄不可再加扣", items: [{ itemName: "不應建立", amountMinor: 100 }],
    });
    expect(blockedAdjustment.status, await blockedAdjustment.clone().text()).toBe(409);
    const partialDetail = await request(`/hr/payroll/records/${runId}/employee/${otherRecord.personId}`);
    expect(partialDetail.status, await partialDetail.clone().text()).toBe(200);
    const partialDetailBody = await partialDetail.json() as { record: { status: string }; run: { canDelete: boolean } };
    expect(partialDetailBody.record.status).toBe("unsettled");
    expect(partialDetailBody.run.canDelete).toBe(true);

    const afterOne = await request(`/hr/payroll/records?periodKey=2026-08&status=all&pageSize=100`);
    const afterOneBody = await afterOne.json() as { records: Array<{ runId: string; personId: string; status: string }> };
    expect(afterOneBody.records.find((record) => record.runId === runId && record.personId === adjustedRecord.personId)?.status).toBe("closed");
    expect(afterOneBody.records.find((record) => record.runId === runId && record.personId === otherRecord.personId)?.status).toBe("unsettled");

    const approveTwo = await request("/hr/payroll/records/approve", "POST", { records: [{ runId, personKind: "employee", personId: otherRecord.personId }] });
    expect(approveTwo.status, await approveTwo.clone().text()).toBe(200);
    const afterTwo = await request(`/hr/payroll/records?periodKey=2026-08&status=closed&pageSize=100`);
    const afterTwoBody = await afterTwo.json() as { records: Array<{ runId: string; personId: string; status: string }> };
    expect(afterTwoBody.records.filter((record) => record.runId === runId)).toHaveLength(2);
  });

  it("使用林瑞翔的假勤與加班紀錄建立辦公室薪資單", async () => {
    const invalidScope = await request("/hr/bonus/policies", "POST", { name: "不存在通路", scopeId: "missing-scope", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 50_000, guaranteeMinor: 0 });
    expect(invalidScope.status, await invalidScope.clone().text()).toBe(404);
    // 信義店整個月都沒有出金：團體績效不看排班，缺的是業績，所以要提醒缺出金，不是安靜給 0。
    await createDatabase(d1 as never).delete(reportPayoutDaily);
    const policyResponse = await request("/hr/bonus/policies", "POST", { name: "林瑞翔無業績測試", scopeId: "cyberbiz:store:demo-xinyi", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 50_000, guaranteeMinor: 0, employeeUserIds: ["dev-eli-lin@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(policyResponse.status, await policyResponse.clone().text()).toBe(201);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08",
      attendanceMode: "general",
      employeeUserIds: ["dev-eli-lin@ecotech.tw"],
      requestId: "test-payroll-2026-08-lin",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { runId: string; status: string; warnings: string[]; employees: Array<{ employeeName: string; earningMinor: number; deductionMinor: number; netMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.status).toBe("ready");
    expect(body.run.warnings).not.toContain("本版未計算勞健保扣款：員工尚未建立有效的加保版本。");
    expect(body.run.warnings.some((warning) => warning.includes("林瑞翔") && warning.includes("31 天所有適用櫃點都缺少當月出金資料"))).toBe(true);
    expect(body.run.warnings.some((warning) => warning.includes("沒有涵蓋通路的已發布排班"))).toBe(false);
    expect(body.run.employees[0]).toMatchObject({ employeeUserId: "dev-eli-lin@ecotech.tw", employeeName: "林瑞翔", earningMinor: 6_116_665, deductionMinor: 385_500, netMinor: 5_731_165 });
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 6_000_000, explanation: expect.objectContaining({ formulaDetail: "月薪 NT$ 60,000 × 1 個月 = NT$ 60,000" }) }),
      expect.objectContaining({ lineKey: "overtime", amountMinor: 116_665 }),
      expect.objectContaining({ lineKey: "unpaid_leave", amountMinor: 200_000 }),
      expect.objectContaining({ lineKey: "labor_insurance", amountMinor: 114_500 }),
      expect.objectContaining({ lineKey: "health_insurance", amountMinor: 71_000 }),
    ]));
    const labor = body.run.employees[0]!.lines.find((line) => line.lineKey === "labor_insurance");
    expect(labor).toMatchObject({ explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("11.5%") }) });
    expect(labor?.explanation.formulaDetail).toEqual(expect.stringContaining("1%"));
    expect(labor?.explanation.components).toEqual(expect.arrayContaining([
      expect.objectContaining({ component: "ordinary_accident", employeeAmountMinor: 105_300 }),
      expect.objectContaining({ component: "employment", employeeAmountMinor: 9_200 }),
    ]));
    const repeat = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "general", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-2026-08-lin" });
    expect((await repeat.json() as { run: { runId: string } }).run.runId).toBe(body.run.runId);
  });

  it.each([
    ["enrolled", "withdrawn"], ["withdrawn", "enrolled"], ["enrolled", "enrolled"], ["withdrawn", "withdrawn"],
  ] as const)("勞保 %s、健保 %s 分開設定後，只計算在保險別的薪資扣款", async (laborStatus, healthStatus) => {
    const versions = (["labor", "health"] as const).map((scheme) => {
      const status = scheme === "labor" ? laborStatus : healthStatus;
      return { scheme, status, validFrom: "2026-02-01", validTo: null, insuredAmountMinor: status === "enrolled" ? 4_580_000 : 0, dependentCount: 0, rateYear: 2026, sourceKind: status === "enrolled" ? "manual" : "official", sourceUrl: "", note: status === "enrolled" ? "分開投保測試" : "" };
    });
    const saved = await request("/hr/employments/dev-employment-lin/insurance", "POST", { versions });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const profile = await (await request("/hr/employees/dev-eli-lin%40ecotech.tw")).json() as { insurance: Array<{ scheme: string; status: string; validFrom: string; insuredAmountMinor: number }> };
    expect(profile.insurance).toEqual(expect.arrayContaining(versions.map(({ scheme, status, validFrom, insuredAmountMinor }) => expect.objectContaining({ scheme, status, validFrom, insuredAmountMinor }))));
    const estimated = await request("/hr/employments/dev-employment-lin/insurance/estimate", "POST", { validFrom: "2026-08-01", versions });
    expect(estimated.status, await estimated.clone().text()).toBe(200);
    expect(await estimated.json()).toMatchObject({ estimates: [
      { scheme: "labor", status: laborStatus, employeeAmountMinor: laborStatus === "enrolled" ? 114_500 : 0 },
      { scheme: "health", status: healthStatus, employeeAmountMinor: healthStatus === "enrolled" ? 71_000 : 0 },
    ] });
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: `test-separate-insurance-${laborStatus}-${healthStatus}`,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    const lines = body.run.employees[0]!.lines;
    for (const [scheme, status, amountMinor] of [["labor", laborStatus, 114_500], ["health", healthStatus, 71_000]] as const) {
      const line = lines.find((item) => item.lineKey === `${scheme}_insurance`);
      if (status === "enrolled") expect(line).toMatchObject({ amountMinor });
      else expect(line).toBeUndefined();
    }
  });

  it("勞保月中到職按 30 日制計費，健保月底仍在保則收整月", async () => {
    d1.sqlite.exec("UPDATE hr_insurance_versions SET valid_from='2026-02-10' WHERE employment_id='dev-employment-lin'");
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-02", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-midmonth-2026-02",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const lines = body.run.employees[0]!.lines;
    const labor = lines.find((line) => line.lineKey === "labor_insurance");
    const health = lines.find((line) => line.lineKey === "health_insurance");
    expect(labor).toMatchObject({ amountMinor: 80_100, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("21 天 ÷ 30 天") }) });
    expect(health).toMatchObject({ amountMinor: 71_000 });
  });

  it("二月 28 日到職的勞保按 3 日計費，不按 28 日比例", async () => {
    d1.sqlite.exec("UPDATE hr_insurance_versions SET valid_from='2026-02-28' WHERE employment_id='dev-employment-lin'");
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-02", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-february-28-2026",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const lines = body.run.employees[0]!.lines;
    const labor = lines.find((line) => line.lineKey === "labor_insurance");
    expect(labor).toMatchObject({ amountMinor: 11_400, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("3 天 ÷ 30 天") }) });
    expect(lines.find((line) => line.lineKey === "health_insurance")).toMatchObject({ amountMinor: 71_000 });
  });

  it("閏年 2 月 29 日到職的勞保按 2 日計費", async () => {
    d1.sqlite.exec(`
      INSERT INTO hr_insurance_contribution_rules (id, scheme, component, valid_from, valid_to, employee_rate_ppm, employer_rate_ppm, dependent_rate_ppm, source_kind, note, created_by)
      VALUES
        ('test-leap-labor-ordinary', 'labor', 'ordinary_accident', '2028-01-01', NULL, 23000, 80500, 0, 'manual', '閏年勞保測試', 'dev-eli-lin@ecotech.tw'),
        ('test-leap-labor-employment', 'labor', 'employment', '2028-01-01', NULL, 2000, 7000, 0, 'manual', '閏年就保測試', 'dev-eli-lin@ecotech.tw'),
        ('test-leap-health', 'health', NULL, '2028-01-01', NULL, 15510, 31020, 1000000, 'manual', '閏年健保測試', 'dev-eli-lin@ecotech.tw');
      UPDATE hr_insurance_versions SET valid_from='2028-02-29', valid_to=NULL, rate_year=2028 WHERE employment_id='dev-employment-lin';
    `);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2028-02", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-leap-2028-02-29",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const lines = body.run.employees[0]!.lines;
    expect(lines.find((line) => line.lineKey === "labor_insurance")).toMatchObject({ amountMinor: 7_600, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("2 天 ÷ 30 天") }) });
    expect(lines.find((line) => line.lineKey === "health_insurance")).toMatchObject({ amountMinor: 71_000 });
  });

  it("3 月 31 日到職的勞保按 1 日計費", async () => {
    d1.sqlite.exec("UPDATE hr_insurance_versions SET valid_from='2026-03-31' WHERE employment_id='dev-employment-lin'");
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-03", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-march-31",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const lines = body.run.employees[0]!.lines;
    expect(lines.find((line) => line.lineKey === "labor_insurance")).toMatchObject({ amountMinor: 3_800, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("1 天 ÷ 30 天") }) });
    expect(lines.find((line) => line.lineKey === "health_insurance")).toMatchObject({ amountMinor: 71_000 });
  });

  it("勞保版本在 31 日切換時，前一版本仍計入 3/1～3/30", async () => {
    d1.sqlite.exec(`
      UPDATE hr_insurance_versions SET valid_from='2026-03-01', valid_to='2026-03-31'
        WHERE employment_id='dev-employment-lin' AND scheme='labor';
      INSERT INTO hr_insurance_versions (id, employment_id, scheme, version_number, status, valid_from, valid_to, insured_amount_minor, dependent_count, rate_year, source_kind, source_url, note, created_by)
        SELECT 'test-labor-version-0331', employment_id, scheme, 2, 'enrolled', '2026-03-31', NULL, insured_amount_minor, dependent_count, rate_year, source_kind, source_url, note, 'dev-eli-lin@ecotech.tw'
        FROM hr_insurance_versions
        WHERE employment_id='dev-employment-lin' AND scheme='labor' AND version_number=1;
    `);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-03", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-switch-march-31",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; explanation: { components?: Array<{ coverageDays?: number }> } }> }> } };
    const labor = body.run.employees[0]!.lines.find((line) => line.lineKey === "labor_insurance");
    expect(labor?.explanation.components?.map((component) => component.coverageDays)).toEqual([30, 30, 1, 1]);
  });

  it("健保月中退保不計當月，勞保計至退保當日", async () => {
    const path = "/hr/employments/dev-employment-lin/insurance";
    const enrolled = (scheme: "labor" | "health") => ({ scheme, status: "enrolled", validFrom: "2026-02-10", insuredAmountMinor: 4_580_000, dependentCount: 0, rateYear: 2026, sourceKind: "manual", note: "月中退保測試" });
    const withdrawn = (scheme: "labor" | "health") => ({ scheme, status: "withdrawn", validFrom: "2026-02-20", insuredAmountMinor: 0, dependentCount: 0, rateYear: 2026, sourceKind: "manual", note: "" });
    expect((await request(path, "POST", { versions: [enrolled("labor"), enrolled("health")] })).status).toBe(201);
    expect((await request(path, "POST", { versions: [withdrawn("labor"), withdrawn("health")] })).status).toBe(201);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-02", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-withdrawn-2026-02",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    const lines = body.run.employees[0]!.lines;
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({ lineKey: "labor_insurance", amountMinor: 76_300 })]));
    expect(lines.some((line) => line.lineKey === "health_insurance")).toBe(false);
  });

  it("退保日與勞保費率同日切換時，退保日套用新費率", async () => {
    const rulePath = "/hr/insurance-contribution-rules";
    expect((await request(rulePath, "POST", { scheme: "labor", component: "ordinary_accident", validFrom: "2026-02-20", employeeRatePpm: 10000, employerRatePpm: 0, dependentRatePpm: 0, sourceKind: "manual", note: "退保日費率切換測試" })).status).toBe(201);
    expect((await request(rulePath, "POST", { scheme: "labor", component: "employment", validFrom: "2026-02-20", employeeRatePpm: 1000, employerRatePpm: 0, dependentRatePpm: 0, sourceKind: "manual", note: "退保日費率切換測試" })).status).toBe(201);
    const path = "/hr/employments/dev-employment-lin/insurance";
    expect((await request(path, "POST", { versions: [{ scheme: "labor", status: "enrolled", validFrom: "2026-02-10", insuredAmountMinor: 4_580_000, dependentCount: 0, rateYear: 2026, sourceKind: "manual", note: "退保日費率切換測試" }] })).status).toBe(201);
    expect((await request(path, "POST", { versions: [{ scheme: "labor", status: "withdrawn", validFrom: "2026-02-20", insuredAmountMinor: 0, dependentCount: 0, rateYear: 2026, sourceKind: "manual", note: "" }] })).status).toBe(201);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-02", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-insurance-withdrawn-rate-change-2026-02",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([expect.objectContaining({ lineKey: "labor_insurance", amountMinor: 74_200 })]));
  });

  it("依核准請假的實際工作時數按比例計算扣款", async () => {
    d1.sqlite.exec("UPDATE hr_leave_requests SET starts_at='2026-08-10 03:30:00', ends_at='2026-08-10 04:00:00', starts_on='2026-08-10', ends_on='2026-08-11', duration_minutes=30 WHERE id='dev-leave-lin-unpaid'");
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", attendanceMode: "general", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-partial-leave-2026-08",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const leaveLine = body.run.employees[0]!.lines.find((line) => line.lineKey === "unpaid_leave");
    expect(leaveLine).toMatchObject({
      amountMinor: 12_500,
      explanation: expect.objectContaining({ entryCount: 1, leaveHours: [{ leaveType: "無薪假", hours: 0.5 }], formulaDetail: expect.stringContaining("0.5 小時 ÷ 8 小時") }),
    });
  });

  it("請假扣款明細會按假別列出實際扣款時數", async () => {
    const db = createDatabase(d1 as never);
    const actor = "dev-eli-lin@ecotech.tw";
    await db.update(hrLeaveRequests).set({ status: "cancelled" }).where(eq(hrLeaveRequests.id, "dev-leave-lin-unpaid"));
    // 事假、病假已在 dev fixtures 裡；假別名稱是 unique，這裡再建一次會撞名。
    await db.insert(hrLeaveRequests).values([
      { id: "test-personal-leave-summary", employmentId: "dev-employment-lin", leaveTypeId: "dev-leave-type-personal", leaveType: "事假", status: "approved", startsAt: "2026-08-10 03:30:00", endsAt: "2026-08-10 04:00:00", startsOn: "2026-08-10", endsOn: "2026-08-11", durationMinutes: 30, payRatePpm: 0, reason: "事假時數摘要", reviewedBy: actor, reviewedAt: "2026-08-10 12:00:00", createdBy: actor },
      { id: "test-sick-leave-summary", employmentId: "dev-employment-lin", leaveTypeId: "dev-leave-type-sick", leaveType: "病假", status: "approved", startsAt: "2026-08-11 01:00:00", endsAt: "2026-08-11 03:00:00", startsOn: "2026-08-11", endsOn: "2026-08-12", durationMinutes: 120, payRatePpm: 500_000, reason: "病假時數摘要", reviewedBy: actor, reviewedAt: "2026-08-10 12:00:00", createdBy: actor },
    ]);
    const response = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "general", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-leave-hours-summary" });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; explanation: Record<string, unknown> }> }> } };
    const leaveLine = body.run.employees[0]!.lines.find((line) => line.lineKey === "unpaid_leave");
    expect(leaveLine?.explanation.leaveHours).toEqual(expect.arrayContaining([
      { leaveType: "事假", hours: 0.5 },
      { leaveType: "病假", hours: 2 },
    ]));
  });

  it("排班變更時請假扣款不超過當日薪資", async () => {
    const db = createDatabase(d1 as never);
    const [unpaidLeave] = await db.select({ id: hrLeaveTypes.id, name: hrLeaveTypes.name }).from(hrLeaveTypes).where(eq(hrLeaveTypes.name, "無薪假")).limit(1);
    expect(unpaidLeave).toBeDefined();
    await db.insert(hrLeaveRequests).values({
      id: "test-scheduled-leave-after-schedule-change", employmentId: "dev-employment-wang", leaveTypeId: unpaidLeave!.id, leaveType: unpaidLeave!.name,
      status: "approved", startsAt: "2026-08-09 18:00:00", endsAt: "2026-08-10 02:00:00", startsOn: "2026-08-10", endsOn: "2026-08-11",
      durationMinutes: 480, payRatePpm: 0, reason: "排班變更後扣款測試", reviewedBy: "dev-eli-lin@ecotech.tw", reviewedAt: "2026-08-10 12:00:00", createdBy: "dev-eli-lin@ecotech.tw",
    });
    // 原請假為 8 小時；結算前排班改成 6 小時，扣款最多只能是一整日 NT$1,500。
    await db.update(hrScheduleEntries).set({ endsAt: "2026-08-10 08:00:00", standardMinutes: 360 }).where(eq(hrScheduleEntries.id, "dev-schedule-entry-wang-10"));
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-scheduled-leave-after-schedule-change",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "unpaid_leave", amountMinor: 150_000 }),
    ]));
  });

  it.each(["2026-08-10", "2026-08-11"])("排班制跨午休請假即使沒有當日班表也按保存時數扣款（%s）", async (date) => {
    const created = await request("/hr/requests/leave", "POST", {
      employeeUserId: "dev-wang@ecotech.tw", leaveTypeId: "dev-leave-type-personal", startsAt: `${date}T11:00`, endsAt: `${date}T14:00`, reason: "排班制跨午休請假扣款",
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-wang@ecotech.tw"], workerIds: [], requestId: `test-elapsed-leave-${date}`,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "unpaid_leave", amountMinor: 56_250, explanation: expect.objectContaining({ leaveHours: [{ leaveType: "事假", hours: 3 }] }) }),
    ]));
  });

  it.each([
    { label: "單張", intervals: [["00:00", "16:00"]] },
    { label: "拆成兩張", intervals: [["00:00", "08:00"], ["08:00", "16:00"]] },
    { label: "拆成三張且部分觸及上限", intervals: [["00:00", "06:00"], ["06:00", "12:00"], ["12:00", "16:00"]] },
  ])("排班制同日請假共用扣款上限，不因拆單超過日薪（$label）", async ({ label, intervals }) => {
    for (const [start, end] of intervals) {
      const created = await request("/hr/requests/leave", "POST", {
        employeeUserId: "dev-wang@ecotech.tw", leaveTypeId: "dev-leave-type-personal", startsAt: `2026-08-10T${start}`, endsAt: `2026-08-10T${end}`, reason: label,
      });
      expect(created.status, await created.clone().text()).toBe(201);
    }
    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-wang@ecotech.tw"], workerIds: [], requestId: `test-leave-daily-cap-${label}`,
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const body = await calculated.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "unpaid_leave", amountMinor: 150_000, explanation: expect.objectContaining({ leaveHours: [{ leaveType: "事假", hours: 8 }] }) }),
    ]));
  });

  it("排班制時薪請假依該日標準工時計算", async () => {
    const db = createDatabase(d1 as never);
    const actor = "dev-eli-lin@ecotech.tw";
    const [unpaidLeave] = await db.select({ id: hrLeaveTypes.id, name: hrLeaveTypes.name }).from(hrLeaveTypes).where(eq(hrLeaveTypes.name, "無薪假")).limit(1);
    expect(unpaidLeave).toBeDefined();
    await db.update(hrCompensationVersions).set({ payBasis: "hourly", baseAmountMinor: 100_000 }).where(eq(hrCompensationVersions.id, "dev-comp-wang-2026"));
    const hourlyEntries = Array.from({ length: 31 }, (_, index) => {
      const day = String(index + 1).padStart(2, "0");
      const isScheduledDay = day === "10";
      return {
        id: `test-scheduled-hourly-${day}`, employmentId: "dev-employment-wang", workDate: `2026-08-${day}`,
        hoursHalfUnits: isScheduledDay ? 12 : 0, noWork: isScheduledDay ? 0 : 1, note: "排班制時薪請假測試", createdBy: actor, updatedBy: actor,
      };
    });
    // 一句寫不完：本機的 D1 替身照 D1 的規格擋 100 個綁定參數。
    for (const batch of chunks(hourlyEntries, 10)) await db.insert(hrMonthlyHourlyEntries).values(batch);
    await db.insert(hrLeaveRequests).values({
      id: "test-scheduled-hourly-leave", employmentId: "dev-employment-wang", leaveTypeId: unpaidLeave!.id, leaveType: unpaidLeave!.name,
      status: "approved", startsAt: "2026-08-09 18:00:00", endsAt: "2026-08-09 18:30:00", startsOn: "2026-08-10", endsOn: "2026-08-11",
      durationMinutes: 30, payRatePpm: 0, reason: "排班制時薪半小時測試", reviewedBy: actor, reviewedAt: "2026-08-10 12:00:00", createdBy: actor,
    });
    await db.update(hrScheduleEntries).set({ endsAt: "2026-08-10 08:00:00", standardMinutes: 360 }).where(eq(hrScheduleEntries.id, "dev-schedule-entry-wang-10"));
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-scheduled-hourly-leave",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "unpaid_leave", amountMinor: 50_000 }),
    ]));
  });

  it("31 日月份整月月薪與月給項目不按 31／30 放大", async () => {
    const compensation = await request("/hr/employments/dev-employment-sixmonth/compensation", "POST", {
      validFrom: "2026-03-02", payBasis: "monthly", baseAmountMinor: 3_600_000, note: "31 日月份整月月薪測試", items: [
        { itemName: "職務加給", amountMinor: 200_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: false, includeInsurance: false, includeTax: false },
        { itemName: "全勤獎金", amountMinor: 200_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: false, includeInsurance: false, includeTax: false },
      ],
    });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-sixmonth@ecotech.tw"], requestId: "test-payroll-full-month-31-days",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(4_000_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 3_600_000, explanation: expect.objectContaining({ formulaDetail: "月薪 NT$ 36,000 × 1 個月 = NT$ 36,000" }) }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 200_000, explanation: expect.objectContaining({ formulaDetail: "月給 NT$ 2,000 × 1 個月 = NT$ 2,000" }) }),
      expect.objectContaining({ lineKey: "salary_item_2", amountMinor: 200_000, explanation: expect.objectContaining({ formulaDetail: "月給 NT$ 2,000 × 1 個月 = NT$ 2,000" }) }),
    ]));
  });

  it("2 月未滿整月以固定 30 日制補足短月日數，閏年只補一天", async () => {
    d1.sqlite.exec(`
      UPDATE hr_employment_service_periods SET service_start_on='2026-02-01' WHERE employment_id='dev-employment-newhire';
      UPDATE hr_compensation_versions SET valid_from='2026-01-01', base_amount_minor=3000000 WHERE id='dev-comp-newhire-2026';
      INSERT INTO hr_compensation_items (id, compensation_version_id, item_name, amount_minor, item_kind, amount_basis, include_overtime, include_insurance, include_tax, created_by)
      VALUES ('test-feb-monthly-item', 'dev-comp-newhire-2026', '月給津貼', 300000, 'fixed', 'monthly', 0, 0, 0, 'dev-newhire@ecotech.tw');
    `);
    const calculateEmployee = async (periodKey: string, requestId: string) => {
      const response = await request("/hr/payroll/calculate", "POST", { periodKey, employeeUserIds: ["dev-newhire@ecotech.tw"], requestId });
      expect(response.status, await response.clone().text()).toBe(200);
      const body = await response.json() as { run: { runId: string; employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
      return { runId: body.run.runId, employee: body.run.employees[0]! };
    };

    const fullMonthResult = await calculateEmployee("2026-02", "test-payroll-february-full-month");
    expect(fullMonthResult.employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 3_000_000, explanation: expect.objectContaining({ formulaDetail: "月薪 NT$ 30,000 × 1 個月 = NT$ 30,000" }) }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 300_000, explanation: expect.objectContaining({ formulaDetail: "月給 NT$ 3,000 × 1 個月 = NT$ 3,000" }) }),
    ]));

    expect((await request(`/hr/payroll/runs/${fullMonthResult.runId}`, "DELETE")).status).toBe(200);
    d1.sqlite.exec("UPDATE hr_employment_service_periods SET service_start_on='2026-02-02' WHERE employment_id='dev-employment-newhire';");
    const commonYearResult = await calculateEmployee("2026-02", "test-payroll-february-common-year");
    expect(commonYearResult.employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 2_900_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("29 天") }) }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 290_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("29 天") }) }),
    ]));

    d1.sqlite.exec("UPDATE hr_employment_service_periods SET service_start_on='2028-02-02' WHERE employment_id='dev-employment-newhire';");
    const leapYearResult = await calculateEmployee("2028-02", "test-payroll-february-leap-year");
    expect(leapYearResult.employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 2_900_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("29 天") }) }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 290_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("29 天") }) }),
    ]));
  });

  it("2 月月中換月薪版本仍分配固定 30 日制補足日數", async () => {
    d1.sqlite.exec(`
      UPDATE hr_employment_service_periods SET service_start_on='2026-02-02' WHERE employment_id='dev-employment-newhire';
      UPDATE hr_compensation_versions SET valid_from='2026-01-01', valid_to='2026-02-15', base_amount_minor=3000000 WHERE id='dev-comp-newhire-2026';
      INSERT INTO hr_compensation_versions (id, employment_id, version_number, valid_from, valid_to, pay_basis, base_amount_minor, note, created_by)
      VALUES ('test-feb-midmonth-new-comp', 'dev-employment-newhire', 2, '2026-02-15', NULL, 'monthly', 3600000, '二月月中調薪測試', 'dev-newhire@ecotech.tw');
      INSERT INTO hr_compensation_items (id, compensation_version_id, item_name, amount_minor, item_kind, amount_basis, include_overtime, include_insurance, include_tax, created_by)
      VALUES
        ('test-feb-midmonth-old-item', 'dev-comp-newhire-2026', '前段月給津貼', 300000, 'fixed', 'monthly', 0, 0, 0, 'dev-newhire@ecotech.tw'),
        ('test-feb-midmonth-new-item', 'test-feb-midmonth-new-comp', '後段月給津貼', 600000, 'fixed', 'monthly', 0, 0, 0, 'dev-newhire@ecotech.tw');
    `);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-02", employeeUserIds: ["dev-newhire@ecotech.tw"], requestId: "test-payroll-february-midmonth-version",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: { itemName?: string; formulaDetail?: string } }> }> } };
    const lines = body.run.employees[0]!.lines;
    const base = lines.find((line) => line.lineKey === "base_salary");
    expect(base).toMatchObject({ amountMinor: 3_200_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("14 天") }) });
    expect(base?.explanation.formulaDetail).toEqual(expect.stringContaining("15 天"));
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ amountMinor: 140_000, explanation: expect.objectContaining({ itemName: "前段月給津貼", formulaDetail: expect.stringContaining("14 天") }) }),
      expect.objectContaining({ amountMinor: 300_000, explanation: expect.objectContaining({ itemName: "後段月給津貼", formulaDetail: expect.stringContaining("15 天") }) }),
    ]));
  });

  it("只按報到後的在職日驗證與計算員工薪資", async () => {
    const detail = await (await request("/hr/employees/dev-newhire@ecotech.tw")).json() as { employments: Array<{ id: string; revision: number }> };
    const servicePeriod = await request(`/hr/employments/${detail.employments[0]!.id}/service-period`, "PATCH", { serviceStartOn: "2026-09-10", revision: detail.employments[0]!.revision });
    expect(servicePeriod.status, await servicePeriod.clone().text()).toBe(200);
    d1.sqlite.exec("UPDATE hr_compensation_versions SET valid_from='2026-08-03' WHERE id='dev-comp-newhire-2026'");
    const mismatch = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-newhire@ecotech.tw"], requestId: "test-payroll-newhire-2026-08-mismatch",
    });
    expect(mismatch.status, await mismatch.clone().text()).toBe(400);
    expect((await mismatch.json() as { error: string }).error).toContain("服務年資起算日：2026-09-10");
    const correctedDetail = await (await request("/hr/employees/dev-newhire@ecotech.tw")).json() as { employments: Array<{ id: string; revision: number }> };
    const corrected = await request(`/hr/employments/${correctedDetail.employments[0]!.id}/service-period`, "PATCH", { serviceStartOn: "2026-08-03", revision: correctedDetail.employments[0]!.revision });
    expect(corrected.status, await corrected.clone().text()).toBe(200);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-newhire@ecotech.tw"], requestId: "test-payroll-newhire-2026-08",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ employeeUserId: string; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const employee = body.run.employees[0]!;
    const baseSalary = employee.lines.find((line) => line.lineKey === "base_salary");
    expect(employee.employeeUserId).toBe("dev-newhire@ecotech.tw");
    expect(baseSalary?.amountMinor).toBeGreaterThan(0);
    expect(baseSalary?.explanation.formulaDetail).toEqual(expect.stringContaining("29 天"));

    const noEmploymentPeriod = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-07", employeeUserIds: ["dev-newhire@ecotech.tw"], requestId: "test-payroll-newhire-2026-07",
    });
    expect(noEmploymentPeriod.status, await noEmploymentPeriod.clone().text()).toBe(400);
    expect((await noEmploymentPeriod.json() as { error: string }).error).toContain("沒有在職區間");
  });

  it("不把到職日前的加班、請假與特殊日補貼帶進薪資", async () => {
    const db = createDatabase(d1 as never);
    const employmentId = "dev-employment-newhire";
    const actor = "dev-eli-lin@ecotech.tw";
    const [unpaidLeave] = await db.select({ id: hrLeaveTypes.id }).from(hrLeaveTypes).where(eq(hrLeaveTypes.name, "無薪假")).limit(1);
    expect(unpaidLeave).toBeDefined();
    await db.insert(hrOvertimeRequests).values({
      id: "test-newhire-prestart-overtime", employmentId, scopeId: null,
      requestedStart: "2026-08-01 10:00:00", requestedEnd: "2026-08-01 12:00:00",
      actualStart: "2026-08-01 10:00:00", actualEnd: "2026-08-01 12:00:00",
      settlementKind: "pay", status: "approved", ratePpm: 1_333_333, reason: "到職前加班測試",
      reviewedBy: actor, reviewedAt: "2026-08-02 09:00:00", createdBy: actor,
    });
    await db.insert(hrLeaveRequests).values({
      id: "test-newhire-prestart-leave", employmentId, leaveTypeId: unpaidLeave!.id, leaveType: "無薪假",
      status: "approved", startsAt: "2026-08-01 01:00:00", endsAt: "2026-08-02 01:00:00", startsOn: "2026-08-01", endsOn: "2026-08-02",
      durationMinutes: 480, payRatePpm: 0, reason: "到職前請假測試", reviewedBy: actor, reviewedAt: "2026-08-02 09:00:00", createdBy: actor,
    });
    await db.insert(hrMonthlyLeaveEntries).values({
      id: "test-newhire-prestart-monthly-leave", employmentId, leaveTypeId: unpaidLeave!.id, leaveDate: "2026-08-01",
      hoursHalfUnits: 16, payRatePpm: 0, deductionAmount: 10_000, note: "到職前月度扣款測試", createdBy: actor, updatedBy: actor,
    });
    await db.insert(hrSpecialWorkdayRules).values({ id: "test-newhire-prestart-special-rule", name: "到職前特殊日測試", active: 1, createdBy: actor });
    await db.insert(hrSpecialWorkdayRuleVersions).values({
      id: "test-newhire-prestart-special-version", ruleId: "test-newhire-prestart-special-rule", versionNumber: 1,
      validFrom: "2026-01-01", validTo: null, wageKind: "fixed_hourly", fixedAmountMinor: 10_000, multiplierPpm: null,
      overtimeRule: "測試級距", workSource: "hourly", note: "", createdBy: actor,
    });
    await db.insert(hrSpecialWorkdayAssignments).values({
      id: "test-newhire-prestart-special-assignment", ruleId: "test-newhire-prestart-special-rule", employmentId, workerId: null,
      workDate: "2026-08-01", allowanceSnapshotJson: JSON.stringify([{ itemName: "特殊日補貼", quantity: 1 }]), allowanceQuantity: 1, appliedBy: actor,
    });
    d1.sqlite.exec("UPDATE hr_employment_service_periods SET service_start_on='2026-08-03' WHERE employment_id='dev-employment-newhire'");
    const response = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", employeeUserIds: ["dev-newhire@ecotech.tw"], requestId: "test-newhire-prestart-inputs" });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string }> }> } };
    const lineKeys = body.run.employees[0]!.lines.map((line) => line.lineKey);
    expect(lineKeys).not.toContain("overtime");
    expect(lineKeys).not.toContain("unpaid_leave");
    expect(lineKeys).not.toContain("special_workday");
    expect(lineKeys).not.toContain("special_allowance_1");
  });

  it("保存健保眷屬倍數與每筆薪資公式", async () => {
    d1.sqlite.exec("UPDATE hr_insurance_versions SET dependent_count = 2 WHERE id = 'dev-insurance-lin-health-2026'");
    const response = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "general", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-formula-snapshot" });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; explanation: Record<string, unknown>; amountMinor: number }> }> } };
    const lines = body.run.employees[0]!.lines;
    const health = lines.find((line) => line.lineKey === "health_insurance");
    expect(health).toMatchObject({ amountMinor: 213_000, explanation: expect.objectContaining({ dependentCount: 2, formulaDetail: expect.stringContaining("2 位親屬 × 100%") }) });
    const base = lines.find((line) => line.lineKey === "base_salary");
    expect(base?.explanation.formulaDetail).toEqual(expect.stringContaining("月薪"));
    const overtime = lines.find((line) => line.lineKey === "overtime");
    expect(overtime?.explanation.formulaDetail).toEqual(expect.stringContaining("小時"));
  });

  it("薪資批次列表分開保留批次狀態與薪資期間狀態", async () => {
    const calculated = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "general", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-run-list-status" });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const listed = await request("/hr/payroll/runs");
    expect(listed.status, await listed.clone().text()).toBe(200);
    const body = await listed.json() as { runs: Array<{ run: { requestId: string; status: string }; periodStatus: string }> };
    expect(body.runs.find((item) => item.run.requestId === "test-payroll-run-list-status")).toMatchObject({ run: { status: "ready" }, periodStatus: "open" });
  });

  it("可查看員工已結帳歷史，未結帳試算可刪除但已結帳不可刪除", async () => {
    const draft = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], runName: "待刪除八月試算", requestId: "test-payroll-history-draft",
    });
    expect(draft.status, await draft.clone().text()).toBe(200);
    const draftBody = await draft.json() as { run: { runId: string } };

    const beforeClose = await request("/hr/payroll/employee-history?employeeUserId=dev-eli-lin%40ecotech.tw");
    expect(beforeClose.status, await beforeClose.clone().text()).toBe(200);
    expect((await beforeClose.json() as { records: unknown[] }).records).toHaveLength(0);

    const deleted = await request(`/hr/payroll/runs/${draftBody.run.runId}`, "DELETE", {});
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect((await deleted.json()) as { id: string; deleted: boolean }).toMatchObject({ id: draftBody.run.runId, deleted: true });
    expect((await request(`/hr/payroll/runs/${draftBody.run.runId}`)).status).toBe(404);

    const calculated = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], runName: "八月歷史發放", requestId: "test-payroll-history-closed",
    });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const calculatedBody = await calculated.json() as { run: { runId: string } };
    const closed = await request(`/hr/payroll/runs/${calculatedBody.run.runId}/close`, "POST", {});
    expect(closed.status, await closed.clone().text()).toBe(200);

    const history = await request("/hr/payroll/employee-history?employeeUserId=dev-eli-lin%40ecotech.tw");
    expect(history.status, await history.clone().text()).toBe(200);
    expect((await history.json() as { records: Array<{ runId: string; runName: string; periodKey: string; netMinor: number; closedAt: string }> }).records).toEqual([
      expect.objectContaining({ runId: calculatedBody.run.runId, runName: "八月歷史發放", periodKey: "2026-08", netMinor: expect.any(Number), closedAt: expect.any(String) }),
    ]);

    const deleteClosed = await request(`/hr/payroll/runs/${calculatedBody.run.runId}`, "DELETE", {});
    expect(deleteClosed.status, await deleteClosed.clone().text()).toBe(409);
    expect((await deleteClosed.json() as { error: string }).error).toContain("已結帳");
  });

  it("保存結算名稱、為指定員工產生預設名稱並限制名稱長度", async () => {
    const selected = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], requestId: "test-payroll-run-name-default",
    });
    expect(selected.status, await selected.clone().text()).toBe(200);
    const selectedBody = await selected.json() as { run: { runId: string; runName: string } };
    expect(selectedBody.run.runName).toBe("林瑞翔");
    expect((await request(`/hr/payroll/runs/${selectedBody.run.runId}`, "DELETE")).status).toBe(200);

    const custom = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], runName: "八月林瑞翔薪資", requestId: "test-payroll-run-name-custom",
    });
    expect(custom.status, await custom.clone().text()).toBe(200);
    const customBody = await custom.json() as { run: { runId: string; runName: string } };
    expect(customBody.run.runName).toBe("八月林瑞翔薪資");
    expect((await (await request(`/hr/payroll/runs/${customBody.run.runId}`)).json() as { run: { runName: string } }).run.runName).toBe("八月林瑞翔薪資");

    const listed = await request("/hr/payroll/runs");
    const listedBody = await listed.json() as { runs: Array<{ run: { requestId: string; runName: string } }> };
    expect(listedBody.runs.find((item) => item.run.requestId === "test-payroll-run-name-custom")?.run.runName).toBe("八月林瑞翔薪資");

    const tooLong = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", employeeUserIds: ["dev-eli-lin@ecotech.tw"], runName: "字".repeat(21), requestId: "test-payroll-run-name-too-long",
    });
    expect(tooLong.status, await tooLong.clone().text()).toBe(400);
  });

  it("按員工套用的 policy 自動計算櫃位業績獎金並四捨五入到元", async () => {
    const db = createDatabase(d1 as never);
    await db.delete(reportPayoutDaily);
    // 8/2 王小明沒有排班：團體績效照樣算進去。
    await db.insert(reportPayoutDaily).values([
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-01", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 250_000, updatedByEmail: "eli-lin@ecotech.tw" },
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-02", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 138_500, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const response = await request("/hr/payroll/calculate", "POST", {
      periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-2026-08-wang",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as {
      run: {
        employees: Array<{
          employeeUserId: string;
          lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }>;
        }>;
      };
    };
    const employee = body.run.employees[0]!;
    expect(employee.employeeUserId).toBe("dev-wang@ecotech.tw");
    expect(employee.lines).toEqual(expect.arrayContaining([
      // 西門整月出金 NT$388,500（= 38,850,000 分）；扣保底 15,000,000 分後乘 5%，就是這個數字。只有一位成員，池全歸他。
      expect.objectContaining({ lineKey: "bonus_1", amountMinor: 1_192_500, explanation: expect.objectContaining({
        bonusKind: "team_performance", performancePeriod: "current_month", rounding: "nearest_ntd_dollar",
        revenueMinor: 38_850_000, poolAmountMinor: 1_192_500, scheduledDays: null, weightUnits: 1, weightedTotal: 1,
        formulaDetail: expect.stringContaining("max(0, NT$ 388,500 − NT$ 150,000) × 5%"),
      }) }),
    ]));
  });

  it("團體績效只按權重分，不看排班天數", async () => {
    const db = createDatabase(d1 as never);
    await db.delete(reportPayoutDaily);
    // 前月業績 NT$747,665、1.5%、保底 NT$300,000，權重 2／1／1。陳與林在 7 月一天班都沒排，陳也不在這次結算批次裡。
    await db.insert(reportPayoutDaily).values([{ scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-07-15", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 747_665, updatedByEmail: "eli-lin@ecotech.tw" }]);
    const created = await request("/hr/bonus/policies", "POST", {
      name: "權重分配", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "previous_month", ratePpm: 15_000, guaranteeMinor: 30_000_000, assignmentValidFrom: "2026-01-01",
      employeeAssignments: [{ employeeUserId: "dev-wang@ecotech.tw", weightUnits: 2 }, { employeeUserId: "dev-chen@ecotech.tw", weightUnits: 1 }, { employeeUserId: "dev-eli-lin@ecotech.tw", weightUnits: 1 }],
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", employeeUserIds: ["dev-wang@ecotech.tw", "dev-eli-lin@ecotech.tw"], requestId: "test-payroll-team-weight-only" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employeeUserId: string; lines: Array<{ amountMinor: number; explanation: Record<string, unknown> }> }>; warnings: string[] } };
    const share = (userId: string) => body.run.employees.find((employee) => employee.employeeUserId === userId)?.lines.find((line) => line.explanation.policyName === "權重分配");
    // (747,665 − 300,000) × 1.5% ÷ 4 × 2 = 3,357.4875，每個人最後才四捨五入到元 → 3,357。
    // 先把池捨入成 6,715 再分會變成 3,357.50，那是舊的錯誤算法。
    expect(share("dev-wang@ecotech.tw")).toMatchObject({ amountMinor: 335_700, explanation: expect.objectContaining({ poolAmountMinor: 671_500, weightUnits: 2, weightedTotal: 4, scheduledDays: null }) });
    // 林瑞翔是一般制，7 月一天班都沒排，照樣按權重 1 分到四分之一；陳不在這批也要算進分母。
    // 1,678.74375 → 1,679。
    expect(share("dev-eli-lin@ecotech.tw")).toMatchObject({ amountMinor: 167_900 });
    expect(body.run.warnings.some((warning) => warning.includes("權重分配") && warning.includes("沒有涵蓋通路的已發布排班"))).toBe(false);
  });

  it("多 Scope 的團體獎金各店獨立扣保底後再按權重分配", async () => {
    const created = await request("/hr/bonus/policies", "POST", {
      name: "跨店團體績效", scopeIds: ["cyberbiz:store:demo-ximen", "cyberbiz:store:demo-xinyi"], bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 50_000, guaranteeMinor: 15_000_000, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01",
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const db = createDatabase(d1 as never);
    await db.delete(reportPayoutDaily);
    // 王小明從沒在信義排班，信義的出金照樣算進團體業績。
    await db.insert(reportPayoutDaily).values([
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-01", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 3_885_000, updatedByEmail: "eli-lin@ecotech.tw" },
      { scopeId: "cyberbiz:store:demo-xinyi", businessDate: "2026-08-02", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 100_000, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-2026-08-wang-multiscope" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const crossStore = body.run.employees[0]!.lines.find((line) => line.explanation.policyName === "跨店團體績效");
    /*
     * 西門 388,500,000 分先扣 150,000,000 分後乘 5%，信義 10,000,000 分低於自己的保底，
     * 所以只有西門產生 18,675 元獎金；不能用兩店合計後只扣一次保底。
     */
    expect(crossStore?.explanation).toMatchObject({ revenueMinor: 398_500_000, revenueByScopeMinor: { "cyberbiz:store:demo-ximen": 388_500_000, "cyberbiz:store:demo-xinyi": 10_000_000 }, poolAmountMinor: 18_675_000, scheduledDays: null });
    expect(crossStore?.amountMinor).toBe(18_675_000);
  });

  it("多 Scope 同一天任一櫃點有出金時，不把另一櫃點的空缺誤報成缺業績", async () => {
    const created = await request("/hr/bonus/policies", "POST", {
      name: "跨店缺資料提醒", scopeIds: ["cyberbiz:store:demo-ximen", "cyberbiz:store:demo-xinyi"], bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 50_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01",
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const db = createDatabase(d1 as never);
    await db.delete(reportPayoutDaily);
    // 1～30 日只有西門有資料，信義整月沒有列；只有兩站都沒有資料的 31 日才應提醒。
    for (let index = 0; index < 30; index += 1) {
      await db.insert(reportPayoutDaily).values({
        scopeId: "cyberbiz:store:demo-ximen", businessDate: `2026-08-${String(index + 1).padStart(2, "0")}`, recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 100_000, updatedByEmail: "eli-lin@ecotech.tw",
      });
    }
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-multiscope-partial-payout" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ explanation: Record<string, unknown> }> }>; warnings: string[] } };
    const line = body.run.employees[0]!.lines.find((item) => item.explanation.policyName === "跨店缺資料提醒");
    expect(line?.explanation).toMatchObject({ revenueMinor: 300_000_000, revenueByScopeMinor: { "cyberbiz:store:demo-ximen": 300_000_000, "cyberbiz:store:demo-xinyi": 0 }, missingPayoutDates: ["2026-08-31"] });
    const warning = body.run.warnings.find((item) => item.includes("跨店缺資料提醒"));
    expect(warning).toContain("2026-08-31");
    expect(warning).not.toContain("2026-08-01");
  });

  it("多 Scope 的個人績效合計本人值班櫃點業績後只扣一次保底", async () => {
    const db = createDatabase(d1 as never);
    await db.insert(hrScheduleEntries).values({
      id: "test-schedule-entry-wang-xinyi-1", scheduleVersionId: "dev-schedule-2026-08-v1", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-xinyi", shiftVersionId: "dev-shift-booth-day-v1", workDate: "2026-08-01", startsAt: "2026-08-01 03:00:00", endsAt: "2026-08-01 11:00:00", standardMinutes: 480, breakMinutes: 0, createdBy: "dev-wang@ecotech.tw",
    });
    await db.delete(reportPayoutDaily);
    await db.insert(reportPayoutDaily).values([
      ...[1, 3, 5, 8, 10, 12, 15, 17, 19, 22, 24, 26, 29, 31].map((day) => ({
        scopeId: "cyberbiz:store:demo-ximen", businessDate: `2026-08-${String(day).padStart(2, "0")}`, recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 100_000, updatedByEmail: "eli-lin@ecotech.tw",
      })),
      { scopeId: "cyberbiz:store:demo-xinyi", businessDate: "2026-08-01", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 100_000, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const created = await request("/hr/bonus/policies", "POST", {
      name: "跨店個人績效", scopeIds: ["cyberbiz:store:demo-ximen", "cyberbiz:store:demo-xinyi"], bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 10_000, guaranteeMinor: 100_000_000, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01",
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-multiscope-individual-partial-payout" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ explanation: Record<string, unknown>; amountMinor: number }> }>; warnings: string[] } };
    const line = body.run.employees[0]!.lines.find((item) => item.explanation.policyName === "跨店個人績效");
    expect(line).toMatchObject({ amountMinor: 500_000, explanation: { revenueMinor: 150_000_000, revenueByScopeMinor: { "cyberbiz:store:demo-ximen": 140_000_000, "cyberbiz:store:demo-xinyi": 10_000_000 }, scheduledDays: 15, missingPayoutDates: [], formulaDetail: "max(0, NT$ 1,500,000 − NT$ 1,000,000) × 1% = NT$ 5,000（四捨五入至元）" } });
    expect(body.run.warnings.some((warning) => warning.includes("跨店個人績效") && warning.includes("缺少"))).toBe(false);
  });

  it("同一員工可套用多筆 policy，計薪時合併自動獎金", async () => {
    const db = createDatabase(d1 as never);
    await db.delete(reportPayoutDaily);
    // 8/1 有排班、8/2 沒有：團體算兩天，個人只算自己排到的 8/1。
    await db.insert(reportPayoutDaily).values([
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-01", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 300_000, updatedByEmail: "eli-lin@ecotech.tw" },
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-02", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 100_000, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const created = await request("/hr/bonus/policies", "POST", {
      name: "測試團體績效", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 33_333, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01",
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const createdBody = await created.json() as { policyVersionId: string };
    expect((await request(`/hr/bonus/policies/${createdBody.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-01-01" })).status).toBe(409);
    const individual = await request("/hr/bonus/policies", "POST", {
      name: "測試個人績效", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 10_000, guaranteeMinor: 0,
    });
    expect(individual.status, await individual.clone().text()).toBe(201);
    const individualBody = await individual.json() as { policyVersionId: string };
    expect((await request(`/hr/bonus/policies/${individualBody.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-01-01" })).status).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-2026-08-wang-multiple" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const lines = body.run.employees[0]!.lines;
    expect(lines).toEqual(expect.arrayContaining([
      // 兩個政策的業績都來自同一份出金表。團體 3.3333% × 整月 400,000 元；個人 1% × 自己排班日（14 天，只有 8/1 有出金）的 300,000 元。
      expect.objectContaining({ amountMinor: 1_333_300, explanation: expect.objectContaining({ policyName: "測試團體績效", revenueMinor: 40_000_000 }) }),
      expect.objectContaining({ amountMinor: 300_000, explanation: expect.objectContaining({ bonusKind: "individual_performance", revenueMinor: 30_000_000, scheduledDays: 14 }) }),
    ]));
  });

  it("並行套用同一 policy 的同一員工只成功一次，並行版本更新不覆寫彼此", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "競態 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0 });
    expect(created.status, await created.clone().text()).toBe(201);
    const policyVersionId = (await created.json() as { policyVersionId: string }).policyVersionId;
    const memberResponses = await Promise.all([
      request(`/hr/bonus/policies/${policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-01-01" }),
      request(`/hr/bonus/policies/${policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-01-01" }),
    ]);
    expect(memberResponses.map((response) => response.status).sort()).toEqual([201, 409]);
    const versionResponses = await Promise.all([
      request(`/hr/bonus/policies/${policyVersionId}`, "PATCH", { name: "競態 policy A", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 30_000, guaranteeMinor: 0, validFrom: "2026-02-01" }),
      request(`/hr/bonus/policies/${policyVersionId}`, "PATCH", { name: "競態 policy B", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 40_000, guaranteeMinor: 0, validFrom: "2026-02-01" }),
    ]);
    expect(versionResponses.filter((response) => response.status === 200)).toHaveLength(1);
    expect([400, 409]).toContain(versionResponses.find((response) => response.status !== 200)?.status);
  });

  it("policy 可以編輯並保留舊版本", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "可編輯 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(created.status, await created.clone().text()).toBe(201);
    const createdBody = await created.json() as { policyVersionId: string };
    const updated = await request(`/hr/bonus/policies/${createdBody.policyVersionId}`, "PATCH", { name: "已調整 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "previous_month", ratePpm: 30_000, guaranteeMinor: 500_000, validFrom: "2026-02-01" });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const updatedBody = await updated.json() as { versionNumber: number; policyVersionId: string };
    expect(updatedBody.versionNumber).toBe(2);
    const assignments = await (await request("/hr/bonus/assignments")).json() as { assignments: Array<{ policyVersionId: string; employeeUserId: string; assignment: { validFrom: string; validTo: string | null } }> };
    expect(assignments.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ policyVersionId: createdBody.policyVersionId, employeeUserId: "dev-wang@ecotech.tw", assignment: expect.objectContaining({ validFrom: "2026-01-01", validTo: "2026-02-01" }) }),
      expect.objectContaining({ policyVersionId: updatedBody.policyVersionId, employeeUserId: "dev-wang@ecotech.tw", assignment: expect.objectContaining({ validFrom: "2026-02-01", validTo: null }) }),
    ]));
    expect((await request(`/hr/bonus/policies/${createdBody.policyVersionId}`, "PATCH", { name: "過期版本不可編輯", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, validFrom: "2026-03-01" })).status).toBe(409);
    expect((await request(`/hr/bonus/policies/${createdBody.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-03-01" })).status).toBe(400);
    const policies = await (await request("/hr/bonus/policies")).json() as { policies: Array<{ policyVersionId: string; policyName: string; versionNumber: number; bonusKind: string; performancePeriod: string; ratePpm: number; guaranteeMinor: number }> };
    expect(policies.policies).toEqual(expect.arrayContaining([
      expect.objectContaining({ policyVersionId: updatedBody.policyVersionId, policyName: "已調整 policy", versionNumber: 2, bonusKind: "individual_performance", performancePeriod: "previous_month", ratePpm: 30_000, guaranteeMinor: 500_000 }),
    ]));
    expect(policies.policies.some((policy) => policy.policyVersionId === createdBody.policyVersionId)).toBe(false);
    const filtered = await (await request("/hr/bonus/policies?page=1&pageSize=10&search=%E5%B7%B2%E8%AA%BF%E6%95%B4&bonusKind=individual_performance")).json() as { policies: Array<{ policyVersionId: string }>; total: number; page: number; pageSize: number };
    expect(filtered).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    expect(filtered.policies).toEqual([expect.objectContaining({ policyVersionId: updatedBody.policyVersionId })]);
    const deleted = await request(`/hr/bonus/policies/${updatedBody.policyVersionId}`, "DELETE");
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    const deletedBody = await deleted.json() as { deleted: boolean };
    expect(deletedBody.deleted).toBe(true);
    expect((await request(`/hr/bonus/policies/${updatedBody.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-03-01" })).status).toBe(409);
    const activePolicies = await (await request("/hr/bonus/policies")).json() as { policies: Array<{ policyVersionId: string }> };
    expect(activePolicies.policies.some((policy) => policy.policyVersionId === createdBody.policyVersionId || policy.policyVersionId === updatedBody.policyVersionId)).toBe(false);
  });

  it("編輯個人績效獎金時可以調整套用員工", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "個人績效可調整員工", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(created.status, await created.clone().text()).toBe(201);
    const createdBody = await created.json() as { policyVersionId: string };
    const updated = await request(`/hr/bonus/policies/${createdBody.policyVersionId}`, "PATCH", { name: "個人績效可調整員工", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "individual_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, validFrom: "2026-02-01", employeeUserIds: ["dev-eli-lin@ecotech.tw"] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const updatedBody = await updated.json() as { policyVersionId: string };
    const assignments = await (await request("/hr/bonus/assignments")).json() as { assignments: Array<{ policyVersionId: string; employeeUserId: string; assignment: { validFrom: string; validTo: string | null } }> };
    expect(assignments.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ policyVersionId: createdBody.policyVersionId, employeeUserId: "dev-wang@ecotech.tw", assignment: expect.objectContaining({ validTo: "2026-02-01" }) }),
      expect.objectContaining({ policyVersionId: updatedBody.policyVersionId, employeeUserId: "dev-eli-lin@ecotech.tw", assignment: expect.objectContaining({ validFrom: "2026-02-01", validTo: null }) }),
    ]));
  });

  it("解除最新 policy 版本會回到上一版，成員期間一併還原", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "可解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(created.status, await created.clone().text()).toBe(201);
    const first = await created.json() as { policyVersionId: string };
    const updated = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "設錯的 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 90_000, guaranteeMinor: 0, validFrom: "2026-02-01" });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const second = await updated.json() as { policyVersionId: string };

    const voided = await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {});
    expect(voided.status, await voided.clone().text()).toBe(200);
    expect(await voided.json()).toMatchObject({ policyVersionId: second.policyVersionId, previousPolicyVersionId: first.policyVersionId, status: "voided" });

    const policies = await (await request("/hr/bonus/policies")).json() as { policies: Array<{ policyVersionId: string; versionNumber: number; ratePpm: number }> };
    expect(policies.policies).toEqual(expect.arrayContaining([expect.objectContaining({ policyVersionId: first.policyVersionId, versionNumber: 1, ratePpm: 20_000 })]));
    expect(policies.policies.some((policy) => policy.policyVersionId === second.policyVersionId)).toBe(false);

    // 上一版的成員在更新時被關到 2026-02-01；解除後要回到「還在套用」，而不是停在那天。
    const assignments = await (await request("/hr/bonus/assignments")).json() as { assignments: Array<{ policyVersionId: string; assignment: { validFrom: string; validTo: string | null } }> };
    expect(assignments.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ policyVersionId: first.policyVersionId, assignment: expect.objectContaining({ validFrom: "2026-01-01", validTo: null }) }),
    ]));
    expect(assignments.assignments.some((item) => item.policyVersionId === second.policyVersionId)).toBe(false);

    // 只剩第一版時沒有可以回去的上一版；重複解除也要擋下來。
    expect((await request(`/hr/bonus/policies/${first.policyVersionId}/void`, "POST", {})).status).toBe(409);
    expect((await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {})).status).toBe(409);

    // 編號取所有版本的最大值：已解除的第 2 版還佔著編號，重建時不能撞回去。
    const rebuilt = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "改對的 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 30_000, guaranteeMinor: 0, validFrom: "2026-02-01" });
    expect(rebuilt.status, await rebuilt.clone().text()).toBe(200);
    expect(await rebuilt.json()).toMatchObject({ versionNumber: 3 });
  });

  it("解除會還原成員原本的結束日，被移除的成員也回得來", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "成員期間 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0 });
    expect(created.status, await created.clone().text()).toBe(201);
    const first = await created.json() as { policyVersionId: string };
    // 這位成員本來就只套用到 2026-06-30；解除不可以把他變成無限期。
    const member = await request(`/hr/bonus/policies/${first.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-01-01", validTo: "2026-06-30" });
    expect(member.status, await member.clone().text()).toBe(201);

    // 更新時把他從清單拿掉：上一版的成員被關在 2026-02-01，新版本沒有他。
    const updated = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "成員期間 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, validFrom: "2026-02-01", employeeAssignments: [] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const second = await updated.json() as { policyVersionId: string };
    const closed = await (await request("/hr/bonus/assignments")).json() as { assignments: Array<{ policyVersionId: string; assignment: { validTo: string | null } }> };
    expect(closed.assignments.find((item) => item.policyVersionId === first.policyVersionId)?.assignment.validTo).toBe("2026-02-01");

    expect((await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {})).status).toBe(200);
    const restored = await (await request("/hr/bonus/assignments")).json() as { assignments: Array<{ policyVersionId: string; assignment: { validFrom: string; validTo: string | null } }> };
    expect(restored.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ policyVersionId: first.policyVersionId, assignment: expect.objectContaining({ validFrom: "2026-01-01", validTo: "2026-06-30" }) }),
    ]));
  });

  it("解除之後可以把同一位員工重新套用到回復的版本", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "重新套用 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0 });
    const first = await created.json() as { policyVersionId: string };
    const updated = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "重新套用 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, validFrom: "2026-02-01", employeeAssignments: [{ employeeUserId: "dev-wang@ecotech.tw", weightUnits: 1 }] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const second = await updated.json() as { policyVersionId: string };
    expect((await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {})).status).toBe(200);
    // 已解除版本上那筆成員還留著，但不該擋住重新套用。
    const reassigned = await request(`/hr/bonus/policies/${first.policyVersionId}/members`, "POST", { employeeUserId: "dev-wang@ecotech.tw", validFrom: "2026-02-01" });
    expect(reassigned.status, await reassigned.clone().text()).toBe(201);
  });

  it("解除與同一版本的並行編輯只有一邊成功，不會留下兩個有效版本", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "並行解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0 });
    const first = await created.json() as { policyVersionId: string };
    const second = await (await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "並行解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 40_000, guaranteeMinor: 0, validFrom: "2026-02-01" })).json() as { policyVersionId: string };
    const [voided, patched] = await Promise.all([
      request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {}),
      request(`/hr/bonus/policies/${second.policyVersionId}`, "PATCH", { name: "並行解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 50_000, guaranteeMinor: 0, validFrom: "2026-03-01" }),
    ]);
    expect([voided.status, patched.status].filter((status) => status === 200)).toHaveLength(1);
    // 列表只列每個 policy 目前生效的那一版；有兩個有效版本的話這裡會變成兩列，獎金就會發兩次。
    const policies = await (await request("/hr/bonus/policies?page=1&pageSize=50&search=%E4%B8%A6%E8%A1%8C%E8%A7%A3%E9%99%A4")).json() as { policies: Array<{ policyVersionId: string }> };
    expect(policies.policies).toHaveLength(1);
  });

  it("解除獎金版本之後，已試算的批次要重算才能結帳", async () => {
    const created = await request("/hr/bonus/policies", "POST", { name: "結帳前解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(created.status, await created.clone().text()).toBe(201);
    const first = await created.json() as { policyVersionId: string };
    const updated = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "結帳前解除 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 90_000, guaranteeMinor: 0, validFrom: "2026-02-01" });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const second = await updated.json() as { policyVersionId: string };
    const calculated = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-void-before-close" });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;

    expect((await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {})).status).toBe(200);
    /*
     * 試算是按解除前的獎金算的，直接結帳等於用已經作廢的規則發錢。解除會動到版本與
     * 成員的來源快照，所以這裡必須被既有的「來源已變更」比對擋下，逼使用者重新試算。
     */
    const close = await request(`/hr/payroll/runs/${runId}/close`, "POST", {});
    expect(close.status, await close.clone().text()).toBe(409);
  });

  it("只有已解除版本涵蓋的通路出金變動，不會擋住結帳", async () => {
    const db = createDatabase(d1 as never);
    const created = await request("/hr/bonus/policies", "POST", { name: "已解除通路 policy", scopeId: "cyberbiz:store:demo-ximen", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, employeeUserIds: ["dev-wang@ecotech.tw"], assignmentValidFrom: "2026-01-01" });
    expect(created.status, await created.clone().text()).toBe(201);
    const first = await created.json() as { policyVersionId: string };
    // 第二版換到信義店，解除之後信義店就跟這次薪資無關了。
    const updated = await request(`/hr/bonus/policies/${first.policyVersionId}`, "PATCH", { name: "已解除通路 policy", scopeId: "cyberbiz:store:demo-xinyi", bonusKind: "team_performance", performancePeriod: "current_month", ratePpm: 20_000, guaranteeMinor: 0, validFrom: "2026-02-01" });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const second = await updated.json() as { policyVersionId: string };
    expect((await request(`/hr/bonus/policies/${second.policyVersionId}/void`, "POST", {})).status).toBe(200);

    const calculated = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-voided-scope-close" });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    await db.insert(reportPayoutDaily).values([
      { scopeId: "cyberbiz:store:demo-xinyi", businessDate: "2026-08-03", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 999_000, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const close = await request(`/hr/payroll/runs/${runId}/close`, "POST", {});
    expect(close.status, await close.clone().text()).toBe(200);
  });

  it("支援人員可依序解除最新敘薪並保留每一版歷史", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "支援敘薪解除測試" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const path = `/hr/employments/${workerId}/worker-compensation`;
    const first = await request(path, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, note: "第一版" });
    expect(first.status, await first.clone().text()).toBe(201);
    const firstId = (await first.json() as { id: string }).id;
    const second = await request(path, "POST", { validFrom: "2026-10-01", payBasis: "daily", baseAmountMinor: 640_000, note: "第二版" });
    expect(second.status, await second.clone().text()).toBe(201);
    const secondId = (await second.json() as { id: string }).id;

    expect((await request(`${path}/${firstId}/void`, "POST", {})).status).toBe(409);
    expect((await request(`${path}/${secondId}/void`, "POST", {})).status).toBe(200);
    const restoredWorkers = await request(`/hr/schedule-workers?search=${encodeURIComponent("支援敘薪解除測試")}`);
    const restoredHistory = (await restoredWorkers.json() as { workers: Array<{ compensation: Array<{ id: string; validTo: string | null }> }> }).workers[0]?.compensation ?? [];
    expect(restoredHistory.find((version) => version.id === firstId)?.validTo).toBeNull();
    expect((await request(`${path}/${secondId}/void`, "POST", {})).status).toBe(409);
    const replacement = await request(path, "POST", { validFrom: "2026-10-01", payBasis: "daily", baseAmountMinor: 700_000, note: "第二版修正" });
    expect(replacement.status, await replacement.clone().text()).toBe(201);
    const replacementId = (await replacement.json() as { id: string }).id;
    expect((await request(`${path}/${replacementId}/void`, "POST", {})).status).toBe(200);
    expect((await request(`${path}/${firstId}/void`, "POST", {})).status).toBe(200);

    const workers = await request(`/hr/schedule-workers?search=${encodeURIComponent("支援敘薪解除測試")}`);
    const history = (await workers.json() as { workers: Array<{ compensation: Array<{ id: string; voidedAt: string | null; voidedBy: string | null }> }> }).workers[0]?.compensation ?? [];
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: firstId, voidedAt: expect.any(String), voidedBy: "dev-eli-lin@ecotech.tw" }),
      expect.objectContaining({ id: secondId, voidedAt: expect.any(String), voidedBy: "dev-eli-lin@ecotech.tw" }),
      expect.objectContaining({ id: replacementId, voidedAt: expect.any(String), voidedBy: "dev-eli-lin@ecotech.tw" }),
    ]));
    const firstRevision = await request(path, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 350_000, note: "第一版修正" });
    expect(firstRevision.status, await firstRevision.clone().text()).toBe(201);
  });

  it("已發布支援人員排班會在薪資結果中獨立列出，且依有效日薪計算", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "測試支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const compensation = await request(`/hr/employments/${workerId}/worker-compensation`, "POST", { validFrom: "2026-09-01", validTo: "2026-09-15", payBasis: "daily", baseAmountMinor: 320_000, note: "測試日薪" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const laterCompensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-15", payBasis: "daily", baseAmountMinor: 640_000, note: "測試調薪" });
    expect(laterCompensation.status, await laterCompensation.clone().text()).toBe(201);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    expect(scheduleResponse.status, await scheduleResponse.clone().text()).toBe(200);
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }>; version: { revision: number } | null };
    expect(schedule.shifts.length).toBeGreaterThan(0);
    const otherShiftResponse = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-xinyi", name: "支援人員混合據點班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00" }] });
    expect(otherShiftResponse.status, await otherShiftResponse.clone().text()).toBe(201);
    const otherShift = await otherShiftResponse.json() as { versionId: string };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedBody = await saved.json() as { id: string; revision: number };
    const updated = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedBody.id, revision: savedBody.revision, entries: [
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-xinyi", shiftVersionId: otherShift.versionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-16" },
    ] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const adjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: workerId, effectivePeriodKey: "2026-09", reason: "支援人員薪資調整", items: [
        { itemName: "交通補貼", amountMinor: 10_000 }, { itemName: "制服代扣", amountMinor: -5_000 },
      ],
    });
    expect(adjustment.status, await adjustment.clone().text()).toBe(201);
    const adjustmentId = (await adjustment.json() as { id: string }).id;
    const updatedAdjustment = await request(`/hr/payroll/adjustments/${adjustmentId}`, "PATCH", {
      employmentId: workerId, effectivePeriodKey: "2026-09", reason: "支援人員薪資調整已覆核", revision: 1, items: [
        { itemName: "交通補貼", amountMinor: 10_000 }, { itemName: "制服代扣", amountMinor: -5_000 },
      ],
    });
    expect(updatedAdjustment.status, await updatedAdjustment.clone().text()).toBe(200);
    const adjustmentList = await request("/hr/payroll/adjustments?effectivePeriodKey=2026-09");
    expect(adjustmentList.status, await adjustmentList.clone().text()).toBe(200);
    expect((await adjustmentList.json() as { adjustments: Array<{ employmentId: string; employeeName: string; items: Array<{ itemName: string }> }> }).adjustments)
      .toEqual(expect.arrayContaining([expect.objectContaining({ employmentId: workerId, employeeName: "測試支援人員", items: expect.arrayContaining([expect.objectContaining({ itemName: "交通補貼" }), expect.objectContaining({ itemName: "制服代扣" })]) })]));
    const db = createDatabase(d1 as never);
    await db.insert(hrCalendarDays).values({ date: "2026-09-03", dayType: "weekday", name: "災防停班", specialKind: "typhoon_stop", updatedBy: "dev-eli-lin@ecotech.tw" });
    await db.insert(hrCalendarDayScopes).values({ date: "2026-09-03", scopeId: "cyberbiz:store:demo-ximen" });
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], requestId: "test-payroll-worker-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; workers: Array<{ workerId: string; workerName: string; payBasis: string; scheduledDays: number; amountMinor: number; lines: Array<{ lineKey: string; direction: string; amountMinor: number; explanation: Record<string, unknown> }>; typhoonStopDays: number; typhoonStopPayMinor: number }> } };
    const workerResult = body.run.workers.find((item) => item.workerId === workerId);
    expect(workerResult).toMatchObject({ workerId, workerName: "測試支援人員", payBasis: "daily", scheduledDays: 2, amountMinor: 1_285_000, typhoonStopDays: 1, typhoonStopPayMinor: 320_000 });
    expect(workerResult?.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: "earning", amountMinor: 10_000, explanation: expect.objectContaining({ itemName: "交通補貼" }) }),
      expect.objectContaining({ direction: "deduction", amountMinor: 5_000, explanation: expect.objectContaining({ itemName: "制服代扣" }) }),
    ]));
    const records = await request(`/hr/payroll/records?periodKey=2026-09&personKind=worker&search=${encodeURIComponent("測試支援人員")}`);
    expect(records.status, await records.clone().text()).toBe(200);
    expect((await records.json() as { records: Array<{ personKind: string; personId: string; personName: string; payBasis: string; earningMinor: number; deductionMinor: number; netMinor: number }> }).records)
      .toEqual(expect.arrayContaining([expect.objectContaining({ personKind: "worker", personId: workerId, personName: "測試支援人員", payBasis: "daily", earningMinor: 1_290_000, deductionMinor: 5_000, netMinor: 1_285_000 })]));
    const detail = await request(`/hr/payroll/records/${body.run.runId}/worker/${workerId}`);
    expect(detail.status, await detail.clone().text()).toBe(200);
    expect((await detail.json() as { record: { earningMinor: number; deductionMinor: number; netMinor: number } }).record)
      .toMatchObject({ earningMinor: 1_290_000, deductionMinor: 5_000, netMinor: 1_285_000 });
    const approved = await request("/hr/payroll/records/approve", "POST", { records: [{ runId: body.run.runId, personKind: "worker", personId: workerId }] });
    expect(approved.status, await approved.clone().text()).toBe(200);
    const blockedAdjustment = await request("/hr/payroll/adjustments", "POST", {
      employmentId: workerId, effectivePeriodKey: "2026-09", reason: "已發放後不可加扣", items: [{ itemName: "不應建立", amountMinor: 100 }],
    });
    expect(blockedAdjustment.status).toBe(409);
  });

  it("舊共用版排班重新發布時按星期套用覆蓋人力，舊薪資快照不改寫", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"]) {
      expect((await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 160_000, note: "日型重套測試" })).status).toBe(201);
    }
    expect((await request("/hr/calendar/2026-09", "PUT", { days: [{ date: "2026-09-25", dayType: "holiday", name: "中秋節" }] })).status).toBe(200);
    const created = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "日型重套班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: 1 }] });
    expect(created.status, await created.clone().text()).toBe(201);
    const { id: templateId, versionId } = await created.json() as { id: string; versionId: string };
    const entries = ["2026-09-04", "2026-09-05", "2026-09-06", "2026-09-25"].flatMap((workDate) => ["dev-employment-chen", "dev-employment-wang"].map((employmentId) => ({ personKind: "employee", employmentId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: versionId, workDate })));
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedVersion = await saved.json() as { id: string; revision: number };
    type Run = { runId: string; employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: { scheduleAllocationDetails?: Array<{ date: string; requiredHeadcount: number; allocatedUnits: number }> } }> }> };
    const before = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], workerIds: [], requestId: "daytype-republish-before" });
    expect(before.status, await before.clone().text()).toBe(200);
    const beforeRun = (await before.json() as { run: Run }).run;
    expect(beforeRun.employees.every((employee) => employee.lines.find((line) => line.lineKey === "base_salary")?.amountMinor === 320_000)).toBe(true);
    const updated = await request(`/hr/shift-templates/${templateId}`, "PATCH", { scopeId: "cyberbiz:store:demo-ximen", name: "日型重套班", revision: 1, times: [
      { dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: 1 },
      { dayType: "saturday", startTime: "10:00", endTime: "19:00", requiredHeadcount: 2 },
      { dayType: "friday", startTime: "11:00", endTime: "20:00", requiredHeadcount: 2 },
    ] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const readSchedule = await (await request("/hr/schedules?periodKey=2026-09")).json() as { entries: Array<{ shiftVersionId: string; requiredHeadcount: number }> };
    expect(readSchedule.entries.every((entry) => entry.shiftVersionId === versionId && entry.requiredHeadcount === 1)).toBe(true);
    const republished = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedVersion.id, revision: savedVersion.revision, entries });
    expect(republished.status, await republished.clone().text()).toBe(200);
    const oldRun = (await (await request(`/hr/payroll/runs/${beforeRun.runId}`)).json() as { run: Run }).run;
    expect(oldRun.employees.every((employee) => employee.lines.find((line) => line.lineKey === "base_salary")?.amountMinor === 320_000)).toBe(true);
    expect((await request(`/hr/payroll/runs/${beforeRun.runId}/close`, "POST", {})).status).toBe(409);
    expect((await request(`/hr/payroll/runs/${beforeRun.runId}`, "DELETE")).status).toBe(200);
    const after = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], workerIds: [], requestId: "daytype-republish-after" });
    expect(after.status, await after.clone().text()).toBe(200);
    const afterRun = (await after.json() as { run: Run }).run;
    for (const employee of afterRun.employees) {
      const base = employee.lines.find((line) => line.lineKey === "base_salary")!;
      expect(base.amountMinor).toBe(560_000);
      expect(base.explanation.scheduleAllocationDetails).toEqual(expect.arrayContaining([
        ...["2026-09-04", "2026-09-05", "2026-09-25"].map((date) => expect.objectContaining({ date, requiredHeadcount: 2, allocatedUnits: 1 })),
        expect.objectContaining({ date: "2026-09-06", requiredHeadcount: 1, allocatedUnits: 0.5 }),
      ]));
    }
  });

  it("週四班別覆蓋使用需求人力快照，兩位有效員工各得一個完整薪資單位", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"] as const) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "假日需求人力分配測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const calendar = await request("/hr/calendar/2026-09", "PUT", { days: [{ date: "2026-09-03", dayType: "holiday", name: "假日增援" }] });
    expect(calendar.status, await calendar.clone().text()).toBe(200);
    const created = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "假日增援班", times: [
      { dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: 1 },
      { dayType: "thursday", startTime: "09:00", endTime: "18:00", requiredHeadcount: 2 },
    ] });
    expect(created.status, await created.clone().text()).toBe(201);
    const templateId = (await created.json() as { id: string }).id;
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ templateId: string; dayType: string; versionId: string; requiredHeadcount: number }> };
    const thursdayShift = schedule.shifts.find((shift) => shift.templateId === templateId && shift.dayType === "thursday");
    expect(thursdayShift).toMatchObject({ requiredHeadcount: 2 });
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: thursdayShift!.versionId, workDate: "2026-09-03", attendanceStatus: "present" },
      { personKind: "employee", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: thursdayShift!.versionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-holiday-headcount-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employmentId: string; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }>; warnings: string[] } };
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"]) {
      const base = body.run.employees.find((employee) => employee.employmentId === employmentId)?.lines.find((line) => line.lineKey === "base_salary");
      expect(base).toMatchObject({ amountMinor: 180_000 });
      expect((base?.explanation.scheduleAllocationDetails as Array<{ requiredHeadcount: number; assignedCount: number; effectiveCount: number; allocatedUnits: number; unitNumerator: number; unitDenominator: number }>)).toEqual(expect.arrayContaining([
        expect.objectContaining({ requiredHeadcount: 2, assignedCount: 2, effectiveCount: 2, allocatedUnits: 1, unitNumerator: 1, unitDenominator: 1 }),
      ]));
    }
    expect(body.run.warnings.some((warning) => warning.includes("已安排 2／需求 2 人"))).toBe(false);
  });

  it("支援人員付薪加班會依敘薪固定倍率進入薪資明細與歷史紀錄", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "付薪加班支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, overtimeRatePpm: 1_500_000, note: "固定加班倍率測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const overtime = await request("/hr/requests/overtime", "POST", { workerId, scopeId: "cyberbiz:store:demo-ximen", requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 20:00", settlementKind: "pay", reason: "支援人員固定倍率加班" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    const requests = await request("/hr/overtime");
    expect(requests.status, await requests.clone().text()).toBe(200);
    expect((await requests.json() as { requests: Array<{ request: { id: string; status: string }; workerId?: string }> }).requests).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, request: expect.objectContaining({ id: overtimeId, status: "approved" }) })]));
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: "test-payroll-worker-overtime-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; workers: Array<{ workerId: string; amountMinor: number; overtimeMinor?: number; overtimeSeconds?: number; overtimeExplanation?: Record<string, unknown> }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, amountMinor: 440_000, overtimeMinor: 120_000, overtimeSeconds: 7_200, overtimeExplanation: expect.objectContaining({ approvedRequests: 1, requestSnapshots: [expect.objectContaining({ id: overtimeId, scopeId: "cyberbiz:store:demo-ximen", ratePpm: 1_333_333, settlementKind: "pay" })], fixedOvertimeSnapshots: [expect.objectContaining({ overtimeRatePpm: 1_500_000 })] }) })]));
    const detail = await request(`/hr/payroll/records/${body.run.runId}/worker/${workerId}`);
    expect(detail.status, await detail.clone().text()).toBe(200);
    const detailBody = await detail.json() as { worker: { overtimeMinor?: number; overtimeSeconds?: number }; record: { earningMinor: number } };
    expect(detailBody.worker).toMatchObject({ overtimeMinor: 120_000, overtimeSeconds: 7_200 });
    expect(detailBody.record.earningMinor).toBe(440_000);
  });

  it("支援人員已核准付薪的未排班日加班仍計薪，且僅有加班也能列入試算", async () => {
    const scheduledWorkerResponse = await request("/hr/schedule-workers", "POST", { displayName: "未排班日加班支援人員甲" });
    expect(scheduledWorkerResponse.status, await scheduledWorkerResponse.clone().text()).toBe(201);
    const scheduledWorkerId = (await scheduledWorkerResponse.json() as { id: string }).id;
    const overtimeOnlyWorkerResponse = await request("/hr/schedule-workers", "POST", { displayName: "僅加班支援人員乙" });
    expect(overtimeOnlyWorkerResponse.status, await overtimeOnlyWorkerResponse.clone().text()).toBe(201);
    const overtimeOnlyWorkerId = (await overtimeOnlyWorkerResponse.json() as { id: string }).id;
    for (const workerId of [scheduledWorkerId, overtimeOnlyWorkerId]) {
      const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, overtimeRatePpm: 1_500_000, note: "未排班日付薪加班測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }

    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId: scheduledWorkerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const scheduledWorkerOvertime = await request("/hr/requests/overtime", "POST", { workerId: scheduledWorkerId, requestedStart: "2026-09-04 18:00", requestedEnd: "2026-09-04 20:00", settlementKind: "pay", reason: "未排班日加班" });
    expect(scheduledWorkerOvertime.status, await scheduledWorkerOvertime.clone().text()).toBe(201);
    const scheduledWorkerOvertimeId = (await scheduledWorkerOvertime.json() as { id: string }).id;
    const overtimeOnlyWorkerOvertime = await request("/hr/requests/overtime", "POST", { workerId: overtimeOnlyWorkerId, requestedStart: "2026-09-05 18:00", requestedEnd: "2026-09-05 20:00", settlementKind: "pay", reason: "本月僅有未排班日加班" });
    expect(overtimeOnlyWorkerOvertime.status, await overtimeOnlyWorkerOvertime.clone().text()).toBe(201);
    const overtimeOnlyWorkerOvertimeId = (await overtimeOnlyWorkerOvertime.json() as { id: string }).id;
    const requests = await request("/hr/overtime");
    expect(requests.status, await requests.clone().text()).toBe(200);
    expect((await requests.json() as { requests: Array<{ request: { id: string; settlementKind: string; status: string }; workerId?: string }> }).requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ workerId: scheduledWorkerId, request: expect.objectContaining({ id: scheduledWorkerOvertimeId, settlementKind: "pay", status: "approved" }) }),
      expect.objectContaining({ workerId: overtimeOnlyWorkerId, request: expect.objectContaining({ id: overtimeOnlyWorkerOvertimeId, settlementKind: "pay", status: "approved" }) }),
    ]));

    const candidates = await request("/hr/payroll/workers?periodKey=2026-09");
    expect(candidates.status, await candidates.clone().text()).toBe(200);
    expect((await candidates.json() as { workers: Array<{ id: string }> }).workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: scheduledWorkerId }),
      expect.objectContaining({ id: overtimeOnlyWorkerId }),
    ]));

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [scheduledWorkerId, overtimeOnlyWorkerId], requestId: "test-payroll-unscheduled-worker-overtime" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; payBasis: string; scheduledDays: number; amountMinor: number; overtimeMinor: number; overtimeSeconds: number }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ workerId: scheduledWorkerId, payBasis: "daily", scheduledDays: 1, amountMinor: 440_000, overtimeMinor: 120_000, overtimeSeconds: 7_200 }),
      expect.objectContaining({ workerId: overtimeOnlyWorkerId, payBasis: "daily", scheduledDays: 0, amountMinor: 120_000, overtimeMinor: 120_000, overtimeSeconds: 7_200 }),
    ]));
  });

  it("支援人員跨台北午夜的加班依每個日期分段計薪", async () => {
    const created = await request("/hr/schedule-workers", "POST", { displayName: "跨午夜加班支援人員" });
    expect(created.status, await created.clone().text()).toBe(201);
    const workerId = (await created.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "hourly", baseAmountMinor: 50_000, note: "跨午夜每日拆分測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: ["2026-09-03", "2026-09-04"].map((workDate) => ({ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate })) });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const overtime = await request("/hr/requests/overtime", "POST", { workerId, requestedStart: "2026-09-03T23:00", requestedEnd: "2026-09-04T01:00", settlementKind: "pay", reason: "台北午夜每日拆分" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: "test-payroll-worker-overtime-taipei-midnight" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; overtimeMinor: number; overtimeSeconds: number; overtimeExplanation: { calculationParts: Array<{ formula: string; amountMinor: number }> } }> } };
    const result = body.run.workers.find((worker) => worker.workerId === workerId);
    expect(result).toMatchObject({ workerId, overtimeMinor: 133_332, overtimeSeconds: 7_200 });
    expect(result?.overtimeExplanation.calculationParts).toEqual([
      expect.objectContaining({ formula: expect.stringContaining("2026-09-03"), amountMinor: 66_666 }),
      expect.objectContaining({ formula: expect.stringContaining("2026-09-04"), amountMinor: 66_666 }),
    ]);
  });

  it("已封存支援人員仍會結算封存前核准的加班", async () => {
    const created = await request("/hr/schedule-workers", "POST", { displayName: "封存前加班支援人員" });
    expect(created.status, await created.clone().text()).toBe(201);
    const workerId = (await created.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, overtimeRatePpm: 1_500_000, note: "封存前加班測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const overtime = await request("/hr/requests/overtime", "POST", { workerId, scopeId: "cyberbiz:store:demo-ximen", requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 20:00", settlementKind: "pay", reason: "封存前已核准加班" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const archived = await request(`/hr/schedule-workers/${workerId}`, "PATCH", { displayName: "已封存支援人員", active: false, revision: 1 });
    expect(archived.status, await archived.clone().text()).toBe(200);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: "test-payroll-archived-worker-overtime" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; workerName: string; amountMinor: number; overtimeMinor: number; overtimeSeconds: number }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, workerName: "已封存支援人員", amountMinor: 440_000, overtimeMinor: 120_000, overtimeSeconds: 7_200 })]));
  });

  it("支援人員加班跨薪資月份邊界時只計入本期涵蓋的時數", async () => {
    const workerResponse = await request("/hr/schedule-workers", "POST", { displayName: "跨月份加班支援人員" });
    expect(workerResponse.status, await workerResponse.clone().text()).toBe(201);
    const workerId = (await workerResponse.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "hourly", baseAmountMinor: 50_000, note: "跨月份加班邊界測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-01" },
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-30" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    for (const [requestedStart, requestedEnd] of [
      ["2026-08-31T23:00", "2026-09-01T01:00"],
      ["2026-09-30T23:00", "2026-10-01T01:00"],
    ]) {
      const overtime = await request("/hr/requests/overtime", "POST", { workerId, requestedStart, requestedEnd, settlementKind: "pay", reason: "跨薪資月份邊界" });
      expect(overtime.status, await overtime.clone().text()).toBe(201);
    }

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: "test-payroll-worker-overtime-period-boundaries" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; amountMinor: number; overtimeMinor: number; overtimeSeconds: number; overtimeExplanation: { requestSnapshots: Array<{ requestedStart: string; requestedEnd: string }> } }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({
      workerId, amountMinor: 933_332, overtimeMinor: 133_332, overtimeSeconds: 7_200,
      overtimeExplanation: expect.objectContaining({ requestSnapshots: expect.arrayContaining([
        expect.objectContaining({ requestedStart: "2026-08-31 15:00:00", requestedEnd: "2026-08-31 17:00:00" }),
        expect.objectContaining({ requestedStart: "2026-09-30 15:00:00", requestedEnd: "2026-09-30 17:00:00" }),
      ]) }),
    })]));
  });

  it("支援人員付薪加班可使用版本固定時薪，且申請人不能指定倍率", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "固定時薪加班支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const invalidCompensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, overtimeRatePpm: 1_500_000, overtimeHourlyMinor: 50_000, note: "互斥測試" });
    expect(invalidCompensation.status).toBe(400);
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, overtimeHourlyMinor: 50_000, note: "固定時薪測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-10" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const invalidOvertime = await request("/hr/requests/overtime", "POST", { workerId, requestedStart: "2026-09-10 18:00", requestedEnd: "2026-09-10 20:00", settlementKind: "pay", ratePpm: 1_500_000, reason: "不可自訂倍率" });
    expect(invalidOvertime.status).toBe(400);
    const overtime = await request("/hr/requests/overtime", "POST", { workerId, requestedStart: "2026-09-10 18:00", requestedEnd: "2026-09-10 20:00", settlementKind: "pay", reason: "固定時薪加班" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: "test-payroll-worker-fixed-hourly-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; amountMinor: number; overtimeMinor?: number; overtimeSeconds?: number; overtimeExplanation?: Record<string, unknown> }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, amountMinor: 420_000, overtimeMinor: 100_000, overtimeSeconds: 7_200, overtimeExplanation: expect.objectContaining({ fixedOvertimeSnapshots: [expect.objectContaining({ overtimeRatePpm: null, overtimeHourlyMinor: 50_000 })] }) })]));
  });

  it("需求1人但同班排2位日薪員工時，各得1/2本薪單位", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"] as const) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "多人班分配測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-shared-shift-daily-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employmentId: string; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }>; warnings: string[] } };
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"]) {
      const base = body.run.employees.find((employee) => employee.employmentId === employmentId)?.lines.find((line) => line.lineKey === "base_salary");
      expect(base).toMatchObject({ amountMinor: 90_000, explanation: expect.objectContaining({ formulaDetail: "日薪 NT$ 1,800 × 0.5 天 = NT$ 900" }) });
      expect((base?.explanation.scheduleAllocationDetails as Array<{ allocatedUnits: number; unitNumerator: number; unitDenominator: number }>)[0]).toMatchObject({ allocatedUnits: 0.5, unitNumerator: 1, unitDenominator: 2 });
    }
    expect(body.run.warnings).toEqual(expect.arrayContaining([expect.stringContaining("已安排 2／需求 1 人")]));
  });

  it("部分結算後同班打卡來源變更時，結帳會要求重新試算", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"] as const) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "部分結算出勤狀態快照測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const calculated = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-partial-allocation-snapshot-2026-09" });
    expect(calculated.status, await calculated.clone().text()).toBe(200);
    const runId = (await calculated.json() as { run: { runId: string } }).run.runId;
    const db = createDatabase(d1 as never);
    await db.insert(hrClockEvents).values({
      id: "shared-shift-wang-clock",
      employeeUserId: "dev-wang@ecotech.tw",
      employmentId: "dev-employment-wang",
      sourceKind: "manual",
      idempotencyKey: "shared-shift-wang-clock",
      eventKind: "clock_in",
      occurredAt: "2026-09-03 01:00:00",
    });
    const close = await request(`/hr/payroll/runs/${runId}/close`, "POST", {});
    expect(close.status, await close.clone().text()).toBe(409);
  });

  it("多人班月薪災防停班依需求人力單位池分配", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"] as const) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "月薪多人班災防停班測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const db = createDatabase(d1 as never);
    await db.insert(hrCalendarDays).values({ date: "2026-09-03", dayType: "weekday", name: "災防停班", specialKind: "typhoon_stop", updatedBy: "dev-eli-lin@ecotech.tw" });
    await db.insert(hrCalendarDayScopes).values({ date: "2026-09-03", scopeId: "cyberbiz:store:demo-ximen" });
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-shared-monthly-typhoon-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employmentId: string; earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"]) {
      const employee = body.run.employees.find((item) => item.employmentId === employmentId)!;
      expect(employee.earningMinor).toBe(3_000_000);
      expect(employee.lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ lineKey: "base_salary", amountMinor: 2_950_000 }),
        expect.objectContaining({ lineKey: "typhoon_stop_pay", amountMinor: 50_000 }),
      ]));
    }
  });

  it("明確標記未出勤者不取得固定薪資單位", async () => {
    for (const employmentId of ["dev-employment-chen", "dev-employment-wang"] as const) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "出勤狀態分配測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-04", attendanceStatus: "present" },
      { personKind: "employee", employmentId: "dev-employment-wang", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-04", attendanceStatus: "absent" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], requestId: "test-payroll-shared-shift-attendance-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employmentId: string; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const chenBase = body.run.employees.find((employee) => employee.employmentId === "dev-employment-chen")?.lines.find((line) => line.lineKey === "base_salary");
    const wangBase = body.run.employees.find((employee) => employee.employmentId === "dev-employment-wang")?.lines.find((line) => line.lineKey === "base_salary");
    expect(chenBase).toMatchObject({ amountMinor: 180_000 });
    expect((chenBase?.explanation.scheduleAllocationDetails as Array<{ attendanceStatus: string; allocatedUnits: number }>)[0]).toMatchObject({ attendanceStatus: "present", allocatedUnits: 1 });
    expect(wangBase).toMatchObject({ amountMinor: 0 });
    expect((wangBase?.explanation.scheduleAllocationDetails as Array<{ attendanceStatus: string; allocatedUnits: number }>)[0]).toMatchObject({ attendanceStatus: "absent", allocatedUnits: 0 });
  });

  it("支援人員沒有排班時，特殊上班日月／日薪仍可計入薪資", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "無排班特殊日支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 320_000, note: "無排班特殊日測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "無排班特殊日倍率", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_500_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleId = (await rule.json() as { id: string }).id;
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId, assignments: [{ workerId, workDate: "2026-09-03", allowanceQuantities: [] }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], requestId: "test-payroll-worker-special-no-schedule-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; workerName: string; payBasis: string; scheduledDays: number; amountMinor: number }> } };
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, workerName: "無排班特殊日支援人員", payBasis: "daily", scheduledDays: 1, amountMinor: 480_000 })]));
  });

  it("同班員工打卡不會排除支援人員單位，部分結算仍保存指定範圍", async () => {
    const firstWorkerResponse = await request("/hr/schedule-workers", "POST", { displayName: "指定支援人員甲" });
    const secondWorkerResponse = await request("/hr/schedule-workers", "POST", { displayName: "未指定支援人員乙" });
    expect(firstWorkerResponse.status, await firstWorkerResponse.clone().text()).toBe(201);
    expect(secondWorkerResponse.status, await secondWorkerResponse.clone().text()).toBe(201);
    const firstWorkerId = (await firstWorkerResponse.json() as { id: string }).id;
    const secondWorkerId = (await secondWorkerResponse.json() as { id: string }).id;
    for (const [workerId, amountMinor] of [[firstWorkerId, 320_000], [secondWorkerId, 400_000]] as const) {
      const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: amountMinor, note: "指定支援人員測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }> };
    expect(schedule.shifts.length).toBeGreaterThan(0);
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId: firstWorkerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId: secondWorkerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const attendanceDb = createDatabase(d1 as never);
    await attendanceDb.insert(hrClockEvents).values({
      id: "shared-shift-employee-clock",
      employeeUserId: "dev-chen@ecotech.tw",
      employmentId: "dev-employment-chen",
      sourceKind: "manual",
      idempotencyKey: "shared-shift-employee-clock",
      eventKind: "clock_in",
      occurredAt: "2026-09-03 01:00:00",
    });
    expect(d1.sqlite.prepare("SELECT count(*) AS count, count(DISTINCT shift_group_id) AS groups, min(required_headcount) AS required, min(attendance_status) AS status FROM hr_schedule_worker_entries WHERE work_date=?").get("2026-09-03")).toEqual({ count: 2, groups: 1, required: 1, status: "scheduled" });

    const candidates = await request("/hr/payroll/workers?periodKey=2026-09");
    expect(candidates.status, await candidates.clone().text()).toBe(200);
    expect((await candidates.json() as { workers: Array<{ id: string; displayName: string }> }).workers).toEqual(expect.arrayContaining([
      { id: firstWorkerId, displayName: "指定支援人員甲" },
      { id: secondWorkerId, displayName: "未指定支援人員乙" },
    ]));

    const selected = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [firstWorkerId], requestId: "test-payroll-selected-worker-2026-09" });
    expect(selected.status, await selected.clone().text()).toBe(200);
    const selectedBody = await selected.json() as { run: { runId: string; runName: string; workers: Array<{ workerId: string; workerName: string; amountMinor: number }> } };
    expect(selectedBody.run.runName).toBe("指定支援人員甲");
    expect(selectedBody.run.workers).toEqual([{ workerId: firstWorkerId, workerName: "指定支援人員甲", amountMinor: 106_667, payBasis: "daily", scheduledDays: 1, typhoonStopDays: 0, typhoonStopPayMinor: 0, compensationVersionId: expect.any(String), lines: [expect.objectContaining({ lineKey: "base_salary", direction: "earning", amountMinor: 106_667 })], scheduleAllocationDetails: [expect.objectContaining({ assignedCount: 3, effectiveCount: 3, unitNumerator: 1, unitDenominator: 3, allocatedUnits: 1 / 3 })] }]);
    const calculationInput = d1.sqlite.prepare("SELECT calculation_input_json AS calculationInputJson FROM hr_payroll_runs WHERE id=?").get(selectedBody.run.runId) as { calculationInputJson: string };
    expect(JSON.parse(calculationInput.calculationInputJson)).toEqual(expect.objectContaining({ employeeUserIds: [], workerIds: [firstWorkerId] }));
    const exclusions = await request("/hr/payroll/candidate-exclusions?periodKey=2026-09");
    expect(exclusions.status, await exclusions.clone().text()).toBe(200);
    expect((await exclusions.json() as { workerIds: string[] }).workerIds).toContain(firstWorkerId);
    const secondSelected = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [secondWorkerId], requestId: "test-payroll-selected-worker-2026-09-second" });
    expect(secondSelected.status, await secondSelected.clone().text()).toBe(200);
    expect((await secondSelected.json() as { run: { runName: string; workers: Array<{ workerId: string; workerName: string }> } }).run).toMatchObject({ runName: "未指定支援人員乙", workers: [expect.objectContaining({ workerId: secondWorkerId, workerName: "未指定支援人員乙" })] });
    const closed = await request(`/hr/payroll/runs/${selectedBody.run.runId}/close`, "POST", {});
    expect(closed.status, await closed.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT worker_id AS workerId FROM hr_payroll_closed_workers WHERE payroll_run_id=? AND worker_id=?").get(selectedBody.run.runId, firstWorkerId)).toEqual({ workerId: firstWorkerId });
    const duplicate = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [firstWorkerId], requestId: "test-payroll-selected-worker-2026-09-duplicate" });
    expect(duplicate.status, await duplicate.clone().text()).toBe(409);

    const employeesOnly = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-eli-lin@ecotech.tw"], workerIds: [], requestId: "test-payroll-exclude-workers-2026-09" });
    expect(employeesOnly.status, await employeesOnly.clone().text()).toBe(200);
    expect((await employeesOnly.json() as { run: { workers: unknown[] } }).run.workers).toEqual([]);
  });

  it.each([
    { baseAmounts: [1, 1, 1], expectedAmounts: [0, 1, 1] },
    { baseAmounts: [2, 2, 2], expectedAmounts: [1, 1, 2] },
    { baseAmounts: [1, 2, 3], expectedAmounts: [1, 1, 2] },
    { baseAmounts: [0, 1, 1], expectedAmounts: [0, 0, 1] },
  ])("需求2人排3位支援人員時按同班總額捨入，日薪 $baseAmounts", async ({ baseAmounts, expectedAmounts }) => {
    const workerIds: string[] = [];
    for (const [index, name] of ["分數薪資支援甲", "分數薪資支援乙", "分數薪資支援丙"].entries()) {
      const worker = await request("/hr/schedule-workers", "POST", { displayName: name });
      expect(worker.status, await worker.clone().text()).toBe(201);
      const workerId = (await worker.json() as { id: string }).id;
      workerIds.push(workerId);
      const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: baseAmounts[index], note: "分數薪資捨入測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const shift = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "分數薪資捨入班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", breakMinutes: 60, requiredHeadcount: 2 }] });
    expect(shift.status, await shift.clone().text()).toBe(201);
    const shiftVersionId = (await shift.json() as { versionId: string }).versionId;
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: workerIds.map((workerId) => ({ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-03" })) });
    expect(saved.status, await saved.clone().text()).toBe(200);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds, requestId: "test-payroll-worker-fractional-rounding-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; workers: Array<{ workerId: string; amountMinor: number; scheduleAllocationDetails: Array<{ unitNumerator: number; unitDenominator: number }> }> } };
    expect(body.run.workers).toHaveLength(3);
    expect(body.run.workers.map((worker) => worker.amountMinor).sort((left, right) => left - right)).toEqual(expectedAmounts);
    expect(body.run.workers.reduce((sum, worker) => sum + worker.amountMinor, 0)).toBe(Math.round(baseAmounts.reduce((sum, amount) => sum + amount, 0) * 2 / 3));
    expect(body.run.workers.every((worker) => worker.scheduleAllocationDetails[0]?.unitNumerator === 2 && worker.scheduleAllocationDetails[0]?.unitDenominator === 3)).toBe(true);
    expect((await request(`/hr/payroll/runs/${body.run.runId}`, "DELETE")).status).toBe(200);
    // 逐人、反序試算必須取得相同餘數；先前批次的排除名單不能改變後面的人分得多少。
    for (const [index, workerId] of [...workerIds].reverse().entries()) {
      const selected = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], workerIds: [workerId], requestId: `test-payroll-worker-rounding-selected-${index}` });
      expect(selected.status, await selected.clone().text()).toBe(200);
      const selectedBody = await selected.json() as { run: { workers: Array<{ workerId: string; amountMinor: number }> } };
      expect(selectedBody.run.workers).toEqual([expect.objectContaining({ workerId, amountMinor: body.run.workers.find((worker) => worker.workerId === workerId)!.amountMinor })]);
    }
  });

  it("日薪員工與支援人員同班共用捨入總額，不因分批選人改變", async () => {
    const employeeIds = ["dev-employment-chen", "dev-employment-wang"];
    for (const employmentId of employeeIds) {
      const compensation = await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 1, note: "混合人員捨入測試" });
      expect(compensation.status, await compensation.clone().text()).toBe(201);
    }
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "混合班捨入支援" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    expect((await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 1, note: "混合人員捨入測試" })).status).toBe(201);
    const shift = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "混合人員捨入班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: 2 }] });
    expect(shift.status, await shift.clone().text()).toBe(201);
    const shiftVersionId = (await shift.json() as { versionId: string }).versionId;
    expect((await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      ...employeeIds.map((employmentId) => ({ personKind: "employee", employmentId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-03" })),
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-03" },
    ] })).status).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"], workerIds: [workerId], requestId: "test-payroll-mixed-rounding" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    type MixedRun = { runId: string; employees: Array<{ employmentId: string; lines: Array<{ lineKey: string; amountMinor: number }> }>; workers: Array<{ workerId: string; amountMinor: number }> };
    const { run } = await payroll.json() as { run: MixedRun };
    const amounts = [...run.employees.map((employee) => employee.lines.find((line) => line.lineKey === "base_salary")!.amountMinor), run.workers[0]!.amountMinor];
    expect(amounts.sort((left, right) => left - right)).toEqual([0, 1, 1]);
    expect((await request(`/hr/payroll/runs/${run.runId}`, "DELETE")).status).toBe(200);
    const selected = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-wang@ecotech.tw"], workerIds: [], requestId: "test-payroll-mixed-rounding-selected" });
    expect(selected.status, await selected.clone().text()).toBe(200);
    const selectedRun = (await selected.json() as { run: MixedRun }).run;
    expect(selectedRun.employees[0]!.lines.find((line) => line.lineKey === "base_salary")!.amountMinor).toBe(run.employees.find((employee) => employee.employmentId === "dev-employment-wang")!.lines.find((line) => line.lineKey === "base_salary")!.amountMinor);
    expect((await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-02", payBasis: "daily", baseAmountMinor: 2, note: "未選取員工調薪" })).status).toBe(201);
    const staleEmployeePeer = await request(`/hr/payroll/runs/${selectedRun.runId}/close`, "POST", {});
    expect(staleEmployeePeer.status).toBe(409);
    expect(await staleEmployeePeer.text()).toContain("薪資試算來源已變更");
    expect((await request(`/hr/payroll/runs/${selectedRun.runId}`, "DELETE")).status).toBe(200);
    const recalculated = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: ["dev-wang@ecotech.tw"], workerIds: [], requestId: "test-payroll-mixed-rounding-recalculated" });
    expect(recalculated.status, await recalculated.clone().text()).toBe(200);
    const recalculatedRun = (await recalculated.json() as { run: MixedRun }).run;
    expect((await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-02", payBasis: "daily", baseAmountMinor: 2, note: "未選取支援人員調薪" })).status).toBe(201);
    const staleWorkerPeer = await request(`/hr/payroll/runs/${recalculatedRun.runId}/close`, "POST", {});
    expect(staleWorkerPeer.status).toBe(409);
    expect(await staleWorkerPeer.text()).toContain("薪資試算來源已變更");
  });

  it("支援人員可選時薪，並依排班快照的工作時數扣除休息時間計算", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "時薪支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const monthly = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 500_000, note: "不應接受月薪" });
    expect(monthly.status, await monthly.clone().text()).toBe(400);
    const daily = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-08-01", payBasis: "daily", baseAmountMinor: 320_000, note: "先建立日薪版本" });
    expect(daily.status, await daily.clone().text()).toBe(201);
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "hourly", baseAmountMinor: 50_000, note: "測試時薪" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const shift = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "時薪休息班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", breakMinutes: 60 }] });
    expect(shift.status, await shift.clone().text()).toBe(201);
    const shiftVersionId = (await shift.json() as { versionId: string }).versionId;
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-04" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], requestId: "test-payroll-worker-hourly-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; workers: Array<{ workerId: string; payBasis: string; scheduledDays: number; amountMinor: number; scheduleAllocationDetails: Array<{ date: string; payBasis?: string | null; scheduledHours?: number; payableHours?: number }> }> } };
    // 09:00–18:00 扣 60 分鐘休息＝8 小時；兩天 × NT$500／時。
    expect(body.run.workers).toEqual(expect.arrayContaining([expect.objectContaining({
      workerId, payBasis: "hourly", scheduledDays: 2, amountMinor: 800_000,
      scheduleAllocationDetails: expect.arrayContaining([
        expect.objectContaining({ date: "2026-09-03", payBasis: "hourly", scheduledHours: 8, payableHours: 8 }),
        expect.objectContaining({ date: "2026-09-04", payBasis: "hourly", scheduledHours: 8, payableHours: 8 }),
      ]),
    })]));
    const detail = await request(`/hr/payroll/records/${body.run.runId}/worker/${workerId}`);
    expect(detail.status, await detail.clone().text()).toBe(200);
    expect((await detail.json() as { worker: { scheduleAllocationDetails: Array<{ date: string; payBasis?: string | null; scheduledHours?: number; payableHours?: number }> } }).worker.scheduleAllocationDetails).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: "2026-09-03", payBasis: "hourly", scheduledHours: 8, payableHours: 8 }),
      expect.objectContaining({ date: "2026-09-04", payBasis: "hourly", scheduledHours: 8, payableHours: 8 }),
    ]));
  });

  it("支援人員同櫃點重疊班的時薪只計一次重疊時數", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "重疊班時薪支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    expect((await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "hourly", baseAmountMinor: 50_000, note: "重疊班去重測試" })).status).toBe(201);
    const early = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "重疊測試早班", times: [{ dayType: "weekday", startTime: "10:00", endTime: "19:30" }] });
    const late = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "重疊測試晚班", times: [{ dayType: "weekday", startTime: "13:00", endTime: "21:30" }] });
    expect(early.status, await early.clone().text()).toBe(201);
    expect(late.status, await late.clone().text()).toBe(201);
    const earlyShiftVersionId = (await early.json() as { versionId: string }).versionId;
    const lateShiftVersionId = (await late.json() as { versionId: string }).versionId;
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: earlyShiftVersionId, workDate: "2026-09-03" },
      { personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: lateShiftVersionId, workDate: "2026-09-03" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], requestId: "test-payroll-worker-overlap-hourly" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { workers: Array<{ workerId: string; amountMinor: number; scheduleAllocationDetails: Array<{ scheduledHours?: number; payableHours?: number; overlapDeductedHours?: number }> }> } };
    const result = body.run.workers.find((item) => item.workerId === workerId)!;
    expect(result.amountMinor).toBe(575_000);
    expect(result.scheduleAllocationDetails.reduce((sum, item) => sum + (item.payableHours ?? 0), 0)).toBe(11.5);
    expect(result.scheduleAllocationDetails.reduce((sum, item) => sum + (item.overlapDeductedHours ?? 0), 0)).toBe(6.5);
  });

  it("支援人員時薪套用特殊上班日倍率時仍依排班工時計算", async () => {
    const worker = await request("/hr/schedule-workers", "POST", { displayName: "特殊日時薪支援人員" });
    expect(worker.status, await worker.clone().text()).toBe(201);
    const workerId = (await worker.json() as { id: string }).id;
    const compensation = await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "hourly", baseAmountMinor: 50_000, note: "特殊日時薪測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const shift = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "特殊日時薪班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", breakMinutes: 60 }] });
    expect(shift.status, await shift.clone().text()).toBe(201);
    const shiftVersionId = (await shift.json() as { versionId: string }).versionId;
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "特殊日時薪倍率", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 2_000_000, overtimeRules: [], allowances: [{ itemName: "餐費補貼", unitAmountMinor: 10_000 }, { itemName: "交通補貼", unitAmountMinor: 20_000 }] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string; versionId: string };
    const versionId = ruleBody.versionId;
    const listedRules = await (await request("/hr/special-workdays/rules")).json() as { rules: Array<{ versions: Array<{ id: string; allowances: Array<{ id: string }> }> }> };
    const allowances = listedRules.rules.flatMap((item) => item.versions).find((version) => version.id === versionId)!.allowances;
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ workerId, workDate: "2026-09-03", allowanceQuantities: [{ allowanceId: allowances[0]!.id, quantity: 1 }, { allowanceId: allowances[1]!.id, quantity: 3 }] }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: [], requestId: "test-payroll-worker-hourly-special-multiplier-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; workers: Array<{ workerId: string; payBasis: string; scheduledDays: number; amountMinor: number; lines: Array<{ lineKey: string; direction: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    // 09:00–18:00 扣 60 分鐘休息＝8 小時；NT$500／時 × 2 倍 + 餐費 1 次 + 交通補貼 3 次。
    const workerResult = body.run.workers.find((worker) => worker.workerId === workerId);
    expect(workerResult).toMatchObject({ payBasis: "hourly", scheduledDays: 1, amountMinor: 870_000 });
    expect(workerResult?.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", direction: "earning", amountMinor: 400_000 }),
      expect.objectContaining({ lineKey: "special_workday", direction: "earning", amountMinor: 400_000, explanation: expect.objectContaining({ ruleNames: ["特殊日時薪倍率"] }) }),
      expect.objectContaining({ direction: "earning", amountMinor: 10_000, explanation: expect.objectContaining({ itemName: "餐費補貼", ruleName: "特殊日時薪倍率" }) }),
      expect.objectContaining({ direction: "earning", amountMinor: 60_000, explanation: expect.objectContaining({ itemName: "交通補貼", ruleName: "特殊日時薪倍率" }) }),
    ]));
    expect(workerResult?.lines.reduce((sum, line) => sum + (line.direction === "deduction" ? -line.amountMinor : line.amountMinor), 0)).toBe(870_000);
    const detailResponse = await request(`/hr/payroll/records/${body.run.runId}/worker/${workerId}`);
    expect(detailResponse.status, await detailResponse.clone().text()).toBe(200);
    const detailBody = await detailResponse.json() as { worker: { lines: Array<{ lineKey: string; direction: string; amountMinor: number }> } };
    expect(detailBody.worker.lines).toEqual(workerResult?.lines);
  });

  it("封存員工的已發布排班可查且不會在儲存其他排班時被刪除", async () => {
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    expect(scheduleResponse.status, await scheduleResponse.clone().text()).toBe(200);
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }>; version: { id: string; revision: number } | null };
    expect(schedule.shifts.length).toBeGreaterThan(0);
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedBody = await saved.json() as { id: string; revision: number };
    const profile = await (await request("/hr/employees/dev-chen@ecotech.tw")).json() as { employee: { revision: number } };
    const archived = await request("/hr/employments/dev-employment-chen/archive", "POST", { revision: profile.employee.revision });
    expect(archived.status, await archived.clone().text()).toBe(200);
    const history = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { entries: Array<{ employmentId: string; archivedAt: string | null }> };
    expect(history.entries).toEqual(expect.arrayContaining([expect.objectContaining({ employmentId: "dev-employment-chen", archivedAt: expect.any(String) })]));
    const updated = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedBody.id, revision: savedBody.revision, entries: [] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_schedule_entries WHERE schedule_version_id=? AND employment_id=?").get(savedBody.id, "dev-employment-chen")).toEqual({ count: 1 });
  });

  it.each([
    { workDate: "2026-09-03", employeePeers: false, originalHeadcount: 1, requiredHeadcount: 2, scenario: "mixed" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 1, requiredHeadcount: 2, scenario: "mixed" },
    { workDate: "2026-09-03", employeePeers: true, originalHeadcount: 1, requiredHeadcount: 2, scenario: "mixed" },
    { workDate: "2026-09-05", employeePeers: true, originalHeadcount: 1, requiredHeadcount: 2, scenario: "mixed" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 3, requiredHeadcount: 1, scenario: "mixed" },
    { workDate: "2026-09-05", employeePeers: true, originalHeadcount: 3, requiredHeadcount: 1, scenario: "mixed" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 1, requiredHeadcount: 2, scenario: "allFrozen" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 3, requiredHeadcount: 1, scenario: "allFrozen" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 3, requiredHeadcount: 1, scenario: "unarchived" },
    { workDate: "2026-09-05", employeePeers: true, originalHeadcount: 1, requiredHeadcount: 2, scenario: "invited" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 3, requiredHeadcount: 1, scenario: "preparingReactivation" },
    { workDate: "2026-09-05", employeePeers: false, originalHeadcount: 3, requiredHeadcount: 1, scenario: "allocationReactivation" },
    { workDate: "2026-09-05", employeePeers: true, originalHeadcount: 1, requiredHeadcount: 2, scenario: "invitedUnselectedWorker" },
  ])("重新發布 $workDate（正式員工同班：$employeePeers，人力 $originalHeadcount→$requiredHeadcount，$scenario）時封存支援的舊群組仍參與同班單位池", async ({ workDate, employeePeers, originalHeadcount, requiredHeadcount, scenario }) => {
    const workerIds: string[] = [];
    for (const name of ["封存同班甲", "活動同班乙", "活動同班丙"]) {
      const worker = await request("/hr/schedule-workers", "POST", { displayName: name });
      expect(worker.status, await worker.clone().text()).toBe(201);
      const workerId = (await worker.json() as { id: string }).id;
      workerIds.push(workerId);
      expect((await request(`/hr/schedule-workers/${workerId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 300_000, note: "封存同班單位池" })).status).toBe(201);
    }
    const shift = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-ximen", name: "封存同班", times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: originalHeadcount }] });
    expect(shift.status, await shift.clone().text()).toBe(201);
    const { id: templateId, versionId } = await shift.json() as { id: string; versionId: string };
    const employmentIds = ["dev-employment-chen", "dev-employment-wang"];
    if (scenario === "invited" || scenario === "invitedUnselectedWorker") d1.sqlite.prepare("UPDATE users SET status='invited' WHERE id IN ('dev-chen@ecotech.tw','dev-wang@ecotech.tw')").run();
    if (employeePeers) for (const employmentId of employmentIds) {
      expect((await request(`/hr/employments/${employmentId}/compensation`, "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 300_000, note: "封存同班單位池" })).status).toBe(201);
      expect((await request(`/hr/employments/${employmentId}/attendance-mode`, "PATCH", { attendanceMode: "scheduled", revision: 1 })).status).toBe(200);
    }
    const workerEntries = workerIds.map((workerId) => ({ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: versionId, workDate }));
    const entries = employeePeers ? [workerEntries[0]!, ...employmentIds.map((employmentId) => ({ personKind: "employee", employmentId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: versionId, workDate }))] : workerEntries;
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedVersion = await saved.json() as { id: string; revision: number };
    const archivedEntry = d1.sqlite.prepare("SELECT * FROM hr_schedule_worker_entries WHERE worker_id=? AND work_date=?").get(workerIds[0]!, workDate);
    expect((await request(`/hr/schedule-workers/${workerIds[0]}`, "PATCH", { displayName: "封存同班甲", active: false, revision: 1 })).status).toBe(200);
    expect((await request(`/hr/shift-templates/${templateId}`, "PATCH", { scopeId: "cyberbiz:store:demo-ximen", name: "封存同班", revision: 1, times: [
      { dayType: "weekday", startTime: "09:00", endTime: "18:00", requiredHeadcount: workDate === "2026-09-03" ? requiredHeadcount : originalHeadcount },
      { dayType: "saturday", startTime: "09:00", endTime: "18:00", requiredHeadcount },
    ] })).status).toBe(200);
    const republished = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedVersion.id, revision: savedVersion.revision, entries: entries.slice(1) });
    expect(republished.status, await republished.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT * FROM hr_schedule_worker_entries WHERE worker_id=? AND work_date=?").get(workerIds[0]!, workDate)).toEqual(archivedEntry);
    if (scenario === "allFrozen") for (const workerId of workerIds.slice(1)) {
      expect((await request(`/hr/schedule-workers/${workerId}`, "PATCH", { displayName: "活動同班", active: false, revision: 1 })).status).toBe(200);
    }
    if (scenario === "unarchived") expect((await request(`/hr/schedule-workers/${workerIds[0]}`, "PATCH", { displayName: "封存同班甲", active: true, revision: 2 })).status).toBe(200);
    if (scenario === "preparingReactivation" || scenario === "allocationReactivation") {
      let reactivated = false;
      await expect(calculateHrPayroll(createDatabase(d1 as never), { periodKey: "2026-09", employeeUserIds: [], workerIds: workerIds.slice(1), requestId: scenario }, { id: "dev-eli-lin@ecotech.tw", email: "eli-lin@ecotech.tw" }, {
        onProgress: async ({ phase }) => {
          const targetPhase = scenario === "preparingReactivation" ? "preparing" : "calculating_workers";
          if (!reactivated && phase === targetPhase) {
            reactivated = true;
            expect((await request(`/hr/schedule-workers/${workerIds[0]}`, "PATCH", { displayName: "封存同班甲", active: true, revision: 2 })).status).toBe(200);
          }
        },
      })).rejects.toMatchObject({ status: 409 });
      expect(reactivated).toBe(true);
      expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_runs WHERE request_id=?").get(scenario)).toEqual({ count: 0 });
      return;
    }
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", employeeUserIds: employeePeers ? ["dev-chen@ecotech.tw", "dev-wang@ecotech.tw"] : [], workerIds: scenario === "invitedUnselectedWorker" ? [] : employeePeers ? workerIds.slice(0, 1) : workerIds, requestId: `archived-group-${workDate}-${employeePeers}` });
    if (scenario === "allFrozen" || scenario === "unarchived") {
      expect(payroll.status, await payroll.clone().text()).toBe(409);
      expect(await payroll.text()).toContain("同班排班需求人力快照不一致");
      return;
    }
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const { run } = await payroll.json() as { run: { runId: string; employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }>; workers: Array<{ amountMinor: number; scheduleAllocationDetails: Array<{ requiredHeadcount: number; effectiveCount: number; allocatedUnits: number }> }> } };
    const amounts = [...run.employees.map((employee) => employee.lines.find((line) => line.lineKey === "base_salary")!.amountMinor), ...run.workers.map((worker) => worker.amountMinor)];
    const perPerson = 300_000 * requiredHeadcount / 3;
    const paidCount = scenario === "invitedUnselectedWorker" ? 2 : 3;
    expect(amounts).toEqual(Array.from({ length: paidCount }, () => perPerson));
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(perPerson * paidCount);
    for (const worker of run.workers) expect(worker.scheduleAllocationDetails).toEqual([expect.objectContaining({ requiredHeadcount, effectiveCount: 3, allocatedUnits: requiredHeadcount / 3 })]);
    // 模擬舊 v6 未保存合池標記；來源列未變也不能把拆池超付的舊結果直接結帳。
    const { source_snapshot_json: sourceSnapshotJson } = d1.sqlite.prepare("SELECT source_snapshot_json FROM hr_payroll_runs WHERE id=?").get(run.runId) as { source_snapshot_json: string };
    const snapshot = JSON.parse(sourceSnapshotJson) as Record<string, unknown>;
    expect(snapshot.scheduleAllocationGrouping).toBe("template-v2");
    delete snapshot.scheduleAllocationGrouping;
    delete snapshot.allocationWorkerStates;
    d1.sqlite.prepare("UPDATE hr_payroll_runs SET engine_version='hr-payroll-demo-v6', source_snapshot_json=? WHERE id=?").run(JSON.stringify(snapshot), run.runId);
    const close = await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {});
    expect(close.status, await close.clone().text()).toBe(409);
    expect(await close.text()).toContain("薪資試算來源已變更");
    const oldGroupingSnapshot = JSON.parse(sourceSnapshotJson) as Record<string, unknown>;
    oldGroupingSnapshot.scheduleAllocationGrouping = "template-v1";
    d1.sqlite.prepare("UPDATE hr_payroll_runs SET engine_version='hr-payroll-demo-v7', source_snapshot_json=? WHERE id=?").run(JSON.stringify(oldGroupingSnapshot), run.runId);
    expect((await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {})).status).toBe(409);
    d1.sqlite.prepare("UPDATE hr_payroll_runs SET source_snapshot_json=? WHERE id=?").run(sourceSnapshotJson, run.runId);
    if (scenario === "invitedUnselectedWorker") {
      expect((await request(`/hr/schedule-workers/${workerIds[0]}`, "PATCH", { displayName: "封存同班甲", active: true, revision: 2 })).status).toBe(200);
      const changedClose = await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {});
      expect(changedClose.status, await changedClose.clone().text()).toBe(409);
      expect(await changedClose.text()).toContain("薪資試算來源已變更");
    } else expect((await request(`/hr/payroll/runs/${run.runId}/close`, "POST", {})).status).toBe(200);
  });

  it("封存支援人員會同步 legacy mirror，既有已發布排班不因重存而刪除", async () => {
    const workerResponse = await request("/hr/schedule-workers", "POST", { displayName: "待封存支援人員" });
    expect(workerResponse.status, await workerResponse.clone().text()).toBe(201);
    const workerId = (await workerResponse.json() as { id: string }).id;
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }> };
    expect(schedule.shifts.length).toBeGreaterThan(0);
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [{ personKind: "worker", workerId, scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedBody = await saved.json() as { id: string; revision: number };

    const archived = await request(`/hr/schedule-workers/${workerId}`, "PATCH", { displayName: "已封存支援人員", active: false, revision: 1 });
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT legal_name, archived_at, revision FROM hr_employments WHERE id=?").get(workerId)).toMatchObject({ legal_name: "已封存支援人員", archived_at: expect.any(String), revision: 2 });
    expect(d1.sqlite.prepare("SELECT display_name, active, revision FROM hr_schedule_workers WHERE id=?").get(workerId)).toEqual({ display_name: "已封存支援人員", active: 0, revision: 2 });

    const updated = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedBody.id, revision: savedBody.revision, entries: [] });
    expect(updated.status, await updated.clone().text()).toBe(200);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_schedule_worker_entries WHERE schedule_version_id=? AND worker_id=?").get(savedBody.id, workerId)).toEqual({ count: 1 });
    const history = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { entries: Array<{ workerId: string; personName: string; archivedAt: string | null }> };
    expect(history.entries).toEqual(expect.arrayContaining([expect.objectContaining({ workerId, personName: "已封存支援人員", archivedAt: expect.any(String) })]));
  });

  it("排班制月薪依月休設定調整實際排班日數，日薪不套用差額", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "測試月休工作日差額" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", monthlyRestDays: 10, revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    expect(scheduleResponse.status, await scheduleResponse.clone().text()).toBe(200);
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }>; version: { id: string; revision: number } | null };
    expect(schedule.shifts.length).toBeGreaterThan(0);
    let version = schedule.version;
    const saveSchedule = async (dayCount: number) => {
      const saved = await request("/hr/schedules", "POST", {
        periodKey: "2026-09", ...(version ? { scheduleVersionId: version.id, revision: version.revision } : {}),
        entries: Array.from({ length: dayCount }, (_, index) => ({ personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: `2026-09-${String(index + 1).padStart(2, "0")}` })),
      });
      expect(saved.status, await saved.clone().text()).toBe(200);
      version = await saved.json() as { id: string; revision: number };
    };

    await saveSchedule(21);
    const extraDay = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-monthly-rest-extra-day" });
    expect(extraDay.status, await extraDay.clone().text()).toBe(200);
    const extraBody = await extraDay.json() as { run: { runId: string; employees: Array<{ earningMinor: number; deductionMinor: number; lines: Array<{ lineKey: string; amountMinor: number; direction: string; explanation: Record<string, unknown> }> }> } };
    expect(extraBody.run.employees[0]).toMatchObject({ earningMinor: 3_100_000, deductionMinor: 0 });
    expect(extraBody.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "monthly_rest_adjustment", direction: "earning", amountMinor: 100_000, explanation: expect.objectContaining({ expectedWorkDays: 20, actualWorkDays: 21, deltaDays: 1 }) }),
    ]));
    expect((await request(`/hr/payroll/runs/${extraBody.run.runId}`, "DELETE")).status).toBe(200);

    await saveSchedule(19);
    const shortDay = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-monthly-rest-short-day" });
    expect(shortDay.status, await shortDay.clone().text()).toBe(200);
    const shortBody = await shortDay.json() as { run: { employees: Array<{ earningMinor: number; deductionMinor: number; netMinor: number; lines: Array<{ lineKey: string; amountMinor: number; direction: string; explanation: Record<string, unknown> }> }> } };
    expect(shortBody.run.employees[0]).toMatchObject({ earningMinor: 3_000_000, deductionMinor: 100_000, netMinor: 2_900_000 });
    expect(shortBody.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "monthly_rest_adjustment", direction: "deduction", amountMinor: 100_000, explanation: expect.objectContaining({ expectedWorkDays: 20, actualWorkDays: 19, deltaDays: -1 }) }),
    ]));
  });

  it("未滿整月的月薪排班員工也依在職期間月休基準調整", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "測試未滿整月月休工作日差額" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    d1.sqlite.prepare("UPDATE hr_employment_service_periods SET service_start_on=? WHERE employment_id=?").run("2026-09-10", "dev-employment-chen");
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", monthlyRestDays: 10, revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    expect(scheduleResponse.status, await scheduleResponse.clone().text()).toBe(200);
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: Array.from({ length: 12 }, (_, index) => ({ personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: `2026-09-${String(index + 10).padStart(2, "0")}` })) });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-monthly-rest-partial-period" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; direction: string; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]).toMatchObject({ earningMinor: 2_200_000 });
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 2_100_000 }),
      expect.objectContaining({ lineKey: "monthly_rest_adjustment", direction: "earning", amountMinor: 100_000, explanation: expect.objectContaining({ expectedWorkDays: 11, actualWorkDays: 12, deltaDays: 1 }) }),
    ]));
  });

  it("日薪員工只按已發布排班日期計薪，沒有排班不把整月任職日當成出勤", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "測試日薪", items: [
      // 月給的職務津貼：日薪員工上幾天班都整月發一次。
      { itemName: "職務津貼", amountMinor: 300_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: true, includeInsurance: true, includeTax: true },
    ] });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", monthlyRestDays: 10, revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    expect(scheduleResponse.status, await scheduleResponse.clone().text()).toBe(200);
    const schedule = await scheduleResponse.json() as { version: { id: string; revision: number } | null; shifts: Array<{ versionId: string }> };
    expect(schedule.version).toBeNull();
    expect(schedule.shifts.length).toBeGreaterThan(0);
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-17" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-daily-schedule-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as {
      run: {
        employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }>;
        warnings: string[];
      };
    };
    // 本薪 1,800 × 2 天；職務津貼 3,000／月整月照發一次，不按天數折算，也不是 3,000 × 2。
    expect(body.run.employees[0]).toMatchObject({ earningMinor: 660_000 });
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 360_000, explanation: expect.objectContaining({ rule: "依已發布排班單位計算；特殊上班日依套用資料" }) }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 300_000, explanation: expect.objectContaining({ itemName: "職務津貼", amountBasis: "monthly" }) }),
    ]));
    expect(body.run.employees[0]!.lines.some((line) => line.lineKey === "monthly_rest_adjustment")).toBe(false);
    expect(body.run.warnings.some((warning) => warning.includes("日薪制但本期沒有已發布排班"))).toBe(false);
  });

  it("同日跨據點排班只提醒不阻擋，日薪依兩個班別單位計算", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "跨據點日薪測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", monthlyRestDays: 10, revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const createShift = async (scopeId: string, name: string) => {
      const response = await request("/hr/shift-templates", "POST", { scopeId, name, times: [{ dayType: "weekday", startTime: "09:00", endTime: "18:00" }] });
      expect(response.status, await response.clone().text()).toBe(201);
      return await response.json() as { versionId: string };
    };
    const west = await createShift("cyberbiz:store:demo-ximen", "跨據點日薪西門班");
    const east = await createShift("cyberbiz:store:demo-xinyi", "跨據點日薪信義班");
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: west.versionId, workDate: "2026-09-30" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-xinyi", shiftVersionId: east.versionId, workDate: "2026-09-30" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const savedBody = await saved.json() as { id: string; revision: number };
    const sameScopeOverlap = await request("/hr/schedules", "POST", { periodKey: "2026-09", scheduleVersionId: savedBody.id, revision: savedBody.revision, entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: west.versionId, workDate: "2026-09-30" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: west.versionId, workDate: "2026-09-30" },
    ] });
    expect(sameScopeOverlap.status).toBe(409);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-multi-scope-daily-units" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ employmentId: string; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const baseSalary = body.run.employees.find((employee) => employee.employmentId === "dev-employment-chen")?.lines.find((line) => line.lineKey === "base_salary");
    expect(baseSalary).toMatchObject({ amountMinor: 360_000 });
    expect(baseSalary?.explanation.calculationParts).toEqual(expect.arrayContaining([expect.objectContaining({ formula: "日薪 NT$ 1,800 × 2 天", amountMinor: 360_000 })]));
  });

  it("特殊上班日薪資依套用日期選擇有效版本", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "特殊日依日期選版測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "特殊日依日期選版", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_000_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string };
    const beforeVersion = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-10", allowanceQuantities: [] }] });
    expect(beforeVersion.status, await beforeVersion.clone().text()).toBe(201);
    const updated = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions`, "POST", { name: "特殊日依日期選版", validFrom: "2026-09-15", wageKind: "multiplier", multiplierPpm: 2_000_000, overtimeRules: [], allowances: [] });
    expect(updated.status, await updated.clone().text()).toBe(201);
    const afterVersion = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-20", allowanceQuantities: [] }] });
    expect(afterVersion.status, await afterVersion.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-date-version-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: { calculationParts?: Array<{ formula: string }> } }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(3_200_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "special_workday", amountMinor: 200_000, explanation: expect.objectContaining({ calculationParts: expect.arrayContaining([
        expect.objectContaining({ formula: "2026-09-10・特殊日依日期選版：floor(NT$ 1,000 × 100%) − NT$ 1,000" }),
        expect.objectContaining({ formula: "2026-09-20・特殊日依日期選版：floor(NT$ 1,000 × 200%)" }),
      ]) }) }),
    ]));
  });

  it("特殊上班日月薪／日薪倍率不要求月度工時，且結算使用目前規則", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "特殊日倍率測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "特殊日目前規則測試", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_000_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string; versionId: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-30", allowanceQuantities: [] }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    expect(d1.sqlite.prepare("SELECT rule_id AS ruleId FROM hr_special_workday_assignments WHERE rule_id=?").get(ruleBody.id)).toEqual({ ruleId: ruleBody.id });
    const assignmentColumns = d1.sqlite.prepare("PRAGMA table_info(hr_special_workday_assignments)").all() as Array<{ name: string }>;
    expect(assignmentColumns.map((column) => column.name)).toContain("rule_id");
    expect(assignmentColumns.map((column) => column.name)).not.toContain("rule_version_id");
    const beforeUpdate = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-before-rule-update-2026-09" });
    expect(beforeUpdate.status, await beforeUpdate.clone().text()).toBe(200);
    const beforeBody = await beforeUpdate.json() as { run: { runId: string; employees: Array<{ earningMinor: number }> } };
    expect(beforeBody.run.employees[0]?.earningMinor).toBe(3_000_000);

    const updated = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions`, "POST", { name: "特殊日目前規則測試", validFrom: "2026-09-02", wageKind: "multiplier", multiplierPpm: 1_800_000, overtimeRules: [], allowances: [] });
    expect(updated.status, await updated.clone().text()).toBe(201);
    const staleClose = await request(`/hr/payroll/runs/${beforeBody.run.runId}/close`, "POST", {});
    expect(staleClose.status, await staleClose.clone().text()).toBe(409);
    expect((await request(`/hr/payroll/runs/${beforeBody.run.runId}`, "DELETE")).status).toBe(200);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-current-rule-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; engineVersion: string; employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }>; warnings: string[] } };
    const employee = body.run.employees[0]!;
    expect(body.run.engineVersion).toBe("hr-payroll-demo-v10");
    expect(employee.earningMinor).toBe(3_080_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 3_000_000 }),
      expect.objectContaining({ lineKey: "special_workday", amountMinor: 80_000, direction: "earning", explanation: expect.objectContaining({ rule: "特殊上班日差額：特殊日應發薪資 − 原本薪資", ruleNames: ["特殊日目前規則測試"], formulaDetail: expect.stringContaining("2026-09-30・特殊日目前規則測試") }) }),
    ]));
    expect(body.run.warnings.some((warning) => warning.includes("特殊上班日 2026-09-30 缺少工時資料"))).toBe(false);
    expect(body.run.warnings.some((warning) => warning.includes("沒有已發布排班"))).toBe(false);
    const persistedLine = d1.sqlite.prepare("SELECT id, explanation_json AS explanationJson FROM hr_payslip_lines WHERE payslip_id IN (SELECT id FROM hr_payslips WHERE payroll_run_id=?) AND line_key='special_workday'").get(body.run.runId) as { id: string; explanationJson: string };
    const legacyExplanation = JSON.parse(persistedLine.explanationJson) as Record<string, unknown>;
    delete legacyExplanation.ruleNames;
    d1.sqlite.prepare("UPDATE hr_payslip_lines SET explanation_json=? WHERE id=?").run(JSON.stringify(legacyExplanation), persistedLine.id);
    const closed = await request(`/hr/payroll/runs/${body.run.runId}/close`, "POST", {});
    expect(closed.status, await closed.clone().text()).toBe(200);
    const afterCloseUpdate = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions`, "POST", { name: "特殊日目前規則測試", validFrom: "2026-10-01", wageKind: "multiplier", multiplierPpm: 2_000_000, overtimeRules: [], allowances: [] });
    expect(afterCloseUpdate.status, await afterCloseUpdate.clone().text()).toBe(201);
    const settled = await request(`/hr/payroll/runs/${body.run.runId}`);
    expect(settled.status, await settled.clone().text()).toBe(200);
    const settledBody = await settled.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(settledBody.run.employees[0]?.lines).toEqual(expect.arrayContaining([expect.objectContaining({ lineKey: "special_workday", amountMinor: 80_000, explanation: expect.objectContaining({ ruleNames: ["特殊日目前規則測試"] }) })]));
    const persistedAfterRead = d1.sqlite.prepare("SELECT explanation_json AS explanationJson FROM hr_payslip_lines WHERE id=?").get(persistedLine.id) as { explanationJson: string };
    expect((JSON.parse(persistedAfterRead.explanationJson) as Record<string, unknown>).ruleNames).toBeUndefined();
  });

  it("特殊上班日倍率於平日扣除已含本薪，休假日則加給完整倍率", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_500_000, note: "特殊日平日與休假日倍率測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "休假日完整倍率測試", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_800_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [
      { employmentId: "dev-employment-chen", workDate: "2026-09-30", allowanceQuantities: [] },
      { employmentId: "dev-employment-chen", workDate: "2026-09-27", allowanceQuantities: [] },
    ] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-weekday-and-holiday-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: { calculationParts?: Array<{ formula: string }> } }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(3_803_330);
    const specialLine = employee.lines.find((line) => line.lineKey === "special_workday");
    expect(specialLine?.amountMinor).toBe(303_330);
    expect(specialLine?.explanation.calculationParts).toEqual(expect.arrayContaining([
      expect.objectContaining({ formula: "2026-09-30・休假日完整倍率測試：floor(NT$ 1,166.66 × 180%) − NT$ 1,166.66" }),
      expect.objectContaining({ formula: "2026-09-27・休假日完整倍率測試：floor(NT$ 1,166.66 × 180%)" }),
    ]));
  });

  it("月休差額已補休假日底薪時，特殊上班日倍率只補足到約定總額", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "月休差額與休假日倍率測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", monthlyRestDays: 10, revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: Array.from({ length: 20 }, (_, index) => ({ personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: `2026-09-${String(index + 1).padStart(2, "0")}` })) });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "月休抵扣測試", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_800_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-27", allowanceQuantities: [] }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-rest-adjustment-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: { formulaDetail?: string } }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(3_180_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "monthly_rest_adjustment", amountMinor: 100_000 }),
      expect.objectContaining({ lineKey: "special_workday", amountMinor: 80_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("2026-09-27・月休抵扣測試：floor(NT$ 1,000 × 180%) − NT$ 1,000") }) }),
    ]));
  });

  it("特殊上班日補貼依規則名稱與補貼項目分開列示", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 3_000_000, note: "特殊日補貼項目測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "夜間進／撤櫃", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_800_000, overtimeRules: [], allowances: [{ itemName: "誤餐費", unitAmountMinor: 20_000 }, { itemName: "交通補貼", unitAmountMinor: 88_000 }] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string; versionId: string };
    const listedRules = await (await request("/hr/special-workdays/rules")).json() as { rules: Array<{ versions: Array<{ id: string; allowances: Array<{ id: string; itemName: string }> }> }> };
    const allowances = listedRules.rules.flatMap((item) => item.versions).find((version) => version.id === ruleBody.versionId)!.allowances;
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-30", allowanceQuantities: allowances.map((allowance) => ({ allowanceId: allowance.id, quantity: 1 })) }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-allowance-lines-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(3_188_000);
    const allowanceLines = employee.lines.filter((line) => line.lineKey.startsWith("special_allowance_"));
    expect(allowanceLines).toHaveLength(2);
    expect(allowanceLines).toEqual(expect.arrayContaining([
      expect.objectContaining({ amountMinor: 20_000, explanation: expect.objectContaining({ ruleName: "夜間進／撤櫃", itemName: "誤餐費", quantity: 1 }) }),
      expect.objectContaining({ amountMinor: 88_000, explanation: expect.objectContaining({ ruleName: "夜間進／撤櫃", itemName: "交通補貼", quantity: 1 }) }),
    ]));
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "special_workday", amountMinor: 80_000, explanation: expect.objectContaining({ ruleNames: ["夜間進／撤櫃"] }) }),
    ]));
  });

  it("日薪特殊上班日以差額列示，不先扣回本薪", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 100_000, note: "特殊日差額測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const rule = await request("/hr/special-workdays/rules", "POST", { name: "日薪特殊日差額", validFrom: "2026-09-01", wageKind: "multiplier", multiplierPpm: 1_800_000, overtimeRules: [], allowances: [] });
    expect(rule.status, await rule.clone().text()).toBe(201);
    const ruleBody = await rule.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-30", allowanceQuantities: [] }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-daily-delta-2026-09" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; employees: Array<{ earningMinor: number; deductionMinor: number; lines: Array<{ lineKey: string; amountMinor: number; direction: string; explanation: Record<string, unknown> }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(180_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 100_000 }),
      expect.objectContaining({ lineKey: "special_workday", amountMinor: 80_000, direction: "earning", explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("− NT$ 1,000") }) }),
    ]));

    const lowerVersion = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions`, "POST", { name: "日薪特殊日差額", validFrom: "2026-09-30", wageKind: "multiplier", multiplierPpm: 500_000, overtimeRules: [], allowances: [] });
    expect(lowerVersion.status, await lowerVersion.clone().text()).toBe(201);
    expect((await request(`/hr/payroll/runs/${body.run.runId}`, "DELETE")).status).toBe(200);
    const lowerPayroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-daily-deduction-2026-09" });
    expect(lowerPayroll.status, await lowerPayroll.clone().text()).toBe(200);
    const lowerBody = await lowerPayroll.json() as { run: { employees: Array<{ earningMinor: number; deductionMinor: number; lines: Array<{ lineKey: string; amountMinor: number; direction: string }> }> } };
    const lowerEmployee = lowerBody.run.employees[0]!;
    expect(lowerEmployee.earningMinor).toBe(100_000);
    expect(lowerEmployee.deductionMinor).toBe(50_000);
    expect(lowerEmployee.lines).toEqual(expect.arrayContaining([expect.objectContaining({ lineKey: "special_workday", amountMinor: 50_000, direction: "deduction" })]));
  });

  it("災防停班保留原排班並建立可追溯的給薪明細", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "災防停班測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    const otherShiftResponse = await request("/hr/shift-templates", "POST", { scopeId: "cyberbiz:store:demo-xinyi", name: "災防範圍測試班", times: [{ dayType: "weekday", startTime: "18:00", endTime: "23:00" }] });
    expect(otherShiftResponse.status, await otherShiftResponse.clone().text()).toBe(201);
    const otherShift = await otherShiftResponse.json() as { versionId: string };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-xinyi", shiftVersionId: otherShift.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-xinyi", shiftVersionId: otherShift.versionId, workDate: "2026-09-04" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const db = createDatabase(d1 as never);
    await db.insert(hrCalendarDays).values({ date: "2026-09-03", dayType: "weekday", name: "災防停班", specialKind: "typhoon_stop", updatedBy: "dev-eli-lin@ecotech.tw" });
    await db.insert(hrCalendarDayScopes).values({ date: "2026-09-03", scopeId: "cyberbiz:store:demo-ximen" });

    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-typhoon-stop-employee" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const employee = body.run.employees[0]!;
    expect(employee.earningMinor).toBe(360_000);
    expect(employee.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "typhoon_stop_pay", amountMinor: 180_000, explanation: expect.objectContaining({ dates: ["2026-09-03"], scheduledAssignmentCount: 1, rule: expect.stringContaining("不刪除排班資料") }) }),
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 180_000 }),
    ]));
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_schedule_entries WHERE employment_id=? AND work_date=?").get("dev-employment-chen", "2026-09-03")).toEqual({ count: 2 });

    const snapshot = d1.sqlite.prepare("SELECT source_snapshot_json AS snapshot FROM hr_payroll_runs WHERE request_id=?").get("test-payroll-typhoon-stop-employee") as { snapshot: string };
    const source = JSON.parse(snapshot.snapshot) as { calendarDays: Array<{ date: string; specialKind: string }>; calendarDayScopes: Array<{ date: string; scopeId: string }> };
    expect(source.calendarDays).toEqual(expect.arrayContaining([expect.objectContaining({ date: "2026-09-03", specialKind: "typhoon_stop" })]));
    expect(source.calendarDayScopes).toEqual(expect.arrayContaining([expect.objectContaining({ date: "2026-09-03", scopeId: "cyberbiz:store:demo-ximen" })]));
  });

  it("日薪員工月中換敘薪版本時，同名的月給項目只發新版本一次", async () => {
    const itemsWith = (amountMinor: number) => [{ itemName: "職務津貼", amountMinor, itemKind: "fixed", amountBasis: "monthly", includeOvertime: false, includeInsurance: false, includeTax: false }];
    const first = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "月初日薪", items: itemsWith(300_000) });
    expect(first.status, await first.clone().text()).toBe(201);
    const second = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-02", payBasis: "daily", baseAmountMinor: 180_000, note: "月中調整津貼", items: itemsWith(500_000) });
    expect(second.status, await second.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const schedule = await (await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen")).json() as { shifts: Array<{ versionId: string }> };
    // 兩個版本各排一天，兩個版本的月給項目都會在逐日迴圈裡出現。
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-01" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-17" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-daily-monthly-item-versions" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    const allowances = body.run.employees[0]!.lines.filter((line) => line.explanation.itemName === "職務津貼");
    expect(allowances).toEqual([expect.objectContaining({ amountMinor: 500_000 })]);
  });

  it("月薪制的每日薪資項目只按工作日計算", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 180_000, note: "測試月薪", items: [
      { itemName: "每日津貼", amountMinor: 15_000, itemKind: "fixed", amountBasis: "daily", includeOvertime: false, includeInsurance: false, includeTax: false },
    ] });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const mode = await request("/hr/employments/dev-employment-chen/attendance-mode", "PATCH", { attendanceMode: "scheduled", revision: 1 });
    expect(mode.status, await mode.clone().text()).toBe(200);
    const scheduleResponse = await request("/hr/schedules?periodKey=2026-09&scopeId=cyberbiz:store:demo-ximen");
    const schedule = await scheduleResponse.json() as { shifts: Array<{ versionId: string }> };
    const saved = await request("/hr/schedules", "POST", { periodKey: "2026-09", entries: [
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-03" },
      { personKind: "employee", employmentId: "dev-employment-chen", scopeId: "cyberbiz:store:demo-ximen", shiftVersionId: schedule.shifts[0]!.versionId, workDate: "2026-09-17" },
    ] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "scheduled", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-daily-item-workdays" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ earningMinor: number; lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]).toMatchObject({ earningMinor: 210_000 });
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: "base_salary", amountMinor: 180_000 }),
      expect.objectContaining({ lineKey: "salary_item_1", amountMinor: 30_000 }),
    ]));
  });

  it("加班基礎按薪資項目自己的計算單位換算", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "測試日薪加班", items: [
      { itemName: "月給津貼", amountMinor: 300_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: true, includeInsurance: false, includeTax: false },
    ] });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const adminCookie = cookie;
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 20:00", settlementKind: "pay", reason: "測試薪資項目加班基礎" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-item-overtime-basis" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // (180,000／8 + 300,000／30／8) × 2 小時 × 1.333333。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 63_333 }),
    ]));
  });

  it("同一天加班超過 2 小時的部分改用 1⅔ 倍", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "法定加班級距測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const adminCookie = cookie;
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 21:00", settlementKind: "pay", reason: "法定加班級距測試" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-statutory-overtime-tier" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // NT$1,800 ÷ 8 = NT$225／時：前 2 小時 × 1.333333（NT$599.99）＋第 3 小時 × 1.666667（NT$375）。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 59_999 + 37_500, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("166.6667%") }) }),
    ]));
  });

  it("補休加班不發加班費，但會佔掉當天的累計時數", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "補休與付薪加班同日測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const adminCookie = cookie;
    const employeeCookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    // 補休只能由 HR 後台代登（直接核准）；付薪那筆走本人申請再審核。
    const compensatory = await request("/hr/requests/overtime", "POST", { employeeUserId: "dev-chen@ecotech.tw", requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 20:00", settlementKind: "compensatory", reason: "補休與付薪加班同日測試" });
    expect(compensatory.status, await compensatory.clone().text()).toBe(201);
    cookie = employeeCookie;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-03 20:00", requestedEnd: "2026-09-03 21:00", settlementKind: "pay", reason: "補休與付薪加班同日測試" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-statutory-overtime-compensatory" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; quantitySeconds?: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // 付薪的那 1 小時是當天第 3 小時：NT$225 × 1.666667；補休的 2 小時不計金額也不計時數。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 37_500, quantitySeconds: 3600, explanation: expect.objectContaining({ approvedRequests: 1 }) }),
    ]));
  });

  it("法定加班級距以同一天的累計時數判定，跨申請與特殊日級距都算在內", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "法定加班級距累計測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const ruleResponse = await request("/hr/special-workdays/rules", "POST", { name: "特殊日只涵蓋第一小時", validFrom: "2026-09-01", wageKind: "fixed_hourly", fixedAmountMinor: 25000, overtimeRules: [
      { fromHalfHours: 1, toHalfHours: 2, rateKind: "multiplier", multiplierPpm: 1_500_000 },
    ], allowances: [] });
    expect(ruleResponse.status, await ruleResponse.clone().text()).toBe(201);
    const ruleBody = await ruleResponse.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-03", allowanceQuantity: 0 }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const adminCookie = cookie;
    const employeeCookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    for (const [requestedStart, requestedEnd] of [["2026-09-03 18:00", "2026-09-03 19:00"], ["2026-09-03 19:00", "2026-09-03 21:00"]]) {
      cookie = employeeCookie;
      const overtime = await request("/hr/me/overtime", "POST", { requestedStart, requestedEnd, settlementKind: "pay", reason: "法定加班級距累計測試" });
      expect(overtime.status, await overtime.clone().text()).toBe(201);
      const overtimeId = (await overtime.json() as { id: string }).id;
      cookie = adminCookie;
      const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
      expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    }
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-statutory-overtime-cumulative" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // 第 1 小時走特殊日級距 × 150%（NT$337.5）；第二筆申請的第 1 小時是當天第 2 小時 × 1.333333（NT$299.99），第 2 小時是當天第 3 小時 × 1.666667（NT$375）。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 33_750 + 29_999 + 37_500 }),
    ]));
  });

  it("敘薪設了加班固定時薪就不再從本薪乘倍率", async () => {
    // 0 會讓加班費靜靜變成 0 元、帶角分的值敘薪畫面改不了，兩種都要在寫入時擋下。
    for (const overtimeHourlyMinor of [-100, 0, 25_050]) {
      const invalid = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, overtimeHourlyMinor, note: "不合法的固定時薪" });
      expect(invalid.status, await invalid.clone().text()).toBe(400);
    }
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, overtimeHourlyMinor: 25_000, note: "測試加班固定時薪", items: [
      { itemName: "月給津貼", amountMinor: 300_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: true, includeInsurance: false, includeTax: false },
    ] });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const profile = await request("/hr/employees/dev-chen%40ecotech.tw", "GET");
    const profileBody = await profile.json() as { compensation: Array<{ validFrom: string; overtimeHourlyMinor: number | null }> };
    expect(profileBody.compensation.find((version) => version.validFrom === "2026-09-01")?.overtimeHourlyMinor).toBe(25_000);
    const adminCookie = cookie;
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 21:00", settlementKind: "pay", reason: "測試加班固定時薪" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-fixed-overtime-hourly" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // NT$250 × 3 小時；本薪與納入加班基礎的津貼都不參與。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 75_000, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("約定加班固定時薪"), fixedOvertimeSnapshots: [expect.objectContaining({ overtimeHourlyMinor: 25_000 })] }) }),
    ]));
  });

  it("月中換敘薪版本時，加班固定時薪只套用在該版本涵蓋的加班日", async () => {
    const withFixed = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, overtimeHourlyMinor: 25_000, note: "有固定時薪的版本" });
    expect(withFixed.status, await withFixed.clone().text()).toBe(201);
    const withoutFixed = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-10", payBasis: "daily", baseAmountMinor: 180_000, note: "取消固定時薪的版本" });
    expect(withoutFixed.status, await withoutFixed.clone().text()).toBe(201);
    const adminCookie = cookie;
    const employeeCookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    for (const [requestedStart, requestedEnd] of [["2026-09-03 18:00", "2026-09-03 20:00"], ["2026-09-11 18:00", "2026-09-11 20:00"]]) {
      cookie = employeeCookie;
      const overtime = await request("/hr/me/overtime", "POST", { requestedStart, requestedEnd, settlementKind: "pay", reason: "月中換版本加班" });
      expect(overtime.status, await overtime.clone().text()).toBe(201);
      const overtimeId = (await overtime.json() as { id: string }).id;
      cookie = adminCookie;
      const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
      expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    }
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-fixed-overtime-version-switch" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // 9/3：NT$250 × 2 小時；9/11：NT$1,800 ÷ 8 × 2 小時 × 1.333333。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 50_000 + 59_999 }),
    ]));
  });

  it("特殊日加班級距優先於個人固定時薪，級距沒涵蓋的時數才用個人固定時薪", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, overtimeHourlyMinor: 25_000, note: "特殊日與固定時薪優先序" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const ruleResponse = await request("/hr/special-workdays/rules", "POST", { name: "特殊日部分級距", validFrom: "2026-09-01", wageKind: "fixed_hourly", fixedAmountMinor: 25000, overtimeRules: [
      { fromHalfHours: 1, toHalfHours: 2, rateKind: "multiplier", multiplierPpm: 1_500_000 },
    ], allowances: [] });
    expect(ruleResponse.status, await ruleResponse.clone().text()).toBe(201);
    const ruleBody = await ruleResponse.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-03", allowanceQuantity: 0 }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const adminCookie = cookie;
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-03 18:00", requestedEnd: "2026-09-03 20:00", settlementKind: "pay", reason: "特殊日與固定時薪優先序" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-fixed-overtime-special-priority" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // 第 1 小時走級距：NT$1,800 ÷ 8 × 150% = NT$337.5；第 2 小時級距沒涵蓋，用個人固定 NT$250。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 58_750 }),
    ]));
  });

  it("特殊上班日加班級距優先套用倍率與固定時薪", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "特殊日加班級距測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const ruleResponse = await request("/hr/special-workdays/rules", "POST", { name: "特殊日加班級距", validFrom: "2026-09-01", wageKind: "fixed_hourly", fixedAmountMinor: 25000, overtimeRules: [
      { fromHalfHours: 1, toHalfHours: 4, rateKind: "multiplier", multiplierPpm: 1_500_000 },
      { fromHalfHours: 5, toHalfHours: null, rateKind: "fixed_hourly", fixedAmountMinor: 35000 },
    ], allowances: [] });
    expect(ruleResponse.status, await ruleResponse.clone().text()).toBe(201);
    const ruleBody = await ruleResponse.json() as { id: string };
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-03", allowanceQuantity: 0 }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const adminCookie = cookie;
    const employeeCookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    for (const [requestedStart, requestedEnd] of [["2026-09-03 18:00", "2026-09-03 19:00"], ["2026-09-03 19:00", "2026-09-03 21:00"]]) {
      cookie = employeeCookie;
      const overtime = await request("/hr/me/overtime", "POST", { requestedStart, requestedEnd, settlementKind: "pay", reason: "特殊日加班級距測試" });
      expect(overtime.status, await overtime.clone().text()).toBe(201);
      const overtimeId = (await overtime.json() as { id: string }).id;
      cookie = adminCookie;
      const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
      expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    }
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-overtime-rules" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; explanation: Record<string, unknown> }> }> } };
    expect(body.run.employees[0]!.lines).toEqual(expect.arrayContaining([
      // 日薪 NT$1,800／日 ÷ 8 小時：前 2 小時 × 150%（NT$675）＋第 3 小時固定 NT$350。
      expect.objectContaining({ lineKey: "overtime", amountMinor: 102_500, explanation: expect.objectContaining({ formulaDetail: expect.stringContaining("特殊日固定時薪"), specialWorkdayRuleSnapshots: [expect.objectContaining({ workDate: "2026-09-03", overtimeRules: expect.arrayContaining([expect.objectContaining({ rateKind: "fixed_hourly", fixedAmountMinor: 35000 })]) })] }) }),
    ]));
  });

  it("特殊日零元級距仍保存加班規則快照", async () => {
    const compensation = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "daily", baseAmountMinor: 180_000, note: "特殊日零元級距測試" });
    expect(compensation.status, await compensation.clone().text()).toBe(201);
    const ruleResponse = await request("/hr/special-workdays/rules", "POST", { name: "特殊日零元加班", validFrom: "2026-09-01", wageKind: "fixed_hourly", fixedAmountMinor: 25000, overtimeRules: [
      { fromHalfHours: 1, toHalfHours: null, rateKind: "fixed_hourly", fixedAmountMinor: 0 },
    ], allowances: [] });
    expect(ruleResponse.status, await ruleResponse.clone().text()).toBe(201);
    const ruleBody = await ruleResponse.json() as { id: string; versionId: string };
    const versionId = ruleBody.versionId;
    const assigned = await request("/hr/special-workdays/assignments", "POST", { ruleId: ruleBody.id, assignments: [{ employmentId: "dev-employment-chen", workDate: "2026-09-04", allowanceQuantity: 0 }] });
    expect(assigned.status, await assigned.clone().text()).toBe(201);
    const adminCookie = cookie;
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    const overtime = await request("/hr/me/overtime", "POST", { requestedStart: "2026-09-04 18:00", requestedEnd: "2026-09-04 18:30", settlementKind: "pay", reason: "特殊日零元級距測試" });
    expect(overtime.status, await overtime.clone().text()).toBe(201);
    const overtimeId = (await overtime.json() as { id: string }).id;
    cookie = adminCookie;
    const reviewed = await request(`/hr/overtime/${overtimeId}/review`, "POST", { revision: 1, decision: "approved", comment: "核准" });
    expect(reviewed.status, await reviewed.clone().text()).toBe(200);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-09", attendanceMode: "all", employeeUserIds: ["dev-chen@ecotech.tw"], requestId: "test-payroll-special-overtime-zero" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { runId: string; employees: Array<{ lines: Array<{ lineKey: string; amountMinor: number; quantitySeconds?: number; explanation: Record<string, unknown> }> }> } };
    const overtimeLine = body.run.employees[0]!.lines.find((line) => line.lineKey === "overtime");
    expect(overtimeLine).toMatchObject({
      amountMinor: 0,
      quantitySeconds: 1800,
      explanation: expect.objectContaining({
        specialWorkdayRuleSnapshots: [expect.objectContaining({ workDate: "2026-09-04", ruleVersionId: versionId, overtimeRules: [expect.objectContaining({ rateKind: "fixed_hourly", fixedAmountMinor: 0 })] })],
      }),
    });

    /*
     * 刪除與清理的保護靠試算寫進 hr_payroll_special_workday_sources 的索引列。這一段用真正試算寫出來的資料驗，
     * 不是手寫的列：哪天試算改了快照的鍵名，索引會安靜地變成空的、保護全部失效，要有一個測試跟著紅。
     */
    const runId = body.run.runId;
    const sourceRows = () => d1.sqlite.prepare("SELECT payroll_run_id, assignment_id, rule_id, rule_version_id, work_date FROM hr_payroll_special_workday_sources ORDER BY assignment_id").all();
    const written = sourceRows();
    expect(written).toEqual([expect.objectContaining({ payroll_run_id: runId, rule_id: ruleBody.id, rule_version_id: versionId, work_date: "2026-09-04" })]);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_special_workday_source_runs WHERE payroll_run_id=?").get(runId)).toEqual({ count: 1 });
    // 回填 migration 讀的是同一份快照與明細：對真正的試算結果重跑一次，要得到跟試算當下寫的一模一樣的列。
    d1.sqlite.exec("DELETE FROM hr_payroll_special_workday_sources");
    d1.sqlite.exec(readFileSync(fileURLToPath(new URL("../../../packages/db/migrations/0211_backfill_payroll_special_workday_sources.sql", import.meta.url)), "utf8"));
    expect(sourceRows()).toEqual(written);
    const listedAssignments = await (await request("/hr/special-workdays/assignments")).json() as { assignments: Array<{ assignment: { id: string; ruleId: string }; includedInPayroll: boolean }> };
    const assignment = listedAssignments.assignments.find((item) => item.assignment.ruleId === ruleBody.id)!;
    expect(assignment.includedInPayroll).toBe(true);
    const deleteAssignment = await request(`/hr/special-workdays/assignments/${assignment.assignment.id}`, "DELETE", { ruleId: ruleBody.id, employmentId: "dev-employment-chen", workerId: null, workDate: "2026-09-04" });
    expect(deleteAssignment.status, await deleteAssignment.clone().text()).toBe(409);
    const rules = async () => (await (await request("/hr/special-workdays/rules")).json() as { rules: Array<{ rule: { id: string; revision: number }; payrollReferenced: boolean; versions: Array<{ id: string; voidedAt: string | null }> }> }).rules.find((item) => item.rule.id === ruleBody.id)!;
    expect((await rules()).payrollReferenced).toBe(true);
    const deleteRule = await request(`/hr/special-workdays/rules/${ruleBody.id}`, "DELETE", { revision: (await rules()).rule.revision });
    expect(deleteRule.status, await deleteRule.clone().text()).toBe(409);
    // 結帳再撤回只是把批次退回未結算，薪資依據還在，套用仍然不能刪。
    expect((await request(`/hr/payroll/runs/${runId}/close`, "POST", {})).status).toBe(200);
    expect((await request(`/hr/payroll/runs/${runId}/withdraw`, "POST", { reason: "特殊日設錯，撤回重算" })).status).toBe(200);
    expect((await request(`/hr/special-workdays/assignments/${assignment.assignment.id}`, "DELETE", { ruleId: ruleBody.id, employmentId: "dev-employment-chen", workerId: null, workDate: "2026-09-04" })).status).toBe(409);
    // 試算用的是第一版；之後才建立、涵蓋同一天的第二版沒有被任何試算用過，解除時要真的清掉。
    const second = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions`, "POST", { name: "特殊日零元加班", validFrom: "2026-09-02", wageKind: "fixed_hourly", fixedAmountMinor: 30000, overtimeRules: [], allowances: [] });
    expect(second.status, await second.clone().text()).toBe(201);
    const secondVersionId = (await second.json() as { versionId: string }).versionId;
    const voided = await request(`/hr/special-workdays/rules/${ruleBody.id}/versions/${secondVersionId}/void`, "POST", {});
    expect(voided.status, await voided.clone().text()).toBe(200);
    expect(await voided.json()).toMatchObject({ removed: true });
    expect((await rules()).versions).toEqual([expect.objectContaining({ id: versionId, voidedAt: null })]);

    // 把撤回的批次刪掉之後，那筆套用與規則就不再有薪資依據，可以刪。
    const deletedRun = await request(`/hr/payroll/runs/${runId}`, "DELETE");
    expect(deletedRun.status, await deletedRun.clone().text()).toBe(200);
    expect(sourceRows()).toEqual([]);
    expect(d1.sqlite.prepare("SELECT count(*) AS count FROM hr_payroll_special_workday_source_runs WHERE payroll_run_id=?").get(runId)).toEqual({ count: 0 });
    expect((await rules()).payrollReferenced).toBe(false);
    const released = await request(`/hr/special-workdays/assignments/${assignment.assignment.id}`, "DELETE", { ruleId: ruleBody.id, employmentId: "dev-employment-chen", workerId: null, workDate: "2026-09-04" });
    expect(released.status, await released.clone().text()).toBe(200);
    const releasedRule = await request(`/hr/special-workdays/rules/${ruleBody.id}`, "DELETE", { revision: (await rules()).rule.revision });
    expect(releasedRule.status, await releasedRule.clone().text()).toBe(200);
  });

  it("後端拒絕同一敘薪版本的重複薪資項目名稱", async () => {
    const response = await request("/hr/employments/dev-employment-chen/compensation", "POST", { validFrom: "2026-09-01", payBasis: "monthly", baseAmountMinor: 180_000, note: "重複項目測試", items: [
      { itemName: "交通津貼", amountMinor: 10_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: false, includeInsurance: false, includeTax: false },
      { itemName: " 交通津貼 ", amountMinor: 20_000, itemKind: "fixed", amountBasis: "monthly", includeOvertime: false, includeInsurance: false, includeTax: false },
    ] });
    expect(response.status, await response.clone().text()).toBe(400);
  });

  it("一般員工不能讀取薪資與獎金資料", async () => {
    cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSession(newSessionClaims({ id: "dev-chen@ecotech.tw", email: "chen@ecotech.tw", name: "陳美玲", pictureUrl: "" }), SECRET))}`;
    expect((await request("/hr/bonus/policies")).status).toBe(403);
    expect((await request("/hr/payroll/runs/not-for-staff")).status).toBe(403);
    expect((await request("/hr/payroll/employee-history?employeeUserId=dev-eli-lin%40ecotech.tw")).status).toBe(403);
    expect((await request("/hr/payroll/runs/not-for-staff", "DELETE", {})).status).toBe(403);
    expect((await request("/hr/overview")).status).toBe(403);
  });

  it("缺少出金資料時提醒使用者，而不是默默把獎金算成 0", async () => {
    const db = createDatabase(d1 as never);
    // 只留兩天的出金：團體績效整月都要算，其餘 29 天就是「查不到業績」。
    await db.delete(reportPayoutDaily);
    await db.insert(reportPayoutDaily).values([
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-01", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 180_000, updatedByEmail: "eli-lin@ecotech.tw" },
      { scopeId: "cyberbiz:store:demo-ximen", businessDate: "2026-08-03", recordOrigin: "manual" as const, reportRunId: null, payoutAmount: 195_000, updatedByEmail: "eli-lin@ecotech.tw" },
    ]);
    const payroll = await request("/hr/payroll/calculate", "POST", { periodKey: "2026-08", attendanceMode: "scheduled", employeeUserIds: ["dev-wang@ecotech.tw"], requestId: "test-payroll-2026-08-wang-missing-payout" });
    expect(payroll.status, await payroll.clone().text()).toBe(200);
    const body = await payroll.json() as { run: { warnings: string[] } };
    expect(body.run.warnings.some((warning) => warning.includes("29 天所有適用櫃點都缺少當月出金資料"))).toBe(true);
    expect(body.run.warnings.some((warning) => warning.includes("請先完成出金表匯入"))).toBe(true);
  });
});
