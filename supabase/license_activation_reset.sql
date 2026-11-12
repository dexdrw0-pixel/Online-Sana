-- license_activation_reset.sql
--
-- Manual support operations for the hosted Supabase license project.
-- Run the relevant block in the Supabase SQL Editor.
--
-- The client sends SHA-256(key) as key_hash. The expressions below use
-- PostgreSQL's built-in sha256() so no extension is required.

-- ── Inspect one license and its registered machines ────────────────────────
-- Replace LICENSE_UUID.
select
  l.id,
  l.plan,
  l.status,
  l.expires_at,
  l.activations_allowed,
  l.activations_used,
  coalesce(
    array_agg(a.fingerprint order by a.activated_at)
      filter (where a.fingerprint is not null),
    '{}'
  ) as fingerprints
from public.licenses l
left join public.license_activations a on a.license_id = l.id
where l.id = 'LICENSE_UUID'
group by l.id;

-- ── Free ONE machine for a license (by license id + fingerprint) ───────────
-- Replace LICENSE_UUID and FINGERPRINT.
delete from public.license_activations
where license_id = 'LICENSE_UUID'
  and fingerprint = 'FINGERPRINT';

update public.licenses l
set activations_used = (
      select count(*)::integer
      from public.license_activations a
      where a.license_id = l.id
    ),
    device_fingerprint = case
      when l.device_fingerprint = 'FINGERPRINT' then null
      else l.device_fingerprint
    end
where l.id = 'LICENSE_UUID';

-- ── Free ONE machine for a license (by the entered license key) ────────────
-- Replace SANA-XXXX-... and FINGERPRINT.
with target as (
  select id
  from public.licenses
  where key_hash = encode(sha256(convert_to('SANA-XXXX-XXXX-XXXX-XXXX', 'UTF8')), 'hex')
)
delete from public.license_activations a
using target t
where a.license_id = t.id
  and a.fingerprint = 'FINGERPRINT';

with target as (
  select id
  from public.licenses
  where key_hash = encode(sha256(convert_to('SANA-XXXX-XXXX-XXXX-XXXX', 'UTF8')), 'hex')
)
update public.licenses l
set activations_used = (
      select count(*)::integer
      from public.license_activations a
      where a.license_id = l.id
    ),
    device_fingerprint = case
      when l.device_fingerprint = 'FINGERPRINT' then null
      else l.device_fingerprint
    end
where l.id in (select id from target);

-- ── Free ALL machines for a license (full reset) ───────────────────────────
-- Replace LICENSE_UUID.
delete from public.license_activations
where license_id = 'LICENSE_UUID';

update public.licenses
set activations_used = 0,
    device_fingerprint = null
where id = 'LICENSE_UUID';

-- ── Raise the machine limit for one license ────────────────────────────────
-- Replace LICENSE_UUID and 2.
update public.licenses
set activations_allowed = 2
where id = 'LICENSE_UUID';
