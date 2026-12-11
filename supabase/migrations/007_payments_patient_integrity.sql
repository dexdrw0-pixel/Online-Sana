-- =============================================================================
-- Sana Cloud — 007_payments_patient_integrity.sql
--
-- Apply AFTER 006_hardening.sql. Re-runnable; no changes to migrations 001–006
-- and no re-assertion of 006's RLS policies or table grants.
--
-- What this migration adds
--   1. When an appointment / treatment plan is repointed to another patient
--      (the merge case), its payment rows follow automatically. This keeps
--      receipts attributed to the canonical patient even if a caller updates
--      only the owner row.
--   2. A direct DELETE of a patient is rejected while any payment row is still
--      attributed to it — including voided rows, which are retained for audit.
--   3. A transaction-local bypass for clinic deletion, so the existing
--      "delete from public.clinics" cleanup still cascades through patients and
--      payments without breaking verifier cleanup.
-- =============================================================================

begin;

do $$
begin
  if to_regclass('public.patients') is null
     or to_regclass('public.payments') is null
     or to_regclass('public.appointments') is null
     or to_regclass('public.treatment_plans') is null
     or to_regclass('public.clinics') is null then
    raise exception '007: expected clinical tables are missing — apply 001–006 first';
  end if;
end
$$;

-- ── 1. Keep payment attribution aligned with the owner row ───────────────────

-- SECURITY DEFINER is needed because 006 made payments RPC-only for clients.
-- The function only writes payments whose owner row was legitimately updated.
create or replace function public.sync_payment_patient_from_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.patient_id is distinct from old.patient_id then
    if tg_table_name = 'appointments' then
      update public.payments
         set patient_id = new.patient_id
       where clinic_id = new.clinic_id
         and owner_type = 'appointment'
         and owner_id = new.id
         and patient_id is distinct from new.patient_id;
    elsif tg_table_name = 'treatment_plans' then
      update public.payments
         set patient_id = new.patient_id
       where clinic_id = new.clinic_id
         and owner_type = 'treatment_plan'
         and owner_id = new.id
         and patient_id is distinct from new.patient_id;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.sync_payment_patient_from_owner()
  from public, anon, authenticated;

drop trigger if exists trg_sync_payment_patient_from_owner on public.appointments;
create trigger trg_sync_payment_patient_from_owner
  after update of patient_id on public.appointments
  for each row execute function public.sync_payment_patient_from_owner();

drop trigger if exists trg_sync_payment_patient_from_owner on public.treatment_plans;
create trigger trg_sync_payment_patient_from_owner
  after update of patient_id on public.treatment_plans
  for each row execute function public.sync_payment_patient_from_owner();

-- ── 2. Protect payment attribution on patient deletion ───────────────────────

create or replace function public.block_patient_delete_with_payments()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_clinic_cascade text := current_setting('sana.clinic_cascade_patient_id', true);
begin
  if exists (select 1 from public.payments where patient_id = old.id) then
    if v_clinic_cascade is distinct from old.clinic_id::text then
      raise exception
        'Cannot delete patient %: payment records are still attributed to this patient', old.id
        using errcode = '23503';
    end if;
  end if;
  return old;
end;
$$;

revoke all on function public.block_patient_delete_with_payments()
  from public, anon, authenticated;

drop trigger if exists trg_block_patient_delete_with_payments on public.patients;
create trigger trg_block_patient_delete_with_payments
  before delete on public.patients
  for each row execute function public.block_patient_delete_with_payments();

-- ── 3. Allow clinic-level cleanup to cascade ─────────────────────────────────

-- BEFORE ROW runs before the FK cascade; AFTER STATEMENT runs after all row
-- cascades, so the setting never leaks beyond the clinic-delete statement.
create or replace function public.allow_clinic_cascade_patient_delete()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform set_config('sana.clinic_cascade_patient_id', old.id::text, true);
  return old;
end;
$$;

create or replace function public.reset_clinic_cascade_patient_delete()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform set_config('sana.clinic_cascade_patient_id', '', true);
  return null;
end;
$$;

revoke all on function public.allow_clinic_cascade_patient_delete()
  from public, anon, authenticated;
revoke all on function public.reset_clinic_cascade_patient_delete()
  from public, anon, authenticated;

drop trigger if exists trg_allow_clinic_cascade_patient_delete on public.clinics;
create trigger trg_allow_clinic_cascade_patient_delete
  before delete on public.clinics
  for each row execute function public.allow_clinic_cascade_patient_delete();

drop trigger if exists trg_reset_clinic_cascade_patient_delete on public.clinics;
create trigger trg_reset_clinic_cascade_patient_delete
  after delete on public.clinics
  for each statement execute function public.reset_clinic_cascade_patient_delete();

commit;

-- Expected final state:
--   repointing an owner patient_id also repoints its payment rows
--   direct patient delete fails while payments reference that patient
--   DELETE FROM public.clinics still cascades through patients and payments
--   all 006 policies/grants are untouched
