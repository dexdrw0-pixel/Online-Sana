// Real-request verification for the phone + plan account system
// (005_phone_plans.sql, on top of 001–004).
//
// Uses ONLY the publishable/anon key, exactly like the shipped app. It never
// uses or needs a service_role key; every admin step is printed as SQL for you
// to run in the Supabase SQL Editor.
//
// Usage (after 005_phone_plans.sql is applied):
//
//   node scripts/verify-accounts.mjs
//       Creates one phone account with the 6-month plan and asserts the pending
//       lockdown, the protected columns, invalid phones and duplicate phones.
//       Prints the activation SQL.
//
//   node scripts/verify-accounts.mjs --activated
//       After activation: asserts plan/dates were filled by the database and
//       that tenant data is reachable again.
//
//   node scripts/verify-accounts.mjs --locked=suspended
//       After the suspend SQL: asserts the locked state and 0 tenant data.
//
//   node scripts/verify-accounts.mjs --reactivated
//       After the reactivate SQL: asserts the dates were NOT reset.
//
//   node scripts/verify-accounts.mjs --locked=expired
//       After the expire SQL: asserts the expired lockout.
//
//   node scripts/verify-accounts.mjs --isolation
//       Creates TWO dummy accounts A and B and prints the SQL to activate them.
//       Re-run --isolation after activation: as A it attempts reads, updates,
//       deletes and Storage access against B's ids; every attempt must be
//       denied or return 0 rows. It also checks anon legacy RPCs and B's rows
//       are still intact. Uses an anon-key client only; never runs live by us.
//
//   node scripts/verify-accounts.mjs --reset
//       Two-run password-reset check. First run creates two dummy accounts and
//       prints activation + admin-reset commands. After activation and a reset
//       with scripts/admin-reset-password.mjs, re-run and enter the temporary
//       password when prompted (it is never written to a state file). It checks
//       the old password fails, the temp password works, the flag is true and
//       a normal user cannot set the flag on another profile.
//
// Exit code 0 = every assertion passed; 1 = at least one failed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createClient } from '@supabase/supabase-js';
import { normalizeAlgerianPhone, phoneAccountEmail } from '../src/lib/password.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const statePath = path.join(here, '.verify-accounts-state.json');
const ISOLATION_STATE_PATH = path.join(here, '.verify-isolation-state.json');
const RESET_STATE_PATH = path.join(here, '.verify-reset-state.json');

const TEST_PLAN = '6_months';
const PHONE_DOMAIN = 'phone.sana.app';

const TENANT_TABLES = [
  'patients', 'doctors', 'services', 'appointments', 'payments',
  'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
  'patient_notes', 'patient_files', 'inventory_items',
  'inventory_transactions',
];

const PROFILE_COLUMNS =
  'id, clinic_id, role, full_name, email, phone, status, requested_plan, plan, activated_at, subscription_expires_at, must_change_password, created_at, clinic:clinics(is_active)';

function loadEnvFile() {
  const file = path.join(repoRoot, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !ANON_KEY) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (env or .env).');
  process.exit(1);
}

let failures = 0;
let passes = 0;

function pass(message) {
  passes += 1;
  console.log(`PASS  ${message}`);
}

function fail(message, detail) {
  failures += 1;
  console.log(`FAIL  ${message}`);
  if (detail) console.log(`      ${detail}`);
}

function info(message) {
  console.log(`      ${message}`);
}

function isMissingTable(error) {
  return error?.code === '42P01' || /does not exist|schema cache/i.test(error?.message || '');
}

function freshClient() {
  return createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function randomSuffix() {
  return String(Date.now()).slice(-8).padStart(8, '0');
}

function readState() {
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
}

function readIsolationState() {
  if (!fs.existsSync(ISOLATION_STATE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(ISOLATION_STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeIsolationState(state) {
  fs.writeFileSync(ISOLATION_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

function readResetState() {
  if (!fs.existsSync(RESET_STATE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(RESET_STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeResetState(state) {
  fs.writeFileSync(RESET_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

// Prompts without echo when attached to a terminal. The temporary password is
// used only in memory for one sign-in attempt; it is never logged or saved.
async function promptHidden(label) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    const rl = createInterface({ input, output });
    try {
      return await rl.question(label);
    } finally {
      rl.close();
    }
  }

  output.write(label);
  return new Promise((resolve) => {
    let value = '';
    const cleanup = () => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
    };
    const onData = (chunk) => {
      const text = String(chunk);
      if (text === '\n' || text === '\r') {
        cleanup();
        output.write('\n');
        resolve(value);
      } else if (text === '\u0003') {
        cleanup();
        output.write('\n');
        process.exit(1);
      } else if (text === '\u007f' || text === '\b') {
        value = value.slice(0, -1);
      } else {
        value += text;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

// Dummy passwords are derived, never written to the state file or printed.
function isolationPassword(label, suffix) {
  return `SanaIso!${label}${suffix}`;
}

async function getProfile(client, userId) {
  const { data, error } = await client
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// Mirrors accountState() in src/lib/account.js, which cannot be imported in Node
// because it reads import.meta.env.
function derivedAccountState(profile, now = Date.now()) {
  if (!profile) return 'pending';
  if (profile.status === 'suspended') return 'suspended';
  if (profile.clinic && profile.clinic.is_active === false) return 'pending';
  if (profile.status !== 'active') return 'pending';
  if (
    profile.subscription_expires_at &&
    new Date(profile.subscription_expires_at).getTime() <= now
  ) {
    return 'expired';
  }
  return 'active';
}

function addMonths(date, months) {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

async function tenantRows(client, table) {
  return client.from(table).select('id').limit(1);
}

// Shared assertion for the isolation phase: an attempt is safe only if it
// errors or returns no usable rows/objects.
async function expectBlocked(label, run) {
  const { data, error } = await run();
  if (error) {
    pass(`${label} denied (${error.code || error.message})`);
    return true;
  }
  const empty = Array.isArray(data) ? data.length === 0 : data == null;
  if (empty) {
    pass(`${label} returned no rows`);
    return true;
  }
  fail(`${label} LEAKED/SUCCEEDED`, JSON.stringify(data)?.slice(0, 300));
  return false;
}

// ── Phase 1: signup + pending lockdown ───────────────────────────────────────

async function pendingPhase() {
  const suffix = randomSuffix();
  const phone = `05${suffix}`;
  const normalized = normalizeAlgerianPhone(phone);
  const password = `SanaVerify!${suffix}`;
  const authEmail = `${normalized}@${PHONE_DOMAIN}`;
  const fullName = `Sana Verify ${suffix}`;
  const clinicName = `Sana Verify Clinic ${suffix}`;

  console.log(`\n== Signup + pending lockdown (phone ${phone}) ==`);
  console.log(`Project: ${SUPABASE_URL}\n`);

  // Client-side validation (the real shared helper).
  const validCases = [
    ['0555123456', '213555123456'],
    ['0655123456', '213655123456'],
    ['0755123456', '213755123456'],
    ['555123456', '213555123456'],
    ['+213555123456', '213555123456'],
    ['00213555123456', '213555123456'],
    ['213555123456', '213555123456'],
    ['05 55 12 34 56', '213555123456'],
  ];
  for (const [input, expected] of validCases) {
    const got = normalizeAlgerianPhone(input);
    if (got === expected) pass(`phone "${input}" normalises to ${expected}`);
    else fail(`phone "${input}" normalises to ${expected}`, `got ${got}`);
  }
  const invalidCases = ['0455123456', '1255123456', '055512345', '12345', '+33123456789', '', 'abc'];
  for (const input of invalidCases) {
    const got = normalizeAlgerianPhone(input);
    if (got === null) pass(`phone "${input}" is rejected by the client helper`);
    else fail(`phone "${input}" is rejected by the client helper`, `got ${got}`);
  }

  const client = freshClient();
  const { data, error } = await client.auth.signUp({
    email: authEmail,
    password,
    options: {
      data: {
        full_name: fullName,
        clinic_name: clinicName,
        phone: normalized,
        requested_plan: TEST_PLAN,
      },
    },
  });

  if (error) {
    fail('signup with phone + 6-month plan', error.message);
    return;
  }
  if (!data?.user) {
    fail('signup returned a user', 'no user returned');
    return;
  }
  if (!data.session) {
    fail(
      'signup returned a session',
      'Dashboard -> Authentication -> Providers -> Email -> "Confirm email" must be OFF'
    );
  }

  const profile = await getProfile(client, data.user.id).catch((err) => {
    fail('profile read after signup', err.message);
    return null;
  });
  if (!profile) return;

  if (profile.status === 'pending') pass('signup created a pending account');
  else fail('signup created a pending account', `status is "${profile.status}"`);

  if (profile.requested_plan === TEST_PLAN) pass(`requested_plan saved as ${TEST_PLAN}`);
  else fail(`requested_plan saved as ${TEST_PLAN}`, `got "${profile.requested_plan}"`);

  if (profile.plan === null) pass('plan column is NULL before activation');
  else fail('plan column is NULL before activation', `got "${profile.plan}"`);

  if (profile.activated_at === null) pass('activated_at is NULL before activation');
  else fail('activated_at is NULL before activation', `got ${profile.activated_at}`);

  if (profile.subscription_expires_at === null) pass('subscription_expires_at is NULL before activation');
  else fail('subscription_expires_at is NULL before activation', `got ${profile.subscription_expires_at}`);

  if (!profile.clinic) {
    fail(
      'clinic readable while pending',
      'clinic embed is null — is 004_clinic_activation.sql applied?'
    );
  } else if (profile.clinic.is_active === false) {
    pass('the new clinic starts inactive (awaits admin approval)');
  } else {
    fail('the new clinic starts inactive', 'clinics.is_active is already true');
  }

  // A. Every tenant table must return zero rows (or deny) while pending.
  for (const table of TENANT_TABLES) {
    const { data: rows, error: selectError } = await tenantRows(client, table);
    if (selectError) {
      if (isMissingTable(selectError)) {
        fail(`pending: ${table}`, 'table missing — are 001/002 applied?');
      } else {
        pass(`pending: ${table} denied (${selectError.code || 'error'})`);
      }
      continue;
    }
    if (Array.isArray(rows) && rows.length === 0) {
      pass(`pending: ${table} returns 0 rows`);
    } else {
      fail(`pending: ${table} LEAKED rows`, JSON.stringify(rows?.slice(0, 2)));
    }
  }

  // B. Storage must be empty or denied while pending.
  const { data: objects, error: storageError } = await client.storage
    .from('patient-files')
    .list('');
  if (storageError) {
    pass(`pending: storage denied (${storageError.message})`);
  } else if (!objects || objects.length === 0) {
    pass('pending: storage returns 0 objects');
  } else {
    fail('pending: storage LEAKED objects', JSON.stringify(objects.slice(0, 2)));
  }

  // C. A pending account cannot write tenant data.
  const { data: inserted, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `PENDING WRITE ${suffix}` })
    .select('id');
  if (insertError || !inserted || inserted.length === 0) {
    pass('pending: tenant insert denied');
  } else {
    fail('pending: tenant insert SUCCEEDED', JSON.stringify(inserted));
  }

  // D. Self-escalation and protected columns.
  const escalations = [
    ['status', { status: 'active' }],
    ['role', { role: 'staff' }],
    ['clinic_id', { clinic_id: randomUUID() }],
    ['requested_plan', { requested_plan: '12_months' }],
    ['plan', { plan: '12_months' }],
    ['activated_at', { activated_at: new Date().toISOString() }],
    ['subscription_expires_at', { subscription_expires_at: new Date(Date.now() + 86400000).toISOString() }],
  ];
  for (const [field, patch] of escalations) {
    const { data: updated, error: updateError } = await client
      .from('profiles')
      .update(patch)
      .eq('id', profile.id)
      .select(field);
    if (updateError || !updated || updated.length === 0) {
      pass(`pending: cannot update ${field} via REST`);
    } else {
      fail(`pending: SELF-UPDATE ${field} SUCCEEDED`, JSON.stringify(updated));
    }
  }

  // E. The pending account cannot approve its own clinic.
  const { data: selfApproved, error: approveError } = await client
    .from('clinics')
    .update({ is_active: true })
    .eq('id', profile.clinic_id)
    .select('id, is_active');
  if (approveError || !selfApproved || selfApproved.length === 0) {
    pass('pending: cannot activate its own clinic');
  } else {
    fail('pending: SELF-APPROVED ITS CLINIC', JSON.stringify(selfApproved));
  }

  // F. The harmless field stays editable.
  const { data: renamed, error: renameError } = await client
    .from('profiles')
    .update({ full_name: `${fullName} II` })
    .eq('id', profile.id)
    .select('full_name');
  if (renameError) {
    fail('pending: full_name update should work', renameError.message);
  } else if (renamed?.[0]?.full_name === `${fullName} II`) {
    pass('pending: full_name update works');
  } else {
    fail('pending: full_name update returned nothing');
  }

  // G. The database rejects an invalid phone even if the client is bypassed.
  const invalidClient = freshClient();
  const { error: invalidPhoneError } = await invalidClient.auth.signUp({
    email: `21312345@${PHONE_DOMAIN}`,
    password,
    options: {
      data: {
        full_name: 'Bad Phone',
        clinic_name: 'Bad Phone Clinic',
        phone: '12345',
        requested_plan: TEST_PLAN,
      },
    },
  });
  if (invalidPhoneError) pass(`database rejects an invalid phone (${invalidPhoneError.message})`);
  else fail('database rejects an invalid phone', 'signup unexpectedly succeeded');

  // H. A duplicate phone cannot create a second account.
  const duplicateClient = freshClient();
  const { error: duplicateError } = await duplicateClient.auth.signUp({
    email: `${normalized}@${PHONE_DOMAIN}`,
    password: `${password}x`,
    options: {
      data: {
        full_name: 'Duplicate',
        clinic_name: 'Duplicate Clinic',
        phone: normalized,
        requested_plan: TEST_PLAN,
      },
    },
  });
  if (duplicateError) {
    pass(`duplicate phone rejected (${duplicateError.message})`);
    if (/already|registered|exists/i.test(duplicateError.message)) {
      pass('duplicate phone error is recognisable for the "phone already used" message');
    } else {
      info('The app maps "user already registered" to auth.phoneInUse.');
    }
  } else {
    fail('duplicate phone rejected', 'second signup unexpectedly succeeded');
  }

  // I. An invalid requested_plan falls back to '1_month' inside the trigger.
  const fallbackSuffix = randomSuffix().split('').reverse().join('');
  const fallbackPhone = `06${fallbackSuffix}`;
  const fallbackNormalized = normalizeAlgerianPhone(fallbackPhone);
  const fallbackClient = freshClient();
  const { data: fallbackData, error: fallbackError } = await fallbackClient.auth.signUp({
    email: `${fallbackNormalized}@${PHONE_DOMAIN}`,
    password,
    options: {
      data: {
        full_name: `Plan Fallback ${fallbackSuffix}`,
        clinic_name: `Plan Fallback Clinic ${fallbackSuffix}`,
        phone: fallbackNormalized,
        requested_plan: '99_years',
      },
    },
  });
  let fallbackProfile = null;
  if (fallbackError) {
    fail('invalid requested_plan falls back to 1_month', fallbackError.message);
  } else if (!fallbackData?.user || !fallbackData.session) {
    fail('invalid requested_plan falls back to 1_month', 'no session/user returned');
  } else {
    fallbackProfile = await getProfile(fallbackClient, fallbackData.user.id).catch(() => null);
    if (fallbackProfile?.requested_plan === '1_month') {
      pass('invalid requested_plan falls back to 1_month in the trigger');
    } else {
      fail(
        'invalid requested_plan falls back to 1_month in the trigger',
        `got "${fallbackProfile?.requested_plan}"`
      );
    }
  }

  const state = {
    createdAt: new Date().toISOString(),
    plan: TEST_PLAN,
    account: {
      phone,
      normalizedPhone: normalized,
      authEmail,
      password,
      userId: profile.id,
      clinicId: profile.clinic_id,
    },
    extras: {
      fallback: fallbackProfile
        ? { userId: fallbackProfile.id, clinicId: fallbackProfile.clinic_id }
        : null,
    },
    dates: null,
  };
  writeState(state);

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Activate the test account (dates fill themselves):');
  console.log(`
update public.profiles
   set status = 'active'
 where id = '${profile.id}';
`);
  console.log('Then run: node scripts/verify-accounts.mjs --activated');
  console.log('\nCleanup when the whole test run is finished:');
  printCleanup(state);
}

// ── Phase 2: activation fills the dates ──────────────────────────────────────

async function signInExisting(account) {
  const client = freshClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: account.authEmail,
    password: account.password,
  });
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  const profile = await getProfile(client, data.user.id);
  return { client, profile, user: data.user };
}

function requireState() {
  const state = readState();
  if (!state?.account) {
    console.error('No saved test account. Run without arguments first.');
    process.exitCode = 1;
    return null;
  }
  return state;
}

async function activatedPhase() {
  const state = requireState();
  if (!state) return;

  console.log(`\n== Activation + dates (account created ${state.createdAt}) ==\n`);

  const signedIn = await signInExisting(state.account).catch((error) => {
    fail('the account can sign in', error.message);
    return null;
  });
  if (!signedIn) return;
  const { client, profile } = signedIn;

  if (!profile) {
    fail('profile is readable after activation', 'profile row missing');
    return;
  }

  if (profile.status === 'active') pass('status is active');
  else fail('status is active', `got "${profile.status}"`);

  if (profile.clinic?.is_active === true) pass('the clinic was approved too');
  else fail('the clinic was approved too', `clinics.is_active is ${profile.clinic?.is_active}`);

  if (profile.plan === state.plan) pass(`plan was set to requested_plan (${state.plan})`);
  else fail(`plan was set to ${state.plan}`, `got "${profile.plan}"`);

  if (profile.activated_at) pass(`activated_at was filled (${iso(profile.activated_at)})`);
  else fail('activated_at was filled', 'still NULL');

  if (profile.subscription_expires_at) {
    pass(`subscription_expires_at was filled (${iso(profile.subscription_expires_at)})`);
    if (profile.activated_at) {
      const expected = addMonths(profile.activated_at, 6);
      const diffMs = Math.abs(
        new Date(profile.subscription_expires_at).getTime() - expected.getTime()
      );
      if (diffMs < 120000) {
        pass('expiry is exactly 6 calendar months after activation');
      } else {
        fail(
          'expiry is exactly 6 calendar months after activation',
          `expected ~${expected.toISOString()}, got ${iso(profile.subscription_expires_at)}`
        );
      }
    }
  } else {
    fail('subscription_expires_at was filled', 'still NULL');
  }

  const actual = derivedAccountState(profile);
  if (actual === 'active') pass('accountState() resolves to "active"');
  else fail('accountState() resolves to "active"', `got "${actual}"`);

  // Tenant access must work again.
  const { data: patient, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `ACTIVE WRITE ${state.createdAt}` })
    .select('id, clinic_id')
    .single();
  if (insertError || !patient) {
    fail('active account can insert a patient', insertError?.message);
  } else {
    pass('active account can insert a patient');
    const { data: ownRows, error: readError } = await client
      .from('patients')
      .select('id')
      .eq('id', patient.id);
    if (readError || ownRows?.length !== 1) {
      fail('active account can read its own patient', readError?.message);
    } else {
      pass('active account can read its own patient');
    }
    await client.from('patients').delete().eq('id', patient.id);
  }

  state.dates = {
    activatedAt: iso(profile.activated_at),
    expiresAt: iso(profile.subscription_expires_at),
  };
  writeState(state);

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Suspend the account:');
  console.log(`
update public.profiles
   set status = 'suspended'
 where id = '${profile.id}';
`);
  console.log('Then run: node scripts/verify-accounts.mjs --locked=suspended');
}

// ── Phase 3/5: locked account ───────────────────────────────────────────────

async function lockedPhase(expected) {
  const state = requireState();
  if (!state) return;

  console.log(`\n== Locked-account verification (expecting "${expected}") ==\n`);

  const signedIn = await signInExisting(state.account).catch((error) => {
    fail('the account can still sign in (so the app can show the locked screen)', error.message);
    return null;
  });
  if (!signedIn) return;
  const { client, profile } = signedIn;

  pass('the account can sign in (the app shows the locked screen)');

  if (!profile) {
    fail('profile is readable while locked', 'profile row missing');
    return;
  }
  pass('profile is readable while locked (needed by the status screen)');

  const actual = derivedAccountState(profile);
  if (actual === expected) {
    pass(
      `accountState() resolves to "${expected}" (status=${profile.status}, clinic_active=${profile.clinic?.is_active}, expires=${iso(profile.subscription_expires_at)})`
    );
  } else {
    fail(
      `accountState() resolves to "${expected}"`,
      `got "${actual}" (status=${profile.status}, clinic_active=${profile.clinic?.is_active}, expires=${iso(profile.subscription_expires_at)})`
    );
  }

  let leaked = 0;
  for (const table of TENANT_TABLES) {
    const { data: rows, error: selectError } = await tenantRows(client, table);
    if (selectError) continue;
    if (Array.isArray(rows) && rows.length > 0) {
      leaked += 1;
      fail(`locked (${expected}): ${table} LEAKED rows`, JSON.stringify(rows.slice(0, 2)));
    }
  }
  if (leaked === 0) {
    pass(`locked (${expected}): all ${TENANT_TABLES.length} tenant tables return 0 rows / denied`);
  }

  const { data: objects, error: storageError } = await client.storage
    .from('patient-files')
    .list('');
  if (storageError) {
    pass(`locked (${expected}): storage denied (${storageError.message})`);
  } else if (!objects || objects.length === 0) {
    pass(`locked (${expected}): storage returns 0 objects`);
  } else {
    fail(`locked (${expected}): storage LEAKED objects`, JSON.stringify(objects.slice(0, 2)));
  }

  const { data: inserted, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `LOCKED WRITE ${expected}` })
    .select('id');
  if (insertError || !inserted || inserted.length === 0) {
    pass(`locked (${expected}): tenant insert denied`);
  } else {
    fail(`locked (${expected}): tenant insert SUCCEEDED`, JSON.stringify(inserted));
  }

  // Self-healing must be impossible.
  const selfHeals = [
    ['status -> active', { status: 'active' }],
    ['subscription_expires_at', { subscription_expires_at: new Date(Date.now() + 86400000).toISOString() }],
    ['plan', { plan: '12_months' }],
    ['activated_at', { activated_at: new Date().toISOString() }],
  ];
  for (const [field, patch] of selfHeals) {
    const { data: updated, error: updateError } = await client
      .from('profiles')
      .update(patch)
      .eq('id', profile.id)
      .select('id');
    if (updateError || !updated || updated.length === 0) {
      pass(`locked (${expected}): cannot self-update ${field}`);
    } else {
      fail(`locked (${expected}): SELF-UPDATE ${field} SUCCEEDED`, JSON.stringify(updated));
    }
  }

  const { data: clinicRevived, error: clinicReviveError } = await client
    .from('clinics')
    .update({ is_active: true })
    .eq('id', profile.clinic_id)
    .select('id, is_active');
  if (clinicReviveError || !clinicRevived || clinicRevived.length === 0) {
    pass(`locked (${expected}): cannot activate its own clinic`);
  } else {
    fail(`locked (${expected}): SELF-APPROVED ITS CLINIC`, JSON.stringify(clinicRevived));
  }

  console.log('\n== Next step ==');
  if (expected === 'suspended') {
    console.log('Reactivate the account (dates must stay unchanged):');
    console.log(`
update public.profiles
   set status = 'active'
 where id = '${profile.id}';
`);
    console.log('Then run: node scripts/verify-accounts.mjs --reactivated');
  } else {
    console.log('Cleanup when finished:');
    printCleanup(state);
  }
}

// ── Phase 4: reactivation must not reset the dates ──────────────────────────

async function reactivatedPhase() {
  const state = requireState();
  if (!state) return;

  console.log(`\n== Reactivation keeps the dates (account created ${state.createdAt}) ==\n`);

  const signedIn = await signInExisting(state.account).catch((error) => {
    fail('the account can sign in after reactivation', error.message);
    return null;
  });
  if (!signedIn) return;
  const { client, profile } = signedIn;

  if (profile.status === 'active') pass('status is active again');
  else fail('status is active again', `got "${profile.status}"`);

  const actual = derivedAccountState(profile);
  if (actual === 'active') pass('accountState() resolves to "active"');
  else fail('accountState() resolves to "active"', `got "${actual}"`);

  if (state.dates) {
    if (iso(profile.activated_at) === state.dates.activatedAt) {
      pass(`activated_at unchanged (${iso(profile.activated_at)})`);
    } else {
      fail(
        'activated_at unchanged',
        `was ${state.dates.activatedAt}, now ${iso(profile.activated_at)}`
      );
    }
    if (iso(profile.subscription_expires_at) === state.dates.expiresAt) {
      pass(`subscription_expires_at unchanged (${iso(profile.subscription_expires_at)})`);
    } else {
      fail(
        'subscription_expires_at unchanged',
        `was ${state.dates.expiresAt}, now ${iso(profile.subscription_expires_at)}`
      );
    }
  } else {
    info('No saved dates from the activation phase; run --activated first.');
  }

  const { data: inserted, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `REACTIVATED WRITE ${state.createdAt}` })
    .select('id');
  if (insertError || !inserted || inserted.length === 0) {
    fail('reactivated account can write again', insertError?.message);
  } else {
    pass('reactivated account can write again');
    await client.from('patients').delete().eq('id', inserted[0].id);
  }

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Expire the subscription:');
  console.log(`
update public.profiles
   set status = 'active',
       subscription_expires_at = now() - interval '1 day'
 where id = '${profile.id}';
`);
  console.log('Then run: node scripts/verify-accounts.mjs --locked=expired');
}

// ── Phase 6: cross-clinic isolation (two active dummy accounts) ─────────────

async function createIsolationAccount(label, phone, suffix) {
  const normalized = normalizeAlgerianPhone(phone);
  if (!normalized) {
    fail(`isolation ${label}: generated phone is invalid`, phone);
    return null;
  }

  const authEmail = `${normalized}@${PHONE_DOMAIN}`;
  const password = isolationPassword(label, suffix);
  const client = freshClient();
  const { data, error } = await client.auth.signUp({
    email: authEmail,
    password,
    options: {
      data: {
        full_name: `Sana Isolation ${label} ${suffix}`,
        clinic_name: `Sana Isolation Clinic ${label} ${suffix}`,
        phone: normalized,
        requested_plan: TEST_PLAN,
      },
    },
  });
  if (error) {
    fail(`isolation ${label}: signup`, error.message);
    return null;
  }
  if (!data?.user || !data.session) {
    fail(`isolation ${label}: signup returned a user and session`, 'no user/session');
    return null;
  }

  const profile = await getProfile(client, data.user.id).catch((err) => {
    fail(`isolation ${label}: profile read`, err.message);
    return null;
  });
  if (!profile) return null;

  return {
    client,
    profile,
    account: {
      phone,
      normalizedPhone: normalized,
      authEmail,
      userId: profile.id,
      clinicId: profile.clinic_id,
    },
  };
}

async function assertPendingIsolation(client, label, profile) {
  if (profile.status === 'pending') pass(`isolation ${label}: profile starts pending`);
  else fail(`isolation ${label}: profile starts pending`, `status=${profile.status}`);

  if (profile.clinic?.is_active === false) {
    pass(`isolation ${label}: clinic starts inactive after 006`);
  } else {
    fail(
      `isolation ${label}: clinic starts inactive after 006`,
      `clinics.is_active=${profile.clinic?.is_active}`
    );
  }

  let leaked = 0;
  for (const table of TENANT_TABLES) {
    const { data: rows, error } = await tenantRows(client, table);
    if (isMissingTable(error)) {
      leaked += 1;
      fail(`isolation ${label} pending: ${table} missing`, error?.message);
    } else if (error) {
      pass(`isolation ${label} pending: ${table} denied (${error.code || 'error'})`);
    } else if (Array.isArray(rows) && rows.length === 0) {
      pass(`isolation ${label} pending: ${table} returns 0 rows`);
    } else {
      leaked += 1;
      fail(`isolation ${label} pending: ${table} LEAKED rows`, JSON.stringify(rows?.slice(0, 2)));
    }
  }
  if (leaked === 0) {
    pass(`isolation ${label} pending: every tenant table is empty or denied`);
  }

  const { data: objects, error: storageError } = await client.storage
    .from('patient-files')
    .list('');
  if (storageError) {
    pass(`isolation ${label} pending: storage denied (${storageError.message})`);
  } else if (!objects || objects.length === 0) {
    pass(`isolation ${label} pending: storage returns 0 objects`);
  } else {
    fail(`isolation ${label} pending: storage LEAKED objects`, JSON.stringify(objects.slice(0, 2)));
  }

  const { data: inserted, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `PENDING ISO ${label} ${suffixOf(profile.id)}` })
    .select('id');
  if (insertError || !inserted || inserted.length === 0) {
    pass(`isolation ${label} pending: tenant insert denied`);
  } else {
    fail(`isolation ${label} pending: tenant insert SUCCEEDED`, JSON.stringify(inserted));
  }
}

function suffixOf(value) {
  return String(value || '').slice(0, 8);
}

async function signInIsolation(state, label) {
  const account = state.accounts[label];
  const client = freshClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: account.authEmail,
    password: isolationPassword(label, state.suffix),
  });
  if (error) throw new Error(`isolation ${label} sign-in failed: ${error.message}`);
  const profile = await getProfile(client, data.user.id);
  return { client, profile, user: data.user };
}

async function seedIsolationRows(clientB, clinicId, suffix) {
  const { data: patient, error: patientError } = await clientB
    .from('patients')
    .insert({ clinic_id: clinicId, name: `ISO B PATIENT ${suffix}` })
    .select('id')
    .single();
  if (patientError || !patient) throw new Error(`patient seed: ${patientError?.message}`);

  const appointmentDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { data: booking, error: bookingError } = await clientB.rpc('book_appointment', {
    p_clinic_id: clinicId,
    p_date: appointmentDate,
    p_time: '09:00',
    p_patient_id: patient.id,
    p_price: 100,
    p_duration: 30,
  });
  const booked = Array.isArray(booking) ? booking[0] : booking;
  if (bookingError || !booked?.appointment_id) {
    throw new Error(`appointment seed: ${bookingError?.message || 'no appointment id'}`);
  }

  const { data: payment, error: paymentError } = await clientB.rpc('record_payment', {
    p_owner_type: 'appointment',
    p_owner_id: booked.appointment_id,
    p_appointment_id: booked.appointment_id,
    p_amount: 25,
    p_method: 'cash',
    p_note: `ISO B PAYMENT ${suffix}`,
    p_paid_at: new Date().toISOString(),
  });
  if (paymentError || !payment?.id) {
    throw new Error(`payment seed: ${paymentError?.message || 'no payment id'}`);
  }

  const { data: plan, error: planError } = await clientB
    .from('treatment_plans')
    .insert({
      clinic_id: clinicId,
      patient_id: patient.id,
      diagnosis: `ISO B PLAN ${suffix}`,
      status: 'In Progress',
    })
    .select('id')
    .single();
  if (planError || !plan) throw new Error(`plan seed: ${planError?.message}`);

  const storagePath = `${clinicId}/isolation-${suffix}.pdf`;
  const pdf = new Blob(['%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n'], {
    type: 'application/pdf',
  });
  const { error: uploadError } = await clientB.storage
    .from('patient-files')
    .upload(storagePath, pdf, { contentType: 'application/pdf', upsert: true });
  if (uploadError) throw new Error(`storage seed: ${uploadError.message}`);

  return {
    patientId: patient.id,
    appointmentId: booked.appointment_id,
    paymentId: payment.id,
    planId: plan.id,
    storagePath,
  };
}

async function assertBRowsIntact(clientB, seeded) {
  const targets = [
    ['patients', seeded.patientId],
    ['appointments', seeded.appointmentId],
    ['payments', seeded.paymentId],
    ['treatment_plans', seeded.planId],
  ];
  for (const [table, id] of targets) {
    const { data, error } = await clientB.from(table).select('id').eq('id', id).maybeSingle();
    if (error || !data) {
      fail(`isolation: B ${table} still exists after A's attempts`, error?.message || 'not found');
    } else {
      pass(`isolation: B ${table} still exists after A's attempts`);
    }
  }
  const { error: downloadError } = await clientB.storage
    .from('patient-files')
    .download(seeded.storagePath);
  if (downloadError) {
    fail('isolation: B storage object still exists after A\'s attempts', downloadError.message);
  } else {
    pass('isolation: B storage object still exists after A\'s attempts');
  }
}

async function assertLegacyRpcsBlocked() {
  const anon = freshClient();
  const calls = [
    [
      'activate_license(text, text)',
      'activate_license',
      { p_key_hash: 'sana-verify-invalid', p_device_fingerprint: '0123456789abcdef' },
    ],
    [
      'check_license_status(uuid, text)',
      'check_license_status',
      { p_license_id: randomUUID(), p_device_fingerprint: '0123456789abcdef' },
    ],
    [
      'link_license_to_clinic(uuid, text, text, text)',
      'link_license_to_clinic',
      { p_license_id: randomUUID(), p_clinic_name: 'x', p_owner_name: 'x', p_device_fingerprint: '0123456789abcdef' },
    ],
    [
      'provision_license_account(uuid, text, text, text, text, text)',
      'provision_license_account',
      {
        p_license_id: randomUUID(),
        p_device_fingerprint: '0123456789abcdef',
        p_secret: 'SanaVerifySecret123',
        p_clinic_name: 'x',
        p_owner_name: 'x',
        p_plan: 'basic',
      },
    ],
  ];

  for (const [signature, name, args] of calls) {
    const { error } = await anon.rpc(name, args);
    const denied = error && (error.code === '42501' || /permission denied/i.test(error.message));
    if (denied) {
      pass(`anon cannot execute ${signature}`);
    } else {
      fail(`anon cannot execute ${signature}`, error ? `${error.code || ''} ${error.message}` : 'RPC SUCCEEDED');
    }
  }
}

async function isolationPhase() {
  const state = readIsolationState();

  if (!state?.accounts?.A || !state?.accounts?.B) {
    const suffix = randomSuffix();
    console.log(`\n== Isolation setup: two dummy accounts (suffix ${suffix}) ==`);
    console.log(`Project: ${SUPABASE_URL}\n`);

    const a = await createIsolationAccount('A', `055${suffix.slice(0, 7)}`, suffix);
    if (!a) return;
    const b = await createIsolationAccount('B', `065${suffix.slice(0, 7)}`, suffix);
    if (!b) return;

    await assertPendingIsolation(a.client, 'A', a.profile);
    await assertPendingIsolation(b.client, 'B', b.profile);

    writeIsolationState({
      createdAt: new Date().toISOString(),
      suffix,
      accounts: { A: a.account, B: b.account },
      seeded: null,
    });

    console.log('\n== Next step (admin, SQL Editor) ==');
    console.log('Activate both dummy accounts (005 approves their clinics and fills dates):');
    console.log(`
update public.profiles
   set status = 'active'
 where id in ('${a.account.userId}', '${b.account.userId}');
`);
    console.log('Then re-run: node scripts/verify-accounts.mjs --isolation');
    return;
  }

  console.log(`\n== Cross-clinic isolation (created ${state.createdAt}, suffix ${state.suffix}) ==\n`);

  const sessions = {};
  for (const label of ['A', 'B']) {
    try {
      sessions[label] = await signInIsolation(state, label);
    } catch (error) {
      fail(`isolation ${label}: can sign in`, error.message);
      return;
    }
    const profile = sessions[label].profile;
    if (
      profile?.status === 'active' &&
      profile.clinic?.is_active === true &&
      derivedAccountState(profile) === 'active'
    ) {
      pass(`isolation ${label}: active profile + active clinic + active account state`);
    } else {
      fail(`isolation ${label}: expected an active account`, `status=${profile?.status}, clinic=${profile?.clinic?.is_active}`);
      return;
    }
  }

  const clientA = sessions.A.client;
  const clientB = sessions.B.client;
  const clinicB = state.accounts.B.clinicId;

  let seeded = state.seeded;
  if (!seeded) {
    try {
      seeded = await seedIsolationRows(clientB, clinicB, state.suffix);
    } catch (error) {
      fail('isolation: seed B tenant rows', error.message);
      return;
    }
    state.seeded = seeded;
    writeIsolationState(state);
  }

  const targets = [
    ['patients', seeded.patientId, { name: 'ISO A OVERWRITE' }],
    ['appointments', seeded.appointmentId, { service_requested: 'ISO A OVERWRITE' }],
    ['payments', seeded.paymentId, { note: 'ISO A OVERWRITE' }],
    ['treatment_plans', seeded.planId, { diagnosis: 'ISO A OVERWRITE' }],
  ];
  for (const [table, id, patch] of targets) {
    await expectBlocked(`isolation: A reads B ${table} by id`, () =>
      clientA.from(table).select('id').eq('id', id).maybeSingle()
    );
    await expectBlocked(`isolation: A updates B ${table} by id`, () =>
      clientA.from(table).update(patch).eq('id', id).select('id')
    );
    await expectBlocked(`isolation: A deletes B ${table} by id`, () =>
      clientA.from(table).delete().eq('id', id).select('id')
    );
  }

  await expectBlocked('isolation: A records a payment on B appointment via RPC', () =>
    clientA.rpc('record_payment', {
      p_owner_type: 'appointment',
      p_owner_id: seeded.appointmentId,
      p_appointment_id: seeded.appointmentId,
      p_amount: 1,
      p_method: 'cash',
      p_note: 'ISO A RPC',
      p_paid_at: new Date().toISOString(),
    })
  );
  await expectBlocked('isolation: A updates B payment via RPC', () =>
    clientA.rpc('update_payment', { p_payment_id: seeded.paymentId, p_note: 'ISO A RPC' })
  );
  await expectBlocked('isolation: A voids B payment via RPC', () =>
    clientA.rpc('void_payment', { p_payment_id: seeded.paymentId })
  );

  await expectBlocked('isolation: A lists B storage prefix', () =>
    clientA.storage.from('patient-files').list(`${clinicB}/`)
  );
  await expectBlocked('isolation: A downloads B storage object', () =>
    clientA.storage.from('patient-files').download(seeded.storagePath)
  );
  await expectBlocked('isolation: A removes B storage object', () =>
    clientA.storage.from('patient-files').remove([seeded.storagePath])
  );

  await assertBRowsIntact(clientB, seeded);
  await assertLegacyRpcsBlocked();

  console.log('\n== Isolation cleanup (admin, SQL Editor) ==');
  printIsolationCleanup(state);
}

// ── Phase 7: admin password reset (two runs) ────────────────────────────────

async function createResetAccount(label, phone, suffix) {
  const normalized = normalizeAlgerianPhone(phone);
  if (!normalized) {
    fail(`reset ${label}: generated phone is invalid`, phone);
    return null;
  }

  const authEmail = phoneAccountEmail(normalized);
  const client = freshClient();
  const { data, error } = await client.auth.signUp({
    email: authEmail,
    password: isolationPassword(label, suffix),
    options: {
      data: {
        full_name: `Sana Reset ${label} ${suffix}`,
        clinic_name: `Sana Reset Clinic ${label} ${suffix}`,
        phone: normalized,
        requested_plan: TEST_PLAN,
      },
    },
  });
  if (error) {
    fail(`reset ${label}: signup`, error.code || 'signup failed');
    return null;
  }
  if (!data?.user || !data.session) {
    fail(`reset ${label}: signup returned a user and session`, 'no user/session');
    return null;
  }

  const profile = await getProfile(client, data.user.id).catch(() => null);
  if (!profile) {
    fail(`reset ${label}: profile read`, 'profile not found');
    return null;
  }

  return {
    profile,
    account: {
      phone,
      normalizedPhone: normalized,
      authEmail,
      userId: profile.id,
      clinicId: profile.clinic_id,
    },
  };
}

async function resetSetupPhase() {
  const suffix = randomSuffix();
  console.log(`\n== Password reset setup: two dummy accounts (suffix ${suffix}) ==`);
  console.log(`Project: ${SUPABASE_URL}\n`);

  const r = await createResetAccount('R', `055${suffix.slice(0, 7)}`, suffix);
  if (!r) return;
  const b = await createResetAccount('B', `065${suffix.slice(0, 7)}`, suffix);
  if (!b) return;

  writeResetState({
    createdAt: new Date().toISOString(),
    suffix,
    accounts: { R: r.account, B: b.account },
  });

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Activate both dummy accounts (005 fills the plan/dates):');
  console.log(`
update public.clinics
   set is_active = true
 where user_id in ('${r.account.userId}', '${b.account.userId}');

update public.profiles
   set status = 'active'
 where id in ('${r.account.userId}', '${b.account.userId}');
`);
  console.log('Then set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the shell and run:');
  console.log(`node scripts/admin-reset-password.mjs ${r.account.normalizedPhone}`);
  console.log('Capture the one-time temporary password, then re-run:');
  console.log('node scripts/verify-accounts.mjs --reset');
}

async function resetPhase() {
  const state = readResetState();
  if (!state?.accounts?.R || !state?.accounts?.B) {
    await resetSetupPhase();
    return;
  }

  const r = state.accounts.R;
  const b = state.accounts.B;
  console.log(`\n== Password reset verification (created ${state.createdAt}, suffix ${state.suffix}) ==`);
  console.log('Enter the one-time temporary password from the admin reset script.');
  const temporaryPassword = await promptHidden('Temporary password (input hidden): ');
  if (!temporaryPassword) {
    fail('reset: temporary password was provided', 'empty input');
    return;
  }

  const oldClient = freshClient();
  const oldAttempt = await oldClient.auth.signInWithPassword({
    email: r.authEmail,
    password: isolationPassword('R', state.suffix),
  });
  if (oldAttempt.error) pass('reset: old password is rejected');
  else fail('reset: old password is rejected', 'old sign-in succeeded');

  const tempClient = freshClient();
  const tempAttempt = await tempClient.auth.signInWithPassword({
    email: r.authEmail,
    password: temporaryPassword,
  });
  if (tempAttempt.error) {
    fail('reset: temporary password signs in', tempAttempt.error.code || 'sign-in failed');
    return;
  }
  pass('reset: temporary password signs in');

  const profileR = await getProfile(tempClient, tempAttempt.data.user.id).catch(() => null);
  if (profileR?.must_change_password === true) pass('reset: must_change_password is true');
  else fail('reset: must_change_password is true', `got ${profileR?.must_change_password}`);

  const clientB = freshClient();
  const signInB = await clientB.auth.signInWithPassword({
    email: b.authEmail,
    password: isolationPassword('B', state.suffix),
  });
  if (signInB.error) {
    fail('reset: normal user B signs in', signInB.error.code || 'sign-in failed');
    return;
  }
  const profileB = await getProfile(clientB, signInB.data.user.id).catch(() => null);
  if (profileB?.must_change_password === false) pass('reset: B starts with must_change_password false');
  else fail('reset: B starts with must_change_password false', `got ${profileB?.must_change_password}`);

  const crossUpdate = await tempClient
    .from('profiles')
    .update({ must_change_password: true })
    .eq('id', b.userId)
    .select('id');
  if (crossUpdate.error || !crossUpdate.data || crossUpdate.data.length === 0) {
    pass('reset: normal user cannot set must_change_password on another profile');
  } else {
    fail('reset: normal user cannot set must_change_password on another profile', 'update succeeded');
  }

  const directUpdate = await tempClient
    .from('profiles')
    .update({ must_change_password: false })
    .eq('id', r.userId)
    .select('id');
  if (directUpdate.error || !directUpdate.data || directUpdate.data.length === 0) {
    pass('reset: owner cannot clear the flag by direct table update');
  } else {
    fail('reset: owner cannot clear the flag by direct table update', 'update succeeded');
  }

  const afterDirect = await getProfile(tempClient, tempAttempt.data.user.id).catch(() => null);
  if (afterDirect?.must_change_password === true) pass('reset: flag stayed true after direct update');
  else fail('reset: flag stayed true after direct update', `got ${afterDirect?.must_change_password}`);

  const rpc = await tempClient.rpc('clear_must_change_password');
  if (rpc.error) {
    fail('reset: owner can clear own flag via RPC', rpc.error.code || 'rpc failed');
  } else {
    pass('reset: owner can clear own flag via RPC');
  }
  const afterRpc = await getProfile(tempClient, tempAttempt.data.user.id).catch(() => null);
  if (afterRpc?.must_change_password === false) pass('reset: RPC cleared the flag');
  else fail('reset: RPC cleared the flag', `got ${afterRpc?.must_change_password}`);

  const profileBAfter = await getProfile(clientB, signInB.data.user.id).catch(() => null);
  if (profileBAfter?.must_change_password === false) pass('reset: B flag is still false');
  else fail('reset: B flag is still false', `got ${profileBAfter?.must_change_password}`);

  console.log('\n== Reset verification cleanup (admin, SQL Editor) ==');
  printResetCleanup(state);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function printCleanup(state) {
  const ids = [state.account.userId];
  const clinicIds = [state.account.clinicId];
  if (state.extras?.fallback) {
    ids.push(state.extras.fallback.userId);
    clinicIds.push(state.extras.fallback.clinicId);
  }
  console.log(`
delete from public.clinics
 where id in (${clinicIds.map((id) => `'${id}'`).join(', ')});
delete from auth.users
 where id in (${ids.map((id) => `'${id}'`).join(', ')});
`);
}

function printIsolationCleanup(state) {
  const ids = Object.values(state.accounts).map((a) => a.userId);
  const clinicIds = Object.values(state.accounts).map((a) => a.clinicId);
  const storageObject = state.seeded?.storagePath;
  const storageSql = storageObject
    ? `delete from storage.objects
  where bucket_id = 'patient-files'
    and name = '${storageObject}';
`
    : '';
  console.log(`
${storageSql}delete from public.clinics
  where id in (${clinicIds.map((id) => `'${id}'`).join(', ')});
delete from auth.users
  where id in (${ids.map((id) => `'${id}'`).join(', ')});
`);
}

function printResetCleanup(state) {
  const ids = Object.values(state.accounts).map((a) => a.userId);
  const clinicIds = Object.values(state.accounts).map((a) => a.clinicId);
  console.log(`
delete from public.clinics
  where id in (${clinicIds.map((id) => `'${id}'`).join(', ')});
delete from auth.users
  where id in (${ids.map((id) => `'${id}'`).join(', ')});
`);
  console.log('Then remove the local state file: scripts/.verify-reset-state.json');
}

async function main() {
  const lockedArg = process.argv.find((arg) => arg.startsWith('--locked'));
  if (lockedArg) {
    const expected = lockedArg.includes('=') ? lockedArg.split('=')[1] : '';
    if (expected !== 'suspended' && expected !== 'expired') {
      console.error('Use --locked=suspended or --locked=expired.');
      process.exitCode = 1;
      return;
    }
    await lockedPhase(expected);
  } else if (process.argv.includes('--activated')) {
    await activatedPhase();
  } else if (process.argv.includes('--reactivated')) {
    await reactivatedPhase();
  } else if (process.argv.includes('--isolation')) {
    await isolationPhase();
  } else if (process.argv.includes('--reset')) {
    await resetPhase();
  } else {
    await pendingPhase();
  }

  console.log(`\n== Result: ${passes} passed, ${failures} failed ==`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error('\nUnexpected error:', error?.message || error);
  process.exitCode = 1;
});
