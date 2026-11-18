-- =============================================================================
-- Sana Cloud — 005_phone_plans.sql
-- Phone-only accounts + subscription plans with database-driven dates.
-- Run AFTER 001_init.sql, 002_accounts.sql, 003_drop_chat_tables.sql and
-- 004_clinic_activation.sql, in the Supabase SQL Editor.
--
-- NOTE ON THE FILE NAME
--   You asked for 003_phone_plans.sql, but 003_drop_chat_tables.sql already
--   exists and has been applied. Renaming an applied migration would make the
--   history ambiguous, so this file is numbered 005. The contents are exactly
--   what you specified; only the number differs.
--
-- What this does
--   * profiles.requested_plan ('1_month' | '6_months' | '12_months'), NOT NULL,
--     default '1_month'. Chosen at signup, never editable by the user.
--   * profiles.plan (the active plan, nullable until activation).
--   * the signup trigger reads requested_plan from user metadata, validates it
--     against the whitelist, falls back to '1_month' when invalid, and ignores
--     any status/role/clinic_id/activated_at/subscription_expires_at the client
--     might try to send. New accounts are always pending, with NULL dates.
--   * BEFORE UPDATE trigger: on the first transition to status = 'active',
--     dates are filled from requested_plan. Re-activating an already activated
--     account leaves the dates alone. Any date/plan you provide in the same
--     UPDATE is respected and not overwritten.
--   * is_account_active() = clinic is active AND status = 'active' AND the
--     subscription has not expired. The clinic switch from 004 stays in force,
--     and activating a profile also approves its clinic, so either admin action
--     grants access.
--   * users cannot change requested_plan, plan, activated_at,
--     subscription_expires_at, status, role or clinic_id after signup
--     (column grants + protect trigger).
--
-- ADMIN SNIPPETS (SQL Editor — you run as the postgres role)
--
--   List accounts waiting for activation:
--     select p.id as user_id, p.full_name, c.id as clinic_id, c.name as clinic,
--            p.phone, p.requested_plan, p.status, p.created_at
--       from public.profiles p
--       join public.clinics c on c.id = p.clinic_id
--      where p.status <> 'active'
--      order by p.created_at;
--
--   Activate an account (the dates fill themselves):
--     update public.profiles
--        set status = 'active'
--      where id = '<USER_UUID>';
--     -- activated_at = now(), plan = requested_plan,
--     -- subscription_expires_at = now() + plan interval
--
--   Approve the whole clinic instead (same result for every pending member):
--     update public.clinics set is_active = true where id = '<CLINIC_UUID>';
--
--   Renew / extend by 1, 6 or 12 months from the current expiry (or from now
--   when already expired). Replace the interval for the other durations:
--     update public.profiles
--        set subscription_expires_at =
--            greatest(coalesce(subscription_expires_at, now()), now())
--            + interval '1 month'
--      where id = '<USER_UUID>';
--
--   Change a client's plan (this does not move the expiry date by itself):
--     update public.profiles
--        set plan = '12_months'
--      where id = '<USER_UUID>';
--
--   Suspend one member:
--     update public.profiles set status = 'suspended' where id = '<USER_UUID>';
--
--   Reactivate a suspended member (dates are NOT reset):
--     update public.profiles set status = 'active' where id = '<USER_UUID>';
--
--   Lock the whole clinic (all members lose access immediately):
--     update public.clinics set is_active = false where id = '<CLINIC_UUID>';
--
--   Accounts expiring in the next 14 days:
--     select p.id as user_id, p.full_name, c.name as clinic, p.phone,
--            p.plan, p.subscription_expires_at
--       from public.profiles p
--       join public.clinics c on c.id = p.clinic_id
--      where p.status = 'active'
--        and p.subscription_expires_at is not null
--        and p.subscription_expires_at <= now() + interval '14 days'
--      order by p.subscription_expires_at;
-- =============================================================================

begin;

-- ── 1. Plan columns ------------------------------------------------------------

alter table public.profiles
  add column if not exists requested_plan text not null default '1_month';
alter table public.profiles
  add column if not exists plan text;

update public.profiles set requested_plan = '1_month' where requested_plan is null;
alter table public.profiles alter column requested_plan set default '1_month';
alter table public.profiles alter column requested_plan set not null;

-- Existing accounts keep their status and expiry. Only fill what is missing so
-- that an old account does not get a surprise expiry when it is next resumed.
update public.profiles
   set plan = '1_month'
 where plan is null
   and status = 'active';
update public.profiles
   set activated_at = created_at
 where activated_at is null
   and status = 'active';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'profiles_requested_plan_check'
       and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_requested_plan_check
      check (requested_plan in ('1_month', '6_months', '12_months'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'profiles_plan_check'
       and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_plan_check
      check (plan is null or plan in ('1_month', '6_months', '12_months'));
  end if;
end $$;

-- ── 2. Plan -> interval helper -------------------------------------------------

create or replace function public.plan_interval(p_plan text)
returns interval
language sql
immutable
as $$
  select case p_plan
           when '6_months'  then interval '6 months'
           when '12_months' then interval '12 months'
           else interval '1 month'
         end;
$$;

-- ── 3. Access gate -------------------------------------------------------------
-- Clinic approval (004) AND an active, unexpired membership.

create or replace function public.is_account_active()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.profiles p
      join public.clinics c on c.id = public.current_clinic_id()
     where p.id = auth.uid()
       and p.clinic_id = c.id
       and c.is_active
       and p.status = 'active'
       and (p.subscription_expires_at is null or p.subscription_expires_at > now())
  );
$$;

-- ── 4. First activation fills the dates ---------------------------------------

create or replace function public.apply_plan_on_activation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Only the first transition into 'active' starts the clock.
  if new.status = 'active'
     and old.status is distinct from 'active'
     and old.activated_at is null then

    -- Respect values typed by the administrator in the same UPDATE.
    if new.plan is null then
      new.plan := coalesce(new.requested_plan, '1_month');
    end if;

    if new.activated_at is null then
      new.activated_at := now();
    end if;

    if new.subscription_expires_at is null then
      new.subscription_expires_at :=
        new.activated_at + public.plan_interval(new.plan);
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_set_profile_activated_at on public.profiles;
drop function if exists public.set_profile_activated_at();

drop trigger if exists trg_apply_plan_on_activation on public.profiles;
create trigger trg_apply_plan_on_activation
  before update on public.profiles
  for each row execute function public.apply_plan_on_activation();

-- ── 5. Activating a profile also approves its clinic --------------------------
-- Makes `update profiles set status = 'active'` (Table Editor or SQL) enough,
-- while `update clinics set is_active = true` keeps working from 004.

create or replace function public.sync_clinic_on_profile_activation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'active'
     and old.status is distinct from 'active'
     and new.clinic_id is not null then
    update public.clinics
       set is_active = true
     where id = new.clinic_id
       and is_active = false;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_clinic_on_profile_activation on public.profiles;
create trigger trg_sync_clinic_on_profile_activation
  after update of status on public.profiles
  for each row execute function public.sync_clinic_on_profile_activation();

-- ── 6. Protect the new columns ------------------------------------------------

create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.email is distinct from old.email
     or new.phone is distinct from old.phone
     or new.requested_plan is distinct from old.requested_plan
     or new.plan is distinct from old.plan
     or new.activated_at is distinct from old.activated_at
     or new.subscription_expires_at is distinct from old.subscription_expires_at
     or new.created_at is distinct from old.created_at then
    raise exception 'profiles: protected fields cannot be changed by the account owner';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_profile_fields on public.profiles;
create trigger trg_protect_profile_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ── 7. Signup: phone only, requested plan validated ---------------------------

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_full_name   text := nullif(btrim(coalesce(new.raw_user_meta_data->>'full_name', '')), '');
  v_clinic_name text := nullif(btrim(coalesce(new.raw_user_meta_data->>'clinic_name', '')), '');
  v_phone_raw   text := nullif(btrim(coalesce(new.raw_user_meta_data->>'phone', '')), '');
  v_plan        text := lower(btrim(coalesce(new.raw_user_meta_data->>'requested_plan', '')));
  v_phone       text;
  v_clinic      uuid;
begin
  -- Idempotent: never create a second clinic/profile for the same auth user.
  if exists (select 1 from public.profiles p where p.id = new.id) then
    return new;
  end if;

  if v_phone_raw is null then
    raise exception 'Phone number is required.';
  end if;

  v_phone := public.normalize_phone(v_phone_raw);
  if v_phone is null then
    raise exception 'Invalid phone number. Use an Algerian mobile (05/06/07..., +213... or 00213...).';
  end if;

  -- The synthetic email is the only accepted account from now on.
  if lower(coalesce(new.email, '')) is distinct from v_phone || '@phone.sana.app' then
    raise exception 'Phone-only signup: the auth email must be <phone>@phone.sana.app.';
  end if;

  if v_plan not in ('1_month', '6_months', '12_months') then
    v_plan := '1_month';
  end if;

  insert into public.clinics (user_id, name, owner_name, email, phone)
  values (
    new.id,
    coalesce(v_clinic_name, v_full_name, split_part(coalesce(new.email, 'Clinic'), '@', 1)),
    v_full_name,
    lower(new.email),
    v_phone
  )
  returning id into v_clinic;

  insert into public.profiles (
    id, clinic_id, role, full_name, email, phone,
    status, requested_plan, plan, activated_at, subscription_expires_at
  )
  values (
    new.id, v_clinic, 'owner', v_full_name, lower(new.email), v_phone,
    'pending', v_plan, null, null, null
  );

  insert into public.clinic_members (clinic_id, user_id, role, full_name, is_active)
  values (v_clinic, new.id, 'owner', v_full_name, true);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

commit;

-- =============================================================================
-- Verification after running this file (no rows should be missing):
--
--   select column_name, data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_schema = 'public' and table_name = 'profiles'
--      and column_name in ('requested_plan', 'plan', 'activated_at',
--                          'subscription_expires_at')
--    order by column_name;
--
--   select conname from pg_constraint
--    where conrelid = 'public.profiles'::regclass
--      and conname in ('profiles_requested_plan_check', 'profiles_plan_check');
--
--   select tgname from pg_trigger
--    where tgrelid = 'public.profiles'::regclass
--      and not tgisinternal
--    order by tgname;
-- =============================================================================
