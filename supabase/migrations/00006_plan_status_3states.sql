-- 00006_plan_status_3states.sql
-- Treatment plan statuses are now exactly: In Progress, Completed, Cancelled.
--
-- What this does and why it is safe:
--   * Legacy rows in Planned / Draft / Approved become In Progress (an
--     approved-but-unfinished plan is, operationally, in progress).
--   * Legacy 'Canceled' (single l) becomes 'Cancelled' to match the
--     appointment spelling used everywhere else in the app.
--   * Status history rows are left untouched on purpose (audit trail keeps
--     the original values).
-- Idempotent: re-running matches zero rows.
UPDATE public.treatment_plans SET status = 'In Progress'
WHERE status IN ('Planned', 'Draft', 'Approved');
UPDATE public.treatment_plans SET status = 'Cancelled'
WHERE status IN ('Canceled');
