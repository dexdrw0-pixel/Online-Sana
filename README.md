# Sana Clinic Management

Offline-first clinic dashboard for managing patients, doctors, appointments,
inventory and analytics. Ships as a single installable desktop app with a
built-in, self-provisioning PostgreSQL database — no cloud services, no manual
database setup, and no internet required.

## Quick start

1. Run `Sana Clinic Management Setup.exe` and follow the installer wizard.
2. On first launch the app silently provisions a private PostgreSQL cluster inside
   the user's local data directory (`%APPDATA%\sana-dashboard`), applies schema
   migrations, and starts the API server — all automatically.
3. Sign up from the login screen; the new clinic is registered and ready to use
   immediately.

Data lives entirely on the local machine:

| Asset               | Location                                                 |
|---------------------|----------------------------------------------------------|
| Patient files       | `%APPDATA%\sana-dashboard\data\patient_files`             |
| Database cluster    | `%APPDATA%\sana-dashboard\pgdata`                          |
| DB credentials/port | `%APPDATA%\sana-dashboard\db-config.json`                  |

## Architecture

```
Browser (React SPA served via Vite)
        │  fetch / JSON  (loopback)
        ▼
Node/Express API server  (server/ — express + pg + bcryptjs)
        │  PostgreSQL wire protocol
        ▼
Local PostgreSQL 18  (bundled; auto-provisioned at first launch)
```

- **Electron**: `main.js` runs the API server **in-process** in packaged builds.
  A bundled PostgreSQL cluster (from `vendor/postgres`) is started at first launch
  and reused on subsequent starts.
- **Auth**: email + password. Credentials and bcrypt hashes live in `app_users`
  (replaces Supabase `auth.users`). Sessions are opaque bearer tokens stored in
  the `sessions` table. Approval gate: a clinic must have `is_active = true`
  before the owner can use the dashboard.
- **RLS**: enabled on every table but with no policies — the API server enforces
  clinic ownership by deriving `clinic_id` from the caller's session on every
  query. (The original 22 policies depended on Supabase's `auth.uid()`.)

## Local development

Requirements: Node 18+. No manual database setup needed — `npm run server`
uses `.env`'s `DATABASE_URL` when that PostgreSQL answers, otherwise it
self-provisions the bundled embedded cluster into `.sana-db/` (same binaries
and migrations as the packaged app, no admin rights required). Fully offline
either way.

```powershell
npm install
npm run server       # API on 127.0.0.1:4100 (external PG if up, else embedded)
npm run dev          # Vite on :5173
```

To force the external database (e.g. a PostgreSQL service on port `6666`),
make sure it is running and reachable via `.env`:

```powershell
# .env (untracked)
DATABASE_URL=postgresql://sana_app:<password>@127.0.0.1:6666/sana
API_PORT=4100
```

Lint: `npm run lint` · Production build: `npm run build`.

## Desktop build

`npm run electron:build` produces a self-contained NSIS installer (Vite build →
electron-builder with embedded PostgreSQL binaries from `vendor/postgres`).

Electron dev mode: `npm run electron:dev` (Vite + external API server + Electron).

## Migrations

| File | Purpose |
| --- | --- |
| `00001_init.sql` | Full baseline: `app_users`, 12 business tables, PK/FK/constraints, indexes, triggers, `book_appointment` RPC. |
| `00002_local_auth.sql` | `sessions` table (opaque bearer tokens). |
| `00008_license_activations.sql` | Hosted Supabase license project only: activation limits, `license_activations` ledger, and limit-aware activation/status RPCs. Run manually in the Supabase SQL Editor; it is not applied to the local SQLite schema. |
| `009_must_change_password.sql` | Sana Cloud only: adds `profiles.must_change_password`, protects it from direct user updates and adds the narrow self-clear RPC used after a password change. |

Manual license support operations (free one machine, free all machines, raise
the limit) live in `supabase/license_activation_reset.sql`.

`supabase/schema_dump.sql` is the schema-only pg_dump of the original hosted
project, kept as documentation/source-of-truth for column definitions.

Legacy hosted-era migrations (`00002_add_plan_to_clinics.sql`,
`00003_add_book_appointment_rpc.sql`) have been relocated to `supabase/legacy/`
and are superseded by `00001_init.sql`.

### What was intentionally not ported

- **n8n signup webhook** (`notify_n8n_on_clinic_signup`) — no Gmail alert
  locally.
- **RLS policies** — `auth.uid()`-specific; replaced by API-level enforcement.
- **~30 sanitized client RPCs** — unused by the current SPA.
- **`book_appointment` old overloads + client fallback** — only the modern
  signature exists locally.
- Supabase **Auth / Storage / webhooks / edge functions** — all replaced by the
  local server.

## Cloud admin password reset

After applying `supabase/migrations/009_must_change_password.sql`, an administrator can reset a cloud account with:

```powershell
$env:SUPABASE_URL = "https://<project>.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "<service-role key supplied by the administrator>"
node scripts/admin-reset-password.mjs 0555123456
```

The script reads those two variables from the current environment only (it never reads `.env`), asks for a typed `RESET` confirmation showing the clinic name and phone, generates a strong temporary password, applies it, marks the profile `must_change_password = true`, signs out every session, prints the temporary password once, and appends a password-free line to the git-ignored `scripts/.admin-actions.log`. Never paste the service-role key into source, `src/`, or a tracked file.

`node scripts/verify-accounts.mjs --reset` verifies the reset flow in two runs: first it creates two dummy accounts and prints activation/admin commands; after activation and an admin reset, re-run it and enter the temporary password when prompted. It checks that the old password fails, the temporary password works, the flag is true, and a normal user cannot set the flag on another profile.

## Notes

- Electron prefers `productName`, so packaged builds store user data in
  `%APPDATA%\Sana Clinic Management`. Renaming the app creates a fresh local
  profile; cloud data and uploaded files are unaffected.
- For production, PostgreSQL auth should remain in `scram-sha-256` mode.
- An older hosted Supabase project is no longer used. Its schema is preserved
  at `supabase/schema_dump.sql` for reference.
