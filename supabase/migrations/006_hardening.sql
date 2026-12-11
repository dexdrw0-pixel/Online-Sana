-- =============================================================================
-- Sana Cloud — 006_hardening.sql
--
-- Apply AFTER 001_init.sql, 002_accounts.sql, 003_drop_chat_tables.sql,
-- 004_clinic_activation.sql and 005_phone_plans.sql.
--
-- This file is intentionally re-runnable. It never rewrites history in 001–005;
-- it re-asserts the intended final state so that an accidental re-run of 001
-- cannot silently downgrade security.
--
-- What this migration does
--   1. Clinics are born inactive. Existing clinics are deactivated ONLY when
--      their owner profile is still 'pending' and no active owner exists.
--   2. Revokes EXECUTE from anon / authenticated / PUBLIC on these legacy
--      license RPCs (and any other public SECURITY DEFINER function whose name
--      contains "license"):
--        public.activate_license(text, text)
--        public.check_license_status(uuid, text)
--        public.link_license_to_clinic(uuid, text, text, text)
--        public.provision_license_account(uuid, text, text, text, text, text)
--   3. Drops the chat tables if an old 001 re-run recreated them.
--   4. Makes money writes RPC-only and adds database-level amount/owner guards.
--   5. Re-asserts the final RLS, Storage and grant state at the END of the file.
--
-- Preflight (read-only): supabase/scripts/check_clinics_before_006.sql
-- Post-check (read-only): supabase/scripts/verify_live_state.sql
-- =============================================================================

begin;

-- ── 1. Fail-closed clinic approval ───────────────────────────────────────────

do $$
begin
  if to_regclass('public.clinics') is null then
    raise exception '006: public.clinics is missing — apply 001–005 first';
  end if;

  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'clinics'
       and column_name = 'is_active'
  ) then
    raise exception '006: clinics.is_active is missing — apply 001–005 first';
  end if;

  -- 001 created this column with default true. 004 used ADD COLUMN IF NOT
  -- EXISTS, which was a no-op on a fresh install. Set the default explicitly.
  alter table public.clinics alter column is_active set default false;
end $$;

-- Do NOT deactivate approved clinics. Only a clinic whose owner profile is
-- still pending and which has no active owner profile is locked back down.
-- Signups created by 002/005 never set is_active, so they pick up the new
-- default false and their profile starts 'pending' — both gates deny tenant
-- access until an administrator activates them.
update public.clinics c
   set is_active = false
 where c.is_active is true
   and exists (
     select 1
       from public.profiles p
      where p.clinic_id = c.id
        and p.status = 'pending'
        and (p.id = c.user_id or p.role = 'owner')
   )
   and not exists (
     select 1
       from public.profiles p
      where p.clinic_id = c.id
        and p.status = 'active'
        and (p.id = c.user_id or p.role = 'owner')
   );

-- ── 2. Retire the legacy license attack surface ─────────────────────────────

do $$
declare
  sig  text;
  known text[] := array[
    'public.activate_license(text, text)',
    'public.check_license_status(uuid, text)',
    'public.link_license_to_clinic(uuid, text, text, text)',
    'public.provision_license_account(uuid, text, text, text, text, text)'
  ];
  r record;
begin
  -- Explicitly revoke each known RPC. Skipping absent signatures keeps this
  -- migration idempotent across different hosted-project histories.
  foreach sig in array known loop
    if to_regprocedure(sig) is not null then
      execute format('revoke execute on function %s from public', sig);
      execute format('revoke execute on function %s from anon', sig);
      execute format('revoke execute on function %s from authenticated', sig);
      raise notice '006: revoked legacy license RPC %', sig;
    else
      raise notice '006: legacy license RPC % not present, skipped', sig;
    end if;
  end loop;

  -- Catch any older hosted-project license function (00008) that has a
  -- different signature. service_role privileges are deliberately untouched.
  for r in
    select p.oid::regprocedure as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
       and p.proname ~* 'license'
     order by p.proname, p.oid::regprocedure::text
  loop
    execute format('revoke execute on function %s from public', r.signature);
    execute format('revoke execute on function %s from anon', r.signature);
    execute format('revoke execute on function %s from authenticated', r.signature);
    raise notice '006: revoked additional license RPC %', r.signature;
  end loop;
end $$;

-- ── 3. Chat tables must be absent ───────────────────────────────────────────

-- 001 recreates these with CREATE TABLE IF NOT EXISTS if it is re-run.
drop table if exists public.chat_messages cascade;
drop table if exists public.conversations cascade;

-- ── 4. Money integrity ───────────────────────────────────────────────────────

-- payments.owner_id is POLYMORPHIC: it points to appointments.id when
-- owner_type='appointment' and to treatment_plans.id when
-- owner_type='treatment_plan'. A single foreign key would reject half of all
-- legitimate payments, so referential integrity is enforced by a trigger
-- instead (the same trigger also enforces amount bounds).

create or replace function public.enforce_appointment_paid_bounds()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.amount_paid is null or new.amount_paid < 0 then
    raise exception 'amount_paid cannot be negative' using errcode = '23514';
  end if;
  if new.amount_paid > coalesce(new.price, 0) then
    raise exception 'amount_paid cannot exceed the appointment total'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_appointment_paid_bounds on public.appointments;
create trigger trg_enforce_appointment_paid_bounds
  before insert or update of amount_paid, price on public.appointments
  for each row execute function public.enforce_appointment_paid_bounds();

create or replace function public.enforce_payment_amount_bounds()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_total numeric := 0;
  v_other numeric := 0;
begin
  if new.amount is null or new.amount < 0 then
    raise exception 'payment amount cannot be negative' using errcode = '23514';
  end if;

  if new.owner_type = 'appointment' then
    select price into v_total
      from public.appointments
     where id = new.owner_id and clinic_id = new.clinic_id;
    if not found then
      raise exception 'Owner record not found' using errcode = '23503';
    end if;
  elsif new.owner_type = 'treatment_plan' then
    select coalesce(sum(i.subtotal), 0) into v_total
      from public.treatment_plan_items i
     where i.plan_id = new.owner_id and i.clinic_id = new.clinic_id;
    if not found then
      -- SUM over zero rows returns one NULL row here; treat a plan with no
      -- items as a zero total rather than rejecting the payment.
      v_total := 0;
    end if;
  else
    raise exception 'owner_type must be appointment or treatment_plan' using errcode = '23514';
  end if;

  -- Voided rows do not count against the balance.
  if new.voided_at is null then
    select coalesce(sum(p.amount), 0) into v_other
      from public.payments p
     where p.clinic_id = new.clinic_id
       and p.owner_type = new.owner_type
       and p.owner_id = new.owner_id
       and p.voided_at is null
       and p.id is distinct from new.id;

    if v_other + new.amount > coalesce(v_total, 0) then
      raise exception 'Payment exceeds the outstanding balance' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_payment_amount_bounds on public.payments;
create trigger trg_enforce_payment_amount_bounds
  before insert or update on public.payments
  for each row execute function public.enforce_payment_amount_bounds();

-- Direct INSERT/UPDATE/DELETE on payments is revoked below. The existing RPCs
-- become SECURITY DEFINER so they can still maintain the ledger, and they now
-- check the same active-account gate that RLS used to provide for callers.
-- Their body logic is otherwise unchanged from 001.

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
security definer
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
  if not public.is_account_active() then
    raise exception 'Account is not active' using errcode = '42501';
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
security definer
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
  if not public.is_account_active() then
    raise exception 'Account is not active' using errcode = '42501';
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
security definer
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid := public.current_clinic_id();
  v_row public.payments;
begin
  if v_clinic is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not public.is_account_active() then
    raise exception 'Account is not active' using errcode = '42501';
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

-- FINAL GRANTS: client code may only READ payments. All mutations go through
-- record_payment / update_payment / void_payment above.
revoke insert, update, delete on table public.payments from authenticated;
grant select on table public.payments to authenticated;

do $$
declare
  sig text;
  payment_rpcs text[] := array[
    'public.record_payment(text, uuid, uuid, numeric, text, text, timestamptz)',
    'public.update_payment(uuid, numeric, text, text, timestamptz)',
    'public.void_payment(uuid)'
  ];
begin
  foreach sig in array payment_rpcs loop
    execute format('revoke execute on function %s from anon', sig);
    execute format('revoke execute on function %s from public', sig);
    execute format('grant execute on function %s to authenticated', sig);
  end loop;
end $$;

-- ── 5. FINAL POLICY STATE (re-asserted last) ─────────────────────────────────

do $$
declare
  t text;
  tenant_tables text[] := array[
    'patients', 'doctors', 'services', 'appointments', 'payments',
    'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
    'patient_notes', 'patient_files', 'inventory_items',
    'inventory_transactions'
  ];
  rpc_owner_tables text[] := array[
    'appointments', 'treatment_plans', 'treatment_plan_items', 'payments'
  ];
begin
  foreach t in array tenant_tables loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('alter table public.%I force row level security', t);
      execute format('drop policy if exists %I on public.%I', 'tenant_all_' || t, t);
      execute format(
        'create policy %I on public.%I for all to authenticated ' ||
        'using (clinic_id = public.current_clinic_id() and public.is_account_active()) ' ||
        'with check (clinic_id = public.current_clinic_id() and public.is_account_active())',
        'tenant_all_' || t, t
      );
    end if;
  end loop;

  -- The payment RPCs are SECURITY DEFINER. FORCE RLS applies to the owner too,
  -- so give the owner explicit policies on the tables those RPCs touch.
  foreach t in array rpc_owner_tables loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
      execute format(
        'create policy %I on public.%I for all to postgres using (true) with check (true)',
        t || '_owner_all', t
      );
    end if;
  end loop;
end $$;

-- Own-clinic rows stay readable while inactive so the pending screen can show
-- its state (004 final behaviour). Every WRITE is gated by is_account_active().
drop policy if exists clinics_select on public.clinics;
create policy clinics_select on public.clinics
  for select to authenticated
  using (id = public.current_clinic_id());

drop policy if exists clinics_update on public.clinics;
create policy clinics_update on public.clinics
  for update to authenticated
  using (id = public.current_clinic_id() and public.is_account_active())
  with check (id = public.current_clinic_id() and public.is_account_active());

drop policy if exists clinic_members_select_self on public.clinic_members;
create policy clinic_members_select_self on public.clinic_members
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_active());

-- Storage: private bucket, clinic-prefixed paths, active account required.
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
    and public.is_account_active()
  );

drop policy if exists patient_files_insert on storage.objects;
create policy patient_files_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
    and public.is_account_active()
  );

drop policy if exists patient_files_update on storage.objects;
create policy patient_files_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
    and public.is_account_active()
  )
  with check (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
    and public.is_account_active()
  );

drop policy if exists patient_files_delete on storage.objects;
create policy patient_files_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'patient-files'
    and (storage.foldername(name))[1] = public.current_clinic_id()::text
    and public.is_account_active()
  );

commit;

-- Expected final state:
--   clinics.is_active default = false
--   pending-owner-only clinics = inactive
--   anon/authenticated/PUBLIC cannot execute any license RPC
--   conversations + chat_messages do not exist
--   authenticated has SELECT only on payments; payment RPCs are the writers
--   every tenant policy contains both current_clinic_id() and is_account_active()
--   every Storage policy contains the account gate
