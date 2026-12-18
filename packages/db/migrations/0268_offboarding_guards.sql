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
