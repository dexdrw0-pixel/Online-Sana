-- 00005_soft_void_payments.sql
-- Voided payments stay visible as an audit trail instead of being deleted.
--
-- What this does and why it is safe:
--   * Adds a nullable `voided_at` timestamp to `payments`. NULL = counts
--     toward totals; set = voided, excluded from every SUM.
--   * No existing rows are modified (all current payments keep counting).
--   * The DELETE /api/payments/:id endpoint becomes a soft void
--     (UPDATE voided_at = now()); its response contract is unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS; re-running is a no-op.
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS voided_at timestamptz;
CREATE INDEX IF NOT EXISTS payments_voided_idx ON public.payments (clinic_id, owner_type, owner_id, voided_at);
