-- =============================================================================
-- Sana Cloud — 009_must_change_password.sql
--
-- Apply AFTER 001–008. Re-runnable; it never edits earlier migrations.
--
-- Adds an admin-reset flag to profiles. A user may clear their OWN flag, but
-- only through the narrow SECURITY DEFINER RPC below, which takes no arguments
-- and derives the row from auth.uid(). Direct profile updates remain blocked by
-- column grants and by the protected-fields trigger. This keeps the flag from
-- becoming a second self-service account-status switch while still letting the
-- app clear it immediately after a verified password change.
--
-- Administrators set the flag to true with the service-role key from
-- scripts/admin-reset-password.mjs; service_role stays exempt from the trigger.
-- =============================================================================

begin;

alter table public.profiles
  add column if not exists must_change_password boolean not null default false;

comment on column public.profiles.must_change_password is
  'Set by an administrator after a password reset; the owner may clear it only via clear_must_change_password()';

-- ── Protected fields: keep the new column out of direct user updates ----------

create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Admin/maintenance roles are deliberately exempt.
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
     or new.must_change_password is distinct from old.must_change_password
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

-- ── Narrow self-clear RPC -----------------------------------------------------

create or replace function public.clear_must_change_password()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- No parameters: the caller cannot name another profile. Only a true -> false
  -- transition is performed, so this cannot be used to lock another account.
  update public.profiles
     set must_change_password = false
   where id = auth.uid()
     and must_change_password is distinct from false;
end;
$$;

revoke all on function public.clear_must_change_password() from public, anon, authenticated;
grant execute on function public.clear_must_change_password() to authenticated;

-- ── Re-assert the final RLS/grant state --------------------------------------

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

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

commit;
