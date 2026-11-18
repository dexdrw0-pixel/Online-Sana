# Sana Cloud — Account & Approval Migration

Replaces license-key access with real Supabase accounts, admin approval, and
database-enforced access control. The old license data is intentionally kept.

- Migration: `supabase/migrations/002_accounts.sql`
- Verification script: `scripts/verify-accounts.mjs`
- Prerequisite: `supabase/migrations/001_init.sql`

---

## 1. What changed in the app

### New access flow

| Route | Screen |
| --- | --- |
| `/login` | Email or phone + password sign-in |
| `/signup` | Full name, clinic name, email or phone, password + confirmation |
| `/pending` | "Account pending activation" + **Check again** + **Log out** || `/suspended` | "Account suspended, contact support" + **Check again** + **Log out** |
| `/expired` | "Subscription expired, contact support" + **Check again** + **Log out** |
| `/dashboard`, `/calendar`, … | Existing app, only for `active` accounts |

`/activate` and `/setup` no longer exist as routes. The landing page "Log in"
links go to `/login`; "Get started" goes to `/signup`.

The sign-in/sign-up screens reuse the existing colours, fonts, cards, buttons
and motion used by the old activation screen. The three status screens are
translated in EN/AR/FR and use the same light/dark theme.

### Approval is clinic-level

As of `004_clinic_activation.sql`, every signup creates its clinic with
`is_active = false`. The owner sees `/pending` until you run
`update public.clinics set is_active = true where id = '<CLINIC_UUID>'`. That
single flip approves the whole clinic and promotes its pending profiles to
`active`. Individual members can still be suspended, and per-account
subscription expiry still applies.

`accountState()` reads the embedded `clinic.is_active` from the profile query,
so **Check again** switches from `/pending` to the dashboard without a restart.

### Account state

`AuthContext` now exposes `profile`, `accountStatus`
(`loading | signedOut | pending | suspended | expired | active`),
`refreshAccount()` and `logout()`.

- The Supabase session is persisted between launches (`persistSession: true`).
- Tenant data (`/auth/me`, clinics, patients, …) is requested only when the
  account state is `active`.
- Pending/suspended/expired states never call tenant endpoints.
- Logout exists in the existing sidebar and profile menu, and clears the
  Supabase session.

### Phone accounts

- Accepted inputs: `05/06/07XXXXXXXX`, `+213XXXXXXXXX`, `00213XXXXXXXXX`,
  `213XXXXXXXXX`, and the bare 9-digit mobile form.
- Stored/compared as `213XXXXXXXXX`.
- Supabase Auth still needs an email, so the account uses
  `<normalized_phone>@phone.sana.app` under the hood.
- The user only sees "phone number".
- The real phone is stored in `profiles.phone`.
- Phone password resets are manual: the UI says "Contact admin to reset your
  password". Email accounts use Supabase's reset email.

### Removed license UI/logic

- Deleted: `src/pages/Activate.jsx`, `src/pages/ClinicSetup.jsx`,
  `src/lib/license.js`.
- Removed all imports of them from `App.jsx`, `main.jsx`, `Layout.jsx`,
  `TopBar.jsx`, `Landing.jsx`, `Settings.jsx`.
- `Settings` now derives the subscription badge from `profile.status` and
  `profile.subscription_expires_at` instead of the local license cache.
- The old `licenses` / `license_activations` tables and their data are **not
  dropped**. The old license RPCs are revoked from `anon`/`authenticated` so
  they cannot mint accounts anymore.
- `main.js` still has the old license IPC handler. It is unused by the renderer
  and harmless; it was left alone to avoid touching unrelated desktop code.

---

## 2. Files

### Added

| File | Purpose |
| --- | --- |
| `supabase/migrations/002_accounts.sql` | Profiles, signup trigger, RLS, Storage, admin snippets |
| `supabase/migrations/003_drop_chat_tables.sql` | Drops the unused `conversations` / `chat_messages` tables |
| `supabase/migrations/004_clinic_activation.sql` | Moves approval to `clinics.is_active` |
| `src/lib/accountConfig.js` | `SUPPORT_CONTACT`, `PHONE_EMAIL_DOMAIN` |
| `src/lib/account.js` | Phone normalisation, signup/signin/reset, profile/status helpers |
| `src/components/auth/AuthLayout.jsx` | Shared auth shell matching the old activation design |
| `src/components/auth/MethodToggle.jsx` | Email / phone segmented control |
| `src/pages/Login.jsx` | Sign-in + forgot-password flow |
| `src/pages/Signup.jsx` | Account creation |
| `src/pages/AccountStatus.jsx` | Pending / suspended / expired screens |
| `scripts/verify-accounts.mjs` | Anon-key-only RLS verification script |

### Modified

| File | Change |
| --- | --- |
| `src/App.jsx` | New auth/status routes, status-aware root redirect |
| `src/main.jsx` | Removed license hydration; mounts the app directly |
| `src/context/AuthContext.jsx` | Account/profile bootstrap and status states |
| `src/components/RequireValidLicense.jsx` | Routes by account status; filename kept |
| `src/components/Layout.jsx` | Removed license cache; logout uses Supabase |
| `src/components/TopBar.jsx` | Removed license cache; logout uses Supabase |
| `src/pages/Landing.jsx` | `/activate` → `/login` / `/signup` |
| `src/pages/Settings.jsx` | Subscription badge from profile |
| `src/lib/apiClient.js`, `src/lib/supabaseClient.js`, `src/context/StatsContext.jsx` | Comment/wording clean-up only |
| `src/locales/{en,ar,fr}/translation.json` | New `auth.*` strings |
| `.gitignore` | Ignores the verify script's local credentials file |

### Deleted

- `src/pages/Activate.jsx`
- `src/pages/ClinicSetup.jsx`
- `src/lib/license.js`

---

## 3. Database migrations (`002_accounts.sql`, `003_drop_chat_tables.sql`, `004_clinic_activation.sql`)

Run `002` **after** `001_init.sql`, then `003`, then `004`, in the Supabase SQL
Editor. Do not use `supabase db push`. `003` only drops the unused
`conversations` and `chat_messages` tables (and their trigger function); nothing
in the app uses them. `004` moves approval to `clinics.is_active`.

### Schema

`public.profiles`:

| Column | Notes |
| --- | --- |
| `id` | `auth.users(id)`, primary key, cascade delete |
| `clinic_id` | References `clinics(id)` |
| `role` | `owner` / `staff`, default `owner` |
| `full_name` | |
| `email` | Lower-cased; unique when not null |
| `phone` | `213XXXXXXXXX`; unique when not null |
| `status` | `pending` / `active` / `suspended`, default `pending`; only `suspended` blocks access |
| `activated_at` | Auto-set on first transition to active |
| `subscription_expires_at` | Null = no expiry |
| `created_at` | |

`public.clinics.is_active boolean not null default false` — the approval switch
added by `004`. New clinics are inactive until you set it to `true`.

Unique indexes: `lower(email)` and `phone`.

### Signup trigger

`on_auth_user_created` on `auth.users` (SECURITY DEFINER, fixed
`search_path`) creates, in one transaction:

1. the `clinics` row,
2. the `profiles` row with `role = 'owner'` and `status = 'pending'`,
3. the `clinic_members` row (keeps `cloudApi.getContext()` working).

The client passes only `full_name`, `clinic_name` and the normalised phone in
signup metadata. It cannot choose `status`, `role` or `clinic_id`.

### Two accounts on one clinic (manual, no UI)

Every signup creates a **new** clinic, so two accounts are two clinics by
default. The tenant gate is `clinic_members` (via `current_clinic_id()`), so
moving an assistant onto the owner's clinic gives them the same patients,
appointments and files:

```sql
begin;

update public.clinic_members
   set clinic_id = '<OWNER_CLINIC_ID>', role = 'staff', is_active = true
 where user_id = '<ASSISTANT_USER_ID>';

update public.profiles
   set clinic_id = '<OWNER_CLINIC_ID>', role = 'staff'
 where id = '<ASSISTANT_USER_ID>';

-- Remove the empty clinic auto-created at their signup. Must run after the
-- updates above, otherwise the cascade deletes the assistant's profile.
delete from public.clinics c
 where c.id = '<ASSISTANT_AUTO_CLINIC_ID>'
   and not exists (select 1 from public.patients p where p.clinic_id = c.id);

commit;
```

Once the owner's clinic has `is_active = true`, the assistant gets access too
(approval is clinic-wide). Caveats:

- `role` is **not** enforced by RLS: `staff` can write exactly like `owner`.
- A per-member `status = 'suspended'` or an expired
  `profiles.subscription_expires_at` still blocks that one person.
- There is no invite flow, and no in-app way to move an account between clinics.

### Access helper

Since `004_clinic_activation.sql`, approval lives on the clinic. `public.is_account_active()` returns true only when:

```sql
-- caller's clinic (from clinic_members / current_clinic_id())
clinics.is_active = true
-- and the member is not individually suspended
and profiles.status <> 'suspended'
-- and the member's subscription is current
and (profiles.subscription_expires_at is null
     or profiles.subscription_expires_at > now())
```

`profiles.status = 'pending'` no longer blocks: the clinic flag is the
approval. Activating a clinic promotes its pending profiles to `active` and
stamps `activated_at` automatically.

### RLS

Every tenant table now has a single policy:

```sql
using (clinic_id = public.current_clinic_id() and public.is_account_active())
with check (clinic_id = public.current_clinic_id() and public.is_account_active())
```

Covered tables: `patients`, `doctors`, `services`, `appointments`, `payments`,
`treatment_plans`, `treatment_plan_items`, `treatment_plan_status_history`,
`patient_notes`, `patient_files`, `inventory_items`, `inventory_transactions`.

Also gated by `is_account_active()`:

- `clinics` update (settings changes require an active clinic)
- `clinic_members` select
- all four `storage.objects` policies for the private `patient-files` bucket

`clinics` **select** is intentionally looser: `id = current_clinic_id()` without
the active check, so a pending member can read their own clinic's `is_active`
and the app can render the correct locked screen. It exposes only their own
clinic row.

`current_clinic_id()` remains SECURITY DEFINER so RLS can still resolve the
tenant even though `clinic_members` is gated.

### Profiles security

- A user can `SELECT` only their own row (the pending screen needs this).
- A user can `UPDATE` only their own row.
- Column grants allow only `full_name`.
- A `protect_profile_fields` trigger raises an error if `status`, `role`,
  `clinic_id`, `activated_at`, `subscription_expires_at`, `email`, `phone` or
  `created_at` changes for a non-admin.
- `postgres` / `supabase_admin` / `service_role` are exempt so the admin
  snippets and Dashboard Table Editor work.
- No insert/delete policy or grant exists for normal users.

### Admin snippets

The complete copy-paste block is at the top of
`supabase/migrations/004_clinic_activation.sql`:

- list clinics waiting for approval
- approve a clinic (`update clinics set is_active = true`)
- lock a clinic again
- give the owner a subscription end date
- suspend or restore one member
- extend a subscription

Per-user snippets for the earlier profile-based flow are still in
`002_accounts.sql`, but approval is now the clinic flag. There is no admin panel
in the app by design.

---

## 4. Supabase dashboard settings you must change manually

1. **Disable email confirmation**
   `Authentication → Providers → Email → "Confirm email" = OFF`.
   Without this, signup does not return a session and the account lands on the
   "email confirmation still enabled" error instead of Pending.

2. **Set the Site URL / redirect URLs**
   `Authentication → URL Configuration`.
   The reset-password email uses the Site URL (and an allowed redirect URL).
   Set them to the URL where the dashboard is served.

3. **SMTP (only for email password resets)**
   `Authentication → Emails / SMTP`.
   If SMTP is not configured, Supabase's reset email may not be delivered.
   Phone resets do not use email; they are manual.

4. **Review Auth rate limits**
   `Authentication → Rate Limits`.
   Brute-force protection relies on Supabase Auth, not app code. Review:
   - email/password sign-in rate limit
   - sign-up rate limit
   - token refresh rate limit
   - "Rate limit email sends" if reset emails are enabled
   Consider enabling CAPTCHA if you expose signup publicly.

5. **Keep the `patient-files` bucket private**
   It is created private by `001_init.sql`. Do not make it public.

No `service_role` key is used anywhere in the app or the verification script.
Only the publishable/anon key is used.

---

## 5. Behaviour differences

| Before | Now |
| --- | --- |
| A license key unlocked the app | An account is created in `pending`; the admin activates it |
| `/activate` + `/setup` | `/login`, `/signup`, `/pending`, `/suspended`, `/expired` |
| Local license cache decided access | Supabase session + `profiles` row decides access |
| License expiry screen | Subscription-expiry screen driven by `subscription_expires_at` |
| No logout in cloud mode? | Logout in sidebar and profile menu |
| License key errors | Supabase auth errors mapped to EN/AR/FR messages |
| Access checked only by the UI | RLS denies all tenant data while pending/suspended/expired |

The rest of the dashboard (pages, styling, colours, charts, translations,
dark/light mode) is unchanged.

---

## 6. Verification status

### Passed locally

- `npm.cmd run build` — successful.
- `npm.cmd run lint` — no errors (only pre-existing warnings; the new
  `AuthContext` has the same fast-refresh warning as the other contexts).
- `002_accounts.sql`, `003_drop_chat_tables.sql` and
  `004_clinic_activation.sql` parsed successfully with `@pgsql/parser`
  (PostgreSQL 15).
- All three locale JSON files parse and contain the same 61 `auth.*` keys.
- `node --check scripts/verify-accounts.mjs` — syntax OK.
- No remaining references to `lib/license`, `readLicense`, `clearLicense`,
  `/activate` or `clinic_setup_complete` in `src/`.

### Passed against the live project

Target: `https://ejfzawyhudjxvrazvwqk.supabase.co`, using only the
publishable/anon key (no `service_role` anywhere). `001_init.sql`,
`002_accounts.sql` and `003_drop_chat_tables.sql` are applied.

`node scripts/verify-accounts.mjs` — **48 passed, 0 failed** (one email account
and one phone account created through the real signup endpoint):

- signup created a `pending` profile and a linked clinic for both methods;
- all 14 tenant tables returned 0 rows (no rows leaked);
- Storage `patient-files` returned 0 objects;
- an insert into `patients` was denied;
- self-updates of `status`, `role`, `clinic_id`, `activated_at` and
  `subscription_expires_at` were all rejected;
- updating `full_name` still worked.

This was confirmed again after the last signup retry, so the "Confirm email =
off" setting is in effect.

These runs covered 14 tenant tables. `003_drop_chat_tables.sql` then removed the
unused `conversations` / `chat_messages` tables, and the script now checks the
remaining 12.

Those runs used the profile-based approval from `002`. `004` moved approval to
`clinics.is_active` and the script now asserts the clinic switch and the
impossibility of self-approving a clinic; the live re-run after `004` is noted
at the end of this section.

`node scripts/verify-accounts.mjs --isolation` after the admin activation
`UPDATE` — **9 passed, 0 failed**:

- both accounts became active;
- each clinic inserted and read its own patient;
- clinic B could not read, update or delete clinic A's patient (0 rows / no
  rows affected);
- clinic B could not read clinic A's profile;
- clinic A could still read its own patient (proves the denials above are real
  isolation, not a blanket failure).

`node scripts/verify-accounts.mjs --locked=suspended` — **14 passed, 0 failed**:

- both accounts could still sign in, so the app can show the status screen;
- both resolved to the `suspended` state;
- all 14 tenant tables returned 0 rows and Storage returned 0 objects;
- tenant inserts were denied;
- self-reactivation (`status='active'`, clearing the expiry) was rejected.

`node scripts/verify-accounts.mjs --locked=expired` after setting
`subscription_expires_at` in the past — **14 passed, 0 failed**, with the same
lockdown plus `status='active'` + past expiry correctly mapping to `expired`.

`accountState()` from `src/lib/account.js` was also exercised directly against
8 fixtures (no profile, pending, suspended, active with null/future expiry,
active with past/exact-now expiry) — **8/8** mapped to the expected screens.

Not verified automatically: the visual appearance of the pending/suspended/
expired screens. Their data dependency (own profile being readable while
locked) is covered above; the screens themselves still deserve one manual look.

Manual end-to-end check (reported after `004`): two separate accounts were
created end-to-end in the app, and appointments created in the first account
were not visible in the second. That confirms the clinic isolation in the real
UI, not just through the script.

### How to verify after applying 001 and 002

1. Apply `001_init.sql`, `002_accounts.sql`, `003_drop_chat_tables.sql`, then
   `004_clinic_activation.sql` in the SQL Editor.
2. Turn off "Confirm email" and review rate limits (section 4).
3. From the repository root:

   ```powershell
   node scripts/verify-accounts.mjs
   ```

   This creates one email test account and one phone test account, then asserts
   for both:
   - the profile is `pending` and its clinic exists;
   - the clinic starts with `is_active = false`;
   - every tenant table returns 0 rows or is denied;
   - Storage returns 0 objects or is denied;
   - a tenant insert is denied;
   - `status`, `role`, `clinic_id`, `activated_at` and
     `subscription_expires_at` cannot be self-updated;
   - the account cannot activate its own clinic;
   - `full_name` can be updated.

   It prints the exact `UPDATE` to approve both test clinics, plus cleanup SQL.

4. Run the printed clinic approval, then:

   ```powershell
   node scripts/verify-accounts.mjs --isolation
   ```

   This signs both accounts in and asserts:
   - both clinics are approved and both accounts are active;
   - each can insert its own patient;
   - neither can read, update or delete the other clinic's patient;
   - neither can read the other's profile;
   - each can still read its own data.

5. Manual suspend/expiry check (SQL Editor):

   ```sql
   -- suspend
   update public.profiles set status = 'suspended' where id = '<AUTH_USER_UUID>';

   -- expire
   update public.profiles
      set status = 'active', subscription_expires_at = now() - interval '1 day'
     where id = '<AUTH_USER_UUID>';
   ```

   Then run the matching automated check:

   ```powershell
   node scripts/verify-accounts.mjs --locked=suspended   # expect locked state + 0 rows
   node scripts/verify-accounts.mjs --locked=expired     # after the expire UPDATE
   ```

   Clinic switch check (the new approval gate):

   ```sql
   update public.clinics set is_active = false
    where id in ('<CLINIC_A_UUID>', '<CLINIC_B_UUID>');
   ```

   ```powershell
   node scripts/verify-accounts.mjs --locked=clinic      # both go back to pending
   ```

   Each asserts the account resolves to the locked state, the user can still
   sign in (so the app can show the status screen), every tenant table returns
   0 rows, Storage is empty, writes are denied, and the account cannot
   reactivate itself or its clinic. Press **Check again** in the app to confirm
   the UI shows the locked screen.

6. Clean up the test accounts with the SQL printed by the script.

---

## 7. Known limitations

- The migration does not backfill `profiles` for `auth.users` that existed
  before `002`. The target project has no schema yet, so there is nothing to
  backfill. If you apply this to a database that already has license-era auth
  users, create pending profiles for them manually before announcing the
  account login.
- Two users from the same clinic are not supported by the UI. The schema has
  `role = 'staff'` and `clinic_members`, but signup always creates one owner
  per account. Adding staff is an admin/SQL task.
- Changing `phone` or `email` after signup is intentionally blocked
  (`full_name` only). Changing a phone would desync the synthetic login email.
- Supabase Auth's rate limits are the only brute-force protection; there is no
  app-level lockout counter.
