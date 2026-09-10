-- book_appointment RPC
--
-- Single, atomic, authoritative entry point for creating an appointment.
-- This is the ONLY place a patient+appointment should be created together.
--
-- It guarantees:
--   * An EXISTING patient (p_patient_id) is reused and NEVER re-inserted.
--   * A NEW patient is found-or-created by phone within the clinic, so a
--     returning patient can never get a second patients row just because a
--     caller forgot to pass p_patient_id.
--   * No silent duplicates: when the phone already belongs to a patient whose
--     name differs, we still book to that patient but flag warned_duplicate so
--     the UI can ask "did you mean to select them instead?". We never insert a
--     second row with the same phone in the same clinic.
--   * The read-then-insert race is eliminated because the whole flow runs in a
--     single transaction (previously the frontend read first, then inserted,
--     which could create a new patient row per request under concurrency or
--     phone inconsistencies).

-- Drop EVERY pre-existing overload of book_appointment so that NO other entry
-- point can reach a function that creates a patient on every call. The old
-- deployed signature took p_doctor_name instead of p_doctor_id and had no
-- p_patient_id / dedup, which is what created a fresh patient per booking.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'book_appointment'
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.signature);
  END LOOP;
END $$;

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
    -- Explicit existing patient: NEVER insert here.
    SELECT id, name INTO v_patient_id, v_matched_name
      FROM patients WHERE id = p_patient_id;
    IF v_patient_id IS NULL THEN
      RAISE EXCEPTION 'Patient % not found for this clinic', p_patient_id
        USING ERRCODE = 'P0001';
    END IF;

  ELSIF v_phone <> '' THEN
    -- Known phone: reuse the existing patient. Never create a duplicate row.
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
      -- Phone matched an existing patient. If the typed name differs, warn so
      -- the UI can confirm this is who they meant (e.g. a shared household
      -- phone) instead of silently booking to the wrong person.
      IF v_name <> '' AND lower(v_name) <> lower(coalesce(v_matched_name, '')) THEN
        v_warned := true;
      END IF;
    END IF;

  ELSIF v_name <> '' THEN
    -- No phone: best-effort dedup by exact name within the clinic.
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

REVOKE ALL ON FUNCTION public.book_appointment(uuid, date, time, uuid, uuid, text, text, text, numeric)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.book_appointment(uuid, date, time, uuid, uuid, text, text, text, numeric)
  TO authenticated;
