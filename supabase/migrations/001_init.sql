-- =============================================================================
-- 001_init.sql — Sana Clinic Dashboard — CLOUD (Supabase) baseline
-- -----------------------------------------------------------------------------
-- Run once in the Supabase SQL Editor for the project referenced by
-- VITE_SUPABASE_URL. The file is idempotent where PostgreSQL allows it
-- (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).
--
-- What this file provides
--   1. 1:1 app tables from db/schema.sql (uuid PKs, timestamptz, numeric(12,2)
--      money, jsonb JSON, boolean flags).
--   2. clinic_id on EVERY tenant table + composite FKs so a row can never point
--      at a patient/doctor/service belonging to another clinic.
--   3. clinic_members: auth.users.id -> clinic_id + role.
--   4. RLS enabled AND forced on every table. Tenant policies are exactly
--      clinic_id = current_clinic_id() (with WITH CHECK on writes).
--   5. security-definer current_clinic_id() with a fixed search_path.
--   6. Private Storage bucket `patient-files` with clinic-prefixed paths.
--   7. Atomic RPCs for booking, payments, plans and inventory.
--   8. License tables + activation/status/link/provision RPCs.
--
-- IMPORTANT (auth bridge)
--   The UI has no login screen; it activates a license key. To obtain a real
--   Supabase Auth session (required for RLS), activation provisions a synthetic
--   auth user per license (email `license-<uuid>@sana.local`) inside a
--   security-definer RPC, then the client signs in with a freshly generated
--   secret. See provision_license_account() below.
--
--   The function writes to auth.users/auth.identities. It must be created by a
--   role that owns those tables (the SQL Editor runs as postgres). If your
--   project blocks direct auth writes, use the equivalent Edge Function with
--   the service_role key instead; the app contract does not change.
-- =============================================================================

begin;

create extension if not exists pgcrypto with schema extensions;

-- ── 1. License tables ───────────────────────────────────────────────────────
-- The hosted license project's exact DDL is not in this repository, so this is
-- the superset the existing client RPCs use. Populate it with your license keys
-- (key_hash = sha256 of the key, lowercase hex) after running this file.

create table if not exists public.licenses (
    id                  uuid primary key default gen_random_uuid(),
    key_hash            text not null,
    plan                text not null default 'basic'
                        check (plan in ('basic', 'premium')),
    status              text not null default 'active',
    expires_at          timestamptz,
    activated_at        timestamptz,
    device_fingerprint  text,
    activations_allowed integer not null default 1
                        check (activations_allowed >= 1),
    activations_used    integer not null default 0
                        check (activations_used >= 0),
    auth_user_id        uuid references auth.users(id) on delete set null,
    created_at          timestamptz not null default now()
);

create unique index if not exists licenses_key_hash_uniq
    on public.licenses (lower(btrim(key_hash)));

create table if not exists public.license_activations (
    license_id   uuid not null references public.licenses(id) on delete cascade,
    fingerprint  text not null,
    activated_at timestamptz not null default now(),
    constraint license_activations_pkey primary key (license_id, fingerprint),
    constraint license_activations_fingerprint_not_empty
        check (btrim(fingerprint) <> '')
);

create index if not exists license_activations_license_id_idx
    on public.license_activations (license_id);

-- ── 2. Tenant root + membership ─────────────────────────────────────────────

create table if not exists public.clinics (
    id                   uuid primary key default gen_random_uuid(),
    user_id              uuid unique references auth.users(id) on delete set null,
    name                 text not null,
    phone                text,
    address              text,
    business_hours_open  text,
    business_hours_close text,
    instagram_handle     text,
    facebook_page        text,
    logo_url             text,
    is_active            boolean not null default true,
    created_at           timestamptz not null default now(),
    owner_name           text,
    plan                 text not null default 'basic'
                         check (plan in ('basic', 'premium')),
    email                text,
    ai_webhook_url       text,
    currency             text not null default 'DZD',
    slot_buffer_minutes  integer not null default 10
                         check (slot_buffer_minutes between 0 and 240),
    license_id           uuid unique references public.licenses(id) on delete set null
);

create table if not exists public.clinic_members (
    id         uuid primary key default gen_random_uuid(),
    clinic_id  uuid not null references public.clinics(id) on delete cascade,
    user_id    uuid not null references auth.users(id) on delete cascade,
    role       text not null default 'owner'
               check (role in ('owner', 'admin', 'staff')),
    full_name  text,
    is_active  boolean not null default true,
    created_at timestamptz not null default now(),
    unique (clinic_id, user_id)
);

create index if not exists clinic_members_user_idx
    on public.clinic_members (user_id) where is_active;

-- ── 3. Clinical tables ──────────────────────────────────────────────────────

create table if not exists public.patients (
    id           uuid primary key default gen_random_uuid(),
    clinic_id    uuid not null references public.clinics(id) on delete cascade,
    name         text not null,
    phone_number text,
    created_at   timestamptz not null default now(),
    notes        text,
    name_search  text not null default '',
    unique (id, clinic_id)
);

create table if not exists public.doctors (
    id            uuid primary key default gen_random_uuid(),
    clinic_id     uuid not null references public.clinics(id) on delete cascade,
    name          text not null,
    specialty     text,
    phone         text,
    is_active     boolean not null default true,
    color         text,
    working_hours jsonb,
    unique (id, clinic_id)
);

create table if not exists public.services (
    id        uuid primary key default gen_random_uuid(),
    clinic_id uuid not null references public.clinics(id) on delete cascade,
    name      text not null,
    price     numeric(12,2) not null default 0 check (price >= 0),
    duration  integer not null default 30 check (duration > 0),
    unique (id, clinic_id)
);

create table if not exists public.appointments (
    id                uuid primary key default gen_random_uuid(),
    clinic_id         uuid not null references public.clinics(id) on delete cascade,
    doctor_id         uuid,
    patient_id        uuid,
    appointment_date  date not null,
    appointment_time  time not null,
    status            text not null default 'Booked'
                      check (status in ('Booked', 'Completed', 'Cancelled')),
    service_requested text,
    price             numeric(12,2) not null default 0 check (price >= 0),
    amount_paid       numeric(12,2) not null default 0 check (amount_paid >= 0),
    created_at        timestamptz not null default now(),
    reminder_sent     boolean not null default false,
    completed_at      timestamptz,
    canceled_at       timestamptz,
    unique (id, clinic_id),
    constraint appointments_patient_clinic_fkey
        foreign key (patient_id, clinic_id)
        references public.patients(id, clinic_id) on delete set null (patient_id),
    constraint appointments_doctor_clinic_fkey
        foreign key (doctor_id, clinic_id)
        references public.doctors(id, clinic_id) on delete set null (doctor_id)
);

-- Idempotent repair: an earlier revision of this file created `appointments`
-- without the (id, clinic_id) key that composite FKs need. `create table if
-- not exists` does not add constraints to an existing table, so add it here.
do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conrelid = 'public.appointments'::regclass
          and conname = 'appointments_id_clinic_key'
    ) then
        alter table public.appointments
            add constraint appointments_id_clinic_key unique (id, clinic_id);
    end if;
end
$$;

create unique index if not exists appointments_booked_slot_uniq
    on public.appointments (clinic_id, doctor_id, appointment_date, appointment_time)
    where status = 'Booked' and doctor_id is not null;

create table if not exists public.payments (
    id             uuid primary key default gen_random_uuid(),
    clinic_id      uuid not null references public.clinics(id) on delete cascade,
    patient_id     uuid,
    owner_type     text not null check (owner_type in ('appointment', 'treatment_plan')),
    owner_id       uuid not null,
    appointment_id uuid,
    amount         numeric(12,2) not null default 0 check (amount >= 0),
    method         text not null default 'cash'
                   check (method in ('cash', 'card', 'transfer')),
    note           text not null default '',
    paid_at        timestamptz not null default now(),
    created_by     uuid references auth.users(id) on delete set null,
    created_at     timestamptz not null default now(),
    voided_at      timestamptz,
    constraint payments_patient_clinic_fkey
        foreign key (patient_id, clinic_id)
        references public.patients(id, clinic_id) on delete set null (patient_id),
    constraint payments_appointment_clinic_fkey
        foreign key (appointment_id, clinic_id)
        references public.appointments(id, clinic_id) on delete set null (appointment_id)
);

create table if not exists public.treatment_plans (
    id          uuid primary key default gen_random_uuid(),
    patient_id  uuid not null,
    clinic_id   uuid not null references public.clinics(id) on delete cascade,
    doctor_id   uuid,
    diagnosis   text not null,
    procedures  text,
    status      text not null default 'In Progress'
                check (status in ('In Progress', 'Completed', 'Cancelled')),
    notes       text,
    created_at  timestamptz not null default now(),
    status_time timestamptz,
    approved_by uuid references auth.users(id) on delete set null,
    approved_at timestamptz,
    updated_at  timestamptz not null default now(),
    unique (id, clinic_id),
    constraint treatment_plans_patient_clinic_fkey
        foreign key (patient_id, clinic_id)
        references public.patients(id, clinic_id) on delete cascade,
    constraint treatment_plans_doctor_clinic_fkey
        foreign key (doctor_id, clinic_id)
        references public.doctors(id, clinic_id) on delete set null (doctor_id)
);

create table if not exists public.treatment_plan_items (
    id           uuid primary key default gen_random_uuid(),
    plan_id      uuid not null,
    clinic_id    uuid not null references public.clinics(id) on delete cascade,
    description  text not null default '',
    quantity     numeric not null default 1,
    unit_price   numeric(12,2) not null default 0 check (unit_price >= 0),
    discount_pct numeric not null default 0,
    subtotal     numeric(12,2) not null default 0 check (subtotal >= 0),
    sort_order   integer not null default 0,
    created_at   timestamptz not null default now(),
    constraint treatment_plan_items_plan_clinic_fkey
        foreign key (plan_id, clinic_id)
        references public.treatment_plans(id, clinic_id) on delete cascade
);

create table if not exists public.treatment_plan_status_history (
    id          uuid primary key default gen_random_uuid(),
    plan_id     uuid not null,
    clinic_id   uuid not null references public.clinics(id) on delete cascade,
    from_status text,
    to_status   text not null,
    changed_by  uuid references auth.users(id) on delete set null,
    changed_at  timestamptz not null default now(),
    note        text not null default '',
    constraint treatment_plan_status_history_plan_clinic_fkey
        foreign key (plan_id, clinic_id)
        references public.treatment_plans(id, clinic_id) on delete cascade
);

create table if not exists public.patient_notes (
    id         uuid primary key default gen_random_uuid(),
    patient_id uuid not null,
    clinic_id  uuid not null references public.clinics(id) on delete cascade,
    doctor_id  uuid,
    note_text  text not null,
    created_at timestamptz not null default now(),
    constraint patient_notes_patient_clinic_fkey
        foreign key (patient_id, clinic_id)
        references public.patients(id, clinic_id) on delete cascade,
    constraint patient_notes_doctor_clinic_fkey
        foreign key (doctor_id, clinic_id)
        references public.doctors(id, clinic_id) on delete set null (doctor_id)
);

create table if not exists public.patient_files (
    id              uuid primary key default gen_random_uuid(),
    patient_id      uuid,
    clinic_id       uuid not null references public.clinics(id) on delete cascade,
    file_url        text not null default '',
    file_type       text not null default '',
    file_size_bytes bigint not null default 0 check (file_size_bytes >= 0),
    uploaded_by     uuid,
    created_at      timestamptz not null default now(),
    file_name       text not null default '',
    stored_name     text not null default '',
    constraint patient_files_patient_clinic_fkey
        foreign key (patient_id, clinic_id)
        references public.patients(id, clinic_id) on delete cascade,
    constraint patient_files_uploaded_by_clinic_fkey
        foreign key (uploaded_by, clinic_id)
        references public.doctors(id, clinic_id) on delete set null (uploaded_by)
);

create table if not exists public.inventory_items (
    id                uuid primary key default gen_random_uuid(),
    clinic_id         uuid not null references public.clinics(id) on delete cascade,
    name              text not null,
    category          text,
    unit              text not null default 'unit',
    quantity_on_hand  numeric not null default 0,
    reorder_threshold numeric not null default 0,
    unit_cost         numeric(12,2) check (unit_cost is null or unit_cost >= 0),
    supplier          text,
    expiry_date       date,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    unique (id, clinic_id)
);

create table if not exists public.inventory_transactions (
    id              uuid primary key default gen_random_uuid(),
    clinic_id       uuid not null references public.clinics(id) on delete cascade,
    item_id         uuid not null,
    change_type     text not null
                    check (change_type in ('restock', 'usage', 'adjustment', 'waste')),
    quantity_change numeric not null check (quantity_change <> 0),
    note            text,
    created_at      timestamptz not null default now(),
    constraint inventory_transactions_item_clinic_fkey
        foreign key (item_id, clinic_id)
        references public.inventory_items(id, clinic_id) on delete cascade
);

create table if not exists public.conversations (
    id         uuid primary key default gen_random_uuid(),
    clinic_id  uuid not null references public.clinics(id) on delete cascade,
    title      text not null default 'New conversation',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    user_id    uuid not null default '00000000-0000-0000-0000-000000000000'::uuid,
    channel    text not null default 'dashboard',
    unique (id, clinic_id)
);

create table if not exists public.chat_messages (
    id              uuid primary key default gen_random_uuid(),
    conversation_id uuid not null,
    clinic_id       uuid not null references public.clinics(id) on delete cascade,
    role            text not null check (role in ('user', 'assistant', 'system', 'tool')),
    content         text not null default '',
    metadata        jsonb not null default '{}'::jsonb,
    created_at      timestamptz not null default now(),
    constraint chat_messages_conversation_clinic_fkey
        foreign key (conversation_id, clinic_id)
        references public.conversations(id, clinic_id) on delete cascade
);

-- ── 4. Indexes (parity with db/schema.sql + tenant scoping) ─────────────────

create index if not exists idx_appointments_clinic_date_time
    on public.appointments (clinic_id, appointment_date, appointment_time);
create index if not exists idx_appointments_doctor_date
    on public.appointments (doctor_id, appointment_date);
create index if not exists idx_appointments_patient_clinic
    on public.appointments (patient_id, clinic_id);
create index if not exists appointments_patient_created_idx
    on public.appointments (clinic_id, patient_id, created_at desc);
create index if not exists appointments_doctor_day_idx
    on public.appointments (clinic_id, doctor_id, appointment_date, appointment_time);

create index if not exists idx_chat_messages_conversation_id
    on public.chat_messages (conversation_id, created_at);
create index if not exists idx_conversations_clinic_id
    on public.conversations (clinic_id, updated_at desc);
create index if not exists idx_conversations_clinic_user
    on public.conversations (clinic_id, user_id, updated_at desc);

create index if not exists idx_doctors_clinic_active
    on public.doctors (clinic_id, is_active);

create index if not exists payments_owner_idx
    on public.payments (clinic_id, owner_type, owner_id);
create index if not exists payments_patient_idx
    on public.payments (clinic_id, patient_id, paid_at desc);
create index if not exists payments_voided_idx
    on public.payments (clinic_id, owner_type, owner_id, voided_at);

create index if not exists idx_patient_files_patient
    on public.patient_files (patient_id, clinic_id);
create index if not exists patient_files_patient_idx
    on public.patient_files (clinic_id, patient_id, created_at desc);
create index if not exists idx_patient_notes_patient
    on public.patient_notes (patient_id, clinic_id);
create index if not exists patient_notes_patient_idx
    on public.patient_notes (clinic_id, patient_id, created_at desc);

create index if not exists patients_clinic_search
    on public.patients (clinic_id, name_search);
create index if not exists idx_patients_clinic_name
    on public.patients (clinic_id, lower(name));
create index if not exists idx_patients_clinic_phone
    on public.patients (clinic_id, phone_number);

create index if not exists idx_services_clinic_name
    on public.services (clinic_id, lower(name));

create index if not exists treatment_plan_items_plan_idx
    on public.treatment_plan_items (plan_id, sort_order);
create index if not exists treatment_plan_status_history_plan_idx
    on public.treatment_plan_status_history (plan_id, changed_at desc);
create index if not exists idx_treatment_plans_patient
    on public.treatment_plans (patient_id, clinic_id);
create index if not exists treatment_plans_patient_idx
    on public.treatment_plans (clinic_id, patient_id, created_at desc);

-- Explicit clinic_id-leading index on every tenant table (RLS predicate).
create index if not exists inventory_items_clinic_idx
    on public.inventory_items (clinic_id, created_at desc);
create index if not exists inventory_transactions_clinic_idx
    on public.inventory_transactions (clinic_id, created_at desc);
create index if not exists treatment_plan_items_clinic_idx
    on public.treatment_plan_items (clinic_id, plan_id);
create index if not exists treatment_plan_status_history_clinic_idx
    on public.treatment_plan_status_history (clinic_id, plan_id, changed_at desc);
create index if not exists chat_messages_clinic_idx
    on public.chat_messages (clinic_id, created_at desc);

-- ── 5. Helper functions ─────────────────────────────────────────────────────

-- Accent/case folding used by patient search. Mirrors db/converters.js.
create or replace function public.fold_search(value text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select translate(
    lower(coalesce(value, '')),
    'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ',
    'aaaaaaceeeeiiiinooooouuuuyyoa'
  );
$$;

-- The ONLY tenant lookup used by RLS. SECURITY DEFINER so it can read
-- clinic_members even though that table's RLS only exposes the caller's row.
create or replace function public.current_clinic_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select cm.clinic_id
    from public.clinic_members cm
   where cm.user_id = auth.uid()
     and cm.is_active
   order by cm.created_at asc
   limit 1;
$$;

create or replace function public.set_patient_name_search()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.name_search := public.fold_search(new.name);
  return new;
end;
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Emails are always stored trimmed + lowercase (UI input is not normalized).
create or replace function public.normalize_email()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.email is not null then
    new.email := lower(btrim(new.email));
  end if;
  return new;
end;
$$;

create or replace function public.apply_inventory_transaction()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  update public.inventory_items
     set quantity_on_hand = quantity_on_hand + new.quantity_change,
         updated_at = now()
   where id = new.item_id
     and clinic_id = new.clinic_id;
  return new;
end;
$$;

create or replace function public.update_conversation_timestamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  update public.conversations
     set updated_at = now()
   where id = new.conversation_id
     and clinic_id = new.clinic_id;
  return new;
end;
$$;

create or replace function public.normalize_plan_item()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.quantity := 1;
  new.discount_pct := 0;
  new.subtotal := new.unit_price;
  return new;
end;
$$;

create or replace function public.touch_plan_from_item()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_plan uuid;
begin
  if tg_op = 'DELETE' then
    v_plan := old.plan_id;
  else
    v_plan := new.plan_id;
  end if;
  update public.treatment_plans set updated_at = now() where id = v_plan;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Keeps the polymorphic payment owner inside the same clinic and derives the
-- patient from the owner (exactly like the local server did).
create or replace function public.validate_payment_owner()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_patient uuid;
begin
  if new.owner_type = 'appointment' then
    select patient_id into v_patient
      from public.appointments
     where id = new.owner_id and clinic_id = new.clinic_id;
    if not found then
      raise exception 'Owner record not found' using errcode = 'P0001';
    end if;
    new.patient_id := v_patient;
  elsif new.owner_type = 'treatment_plan' then
    select patient_id into v_patient
      from public.treatment_plans
     where id = new.owner_id and clinic_id = new.clinic_id;
    if not found then
      raise exception 'Owner record not found' using errcode = 'P0001';
    end if;
    new.patient_id := v_patient;
  else
    raise exception 'owner_type must be appointment or treatment_plan' using errcode = 'P0001';
  end if;

  if new.appointment_id is not null then
    perform 1 from public.appointments
     where id = new.appointment_id and clinic_id = new.clinic_id;
    if not found then
      raise exception 'Appointment not found' using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

-- Recompute appointments.amount_paid from active payments (voided rows are
-- excluded) after any payment insert/update/delete.
create or replace function public.sync_appointment_paid()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[] := array[]::uuid[];
  v_id uuid;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    if new.owner_type = 'appointment' then
      v_ids := array_append(v_ids, new.owner_id);
    end if;
    if new.appointment_id is not null then
      v_ids := array_append(v_ids, new.appointment_id);
    end if;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    if old.owner_type = 'appointment' then
      v_ids := array_append(v_ids, old.owner_id);
    end if;
    if old.appointment_id is not null then
      v_ids := array_append(v_ids, old.appointment_id);
    end if;
  end if;

  foreach v_id in array v_ids loop
    update public.appointments a
       set amount_paid = coalesce((
             select sum(p.amount)
               from public.payments p
              where p.clinic_id = a.clinic_id
                and p.owner_type = 'appointment'
                and p.owner_id = a.id
                and p.voided_at is null
           ), 0)
     where a.id = v_id;
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- ── 6. Triggers ─────────────────────────────────────────────────────────────

drop trigger if exists trg_clinics_normalize_email on public.clinics;
create trigger trg_clinics_normalize_email
before insert or update of email on public.clinics
for each row execute function public.normalize_email();

drop trigger if exists trg_patients_name_search on public.patients;
create trigger trg_patients_name_search
before insert or update of name on public.patients
for each row execute function public.set_patient_name_search();

drop trigger if exists trg_inventory_items_touch on public.inventory_items;
create trigger trg_inventory_items_touch
before update on public.inventory_items
for each row execute function public.touch_updated_at();

drop trigger if exists trg_treatment_plans_touch on public.treatment_plans;
create trigger trg_treatment_plans_touch
before update on public.treatment_plans
for each row execute function public.touch_updated_at();

drop trigger if exists trg_conversations_touch on public.conversations;
create trigger trg_conversations_touch
before update on public.conversations
for each row execute function public.touch_updated_at();

drop trigger if exists trg_apply_inventory_transaction on public.inventory_transactions;
create trigger trg_apply_inventory_transaction
after insert on public.inventory_transactions
for each row execute function public.apply_inventory_transaction();

drop trigger if exists on_chat_message_insert on public.chat_messages;
create trigger on_chat_message_insert
after insert on public.chat_messages
for each row execute function public.update_conversation_timestamp();

drop trigger if exists trg_normalize_plan_item on public.treatment_plan_items;
create trigger trg_normalize_plan_item
before insert or update on public.treatment_plan_items
for each row execute function public.normalize_plan_item();

drop trigger if exists trg_touch_plan_from_item on public.treatment_plan_items;
create trigger trg_touch_plan_from_item
after insert or update or delete on public.treatment_plan_items
for each row execute function public.touch_plan_from_item();

drop trigger if exists trg_validate_payment_owner on public.payments;
create trigger trg_validate_payment_owner
before insert or update on public.payments
for each row execute function public.validate_payment_owner();

drop trigger if exists trg_sync_appointment_paid on public.payments;
create trigger trg_sync_appointment_paid
after insert or update or delete on public.payments
for each row execute function public.sync_appointment_paid();

-- ── 7. Atomic application RPCs (SECURITY INVOKER — RLS still applies) ───────

create or replace function public.book_appointment(
  p_clinic_id uuid,
  p_date date,
  p_time time,
  p_patient_id uuid default null,
  p_doctor_id uuid default null,
  p_name text default null,
  p_phone text default null,
  p_service text default null,
  p_price numeric default 0,
  p_duration integer default null
)
returns table (
  appointment_id uuid,
  patient_id uuid,
  patient_created boolean,
  warned_duplicate boolean,
  matched_patient_name text
)
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_patient_id uuid;
  v_patient_created boolean := false;
  v_warned boolean := false;
  v_matched_name text := null;
  v_phone text := btrim(coalesce(p_phone, ''));
  v_name text := btrim(coalesce(p_name, ''));
  v_appointment_id uuid;
  v_conflict_name text;
  v_doctor_name text;
  v_duration integer;
  v_start integer;
  v_open text;
  v_close text;
  v_clinic_open text;
  v_clinic_close text;
  v_wh jsonb;
  v_days_off jsonb;
  v_dow integer;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_clinic_id is not null and p_clinic_id <> v_clinic then
    raise exception 'Clinic mismatch' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception 'p_date must be a real calendar date in YYYY-MM-DD format' using errcode = 'P0001';
  end if;
  if p_time is null then
    raise exception 'a start time is required to book an appointment' using errcode = 'P0001';
  end if;
  if coalesce(p_price, 0) < 0 then
    raise exception 'price cannot be negative' using errcode = 'P0001';
  end if;

  -- Resolve / create the patient (exact phone first, then folded name).
  if p_patient_id is not null then
    select p.id, p.name into v_patient_id, v_matched_name
      from public.patients p
     where p.id = p_patient_id and p.clinic_id = v_clinic;
    if v_patient_id is null then
      raise exception 'PATIENT_NOT_FOUND:Patient % not found for this clinic', p_patient_id
        using errcode = 'P0001';
    end if;
  elsif v_phone <> '' then
    select p.id, p.name into v_patient_id, v_matched_name
      from public.patients p
     where p.clinic_id = v_clinic and p.phone_number = v_phone
     order by p.created_at asc, p.id asc
     limit 1;
    if v_patient_id is null then
      insert into public.patients (clinic_id, name, phone_number)
      values (v_clinic, coalesce(nullif(v_name, ''), 'Unknown'), v_phone)
      returning id into v_patient_id;
      v_patient_created := true;
    elsif v_name <> '' and public.fold_search(v_name) <> public.fold_search(coalesce(v_matched_name, '')) then
      v_warned := true;
    end if;
  elsif v_name <> '' then
    select p.id into v_patient_id
      from public.patients p
     where p.clinic_id = v_clinic and p.name_search = public.fold_search(v_name)
     order by p.created_at asc, p.id asc
     limit 1;
    if v_patient_id is null then
      insert into public.patients (clinic_id, name, phone_number)
      values (v_clinic, v_name, '')
      returning id into v_patient_id;
      v_patient_created := true;
    end if;
  else
    raise exception 'A patient_id or a phone number is required to book an appointment'
      using errcode = 'P0001';
  end if;

  if p_doctor_id is not null then
    select d.name, d.working_hours into v_doctor_name, v_wh
      from public.doctors d
     where d.id = p_doctor_id and d.clinic_id = v_clinic;
    if v_doctor_name is null then
      raise exception 'DOCTOR_NOT_FOUND:Doctor % not found for this clinic', p_doctor_id
        using errcode = 'P0001';
    end if;
  end if;

  -- Duration: explicit > matching service (id or name) > 30 minutes.
  v_duration := nullif(p_duration, 0);
  if v_duration is null or v_duration < 1 then
    select s.duration into v_duration
      from public.services s
     where s.clinic_id = v_clinic
       and (s.id::text = p_service or lower(s.name) = lower(coalesce(p_service, '')))
     order by case when s.id::text = p_service then 0 else 1 end
     limit 1;
    v_duration := coalesce(nullif(v_duration, 0), 30);
  end if;

  -- Working window: doctor JSON overrides clinic defaults.
  select c.business_hours_open, c.business_hours_close
    into v_clinic_open, v_clinic_close
    from public.clinics c where c.id = v_clinic;

  v_open := coalesce(nullif(v_wh->>'open', ''), nullif(v_clinic_open, ''), '08:00');
  v_close := coalesce(nullif(v_wh->>'close', ''), nullif(v_clinic_close, ''), '18:00');
  v_days_off := coalesce(v_wh->'daysOff', '[]'::jsonb);
  v_dow := extract(dow from p_date)::integer;

  if jsonb_typeof(v_days_off) = 'array'
     and (v_days_off @> to_jsonb(v_dow) or v_days_off ? v_dow::text) then
    raise exception 'SLOT_UNAVAILABLE:%:%', coalesce(v_doctor_name, 'Unknown'), to_char(p_time, 'HH24:MI')
      using errcode = 'P0001';
  end if;

  v_start := extract(hour from p_time)::integer * 60 + extract(minute from p_time)::integer;
  if v_start < (split_part(v_open, ':', 1)::integer * 60 + split_part(v_open, ':', 2)::integer)
     or v_start + v_duration > (split_part(v_close, ':', 1)::integer * 60 + split_part(v_close, ':', 2)::integer) then
    raise exception 'SLOT_UNAVAILABLE:%:%', coalesce(v_doctor_name, 'Unknown'), to_char(p_time, 'HH24:MI')
      using errcode = 'P0001';
  end if;

  -- Duration-aware overlap check against other Booked appointments.
  if p_doctor_id is not null then
    select coalesce(p2.name, 'Unknown') into v_conflict_name
      from public.appointments a
      left join public.patients p2 on p2.id = a.patient_id
     where a.clinic_id = v_clinic
       and a.doctor_id = p_doctor_id
       and a.appointment_date = p_date
       and a.status = 'Booked'
       and v_start < (
             extract(hour from a.appointment_time)::integer * 60
             + extract(minute from a.appointment_time)::integer
             + coalesce((
                 select s.duration from public.services s
                  where s.clinic_id = a.clinic_id
                    and (s.id::text = a.service_requested or lower(s.name) = lower(coalesce(a.service_requested, '')))
                  order by case when s.id::text = a.service_requested then 0 else 1 end
                  limit 1
               ), 30)
           )
       and (
             extract(hour from a.appointment_time)::integer * 60
             + extract(minute from a.appointment_time)::integer
           ) < v_start + v_duration
     limit 1;

    if v_conflict_name is not null then
      raise exception 'SLOT_UNAVAILABLE:%:%', v_conflict_name, to_char(p_time, 'HH24:MI')
        using errcode = 'P0001';
    end if;
  end if;

  insert into public.appointments (
    clinic_id, patient_id, doctor_id, appointment_date, appointment_time,
    service_requested, price, status, amount_paid
  ) values (
    v_clinic, v_patient_id, p_doctor_id, p_date, p_time,
    p_service, coalesce(p_price, 0), 'Booked', 0
  )
  returning id into v_appointment_id;

  appointment_id := v_appointment_id;
  patient_id := v_patient_id;
  patient_created := v_patient_created;
  warned_duplicate := v_warned;
  matched_patient_name := v_matched_name;
  return next;
end;
$$;

create or replace function public.update_appointment(
  p_appointment_id uuid,
  p_patch jsonb
)
returns public.appointments
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_row public.appointments;
  v_patch jsonb := coalesce(p_patch, '{}'::jsonb);
  v_new_date date;
  v_new_time time;
  v_new_doctor uuid;
  v_new_patient uuid;
  v_new_service text;
  v_new_price numeric;
  v_new_amount numeric;
  v_new_status text;
  v_duration integer;
  v_doctor_name text;
  v_conflict_name text;
  v_wh jsonb := '{}'::jsonb;
  v_days_off jsonb := '[]'::jsonb;
  v_clinic_open text;
  v_clinic_close text;
  v_open text;
  v_close text;
  v_dow integer;
  v_start integer;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_appointment_id is null then
    raise exception 'Appointment not found' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.appointments
   where id = p_appointment_id
     and clinic_id = v_clinic
     for update;
  if not found then
    raise exception 'Appointment not found' using errcode = 'P0001';
  end if;

  -- Effective values: patched field when the key is present, otherwise the
  -- stored value. An explicit null clears nullable fields (doctor/service).
  if v_patch ? 'p_date' then
    begin
      v_new_date := (v_patch->>'p_date')::date;
    exception when others then
      raise exception 'INVALID_DATE:p_date must be a real calendar date in YYYY-MM-DD format'
        using errcode = 'P0001';
    end;
    if v_new_date is null then
      raise exception 'INVALID_DATE:p_date must be a real calendar date in YYYY-MM-DD format'
        using errcode = 'P0001';
    end if;
  else
    v_new_date := v_row.appointment_date;
  end if;

  if v_patch ? 'p_time' then
    begin
      v_new_time := (v_patch->>'p_time')::time;
    exception when others then
      raise exception 'INVALID_TIME:a start time in HH:MM format is required'
        using errcode = 'P0001';
    end;
    if v_new_time is null then
      raise exception 'INVALID_TIME:a start time in HH:MM format is required'
        using errcode = 'P0001';
    end if;
  else
    v_new_time := v_row.appointment_time;
  end if;

  if v_patch ? 'p_doctor_id' then
    begin
      v_new_doctor := nullif(btrim(coalesce(v_patch->>'p_doctor_id', '')), '')::uuid;
    exception when invalid_text_representation then
      raise exception 'p_doctor_id must be a uuid' using errcode = 'P0001';
    end;
  else
    v_new_doctor := v_row.doctor_id;
  end if;

  if v_patch ? 'p_patient_id' then
    begin
      v_new_patient := nullif(btrim(coalesce(v_patch->>'p_patient_id', '')), '')::uuid;
    exception when invalid_text_representation then
      raise exception 'p_patient_id must be a uuid' using errcode = 'P0001';
    end;
    if v_new_patient is not null and not exists (
      select 1 from public.patients p
       where p.id = v_new_patient and p.clinic_id = v_clinic
    ) then
      raise exception 'Patient not found' using errcode = 'P0001';
    end if;
  else
    v_new_patient := v_row.patient_id;
  end if;

  if v_patch ? 'p_service' then
    v_new_service := nullif(btrim(coalesce(v_patch->>'p_service', '')), '');
  else
    v_new_service := v_row.service_requested;
  end if;

  if v_patch ? 'p_price' then
    v_new_price := coalesce(nullif(v_patch->>'p_price', '')::numeric, 0);
    if v_new_price < 0 then
      raise exception 'price cannot be negative' using errcode = 'P0001';
    end if;
  else
    v_new_price := v_row.price;
  end if;

  if v_patch ? 'p_amount_paid' then
    v_new_amount := coalesce(nullif(v_patch->>'p_amount_paid', '')::numeric, 0);
    if v_new_amount < 0 then
      raise exception 'amount paid cannot be negative' using errcode = 'P0001';
    end if;
  else
    v_new_amount := v_row.amount_paid;
  end if;

  if v_patch ? 'p_status' then
    v_new_status := initcap(lower(btrim(coalesce(v_patch->>'p_status', ''))));
    if v_new_status not in ('Booked', 'Completed', 'Cancelled') then
      raise exception 'Invalid status. Expected Booked, Completed or Cancelled.' using errcode = 'P0001';
    end if;
  else
    v_new_status := v_row.status;
  end if;

  if v_patch ? 'p_duration' then
    v_duration := nullif(v_patch->>'p_duration', '')::integer;
  end if;

  -- Only validate the slot when the booking actually moves/reopens; a price
  -- edit on an already-booked appointment must not fail on its own slot.
  if v_new_status = 'Booked' and (
       v_new_date <> v_row.appointment_date
       or v_new_time <> v_row.appointment_time
       or v_new_doctor is distinct from v_row.doctor_id
       or v_new_service is distinct from v_row.service_requested
       or v_row.status <> 'Booked'
     ) then

    if v_duration is null or v_duration <= 0 then
      select s.duration into v_duration
        from public.services s
       where s.clinic_id = v_clinic
         and (s.id::text = v_new_service or lower(s.name) = lower(coalesce(v_new_service, '')))
       order by case when s.id::text = v_new_service then 0 else 1 end
       limit 1;
    end if;
    v_duration := coalesce(nullif(v_duration, 0), 30);

    select c.business_hours_open, c.business_hours_close
      into v_clinic_open, v_clinic_close
      from public.clinics c where c.id = v_clinic;

    if v_new_doctor is not null then
      select d.name, coalesce(d.working_hours, '{}'::jsonb)
        into v_doctor_name, v_wh
        from public.doctors d
       where d.clinic_id = v_clinic and d.id = v_new_doctor;
      if not found then
        v_wh := '{}'::jsonb;
      end if;
    end if;

    v_open := coalesce(nullif(v_wh->>'open', ''), nullif(v_clinic_open, ''), '08:00');
    v_close := coalesce(nullif(v_wh->>'close', ''), nullif(v_clinic_close, ''), '18:00');
    v_days_off := coalesce(v_wh->'daysOff', '[]'::jsonb);
    v_dow := extract(dow from v_new_date)::integer;

    if jsonb_typeof(v_days_off) = 'array'
       and (v_days_off @> to_jsonb(v_dow) or v_days_off ? v_dow::text) then
      raise exception 'SLOT_UNAVAILABLE:%:%', coalesce(v_doctor_name, 'Unknown'), to_char(v_new_time, 'HH24:MI')
        using errcode = 'P0001';
    end if;

    v_start := extract(hour from v_new_time)::integer * 60 + extract(minute from v_new_time)::integer;
    if v_start < (split_part(v_open, ':', 1)::integer * 60 + split_part(v_open, ':', 2)::integer)
       or v_start + v_duration > (split_part(v_close, ':', 1)::integer * 60 + split_part(v_close, ':', 2)::integer) then
      raise exception 'SLOT_UNAVAILABLE:%:%', coalesce(v_doctor_name, 'Unknown'), to_char(v_new_time, 'HH24:MI')
        using errcode = 'P0001';
    end if;

    -- Duration-aware overlap check against other Booked appointments,
    -- always excluding this row. LEFT JOIN so a deleted patient cannot hide
    -- an existing booking.
    select coalesce(p2.name, 'Unknown') into v_conflict_name
      from public.appointments a
      left join public.patients p2 on p2.id = a.patient_id
     where a.clinic_id = v_clinic
       and a.id <> v_row.id
       and a.doctor_id = v_new_doctor
       and a.appointment_date = v_new_date
       and a.status = 'Booked'
       and v_start < (
             extract(hour from a.appointment_time)::integer * 60
             + extract(minute from a.appointment_time)::integer
             + coalesce((
                 select s.duration from public.services s
                  where s.clinic_id = a.clinic_id
                    and (s.id::text = a.service_requested or lower(s.name) = lower(coalesce(a.service_requested, '')))
                  order by case when s.id::text = a.service_requested then 0 else 1 end
                  limit 1
               ), 30)
           )
       and (
             extract(hour from a.appointment_time)::integer * 60
             + extract(minute from a.appointment_time)::integer
           ) < v_start + v_duration
     limit 1;

    if found then
      raise exception 'SLOT_UNAVAILABLE:%:%', v_conflict_name, to_char(v_new_time, 'HH24:MI')
        using errcode = 'P0001';
    end if;
  end if;

  begin
    update public.appointments
       set appointment_date = v_new_date,
           appointment_time = v_new_time,
           doctor_id = v_new_doctor,
           patient_id = v_new_patient,
           service_requested = v_new_service,
           price = v_new_price,
           amount_paid = v_new_amount,
           status = v_new_status,
           completed_at = case when v_new_status = 'Completed' then coalesce(completed_at, now()) else completed_at end,
           canceled_at = case when v_new_status = 'Cancelled' then coalesce(canceled_at, now()) else canceled_at end
     where id = v_row.id
       and clinic_id = v_clinic
    returning * into v_row;
  exception when unique_violation then
    raise exception 'SLOT_UNAVAILABLE:%:%', coalesce(v_doctor_name, 'Unknown'), to_char(v_new_time, 'HH24:MI')
      using errcode = 'P0001';
  end;

  return v_row;
end;
$$;

create or replace function public.find_or_create_patient(
  p_name text,
  p_phone text
)
returns public.patients
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_phone text := btrim(coalesce(p_phone, ''));
  v_name text := btrim(coalesce(p_name, ''));
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
  v_row public.patients;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_clinic::text || ':' || v_phone, 0));

  if v_digits <> '' then
    select * into v_row
      from public.patients
     where clinic_id = v_clinic
       and phone_number ilike '%' || v_digits || '%'
     order by created_at asc, id asc
     limit 1;
    if found and regexp_replace(coalesce(v_row.phone_number, ''), '[^0-9+]', '', 'g') = v_digits then
      return v_row;
    end if;
  end if;

  if v_name <> '' then
    select * into v_row
      from public.patients
     where clinic_id = v_clinic and name_search = public.fold_search(v_name)
     order by created_at asc, id asc
     limit 1;
    if found then
      return v_row;
    end if;
  end if;

  insert into public.patients (clinic_id, name, phone_number)
  values (v_clinic, coalesce(nullif(v_name, ''), 'Unknown'), v_phone)
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.record_payment(
  p_owner_type text,
  p_owner_id uuid,
  p_appointment_id uuid,
  p_amount numeric,
  p_method text,
  p_note text,
  p_paid_at timestamptz
)
returns public.payments
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_patient uuid;
  v_max numeric := 0;
  v_paid numeric := 0;
  v_method text := lower(btrim(coalesce(p_method, 'cash')));
  v_row public.payments;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_owner_type not in ('appointment', 'treatment_plan') then
    raise exception 'owner_type must be appointment or treatment_plan' using errcode = 'P0001';
  end if;
  if p_owner_id is null then
    raise exception 'owner_id is required' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be a positive number' using errcode = 'P0001';
  end if;
  if p_amount < 0.01 then
    raise exception 'amount is too small (minimum 0.01)' using errcode = 'P0001';
  end if;
  if v_method not in ('cash', 'card', 'transfer') then
    v_method := 'cash';
  end if;

  if p_owner_type = 'appointment' then
    select a.patient_id, a.price into v_patient, v_max
      from public.appointments a
     where a.id = p_owner_id and a.clinic_id = v_clinic;
    if not found then
      raise exception 'Owner record not found' using errcode = 'P0001';
    end if;
  else
    select tp.patient_id,
           coalesce((select sum(i.subtotal) from public.treatment_plan_items i
                      where i.plan_id = tp.id and i.clinic_id = tp.clinic_id), 0)
      into v_patient, v_max
      from public.treatment_plans tp
     where tp.id = p_owner_id and tp.clinic_id = v_clinic;
    if not found then
      raise exception 'Owner record not found' using errcode = 'P0001';
    end if;
  end if;

  select coalesce(sum(p.amount), 0) into v_paid
    from public.payments p
   where p.clinic_id = v_clinic
     and p.owner_type = p_owner_type
     and p.owner_id = p_owner_id
     and p.voided_at is null;

  if v_paid + p_amount > coalesce(v_max, 0) then
    raise exception 'Payment exceeds the outstanding balance' using errcode = 'P0001';
  end if;

  insert into public.payments (
    clinic_id, patient_id, owner_type, owner_id, appointment_id,
    amount, method, note, paid_at, created_by
  ) values (
    v_clinic, v_patient, p_owner_type, p_owner_id, p_appointment_id,
    p_amount, v_method, coalesce(p_note, ''), coalesce(p_paid_at, now()), auth.uid()
  )
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.update_payment(
  p_payment_id uuid,
  p_amount numeric default null,
  p_method text default null,
  p_note text default null,
  p_paid_at timestamptz default null
)
returns public.payments
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_cur public.payments;
  v_max numeric := 0;
  v_paid numeric := 0;
  v_row public.payments;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_cur from public.payments
   where id = p_payment_id and clinic_id = v_clinic;
  if not found then
    raise exception 'Payment not found' using errcode = 'P0001';
  end if;

  if p_amount is not null then
    if p_amount <= 0 then
      raise exception 'amount must be a positive number' using errcode = 'P0001';
    end if;
    if p_amount < 0.01 then
      raise exception 'amount is too small (minimum 0.01)' using errcode = 'P0001';
    end if;
    if v_cur.owner_type = 'appointment' then
      select price into v_max from public.appointments
       where id = v_cur.owner_id and clinic_id = v_clinic;
    else
      select coalesce(sum(i.subtotal), 0) into v_max
        from public.treatment_plan_items i
       where i.plan_id = v_cur.owner_id and i.clinic_id = v_clinic;
    end if;
    select coalesce(sum(p.amount), 0) into v_paid
      from public.payments p
     where p.clinic_id = v_clinic
       and p.owner_type = v_cur.owner_type
       and p.owner_id = v_cur.owner_id
       and p.voided_at is null;
    if (v_paid - v_cur.amount) + p_amount > coalesce(v_max, 0) then
      raise exception 'Payment exceeds the outstanding balance' using errcode = 'P0001';
    end if;
  end if;

  if p_method is not null and p_method not in ('cash', 'card', 'transfer') then
    raise exception 'Invalid payment method' using errcode = 'P0001';
  end if;

  update public.payments
     set amount = coalesce(p_amount, amount),
         method = coalesce(p_method, method),
         note = coalesce(p_note, note),
         paid_at = coalesce(p_paid_at, paid_at)
   where id = p_payment_id and clinic_id = v_clinic
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.void_payment(p_payment_id uuid)
returns public.payments
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_row public.payments;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  update public.payments
     set voided_at = coalesce(voided_at, now())
   where id = p_payment_id and clinic_id = v_clinic
  returning * into v_row;
  if v_row.id is null then
    raise exception 'Payment not found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

create or replace function public.create_plan_with_items(
  p_patient_id uuid,
  p_doctor_id uuid,
  p_diagnosis text,
  p_procedures text,
  p_status text,
  p_notes text,
  p_items jsonb
)
returns public.treatment_plans
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_status text;
  v_plan public.treatment_plans;
  v_item jsonb;
  v_desc text;
  v_price numeric;
  v_idx integer := 0;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_patient_id is null then
    raise exception 'patient_id is required' using errcode = 'P0001';
  end if;

  perform 1 from public.patients
   where id = p_patient_id and clinic_id = v_clinic;
  if not found then
    raise exception 'Patient not found' using errcode = 'P0001';
  end if;

  v_status := case
    when p_status in ('Planned', 'Draft', 'Approved') then 'In Progress'
    when p_status = 'Canceled' then 'Cancelled'
    when p_status in ('In Progress', 'Completed', 'Cancelled') then p_status
    else null
  end;
  if v_status is null then
    raise exception 'Invalid plan status' using errcode = 'P0001';
  end if;

  insert into public.treatment_plans (
    clinic_id, patient_id, doctor_id, diagnosis, procedures, status, notes, status_time
  ) values (
    v_clinic, p_patient_id, p_doctor_id, coalesce(p_diagnosis, ''),
    coalesce(p_procedures, ''), v_status, coalesce(p_notes, ''), now()
  )
  returning * into v_plan;

  for v_item in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_desc := btrim(coalesce(v_item->>'description', ''));
    continue when v_desc = '';
    v_price := coalesce(nullif(v_item->>'unit_price', '')::numeric, 0);
    if v_price < 0 then
      v_price := 0;
    end if;

    insert into public.treatment_plan_items (
      clinic_id, plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order
    ) values (
      v_clinic, v_plan.id, v_desc, 1, v_price, 0, v_price, v_idx
    );
    v_idx := v_idx + 1;
  end loop;

  insert into public.treatment_plan_status_history (
    clinic_id, plan_id, from_status, to_status, changed_by, note
  ) values (
    v_clinic, v_plan.id, null, v_status, auth.uid(), 'Plan created'
  );

  return v_plan;
end;
$$;

create or replace function public.update_plan(
  p_plan_id uuid,
  p_diagnosis text default null,
  p_procedures text default null,
  p_notes text default null,
  p_doctor_id uuid default null,
  p_status text default null,
  p_note text default ''
)
returns public.treatment_plans
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_cur public.treatment_plans;
  v_next text;
  v_status_changed boolean := false;
  v_row public.treatment_plans;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_cur from public.treatment_plans
   where id = p_plan_id and clinic_id = v_clinic;
  if not found then
    raise exception 'Plan not found' using errcode = 'P0001';
  end if;

  if p_status is not null then
    v_next := case
      when p_status in ('Planned', 'Draft', 'Approved') then 'In Progress'
      when p_status = 'Canceled' then 'Cancelled'
      when p_status in ('In Progress', 'Completed', 'Cancelled') then p_status
      else null
    end;
    if v_next is null then
      raise exception 'Invalid plan status' using errcode = 'P0001';
    end if;
    if v_next <> v_cur.status then
      if v_cur.status = 'In Progress' and v_next not in ('Completed', 'Cancelled') then
        raise exception 'Cannot move plan from % to %', v_cur.status, v_next using errcode = 'P0001';
      elsif v_cur.status = 'Cancelled' and v_next <> 'In Progress' then
        raise exception 'Cannot move plan from % to %', v_cur.status, v_next using errcode = 'P0001';
      elsif v_cur.status = 'Completed' then
        raise exception 'Cannot move plan from % to %', v_cur.status, v_next using errcode = 'P0001';
      end if;
      v_status_changed := true;
    end if;
  end if;

  update public.treatment_plans
     set diagnosis = coalesce(p_diagnosis, diagnosis),
         procedures = coalesce(p_procedures, procedures),
         notes = coalesce(p_notes, notes),
         doctor_id = p_doctor_id,
         status = coalesce(v_next, status),
         status_time = case when v_status_changed then now() else status_time end,
         updated_at = now()
   where id = p_plan_id and clinic_id = v_clinic
  returning * into v_row;

  if v_status_changed then
    insert into public.treatment_plan_status_history (
      clinic_id, plan_id, from_status, to_status, changed_by, note
    ) values (
      v_clinic, p_plan_id, v_cur.status, v_row.status, auth.uid(), coalesce(p_note, '')
    );
  end if;

  return v_row;
end;
$$;

-- Clinic-wide plan list with totals (mirrors the offline GET /plans SQL).
-- The search filter runs in SQL so it applies BEFORE the 300-row cap.
create or replace function public.list_clinic_plans(
  p_status text default null,
  p_doctor_id uuid default null,
  p_q text default null
)
returns setof jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select to_jsonb(p) || jsonb_build_object(
           'patient_name', pt.name,
           'patient_phone', pt.phone_number,
           'doctor_name', d.name,
           'total', tot.total,
           'paid', tot.paid,
           'remaining', tot.total - tot.paid
         )
    from public.treatment_plans p
    left join public.patients pt
      on pt.id = p.patient_id and pt.clinic_id = p.clinic_id
    left join public.doctors d
      on d.id = p.doctor_id and d.clinic_id = p.clinic_id
    cross join lateral (
      select
        coalesce((
          select sum(i.subtotal) from public.treatment_plan_items i
           where i.plan_id = p.id and i.clinic_id = p.clinic_id
        ), 0) as total,
        coalesce((
          select sum(pm.amount) from public.payments pm
           where pm.clinic_id = p.clinic_id
             and pm.owner_type = 'treatment_plan'
             and pm.owner_id = p.id
             and pm.voided_at is null
        ), 0) as paid
    ) tot
   where p.clinic_id = public.current_clinic_id()
     and (nullif(btrim(coalesce(p_status, '')), '') is null or p.status = p_status)
     and (p_doctor_id is null or p.doctor_id = p_doctor_id)
     and (
       nullif(btrim(coalesce(p_q, '')), '') is null
       or pt.name_search like '%' || public.fold_search(p_q) || '%'
       or p.diagnosis ilike '%' || p_q || '%'
     )
   order by p.created_at desc
   limit 300;
$$;

create or replace function public.log_inventory_transaction(
  p_item_id uuid,
  p_change_type text,
  p_quantity_change numeric,
  p_note text default null
)
returns public.inventory_transactions
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_type text := lower(btrim(coalesce(p_change_type, '')));
  v_item public.inventory_items;
  v_row public.inventory_transactions;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_item_id is null then
    raise exception 'item_id is required' using errcode = 'P0001';
  end if;
  if v_type not in ('restock', 'usage', 'adjustment', 'waste') then
    raise exception 'Invalid change_type "%". Use restock, usage, adjustment, waste.', v_type
      using errcode = 'P0001';
  end if;
  if p_quantity_change is null or p_quantity_change = 0 then
    raise exception 'quantity_change must be a non-zero number' using errcode = 'P0001';
  end if;

  select * into v_item from public.inventory_items
   where id = p_item_id and clinic_id = v_clinic;
  if not found then
    raise exception 'Item not found' using errcode = 'P0001';
  end if;

  if v_type = 'restock' and p_quantity_change <= 0 then
    raise exception 'restock requires a positive quantity_change' using errcode = 'P0001';
  end if;
  if v_type in ('usage', 'waste') and p_quantity_change >= 0 then
    raise exception 'usage/waste requires a negative quantity_change' using errcode = 'P0001';
  end if;
  if v_type in ('usage', 'waste') and abs(p_quantity_change) > v_item.quantity_on_hand then
    raise exception 'Insufficient stock for "%": only % in stock', v_item.name, v_item.quantity_on_hand
      using errcode = 'P0001';
  end if;

  insert into public.inventory_transactions (
    clinic_id, item_id, change_type, quantity_change, note
  ) values (
    v_clinic, p_item_id, v_type, p_quantity_change, nullif(btrim(coalesce(p_note, '')), '')
  )
  returning * into v_row;

  return v_row;
end;
$$;

-- Auto-complete uses the caller's LOCAL date/time (same doctrine as the local
-- server; the DB's now() is UTC and drifts around local midnight).
create or replace function public.complete_overdue_appointments(
  p_today date,
  p_now time
)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_count integer := 0;
begin
  if v_clinic is null then
    return 0;
  end if;
  update public.appointments
     set status = 'Completed',
         completed_at = coalesce(completed_at, now())
   where clinic_id = v_clinic
     and status = 'Booked'
     and (
       appointment_date < p_today
       or (appointment_date = p_today and appointment_time <= p_now)
     );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ── 8. License RPCs ─────────────────────────────────────────────────────────

create or replace function public.activate_license(
  p_key_hash text,
  p_device_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_license public.licenses%rowtype;
  v_key_hash text := lower(btrim(coalesce(p_key_hash, '')));
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_status text;
  v_allowed integer;
  v_used integer;
begin
  if v_key_hash = '' then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;
  if v_fingerprint = '' or length(v_fingerprint) < 16 then
    return jsonb_build_object('success', false, 'error', 'invalid_fingerprint');
  end if;

  select * into v_license
    from public.licenses
   where lower(btrim(key_hash)) = v_key_hash
   limit 1
   for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;
  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status, '')));
  if v_status = 'revoked' then
    return jsonb_build_object('success', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('success', false, 'error', 'disabled');
  elsif v_status = 'expired' then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  if exists (
    select 1 from public.license_activations a
     where a.license_id = v_license.id and a.fingerprint = v_fingerprint
  ) then
    update public.licenses set device_fingerprint = v_fingerprint where id = v_license.id;
    return jsonb_build_object(
      'success', true,
      'license_id', v_license.id,
      'expires_at', v_license.expires_at,
      'plan', v_license.plan,
      'reactivated', true
    );
  end if;

  v_allowed := greatest(coalesce(v_license.activations_allowed, 1), 1);
  select count(*)::integer into v_used
    from public.license_activations a where a.license_id = v_license.id;

  if v_used >= v_allowed then
    return jsonb_build_object('success', false, 'error', 'activation_limit_reached');
  end if;

  insert into public.license_activations (license_id, fingerprint)
  values (v_license.id, v_fingerprint);

  update public.licenses
     set device_fingerprint = v_fingerprint,
         activations_used = v_used + 1,
         activated_at = coalesce(activated_at, now())
   where id = v_license.id;

  return jsonb_build_object(
    'success', true,
    'license_id', v_license.id,
    'expires_at', v_license.expires_at,
    'plan', v_license.plan,
    'reactivated', false
  );
end;
$$;

create or replace function public.check_license_status(
  p_license_id uuid,
  p_device_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_license public.licenses%rowtype;
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_status text;
begin
  if p_license_id is null or v_fingerprint = '' then
    return jsonb_build_object('valid', false, 'error', 'not_found');
  end if;

  select * into v_license from public.licenses where id = p_license_id;
  if not found then
    return jsonb_build_object('valid', false, 'error', 'not_found');
  end if;
  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status, '')));
  if v_status = 'revoked' then
    return jsonb_build_object('valid', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('valid', false, 'error', 'disabled');
  elsif v_status = 'expired' then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;

  if not exists (
    select 1 from public.license_activations a
     where a.license_id = v_license.id and a.fingerprint = v_fingerprint
  ) then
    return jsonb_build_object('valid', false, 'error', 'not_activated');
  end if;

  return jsonb_build_object('valid', true, 'expires_at', v_license.expires_at);
end;
$$;

create or replace function public.link_license_to_clinic(
  p_license_id uuid,
  p_clinic_name text,
  p_owner_name text,
  p_device_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_license public.licenses%rowtype;
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_name text := btrim(coalesce(p_clinic_name, ''));
  v_owner text := nullif(btrim(coalesce(p_owner_name, '')), '');
  v_clinic public.clinics;
  v_status text;
begin
  if p_license_id is null or v_name = '' then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;

  select * into v_license from public.licenses where id = p_license_id;
  if not found then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;
  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status, '')));
  if v_status = 'revoked' then
    return jsonb_build_object('success', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('success', false, 'error', 'disabled');
  end if;

  if not exists (
    select 1 from public.license_activations a
     where a.license_id = p_license_id and a.fingerprint = v_fingerprint
  ) then
    return jsonb_build_object('success', false, 'error', 'not_activated');
  end if;

  select * into v_clinic from public.clinics where license_id = p_license_id;
  if found then
    update public.clinics
       set name = v_name,
           owner_name = coalesce(v_owner, owner_name),
           plan = v_license.plan,
           is_active = true
     where id = v_clinic.id
    returning * into v_clinic;
  else
    insert into public.clinics (name, owner_name, plan, license_id, is_active)
    values (v_name, v_owner, v_license.plan, p_license_id, true)
    returning * into v_clinic;
  end if;

  return jsonb_build_object(
    'success', true,
    'clinic_id', v_clinic.id,
    'plan', v_clinic.plan,
    'clinic', to_jsonb(v_clinic)
  );
end;
$$;

-- Creates/updates the synthetic Supabase Auth user for a license, binds it to
-- the clinic, and returns the clinic row. The client immediately calls
-- supabase.auth.signInWithPassword({ email: 'license-<id>@sana.local', password: secret }).
create or replace function public.provision_license_account(
  p_license_id uuid,
  p_device_fingerprint text,
  p_secret text,
  p_clinic_name text,
  p_owner_name text,
  p_plan text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, auth, pg_temp
as $$
declare
  v_license public.licenses%rowtype;
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_secret text := coalesce(p_secret, '');
  v_email text;
  v_user_id uuid;
  v_clinic public.clinics;
  v_name text := btrim(coalesce(p_clinic_name, ''));
  v_owner text := nullif(btrim(coalesce(p_owner_name, '')), '');
  v_plan text;
  v_status text;
begin
  if p_license_id is null then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;
  if length(v_secret) < 16 then
    return jsonb_build_object('success', false, 'error', 'invalid_fingerprint');
  end if;

  select * into v_license from public.licenses where id = p_license_id;
  if not found then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;
  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status, '')));
  if v_status = 'revoked' then
    return jsonb_build_object('success', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('success', false, 'error', 'disabled');
  end if;

  if not exists (
    select 1 from public.license_activations a
     where a.license_id = p_license_id and a.fingerprint = v_fingerprint
  ) then
    return jsonb_build_object('success', false, 'error', 'not_activated');
  end if;

  v_email := 'license-' || lower(p_license_id::text) || '@sana.local';
  v_user_id := v_license.auth_user_id;

  if v_user_id is null then
    select id into v_user_id from auth.users where lower(email) = v_email and deleted_at is null limit 1;
  end if;
  if v_user_id is null then
    v_user_id := gen_random_uuid();
  end if;

  if exists (select 1 from auth.users where id = v_user_id) then
    update auth.users
       set email = v_email,
           encrypted_password = crypt(v_secret, gen_salt('bf')),
           email_confirmed_at = coalesce(email_confirmed_at, now()),
           updated_at = now(),
           raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
             || jsonb_build_object('owner_name', coalesce(v_owner, '')),
           is_anonymous = false,
           deleted_at = null,
           banned_until = null
     where id = v_user_id;
  else
    insert into auth.users (
      id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      is_sso_user, is_anonymous
    ) values (
      v_user_id, 'authenticated', 'authenticated', v_email,
      crypt(v_secret, gen_salt('bf')), now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
      jsonb_build_object('owner_name', coalesce(v_owner, '')),
      now(), now(), false, false
    );
  end if;

  if not exists (
    select 1 from auth.identities
     where user_id = v_user_id and provider = 'email'
  ) then
    -- auth.identities.id changed from text to uuid across Supabase releases.
    -- Pick the matching literal type so the insert works on either schema.
    if (
      select c.data_type
        from information_schema.columns c
       where c.table_schema = 'auth'
         and c.table_name = 'identities'
         and c.column_name = 'id'
    ) = 'uuid' then
      insert into auth.identities (
        id, user_id, identity_data, provider, provider_id,
        last_sign_in_at, created_at, updated_at
      ) values (
        v_user_id, v_user_id,
        jsonb_build_object('sub', v_user_id::text, 'email', v_email, 'email_verified', true),
        'email', v_user_id::text, now(), now(), now()
      );
    else
      insert into auth.identities (
        id, user_id, identity_data, provider, provider_id,
        last_sign_in_at, created_at, updated_at
      ) values (
        v_user_id::text, v_user_id,
        jsonb_build_object('sub', v_user_id::text, 'email', v_email, 'email_verified', true),
        'email', v_user_id::text, now(), now(), now()
      );
    end if;
  end if;

  v_plan := case when p_plan = 'premium' then 'premium' else v_license.plan end;
  if v_plan not in ('basic', 'premium') then
    v_plan := 'basic';
  end if;

  select * into v_clinic from public.clinics where license_id = p_license_id;
  if found then
    update public.clinics
       set user_id = v_user_id,
           name = coalesce(nullif(v_name, ''), name),
           owner_name = coalesce(v_owner, owner_name),
           plan = v_plan,
           is_active = true
     where id = v_clinic.id
    returning * into v_clinic;
  else
    insert into public.clinics (user_id, name, owner_name, plan, license_id, is_active)
    values (v_user_id, coalesce(nullif(v_name, ''), 'Clinic'), v_owner, v_plan, p_license_id, true)
    returning * into v_clinic;
  end if;

  insert into public.clinic_members (clinic_id, user_id, role, full_name, is_active)
  values (v_clinic.id, v_user_id, 'owner', v_owner, true)
  on conflict (clinic_id, user_id) do update
    set role = 'owner',
        full_name = coalesce(excluded.full_name, public.clinic_members.full_name),
        is_active = true;

  update public.licenses
     set auth_user_id = v_user_id,
         device_fingerprint = v_fingerprint,
         activated_at = coalesce(activated_at, now())
   where id = p_license_id;

  return jsonb_build_object(
    'success', true,
    'email', v_email,
    'clinic_id', v_clinic.id,
    'clinic', to_jsonb(v_clinic)
  );
end;
$$;

-- ── 9. RLS (enabled AND forced everywhere) ──────────────────────────────────

do $$
declare
  t text;
  tenant_tables text[] := array[
    'patients', 'doctors', 'services', 'appointments', 'payments',
    'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
    'patient_notes', 'patient_files', 'inventory_items',
    'inventory_transactions', 'conversations', 'chat_messages'
  ];
begin
  foreach t in array tenant_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('drop policy if exists %I on public.%I', 'tenant_all_' || t, t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (clinic_id = public.current_clinic_id()) with check (clinic_id = public.current_clinic_id())',
      'tenant_all_' || t, t
    );
  end loop;
end $$;

alter table public.clinics enable row level security;
alter table public.clinics force row level security;
drop policy if exists clinics_select on public.clinics;
create policy clinics_select on public.clinics
  for select to authenticated
  using (id = public.current_clinic_id());
drop policy if exists clinics_update on public.clinics;
create policy clinics_update on public.clinics
  for update to authenticated
  using (id = public.current_clinic_id())
  with check (id = public.current_clinic_id());

alter table public.clinic_members enable row level security;
alter table public.clinic_members force row level security;
drop policy if exists clinic_members_select_self on public.clinic_members;
create policy clinic_members_select_self on public.clinic_members
  for select to authenticated
  using (user_id = auth.uid());

alter table public.licenses enable row level security;
alter table public.licenses force row level security;
alter table public.license_activations enable row level security;
alter table public.license_activations force row level security;

-- FORCE ROW LEVEL SECURITY also applies policies to the table owner. The
-- SECURITY DEFINER license RPCs and current_clinic_id() run as the owner
-- (postgres), so they need explicit access to the four tables they touch.
-- Tenant tables are deliberately NOT included here: they stay limited to
-- clinic_id = current_clinic_id() for every role.
drop policy if exists licenses_owner_all on public.licenses;
create policy licenses_owner_all on public.licenses
  for all to postgres using (true) with check (true);

drop policy if exists license_activations_owner_all on public.license_activations;
create policy license_activations_owner_all on public.license_activations
  for all to postgres using (true) with check (true);

drop policy if exists clinics_owner_all on public.clinics;
create policy clinics_owner_all on public.clinics
  for all to postgres using (true) with check (true);

drop policy if exists clinic_members_owner_all on public.clinic_members;
create policy clinic_members_owner_all on public.clinic_members
  for all to postgres using (true) with check (true);

-- ── 10. Grants (RLS remains the gate) ───────────────────────────────────────

revoke all on table public.licenses from anon, authenticated;
revoke all on table public.license_activations from anon, authenticated;
grant select, insert, update, delete on table public.licenses to service_role;
grant select, insert, update, delete on table public.license_activations to service_role;

revoke all on table public.clinics from anon;
revoke all on table public.clinic_members from anon;
grant select, update on table public.clinics to authenticated;
grant select on table public.clinic_members to authenticated;

do $$
declare
  t text;
  tenant_tables text[] := array[
    'patients', 'doctors', 'services', 'appointments', 'payments',
    'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
    'patient_notes', 'patient_files', 'inventory_items',
    'inventory_transactions', 'conversations', 'chat_messages'
  ];
begin
  foreach t in array tenant_tables loop
    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;
end $$;

revoke all on function public.current_clinic_id() from public;
grant execute on function public.current_clinic_id() to anon, authenticated, service_role;
grant execute on function public.fold_search(text) to anon, authenticated, service_role;

revoke all on function public.book_appointment(uuid, date, time, uuid, uuid, text, text, text, numeric, integer) from public;
grant execute on function public.book_appointment(uuid, date, time, uuid, uuid, text, text, text, numeric, integer) to authenticated;

revoke all on function public.update_appointment(uuid, jsonb) from public;
grant execute on function public.update_appointment(uuid, jsonb) to authenticated;

revoke all on function public.find_or_create_patient(text, text) from public;
grant execute on function public.find_or_create_patient(text, text) to authenticated;

revoke all on function public.record_payment(text, uuid, uuid, numeric, text, text, timestamptz) from public;
grant execute on function public.record_payment(text, uuid, uuid, numeric, text, text, timestamptz) to authenticated;
revoke all on function public.update_payment(uuid, numeric, text, text, timestamptz) from public;
grant execute on function public.update_payment(uuid, numeric, text, text, timestamptz) to authenticated;
revoke all on function public.void_payment(uuid) from public;
grant execute on function public.void_payment(uuid) to authenticated;

revoke all on function public.create_plan_with_items(uuid, uuid, text, text, text, text, jsonb) from public;
grant execute on function public.create_plan_with_items(uuid, uuid, text, text, text, text, jsonb) to authenticated;
revoke all on function public.update_plan(uuid, text, text, text, uuid, text, text) from public;
grant execute on function public.update_plan(uuid, text, text, text, uuid, text, text) to authenticated;

revoke all on function public.list_clinic_plans(text, uuid, text) from public;
grant execute on function public.list_clinic_plans(text, uuid, text) to authenticated;

revoke all on function public.log_inventory_transaction(uuid, text, numeric, text) from public;
grant execute on function public.log_inventory_transaction(uuid, text, numeric, text) to authenticated;

revoke all on function public.complete_overdue_appointments(date, time) from public;
grant execute on function public.complete_overdue_appointments(date, time) to authenticated;

revoke all on function public.activate_license(text, text) from public;
grant execute on function public.activate_license(text, text) to anon, authenticated, service_role;
revoke all on function public.check_license_status(uuid, text) from public;
grant execute on function public.check_license_status(uuid, text) to anon, authenticated, service_role;
revoke all on function public.link_license_to_clinic(uuid, text, text, text) from public;
grant execute on function public.link_license_to_clinic(uuid, text, text, text) to anon, authenticated, service_role;
revoke all on function public.provision_license_account(uuid, text, text, text, text, text) from public;
grant execute on function public.provision_license_account(uuid, text, text, text, text, text) to anon, authenticated, service_role;

-- ── 11. Private Storage bucket for patient files ────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'patient-files', 'patient-files', false, 20971520,
  array['application/pdf', 'image/png', 'image/jpeg', 'image/svg+xml']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists patient_files_select on storage.objects;
create policy patient_files_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
  );

drop policy if exists patient_files_insert on storage.objects;
create policy patient_files_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
  );

drop policy if exists patient_files_update on storage.objects;
create policy patient_files_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
  )
  with check (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
  );

drop policy if exists patient_files_delete on storage.objects;
create policy patient_files_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
  );

commit;

-- =============================================================================
-- License key seeding (run separately, never committed with real keys):
--
--   insert into public.licenses (key_hash, plan, status, expires_at, activations_allowed)
--   values (
--     encode(digest('YOUR-LICENSE-KEY', 'sha256'), 'hex'),
--     'premium',
--     'active',
--     now() + interval '1 year',
--     2
--   );
--
-- The client hashes only the trimmed key, so keep the plaintext exactly as
-- issued when generating the hash.
-- =============================================================================
