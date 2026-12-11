-- =============================================================================
-- Sana — read-only preflight for 006_hardening.sql
--
-- Run this in the staging SQL Editor BEFORE applying 006. It lists every clinic,
-- its current is_active value, and its owner profile status. The "action_006"
-- column mirrors the exact rule used by migration 006:
--
--   DEACTIVATE only when the clinic is active, an owner profile is still
--   'pending', and no owner profile for that clinic is 'active'.
--
-- No INSERT / UPDATE / DELETE / DDL appears in this file. No keys are read.
-- =============================================================================

select
  c.id                                      as clinic_id,
  c.name                                    as clinic_name,
  c.is_active                               as current_is_active,
  c.created_at                              as clinic_created_at,
  p.id                                      as owner_profile_id,
  coalesce(p.full_name, c.owner_name)       as owner_name,
  p.email                                   as owner_email,
  coalesce(p.status, '(no owner profile)')  as owner_status,
  case
    when c.is_active is distinct from true then 'KEEP (already inactive or null)'
    when p.id is null then 'KEEP (no owner profile found)'
    when exists (
      select 1
        from public.profiles a
       where a.clinic_id = c.id
         and a.status = 'active'
         and (a.id = c.user_id or a.role = 'owner')
    ) then 'KEEP (another owner is active)'
    when p.status = 'pending' then 'DEACTIVATE by 006'
    else 'KEEP (owner is not pending)'
  end                                       as action_006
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
order by c.created_at desc, c.name;

-- Compact summary of the same decision (useful for sign-off).
with classified as (
  select
    c.id,
    c.is_active,
    coalesce(p.status, '(no owner profile)') as owner_status,
    case
      when c.is_active is distinct from true then 'KEEP'
      when p.id is null then 'KEEP'
      when exists (
        select 1
          from public.profiles a
         where a.clinic_id = c.id
           and a.status = 'active'
           and (a.id = c.user_id or a.role = 'owner')
      ) then 'KEEP'
      when p.status = 'pending' then 'DEACTIVATE'
      else 'KEEP'
    end as action_006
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
)
select
  count(*)                                              as total_clinics,
  count(*) filter (where is_active is true)              as active_clinics,
  count(*) filter (where action_006 = 'DEACTIVATE')      as clinics_006_will_deactivate,
  coalesce(
    jsonb_object_agg(owner_status, n),
    '{}'::jsonb
  )                                                     as owner_status_counts
from (
  select owner_status, count(*) as n
    from classified
   group by owner_status
) s;
