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
// Exit code 0 = every assertion passed; 1 = at least one failed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { normalizeAlgerianPhone } from '../src/lib/phone.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const statePath = path.join(here, '.verify-accounts-state.json');

const TEST_PLAN = '6_months';
const PHONE_DOMAIN = 'phone.sana.app';

const TENANT_TABLES = [
  'patients', 'doctors', 'services', 'appointments', 'payments',
  'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
  'patient_notes', 'patient_files', 'inventory_items',
  'inventory_transactions',
];

const PROFILE_COLUMNS =
  'id, clinic_id, role, full_name, email, phone, status, requested_plan, plan, activated_at, subscription_expires_at, created_at, clinic:clinics(is_active)';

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
