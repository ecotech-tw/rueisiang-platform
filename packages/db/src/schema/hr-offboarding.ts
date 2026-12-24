import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth.js";
import { hrEmployments } from "./hr-people.js";
import { hrPayrollRuns } from "./hr-payroll-runs.js";

/** 離職日不是封存時間；核定金額與付款紀錄也不能混成同一個狀態。 */
export const hrOffboardings = sqliteTable("hr_offboardings", {
  employmentId: text("employment_id").primaryKey().references(() => hrEmployments.id, { onDelete: "restrict" }),
  lastDay: text("last_day").notNull(),
  reason: text("reason", { enum: ["resignation", "severance", "other"] }).notNull(),
  note: text("note").notNull(),
  annualLeaveMonthlyWageMinor: integer("annual_leave_monthly_wage_minor").notNull(),
  bonusMinor: integer("bonus_minor").notNull().default(0),
  bonusCalculationJson: text("bonus_calculation_json"),
  severanceMinor: integer("severance_minor").notNull().default(0),
  severanceCalculationJson: text("severance_calculation_json"),
  noticePayMinor: integer("notice_pay_minor").notNull().default(0),
  calculationBasis: text("calculation_basis").notNull(),
  deferredBonusNote: text("deferred_bonus_note").notNull().default(""),
  deferredBonusDueOn: text("deferred_bonus_due_on"),
  revision: integer("revision").notNull().default(1),
  createdBy: text("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  paidRunId: text("paid_run_id").references(() => hrPayrollRuns.id, { onDelete: "restrict" }),
  paidOn: text("paid_on"),
  paymentReference: text("payment_reference"),
  paidBy: text("paid_by").references(() => users.id, { onDelete: "restrict" }),
}, (t) => [
  check("ck_hr_offboardings_reason", sql`${t.reason} IN ('resignation', 'severance', 'other')`),
  check("ck_hr_offboardings_date", sql`length(${t.lastDay}) = 10`),
  check("ck_hr_offboardings_amounts", sql`${t.annualLeaveMonthlyWageMinor} >= 0 AND ${t.bonusMinor} >= 0 AND ${t.severanceMinor} >= 0 AND ${t.noticePayMinor} >= 0`),
  check("ck_hr_offboardings_note", sql`length(trim(${t.note})) BETWEEN 1 AND 1000 AND length(trim(${t.calculationBasis})) BETWEEN 1 AND 1000`),
  check("ck_hr_offboardings_deferred", sql`(length(${t.deferredBonusNote}) = 0 AND ${t.deferredBonusDueOn} IS NULL) OR (length(trim(${t.deferredBonusNote})) BETWEEN 1 AND 1000 AND length(${t.deferredBonusDueOn}) = 10)`),
  check("ck_hr_offboardings_revision", sql`${t.revision} > 0`),
  check("ck_hr_offboardings_payment", sql`(${t.paidRunId} IS NULL AND ${t.paidOn} IS NULL AND ${t.paymentReference} IS NULL AND ${t.paidBy} IS NULL) OR (${t.paidRunId} IS NOT NULL AND length(${t.paidOn}) = 10 AND length(trim(${t.paymentReference})) BETWEEN 1 AND 200 AND ${t.paidBy} IS NOT NULL)`),
]);
