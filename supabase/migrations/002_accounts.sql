-- =============================================================================
-- Sana Cloud — 002_accounts.sql
-- Replaces license-key access with real accounts + admin approval.
-- Run AFTER supabase/migrations/001_init.sql, in the Supabase SQL Editor.
--
-- What this does
--   * creates public.profiles (one row per auth.users row)
--   * a trigger on auth.users INSERT creates the clinic, the owner profile
--     (status = 'pending') and the clinic_members row
--   * is_account_active() = status is 'active' AND subscription is current
--   * every tenant RLS policy and every Storage policy now requires BOTH
--     clinic_id = current_clinic_id() AND is_account_active()
--   * profiles can only be read/updated by their owner; status, role,
--     clinic_id, activated_at and subscription_expires_at are protected
--   * the old license tables are kept untouched, but the license RPCs are
--     revoked so the old activation path cannot mint new accounts
--
-- ADMIN SNIPPETS (run in the SQL Editor — you are the postgres role)
--
--   NOTE: 004_clinic_activation.sql moves approval to clinics.is_active.
--   To approve a new clinic use: update public.clinics set is_active = true
--   where id = '<CLINIC_UUID>'; The snippets below remain valid for individual
--   suspension, subscription expiry and account deletion.
--
--   List pending accounts:
--     select p.id, p.full_name, p.email, p.phone, p.status, p.created_at,
--            c.name as clinic_name
--       from public.profiles p
--       join public.clinics c on c.id = p.clinic_id
--      where p.status = 'pending'
--      order by p.created_at;
--
--   Activate an account (optionally with a subscription end date):
--     update public.profiles
--        set status = 'active',
--            activated_at = coalesce(activated_at, now())
--      where id = '<AUTH_USER_UUID>';
--
--     update public.profiles
--        set status = 'active',
--            activated_at = coalesce(activated_at, now()),
--            subscription_expires_at = now() + interval '30 days'
--      where id = '<AUTH_USER_UUID>';
--
--   Suspend an account:
--     update public.profiles set status = 'suspended' where id = '<AUTH_USER_UUID>';
--
--   Extend a subscription (keeps the account active):
--     update public.profiles
--        set subscription_expires_at = greatest(coalesce(subscription_expires_at, now()), now())
--                                      + interval '30 days'
--      where id = '<AUTH_USER_UUID>';
--
--   Reset an account back to pending:
--     update public.profiles
--        set status = 'pending', activated_at = null
--      where id = '<AUTH_USER_UUID>';
--
--   Delete an account completely (auth user + clinic + profile + tenant data):
--     delete from public.clinics
--      where id = (select clinic_id from public.profiles where id = '<AUTH_USER_UUID>');
--     delete from auth.users where id = '<AUTH_USER_UUID>';
--     -- Deleting the clinic cascades its tenant rows and the profile;
--     -- deleting the auth user removes the login itself.
--
-- Dashboard setting that MUST be changed manually:
--   Authentication -> Providers -> Email -> "Confirm email" = OFF.
--   Signup then returns a session immediately; admin approval is the gate.
-- =============================================================================

begin;

-- ── 1. Phone normalisation -----------------------------------------------------

-- Accepts 05/06/07XXXXXXXX, +213XXXXXXXXX, 00213XXXXXXXXX, 213XXXXXXXXX and
-- the bare 9-digit local form. Returns 213XXXXXXXXX, or null when invalid.
create or replace function public.normalize_phone(value text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  d text;
begin
  if value is null then
    return null;
  end if;
  d := regexp_replace(value, '[^0-9]', '', 'g');
  if d = '' then
    return null;
  end if;

  -- 00213XXXXXXXXX -> 213XXXXXXXXX
  if length(d) = 14 and left(d, 5) = '00213' then
    return substr(d, 3);
  end if;

  if length(d) = 12 and left(d, 3) = '213' then
    return d;
  end if;

  -- 05XXXXXXXX / 06XXXXXXXX / 07XXXXXXXX -> 2135XXXXXXXX ...
  if length(d) = 10 and left(d, 1) = '0' and substr(d, 2, 1) in ('5', '6', '7') then
    return '213' || substr(d, 2);
  end if;

  -- bare 9-digit mobile: 5XXXXXXXX / 6XXXXXXXX / 7XXXXXXXX
  if length(d) = 9 and left(d, 1) in ('5', '6', '7') then
    return '213' || d;
  end if;

  return null;
end;
$$;

-- ── 2. Profiles ----------------------------------------------------------------

create table if not exists public.profiles (
    id                      uuid primary key references auth.users(id) on delete cascade,
    clinic_id               uuid not null references public.clinics(id) on delete cascade,
    role                    text not null default 'owner'
                            check (role in ('owner', 'staff')),
    full_name               text,
    email                   text,
    phone                   text,
    status                  text not null default 'pending'
                            check (status in ('pending', 'active', 'suspended')),
    activated_at            timestamptz,
    subscription_expires_at timestamptz,
    created_at              timestamptz not null default now()
);

-- Add columns that a pre-release preview of this migration may have missed.
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists activated_at timestamptz;
alter table public.profiles add column if not exists subscription_expires_at timestamptz;
alter table public.profiles add column if not exists created_at timestamptz not null default now();

create index if not exists profiles_clinic_idx on public.profiles (clinic_id);
create unique index if not exists profiles_email_uniq
    on public.profiles (lower(email)) where email is not null;
create unique index if not exists profiles_phone_uniq
    on public.profiles (phone) where phone is not null;

-- ── 3. Account activation helpers ---------------------------------------------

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
     where p.id = auth.uid()
       and p.status = 'active'
       and (p.subscription_expires_at is null or p.subscription_expires_at > now())
  );
$$;

-- Set activated_at automatically the first time an account becomes active.
-- Normal users cannot reach this UPDATE (column grants below), admins can.
create or replace function public.set_profile_activated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status = 'active'
     and (old.status is distinct from 'active')
     and new.activated_at is null then
    new.activated_at := now();
  end if;
  return new;
end;
$$;

-- Defence in depth: even if a column grant is ever loosened, the account owner
-- cannot change its own status/role/tenant/activation/subscription identifier.
-- Admins run as postgres (or service_role) and are exempt.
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
     or new.activated_at is distinct from old.activated_at
     or new.subscription_expires_at is distinct from old.subscription_expires_at
     or new.created_at is distinct from old.created_at then
    raise exception 'profiles: protected fields cannot be changed by the account owner';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_set_profile_activated_at on public.profiles;
create trigger trg_set_profile_activated_at
  before update on public.profiles
  for each row execute function public.set_profile_activated_at();

drop trigger if exists trg_protect_profile_fields on public.profiles;
create trigger trg_protect_profile_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ── 4. Signup trigger: auth.users -> clinic + profile + membership ------------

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
  v_phone       text;
  v_clinic      uuid;
begin
  -- Idempotent: never create a second clinic/profile for the same auth user.
  if exists (select 1 from public.profiles p where p.id = new.id) then
    return new;
  end if;

  if v_phone_raw is not null then
    v_phone := public.normalize_phone(v_phone_raw);
    if v_phone is null then
      raise exception 'Invalid phone number. Use an Algerian number (05/06/07... or +213...).';
    end if;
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

  insert into public.profiles (id, clinic_id, role, full_name, email, phone, status)
  values (new.id, v_clinic, 'owner', v_full_name, lower(new.email), v_phone, 'pending');

  insert into public.clinic_members (clinic_id, user_id, role, full_name, is_active)
  values (v_clinic, new.id, 'owner', v_full_name, true);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ── 5. Profiles RLS ------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.profiles force row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists profiles_owner_all on public.profiles;
create policy profiles_owner_all on public.profiles
  for all to postgres using (true) with check (true);

-- Column-level protection. Users may read their row (the pending screen needs
-- it) and edit only their display name. Phone/email are login identifiers, so
-- changing them would split the auth account from the profile.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

-- ── 6. Tenant RLS now requires an active account ------------------------------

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
      'create policy %I on public.%I for all to authenticated ' ||
      'using (clinic_id = public.current_clinic_id() and public.is_account_active()) ' ||
      'with check (clinic_id = public.current_clinic_id() and public.is_account_active())',
      'tenant_all_' || t, t
    );
  end loop;
end $$;

-- Tenant root + membership are also gated. current_clinic_id() is SECURITY
-- DEFINER, so it can still resolve the caller's clinic for these policies.
drop policy if exists clinics_select on public.clinics;
create policy clinics_select on public.clinics
  for select to authenticated
  using (id = public.current_clinic_id() and public.is_account_active());

drop policy if exists clinics_update on public.clinics;
create policy clinics_update on public.clinics
  for update to authenticated
  using (id = public.current_clinic_id() and public.is_account_active())
  with check (id = public.current_clinic_id() and public.is_account_active());

drop policy if exists clinic_members_select_self on public.clinic_members;
create policy clinic_members_select_self on public.clinic_members
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_active());

-- ── 7. Storage policies now require an active account --------------------------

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

-- ── 8. Retire the old license-key entry point ---------------------------------
-- Tables and data are kept. Only the RPCs that could create/bind accounts are
-- revoked; the app no longer calls them.

revoke execute on function public.activate_license(text, text) from anon, authenticated;
revoke execute on function public.check_license_status(uuid, text) from anon, authenticated;
revoke execute on function public.link_license_to_clinic(uuid, text, text, text) from anon, authenticated;
revoke execute on function public.provision_license_account(uuid, text, text, text, text, text) from anon, authenticated;

-- ── 9. Grants for the new helpers ---------------------------------------------

revoke all on function public.normalize_phone(text) from public;
grant execute on function public.normalize_phone(text) to anon, authenticated, service_role;

revoke all on function public.is_account_active() from public;
grant execute on function public.is_account_active() to authenticated, service_role;

commit;
