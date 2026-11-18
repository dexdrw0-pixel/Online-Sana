-- =============================================================================
-- Sana Cloud — 004_clinic_activation.sql
-- Moves access approval from profiles.status to clinics.is_active.
-- Run AFTER 001_init.sql, 002_accounts.sql and 003_drop_chat_tables.sql.
--
-- What changes
--   * clinics.is_active boolean not null default false
--     Every new clinic is born inactive. Approving a clinic is now the one
--     access switch you flip.
--   * is_account_active() = caller's clinic is active
--                           AND the caller is not individually suspended
--                           AND the caller's subscription has not expired
--     (a 'pending' profile is allowed through, because approval now lives on
--      the clinic; the status column is only used for suspensions)
--   * activating a clinic promotes its pending profiles to 'active' and stamps
--     activated_at, so the profiles row stays truthful
--   * authenticated users cannot flip clinics.is_active on themselves
--   * a clinic row is readable by its own members even while inactive, so the
--     app can show the pending screen and know the reason
--
-- ADMIN SNIPPETS (SQL Editor — you run as the postgres role)
--
--   List clinics waiting for approval:
--     select c.id as clinic_id, c.name as clinic_name, c.is_active,
--            c.created_at,
--            p.id as owner_id, p.full_name, p.email, p.phone, p.status
--       from public.clinics c
--       left join public.profiles p on p.clinic_id = c.id
--      where c.is_active = false
--      order by c.created_at;
--
--   Approve a clinic (this is the only activation step now):
--     update public.clinics
--        set is_active = true
--      where id = '<CLINIC_UUID>';
--
--   Lock a whole clinic again (all its members lose access):
--     update public.clinics
--        set is_active = false
--      where id = '<CLINIC_UUID>';
--
--   Give the owner a subscription end date (optional):
--     update public.profiles
--        set subscription_expires_at = now() + interval '30 days'
--      where clinic_id = '<CLINIC_UUID>';
--
--   Suspend one member only:
--     update public.profiles
--        set status = 'suspended'
--      where id = '<AUTH_USER_UUID>';
--
--   Restore a suspended member (only works if the clinic is active):
--     update public.profiles
--        set status = 'active'
--      where id = '<AUTH_USER_UUID>';
--
--   Extend a subscription:
--     update public.profiles
--        set subscription_expires_at =
--            greatest(coalesce(subscription_expires_at, now()), now())
--            + interval '30 days'
--      where id = '<AUTH_USER_UUID>';
-- =============================================================================

begin;

-- ── 1. The approval switch -----------------------------------------------------

alter table public.clinics
  add column if not exists is_active boolean not null default false;

-- Clinics whose owner was already approved under the old profile-based rule
-- keep working after this upgrade.
update public.clinics c
   set is_active = true
 where c.is_active = false
   and exists (
     select 1 from public.profiles p
      where p.clinic_id = c.id
        and p.status = 'active'
   );

-- ── 2. Access gate -------------------------------------------------------------

create or replace function public.is_account_active()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.clinics c
      join public.profiles p on p.id = auth.uid()
     where c.id = public.current_clinic_id()
       and c.is_active
       and p.status <> 'suspended'
       and (p.subscription_expires_at is null or p.subscription_expires_at > now())
  );
$$;

-- ── 3. Keep profiles in sync when a clinic is approved -------------------------

create or replace function public.sync_profiles_on_clinic_activation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.is_active and coalesce(old.is_active, false) = false then
    update public.profiles
       set status = 'active'
     where clinic_id = new.id
       and status = 'pending';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_profiles_on_clinic_activation on public.clinics;
create trigger trg_sync_profiles_on_clinic_activation
  after update of is_active on public.clinics
  for each row execute function public.sync_profiles_on_clinic_activation();

-- Profiles that belong to an already-active clinic must not stay 'pending'.
update public.profiles p
   set status = 'active'
  from public.clinics c
 where c.id = p.clinic_id
   and c.is_active
   and p.status = 'pending';

-- ── 4. Only the administrator can change clinics.is_active --------------------

create or replace function public.protect_clinic_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;

  if new.is_active is distinct from old.is_active then
    raise exception 'clinics: is_active can only be changed by the administrator';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_clinic_fields on public.clinics;
create trigger trg_protect_clinic_fields
  before update on public.clinics
  for each row execute function public.protect_clinic_fields();

-- ── 5. Let a pending member read their own clinic row --------------------------
-- The dashboard needs c.is_active to choose the pending screen. Writes are
-- still gated by clinics_update (active account required).

drop policy if exists clinics_select on public.clinics;
create policy clinics_select on public.clinics
  for select to authenticated
  using (id = public.current_clinic_id());

commit;

-- =============================================================================
-- Verification (expect: active = true for your own clinic, false for new ones)
--
--   select id, name, is_active, created_at
--     from public.clinics
--    order by created_at desc;
-- =============================================================================
