-- =============================================================================
-- dedupe_patients.sql  —  One-time data cleanup
--
-- PURPOSE
--   The pre-fix code created a fresh `patients` row for some bookings, so a
--   real patient can appear as 2-3 separate rows in the same clinic. This
--   script identifies those likely-duplicate groups (keyed by phone number,
--   the most reliable key for this dataset) and, once reviewed, merges them:
--   appointment/treatment_plan/note/file/payment rows are repointed at one
--   canonical patient, and the now-orphaned duplicates are deleted.
--
-- IMPORTANT
--   * Run the DRY RUN first, review every group, then run APPLY.
--   * Run this ONLY AFTER the book_appointment code/RPC fix is deployed, so
--     fresh duplicates are not created again right after cleanup.
--   * Patients WITHOUT a phone are NOT grouped here (we do not guess). Review
--     those manually if needed.
--   * A household that genuinely shares one phone will be flagged — that is a
--     real "same phone, different people" case and should be reviewed, not
--     blindly merged. The phone-grouping here assumes same phone => same person
--     for automatic merge; read the report's distinguishing columns before
--     applying.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0. SAFETY CHECKS / prerequisites
-- -----------------------------------------------------------------------------
-- Verify the new booking path is in place before merging:
--   SELECT proname FROM pg_proc WHERE proname = 'book_appointment';
-- (Must return 1 row. If not, STOP and apply the RPC migration first.)


-- -----------------------------------------------------------------------------
-- 1. DRY RUN  —  report what would be merged (RUN FIRST, REVIEW, DO NOT APPLY)
-- -----------------------------------------------------------------------------
WITH dupes AS (
  SELECT clinic_id,
         lower(btrim(phone_number)) AS phone,
         count(*) AS n
  FROM patients
  WHERE btrim(coalesce(phone_number, '')) <> ''
  GROUP BY clinic_id, lower(btrim(phone_number))
  HAVING count(*) > 1
),
grouped AS (
  SELECT p.id,
         p.clinic_id,
         p.name,
         p.phone_number,
         p.created_at,
         d.phone,
         row_number() OVER (
           PARTITION BY p.clinic_id, lower(btrim(p.phone_number))
           ORDER BY p.created_at ASC, p.id ASC
         ) AS rn
  FROM patients p
  JOIN dupes d
    ON d.clinic_id = p.clinic_id
   AND d.phone    = lower(btrim(p.phone_number))
)
SELECT g.clinic_id,
       g.phone,
       g.rn AS row,
       g.id AS patient_id,
       g.name,
       g.created_at,
       (SELECT count(*) FROM appointments  a WHERE a.patient_id = g.id) AS appts,
       (SELECT count(*) FROM treatment_plans tp WHERE tp.patient_id = g.id) AS plans,
       (SELECT count(*) FROM patient_notes  pn WHERE pn.patient_id = g.id) AS notes,
       (SELECT count(*) FROM patient_files  pf WHERE pf.patient_id = g.id) AS files,
       (SELECT count(*) FROM payments pay WHERE pay.patient_id = g.id) AS payments
FROM grouped g
ORDER BY g.clinic_id, g.phone, g.rn;

-- If the query above is EMPTY, there are no phone-based duplicate groups and
-- nothing will be merged.


-- =============================================================================
-- 2. APPLY  —  merge duplicates (REVIEW STEP 1 BEFORE RUNNING THIS)
-- =============================================================================
BEGIN;

-- 2a. Choose the canonical row per (clinic, phone): the earliest-created one.
--     Preserve the phone as a stable key for the merge below.
CREATE TEMP TABLE _canon AS
SELECT DISTINCT ON (clinic_id, lower(btrim(phone_number)))
       id AS canonical_id,
       clinic_id,
       lower(btrim(phone_number)) AS phone
FROM patients
WHERE btrim(coalesce(phone_number, '')) <> ''
ORDER BY clinic_id, lower(btrim(phone_number)), created_at ASC, id ASC;

-- 2b. Repoint every dependent row from a duplicate patient to the canonical one.
UPDATE appointments  a SET patient_id = c.canonical_id
FROM patients p, _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id
  AND a.patient_id = p.id;

UPDATE treatment_plans t SET patient_id = c.canonical_id
FROM patients p, _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id
  AND t.patient_id = p.id;

UPDATE patient_notes n SET patient_id = c.canonical_id
FROM patients p, _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id
  AND n.patient_id = p.id;

UPDATE patient_files f SET patient_id = c.canonical_id
FROM patients p, _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id
  AND f.patient_id = p.id;

-- 007 keeps these in sync automatically when the owner appointment/plan is
-- repointed above. The explicit update makes the intent auditable and also
-- covers rows whose owner was already canonical.
UPDATE payments pay SET patient_id = c.canonical_id
FROM patients p, _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id
  AND pay.patient_id = p.id;

-- 2c. Delete the now-orphaned duplicate patient rows.
DELETE FROM patients p
USING _canon c
WHERE p.clinic_id = c.clinic_id
  AND lower(btrim(p.phone_number)) = c.phone
  AND p.id <> c.canonical_id;

DROP TABLE _canon;

COMMIT;

-- Verify: run the section-1 DRY RUN again. It must return empty (only
-- genuinely different people sharing a phone would remain, i.e. a group where
-- the names clearly differ AND you have decided not to merge them).
