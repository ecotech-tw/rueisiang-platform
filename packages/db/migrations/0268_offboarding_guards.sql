-- 付款與撤回可能由不同請求同時進入；以資料庫守衛保護已付款的原始薪資。
CREATE TRIGGER hr_offboarding_paid_run_guard
BEFORE UPDATE OF status ON hr_payroll_runs
WHEN NEW.status <> OLD.status AND NOT (OLD.status='ready' AND NEW.status='closed')
  AND EXISTS (SELECT 1 FROM hr_offboardings WHERE paid_run_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER hr_offboarding_paid_record_withdrawal_guard
BEFORE INSERT ON hr_payroll_record_withdrawals
WHEN NEW.person_kind='employee' AND EXISTS (SELECT 1 FROM hr_offboardings WHERE employment_id=NEW.person_id AND paid_run_id=NEW.payroll_run_id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER hr_offboarding_paid_run_withdrawal_guard
BEFORE INSERT ON hr_payroll_withdrawals
WHEN EXISTS (SELECT 1 FROM hr_offboardings WHERE paid_run_id=NEW.payroll_run_id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER hr_offboarding_paid_claim_delete_guard
BEFORE DELETE ON hr_payroll_closed_employees
WHEN EXISTS (SELECT 1 FROM hr_offboardings WHERE employment_id=OLD.employment_id AND paid_run_id=OLD.payroll_run_id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER hr_offboarding_paid_payslip_delete_guard
BEFORE DELETE ON hr_payslips
WHEN EXISTS (SELECT 1 FROM hr_offboardings WHERE employment_id=OLD.employment_id AND paid_run_id=OLD.payroll_run_id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
-- 復職沿用原 employmentId 會抹掉薪資截止日；正式離職不能走舊的封存復原入口。
CREATE TRIGGER hr_offboarding_employment_restore_guard
BEFORE UPDATE OF archived_at ON hr_employments
WHEN NEW.archived_at IS NULL AND EXISTS (SELECT 1 FROM hr_offboardings WHERE employment_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'offboarding_data_invalid');
END;
--> statement-breakpoint
-- 逐筆撤回最後一人時，期間也可能已鎖定；仍須保有撤回紀錄且原 claim 已移除才能重開。
DROP TRIGGER IF EXISTS trg_hr_payroll_period_closed_update;
--> statement-breakpoint
CREATE TRIGGER trg_hr_payroll_period_closed_update
BEFORE UPDATE ON hr_payroll_periods
WHEN OLD.status='closed' AND (
  NEW.status<>'open' OR (
    NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w JOIN hr_payroll_runs r ON r.id=w.payroll_run_id WHERE r.payroll_period_id=OLD.id AND r.status='ready')
    AND NOT EXISTS (
      SELECT 1 FROM hr_payroll_record_withdrawals w JOIN hr_payroll_runs r ON r.id=w.payroll_run_id
      WHERE r.payroll_period_id=OLD.id AND (
        (w.person_kind='employee' AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_employees c WHERE c.period_key=OLD.period_key AND c.employment_id=w.person_id))
        OR (w.person_kind='worker' AND NOT EXISTS (SELECT 1 FROM hr_payroll_closed_workers c WHERE c.period_key=OLD.period_key AND c.worker_id=w.person_id))
      )
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'payroll_period_closed');
END;
