// Admin-assisted password reset for Sana Cloud phone accounts.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     node scripts/admin-reset-password.mjs 0555123456
//
// The service-role key is read ONLY from the environment. This script never
// reads .env, never prints the key and never writes it to any file. Apply
// supabase/migrations/009_must_change_password.sql before using it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createClient } from '@supabase/supabase-js';
import { normalizeAlgerianPhone, phoneAccountEmail } from '../src/lib/password.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_PATH = path.join(here, '.admin-actions.log');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error(
    'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Export both in the current shell; ' +
      'this script reads environment variables only and never reads .env.'
  );
  process.exit(1);
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function generateTemporaryPassword() {
  // Guarantees upper, lower, digit and symbol, then 24 random URL-safe bytes.
  return `Aa1!${randomBytes(24).toString('base64url')}`;
}

function clinicNameOf(profile) {
  const clinic = profile?.clinic;
  if (Array.isArray(clinic)) return clinic[0]?.name || 'Unknown clinic';
  return clinic?.name || 'Unknown clinic';
}

async function findAuthUserByEmail(client, email) {
  const target = email.toLowerCase();
  for (let page = 1; ; page += 1) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users || [];
    const found = users.find((user) => String(user.email || '').toLowerCase() === target);
    if (found) return found;
    if (users.length < 200) return null;
  }
}

async function findProfile(client, user) {
  let { data, error } = await client
    .from('profiles')
    .select('id, phone, clinic:clinics(name)')
    .eq('id', user.id)
    .maybeSingle();
  if (error) throw error;

  if (!data && user.email) {
    const result = await client
      .from('profiles')
      .select('id, phone, clinic:clinics(name)')
      .eq('email', String(user.email).toLowerCase())
      .maybeSingle();
    if (result.error) throw result.error;
    data = result.data;
  }
  return data;
}

async function signOutEverywhere(client, email, password) {
  // A valid user JWT is required for admin.signOut(scope: 'global'). Sign in
  // with the new temporary password only to obtain that JWT; the token is kept
  // in memory and is never printed or persisted.
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const accessToken = data?.session?.access_token;
  if (!accessToken) throw new Error('no access token');

  const { error: signOutError } = await client.auth.admin.signOut(accessToken, 'global');
  if (signOutError) throw signOutError;

  // Clear the script's in-memory session as well.
  await client.auth.signOut({ scope: 'local' }).catch(() => {});
}

async function main() {
  const rawPhone = process.argv[2];
  if (!rawPhone) {
    fail('Usage: node scripts/admin-reset-password.mjs <phone>');
    return;
  }

  const normalized = normalizeAlgerianPhone(rawPhone);
  if (!normalized) {
    fail('Invalid phone. Use an Algerian mobile (05/06/07..., +213... or 00213...).');
    return;
  }

  const client = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const email = phoneAccountEmail(normalized);
  const user = await findAuthUserByEmail(client, email).catch(() => null);
  if (!user) {
    fail(`No Supabase Auth user found for phone ${normalized}.`);
    return;
  }

  const profile = await findProfile(client, user).catch(() => null);
  if (!profile) {
    fail(`No profile found for phone ${normalized}.`);
    return;
  }

  const clinicName = clinicNameOf(profile);
  const rl = createInterface({ input, output });
  let answer;
  try {
    answer = await rl.question(
      `Reset password for clinic "${clinicName}" and phone ${normalized}? Type RESET to continue: `
    );
  } finally {
    rl.close();
  }
  if (answer.trim() !== 'RESET') {
    console.log('Cancelled. No changes were made.');
    return;
  }

  const temporaryPassword = generateTemporaryPassword();
  let mutated = false;
  let completed = false;

  try {
    const { error: passwordError } = await client.auth.admin.updateUserById(user.id, {
      password: temporaryPassword,
    });
    if (passwordError) throw passwordError;
    mutated = true;

    const { data: updated, error: flagError } = await client
      .from('profiles')
      .update({ must_change_password: true })
      .eq('id', user.id)
      .select('id');
    if (flagError) throw flagError;
    if (!updated || updated.length === 0) throw new Error('profile not updated');

    await signOutEverywhere(client, email, temporaryPassword);
    completed = true;
  } catch (error) {
    // Print only a code — never the key, token, temporary password or raw body.
    fail(`Reset failed (${error?.code || 'unknown'}).`);
  } finally {
    if (mutated) {
      try {
        fs.appendFileSync(
          AUDIT_PATH,
          `${new Date().toISOString()}\t${normalized}\tpassword_reset\n`,
          'utf8'
        );
      } catch {
        console.error('Audit write failed; record this reset manually.');
        process.exitCode = 1;
      }
    }
  }

  if (completed && process.exitCode !== 1) {
    console.log('Password reset applied and all sessions signed out.');
    console.log(`Temporary password (shown once): ${temporaryPassword}`);
  }
}

main().catch(() => fail('Reset failed. No changes were made.'));
