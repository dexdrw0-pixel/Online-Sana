-- =============================================================================
-- Sana — read-only post-apply checks for 006_hardening.sql
--
-- Run in the staging SQL Editor AFTER applying 006. Every statement is SELECT
-- only. Expected results are noted inline. No key values are read or printed.
-- =============================================================================

-- 1. clinics.is_active default must be false.
select
  table_schema,
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'clinics'
  and column_name = 'is_active';
-- Expected: column_default = 'false'.

-- 2. No active clinic may still have only a pending owner profile.
select
  c.id as clinic_id,
  c.name as clinic_name,
  c.is_active,
  p.status as owner_status
from public.clinics c
left join lateral (
  select p.*
    from public.profiles p
   where p.clinic_id = c.id
     and (p.id = c.user_id or p.role = 'owner')
   order by
     case p.status when 'active' then 0 when 'pending' then 1 else 2 end,
     p.created_at nulls last,
     p.id
   limit 1
) p on true
where c.is_active is true
  and p.status = 'pending'
  and not exists (
    select 1
      from public.profiles a
     where a.clinic_id = c.id
       and a.status = 'active'
       and (a.id = c.user_id or a.role = 'owner')
  );
-- Expected: 0 rows.

-- 3. Payments grants: SELECT yes, INSERT/UPDATE/DELETE no for authenticated.
select
  has_table_privilege('authenticated', 'public.payments', 'SELECT') as select_ok,
  has_table_privilege('authenticated', 'public.payments', 'INSERT') as insert_ok,
  has_table_privilege('authenticated', 'public.payments', 'UPDATE') as update_ok,
  has_table_privilege('authenticated', 'public.payments', 'DELETE') as delete_ok;
-- Expected: t, f, f, f.

-- 4. Payment RPCs must be SECURITY DEFINER and executable by authenticated.
select
  p.oid::regprocedure as function_signature,
  p.prosecdef as security_definer,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('record_payment', 'update_payment', 'void_payment')
order by p.proname;
-- Expected: security_definer = t, anon_execute = f, authenticated_execute = t.

-- 5. All license functions still present, with their EXECUTE privileges.
select
  p.oid::regprocedure as function_signature,
  p.prosecdef as security_definer,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  case
    when p.proacl is null then true
    else exists (
      select 1
        from aclexplode(p.proacl) a
       where a.grantee = 0
         and a.privilege_type = 'EXECUTE'
    )
  end as public_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname ~* 'license'
order by p.proname, p.oid::regprocedure::text;
-- Expected: anon_execute = f, authenticated_execute = f, public_execute = f
-- for every row. Functions may still exist; they must simply be unreachable.

-- 6. Tenant policies must contain BOTH gates.
select
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  coalesce(qual, '') like '%current_clinic_id()%' as has_clinic_gate,
  coalesce(qual, '') like '%is_account_active()%' as has_qual_account_gate,
  coalesce(with_check, '') like '%current_clinic_id()%' as has_check_clinic_gate,
  coalesce(with_check, '') like '%is_account_active()%' as has_check_account_gate
from pg_policies
where schemaname = 'public'
  and policyname like 'tenant_all_%'
order by tablename;
-- Expected: all four gate columns = t on every row.

-- 7. Storage policies must contain the account gate.
select
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  (coalesce(qual, '') || ' ' || coalesce(with_check, '')) like '%is_account_active()%' as has_account_gate,
  (coalesce(qual, '') || ' ' || coalesce(with_check, '')) like '%current_clinic_id()%' as has_clinic_gate
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and policyname like 'patient_files_%'
order by policyname;
-- Expected: 4 rows, both gate columns = t.

-- 8. Chat tables must be absent.
select
  to_regclass('public.conversations') as conversations,
  to_regclass('public.chat_messages') as chat_messages,
  case
    when to_regclass('public.conversations') is null
     and to_regclass('public.chat_messages') is null then 'OK'
    else 'FAIL'
  end as expected_absent;
-- Expected: both NULL and expected_absent = OK.

-- 9. Money guard triggers and the non-negative constraint.
select
  tgrelid::regclass as table_name,
  tgname as trigger_name,
  pg_get_triggerdef(t.oid) as definition
from pg_trigger t
where not tgisinternal
  and tgrelid in ('public.appointments'::regclass, 'public.payments'::regclass)
  and tgname in (
    'trg_enforce_appointment_paid_bounds',
    'trg_enforce_payment_amount_bounds',
    'trg_validate_payment_owner',
    'trg_sync_appointment_paid'
  )
order by tgrelid::regclass::text, tgname;
-- Expected: all four triggers listed.

select
  conname,
  pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.appointments'::regclass
  and conname like 'appointments_amount_paid%';
-- Expected: a CHECK (amount_paid >= 0) constraint. The upper bound (<= price)
-- is enforced by trg_enforce_appointment_paid_bounds above.

-- 10. Owner policies used by the SECURITY DEFINER payment RPCs.
select
  schemaname,
  tablename,
  policyname,
  roles
from pg_policies
where schemaname = 'public'
  and policyname in (
    'appointments_owner_all',
    'treatment_plans_owner_all',
    'treatment_plan_items_owner_all',
    'payments_owner_all'
  )
order by tablename;
-- Expected: 4 rows with roles = {postgres}.

-- 11. Final access gate definition (should require clinic active + profile
-- active + unexpired subscription).
select p.oid::regprocedure as function_signature, pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'is_account_active';
-- Expected: references clinics.is_active, p.status = 'active' and
-- subscription_expires_at.
