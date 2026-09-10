--
-- PostgreSQL database dump
--

\restrict BVQeWaidCKqJVCzogJYin1eHsQyvq4lF0VdxNAIlcFE7lZuAAhrd2XHTUQiPM51

-- Dumped from database version 17.6
-- Dumped by pg_dump version 18.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: add_patient_note(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.add_patient_note(p_patient_id uuid, p_note_text text, p_doctor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_note_id   uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  IF p_note_text IS NULL OR btrim(p_note_text) = '' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Note text is required',
      jsonb_build_object('code', '22023', 'detail', 'p_note_text must not be empty'));
  END IF;

  INSERT INTO public.patient_notes (patient_id, clinic_id, doctor_id, note_text)
  VALUES (p_patient_id, v_clinic_id, p_doctor_id, btrim(p_note_text))
  RETURNING id INTO v_note_id;

  SELECT jsonb_build_object(
    'note_id', id, 'patient_id', patient_id, 'clinic_id', clinic_id,
    'doctor_id', doctor_id, 'note_text', note_text, 'created_at', created_at
  ) INTO v_data
  FROM public.patient_notes WHERE id = v_note_id;

  RETURN public.sana_json_envelope(true, v_data, 'Note added successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to add note: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION add_patient_note(p_patient_id uuid, p_note_text text, p_doctor_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.add_patient_note(p_patient_id uuid, p_note_text text, p_doctor_id uuid) IS 'Adds a clinical note to a patient.';


--
-- Name: apply_inventory_transaction(); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: book_appointment(uuid, text, text, text, date, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.book_appointment(p_clinic_id uuid, p_doctor_name text, p_name text, p_phone text, p_date date, p_time text, p_service text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id   uuid;
  v_time        time;
  v_patient_id  uuid;
  v_doctor_id   uuid;
  v_price       numeric;
  v_appt_id     uuid;
  v_data        jsonb;
  v_suggest     jsonb;
  v_close       time;
  v_conflict_id uuid;
  v_patient_name text;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  -- Validate required fields
  IF p_date IS NULL
     OR p_name IS NULL OR btrim(p_name) = ''
     OR p_phone IS NULL OR btrim(p_phone) = ''
     OR p_time IS NULL OR btrim(p_time) = '' THEN
    RETURN public.sana_json_envelope(
      false, NULL,
      'Missing required parameters (date, patient name, phone, time)',
      jsonb_build_object('code', '22023', 'detail', 'p_date, p_name, p_phone, p_time are required'));
  END IF;

  -- Normalize the raw time — reject instead of guessing
  v_time := public.sana_normalize_appointment_time(p_time);
  IF v_time IS NULL THEN
    RETURN public.sana_json_envelope(
      false, NULL,
      format('Invalid appointment time: %s', p_time),
      jsonb_build_object('code', '22007', 'detail', 'Use 24h "HH:MM" or "H:MM am/pm"'));
  END IF;

  v_patient_id := public.sana_find_or_create_patient(v_clinic_id, p_name, p_phone);
  v_doctor_id  := public.sana_resolve_doctor(v_clinic_id, p_doctor_name);

  -- Auto price from the services table
  v_price := 0;
  IF p_service IS NOT NULL AND btrim(p_service) <> '' THEN
    SELECT price INTO v_price
    FROM public.services
    WHERE clinic_id = v_clinic_id
      AND lower(btrim(name)) = lower(btrim(p_service))
    LIMIT 1;
    v_price := COALESCE(v_price, 0);
  END IF;

  -- Slot conflict check (matches the partial unique index on active slots)
  SELECT a.id, pat.name INTO v_conflict_id, v_patient_name
  FROM public.appointments a
  LEFT JOIN public.patients pat ON pat.id = a.patient_id
  WHERE a.clinic_id = v_clinic_id
    AND a.doctor_id IS NOT DISTINCT FROM v_doctor_id
    AND a.appointment_date = p_date
    AND a.appointment_time = v_time
    AND a.status IS DISTINCT FROM 'Cancelled'
  LIMIT 1;

  IF v_conflict_id IS NOT NULL THEN
    SELECT COALESCE(public.sana_parse_time(business_hours_close), '20:00'::time)
    INTO v_close
    FROM public.clinics
    WHERE id = v_clinic_id;

    v_suggest := public.sana_next_free_slots(v_clinic_id, v_doctor_id, p_date, v_time, 30, 3, v_close);

    RETURN public.sana_json_envelope(
      false,
      jsonb_build_object(
        'conflict_time',    to_char(v_time, 'HH24:MI'),
        'conflict_patient', COALESCE(v_patient_name, 'Unknown'),
        'suggested_slots',  COALESCE(v_suggest, '[]'::jsonb)
      ),
      'Slot unavailable',
      jsonb_build_object('code', '23505', 'detail', 'An active appointment already occupies this slot'));
  END IF;

  INSERT INTO public.appointments (
    clinic_id, patient_id, doctor_id,
    appointment_date, appointment_time,
    service_requested, price, status, amount_paid
  ) VALUES (
    v_clinic_id, v_patient_id, v_doctor_id,
    p_date, v_time,
    p_service, v_price, 'Booked', 0
  )
  RETURNING id INTO v_appt_id;

  SELECT jsonb_build_object(
    'appointment_id',   a.id,
    'clinic_id',        a.clinic_id,
    'patient_id',       a.patient_id,
    'patient_name',     pat.name,
    'patient_phone',    pat.phone_number,
    'doctor_id',        a.doctor_id,
    'doctor_name',      doc.name,
    'appointment_date', a.appointment_date,
    'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
    'service_requested', a.service_requested,
    'price',            a.price,
    'amount_paid',      a.amount_paid,
    'status',           a.status,
    'created_at',       a.created_at
  ) INTO v_data
  FROM public.appointments a
  LEFT JOIN public.patients pat ON pat.id = a.patient_id
  LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
  WHERE a.id = v_appt_id;

  RETURN public.sana_json_envelope(true, v_data, 'Appointment booked successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to book appointment: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION book_appointment(p_clinic_id uuid, p_doctor_name text, p_name text, p_phone text, p_date date, p_time text, p_service text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.book_appointment(p_clinic_id uuid, p_doctor_name text, p_name text, p_phone text, p_date date, p_time text, p_service text) IS 'Books an appointment: finds/creates the patient, resolves the doctor by name, auto-prices the service, guards the slot, and returns the created appointment.';


--
-- Name: book_appointment(uuid, text, text, text, date, time without time zone, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.book_appointment(p_clinic_id uuid, p_doctor_name text, p_name text, p_phone text, p_date date, p_time time without time zone, p_service text) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
declare
  v_patient_id uuid;
  v_price numeric;
  v_matched_service text;
  v_doctor_id uuid;
  conflict_count int;
begin
  select name, price into v_matched_service, v_price
  from services
  where clinic_id = p_clinic_id 
    and lower(trim(name)) = lower(trim(p_service))
  limit 1;

  if v_price is null then
    return json_build_object('success', false, 'error', 'unknown_service');
  end if;

  if p_doctor_name is not null then
    select id into v_doctor_id
    from doctors
    where clinic_id = p_clinic_id
      and lower(trim(name)) = lower(trim(p_doctor_name))
      and is_active = true
    limit 1;
  end if;

  select id into v_patient_id
  from patients
  where clinic_id = p_clinic_id and phone_number = p_phone
  limit 1;

  if v_patient_id is null then
    insert into patients (clinic_id, name, phone_number)
    values (p_clinic_id, p_name, p_phone)
    returning id into v_patient_id;
  end if;

  select count(*) into conflict_count
  from appointments
  where clinic_id = p_clinic_id
    and appointment_date = p_date
    and appointment_time = p_time
    and status != 'Cancelled';

  if conflict_count > 0 then
    return json_build_object('success', false, 'conflict', true);
  end if;

  insert into appointments (clinic_id, doctor_id, patient_id, appointment_date, appointment_time, service_requested, price, status)
  values (p_clinic_id, v_doctor_id, v_patient_id, p_date, p_time, v_matched_service, v_price, 'Booked');

  return json_build_object('success', true);
end;
$$;


--
-- Name: cancel_appointment(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_appointment(p_appointment_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_status    text;
  v_data      jsonb;
BEGIN
  SELECT clinic_id, status INTO v_clinic_id, v_status
  FROM public.appointments
  WHERE id = p_appointment_id;

  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Appointment not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No appointment with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  IF v_status = 'Cancelled' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Appointment is already cancelled',
      jsonb_build_object('code', 'P0001', 'detail', 'status is already Cancelled'));
  END IF;

  UPDATE public.appointments
  SET status = 'Cancelled'
  WHERE id = p_appointment_id;

  SELECT jsonb_build_object(
    'appointment_id',   a.id,
    'clinic_id',        a.clinic_id,
    'patient_id',       a.patient_id,
    'patient_name',     pat.name,
    'patient_phone',    pat.phone_number,
    'doctor_id',        a.doctor_id,
    'doctor_name',      doc.name,
    'appointment_date', a.appointment_date,
    'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
    'service_requested', a.service_requested,
    'price',            a.price,
    'amount_paid',      a.amount_paid,
    'status',           a.status,
    'created_at',       a.created_at
  ) INTO v_data
  FROM public.appointments a
  LEFT JOIN public.patients pat ON pat.id = a.patient_id
  LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
  WHERE a.id = p_appointment_id;

  RETURN public.sana_json_envelope(true, v_data, 'Appointment cancelled successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to cancel appointment: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION cancel_appointment(p_appointment_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_appointment(p_appointment_id uuid) IS 'Cancels an appointment (status = Cancelled), freeing its slot for rebooking.';


--
-- Name: create_doctor(uuid, text, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_doctor(p_clinic_id uuid, p_name text, p_specialty text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_is_active boolean DEFAULT true) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_doctor_id uuid;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Doctor name is required',
      jsonb_build_object('code', '22023', 'detail', 'p_name must not be empty'));
  END IF;

  INSERT INTO public.doctors (clinic_id, name, specialty, phone, is_active)
  VALUES (v_clinic_id, btrim(p_name), p_specialty, p_phone, COALESCE(p_is_active, true))
  RETURNING id INTO v_doctor_id;

  SELECT jsonb_build_object(
    'doctor_id', id, 'clinic_id', clinic_id, 'name', name,
    'specialty', specialty, 'phone', phone, 'is_active', is_active
  ) INTO v_data
  FROM public.doctors WHERE id = v_doctor_id;

  RETURN public.sana_json_envelope(true, v_data, 'Doctor created successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to create doctor: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION create_doctor(p_clinic_id uuid, p_name text, p_specialty text, p_phone text, p_is_active boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_doctor(p_clinic_id uuid, p_name text, p_specialty text, p_phone text, p_is_active boolean) IS 'Creates a doctor for the clinic.';


--
-- Name: create_patient(uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id  uuid;
  v_phone      text;
  v_patient_id uuid;
  v_data       jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF p_name IS NULL OR btrim(p_name) = '' OR p_phone IS NULL OR btrim(p_phone) = '' THEN
    RETURN public.sana_json_envelope(false, NULL,
      'Missing required parameters (name, phone)',
      jsonb_build_object('code', '22023', 'detail', 'p_name and p_phone are required'));
  END IF;

  v_phone := public.sana_normalize_phone(p_phone);
  IF v_phone = '' THEN
    RETURN public.sana_json_envelope(false, NULL,
      format('Invalid phone number: %s', p_phone),
      jsonb_build_object('code', '22023', 'detail', 'phone must contain digits'));
  END IF;

  SELECT id INTO v_patient_id
  FROM public.patients
  WHERE clinic_id = v_clinic_id AND public.sana_normalize_phone(phone_number) = v_phone
  LIMIT 1;

  IF v_patient_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'patient_id', id, 'clinic_id', clinic_id, 'name', name,
      'phone_number', phone_number, 'notes', notes, 'created_at', created_at
    ) INTO v_data
    FROM public.patients WHERE id = v_patient_id;

    RETURN public.sana_json_envelope(true, v_data,
      'Patient already exists', NULL);
  END IF;

  INSERT INTO public.patients (clinic_id, name, phone_number, notes)
  VALUES (v_clinic_id, btrim(p_name), v_phone, p_notes)
  RETURNING id INTO v_patient_id;

  SELECT jsonb_build_object(
    'patient_id', id, 'clinic_id', clinic_id, 'name', name,
    'phone_number', phone_number, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.patients WHERE id = v_patient_id;

  RETURN public.sana_json_envelope(true, v_data, 'Patient created successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to create patient: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text) IS 'Creates a patient for the clinic, or returns the existing patient with the same normalized phone.';


--
-- Name: create_service(uuid, text, numeric, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_service(p_clinic_id uuid, p_name text, p_price numeric DEFAULT NULL::numeric, p_duration integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_service_id uuid;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Service name is required',
      jsonb_build_object('code', '22023', 'detail', 'p_name must not be empty'));
  END IF;

  INSERT INTO public.services (clinic_id, name, price, duration)
  VALUES (v_clinic_id, btrim(p_name), COALESCE(p_price, 0), COALESCE(NULLIF(p_duration, 0), 30))
  RETURNING id INTO v_service_id;

  SELECT jsonb_build_object(
    'service_id', id, 'clinic_id', clinic_id, 'name', name,
    'price', price, 'duration', duration
  ) INTO v_data
  FROM public.services WHERE id = v_service_id;

  RETURN public.sana_json_envelope(true, v_data, 'Service created successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to create service: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION create_service(p_clinic_id uuid, p_name text, p_price numeric, p_duration integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_service(p_clinic_id uuid, p_name text, p_price numeric, p_duration integer) IS 'Creates a service for the clinic with price and duration (minutes).';


--
-- Name: create_treatment_plan(uuid, text, text, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_treatment_plan(p_patient_id uuid, p_diagnosis text, p_procedures text DEFAULT NULL::text, p_status text DEFAULT 'Planned'::text, p_doctor_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_plan_id   uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  IF p_diagnosis IS NULL OR btrim(p_diagnosis) = '' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Diagnosis is required',
      jsonb_build_object('code', '22023', 'detail', 'p_diagnosis must not be empty'));
  END IF;

  INSERT INTO public.treatment_plans (patient_id, clinic_id, doctor_id, diagnosis, procedures, status, notes)
  VALUES (p_patient_id, v_clinic_id, p_doctor_id, btrim(p_diagnosis), p_procedures,
          COALESCE(NULLIF(p_status, ''), 'Planned'), p_notes)
  RETURNING id INTO v_plan_id;

  SELECT jsonb_build_object(
    'treatment_plan_id', id, 'patient_id', patient_id, 'clinic_id', clinic_id,
    'doctor_id', doctor_id, 'diagnosis', diagnosis, 'procedures', procedures,
    'status', status, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.treatment_plans WHERE id = v_plan_id;

  RETURN public.sana_json_envelope(true, v_data, 'Treatment plan created successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to create treatment plan: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION create_treatment_plan(p_patient_id uuid, p_diagnosis text, p_procedures text, p_status text, p_doctor_id uuid, p_notes text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_treatment_plan(p_patient_id uuid, p_diagnosis text, p_procedures text, p_status text, p_doctor_id uuid, p_notes text) IS 'Creates a treatment plan for a patient.';


--
-- Name: delete_doctor(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_doctor(p_doctor_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_upcoming  int;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.doctors WHERE id = p_doctor_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Doctor not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No doctor with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  SELECT count(*) INTO v_upcoming
  FROM public.appointments
  WHERE doctor_id = p_doctor_id
    AND appointment_date >= CURRENT_DATE
    AND status IS DISTINCT FROM 'Cancelled';

  IF v_upcoming > 0 THEN
    RETURN public.sana_json_envelope(false, NULL,
      format('Doctor has %s upcoming appointment(s); cancel them first', v_upcoming),
      jsonb_build_object('code', '23503', 'detail', 'Upcoming appointments reference this doctor'));
  END IF;

  UPDATE public.doctors SET is_active = false WHERE id = p_doctor_id;

  SELECT jsonb_build_object(
    'doctor_id', id, 'clinic_id', clinic_id, 'name', name,
    'specialty', specialty, 'phone', phone, 'is_active', is_active
  ) INTO v_data
  FROM public.doctors WHERE id = p_doctor_id;

  RETURN public.sana_json_envelope(true, v_data, 'Doctor deactivated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to delete doctor: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION delete_doctor(p_doctor_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.delete_doctor(p_doctor_id uuid) IS 'Soft-deletes a doctor (is_active = false) if they have no upcoming appointments.';


--
-- Name: delete_service(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_service(p_service_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.services WHERE id = p_service_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Service not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No service with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  DELETE FROM public.services WHERE id = p_service_id;

  RETURN public.sana_json_envelope(true, jsonb_build_object('service_id', p_service_id),
    'Service deleted successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to delete service: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION delete_service(p_service_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.delete_service(p_service_id uuid) IS 'Hard-deletes a service.';


--
-- Name: find_appointment(uuid, date, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_appointment(p_clinic_id uuid, p_date date DEFAULT NULL::date, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_phone     text;
  v_name      text;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF (p_phone IS NULL OR btrim(p_phone) = '')
     AND (p_name IS NULL OR btrim(p_name) = '') THEN
    RETURN public.sana_json_envelope(false, NULL,
      'Provide a phone number or a patient name to search',
      jsonb_build_object('code', '22023', 'detail', 'p_phone and p_name are both empty'));
  END IF;

  v_phone := public.sana_normalize_phone(p_phone);
  v_name  := lower(btrim(coalesce(p_name, '')));

  SELECT jsonb_agg(item ORDER BY appointment_date DESC, appointment_time DESC) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'amount_paid',      a.amount_paid,
      'patient_id',       a.patient_id,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number,
      'doctor_id',        a.doctor_id,
      'doctor_name',      doc.name,
      'created_at',       a.created_at
    ) AS item,
    a.appointment_date AS appointment_date,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
    WHERE a.clinic_id = v_clinic_id
      AND a.status IS DISTINCT FROM 'Cancelled'
      AND (p_date IS NULL OR a.appointment_date = p_date)
      AND (
        (v_phone <> '' AND public.sana_normalize_phone(pat.phone_number) = v_phone)
        OR (v_phone = '' AND v_name <> '' AND lower(btrim(pat.name)) = v_name)
      )
    LIMIT 20
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('Found %s appointment(s)', COALESCE(jsonb_array_length(v_data), 0)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to search appointments: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION find_appointment(p_clinic_id uuid, p_date date, p_name text, p_phone text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.find_appointment(p_clinic_id uuid, p_date date, p_name text, p_phone text) IS 'Finds non-cancelled appointments by patient phone and/or name, optionally filtered by date.';


--
-- Name: find_or_create_patient(uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id  uuid;
  v_phone      text;
  v_patient_id uuid;
  v_data       jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);
  v_phone     := public.sana_normalize_phone(p_phone);

  IF p_name IS NULL OR btrim(p_name) = '' OR v_phone = '' THEN
    RETURN public.sana_json_envelope(false, NULL,
      'Name and a valid phone are required',
      jsonb_build_object('code', '22023', 'detail', 'p_name and p_phone must be provided'));
  END IF;

  v_patient_id := public.sana_find_or_create_patient(v_clinic_id, p_name, p_phone);

  SELECT jsonb_build_object(
    'patient_id', id, 'clinic_id', clinic_id, 'name', name,
    'phone_number', phone_number, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.patients WHERE id = v_patient_id;

  RETURN public.sana_json_envelope(true, v_data, 'Patient resolved', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to resolve patient: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text, p_notes text) IS 'Finds a patient by normalized phone, creating them if absent.';


--
-- Name: find_patient(uuid, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_patient(p_clinic_id uuid, p_phone text DEFAULT NULL::text, p_name text DEFAULT NULL::text, p_patient_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_phone     text;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  SELECT jsonb_build_object(
    'patient_id', id, 'clinic_id', clinic_id, 'name', name,
    'phone_number', phone_number, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.patients
  WHERE clinic_id = v_clinic_id
    AND (
      p_patient_id IS NOT NULL AND id = p_patient_id
      OR p_phone IS NOT NULL AND btrim(p_phone) <> '' AND public.sana_normalize_phone(phone_number) = public.sana_normalize_phone(p_phone)
      OR p_name IS NOT NULL AND btrim(p_name) <> '' AND lower(btrim(name)) = lower(btrim(p_name))
    )
  LIMIT 1;

  IF v_data IS NULL THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient matching the criteria'));
  END IF;

  RETURN public.sana_json_envelope(true, v_data, 'Patient found', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to find patient: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION find_patient(p_clinic_id uuid, p_phone text, p_name text, p_patient_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.find_patient(p_clinic_id uuid, p_phone text, p_name text, p_patient_id uuid) IS 'Finds a patient by id, normalized phone, or case-insensitive name.';


--
-- Name: get_available_slots(uuid, date, uuid, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_available_slots(p_clinic_id uuid, p_date date DEFAULT NULL::date, p_doctor_id uuid DEFAULT NULL::uuid, p_doctor_name text DEFAULT NULL::text, p_service text DEFAULT NULL::text, p_days integer DEFAULT 1) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id  uuid;
  v_duration   int := 30;
  v_open       time;
  v_close      time;
  v_dates      date[] := '{}'::date[];
  v_date       date;
  v_doc        record;
  v_cursor     time;
  v_free       boolean;
  v_slots      jsonb := '[]'::jsonb;
  i            int;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  -- Resolve slot duration from the requested service
  IF p_service IS NOT NULL AND btrim(p_service) <> '' THEN
    SELECT COALESCE(NULLIF(duration, 0), 30) INTO v_duration
    FROM public.services
    WHERE clinic_id = v_clinic_id AND lower(btrim(name)) = lower(btrim(p_service))
    LIMIT 1;
    v_duration := COALESCE(v_duration, 30);
  END IF;

  -- Business hours (text columns on clinics; fall back to 09:00–18:00)
  SELECT COALESCE(public.sana_parse_time(business_hours_open),  '09:00'::time),
         COALESCE(public.sana_parse_time(business_hours_close), '18:00'::time)
  INTO v_open, v_close
  FROM public.clinics
  WHERE id = v_clinic_id;

  IF v_close <= v_open THEN
    v_close := (v_open + interval '9 hours')::time;
  END IF;

  -- Validate explicit doctor
  IF p_doctor_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.doctors
                     WHERE id = p_doctor_id AND clinic_id = v_clinic_id AND is_active = true) THEN
    RETURN public.sana_json_envelope(false, NULL, 'Doctor not found or inactive',
      jsonb_build_object('code', 'P0002', 'detail', 'No active doctor with this id in the clinic'));
  END IF;

  -- Date range: a single date or the next N days
  IF p_date IS NOT NULL THEN
    v_dates := ARRAY[p_date];
  ELSE
    FOR i IN 0 .. (GREATEST(p_days, 1) - 1) LOOP
      v_dates := v_dates || (CURRENT_DATE + i);
    END LOOP;
  END IF;

  FOREACH v_date IN ARRAY v_dates LOOP
    FOR v_doc IN
      SELECT id, name
      FROM public.doctors
      WHERE clinic_id = v_clinic_id
        AND is_active = true
        AND (p_doctor_id IS NULL OR id = p_doctor_id)
        AND (p_doctor_name IS NULL OR btrim(p_doctor_name) = ''
             OR lower(btrim(name)) = lower(btrim(p_doctor_name)))
      ORDER BY name
    LOOP
      v_cursor := v_open;
      WHILE v_cursor + make_interval(mins => v_duration) <= v_close LOOP
        SELECT NOT EXISTS (
          SELECT 1
          FROM public.appointments a
          WHERE a.clinic_id = v_clinic_id
            AND a.doctor_id IS NOT DISTINCT FROM v_doc.id
            AND a.appointment_date = v_date
            AND a.status IS DISTINCT FROM 'Cancelled'
            AND a.appointment_time < v_cursor + make_interval(mins => v_duration)
            AND a.appointment_time + COALESCE(
                  (SELECT s.duration FROM public.services s
                   WHERE s.clinic_id = v_clinic_id
                     AND lower(btrim(s.name)) = lower(btrim(a.service_requested))
                   LIMIT 1), 30
                ) * interval '1 minute' > v_cursor
        ) INTO v_free;

        IF v_free THEN
          v_slots := v_slots || jsonb_build_object(
            'date',            v_date,
            'time',            to_char(v_cursor, 'HH24:MI'),
            'duration_minutes', v_duration,
            'doctor_id',       v_doc.id,
            'doctor_name',     v_doc.name
          );
        END IF;

        v_cursor := v_cursor + make_interval(mins => v_duration);
      END LOOP;
    END LOOP;
  END LOOP;

  RETURN public.sana_json_envelope(
    true,
    v_slots,
    format('%s available slot(s)', jsonb_array_length(v_slots)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to compute available slots: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_available_slots(p_clinic_id uuid, p_date date, p_doctor_id uuid, p_doctor_name text, p_service text, p_days integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_available_slots(p_clinic_id uuid, p_date date, p_doctor_id uuid, p_doctor_name text, p_service text, p_days integer) IS 'Returns free appointment slots for a clinic (per doctor) using service duration and business hours.';


--
-- Name: get_clinic_dashboard_stats(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_clinic_dashboard_stats(p_clinic_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id    uuid;
  v_today_total  int;
  v_today_booked int;
  v_today_done   int;
  v_today_cancel int;
  v_today_rev    numeric;
  v_upcoming     jsonb;
  v_patients     int;
  v_data         jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  SELECT count(*),
         count(*) FILTER (WHERE status = 'Booked'),
         count(*) FILTER (WHERE status = 'Completed'),
         count(*) FILTER (WHERE status = 'Cancelled'),
         COALESCE(sum(price) FILTER (WHERE status = 'Booked'), 0)
  INTO v_today_total, v_today_booked, v_today_done, v_today_cancel, v_today_rev
  FROM public.appointments
  WHERE clinic_id = v_clinic_id AND appointment_date = CURRENT_DATE;

  SELECT jsonb_agg(item ORDER BY appointment_time) INTO v_upcoming
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number,
      'doctor_name',      doc.name,
      'service_requested', a.service_requested
    ) AS item,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
    WHERE a.clinic_id = v_clinic_id
      AND a.appointment_date >= CURRENT_DATE
      AND a.status IS DISTINCT FROM 'Cancelled'
    ORDER BY a.appointment_date, a.appointment_time
    LIMIT 20
  ) x;

  SELECT count(*) INTO v_patients
  FROM public.patients WHERE clinic_id = v_clinic_id;

  v_data := jsonb_build_object(
    'date',               CURRENT_DATE,
    'today_total',        v_today_total,
    'today_booked',       v_today_booked,
    'today_completed',    v_today_done,
    'today_cancelled',    v_today_cancel,
    'today_expected_revenue', v_today_rev,
    'total_patients',     v_patients,
    'upcoming',           COALESCE(v_upcoming, '[]'::jsonb)
  );

  RETURN public.sana_json_envelope(true, v_data, 'Dashboard stats loaded', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load dashboard stats: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_clinic_dashboard_stats(p_clinic_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_clinic_dashboard_stats(p_clinic_id uuid) IS 'Returns dashboard summary: today counts/revenue, upcoming appointments, total patients.';


--
-- Name: get_clinic_info(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_clinic_info(p_clinic_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
  v_doctors   int;
  v_services  int;
  v_patients  int;
  v_today_appts int;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  SELECT jsonb_build_object(
    'id',                    id,
    'user_id',               user_id,
    'name',                  name,
    'phone',                 phone,
    'address',               address,
    'business_hours_open',   business_hours_open,
    'business_hours_close',  business_hours_close,
    'instagram_handle',      instagram_handle,
    'facebook_page',         facebook_page,
    'logo_url',              logo_url,
    'is_active',             is_active,
    'owner_name',            owner_name,
    'plan',                  plan,
    'email',                 email,
    'ai_webhook_url',        ai_webhook_url,
    'created_at',            created_at
  ) INTO v_data
  FROM public.clinics
  WHERE id = v_clinic_id;

  IF v_data IS NULL THEN
    RETURN public.sana_json_envelope(false, NULL, 'Clinic not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No clinic with this id'));
  END IF;

  SELECT count(*) INTO v_doctors  FROM public.doctors  WHERE clinic_id = v_clinic_id AND is_active = true;
  SELECT count(*) INTO v_services FROM public.services WHERE clinic_id = v_clinic_id;
  SELECT count(*) INTO v_patients FROM public.patients WHERE clinic_id = v_clinic_id;
  SELECT count(*) INTO v_today_appts FROM public.appointments
  WHERE clinic_id = v_clinic_id AND appointment_date = CURRENT_DATE
    AND status IS DISTINCT FROM 'Cancelled';

  RETURN public.sana_json_envelope(
    true,
    v_data || jsonb_build_object(
      'active_doctors',      v_doctors,
      'services_count',      v_services,
      'patients_count',      v_patients,
      'today_appointments',  v_today_appts
    ),
    'Clinic info loaded', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load clinic info: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_clinic_info(p_clinic_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_clinic_info(p_clinic_id uuid) IS 'Returns clinic details plus doctor/service/patient summary counts.';


--
-- Name: get_doctor_schedule(uuid, date, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_doctor_schedule(p_doctor_id uuid, p_from_date date DEFAULT NULL::date, p_days integer DEFAULT 7) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_from      date;
  v_to        date;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.doctors WHERE id = p_doctor_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Doctor not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No doctor with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);
  v_from      := COALESCE(p_from_date, CURRENT_DATE);
  v_to        := v_from + (GREATEST(p_days, 1) - 1);

  SELECT jsonb_agg(item ORDER BY appointment_date, appointment_time) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'patient_id',       a.patient_id,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number
    ) AS item,
    a.appointment_date AS appointment_date,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    WHERE a.doctor_id = p_doctor_id
      AND a.clinic_id = v_clinic_id
      AND a.appointment_date BETWEEN v_from AND v_to
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s appointment(s)', COALESCE(jsonb_array_length(v_data), 0)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load doctor schedule: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_doctor_schedule(p_doctor_id uuid, p_from_date date, p_days integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_doctor_schedule(p_doctor_id uuid, p_from_date date, p_days integer) IS 'Returns a doctor''s appointments over a date range (default: today + 7 days).';


--
-- Name: get_doctors(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_doctors(p_clinic_id uuid, p_include_inactive boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  SELECT jsonb_agg(item ORDER BY name) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'doctor_id', id, 'clinic_id', clinic_id, 'name', name,
      'specialty', specialty, 'phone', phone, 'is_active', is_active
    ) AS item,
    name AS name
    FROM public.doctors
    WHERE clinic_id = v_clinic_id
      AND (p_include_inactive OR is_active = true)
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s doctor(s)', COALESCE(jsonb_array_length(v_data), 0)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load doctors: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_doctors(p_clinic_id uuid, p_include_inactive boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_doctors(p_clinic_id uuid, p_include_inactive boolean) IS 'Lists doctors for the clinic (active only by default).';


--
-- Name: get_patient_history(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_patient_history(p_patient_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id  uuid;
  v_appts      jsonb;
  v_plans      jsonb;
  v_notes      jsonb;
  v_files      jsonb;
  v_patient    jsonb;
  v_last_visit date;
  v_total_visits int;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  SELECT jsonb_build_object(
    'patient_id', id, 'clinic_id', clinic_id, 'name', name,
    'phone_number', phone_number, 'notes', notes, 'created_at', created_at
  ) INTO v_patient
  FROM public.patients WHERE id = p_patient_id;

  SELECT jsonb_agg(item ORDER BY appointment_date DESC, appointment_time DESC) INTO v_appts
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'amount_paid',      a.amount_paid,
      'doctor_id',        a.doctor_id,
      'doctor_name',      doc.name
    ) AS item,
    a.appointment_date AS appointment_date,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.doctors doc ON doc.id = a.doctor_id
    WHERE a.patient_id = p_patient_id AND a.clinic_id = v_clinic_id
  ) x;

  SELECT jsonb_agg(item ORDER BY created_at DESC) INTO v_plans
  FROM (
    SELECT jsonb_build_object(
      'treatment_plan_id', t.id,
      'diagnosis',   t.diagnosis,
      'procedures',  t.procedures,
      'status',      t.status,
      'notes',       t.notes,
      'doctor_name', doc.name,
      'created_at',  t.created_at
    ) AS item,
    t.created_at AS created_at
    FROM public.treatment_plans t
    LEFT JOIN public.doctors doc ON doc.id = t.doctor_id
    WHERE t.patient_id = p_patient_id AND t.clinic_id = v_clinic_id
  ) x;

  SELECT jsonb_agg(item ORDER BY created_at DESC) INTO v_notes
  FROM (
    SELECT jsonb_build_object(
      'note_id',  n.id,
      'note_text', n.note_text,
      'doctor_name', doc.name,
      'created_at', n.created_at
    ) AS item,
    n.created_at AS created_at
    FROM public.patient_notes n
    LEFT JOIN public.doctors doc ON doc.id = n.doctor_id
    WHERE n.patient_id = p_patient_id AND n.clinic_id = v_clinic_id
  ) x;

  SELECT jsonb_agg(item ORDER BY created_at DESC) INTO v_files
  FROM (
    SELECT jsonb_build_object(
      'file_id', f.id,
      'file_name', f.file_name,
      'file_type', f.file_type,
      'file_url', f.file_url,
      'file_size_bytes', f.file_size_bytes,
      'created_at', f.created_at
    ) AS item,
    f.created_at AS created_at
    FROM public.patient_files f
    WHERE f.patient_id = p_patient_id AND f.clinic_id = v_clinic_id
  ) x;

  SELECT max(appointment_date) FILTER (WHERE status = 'Completed'),
         count(*) FILTER (WHERE status = 'Completed')
  INTO v_last_visit, v_total_visits
  FROM public.appointments
  WHERE patient_id = p_patient_id AND clinic_id = v_clinic_id;

  RETURN public.sana_json_envelope(
    true,
    jsonb_build_object(
      'patient',        v_patient,
      'appointments',   COALESCE(v_appts, '[]'::jsonb),
      'treatment_plans', COALESCE(v_plans, '[]'::jsonb),
      'notes',          COALESCE(v_notes, '[]'::jsonb),
      'files',          COALESCE(v_files, '[]'::jsonb),
      'last_visit_date', v_last_visit,
      'total_completed_visits', v_total_visits
    ),
    'Patient history loaded', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load patient history: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_patient_history(p_patient_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_patient_history(p_patient_id uuid) IS 'Aggregates a patient record with appointments, treatment plans, notes, and files.';


--
-- Name: get_patient_stats(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_patient_stats(p_clinic_id uuid, p_patient_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
  v_total_spend numeric;
  v_visits      int;
  v_booked      int;
  v_completed   int;
  v_cancelled   int;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF NOT EXISTS (SELECT 1 FROM public.patients
                 WHERE id = p_patient_id AND clinic_id = v_clinic_id) THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found in this clinic',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient with this id in the clinic'));
  END IF;

  SELECT COALESCE(sum(amount_paid), 0),
         count(*),
         count(*) FILTER (WHERE status = 'Booked'),
         count(*) FILTER (WHERE status = 'Completed'),
         count(*) FILTER (WHERE status = 'Cancelled')
  INTO v_total_spend, v_visits, v_booked, v_completed, v_cancelled
  FROM public.appointments
  WHERE patient_id = p_patient_id AND clinic_id = v_clinic_id;

  v_data := jsonb_build_object(
    'patient_id',      p_patient_id,
    'total_appointments', v_visits,
    'booked',          v_booked,
    'completed',       v_completed,
    'cancelled',       v_cancelled,
    'total_paid',      v_total_spend
  );

  RETURN public.sana_json_envelope(true, v_data, 'Patient stats loaded', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load patient stats: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_patient_stats(p_clinic_id uuid, p_patient_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_patient_stats(p_clinic_id uuid, p_patient_id uuid) IS 'Returns appointment counts and total paid for a patient.';


--
-- Name: get_patient_today_appointments(uuid, text, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_patient_today_appointments(p_clinic_id uuid, p_phone text, p_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_phone     text;
  v_date      date;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);
  v_date      := COALESCE(p_date, CURRENT_DATE);
  v_phone     := public.sana_normalize_phone(p_phone);

  IF v_phone = '' THEN
    RETURN public.sana_json_envelope(false, NULL,
      'Phone number is required',
      jsonb_build_object('code', '22023', 'detail', 'p_phone must contain digits'));
  END IF;

  SELECT jsonb_agg(item ORDER BY appointment_time) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'amount_paid',      a.amount_paid,
      'patient_id',       a.patient_id,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number,
      'doctor_id',        a.doctor_id,
      'doctor_name',      doc.name
    ) AS item,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
    WHERE a.clinic_id = v_clinic_id
      AND a.appointment_date = v_date
      AND public.sana_normalize_phone(pat.phone_number) = v_phone
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s appointment(s) for %s', COALESCE(jsonb_array_length(v_data), 0), v_date),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load patient appointments: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_patient_today_appointments(p_clinic_id uuid, p_phone text, p_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_patient_today_appointments(p_clinic_id uuid, p_phone text, p_date date) IS 'Returns a patient''s appointments for a day (defaults to today) by phone number.';


--
-- Name: get_services(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_services(p_clinic_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  SELECT jsonb_agg(item ORDER BY name) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'service_id', id, 'clinic_id', clinic_id, 'name', name,
      'price', price, 'duration', duration
    ) AS item,
    name AS name
    FROM public.services
    WHERE clinic_id = v_clinic_id
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s service(s)', COALESCE(jsonb_array_length(v_data), 0)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load services: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_services(p_clinic_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_services(p_clinic_id uuid) IS 'Lists services for the clinic.';


--
-- Name: get_today_appointments(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_today_appointments(p_clinic_id uuid, p_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_date      date;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);
  v_date      := COALESCE(p_date, CURRENT_DATE);

  SELECT jsonb_agg(item ORDER BY appointment_time) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'amount_paid',      a.amount_paid,
      'patient_id',       a.patient_id,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number,
      'doctor_id',        a.doctor_id,
      'doctor_name',      doc.name
    ) AS item,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
    WHERE a.clinic_id = v_clinic_id
      AND a.appointment_date = v_date
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s appointment(s) on %s', COALESCE(jsonb_array_length(v_data), 0), v_date),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load today appointments: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_today_appointments(p_clinic_id uuid, p_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_today_appointments(p_clinic_id uuid, p_date date) IS 'Returns all appointments for a day (defaults to current date) with patient and doctor details.';


--
-- Name: get_upcoming_appointments(uuid, integer, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_upcoming_appointments(p_clinic_id uuid, p_days integer DEFAULT 7, p_from_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_from      date;
  v_to        date;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);
  v_from      := COALESCE(p_from_date, CURRENT_DATE);
  v_to        := v_from + (GREATEST(p_days, 1) - 1);

  SELECT jsonb_agg(item ORDER BY appointment_date, appointment_time) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'appointment_id',   a.id,
      'appointment_date', a.appointment_date,
      'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
      'status',           a.status,
      'service_requested', a.service_requested,
      'price',            a.price,
      'amount_paid',      a.amount_paid,
      'patient_id',       a.patient_id,
      'patient_name',     pat.name,
      'patient_phone',    pat.phone_number,
      'doctor_id',        a.doctor_id,
      'doctor_name',      doc.name
    ) AS item,
    a.appointment_date AS appointment_date,
    a.appointment_time AS appointment_time
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
    WHERE a.clinic_id = v_clinic_id
      AND a.appointment_date BETWEEN v_from AND v_to
      AND a.status IS DISTINCT FROM 'Cancelled'
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('%s upcoming appointment(s) from %s to %s',
           COALESCE(jsonb_array_length(v_data), 0), v_from, v_to),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to load upcoming appointments: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION get_upcoming_appointments(p_clinic_id uuid, p_days integer, p_from_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_upcoming_appointments(p_clinic_id uuid, p_days integer, p_from_date date) IS 'Returns non-cancelled appointments from a start date over the next N days.';


--
-- Name: notify_n8n_on_clinic_signup(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.notify_n8n_on_clinic_signup() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
begin
  perform net.http_post(
    url := 'https://ghostanes.app.n8n.cloud/webhook/new-clinic-signup',
    body := jsonb_build_object(
      'type', 'INSERT',
      'table', 'clinics',
      'record', row_to_json(new)
    ),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  return new;
end;
$$;


--
-- Name: rls_auto_enable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


--
-- Name: sana_find_or_create_patient(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_patient_id uuid;
  v_name  text := nullif(btrim(p_name), '');
  v_phone text := p_phone;
BEGIN
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Patient name is required';
  END IF;

  IF public.sana_normalize_phone(v_phone) = '' THEN
    -- No phone: fall back to a name-only match
    SELECT id INTO v_patient_id
    FROM public.patients
    WHERE clinic_id = p_clinic_id
      AND lower(btrim(name)) = lower(v_name)
    ORDER BY created_at
    LIMIT 1;
  ELSE
    -- Phone present: prefer name+phone, then any patient with this phone
    SELECT id INTO v_patient_id
    FROM public.patients
    WHERE clinic_id = p_clinic_id
      AND public.sana_normalize_phone(phone_number) = public.sana_normalize_phone(v_phone)
    ORDER BY (lower(btrim(name)) = lower(v_name)) DESC, created_at
    LIMIT 1;
  END IF;

  IF v_patient_id IS NULL THEN
    INSERT INTO public.patients (clinic_id, name, phone_number)
    VALUES (p_clinic_id, v_name, NULLIF(v_phone, ''))
    RETURNING id INTO v_patient_id;
  END IF;

  RETURN v_patient_id;
END;
$$;


--
-- Name: FUNCTION sana_find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_find_or_create_patient(p_clinic_id uuid, p_name text, p_phone text) IS 'Returns the id of an existing patient (normalized name/phone) or creates one. Used by appointment booking.';


--
-- Name: sana_json_envelope(boolean, jsonb, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_json_envelope(p_success boolean, p_data jsonb, p_message text, p_error jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT jsonb_build_object(
    'success', p_success,
    'data',    COALESCE(p_data, 'null'::jsonb),
    'message', COALESCE(p_message, ''),
    'error',   p_error
  );
$$;


--
-- Name: FUNCTION sana_json_envelope(p_success boolean, p_data jsonb, p_message text, p_error jsonb); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_json_envelope(p_success boolean, p_data jsonb, p_message text, p_error jsonb) IS 'Builds the uniform {success, data, message, error} JSONB envelope returned by every AI RPC function.';


--
-- Name: sana_next_free_slots(uuid, uuid, date, time without time zone, integer, integer, time without time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_next_free_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date, p_from_time time without time zone, p_duration integer, p_max_count integer, p_close_time time without time zone DEFAULT NULL::time without time zone) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_cursor time := p_from_time;
  v_count  int  := 0;
  v_slots  jsonb := '[]'::jsonb;
  v_close  time := COALESCE(p_close_time, '20:00'::time);
  v_free   boolean;
BEGIN
  IF p_duration <= 0 THEN
    RETURN v_slots;
  END IF;

  LOOP
    EXIT WHEN v_cursor + make_interval(mins => p_duration) > v_close;
    EXIT WHEN v_count >= p_max_count;

    SELECT NOT EXISTS (
      SELECT 1
      FROM public.appointments a
      WHERE a.clinic_id = p_clinic_id
        AND a.doctor_id IS NOT DISTINCT FROM p_doctor_id
        AND a.appointment_date = p_date
        AND a.status IS DISTINCT FROM 'Cancelled'
        AND a.appointment_time < v_cursor + make_interval(mins => p_duration)
        AND a.appointment_time + COALESCE(
              (SELECT s.duration FROM public.services s
               WHERE s.clinic_id = p_clinic_id
                 AND lower(btrim(s.name)) = lower(btrim(a.service_requested))
               LIMIT 1), 30
            ) * interval '1 minute' > v_cursor
    ) INTO v_free;

    IF v_free THEN
      v_slots := v_slots || jsonb_build_object(
        'date', p_date,
        'time', to_char(v_cursor, 'HH24:MI'),
        'duration_minutes', p_duration
      );
      v_count := v_count + 1;
    END IF;

    v_cursor := v_cursor + make_interval(mins => p_duration);
  END LOOP;

  RETURN v_slots;
END;
$$;


--
-- Name: FUNCTION sana_next_free_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date, p_from_time time without time zone, p_duration integer, p_max_count integer, p_close_time time without time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_next_free_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date, p_from_time time without time zone, p_duration integer, p_max_count integer, p_close_time time without time zone) IS 'Returns up to p_max_count free appointment slots for a doctor/date starting at p_from_time (used for conflict suggestions).';


--
-- Name: sana_normalize_appointment_time(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_normalize_appointment_time(p_time text) RETURNS time without time zone
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
  v_str   text;
  v_match text[];
  v_h     int;
  v_m     int;
BEGIN
  IF p_time IS NULL THEN
    RETURN NULL;
  END IF;

  v_str := lower(btrim(p_time));

  -- 1) Strict 24h: HH:MM or HH:MM:SS (and not an am/pm string)
  v_match := regexp_match(v_str, '^(\d{1,2}):(\d{2})(:\d{2})?$');
  IF v_match IS NOT NULL
     AND v_str NOT LIKE '%am%'
     AND v_str NOT LIKE '%pm%' THEN
    v_h := v_match[1]::int;
    v_m := v_match[2]::int;
    IF v_h BETWEEN 0 AND 23 AND v_m BETWEEN 0 AND 59 THEN
      RETURN make_time(v_h, v_m, 0);
    END IF;
    RETURN NULL;
  END IF;

  -- 2) English 12h: H[:MM] am/pm
  v_match := regexp_match(v_str, '(\d{1,2})(?::(\d{2}))?\s*(am|pm)');
  IF v_match IS NOT NULL THEN
    v_h := v_match[1]::int;
    v_m := COALESCE(v_match[2], '00')::int;
    IF v_match[3] = 'pm' AND v_h <> 12 THEN v_h := v_h + 12; END IF;
    IF v_match[3] = 'am' AND v_h = 12 THEN v_h := 0; END IF;
    IF v_h BETWEEN 0 AND 23 AND v_m BETWEEN 0 AND 59 THEN
      RETURN make_time(v_h, v_m, 0);
    END IF;
    RETURN NULL;
  END IF;

  -- 3) French 24h: "23h" or "23h30"
  v_match := regexp_match(v_str, '^(\d{1,2})h(?:(\d{2}))?$');
  IF v_match IS NOT NULL THEN
    v_h := v_match[1]::int;
    v_m := COALESCE(v_match[2], '00')::int;
    IF v_h BETWEEN 0 AND 23 AND v_m BETWEEN 0 AND 59 THEN
      RETURN make_time(v_h, v_m, 0);
    END IF;
    RETURN NULL;
  END IF;

  RETURN NULL;
END;
$_$;


--
-- Name: FUNCTION sana_normalize_appointment_time(p_time text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_normalize_appointment_time(p_time text) IS 'Normalizes free-text time to strict 24h TIME (HH:MM:SS). Supports 24h, English am/pm and French "23h" formats. Returns NULL when unparseable.';


--
-- Name: sana_normalize_phone(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_normalize_phone(p_phone text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
$$;


--
-- Name: FUNCTION sana_normalize_phone(p_phone text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_normalize_phone(p_phone text) IS 'Returns a phone number reduced to ASCII digits only. Used for matching/duplicate detection.';


--
-- Name: sana_parse_time(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_parse_time(p_value text) RETURNS time without time zone
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  BEGIN
    RETURN btrim(p_value)::time;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
END;
$$;


--
-- Name: FUNCTION sana_parse_time(p_value text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_parse_time(p_value text) IS 'Safely casts a text time value to TIME, returning NULL when invalid.';


--
-- Name: sana_resolve_clinic_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_resolve_clinic_id(p_clinic_id uuid) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_user_id   uuid;
  v_clinic_id uuid;
  v_role      text;
BEGIN
  v_role := auth.role();

  IF v_role IN ('service_role', 'supabase_admin', 'postgres') THEN
    IF p_clinic_id IS NULL THEN
      RAISE EXCEPTION 'clinic_id is required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clinics WHERE id = p_clinic_id) THEN
      RAISE EXCEPTION 'Clinic not found';
    END IF;
    RETURN p_clinic_id;
  END IF;

  IF v_role = 'anon' THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT id INTO v_clinic_id
  FROM public.clinics
  WHERE user_id = v_user_id
  LIMIT 1;

  IF v_clinic_id IS NULL THEN
    RAISE EXCEPTION 'No clinic is linked to this account';
  END IF;

  IF p_clinic_id IS NOT NULL AND p_clinic_id <> v_clinic_id THEN
    RAISE EXCEPTION 'Access denied for the requested clinic';
  END IF;

  RETURN v_clinic_id;
END;
$$;


--
-- Name: FUNCTION sana_resolve_clinic_id(p_clinic_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_resolve_clinic_id(p_clinic_id uuid) IS 'Access-control gate: validates that the caller is allowed to operate on the given clinic and returns the effective clinic id. Rejects anon callers, scopes authenticated users to their own clinic, and trusts service_role/postgres callers.';


--
-- Name: sana_resolve_doctor(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sana_resolve_doctor(p_clinic_id uuid, p_doctor_name text) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
  v_id uuid;
BEGIN
  IF p_doctor_name IS NULL OR btrim(p_doctor_name) = '' THEN
    RETURN NULL;
  END IF;

  -- If a UUID string is passed (some callers use ids), resolve by id
  BEGIN
    IF p_doctor_name ~ '^[0-9a-fA-F-]{36}$' THEN
      SELECT id INTO v_id
      FROM public.doctors
      WHERE id = p_doctor_name::uuid
        AND clinic_id = p_clinic_id
        AND is_active = true;
      IF FOUND THEN
        RETURN v_id;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL; -- not a valid uuid string → fall through to name lookup
  END;

  -- Resolve by case-insensitive exact name
  SELECT id INTO v_id
  FROM public.doctors
  WHERE clinic_id = p_clinic_id
    AND lower(btrim(name)) = lower(btrim(p_doctor_name))
    AND is_active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Doctor not found: %', p_doctor_name;
  END IF;

  RETURN v_id;
END;
$_$;


--
-- Name: FUNCTION sana_resolve_doctor(p_clinic_id uuid, p_doctor_name text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sana_resolve_doctor(p_clinic_id uuid, p_doctor_name text) IS 'Resolves a doctor id from either a UUID or a case-insensitive name within a clinic (active doctors only). Raises when the name is unknown so the AI can re-ask.';


--
-- Name: search_patients(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_patients(p_clinic_id uuid, p_query text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_query     text;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  IF p_query IS NULL OR btrim(p_query) = '' THEN
    RETURN public.sana_json_envelope(false, NULL,
      'Query is required',
      jsonb_build_object('code', '22023', 'detail', 'p_query must not be empty'));
  END IF;

  v_query := lower(btrim(p_query));

  SELECT jsonb_agg(item ORDER BY sort_name) INTO v_data
  FROM (
    SELECT jsonb_build_object(
      'patient_id', id, 'clinic_id', clinic_id, 'name', name,
      'phone_number', phone_number, 'notes', notes, 'created_at', created_at
    ) AS item,
    lower(name) AS sort_name
    FROM public.patients
    WHERE clinic_id = v_clinic_id
      AND (lower(name) LIKE '%' || v_query || '%'
           OR public.sana_normalize_phone(phone_number) LIKE '%' || public.sana_normalize_phone(v_query) || '%')
    ORDER BY lower(name)
    LIMIT 20
  ) x;

  RETURN public.sana_json_envelope(
    true,
    COALESCE(v_data, '[]'::jsonb),
    format('Found %s patient(s)', COALESCE(jsonb_array_length(v_data), 0)),
    NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to search patients: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION search_patients(p_clinic_id uuid, p_query text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.search_patients(p_clinic_id uuid, p_query text) IS 'Searches patients by name or phone fragment.';


--
-- Name: update_appointment(uuid, date, text, uuid, text, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_appointment(p_appointment_id uuid, p_date date DEFAULT NULL::date, p_time text DEFAULT NULL::text, p_doctor_id uuid DEFAULT NULL::uuid, p_service text DEFAULT NULL::text, p_price numeric DEFAULT NULL::numeric, p_amount_paid numeric DEFAULT NULL::numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id  uuid;
  v_cur        record;
  v_time       time;
  v_updates    jsonb := '{}'::jsonb;
  v_new_price  numeric;
  v_eff_date   date;
  v_eff_time   time;
  v_eff_doctor uuid;
  v_conflict   uuid;
  v_patient_name text;
  v_suggest    jsonb;
  v_data       jsonb;
  v_close      time;
BEGIN
  SELECT id, clinic_id, doctor_id, appointment_date, appointment_time,
         service_requested, price, amount_paid, status
  INTO v_cur
  FROM public.appointments
  WHERE id = p_appointment_id;

  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Appointment not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No appointment with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_cur.clinic_id);

  -- Build the update set from provided fields only
  IF p_date IS NOT NULL THEN
    v_updates := v_updates || jsonb_build_object('appointment_date', p_date);
  END IF;

  IF p_time IS NOT NULL AND btrim(p_time) <> '' THEN
    v_time := public.sana_normalize_appointment_time(p_time);
    IF v_time IS NULL THEN
      RETURN public.sana_json_envelope(
        false, NULL,
        format('Invalid appointment time: %s', p_time),
        jsonb_build_object('code', '22007', 'detail', 'Use 24h "HH:MM" or "H:MM am/pm"'));
    END IF;
    v_updates := v_updates || jsonb_build_object('appointment_time', v_time);
  END IF;

  IF p_doctor_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.doctors
                   WHERE id = p_doctor_id AND clinic_id = v_clinic_id AND is_active = true) THEN
      RETURN public.sana_json_envelope(false, NULL, 'Doctor not found or inactive',
        jsonb_build_object('code', 'P0002', 'detail', 'No active doctor with this id in the clinic'));
    END IF;
    v_updates := v_updates || jsonb_build_object('doctor_id', p_doctor_id);
  END IF;

  IF p_service IS NOT NULL AND btrim(p_service) <> '' THEN
    v_updates := v_updates || jsonb_build_object('service_requested', p_service);
    SELECT price INTO v_new_price
    FROM public.services
    WHERE clinic_id = v_clinic_id AND lower(btrim(name)) = lower(btrim(p_service))
    LIMIT 1;
    IF v_new_price IS NOT NULL THEN
      v_updates := v_updates || jsonb_build_object('price', v_new_price);
    END IF;
  END IF;

  IF p_price IS NOT NULL THEN
    v_updates := v_updates || jsonb_build_object('price', p_price);
  END IF;

  IF p_amount_paid IS NOT NULL THEN
    v_updates := v_updates || jsonb_build_object('amount_paid', p_amount_paid);
  END IF;

  IF v_updates = '{}'::jsonb THEN
    RETURN public.sana_json_envelope(false, NULL, 'No fields provided to update',
      jsonb_build_object('code', '22023', 'detail', 'Provide at least one field to update'));
  END IF;

  -- Conflict check when date, time or doctor changes
  IF v_updates ? 'appointment_date' OR v_updates ? 'appointment_time' OR v_updates ? 'doctor_id' THEN
    v_eff_date  := COALESCE((v_updates->>'appointment_date')::date, v_cur.appointment_date);
    v_eff_time  := COALESCE((v_updates->>'appointment_time')::time, v_cur.appointment_time);
    v_eff_doctor := COALESCE((v_updates->>'doctor_id')::uuid, v_cur.doctor_id);

    SELECT a.id, pat.name INTO v_conflict, v_patient_name
    FROM public.appointments a
    LEFT JOIN public.patients pat ON pat.id = a.patient_id
    WHERE a.clinic_id = v_clinic_id
      AND a.doctor_id IS NOT DISTINCT FROM v_eff_doctor
      AND a.appointment_date = v_eff_date
      AND a.appointment_time = v_eff_time
      AND a.status IS DISTINCT FROM 'Cancelled'
      AND a.id <> p_appointment_id
    LIMIT 1;

    IF v_conflict IS NOT NULL THEN
      SELECT COALESCE(public.sana_parse_time(business_hours_close), '20:00'::time)
      INTO v_close
      FROM public.clinics WHERE id = v_clinic_id;

      v_suggest := public.sana_next_free_slots(v_clinic_id, v_eff_doctor, v_eff_date, v_eff_time, 30, 3, v_close);

      RETURN public.sana_json_envelope(
        false,
        jsonb_build_object(
          'conflict_time',    to_char(v_eff_time, 'HH24:MI'),
          'conflict_patient', COALESCE(v_patient_name, 'Unknown'),
          'suggested_slots',  COALESCE(v_suggest, '[]'::jsonb)
        ),
        'Slot unavailable',
        jsonb_build_object('code', '23505', 'detail', 'Another active appointment occupies this slot'));
    END IF;
  END IF;

  UPDATE public.appointments
  SET appointment_date   = COALESCE((v_updates->>'appointment_date')::date,   appointment_date),
      appointment_time   = COALESCE((v_updates->>'appointment_time')::time,   appointment_time),
      doctor_id          = COALESCE((v_updates->>'doctor_id')::uuid,          doctor_id),
      service_requested  = COALESCE(v_updates->>'service_requested',          service_requested),
      price              = COALESCE((v_updates->>'price')::numeric,           price),
      amount_paid        = COALESCE((v_updates->>'amount_paid')::numeric,     amount_paid)
  WHERE id = p_appointment_id;

  SELECT jsonb_build_object(
    'appointment_id',   a.id,
    'clinic_id',        a.clinic_id,
    'patient_id',       a.patient_id,
    'patient_name',     pat.name,
    'patient_phone',    pat.phone_number,
    'doctor_id',        a.doctor_id,
    'doctor_name',      doc.name,
    'appointment_date', a.appointment_date,
    'appointment_time', to_char(a.appointment_time, 'HH24:MI'),
    'service_requested', a.service_requested,
    'price',            a.price,
    'amount_paid',      a.amount_paid,
    'status',           a.status,
    'created_at',       a.created_at
  ) INTO v_data
  FROM public.appointments a
  LEFT JOIN public.patients pat ON pat.id = a.patient_id
  LEFT JOIN public.doctors doc  ON doc.id = a.doctor_id
  WHERE a.id = p_appointment_id;

  RETURN public.sana_json_envelope(true, v_data, 'Appointment updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update appointment: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_appointment(p_appointment_id uuid, p_date date, p_time text, p_doctor_id uuid, p_service text, p_price numeric, p_amount_paid numeric); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_appointment(p_appointment_id uuid, p_date date, p_time text, p_doctor_id uuid, p_service text, p_price numeric, p_amount_paid numeric) IS 'Updates only the provided fields of an appointment (date/time/doctor/service/price/amount_paid). Validates the caller, normalizes time, and guards slot conflicts.';


--
-- Name: update_appointment(uuid, date, time without time zone, uuid, text, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_appointment(p_appointment_id uuid, p_date date, p_time time without time zone, p_doctor_id uuid DEFAULT NULL::uuid, p_service text DEFAULT NULL::text, p_price numeric DEFAULT NULL::numeric, p_amount_paid numeric DEFAULT NULL::numeric) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
declare
  v_clinic_id uuid;
  conflict_count int;
begin
  select clinic_id into v_clinic_id from appointments where id = p_appointment_id;

  select count(*) into conflict_count
  from appointments
  where clinic_id = v_clinic_id
    and appointment_date = p_date
    and appointment_time = p_time
    and status != 'Cancelled'
    and id != p_appointment_id;

  if conflict_count > 0 then
    return json_build_object('success', false, 'conflict', true);
  end if;

  update appointments
  set appointment_date = p_date,
      appointment_time = p_time,
      doctor_id = coalesce(p_doctor_id, doctor_id),
      service_requested = coalesce(p_service, service_requested),
      price = coalesce(p_price, price),
      amount_paid = coalesce(p_amount_paid, amount_paid)
  where id = p_appointment_id;

  return json_build_object('success', true);
end;
$$;


--
-- Name: update_clinic_info(uuid, text, text, text, text, text, text, text, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_clinic_info(p_clinic_id uuid, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_address text DEFAULT NULL::text, p_business_hours_open text DEFAULT NULL::text, p_business_hours_close text DEFAULT NULL::text, p_instagram_handle text DEFAULT NULL::text, p_facebook_page text DEFAULT NULL::text, p_logo_url text DEFAULT NULL::text, p_owner_name text DEFAULT NULL::text, p_plan text DEFAULT NULL::text, p_email text DEFAULT NULL::text, p_ai_webhook_url text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  v_clinic_id := public.sana_resolve_clinic_id(p_clinic_id);

  UPDATE public.clinics
  SET name                  = COALESCE(NULLIF(btrim(p_name), ''), name),
      phone                 = COALESCE(NULLIF(btrim(p_phone), ''), phone),
      address               = COALESCE(NULLIF(btrim(p_address), ''), address),
      business_hours_open   = COALESCE(NULLIF(btrim(p_business_hours_open), ''), business_hours_open),
      business_hours_close  = COALESCE(NULLIF(btrim(p_business_hours_close), ''), business_hours_close),
      instagram_handle      = COALESCE(NULLIF(btrim(p_instagram_handle), ''), instagram_handle),
      facebook_page         = COALESCE(NULLIF(btrim(p_facebook_page), ''), facebook_page),
      logo_url              = COALESCE(NULLIF(btrim(p_logo_url), ''), logo_url),
      owner_name            = COALESCE(NULLIF(btrim(p_owner_name), ''), owner_name),
      plan                  = COALESCE(NULLIF(btrim(p_plan), ''), plan),
      email                 = COALESCE(NULLIF(btrim(p_email), ''), email),
      ai_webhook_url        = COALESCE(NULLIF(btrim(p_ai_webhook_url), ''), ai_webhook_url)
  WHERE id = v_clinic_id;

  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Clinic not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No clinic with this id'));
  END IF;

  SELECT jsonb_build_object(
    'id', id, 'user_id', user_id, 'name', name, 'phone', phone, 'address', address,
    'business_hours_open', business_hours_open, 'business_hours_close', business_hours_close,
    'instagram_handle', instagram_handle, 'facebook_page', facebook_page, 'logo_url', logo_url,
    'is_active', is_active, 'owner_name', owner_name, 'plan', plan, 'email', email,
    'ai_webhook_url', ai_webhook_url, 'created_at', created_at
  ) INTO v_data
  FROM public.clinics WHERE id = v_clinic_id;

  RETURN public.sana_json_envelope(true, v_data, 'Clinic updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update clinic: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_clinic_info(p_clinic_id uuid, p_name text, p_phone text, p_address text, p_business_hours_open text, p_business_hours_close text, p_instagram_handle text, p_facebook_page text, p_logo_url text, p_owner_name text, p_plan text, p_email text, p_ai_webhook_url text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_clinic_info(p_clinic_id uuid, p_name text, p_phone text, p_address text, p_business_hours_open text, p_business_hours_close text, p_instagram_handle text, p_facebook_page text, p_logo_url text, p_owner_name text, p_plan text, p_email text, p_ai_webhook_url text) IS 'Updates only the provided clinic fields.';


--
-- Name: update_clinic_integrations_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_clinic_integrations_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


--
-- Name: update_conversation_timestamp(); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: update_doctor(uuid, text, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_doctor(p_doctor_id uuid, p_name text DEFAULT NULL::text, p_specialty text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.doctors WHERE id = p_doctor_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Doctor not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No doctor with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  UPDATE public.doctors
  SET name       = COALESCE(NULLIF(btrim(p_name), ''), name),
      specialty  = COALESCE(NULLIF(btrim(p_specialty), ''), specialty),
      phone      = COALESCE(NULLIF(btrim(p_phone), ''), phone),
      is_active  = COALESCE(p_is_active, is_active)
  WHERE id = p_doctor_id;

  SELECT jsonb_build_object(
    'doctor_id', id, 'clinic_id', clinic_id, 'name', name,
    'specialty', specialty, 'phone', phone, 'is_active', is_active
  ) INTO v_data
  FROM public.doctors WHERE id = p_doctor_id;

  RETURN public.sana_json_envelope(true, v_data, 'Doctor updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update doctor: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_doctor(p_doctor_id uuid, p_name text, p_specialty text, p_phone text, p_is_active boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_doctor(p_doctor_id uuid, p_name text, p_specialty text, p_phone text, p_is_active boolean) IS 'Updates only the provided doctor fields.';


--
-- Name: update_patient(uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_patient(p_patient_id uuid, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Patient not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No patient with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  UPDATE public.patients
  SET name         = COALESCE(NULLIF(btrim(p_name), ''), name),
      phone_number = COALESCE(NULLIF(public.sana_normalize_phone(p_phone), ''), phone_number),
      notes        = COALESCE(p_notes, notes)
  WHERE id = p_patient_id;

  SELECT jsonb_build_object(
    'patient_id', id, 'clinic_id', clinic_id, 'name', name,
    'phone_number', phone_number, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.patients WHERE id = p_patient_id;

  RETURN public.sana_json_envelope(true, v_data, 'Patient updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update patient: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_patient(p_patient_id uuid, p_name text, p_phone text, p_notes text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_patient(p_patient_id uuid, p_name text, p_phone text, p_notes text) IS 'Updates only the provided fields of a patient (name, phone, notes).';


--
-- Name: update_service(uuid, text, numeric, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_service(p_service_id uuid, p_name text DEFAULT NULL::text, p_price numeric DEFAULT NULL::numeric, p_duration integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.services WHERE id = p_service_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Service not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No service with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  UPDATE public.services
  SET name     = COALESCE(NULLIF(btrim(p_name), ''), name),
      price    = COALESCE(p_price, price),
      duration = COALESCE(NULLIF(p_duration, 0), duration)
  WHERE id = p_service_id;

  SELECT jsonb_build_object(
    'service_id', id, 'clinic_id', clinic_id, 'name', name,
    'price', price, 'duration', duration
  ) INTO v_data
  FROM public.services WHERE id = p_service_id;

  RETURN public.sana_json_envelope(true, v_data, 'Service updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update service: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_service(p_service_id uuid, p_name text, p_price numeric, p_duration integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_service(p_service_id uuid, p_name text, p_price numeric, p_duration integer) IS 'Updates only the provided service fields.';


--
-- Name: update_treatment_plan_status(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_treatment_plan_status(p_plan_id uuid, p_status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_clinic_id uuid;
  v_data      jsonb;
BEGIN
  SELECT clinic_id INTO v_clinic_id FROM public.treatment_plans WHERE id = p_plan_id;
  IF NOT FOUND THEN
    RETURN public.sana_json_envelope(false, NULL, 'Treatment plan not found',
      jsonb_build_object('code', 'P0002', 'detail', 'No plan with this id'));
  END IF;

  v_clinic_id := public.sana_resolve_clinic_id(v_clinic_id);

  IF p_status IS NULL OR btrim(p_status) = '' THEN
    RETURN public.sana_json_envelope(false, NULL, 'Status is required',
      jsonb_build_object('code', '22023', 'detail', 'p_status must not be empty'));
  END IF;

  UPDATE public.treatment_plans SET status = btrim(p_status) WHERE id = p_plan_id;

  SELECT jsonb_build_object(
    'treatment_plan_id', id, 'patient_id', patient_id, 'clinic_id', clinic_id,
    'doctor_id', doctor_id, 'diagnosis', diagnosis, 'procedures', procedures,
    'status', status, 'notes', notes, 'created_at', created_at
  ) INTO v_data
  FROM public.treatment_plans WHERE id = p_plan_id;

  RETURN public.sana_json_envelope(true, v_data, 'Treatment plan updated successfully', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN public.sana_json_envelope(
    false, NULL,
    'Failed to update treatment plan: ' || SQLERRM,
    jsonb_build_object('code', SQLSTATE, 'detail', SQLERRM));
END;
$$;


--
-- Name: FUNCTION update_treatment_plan_status(p_plan_id uuid, p_status text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_treatment_plan_status(p_plan_id uuid, p_status text) IS 'Updates the status of a treatment plan.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: appointments; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    role text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text, 'system'::text, 'tool'::text])))
);


--
-- Name: clinics; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    title text DEFAULT 'New conversation'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid DEFAULT '00000000-0000-0000-0000-000000000000'::uuid NOT NULL,
    channel text DEFAULT 'dashboard'::text NOT NULL
);


--
-- Name: doctors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.doctors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    specialty text,
    phone text,
    is_active boolean DEFAULT true
);


--
-- Name: inventory_items; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: inventory_transactions; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: patient_files; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: patient_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.patient_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    patient_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    doctor_id uuid,
    note_text text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: patients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.patients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    phone_number text,
    created_at timestamp with time zone DEFAULT now(),
    notes text
);


--
-- Name: services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    name text NOT NULL,
    price numeric DEFAULT 0,
    duration integer DEFAULT 30
);


--
-- Name: treatment_plans; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: appointments appointments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_pkey PRIMARY KEY (id);


--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);


--
-- Name: clinics clinics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinics
    ADD CONSTRAINT clinics_pkey PRIMARY KEY (id);


--
-- Name: clinics clinics_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinics
    ADD CONSTRAINT clinics_user_id_key UNIQUE (user_id);


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);


--
-- Name: doctors doctors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_pkey PRIMARY KEY (id);


--
-- Name: inventory_items inventory_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_pkey PRIMARY KEY (id);


--
-- Name: inventory_transactions inventory_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_pkey PRIMARY KEY (id);


--
-- Name: patient_files patient_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_pkey PRIMARY KEY (id);


--
-- Name: patient_notes patient_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_pkey PRIMARY KEY (id);


--
-- Name: patients patients_clinic_phone_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_clinic_phone_unique UNIQUE (clinic_id, phone_number);


--
-- Name: patients patients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_pkey PRIMARY KEY (id);


--
-- Name: services services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_pkey PRIMARY KEY (id);


--
-- Name: treatment_plans treatment_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_pkey PRIMARY KEY (id);


--
-- Name: clinics_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX clinics_email_key ON public.clinics USING btree (email) WHERE (email IS NOT NULL);


--
-- Name: idx_appointments_active_slot; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_appointments_active_slot ON public.appointments USING btree (clinic_id, COALESCE(doctor_id, '00000000-0000-0000-0000-000000000000'::uuid), appointment_date, appointment_time) WHERE (status IS DISTINCT FROM 'Cancelled'::text);


--
-- Name: idx_appointments_clinic_date_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_appointments_clinic_date_time ON public.appointments USING btree (clinic_id, appointment_date, appointment_time);


--
-- Name: idx_appointments_doctor_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_appointments_doctor_date ON public.appointments USING btree (doctor_id, appointment_date);


--
-- Name: idx_appointments_patient_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_appointments_patient_clinic ON public.appointments USING btree (patient_id, clinic_id);


--
-- Name: idx_chat_messages_conversation_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_messages_conversation_id ON public.chat_messages USING btree (conversation_id, created_at);


--
-- Name: idx_conversations_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_clinic_id ON public.conversations USING btree (clinic_id, updated_at DESC);


--
-- Name: idx_conversations_clinic_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_clinic_user ON public.conversations USING btree (clinic_id, user_id, updated_at DESC);


--
-- Name: idx_doctors_clinic_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_doctors_clinic_active ON public.doctors USING btree (clinic_id, is_active);


--
-- Name: idx_patient_files_patient; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patient_files_patient ON public.patient_files USING btree (patient_id, clinic_id);


--
-- Name: idx_patient_notes_patient; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patient_notes_patient ON public.patient_notes USING btree (patient_id, clinic_id);


--
-- Name: idx_patients_clinic_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_clinic_name ON public.patients USING btree (clinic_id, lower(name));


--
-- Name: idx_patients_clinic_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_clinic_phone ON public.patients USING btree (clinic_id, phone_number);


--
-- Name: idx_services_clinic_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_services_clinic_name ON public.services USING btree (clinic_id, lower(name));


--
-- Name: idx_treatment_plans_patient; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_treatment_plans_patient ON public.treatment_plans USING btree (patient_id, clinic_id);


--
-- Name: chat_messages on_chat_message_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER on_chat_message_insert AFTER INSERT ON public.chat_messages FOR EACH ROW EXECUTE FUNCTION public.update_conversation_timestamp();


--
-- Name: inventory_transactions trg_apply_inventory_transaction; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_apply_inventory_transaction AFTER INSERT ON public.inventory_transactions FOR EACH ROW EXECUTE FUNCTION public.apply_inventory_transaction();


--
-- Name: clinics trg_notify_n8n_on_clinic_signup; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_notify_n8n_on_clinic_signup AFTER INSERT ON public.clinics FOR EACH ROW EXECUTE FUNCTION public.notify_n8n_on_clinic_signup();


--
-- Name: appointments appointments_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: appointments appointments_doctor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);


--
-- Name: appointments appointments_patient_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);


--
-- Name: chat_messages chat_messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: clinics clinics_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinics
    ADD CONSTRAINT clinics_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: conversations conversations_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;


--
-- Name: doctors doctors_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: inventory_items inventory_items_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;


--
-- Name: inventory_transactions inventory_transactions_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;


--
-- Name: inventory_transactions inventory_transactions_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE CASCADE;


--
-- Name: patient_files patient_files_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: patient_files patient_files_patient_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);


--
-- Name: patient_files patient_files_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_files
    ADD CONSTRAINT patient_files_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.doctors(id);


--
-- Name: patient_notes patient_notes_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: patient_notes patient_notes_doctor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);


--
-- Name: patient_notes patient_notes_patient_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patient_notes
    ADD CONSTRAINT patient_notes_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);


--
-- Name: patients patients_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: services services_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: treatment_plans treatment_plans_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id);


--
-- Name: treatment_plans treatment_plans_doctor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id);


--
-- Name: treatment_plans treatment_plans_patient_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.treatment_plans
    ADD CONSTRAINT treatment_plans_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id);


--
-- Name: patient_files Clinic staff manage their own files; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinic staff manage their own files" ON public.patient_files USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: patient_notes Clinic staff manage their own notes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinic staff manage their own notes" ON public.patient_notes USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: treatment_plans Clinic staff manage their own treatment plans; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinic staff manage their own treatment plans" ON public.treatment_plans USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: appointments Clinics can delete their own appointments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can delete their own appointments" ON public.appointments FOR DELETE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = appointments.clinic_id))));


--
-- Name: doctors Clinics can delete their own doctors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can delete their own doctors" ON public.doctors FOR DELETE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = doctors.clinic_id))));


--
-- Name: services Clinics can delete their own services; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can delete their own services" ON public.services FOR DELETE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = services.clinic_id))));


--
-- Name: appointments Clinics can insert their own appointments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can insert their own appointments" ON public.appointments FOR INSERT TO authenticated WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = appointments.clinic_id))));


--
-- Name: doctors Clinics can insert their own doctors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can insert their own doctors" ON public.doctors FOR INSERT TO authenticated WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = doctors.clinic_id))));


--
-- Name: patients Clinics can insert their own patients; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can insert their own patients" ON public.patients FOR INSERT TO authenticated WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = patients.clinic_id))));


--
-- Name: services Clinics can insert their own services; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can insert their own services" ON public.services FOR INSERT TO authenticated WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = services.clinic_id))));


--
-- Name: appointments Clinics can update their own appointments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can update their own appointments" ON public.appointments FOR UPDATE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = appointments.clinic_id)))) WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = appointments.clinic_id))));


--
-- Name: doctors Clinics can update their own doctors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can update their own doctors" ON public.doctors FOR UPDATE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = doctors.clinic_id)))) WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = doctors.clinic_id))));


--
-- Name: patients Clinics can update their own patients; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can update their own patients" ON public.patients FOR UPDATE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = patients.clinic_id)))) WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = patients.clinic_id))));


--
-- Name: clinics Clinics can update their own row; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can update their own row" ON public.clinics FOR UPDATE TO authenticated USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));


--
-- Name: services Clinics can update their own services; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can update their own services" ON public.services FOR UPDATE TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = services.clinic_id)))) WITH CHECK ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = services.clinic_id))));


--
-- Name: patients Clinics can view their own patients; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics can view their own patients" ON public.patients FOR SELECT TO authenticated USING ((auth.uid() = ( SELECT clinics.user_id
   FROM public.clinics
  WHERE (clinics.id = patients.clinic_id))));


--
-- Name: doctors Clinics manage only their own doctors; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics manage only their own doctors" ON public.doctors USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: services Clinics manage only their own services; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics manage only their own services" ON public.services USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: appointments Clinics see only their own appointments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics see only their own appointments" ON public.appointments FOR SELECT USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: clinics Clinics see only their own row; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Clinics see only their own row" ON public.clinics FOR SELECT USING ((auth.uid() = user_id));


--
-- Name: clinics Enable insert for users based on user_id; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Enable insert for users based on user_id" ON public.clinics FOR INSERT WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));


--
-- Name: conversations Users can create conversations for own clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create conversations for own clinic" ON public.conversations FOR INSERT WITH CHECK (((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))) AND (user_id = auth.uid())));


--
-- Name: chat_messages Users can create messages in own clinic conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create messages in own clinic conversations" ON public.chat_messages FOR INSERT WITH CHECK ((conversation_id IN ( SELECT c.id
   FROM public.conversations c
  WHERE ((c.clinic_id IN ( SELECT clinics.id
           FROM public.clinics
          WHERE (clinics.user_id = auth.uid()))) AND (c.user_id = auth.uid())))));


--
-- Name: conversations Users can delete own clinic conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete own clinic conversations" ON public.conversations FOR DELETE USING (((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))) AND (user_id = auth.uid())));


--
-- Name: conversations Users can update own clinic conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own clinic conversations" ON public.conversations FOR UPDATE USING (((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))) AND (user_id = auth.uid()))) WITH CHECK (((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))) AND (user_id = auth.uid())));


--
-- Name: chat_messages Users can view messages in own clinic conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view messages in own clinic conversations" ON public.chat_messages FOR SELECT USING ((conversation_id IN ( SELECT c.id
   FROM public.conversations c
  WHERE ((c.clinic_id IN ( SELECT clinics.id
           FROM public.clinics
          WHERE (clinics.user_id = auth.uid()))) AND (c.user_id = auth.uid())))));


--
-- Name: conversations Users can view own clinic conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own clinic conversations" ON public.conversations FOR SELECT USING (((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))) AND (user_id = auth.uid())));


--
-- Name: appointments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: clinics; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.clinics ENABLE ROW LEVEL SECURITY;

--
-- Name: conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: doctors; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_items inventory_items_insert_own_clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_items_insert_own_clinic ON public.inventory_items FOR INSERT WITH CHECK ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: inventory_items inventory_items_select_own_clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_items_select_own_clinic ON public.inventory_items FOR SELECT USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: inventory_items inventory_items_update_own_clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_items_update_own_clinic ON public.inventory_items FOR UPDATE USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid())))) WITH CHECK ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: inventory_transactions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_transactions ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_transactions inventory_transactions_insert_own_clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_transactions_insert_own_clinic ON public.inventory_transactions FOR INSERT WITH CHECK ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: inventory_transactions inventory_transactions_select_own_clinic; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY inventory_transactions_select_own_clinic ON public.inventory_transactions FOR SELECT USING ((clinic_id IN ( SELECT clinics.id
   FROM public.clinics
  WHERE (clinics.user_id = auth.uid()))));


--
-- Name: patient_files; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.patient_files ENABLE ROW LEVEL SECURITY;

--
-- Name: patient_notes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.patient_notes ENABLE ROW LEVEL SECURITY;

--
-- Name: patients; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;

--
-- Name: services; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;

--
-- Name: treatment_plans; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.treatment_plans ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict BVQeWaidCKqJVCzogJYin1eHsQyvq4lF0VdxNAIlcFE7lZuAAhrd2XHTUQiPM51

