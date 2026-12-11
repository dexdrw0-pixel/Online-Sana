// Account helpers for the Supabase build.
//
// Accounts are phone + password only. The number is mapped to a synthetic email
// under PHONE_EMAIL_DOMAIN because Supabase Auth always stores an email; the
// user never sees or types an email.
//
// Nothing here trusts the client for authorisation. The database trigger and
// RLS policies decide whether an account is active, which plan it bought and
// when the subscription ends.

import { supabase, isSupabaseConfigured } from './supabaseClient';
import { PHONE_EMAIL_DOMAIN } from './accountConfig';
import { DEFAULT_PLAN, PLAN_IDS } from './plans';
import { normalizeAlgerianPhone } from './phone';

export { normalizeAlgerianPhone };

export const PROFILE_COLUMNS =
  'id, clinic_id, role, full_name, email, phone, status, requested_plan, plan, activated_at, subscription_expires_at, must_change_password, created_at, clinic:clinics(is_active)';

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error(
      'Sana Cloud is not configured (missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).'
    );
  }
  return supabase;
}

// Accepts 05/06/07XXXXXXXX, +213XXXXXXXXX, 00213XXXXXXXXX, 213XXXXXXXXX and
// the bare 9-digit mobile form. The implementation lives in ./phone.js so it
// can also be imported by the verification script.

export function phoneAccountEmail(normalizedPhone) {
  return `${normalizedPhone}@${PHONE_EMAIL_DOMAIN}`;
}

// Single source of truth for which screen a signed-in account sees. Matches
// public.is_account_active() in the database:
//   clinic active + status = 'active' + subscription not expired.
// 'suspended' is the per-member block; 'pending' is either an unapproved clinic
// or a profile the trigger has not promoted yet.
export function accountState(profile) {
  if (!profile) return 'pending';
  if (profile.status === 'suspended') return 'suspended';
  if (profile.clinic && profile.clinic.is_active === false) return 'pending';
  if (profile.status !== 'active') return 'pending';
  if (
    profile.subscription_expires_at &&
    new Date(profile.subscription_expires_at).getTime() <= Date.now()
  ) {
    return 'expired';
  }
  return 'active';
}

export function isSubscriptionCurrent(profile) {
  if (!profile) return false;
  if (profile.status !== 'active') return false;
  if (profile.clinic && profile.clinic.is_active === false) return false;
  if (!profile.subscription_expires_at) return true;
  return new Date(profile.subscription_expires_at).getTime() > Date.now();
}

function errorStatus(error) {
  return Number(error?.status ?? error?.statusCode) || 0;
}

// Supabase/PostgREST errors do not all carry the same shape. Network failures,
// aborted requests and 5xx responses are transient: the account must stay as it
// was until a definitive answer arrives.
export function isRetryableAuthError(error) {
  if (!error) return false;
  const name = String(error.name || '');
  const message = String(error.message || error.error_description || '');
  if (name === 'TypeError' || name === 'AbortError' || name === 'AuthRetryableFetchError') return true;
  const status = errorStatus(error);
  if (status === 0 || (status >= 500 && status < 600)) return true;
  return /failed to fetch|fetch failed|network|load failed|timeout|temporarily unavailable/i.test(message);
}

// Only an explicit signed-out / invalid-token response may end a session.
// 403 (RLS/permission) and other 4xx errors are not proof that auth expired.
export function isDefinitiveAuthError(error) {
  if (!error) return false;
  if (errorStatus(error) === 401) return true;
  const code = String(error.code || '');
  const message = String(error.message || error.error_description || '');
  return code === 'PGRST301' || /jwt expired|invalid claim|invalid token|session not found/i.test(message);
}

export async function fetchProfile(userId) {
  const client = requireClient();
  if (!userId) return null;
  const { data, error } = await client
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// The auth.users row and the profile are written in the same transaction by the
// trigger, so the profile is normally present immediately. Retry briefly for
// slow connections/PostgREST schema cache warm-up.
export async function fetchProfileWithRetry(userId, attempts = 3) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const profile = await fetchProfile(userId);
      if (profile) return profile;
    } catch (err) {
      // Do not keep hammering an invalid token, and never wait between network
      // failures any longer than the short retry window below.
      if (isDefinitiveAuthError(err) || !isRetryableAuthError(err)) throw err;
      lastError = err;
    }
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (lastError) throw lastError;
  return null;
}

export async function signUpAccount({
  fullName,
  clinicName,
  phone,
  password,
  requestedPlan,
}) {
  const client = requireClient();

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!normalizedPhone) {
    throw new Error('invalid_phone');
  }

  const plan = PLAN_IDS.includes(requestedPlan) ? requestedPlan : DEFAULT_PLAN;

  const { data, error } = await client.auth.signUp({
    email: phoneAccountEmail(normalizedPhone),
    password,
    options: {
      data: {
        full_name: String(fullName || '').trim() || null,
        clinic_name: String(clinicName || '').trim() || null,
        phone: normalizedPhone,
        requested_plan: plan,
      },
    },
  });
  if (error) throw error;
  return { ...data, phone: normalizedPhone, requestedPlan: plan };
}

export async function signInAccount({ phone, password }) {
  const client = requireClient();

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!normalizedPhone) throw new Error('invalid_phone');

  const { data, error } = await client.auth.signInWithPassword({
    email: phoneAccountEmail(normalizedPhone),
    password,
  });
  if (error) throw error;
  return data;
}

// Map common Supabase Auth errors to translation keys so the three languages
// stay consistent. Returns null for anything unknown (the caller shows the
// raw message instead of hiding useful information).
export function authErrorTranslationKey(message) {
  const msg = String(message || '').toLowerCase();
  if (!msg) return null;
  if (msg.includes('invalid login credentials')) return 'auth.invalidCredentials';
  if (msg.includes('user already registered') || msg.includes('already been registered')) {
    return 'auth.phoneInUse';
  }
  if (msg.includes('password should be at least') || msg.includes('password is too short')) {
    return 'auth.passwordMin';
  }
  if (msg.includes('email not confirmed')) return 'auth.emailNotConfirmed';
  if (msg.includes('invalid phone')) return 'auth.invalidPhone';
  if (msg.includes('phone number is required')) return 'auth.invalidPhone';
  if (msg.includes('for security purposes') || msg.includes('rate limit')) {
    return 'auth.rateLimited';
  }
  return null;
}

export async function signOutAccount() {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
