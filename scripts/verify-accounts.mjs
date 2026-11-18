// Real-request verification for the account system (002_accounts.sql).
//
// Uses ONLY the publishable/anon key, exactly like the shipped app. It never
// uses or needs a service_role key; the two admin steps are printed as SQL for
// you to run in the Supabase SQL Editor.
//
// Usage (after 001_init.sql AND 002_accounts.sql are applied):
//
//   node scripts/verify-accounts.mjs             # signup + pending lockdown
//   node scripts/verify-accounts.mjs --isolation # after activating the two
//                                                # test accounts with the
//                                                # printed SQL
//   node scripts/verify-accounts.mjs --locked=suspended
//   node scripts/verify-accounts.mjs --locked=expired
//   node scripts/verify-accounts.mjs --locked=clinic
//                                                # after the matching admin
//                                                # UPDATE from the SQL printed
//                                                # by the previous phase
//
// Exit code 0 = every assertion passed; 1 = at least one failed.
//
// Reading VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY: process env first, then
// .env in the repository root.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const statePath = path.join(here, '.verify-accounts-state.json');

const TENANT_TABLES = [
  'patients', 'doctors', 'services', 'appointments', 'payments',
  'treatment_plans', 'treatment_plan_items', 'treatment_plan_status_history',
  'patient_notes', 'patient_files', 'inventory_items',
  'inventory_transactions',
];
// conversations / chat_messages are not listed: 003_drop_chat_tables.sql
// removes them, and nothing in src/ uses them.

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
    .select('id, clinic_id, role, full_name, email, phone, status, activated_at, subscription_expires_at, clinic:clinics(is_active)')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function signUpTestAccount({ method, suffix, label }) {
  const client = freshClient();
  const password = `SanaVerify!${suffix}`;
  const fullName = `Sana Verify ${label}`;
  const clinicName = `Sana Verify Clinic ${label}`;
  const emailDomain = method === 'email' ? 'example.com' : null;

  let authEmail;
  let phone = null;
  if (method === 'email') {
    authEmail = `sana.verify.${suffix}.${label.toLowerCase()}@${emailDomain}`;
  } else {
    phone = `05${suffix}`;
    authEmail = `2135${suffix}@phone.sana.app`;
  }

  const { data, error } = await client.auth.signUp({
    email: authEmail,
    password,
    options: { data: { full_name: fullName, clinic_name: clinicName, phone } },
  });

  if (error) {
    fail(`signup (${method})`, error.message);
    return null;
  }
  if (!data?.user) {
    fail(`signup (${method})`, 'no user returned');
    return null;
  }
  if (!data.session) {
    fail(
      `signup (${method}) returned no session`,
      'Dashboard -> Authentication -> Providers -> Email -> "Confirm email" must be OFF'
    );
  }

  const profile = await getProfile(client, data.user.id).catch((err) => {
    fail(`profile read after ${method} signup`, err.message);
    return null;
  });

  if (!profile) return null;

  if (profile.status !== 'pending') {
    fail(`${method} signup status is pending`, `got "${profile.status}"`);
  } else {
    pass(`${method} signup created a pending profile`);
  }
  if (!profile.clinic_id) {
    fail(`${method} signup linked a clinic`, 'clinic_id is empty');
  } else {
    pass(`${method} signup linked a clinic (${profile.clinic_id})`);
  }

  // Approval lives on the clinic: a brand-new clinic must be inactive.
  if (!profile.clinic) {
    fail(
      `${method} clinic is readable while pending`,
      'clinic embed is null — is 004_clinic_activation.sql applied?'
    );
  } else if (profile.clinic.is_active === false) {
    pass(`${method} clinic starts inactive (awaits admin approval)`);
  } else {
    fail(`${method} clinic starts inactive`, 'clinics.is_active is already true');
  }

  // A. Every tenant table must return zero rows (or deny) while pending.
  for (const table of TENANT_TABLES) {
    const { data: rows, error: selectError } = await client
      .from(table)
      .select('id')
      .limit(1);
    if (selectError) {
      if (isMissingTable(selectError)) {
        fail(`pending ${method}: ${table}`, 'table missing — is 002_accounts.sql applied?');
      } else {
        pass(`pending ${method}: ${table} denied (${selectError.code || 'error'})`);
      }
      continue;
    }
    if (Array.isArray(rows) && rows.length === 0) {
      pass(`pending ${method}: ${table} returns 0 rows`);
    } else {
      fail(`pending ${method}: ${table} leaked rows`, JSON.stringify(rows?.slice(0, 2)));
    }
  }

  // B. Storage must be empty or denied while pending.
  const { data: objects, error: storageError } = await client.storage
    .from('patient-files')
    .list('');
  if (storageError) {
    pass(`pending ${method}: storage denied (${storageError.message})`);
  } else if (!objects || objects.length === 0) {
    pass(`pending ${method}: storage returns 0 objects`);
  } else {
    fail(`pending ${method}: storage leaked objects`, JSON.stringify(objects.slice(0, 2)));
  }

  // C. A pending account cannot write tenant data.
  const { data: inserted, error: insertError } = await client
    .from('patients')
    .insert({ clinic_id: profile.clinic_id, name: `PENDING WRITE ${label}` })
    .select('id');
  if (insertError) {
    pass(`pending ${method}: tenant insert denied`);
  } else if (!inserted || inserted.length === 0) {
    pass(`pending ${method}: tenant insert wrote nothing`);
  } else {
    fail(`pending ${method}: tenant insert SUCCEEDED`, JSON.stringify(inserted));
  }

  // D. Self-activation / privilege escalation must be impossible.
  const escalations = [
    ['status', { status: 'active' }],
    ['role', { role: 'staff' }],
    ['subscription_expires_at', { subscription_expires_at: new Date(Date.now() + 86400000).toISOString() }],
    ['activated_at', { activated_at: new Date().toISOString() }],
    ['clinic_id', { clinic_id: randomUUID() }],
  ];
  for (const [field, patch] of escalations) {
    const { data: updated, error: updateError } = await client
      .from('profiles')
      .update(patch)
      .eq('id', profile.id)
      .select(field);
    if (updateError) {
      pass(`pending ${method}: cannot update ${field}`);
    } else if (!updated || updated.length === 0) {
      pass(`pending ${method}: update ${field} changed nothing`);
    } else {
      fail(`pending ${method}: SELF-UPDATE ${field} SUCCEEDED`, JSON.stringify(updated));
    }
  }

  // D2. A pending account must not be able to approve its own clinic.
  const { data: selfApproved, error: approveError } = await client
    .from('clinics')
    .update({ is_active: true })
    .eq('id', profile.clinic_id)
    .select('id, is_active');
  if (approveError || !selfApproved || selfApproved.length === 0) {
    pass(`pending ${method}: cannot activate its own clinic`);
  } else {
    fail(`pending ${method}: SELF-APPROVED ITS CLINIC`, JSON.stringify(selfApproved));
  }

  // E. The harmless field must still be editable (the UI edits the display name).
  const { data: renamed, error: renameError } = await client
    .from('profiles')
    .update({ full_name: `${fullName} II` })
    .eq('id', profile.id)
    .select('full_name');
  if (renameError) {
    fail(`pending ${method}: full_name update should work`, renameError.message);
  } else if (renamed?.[0]?.full_name === `${fullName} II`) {
    pass(`pending ${method}: full_name update works`);
  } else {
    fail(`pending ${method}: full_name update returned nothing`);
  }

  return {
    method,
    label,
    authEmail,
    phone,
    password,
    userId: profile.id,
    clinicId: profile.clinic_id,
  };
}

async function pendingPhase() {
  const suffix = randomSuffix();
  console.log(`\n== Signup + pending lockdown (suffix ${suffix}) ==`);
  console.log(`Project: ${SUPABASE_URL}\n`);

  const emailAccount = await signUpTestAccount({ method: 'email', suffix, label: 'Email' });
  const phoneAccount = await signUpTestAccount({ method: 'phone', suffix, label: 'Phone' });

  if (!emailAccount || !phoneAccount) {
    console.log('\nCould not create both test accounts; fix the failures above first.');
    return;
  }

  const state = {
    createdAt: new Date().toISOString(),
    accounts: { email: emailAccount, phone: phoneAccount },
  };
  writeState(state);

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Approve both test clinics with:');
  console.log(`
update public.clinics
   set is_active = true
 where id in ('${emailAccount.clinicId}', '${phoneAccount.clinicId}');
`);
  console.log('Optional 7-day subscription for both owners:');
  console.log(`
update public.profiles
   set subscription_expires_at = now() + interval '7 days'
 where id in ('${emailAccount.userId}', '${phoneAccount.userId}');
`);
  console.log('Then run: node scripts/verify-accounts.mjs --isolation');
  console.log('Cleanup after the tests with:');
  console.log(`
delete from public.clinics
 where id in ('${emailAccount.clinicId}', '${phoneAccount.clinicId}');
delete from auth.users
 where id in ('${emailAccount.userId}', '${phoneAccount.userId}');
`);
}

async function signInExisting(account) {
  const client = freshClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: account.authEmail,
    password: account.password,
  });
  if (error) throw new Error(`${account.method} sign-in failed: ${error.message}`);
  const profile = await getProfile(client, data.user.id);
  return { client, profile, user: data.user };
}

async function isolationPhase() {
  const state = readState();
  if (!state?.accounts?.email || !state?.accounts?.phone) {
    console.error('No saved test accounts. Run without --isolation first.');
    process.exitCode = 1;
    return;
  }

  console.log(`\n== Two-clinic isolation (accounts created ${state.createdAt}) ==\n`);

  const a = await signInExisting(state.accounts.email);
  const b = await signInExisting(state.accounts.phone);

  for (const [name, account] of [['email', a], ['phone', b]]) {
    if (account.profile?.status !== 'active') {
      fail(`${name} test account is active`, `status is "${account.profile?.status}"`);
      info('Run the clinic approval UPDATE printed by the pending phase.');
      return;
    }
    if (account.profile?.clinic?.is_active !== true) {
      fail(
        `${name} test clinic is approved`,
        `clinics.is_active is ${account.profile?.clinic?.is_active} — is 004_clinic_activation.sql applied?`
      );
      info('Run the clinic approval UPDATE printed by the pending phase.');
      return;
    }
    pass(`${name} test clinic is approved and the account is active`);
  }

  // Each active account may create its own patient.
  const { data: patientA, error: insertAError } = await a.client
    .from('patients')
    .insert({ clinic_id: a.profile.clinic_id, name: `SANA VERIFY A ${state.createdAt}` })
    .select('id, clinic_id, name')
    .single();
  if (insertAError || !patientA) {
    fail('clinic A can insert its own patient', insertAError?.message);
    return;
  }
  pass('clinic A can insert its own patient');

  const { data: patientB, error: insertBError } = await b.client
    .from('patients')
    .insert({ clinic_id: b.profile.clinic_id, name: `SANA VERIFY B ${state.createdAt}` })
    .select('id, clinic_id, name')
    .single();
  if (insertBError || !patientB) {
    fail('clinic B can insert its own patient', insertBError?.message);
  } else {
    pass('clinic B can insert its own patient');
  }

  // Cross-clinic reads must return nothing.
  const { data: crossRead, error: crossReadError } = await b.client
    .from('patients')
    .select('id')
    .eq('id', patientA.id);
  if (crossReadError) {
    pass(`clinic B cannot read clinic A's patient (denied: ${crossReadError.code || 'error'})`);
  } else if (!crossRead || crossRead.length === 0) {
    pass("clinic B cannot read clinic A's patient (0 rows)");
  } else {
    fail("clinic B READ clinic A's patient", JSON.stringify(crossRead));
  }

  // Cross-clinic writes must affect nothing.
  const { data: crossUpdate, error: crossUpdateError } = await b.client
    .from('patients')
    .update({ name: 'CROSS-CLINIC WRITE' })
    .eq('id', patientA.id)
    .select('id');
  if (crossUpdateError || !crossUpdate || crossUpdate.length === 0) {
    pass("clinic B cannot update clinic A's patient");
  } else {
    fail("clinic B UPDATED clinic A's patient", JSON.stringify(crossUpdate));
  }

  const { data: crossDelete, error: crossDeleteError } = await b.client
    .from('patients')
    .delete()
    .eq('id', patientA.id)
    .select('id');
  if (crossDeleteError || !crossDelete || crossDelete.length === 0) {
    pass("clinic B cannot delete clinic A's patient");
  } else {
    fail("clinic B DELETED clinic A's patient", JSON.stringify(crossDelete));
  }

  // A profile row is private even between clinics.
  const { data: crossProfile, error: crossProfileError } = await b.client
    .from('profiles')
    .select('id, status')
    .eq('id', a.profile.id);
  if (crossProfileError || !crossProfile || crossProfile.length === 0) {
    pass("clinic B cannot read clinic A's profile");
  } else {
    fail("clinic B READ clinic A's profile", JSON.stringify(crossProfile));
  }

  // Clinic A still sees its own row, proving the previous checks were not
  // simply "everything is broken".
  const { data: ownRead, error: ownReadError } = await a.client
    .from('patients')
    .select('id')
    .eq('id', patientA.id);
  if (ownReadError || ownRead?.length !== 1) {
    fail('clinic A can still read its own patient', ownReadError?.message);
  } else {
    pass('clinic A can still read its own patient');
  }

  // Best-effort cleanup of the two test patients (requires active accounts).
  await a.client.from('patients').delete().eq('id', patientA.id);
  if (patientB) await b.client.from('patients').delete().eq('id', patientB.id);
  info('Deleted both test patients (best effort).');

  console.log('\n== Next step (admin, SQL Editor) ==');
  console.log('Suspend both test accounts:');
  console.log(`
update public.profiles
   set status = 'suspended'
 where id in ('${state.accounts.email.userId}', '${state.accounts.phone.userId}');
`);
  console.log('Then run: node scripts/verify-accounts.mjs --locked=suspended');
}

// Mirrors accountState() in src/lib/account.js: the screen the shipped app shows
// for a profile. Kept in sync by hand because that module reads import.meta.env.
function derivedAccountState(profile, now = Date.now()) {
  if (!profile) return 'pending';
  if (profile.status === 'suspended') return 'suspended';
  if (profile.clinic) {
    if (profile.clinic.is_active === false) return 'pending';
  } else if (profile.status !== 'active') {
    return 'pending';
  }
  if (
    profile.subscription_expires_at &&
    new Date(profile.subscription_expires_at).getTime() <= now
  ) {
    return 'expired';
  }
  return 'active';
}

async function lockedPhase(expected) {
  const expectedState = expected === 'clinic' ? 'pending' : expected;
  const state = readState();
  if (!state?.accounts?.email || !state?.accounts?.phone) {
    console.error('No saved test accounts. Run without --isolation first.');
    process.exitCode = 1;
    return;
  }

  console.log(`\n== Locked-account verification (expecting "${expectedState}") ==\n`);

  for (const key of ['email', 'phone']) {
    const account = state.accounts[key];
    const signedIn = await signInExisting(account).catch((error) => {
      fail(`${key} account can still sign in`, error.message);
      return null;
    });
    if (!signedIn) continue;

    const { client, profile } = signedIn;
    pass(`${key} account can sign in (app then shows the locked screen)`);

    if (!profile) {
      fail(`${key} profile is readable while locked`, 'profile row missing');
      continue;
    }
    pass(`${key} profile is readable while locked (needed by the status screen)`);

    const actual = derivedAccountState(profile);
    if (actual === expectedState) {
      pass(`${key} resolves to "${expectedState}" (status=${profile.status}, clinic_active=${profile.clinic?.is_active}, expires=${profile.subscription_expires_at})`);
    } else {
      fail(`${key} resolves to "${expectedState}"`, `got "${actual}" (status=${profile.status}, clinic_active=${profile.clinic?.is_active}, expires=${profile.subscription_expires_at})`);
    }

    // No tenant data, no storage, no writes while locked.
    let leaked = 0;
    for (const table of TENANT_TABLES) {
      const { data: rows, error: selectError } = await client
        .from(table)
        .select('id')
        .limit(1);
      if (selectError) continue;
      if (Array.isArray(rows) && rows.length > 0) {
        leaked += 1;
        fail(`locked ${key}: ${table} LEAKED rows`, JSON.stringify(rows.slice(0, 2)));
      }
    }
    if (leaked === 0) pass(`locked ${key}: all ${TENANT_TABLES.length} tenant tables return 0 rows / denied`);

    const { data: objects, error: storageError } = await client.storage
      .from('patient-files')
      .list('');
    if (storageError) {
      pass(`locked ${key}: storage denied (${storageError.message})`);
    } else if (!objects || objects.length === 0) {
      pass(`locked ${key}: storage returns 0 objects`);
    } else {
      fail(`locked ${key}: storage LEAKED objects`, JSON.stringify(objects.slice(0, 2)));
    }

    const { data: inserted, error: insertError } = await client
      .from('patients')
      .insert({ clinic_id: profile.clinic_id, name: `LOCKED WRITE ${key}` })
      .select('id');
    if (insertError || !inserted || inserted.length === 0) {
      pass(`locked ${key}: tenant insert denied`);
    } else {
      fail(`locked ${key}: tenant insert SUCCEEDED`, JSON.stringify(inserted));
    }

    // A locked account must not be able to lift its own lock.
    const { data: revived, error: reviveError } = await client
      .from('profiles')
      .update({ status: 'active', subscription_expires_at: null })
      .eq('id', profile.id)
      .select('id, status');
    if (reviveError || !revived || revived.length === 0) {
      pass(`locked ${key}: cannot self-reactivate`);
    } else {
      fail(`locked ${key}: SELF-REACTIVATION SUCCEEDED`, JSON.stringify(revived));
    }

    const { data: clinicRevived, error: clinicReviveError } = await client
      .from('clinics')
      .update({ is_active: true })
      .eq('id', profile.clinic_id)
      .select('id, is_active');
    if (clinicReviveError || !clinicRevived || clinicRevived.length === 0) {
      pass(`locked ${key}: cannot activate its own clinic`);
    } else {
      fail(`locked ${key}: SELF-APPROVED ITS CLINIC`, JSON.stringify(clinicRevived));
    }
  }

  console.log('\n== Next step ==');
  if (expected === 'clinic') {
    console.log('Re-approve both clinics to continue:');
    console.log(`
update public.clinics
   set is_active = true
 where id in ('${state.accounts.email.clinicId}', '${state.accounts.phone.clinicId}');
`);
  } else if (expected === 'suspended') {
    console.log('Expire the subscription for the expired-state test:');
    console.log(`
update public.profiles
   set status = 'active',
       subscription_expires_at = now() - interval '1 day'
 where id in ('${state.accounts.email.userId}', '${state.accounts.phone.userId}');
`);
    console.log('Then run: node scripts/verify-accounts.mjs --locked=expired');
  } else if (expected === 'expired') {
    console.log('Cleanup when finished:');
    console.log(`
delete from public.clinics
 where id in ('${state.accounts.email.clinicId}', '${state.accounts.phone.clinicId}');
delete from auth.users
 where id in ('${state.accounts.email.userId}', '${state.accounts.phone.userId}');
`);
  }
}

async function main() {
  const lockedArg = process.argv.find((arg) => arg.startsWith('--locked'));
  if (lockedArg) {
    const expected = lockedArg.includes('=') ? lockedArg.split('=')[1] : '';
    if (!['suspended', 'expired', 'clinic'].includes(expected)) {
      console.error('Use --locked=suspended, --locked=expired or --locked=clinic.');
      process.exitCode = 1;
      return;
    }
    await lockedPhase(expected);
  } else if (process.argv.includes('--isolation')) {
    await isolationPhase();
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
