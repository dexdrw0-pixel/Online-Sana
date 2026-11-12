-- 00008_license_activations.sql
--
-- HOSTED SUPABASE LICENSE PROJECT ONLY.
-- This file is NOT part of the local SQLite schema (db/schema.sql) and is not
-- applied by the Electron app automatically. Run it once in the Supabase SQL
-- Editor for the project used by VITE_SUPABASE_URL.
--
-- What it does:
--   1. Adds per-license activation limits.
--   2. Creates a license_activations ledger (one row per machine).
--   3. Backfills the legacy single licenses.device_fingerprint value.
--   4. Replaces activate_license / check_license_status with limit-aware,
--      same-machine-idempotent versions.
--   5. Locks the new table down with RLS + no direct grants.
--
-- If your project has objects that depend on the two replaced functions,
-- remove the DROP statements and use CREATE OR REPLACE instead (the return
-- type must stay jsonb).

begin;

-- ── 1. Per-license activation limit ────────────────────────────────────────
alter table public.licenses
  add column if not exists activations_allowed integer not null default 1;

alter table public.licenses
  add column if not exists activations_used integer not null default 0;

-- ── 2. Activation ledger ───────────────────────────────────────────────────
create table if not exists public.license_activations (
  license_id   uuid        not null references public.licenses(id) on delete cascade,
  fingerprint  text        not null,
  activated_at timestamptz not null default now(),
  constraint license_activations_pkey primary key (license_id, fingerprint),
  constraint license_activations_fingerprint_not_empty check (btrim(fingerprint) <> '')
);

create index if not exists license_activations_license_id_idx
  on public.license_activations (license_id);

-- ── 3. Backfill existing single-device activations ─────────────────────────
insert into public.license_activations (license_id, fingerprint, activated_at)
select
  l.id,
  btrim(l.device_fingerprint),
  coalesce(l.activated_at, l.created_at, now())
from public.licenses l
where l.device_fingerprint is not null
  and btrim(l.device_fingerprint) <> ''
on conflict (license_id, fingerprint) do nothing;

update public.licenses l
set activations_used = (
  select count(*)::integer
  from public.license_activations a
  where a.license_id = l.id
);

-- ── 4. RLS: no direct client reads/writes ──────────────────────────────────
alter table public.license_activations enable row level security;

revoke all on table public.license_activations from public;
revoke all on table public.license_activations from anon, authenticated;
grant select, insert, delete on table public.license_activations to service_role;

-- ── 5. Activation RPC ──────────────────────────────────────────────────────
drop function if exists public.activate_license(text, text);

create function public.activate_license(
  p_key_hash text,
  p_device_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_license     public.licenses%rowtype;
  v_key_hash    text := lower(btrim(coalesce(p_key_hash, '')));
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_status      text;
  v_allowed     integer;
  v_used        integer;
begin
  if v_key_hash = '' then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;

  if v_fingerprint = '' or length(v_fingerprint) < 16 then
    return jsonb_build_object('success', false, 'error', 'invalid_fingerprint');
  end if;

  -- Lock the license row so two simultaneous activations cannot both pass
  -- the limit check.
  select *
    into v_license
    from public.licenses
   where lower(btrim(key_hash::text)) = v_key_hash
   limit 1
     for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'invalid_key');
  end if;

  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status::text, '')));

  if v_status = 'revoked' then
    return jsonb_build_object('success', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('success', false, 'error', 'disabled');
  elsif v_status = 'expired' then
    return jsonb_build_object('success', false, 'error', 'expired');
  end if;

  -- Same machine already registered for this key: idempotent re-activation.
  -- Do NOT increment activations_used and do NOT touch expires_at.
  if exists (
    select 1
      from public.license_activations a
     where a.license_id = v_license.id
       and a.fingerprint = v_fingerprint
  ) then
    -- Keep the legacy single-value column pointing at the machine currently
    -- linking its clinic. Authorization uses license_activations, not this.
    update public.licenses
       set device_fingerprint = v_fingerprint
     where id = v_license.id;

    return jsonb_build_object(
      'success', true,
      'license_id', v_license.id,
      'expires_at', v_license.expires_at,
      'plan', v_license.plan,
      'reactivated', true
    );
  end if;

  -- New machine: enforce the limit. Count the ledger rather than trusting a
  -- possibly stale activations_used counter; the column is updated below.
  v_allowed := greatest(coalesce(v_license.activations_allowed, 1), 1);

  select count(*)::integer
    into v_used
    from public.license_activations a
   where a.license_id = v_license.id;

  if v_used >= v_allowed then
    return jsonb_build_object('success', false, 'error', 'activation_limit_reached');
  end if;

  insert into public.license_activations (license_id, fingerprint, activated_at)
  values (v_license.id, v_fingerprint, now());

  update public.licenses
     set device_fingerprint = v_fingerprint,
         activations_used = v_used + 1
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

revoke all on function public.activate_license(text, text) from public;
grant execute on function public.activate_license(text, text)
  to anon, authenticated, service_role;

-- ── 6. Status RPC ──────────────────────────────────────────────────────────
drop function if exists public.check_license_status(uuid, text);

create function public.check_license_status(
  p_license_id uuid,
  p_device_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_license     public.licenses%rowtype;
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_status      text;
begin
  if p_license_id is null or v_fingerprint = '' then
    return jsonb_build_object('valid', false, 'error', 'not_found');
  end if;

  select *
    into v_license
    from public.licenses
   where id = p_license_id;

  if not found then
    return jsonb_build_object('valid', false, 'error', 'not_found');
  end if;

  if v_license.expires_at is not null and v_license.expires_at <= now() then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;

  v_status := lower(btrim(coalesce(v_license.status::text, '')));

  if v_status = 'revoked' then
    return jsonb_build_object('valid', false, 'error', 'revoked');
  elsif v_status in ('disabled', 'inactive', 'suspended', 'cancelled', 'canceled', 'blocked') then
    return jsonb_build_object('valid', false, 'error', 'disabled');
  elsif v_status = 'expired' then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;

  if not exists (
    select 1
      from public.license_activations a
     where a.license_id = v_license.id
       and a.fingerprint = v_fingerprint
  ) then
    return jsonb_build_object('valid', false, 'error', 'not_activated');
  end if;

  return jsonb_build_object(
    'valid', true,
    'expires_at', v_license.expires_at
  );
end;
$$;

revoke all on function public.check_license_status(uuid, text) from public;
grant execute on function public.check_license_status(uuid, text)
  to anon, authenticated, service_role;

commit;
