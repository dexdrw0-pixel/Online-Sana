-- =============================================================================
-- Sana Cloud — 008_payment_void_balance_repair.sql
--
-- Apply AFTER 007_payments_patient_integrity.sql. Re-runnable; it does not edit
-- 001–007 and does not change any 006/007 GRANT or RLS policy.
--
-- What this migration fixes
--   1. 001's sync_appointment_paid() only maintained appointments.amount_paid.
--      Treatment plans had no paid mirror, so a plan payment could not be
--      recomputed when it was voided/edited.
--   2. record_payment / update_payment / void_payment now explicitly recompute
--      the owner mirror in the same transaction, in addition to the trigger.
--   3. A one-time (re-runnable) repair rebuilds both mirrors from non-voided
--      ledger rows for every existing appointment and treatment plan.
--
-- Voided rows are NEVER included: every sum below uses voided_at is null.
-- =============================================================================

begin;

do $$
begin
  if to_regclass('public.payments') is null
     or to_regclass('public.appointments') is null
     or to_regclass('public.treatment_plans') is null then
    raise exception '008: expected tables are missing — apply 001–007 first';
  end if;
end
$$;

-- Treatment plans need the same derived mirror appointments already have.
alter table public.treatment_plans
  add column if not exists amount_paid numeric(12,2) not null default 0;

alter table public.treatment_plans
  drop constraint if exists treatment_plans_amount_paid_nonnegative;
alter table public.treatment_plans
  add constraint treatment_plans_amount_paid_nonnegative check (amount_paid >= 0);

-- ── 1. One owner, one rule ───────────────────────────────────────────────────

create or replace function public.recompute_paid_for_owner(
  p_clinic uuid,
  p_owner_type text,
  p_owner_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total numeric;
begin
  if p_clinic is null or p_owner_id is null then
    return;
  end if;

  if p_owner_type = 'appointment' then
    -- The 006 appointment bound forbids amount_paid > price. Cap the repair so
    -- a legacy overpaid row cannot make this migration fail; the ledger itself
    -- is still summed from non-voided rows only.
    select least(
             coalesce((
               select sum(p.amount)
                 from public.payments p
                where p.clinic_id = a.clinic_id
                  and p.owner_type = 'appointment'
                  and p.owner_id = a.id
                  and p.voided_at is null
             ), 0),
             coalesce(a.price, 0)
           )
      into v_total
      from public.appointments a
     where a.id = p_owner_id and a.clinic_id = p_clinic;

    if found then
      update public.appointments a
         set amount_paid = coalesce(v_total, 0)
       where a.id = p_owner_id and a.clinic_id = p_clinic;
    end if;

  elsif p_owner_type = 'treatment_plan' then
    select coalesce(sum(p.amount), 0)
      into v_total
      from public.payments p
     where p.clinic_id = p_clinic
       and p.owner_type = 'treatment_plan'
       and p.owner_id = p_owner_id
       and p.voided_at is null;

    update public.treatment_plans tp
       set amount_paid = coalesce(v_total, 0)
     where tp.id = p_owner_id and tp.clinic_id = p_clinic;
  end if;
end;
$$;

revoke all on function public.recompute_paid_for_owner(uuid, text, uuid)
  from public, anon, authenticated;

-- ── 2. Trigger: both owner types, both directions ────────────────────────────

create or replace function public.sync_owner_paid_from_payments()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid;
  v_ids uuid[] := array[]::uuid[];
  v_id uuid;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    v_clinic := coalesce(new.clinic_id, public.current_clinic_id());
    if new.owner_type in ('appointment', 'treatment_plan') and new.owner_id is not null then
      v_ids := array_append(v_ids, new.owner_id);
    end if;
    -- Legacy rows can point at an appointment while owning a plan payment.
    if new.appointment_id is not null then
      v_ids := array_append(v_ids, new.appointment_id);
    end if;
  else
    v_clinic := coalesce(old.clinic_id, public.current_clinic_id());
    if old.owner_type in ('appointment', 'treatment_plan') and old.owner_id is not null then
      v_ids := array_append(v_ids, old.owner_id);
    end if;
    if old.appointment_id is not null then
      v_ids := array_append(v_ids, old.appointment_id);
    end if;
  end if;

  foreach v_id in array v_ids loop
    perform public.recompute_paid_for_owner(v_clinic, 'appointment', v_id);
    perform public.recompute_paid_for_owner(v_clinic, 'treatment_plan', v_id);
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_owner_paid_from_payments()
  from public, anon, authenticated;

-- Replaces 001's appointment-only trigger. Keeping the name avoids a second
-- recompute pass on the same payment row.
drop trigger if exists trg_sync_appointment_paid on public.payments;
create trigger trg_sync_appointment_paid
  after insert or update or delete on public.payments
  for each row execute function public.sync_owner_paid_from_payments();

-- ── 3. RPCs: explicit recompute in the same transaction ──────────────────────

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

  perform public.recompute_paid_for_owner(v_clinic, v_row.owner_type, v_row.owner_id);
  if v_row.appointment_id is not null
     and (v_row.owner_type <> 'appointment' or v_row.appointment_id <> v_row.owner_id) then
    perform public.recompute_paid_for_owner(v_clinic, 'appointment', v_row.appointment_id);
  end if;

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

  perform public.recompute_paid_for_owner(v_clinic, v_row.owner_type, v_row.owner_id);
  if v_row.appointment_id is not null
     and (v_row.owner_type <> 'appointment' or v_row.appointment_id <> v_row.owner_id) then
    perform public.recompute_paid_for_owner(v_clinic, 'appointment', v_row.appointment_id);
  end if;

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

  perform public.recompute_paid_for_owner(v_clinic, v_row.owner_type, v_row.owner_id);
  if v_row.appointment_id is not null
     and (v_row.owner_type <> 'appointment' or v_row.appointment_id <> v_row.owner_id) then
    perform public.recompute_paid_for_owner(v_clinic, 'appointment', v_row.appointment_id);
  end if;

  return v_row;
end;
$$;

-- Re-assert EXACTLY the 006 RPC grants. No RLS policy is touched.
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

-- ── 4. One-time (re-runnable) repair of existing mirrors ────────────────────

update public.appointments a
   set amount_paid = least(
     coalesce((
       select sum(p.amount)
         from public.payments p
        where p.clinic_id = a.clinic_id
          and p.owner_type = 'appointment'
          and p.owner_id = a.id
          and p.voided_at is null
     ), 0),
     coalesce(a.price, 0)
   );

update public.treatment_plans tp
   set amount_paid = coalesce((
     select sum(p.amount)
       from public.payments p
      where p.clinic_id = tp.clinic_id
        and p.owner_type = 'treatment_plan'
        and p.owner_id = tp.id
        and p.voided_at is null
   ), 0);

commit;
