-- 從薪資單不可變明細辨識同一政策／來源月份；有效個人 claim 才代表已核定。
-- 不回填或改寫舊薪資，撤回 claim 後自然釋出來源；舊人工加扣項沒有來源時不猜測。
CREATE VIEW hr_payroll_bonus_sources AS
WITH lines AS (
  SELECT p.payroll_run_id, p.employment_id, m.period_key, l.line_key,
    CASE WHEN json_valid(l.explanation_json) THEN l.explanation_json ELSE '{}' END AS explanation
  FROM hr_payslip_lines l
  JOIN hr_payslips p ON p.id=l.payslip_id
  JOIN hr_payroll_runs r ON r.id=p.payroll_run_id
  JOIN hr_payroll_periods m ON m.id=r.payroll_period_id
)
SELECT DISTINCT l.payroll_run_id, l.employment_id, l.period_key, v.policy_id,
  CASE json_extract(l.explanation, '$.performancePeriod')
    WHEN 'previous_month' THEN strftime('%Y-%m', date(l.period_key || '-01', '-1 month'))
    ELSE l.period_key END AS source_month
FROM lines l JOIN hr_bonus_policy_versions v ON v.id=json_extract(l.explanation, '$.policyVersionId')
WHERE l.line_key GLOB 'bonus_[0-9]*'
  AND json_extract(l.explanation, '$.performancePeriod') IN ('current_month', 'previous_month')
UNION
SELECT DISTINCT l.payroll_run_id, l.employment_id, l.period_key,
  json_extract(CASE WHEN json_valid(item.value) THEN item.value ELSE '{}' END, '$.policyId') AS policy_id,
  json_extract(CASE WHEN json_valid(item.value) THEN item.value ELSE '{}' END, '$.sourceMonth') AS source_month
FROM lines l, json_each(l.explanation, '$.bonusCalculation.items') item
WHERE l.line_key='offboarding_bonus'
  AND json_extract(CASE WHEN json_valid(item.value) THEN item.value ELSE '{}' END, '$.covered')=1
  AND json_extract(CASE WHEN json_valid(item.value) THEN item.value ELSE '{}' END, '$.policyId') IS NOT NULL
  AND json_extract(CASE WHEN json_valid(item.value) THEN item.value ELSE '{}' END, '$.sourceMonth') GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]';
--> statement-breakpoint
CREATE TRIGGER hr_payroll_bonus_source_insert_guard
BEFORE INSERT ON hr_payroll_closed_employees
WHEN EXISTS (
  SELECT 1 FROM hr_payroll_bonus_sources current_source
  JOIN hr_payroll_bonus_sources paid_source ON paid_source.employment_id=current_source.employment_id
    AND paid_source.policy_id=current_source.policy_id AND paid_source.source_month=current_source.source_month
    AND paid_source.payroll_run_id<>current_source.payroll_run_id
  JOIN hr_payroll_closed_employees c ON c.payroll_run_id=paid_source.payroll_run_id AND c.employment_id=paid_source.employment_id AND c.period_key=paid_source.period_key
  WHERE current_source.payroll_run_id=NEW.payroll_run_id AND current_source.employment_id=NEW.employment_id
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id)
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id AND w.person_kind='employee' AND w.person_id=c.employment_id)
)
BEGIN
  SELECT RAISE(ABORT, 'bonus_performance_idempotency_required');
END;
--> statement-breakpoint
CREATE TRIGGER hr_payroll_bonus_source_update_guard
BEFORE UPDATE OF payroll_run_id ON hr_payroll_closed_employees
WHEN NEW.payroll_run_id<>OLD.payroll_run_id AND EXISTS (
  SELECT 1 FROM hr_payroll_bonus_sources current_source
  JOIN hr_payroll_bonus_sources paid_source ON paid_source.employment_id=current_source.employment_id
    AND paid_source.policy_id=current_source.policy_id AND paid_source.source_month=current_source.source_month
    AND paid_source.payroll_run_id<>current_source.payroll_run_id
  JOIN hr_payroll_closed_employees c ON c.payroll_run_id=paid_source.payroll_run_id AND c.employment_id=paid_source.employment_id AND c.period_key=paid_source.period_key
  WHERE current_source.payroll_run_id=NEW.payroll_run_id AND current_source.employment_id=NEW.employment_id
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id)
    AND NOT EXISTS (SELECT 1 FROM hr_payroll_record_withdrawals w WHERE w.payroll_run_id=c.payroll_run_id AND w.person_kind='employee' AND w.person_id=c.employment_id)
)
BEGIN
  SELECT RAISE(ABORT, 'bonus_performance_idempotency_required');
END;
