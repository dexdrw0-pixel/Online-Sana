# Sana Cloud migration report

Branch: `cloud-supabase` (base `main` @ `01a12dd`)
Target project: `https://ejfzawyhudjxvrazvwqk.supabase.co`

This document describes the completed cloud data layer, what changed, what is
intentionally different from the offline build, and what still has to be
verified against a live database. It deliberately does **not** claim runtime or
RLS success that could not be tested — see "Verification status".

---

## 1. Scope

The offline build (`main`) is untouched. Branch `cloud-supabase` replaces only
the storage/transport layer:

| Before (offline) | After (cloud) |
| --- | --- |
| `better-sqlite3` database in Electron main | Supabase Postgres |
| Express-compatible local / LAN HTTP server | `supabase-js` queries + RPCs |
| Local file folder served over HTTP | Private Supabase Storage bucket + signed URLs |
| Local `sana_token` bearer token | Supabase Auth session (local marker mirrors it) |
| license key hashed/checked locally | `licenses` / `license_activations` tables + RPCs |

No page, route, component, icon, colour, layout, translation string, or feature
was added, removed, or restyled. `src/api.js` is unchanged; every page keeps
calling the same paths with the same request/response shapes.

---

## 2. Files changed / added

### Added

| File | Purpose |
| --- | --- |
| `supabase/migrations/001_init.sql` | Complete cloud schema, constraints, indexes, triggers, helper functions, atomic RPCs, license RPCs, RLS, grants, private Storage bucket + policies. Intended to be run **alone** in the SQL Editor. |
| `src/lib/cloudApi.js` | Supabase implementation of every URL-shaped API path previously served by the local HTTP server. |
| `src/lib/sessionStore.js` | Small `sana_token` local mirror (`getToken` / `setToken` / `clearToken` / `tokenQueryString`) so existing synchronous route guards keep working. |
| `scripts/migrate-sqlite-to-supabase.js` | Standalone, opt-in SQLite -> Supabase importer. Dry-run by default. |
| `.env.example` | Documents `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` without secrets. |
| `supabase/CLOUD_MIGRATION_REPORT.md` | This report. |

### Modified

| File | Change |
| --- | --- |
| `src/lib/apiClient.js` | Thin adapter preserving `apiFetch`, `getToken`/`setToken`/`clearToken`, `tokenQueryString`, `fileUrl`, `uploadFileUrl`, `API_BASE`, `FILE_BASE`, 401 handling and error shape; delegates transport to `cloudApi.cloudFetch`. |
| `src/lib/supabaseClient.js` | One configured `supabase-js` client built from `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. |
| `src/lib/license.js` | License cache/table RPCs plus Supabase Auth provisioning + password sign-in + session healing; local cache now also stores `auth_email` / `auth_secret`. |
| `src/context/AuthContext.jsx` | Bootstraps from the real Supabase session, listens to auth events, adopts the provisioned session, heals stale markers. |
| `src/context/ConnectionContext.jsx` | Cloud reachability polling via `apiFetch('/health')` instead of LAN address probing. |
| `main.js` | Cloud-mode Electron boot (`SANA_CLOUD`, default on): no first-run LAN `SetupGate`, no local SQLite/HTTP server. `SANA_CLOUD=0` restores the offline boot. |
| `.env` | Now holds the new project URL + publishable key. **Untracked from git on this branch** (still present locally). |

`.gitignore` already ignores `.env`, `.env.local`, `.sana-db/`.

---

## 3. Database schema (`001_init.sql`)

Wrapped in a single `begin; … commit;` transaction so a failure leaves the
project unchanged.

### Tables (18)

Platform tables:

- `licenses` — key hash, plan, status/start/expiry, activation limits.
- `license_activations` — one row per device fingerprint.
- `clinics` — tenant root (name, owner, phone, normalised email, address, plan, settings).
- `clinic_members` — `(clinic_id, user_id)` membership used by RLS and auth.

Tenant tables (all carry `clinic_id uuid not null references clinics(id) on delete cascade`):

- `patients`
- `doctors`
- `services`
- `appointments`
- `payments`
- `treatment_plans`
- `treatment_plan_items`
- `treatment_plan_status_history`
- `patient_notes`
- `patient_files`
- `inventory_items`
- `inventory_transactions`
- `conversations`
- `chat_messages`

Conventions:

- `uuid` primary keys (with `gen_random_uuid()` defaults where the app does not supply one).
- `timestamptz` for all timestamps.
- `numeric(12,2)` for money, with non-negative `CHECK`s where applicable.
- `jsonb` for flexible fields.
- Lowercased/trimmed `clinics.email` via `normalize_email()` trigger.
- `updated_at` maintenance via `touch_updated_at()` trigger.
- Cross-clinic integrity: composite foreign keys include `clinic_id`, so a
  child row cannot reference a parent in another clinic even with a forged id.

### Indexes

- Primary/unique keys.
- Explicit `clinic_id`-leading indexes on **every** tenant table (RLS predicate).
- Foreign-key and common filter indexes (appointment date/doctor, payment owner,
  plan status/doctor, conversation/message timestamps, inventory item, etc.).
- `patients.name_search` functional/trigram-style search column kept in sync by
  `set_patient_name_search()`.

### Triggers

| Trigger | Effect |
| --- | --- |
| `trg_clinics_normalize_email` | lower/trim clinic email |
| `trg_patients_name_search` | rebuild folded search text |
| `trg_inventory_items_touch` / `trg_treatment_plans_touch` / `trg_conversations_touch` | `updated_at` |
| `trg_apply_inventory_transaction` | applies stock delta atomically, rejects negative stock |
| `on_chat_message_insert` | bumps conversation timestamp |
| `trg_normalize_plan_item` | normalises plan item input |
| `trg_touch_plan_from_item` | bumps plan `updated_at` |
| `trg_validate_payment_owner` | payment owner must belong to same clinic |
| `trg_sync_appointment_paid` | keeps appointment paid flag in sync |

Initial Storage bucket row is inserted into `storage.buckets`.

---

## 4. Row Level Security

- RLS is **enabled and forced** on every table (`alter table … force row level security`).
- Membership is read through `public.current_clinic_id()`:
  - `security definer`
  - fixed `search_path = public, pg_temp`
  - resolves the caller's clinic from `clinic_members` by `auth.uid()`.
- Tenant policies are generated for all 14 tenant tables as:
  - `using (clinic_id = public.current_clinic_id())`
  - `with check (clinic_id = public.current_clinic_id())`
  - `to authenticated`
- `anon` has **no** tenant table privileges; `authenticated` gets
  `select/insert/update/delete` subject to the policies.
- `clinics`: members may `select`/`update` only their own clinic.
- `clinic_members`: a user may select their own membership row.
- `licenses` / `license_activations` / `clinics` / `clinic_members` also have
  explicit `to postgres` policies so `FORCE RLS` does not break the
  `security definer` license RPCs (the RPCs still enforce their own checks).
- License RPCs granted to `anon` (activation happens before a session exists);
  all tenant RPCs granted to `authenticated` only.

---

## 5. Functions / RPCs

Helper (internal):

- `fold_search(text)`
- `current_clinic_id()`
- `set_patient_name_search()` (trigger)
- `touch_updated_at()` (trigger)
- `normalize_email()` (trigger)
- `apply_inventory_transaction()` (trigger)
- `update_conversation_timestamp()` (trigger)
- `normalize_plan_item()` (trigger)
- `touch_plan_from_item()` (trigger)
- `validate_payment_owner()` (trigger)
- `sync_appointment_paid()` (trigger)

Atomic multi-step writes — `security invoker`, so RLS still applies:

| RPC | Replaces |
| --- | --- |
| `book_appointment(...)` | POST `/appointments` booking (slot/working-hours/overlap validation) |
| `update_appointment(p_appointment_id uuid, p_patch jsonb)` | PATCH `/appointments/:id` (status normalisation, re-validation, audit timestamps, `SLOT_UNAVAILABLE:` errors) |
| `find_or_create_patient(name, phone)` | patient lookup/creation during booking |
| `record_payment(...)` | POST payment |
| `update_payment(...)` | PATCH payment |
| `void_payment(p_payment_id uuid)` | soft-void payment |
| `create_plan_with_items(...)` | plan + items insert |
| `update_plan(...)` | plan update |
| `list_clinic_plans(p_status, p_doctor_id, p_q)` | plan list + search/filter (SQL-side, returns `setof jsonb`) |
| `log_inventory_transaction(...)` | stock change + ledger row |
| `complete_overdue_appointments(p_today, p_now)` | bulk "complete overdue" action |

License RPCs (`security definer`):

- `activate_license(p_key_hash, p_device_fingerprint)`
- `check_license_status(p_license_id, p_device_fingerprint)`
- `link_license_to_clinic(p_license_id, p_clinic_name, p_owner_name, p_device_fingerprint)`
- `provision_license_account(p_license_id, p_device_fingerprint, p_secret, p_clinic_name, p_owner_name, p_plan)`

---

## 6. Storage

- Private bucket `patient-files` (`public = false`, 20 MB limit, PDF/PNG/JPEG/SVG).
- Object path: `<clinic_id>/<file_id><ext>`; `patient_files.stored_name` and
  `file_url` store that path.
- Policies require `(storage.foldername(name))[1] = current_clinic_id()::text`
  for select/insert/update/delete.
- `cloudApi` signs URLs server-side (TTL 1 hour) when listing files and returns
  an absolute `file_url`; `fileUrl()` passes absolute URLs through unchanged.
- If signing fails, `file_url` is `null` and the existing UI hides the link.

---

## 7. Auth and license flow

1. User enters a license key on the existing Activation screen.
2. `license.js` hashes the key and calls `activate_license`, then
   `link_license_to_clinic` if needed.
3. `provision_license_account` creates or binds a synthetic Supabase Auth user
   `license-<uuid>@sana.local` with a generated secret, stores the license id in
   `app_metadata`/membership, and returns the login email/secret.
4. The app signs in with `signInWithPassword`; the real Supabase session becomes
   the auth state. `sana_token` only mirrors the access token for synchronous
   route guards.
5. `RequireValidLicense` / activation healing checks the real session, re-signs
   in if the marker is stale, and logs out exactly as before.

No login/signup screens were added; the UI flow is unchanged.

---

## 8. Migration script

`scripts/migrate-sqlite-to-supabase.js`:

- Never launched by the app.
- Defaults to dry-run; writes only with `--apply`.
- Requires `SUPABASE_URL` (or `VITE_SUPABASE_URL`) and
  `SUPABASE_SERVICE_ROLE_KEY` in the environment for writes. Credentials are
  never hardcoded.
- Preserves ids, upserts in FK order (idempotent), converts SQLite integer cents
  to numeric dinars, uploads patient files to the clinic-prefixed Storage path,
  and compensates inventory rows if a later step fails.
- Options: `--db`, `--data-dir`, `--license`, `--skip-files`, `--apply`, `--yes`,
  `--batch`, `--dry-run`, `--help`.
- Does not migrate `app_users`/sessions (cloud auth is Supabase Auth); audit
  columns that referenced a local user become `NULL`.

---

## 9. Intentional behaviour differences

These are the only known deltas. None change visible layout/text/flow.

1. **LAN / device pairing UI is inert.** `Setup.jsx`, the Settings "Server" tab,
   and pairing wording remain in source and are untouched. In cloud mode the
   first-run `SetupGate` is skipped, `Settings` uses mode `'cloud'`, and the
   Server tab is hidden. `/lan/devices` and `/pairing/*` are not implemented in
   `cloudApi` because they are unreachable in cloud mode.
2. **Connection banner wording.** `ConnectionContext` can only report
   `connected` / `unavailable`. The existing "unavailable" text is LAN-oriented;
   it is reused unchanged for cloud outages.
3. **Payment/plan history author names.** The cloud schema has no `app_users`
   display names. `created_by_name` is filled from `clinic_members` for the
   current user and is `null` otherwise (offline could show any local user).
4. **Appointment edits re-validate the slot.** `update_appointment` checks
   working hours/overlap when the date/time/doctor/service changes. The offline
   PATCH did not. User-visible error text uses the same
   `SLOT_UNAVAILABLE:` convention.
5. **Plan search/filter runs in Postgres.** `list_clinic_plans` applies status,
   doctor and `q` server-side (limit 300). Previously the client filtered after
   fetching up to 300 rows, so the same query can now return different (more
   correct) matches.
6. **File links are short-lived signed URLs** instead of permanent local HTTP
   URLs. Same click-to-open UX; a link older than 1 hour must be refreshed by
   reloading the list.
7. **Cloud mode default.** Electron boots in cloud mode unless `SANA_CLOUD=0`.
   The offline implementation still exists for `main`.
8. **Network failures** surface through the existing error/toast paths with a
   "Cannot reach Sana Cloud…" message; no new UI was added.
9. **Multiple devices on one license** share the synthetic Auth account. Session
   healing re-provisions before signing in, but a failed provisioning after a
   password rewrite can require one retry.

---

## 10. Assumptions

- The target project is empty of app tables (it currently has none) and
  `001_init.sql` is applied **alone**. Do **not** run
  `supabase db push`: the legacy `00001`–`00008` migrations are incompatible
  with the new schema.
- `postgres` remains the table owner/definer role.
- Only the anon/publishable key ships in `.env`; `service_role` is used solely
  by the migration script in a local shell.
- Dinar amounts are stored directly (no cents conversion at the cloud boundary).
- One clinic per activated license account; a license can be linked to a clinic
  once through `link_license_to_clinic`.
- `provision_license_account` writes to `auth.users`/`auth.identities` as the
  `postgres` role. This is granted to `anon` but validates license status,
  activation fingerprint and secrets before creating anything. If direct
  `auth` writes are blocked in a future project configuration, move this RPC
  behind an Edge Function using `service_role`; the app contract stays the
  same.

---

## 11. Verification status

Performed locally:

- `npm.cmd run lint` — passes (only pre-existing warnings).
- `npm.cmd run build` — succeeds (Vite production build).
- `001_init.sql` parsed end-to-end with a real PostgreSQL grammar parser
  (`@pgsql/parser`) — "SQL PARSE OK".
- Every `cloudApi` `.rpc()` name and every `.from()` table was checked against
  `001_init.sql`, including execute grants.
- Migration script CLI smoke-tested (`--help`, argument parsing, dry-run gate).

**Not yet verified (blocked on credentials/live schema):**

- Applying `001_init.sql` to the target project (no DDL/service-role access
  from this environment; no `SUPABASE_ACCESS_TOKEN`).
- Runtime testing of every page, booking/cancel/update, payments, plans, notes,
  files/signed URLs, language switching and dark mode against the live cloud.
- RLS isolation with two clinics (clinic A cannot read/update/delete/download
  clinic B data).
- Supabase advisors (`supabase db advisors` / dashboard).
- End-to-end `scripts/migrate-sqlite-to-supabase.js` (needs
  `SUPABASE_SERVICE_ROLE_KEY` and the live schema; a local SQLite DB exists at
  `.sana-db/sana.sqlite` for a dry-run once available).

Do not treat the cloud path as production-verified until those steps pass.

---

## 12. Setup checklist

1. In the target project SQL Editor, run `supabase/migrations/001_init.sql`.
2. Seed a license row (key hash must match what `license.js` hashes) or use the
   existing license-provisioning SQL.
3. Ensure `.env` contains:
   ```
   VITE_SUPABASE_URL=https://ejfzawyhudjxvrazvwqk.supabase.co
   VITE_SUPABASE_ANON_KEY=<publishable key>
   ```
4. `npm.cmd run build` and launch; activate with the license key.
5. Walk every page; create a second clinic + member and confirm cross-clinic
   reads/writes/downloads are denied.
6. Run available Supabase advisors.
7. Optional: `node scripts/migrate-sqlite-to-supabase.js --dry-run`, then
   `--apply` with `SUPABASE_SERVICE_ROLE_KEY` set, against a test project first.

## 13. Rollback

- Switch back to `main` for the offline build.
- The cloud branch only adds files and replaces the data-layer modules; no
  offline schema or local files were deleted.
- The migration script is one-way by design; take a database backup before
  `--apply`.
