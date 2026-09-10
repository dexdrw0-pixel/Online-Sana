-- =============================================================================
-- 00001_init.sql — Sana Clinic Dashboard — LOCAL PostgreSQL baseline
-- -----------------------------------------------------------------------------
-- Destination: plain local PostgreSQL 18, database `sana`, role `sana_app`
-- (table owner). Source: pg_dump --schema-only of the hosted Supabase project
-- (public schema) + the checked-in RPC migration 00003.
--
-- This is a SINGLE-FILE baseline. It does NOT need Supabase, but it also does
-- NOT include Supabase-only infrastructure. Every such piece is called out
-- below so nothing is dropped silently:
--
--   1. auth.users          → replaced by `app_users` (email + hash). clinics.user_id
--                            FK now points at app_users.id instead of auth.users.id.
--   2. RLS policies        → all 22 policies referenced auth.uid() (Supabase
--                            JWT). Local Postgres has no auth.uid(), and the
--                            app role is the table owner (owner bypasses RLS),
--                            so the policies are OMITTED. Access control now
--                            lives in the API server (clinic_id derived from
--                            the session), not the DB.
--   3. notify_n8n_on_clinic_signup → used net.http_post() (pg_net extension,
--                            Supabase-only) to call the n8n webhook
--                            "new-clinic-signup" on clinics INSERT. Per the
--                            project owner this Gmail alert is NOT being
--                            ported locally, so the function + trigger are
--                            NOT included here.
--   4. rls_auto_enable     → Supabase event trigger that auto-enables RLS on
--                            new tables. Not applicable; excluded.
--   5. Client-side RPCs    → the ~30 sanitized JSON RPCs (create_doctor,
--                            get_services, search_patients, ...) were built
--                            for the old hosted client and are not used by the
--                            current SPA (it reads tables directly via
--                            PostgREST). Excluded; the API server implements
--                            those operations instead.
--   6. book_appointment    → the hosted DB still holds the OLD
--                            (p_doctor_name) overloads; migration 00003 was
--                            never applied there. The authoritative modern
--                            signature (p_doctor_id, dedup, atomic) is what is
--                            created here, verbatim from 00003.
--   7. "patient data sync trigger" → a custom patient-sync trigger was expected
--                            but does NOT exist in the hosted DB (the only 3
--                            triggers are conversation timestamp, inventory
--                            transaction apply, and the n8n signup webhook).
-- =============================================================================

BEGIN;

-- ── 1. App users (replaces Supabase auth.users) ─────────────────────────────
-- The hosted schema kept user credentials in auth.users. Locally we keep the
-- same data the SPA actually uses: email + bcrypt/argon2 hash + display info.

CREATE TABLE public.app_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    owner_name text,
    phone text,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT app_users_pkey PRIMARY KEY (id),
    CONSTRAINT app_users_email_key UNIQUE (email)
);

-- ── 2. Tables (verbatim column definitions from the hosted pg_dump) ─────────

CREATE TABLE public.clinics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    name text NOT NULL,
    phone text,
    address text,
    business_hours_open text,
    business_hours_close text,
    instagram_handle text,
    facebook_page text,
    logo_url text,
    is_active boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    owner_name text,
    plan text DEFAULT 'basic'::text NOT NULL,
    email text,
    ai_webhook_url text,
    CONSTRAINT clinics_plan_check CHECK ((plan = ANY (ARRAY['basic'::text, 'premium'::text])))
);

CREATE TABLE public.patients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    phone_number text,
    created_at timestamp with time zone DEFAULT now(),
    notes text
);

CREATE TABLE public.doctors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    specialty text,
    phone text,
    is_active boolean DEFAULT true
);

CREATE TABLE public.services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    price numeric DEFAULT 0,
    duration integer DEFAULT 30
);

CREATE TABLE public.appointments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    doctor_id uuid,
    appointment_date date NOT NULL,
    appointment_time time without time zone NOT NULL,
    status text DEFAULT 'Booked'::text NOT NULL,
    service_requested text,
    price numeric DEFAULT 0,
    amount_paid numeric DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    patient_id uuid,
    reminder_sent boolean DEFAULT false
);

CREATE TABLE public.treatment_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    patient_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    diagnosis text NOT NULL,
    procedures text,
    status text DEFAULT 'Planned'::text,
    created_at timestamp with time zone DEFAULT now(),
    doctor_id uuid,
    notes text
);

CREATE TABLE public.patient_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    patient_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    doctor_id uuid,
    note_text text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.patient_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    patient_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    file_url text NOT NULL,
    file_type text NOT NULL,
    file_size_bytes bigint NOT NULL,
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    file_name text DEFAULT ''::text NOT NULL
);

CREATE TABLE public.inventory_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    category text,
    unit text DEFAULT 'unit'::text NOT NULL,
    quantity_on_hand numeric DEFAULT 0 NOT NULL,
    reorder_threshold numeric DEFAULT 0 NOT NULL,
    unit_cost numeric,
    supplier text,
    expiry_date date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.inventory_transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    item_id uuid NOT NULL,
    change_type text NOT NULL,
    quantity_change numeric NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_transactions_change_type_check CHECK ((change_type = ANY (ARRAY['restock'::text, 'usage'::text, 'adjustment'::text, 'waste'::text])))
);

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    title text DEFAULT 'New conversation'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid DEFAULT '00000000-0000-0000-0000-000000000000'::uuid NOT NULL,
    channel text DEFAULT 'dashboard'::text NOT NULL
);

CREATE TABLE public.chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    role text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text, 'system'::text, 'tool'::text])))
);

-- ── 3. Primary keys ─────────────────────────────────────────────────────────

ALTER TABLE ONLY public.clinics         ADD CONSTRAINT clinics_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.patients        ADD CONSTRAINT patients_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.doctors         ADD CONSTRAINT doctors_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.services        ADD CONSTRAINT services_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.appointments    ADD CONSTRAINT appointments_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.treatment_plans ADD CONSTRAINT treatment_plans_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.patient_notes   ADD CONSTRAINT patient_notes_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.patient_files   ADD CONSTRAINT patient_files_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.inventory_items ADD CONSTRAINT inventory_items_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.inventory_transactions ADD CONSTRAINT inventory_transactions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.conversations   ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.chat_messages   ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);

-- unique constraints
ALTER TABLE ONLY public.clinics ADD CONSTRAINT clinics_user_id_key UNIQUE (user_id);

-- ── 4. Foreign keys ─────────────────────────────────────────────────────────
-- NOTE: clinics.user_id now references app_users.id instead of auth.users.id.

ALTER TABLE ONLY public.clinics
    ADD CONSTRAINT clinics_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id);

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);
ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);
ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);
ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);
ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);
ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.doctors(id);

ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);
ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);
ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);

ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);
ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);
ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);

-- ── 5. Indexes (verbatim from pg_dump) ──────────────────────────────────────

CREATE INDEX idx_appointments_clinic_date_time ON public.appointments USING btree (clinic_id, appointment_date, appointment_time);
CREATE INDEX idx_appointments_doctor_date      ON public.appointments USING btree (doctor_id, appointment_date);
CREATE INDEX idx_appointments_patient_clinic   ON public.appointments USING btree (patient_id, clinic_id);
CREATE INDEX idx_chat_messages_conversation_id ON public.chat_messages USING btree (conversation_id, created_at);
CREATE INDEX idx_conversations_clinic_id       ON public.conversations USING btree (clinic_id, updated_at DESC);
CREATE INDEX idx_conversations_clinic_user     ON public.conversations USING btree (clinic_id, user_id, updated_at DESC);
CREATE INDEX idx_doctors_clinic_active         ON public.doctors USING btree (clinic_id, is_active);
CREATE INDEX idx_patient_files_patient         ON public.patient_files USING btree (patient_id, clinic_id);
CREATE INDEX idx_patient_notes_patient         ON public.patient_notes USING btree (patient_id, clinic_id);
CREATE INDEX idx_patients_clinic_name          ON public.patients USING btree (clinic_id, lower(name));
CREATE INDEX idx_patients_clinic_phone         ON public.patients USING btree (clinic_id, phone_number);
CREATE INDEX idx_services_clinic_name          ON public.services USING btree (clinic_id, lower(name));
CREATE INDEX idx_treatment_plans_patient       ON public.treatment_plans USING btree (patient_id, clinic_id);

-- ── 6. Trigger functions + triggers (pure PL/pgSQL, portable) ───────────────

CREATE FUNCTION public.apply_inventory_transaction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  update public.inventory_items
  set quantity_on_hand = quantity_on_hand + new.quantity_change,
      updated_at = now()
  where id = new.item_id;
  return new;
end;
$$;

CREATE TRIGGER trg_apply_inventory_transaction
    AFTER INSERT ON public.inventory_transactions
    FOR EACH ROW
    EXECUTE FUNCTION public.apply_inventory_transaction();

CREATE FUNCTION public.update_conversation_timestamp() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE conversations
  SET updated_at = now()
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_chat_message_insert
    AFTER INSERT ON public.chat_messages
    FOR EACH ROW
    EXECUTE FUNCTION public.update_conversation_timestamp();

-- ── 7. book_appointment — authoritative atomic booking RPC ──────────────────
-- Verbatim from migration 00003 (the modern signature). SECURITY DEFINER is
-- retained so quantity-affecting logic runs with table-owner privileges.
-- The Supabase `authenticated` grant lines are dropped (no such role locally;
-- the API server calls this as sane_app via a dedicated database session).

CREATE OR REPLACE FUNCTION public.book_appointment(
  p_clinic_id uuid,
  p_date date,
  p_time time,
  p_patient_id uuid DEFAULT NULL,
  p_doctor_id uuid DEFAULT NULL,
  p_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_service text DEFAULT NULL,
  p_price numeric DEFAULT 0
) RETURNS TABLE (
  appointment_id uuid,
  patient_id uuid,
  patient_created boolean,
  warned_duplicate boolean,
  matched_patient_name text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_patient_id uuid;
  v_patient_created boolean := false;
  v_warned boolean := false;
  v_matched_name text := NULL;
  v_phone text := btrim(coalesce(p_phone, ''));
  v_name text := btrim(coalesce(p_name, ''));
  v_appointment_id uuid;
  v_conflict_name text;
BEGIN
  -- ---- Resolve the patient ----
  IF p_patient_id IS NOT NULL THEN
    SELECT id, name INTO v_patient_id, v_matched_name
      FROM patients WHERE id = p_patient_id;
    IF v_patient_id IS NULL THEN
      RAISE EXCEPTION 'Patient % not found for this clinic', p_patient_id
        USING ERRCODE = 'P0001';
    END IF;

  ELSIF v_phone <> '' THEN
    SELECT id, name INTO v_patient_id, v_matched_name
      FROM patients
      WHERE clinic_id = p_clinic_id AND phone_number = v_phone
      ORDER BY created_at ASC, id ASC
      LIMIT 1;

    IF v_patient_id IS NULL THEN
      INSERT INTO patients (clinic_id, name, phone_number)
      VALUES (p_clinic_id, coalesce(nullif(v_name, ''), 'Unknown'), v_phone)
      RETURNING id INTO v_patient_id;
      v_patient_created := true;
    ELSE
      IF v_name <> '' AND lower(v_name) <> lower(coalesce(v_matched_name, '')) THEN
        v_warned := true;
      END IF;
    END IF;

  ELSIF v_name <> '' THEN
    SELECT id INTO v_patient_id
      FROM patients
      WHERE clinic_id = p_clinic_id AND name = v_name
      ORDER BY created_at ASC, id ASC
      LIMIT 1;

    IF v_patient_id IS NULL THEN
      INSERT INTO patients (clinic_id, name, phone_number)
      VALUES (p_clinic_id, v_name, '')
      RETURNING id INTO v_patient_id;
      v_patient_created := true;
    END IF;

  ELSE
    RAISE EXCEPTION 'A patient_id or a phone number is required to book an appointment'
      USING ERRCODE = 'P0001';
  END IF;

  -- ---- Slot conflict check (same clinic + doctor + date + time, Booked) ----
  IF p_doctor_id IS NOT NULL THEN
    SELECT p2.name INTO v_conflict_name
      FROM appointments a
      JOIN patients p2 ON p2.id = a.patient_id
      WHERE a.clinic_id = p_clinic_id
        AND a.doctor_id = p_doctor_id
        AND a.appointment_date = p_date
        AND a.appointment_time = p_time
        AND a.status = 'Booked'
      LIMIT 1;
    IF v_conflict_name IS NOT NULL THEN
      RAISE EXCEPTION 'SLOT_UNAVAILABLE:%:%', v_conflict_name, p_time
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- ---- Insert the appointment ----
  INSERT INTO appointments (
    clinic_id, patient_id, doctor_id,
    appointment_date, appointment_time, service_requested, price, status, amount_paid
  ) VALUES (
    p_clinic_id, v_patient_id, p_doctor_id,
    p_date, p_time, p_service, coalesce(p_price, 0), 'Booked', 0
  )
  RETURNING id INTO v_appointment_id;

  RETURN QUERY
    SELECT v_appointment_id, v_patient_id, v_patient_created, v_warned, v_matched_name;
END;
$$;

-- The API server talks to this function as the `sana_app` role (owner of both
-- the function and the tables), so it can execute without explicit grants.

-- ── 8. RLS status ───────────────────────────────────────────────────────────
-- RLS is enabled on every table to mirror the hosted schema, but the original
-- 22 auth.uid()-based policies are intentionally NOT recreated here. The table
-- owner (sana_app) bypasses RLS anyway, so it is enforcement-agnostic — real
-- access control is enforced by the API server using the clinic_id derived
-- from the caller's session. See file header, item 2.

ALTER TABLE public.appointments        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinics             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_files       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_notes       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.treatment_plans     ENABLE ROW LEVEL SECURITY;

COMMIT;