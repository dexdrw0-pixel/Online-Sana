-- 00003_planning_foundation.sql
-- Advanced planning calendar + unified patient timeline + modern treatment plans.
-- Idempotent building blocks only (tracked by filename in schema_migrations).

-- ── payments: single source of truth for money movement ─────────────────────
-- Each row is one received payment against exactly one owner (an appointment
-- or a treatment plan). Partial payments are multiple rows. Balances are
-- always derived (owner total − SUM(amount)); nothing is stored twice.
CREATE TABLE IF NOT EXISTS public.payments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  clinic_id uuid NOT NULL,
  patient_id uuid,
  owner_type text NOT NULL CHECK (owner_type IN ('appointment', 'treatment_plan')),
  owner_id uuid NOT NULL,
  appointment_id uuid,
  amount numeric NOT NULL DEFAULT 0,
  method text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'card', 'transfer')),
  note text DEFAULT '',
  paid_at timestamptz DEFAULT now(),
  created_by uuid,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT payments_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS payments_owner_idx ON public.payments (clinic_id, owner_type, owner_id);
CREATE INDEX IF NOT EXISTS payments_patient_idx ON public.payments (clinic_id, patient_id, paid_at DESC);

-- ── treatment plan line items ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.treatment_plan_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  plan_id uuid NOT NULL REFERENCES public.treatment_plans(id) ON DELETE CASCADE,
  description text NOT NULL DEFAULT '',
  quantity numeric NOT NULL DEFAULT 1,
  unit_price numeric NOT NULL DEFAULT 0,
  discount_pct numeric NOT NULL DEFAULT 0,
  subtotal numeric NOT NULL DEFAULT 0,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT treatment_plan_items_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS treatment_plan_items_plan_idx ON public.treatment_plan_items (plan_id, sort_order);

-- Backfill: legacy `procedures` text becomes one line item (money-neutral).
INSERT INTO public.treatment_plan_items (plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order)
SELECT id, TRIM(procedures), 1, 0, 0, 0, 0
FROM public.treatment_plans
WHERE NULLIF(TRIM(COALESCE(procedures, '')), '') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.treatment_plan_items i WHERE i.plan_id = treatment_plans.id);

-- ── treatment plan status history (approval audit trail) ────────────────────
CREATE TABLE IF NOT EXISTS public.treatment_plan_status_history (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  plan_id uuid NOT NULL REFERENCES public.treatment_plans(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  changed_by uuid,
  changed_at timestamptz DEFAULT now(),
  note text DEFAULT '',
  CONSTRAINT treatment_plan_status_history_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS treatment_plan_status_history_plan_idx ON public.treatment_plan_status_history (plan_id, changed_at DESC);

-- ── appointment audit timestamps (timeline source) ──────────────────────────
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS canceled_at timestamptz;
-- Legacy rows: fall back to creation time so history still renders.
UPDATE public.appointments SET completed_at = created_at WHERE status = 'Completed' AND completed_at IS NULL;
UPDATE public.appointments SET canceled_at = created_at WHERE status IN ('Cancelled', 'Canceled') AND canceled_at IS NULL;

-- ── treatment plan workflow fields ──────────────────────────────────────────
ALTER TABLE public.treatment_plans ADD COLUMN IF NOT EXISTS status_time timestamptz;
ALTER TABLE public.treatment_plans ADD COLUMN IF NOT EXISTS approved_by uuid;
ALTER TABLE public.treatment_plans ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE public.treatment_plans ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
UPDATE public.treatment_plans SET status_time = created_at WHERE status_time IS NULL;
UPDATE public.treatment_plans SET status = 'Draft' WHERE status = 'Planned';

-- ── doctors: calendar color + working hours ─────────────────────────────────
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS working_hours jsonb;
-- Stable palette assignment for existing doctors (NULLs only).
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY name, id) AS rn
  FROM public.doctors WHERE color IS NULL
)
UPDATE public.doctors d
SET color = (ARRAY['#4f8cff', '#22c55e', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6'])[((ranked.rn - 1) % 6) + 1]
FROM ranked WHERE d.id = ranked.id;

-- ── clinics: currency + slot buffer ─────────────────────────────────────────
ALTER TABLE public.clinics ADD COLUMN IF NOT EXISTS currency text DEFAULT 'DZD';
ALTER TABLE public.clinics ADD COLUMN IF NOT EXISTS slot_buffer_minutes integer DEFAULT 10;
UPDATE public.clinics SET currency = 'DZD' WHERE currency IS NULL;
UPDATE public.clinics SET slot_buffer_minutes = 10 WHERE slot_buffer_minutes IS NULL;

-- ── timeline + planning indexes ─────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS appointments_patient_created_idx ON public.appointments (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS appointments_doctor_day_idx ON public.appointments (clinic_id, doctor_id, appointment_date, appointment_time);
CREATE INDEX IF NOT EXISTS treatment_plans_patient_idx ON public.treatment_plans (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS patient_notes_patient_idx ON public.patient_notes (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS patient_files_patient_idx ON public.patient_files (clinic_id, patient_id, created_at DESC);
