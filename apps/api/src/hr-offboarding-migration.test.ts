import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { calculateHrPayroll, closeHrPayrollRun, createDatabase, createHrOffboarding, recordHrOffboardingPayment } from "@rueisiang/db";
import { createTargetOnlyD1, type LocalD1 } from "./local-d1/d1.js";

let d1: LocalD1 | undefined;
afterEach(() => d1?.sqlite.close());

it("離職 schema 與守衛以 D1 每支單一交易套用，不改既有人事資料，且阻止已付款結果被撤回", async () => {
  d1 = createTargetOnlyD1();
  const sqlite = d1.sqlite;
  sqlite.exec("DROP TRIGGER IF EXISTS hr_payroll_bonus_source_insert_guard; DROP TRIGGER IF EXISTS hr_payroll_bonus_source_update_guard; DROP VIEW IF EXISTS hr_payroll_bonus_sources");
  const triggers = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'hr_offboarding_%'").all() as { name: string }[];
  for (const trigger of triggers) sqlite.exec(`DROP TRIGGER "${trigger.name}"`);
  sqlite.exec("DROP TABLE hr_offboardings");
  sqlite.exec("INSERT INTO users (id, email, status) VALUES ('admin', 'admin@example.test', 'active'), ('employee', 'employee@example.test', 'active')");
  sqlite.exec("INSERT INTO hr_employments (id, employee_user_id, employee_number, legal_name) VALUES ('employment', 'employee', 'E001', '保留同仁')");
  sqlite.exec("INSERT INTO hr_employment_service_periods (employment_id, service_start_on) VALUES ('employment', '2026-01-01')");
  sqlite.exec("INSERT INTO hr_compensation_versions (id, employment_id, version_number, valid_from, pay_basis, base_amount_minor, created_by) VALUES ('salary', 'employment', 1, '2026-01-01', 'monthly', 3600000, 'admin')");
  for (const file of ["0267_natural_slayback.sql", "0268_offboarding_guards.sql", "0269_lying_maestro.sql", "0270_futuristic_lucky_pierre.sql", "0271_offboarding_bonus_source_guard.sql"]) {
    const sql = readFileSync(new URL(`../../../packages/db/migrations/${file}`, import.meta.url), "utf8");
    sqlite.exec("BEGIN");
    try { sqlite.exec(sql); sqlite.exec("COMMIT"); } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  }
  expect(sqlite.prepare("SELECT legal_name FROM hr_employments WHERE id='employment'").get()).toEqual({ legal_name: "保留同仁" });
  expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'hr_offboarding_%'").get()).toEqual({ n: 6 });
  const db = createDatabase(d1 as never);
  const actor = { id: "admin", email: "admin@example.test" };
  await createHrOffboarding(db, "employment", { lastDay: "2026-04-15", reason: "resignation", note: "生涯規劃", revision: 1, reviewed: true, annualLeaveMonthlyWageMinor: 3600000, bonusMinor: 0, severanceMinor: 0, severanceCalculation: { regime: "new", mode: "auto" }, noticePayMinor: 0, calculationBasis: "已核對假勤、補休、保費及稅款", deferredBonusNote: "", deferredBonusDueOn: null }, actor);
  const run = await calculateHrPayroll(db, { periodKey: "2026-04", employeeUserIds: ["employee"], workerIds: [] }, actor);
  await closeHrPayrollRun(db, run.runId, actor);
  await recordHrOffboardingPayment(db, "employment", { runId: run.runId, paidOn: "2026-04-15", paymentReference: "BANK-001", revision: 1 }, actor);
  expect(() => sqlite.prepare("UPDATE hr_payroll_runs SET status='ready' WHERE id=?").run(run.runId)).toThrow("offboarding_data_invalid");
  expect(() => sqlite.prepare("UPDATE hr_payroll_periods SET status='open' WHERE period_key='2026-04'").run()).toThrow("payroll_period_closed");
  expect(() => sqlite.prepare("DELETE FROM hr_payroll_closed_employees WHERE payroll_run_id=?").run(run.runId)).toThrow("offboarding_data_invalid");
  expect(() => sqlite.prepare("DELETE FROM hr_payslips WHERE payroll_run_id=?").run(run.runId)).toThrow("offboarding_data_invalid");
  expect(() => sqlite.prepare("INSERT INTO hr_payroll_withdrawals (payroll_run_id, reason, withdrawn_by) VALUES (?, '直接撤回', 'admin')").run(run.runId)).toThrow("offboarding_data_invalid");
  expect(() => sqlite.prepare("UPDATE hr_employments SET archived_at=NULL WHERE id='employment'").run()).toThrow("offboarding_data_invalid");
  expect(sqlite.prepare("SELECT count(*) AS n FROM hr_payslips").get()).toEqual({ n: 1 });
  expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
