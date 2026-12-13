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
| `/login` | Phone number + password sign-in |
| `/signup` | Full name, clinic name, phone number, subscription plan, password + confirmation |
| `/pending` | "Account pending activation" + requested plan + **Check again** + **Log out** |
| `/suspended` | "Account suspended, contact support" + **Check again** + **Log out** |
| `/expired` | "Subscription expired, contact support" + **Check again** + **Log out** |
| `/dashboard`, `/calendar`, … | Existing app, only for active, unexpired accounts |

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

`005_phone_plans.sql` keeps that switch and also mirrors it: setting
`profiles.status = 'active'` approves the profile's clinic in the same
transaction, so activating from the profile table (or the Table Editor) works
too. `is_account_active()` requires **both** an active clinic and an active,
unexpired profile.

`accountState()` reads the embedded `clinic.is_active` and `status` from the
profile query, so **Check again** switches from `/pending` to the dashboard
without a restart.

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

### Phone accounts (the only account type)

- Accepted inputs: `05/06/07XXXXXXXX`, `+213XXXXXXXXX`, `00213XXXXXXXXX`,
  `213XXXXXXXXX`, and the bare 9-digit mobile form.
- Stored/compared as `213XXXXXXXXX`.
- Supabase Auth still needs an email, so the account uses
  `<normalized_phone>@phone.sana.app` under the hood.
- The user never sees or types an email.
- All email fields and the email/password reset flow were removed from login,
  signup and forgot-password.
- The real phone is stored in `profiles.phone`, with a unique index.
- Password resets are manual: the UI says "Contact support to reset your
  password" and shows `SUPPORT_CONTACT`. There is no in-app reset flow.
- The database trigger also rejects any new auth user whose email is not
  `<normalized_phone>@phone.sana.app`, so bypassing the UI cannot create an
  email account.

### Subscription plans

- Signup asks for 1 month, 6 months or 12 months (default: 1 month).
- Labels and optional price text live in `src/lib/plans.js` only.
- The choice is sent as `requested_plan` in signup metadata and validated by
  the auth trigger against the whitelist; anything invalid becomes `1_month`.
- The client cannot send `status`, `role`, `clinic_id`, `activated_at` or
  `subscription_expires_at`: the trigger ignores them and always inserts
  `pending` with NULL dates.
- On the first transition to `status = 'active'`, a BEFORE UPDATE trigger fills
  `plan`, `activated_at = now()` and
  `subscription_expires_at = activated_at + plan interval`.
- Reactivating an account that was already activated does **not** reset the
  dates. Values you type in the same UPDATE are kept.
- The pending screen shows "Requested plan: …" and "Your subscription starts
  when the administrator activates your account."
- Settings shows the plan, status and "Active until <date>" in the existing
  subscription card.
- A toast warns once per session when 7 days or fewer remain.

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
| `supabase/migrations/005_phone_plans.sql` | Phone-only signup, requested/active plan, database-filled dates |
| `src/lib/accountConfig.js` | `SUPPORT_CONTACT`, `PHONE_EMAIL_DOMAIN` |
| `src/lib/phone.js` | Algerian phone normalisation (shared with the verifier) |
| `src/lib/plans.js` | Plan ids and editable labels/prices |
| `src/lib/account.js` | Phone signup/signin, profile/status helpers |
| `src/components/auth/AuthLayout.jsx` | Shared auth shell matching the old activation design |
| `src/components/auth/PlanSelector.jsx` | 1 / 6 / 12-month selector |
| `src/pages/Login.jsx` | Phone sign-in + manual-reset message |
| `src/pages/Signup.jsx` | Account creation with plan |
| `src/pages/AccountStatus.jsx` | Pending / suspended / expired screens |
| `scripts/verify-accounts.mjs` | Anon-key-only RLS verification script |

### Modified

| File | Change |
| --- | --- |
| `src/App.jsx` | New auth/status routes, status-aware root redirect |
| `src/main.jsx` | Removed license hydration; mounts the app directly |
| `src/context/AuthContext.jsx` | Account/profile bootstrap and status states |
| `src/components/RequireValidLicense.jsx` | Routes by account status; filename kept |
| `src/components/Layout.jsx` | Expiry reminder toast |
| `src/components/TopBar.jsx` | Removed license cache; logout uses Supabase |
| `src/pages/Landing.jsx` | `/activate` → `/login` / `/signup` |
| `src/pages/Settings.jsx` | Subscription card shows plan, status and expiry |
| `src/lib/apiClient.js`, `src/lib/supabaseClient.js`, `src/context/StatsContext.jsx` | Comment/wording clean-up only |
| `src/locales/{en,ar,fr}/translation.json` | Phone/plan strings; email login strings removed |
| `.gitignore` | Ignores the verify script's local credentials file |

### Deleted

- `src/pages/Activate.jsx`
- `src/pages/ClinicSetup.jsx`
- `src/lib/license.js`
- `src/components/auth/MethodToggle.jsx` (email/phone switch is gone)

---

## 3. Database migrations (`002_accounts.sql`, `003_drop_chat_tables.sql`, `004_clinic_activation.sql`, `005_phone_plans.sql`)

Run `002` **after** `001_init.sql`, then `003`, then `004`, then `005`, in the
Supabase SQL Editor. Do not use `supabase db push`. `003` only drops the unused
`conversations` and `chat_messages` tables (and their trigger function); nothing
in the app uses them. `004` moves approval to `clinics.is_active`. `005` makes
signup phone-only, adds the plan columns and fills the dates on activation.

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
| `status` | `pending` / `active` / `suspended`, default `pending`; `active` is required for access, `suspended` blocks one member |
| `requested_plan` | `1_month` / `6_months` / `12_months`, NOT NULL, default `1_month` (added by `005`) |
| `plan` | The active plan, NULL until first activation (added by `005`) |
| `activated_at` | Auto-set on first transition to active |
| `subscription_expires_at` | Auto-set to `activated_at + plan interval`; NULL before activation |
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

The client passes only `full_name`, `clinic_name`, the normalised phone and
`requested_plan` in signup metadata. It cannot choose `status`, `role`,
`clinic_id`, `activated_at` or `subscription_expires_at`; the trigger always
inserts `pending` with NULL dates. An invalid `requested_plan` becomes
`1_month`. The trigger also rejects an auth email that is not
`<normalized_phone>@phone.sana.app`, and rejects an invalid/missing phone.

### Dates on activation

`apply_plan_on_activation` is a BEFORE UPDATE trigger. On the first transition
to `status = 'active'` (when `activated_at` was NULL) it sets:

```sql
plan                  = requested_plan        -- unless you supplied a plan
activated_at          = now()                 -- unless you supplied one
subscription_expires_at = activated_at + plan_interval(plan)  -- unless supplied
```

`plan_interval` is `1 month`, `6 months` or `12 months`. Suspending and
reactivating later does not touch the dates. The whole clock starts on
activation, never at signup.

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

`public.is_account_active()` (updated by `005`) returns true only when:

```sql
-- caller's clinic (from clinic_members / current_clinic_id())
clinics.is_active = true
-- and the profile is active
and profiles.status = 'active'
-- and the member's subscription is current
and (profiles.subscription_expires_at is null
     or profiles.subscription_expires_at > now())
```

Two equivalent admin actions grant access:

- `update clinics set is_active = true` promotes pending profiles to `active`
  (004 trigger), which then fills the dates (005 trigger);
- `update profiles set status = 'active'` fills the dates and approves the
  clinic (005 trigger).

Suspending one member (`status = 'suspended'`) or letting the subscription
expire blocks that person even while the clinic is active.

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
  `clinic_id`, `requested_plan`, `plan`, `activated_at`,
  `subscription_expires_at`, `email`, `phone` or `created_at` changes for a
  non-admin.
- `postgres` / `supabase_admin` / `service_role` are exempt so the admin
  snippets and Dashboard Table Editor work.
- No insert/delete policy or grant exists for normal users.

### Admin snippets

The complete copy-paste block is at the top of
`supabase/migrations/005_phone_plans.sql`:

- list accounts waiting for activation (with phone + requested plan)
- activate an account (`update profiles set status = 'active'`) — dates fill
  themselves
- approve the whole clinic instead
- renew/extend by 1, 6 or 12 months from the current expiry or from now
- change a plan
- suspend / reactivate
- list accounts expiring in the next 14 days

The earlier clinic snippets are still in `004_clinic_activation.sql`. There is
no admin panel in the app by design.

---

## 4. Supabase dashboard settings you must change manually

1. **Disable email confirmation**
   `Authentication → Providers → Email → "Confirm email" = OFF`.
   Signup still uses Supabase's email+password under the hood (with the
   synthetic `<phone>@phone.sana.app` address), so if confirmation is ON,
   signup does not return a session and the account lands on the "confirmation
   still enabled" error instead of Pending. The Email provider itself stays ON.

2. **Review Auth rate limits**
   `Authentication → Rate Limits`.
   Brute-force protection relies on Supabase Auth, not app code. Review:
   - password sign-in rate limit
   - sign-up rate limit
   - token refresh rate limit
   Consider enabling CAPTCHA if you expose signup publicly. CAPTCHA is **not**
   implemented in the app, so only enable it together with a client change.

3. **Keep the `patient-files` bucket private**
   It is created private by `001_init.sql`. Do not make it public.

No `service_role` key is used anywhere in the app or the verification script.
Only the publishable/anon key is used.

Site URL and SMTP are no longer needed for password resets: the app has no
reset flow. Reset a password manually in
`Authentication → Users` (the user's email is
`<normalized_phone>@phone.sana.app`).

---

## 5. Behaviour differences

| Before | Now |
| --- | --- |
| A license key unlocked the app | An account is created in `pending`; the admin activates it |
| `/activate` + `/setup` | `/login`, `/signup`, `/pending`, `/suspended`, `/expired` |
| Email **or** phone login | Phone number only |
| Local license cache decided access | Supabase session + profile/clinic row decides access |
| License expiry screen | Subscription screen driven by DB-filled dates |
| No logout in cloud mode? | Logout in sidebar and profile menu |
| License key errors | Supabase auth errors mapped to EN/AR/FR messages |
| Access checked only by the UI | RLS denies all tenant data while pending/suspended/expired |
| No plan choice | 1 / 6 / 12-month plan chosen at signup, dates filled at activation |

The rest of the dashboard (pages, styling, colours, charts, translations,
dark/light mode) is unchanged.

---

## 6. Verification status

### Passed locally

- `npm run build` — successful.
- `npm run lint` — no errors (only pre-existing warnings).
- `002_accounts.sql`, `003_drop_chat_tables.sql`,
  `004_clinic_activation.sql` and `005_phone_plans.sql` parsed successfully
  with `@pgsql/parser` (PostgreSQL 15).
- All three locale JSON files parse, contain the same 60 `auth.*` keys and the
  same `settings.*` keys, and no longer contain email-login strings.
- `node --check scripts/verify-accounts.mjs` — syntax OK.
- No remaining references to `lib/license`, `readLicense`, `clearLicense`,
  `/activate`, `clinic_setup_complete`, `MethodToggle`, `requestPasswordReset`
  or the email signup path in `src/`.

### Passed against the live project (before `005`)

These runs are historical: they used `001`–`003` and the old email+phone
signup. They still prove the tenant isolation and the locked-state lockdown.

Target: the retired Supabase project (historical run), using only the
publishable/anon key (no `service_role` anywhere).

`node scripts/verify-accounts.mjs` — **48 passed, 0 failed** (one email account
and one phone account created through the real signup endpoint):

- signup created a `pending` profile and a linked clinic for both methods;
- all 14 tenant tables returned 0 rows (no rows leaked);
- Storage `patient-files` returned 0 objects;
- an insert into `patients` was denied;
- self-updates of `status`, `role`, `clinic_id`, `activated_at` and
  `subscription_expires_at` were all rejected;
- updating `full_name` still worked.

`--isolation` — **9 passed, 0 failed**:

- both accounts became active;
- each clinic inserted and read its own patient;
- clinic B could not read, update or delete clinic A's patient;
- clinic B could not read clinic A's profile;
- clinic A could still read its own patient.

`--locked=suspended` — **14 passed, 0 failed**, and `--locked=expired` —
**14 passed, 0 failed**: both could still sign in, resolved to the right locked
state, saw 0 tenant rows and 0 Storage objects, could not write, and could not
self-reactivate.

`accountState()` was also exercised against 8 fixtures — **8/8** mapped to the
expected screens.

Manual end-to-end check (reported after `004`): two separate accounts were
created in the app, and appointments created in the first account were not
visible in the second.

### Not yet verified live: `005_phone_plans.sql`

`005` has **not** been applied to the live project at the time of writing, so
none of these have been exercised against the real database:

1. phone + 6-month signup → pending, NULL dates, no tenant data;
2. `status = 'active'` → dates filled from the plan;
3. suspend + reactivate → dates unchanged;
4. REST self-update of status/plan/dates → rejected;
5. invalid/duplicate phone → rejected;
6. expired account → locked out.

The updated script asserts exactly these six items (plus the invalid-plan
fallback to `1_month`). Run the phases below after applying `005`.

### How to verify after applying `001`–`005`

1. Apply `001_init.sql`, `002_accounts.sql`, `003_drop_chat_tables.sql`,
   `004_clinic_activation.sql`, then `005_phone_plans.sql` in the SQL Editor.
2. Turn off "Confirm email" and review rate limits (section 4).
3. From the repository root:

   ```powershell
   node scripts/verify-accounts.mjs
   ```

   Creates one phone account with the 6-month plan and asserts:
   - the profile is `pending` with `requested_plan = '6_months'`;
   - `plan`, `activated_at` and `subscription_expires_at` are NULL;
   - the clinic starts with `is_active = false`;
   - every tenant table returns 0 rows or is denied;
   - Storage returns 0 objects or is denied;
   - a tenant insert is denied;
   - `status`, `role`, `clinic_id`, `requested_plan`, `plan`, `activated_at`
     and `subscription_expires_at` cannot be self-updated;
   - the account cannot activate its own clinic;
   - `full_name` can be updated;
   - invalid phones are rejected by the shared helper and by the database;
   - a duplicate phone cannot create a second account;
   - an invalid `requested_plan` falls back to `1_month`.

   It prints the activation SQL and cleanup SQL.

4. Run the printed activation, then:

   ```powershell
   node scripts/verify-accounts.mjs --activated
   ```

   Asserts `status = 'active'`, `plan = requested_plan`,
   `activated_at` is set, the expiry is exactly 6 calendar months after it, the
   clinic was approved, and tenant read/write works again.

5. Run the suspend SQL it prints, then:

   ```powershell
   node scripts/verify-accounts.mjs --locked=suspended
   ```

   Asserts the locked screen state, 0 tenant rows/objects, denied writes and no
   self-reactivation. Then run the printed reactivate SQL and:

   ```powershell
   node scripts/verify-accounts.mjs --reactivated
   ```

   Asserts both dates are byte-for-byte unchanged.

6. Run the printed expire SQL, then:

   ```powershell
   node scripts/verify-accounts.mjs --locked=expired
   ```

   Asserts the account resolves to `expired`, sees 0 tenant data and cannot
   extend itself.

7. Clean up with the SQL printed by the script.

The visual appearance of the pending/suspended/expired screens is not covered
automatically. Their data dependency (own profile readable while locked) is
covered; the screens still deserve one manual look.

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
