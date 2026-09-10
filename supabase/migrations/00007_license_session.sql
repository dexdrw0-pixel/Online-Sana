-- 00007_license_session.sql — local mirror of license-activated clinics
--
-- License activation happens against Supabase (licenses table + RPCs), but the
-- dashboard reads/writes the LOCAL database behind a session token. This links
-- a locally-provisioned clinic row to its Supabase license_id so
-- POST /api/auth/license can idempotently mirror the licensed clinic locally
-- and issue a bearer session. UNIQUE (NULLs allowed) keeps the lookup
-- single-row; legacy email/password clinics simply have NULL here.

ALTER TABLE public.clinics ADD COLUMN IF NOT EXISTS license_id uuid UNIQUE;
