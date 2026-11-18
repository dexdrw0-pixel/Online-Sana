// Account helpers for the Supabase build.
//
// Access is account-based: email+password or phone+password. Phone accounts
// are mapped to a synthetic email under PHONE_EMAIL_DOMAIN because Supabase
// Auth always stores an email; the user only ever types a phone number.
//
// Nothing here trusts the client for authorisation. The database trigger and
// RLS policies decide whether an account is active.

import { supabase, isSupabaseConfigured } from './supabaseClient';
import { PHONE_EMAIL_DOMAIN } from './accountConfig';

export const PROFILE_COLUMNS =
  'id, clinic_id, role, full_name, email, phone, status, activated_at, subscription_expires_at, created_at, clinic:clinics(is_active)';

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error(
      'Sana Cloud is not configured (missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).'
    );
  }
  return supabase;
}

// Accepts 05/06/07XXXXXXXX, +213XXXXXXXXX, 00213XXXXXXXXX, 213XXXXXXXXX and
// the bare 9-digit mobile form. Returns 213XXXXXXXXX or null.
export function normalizeAlgerianPhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (!digits) return null;

  if (digits.length === 14 && digits.startsWith('00213')) return digits.slice(2);
  if (digits.length === 12 && digits.startsWith('213')) return digits;
  if (digits.length === 10 && digits.startsWith('0') && /^0[567]/.test(digits)) {
    return `213${digits.slice(1)}`;
  }
  if (digits.length === 9 && /^[567]/.test(digits)) return `213${digits}`;
  return null;
}

export function phoneAccountEmail(normalizedPhone) {
  return `${normalizedPhone}@${PHONE_EMAIL_DOMAIN}`;
}

// Single source of truth for which screen a signed-in account sees.
//
// Approval lives on the clinic (clinics.is_active). 'pending' and 'active' on
// the profile no longer grant or deny anything; only 'suspended' does. The
// status check below is a fallback for when the clinic row cannot be read at
// all (e.g. 004_clinic_activation.sql not applied yet).
export function accountState(profile) {
  if (!profile) return 'pending';
  if (profile.status === 'suspended') return 'suspended';
  if (profile.clinic) {
    if (profile.clinic.is_active === false) return 'pending';
  } else if (profile.status !== 'active') {
    return 'pending';
  }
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
  if (profile.status === 'suspended') return false;
  if (profile.clinic && profile.clinic.is_active === false) return false;
  if (!profile.subscription_expires_at) return true;
  return new Date(profile.subscription_expires_at).getTime() > Date.now();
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
      lastError = err;
    }
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (lastError) throw lastError;
  return null;
}

export async function signUpAccount({ method, fullName, clinicName, email, phone, password }) {
  const client = requireClient();

  let authEmail = '';
  let normalizedPhone = null;

  if (method === 'phone') {
    normalizedPhone = normalizeAlgerianPhone(phone);
    if (!normalizedPhone) {
      throw new Error('invalid_phone');
    }
    authEmail = phoneAccountEmail(normalizedPhone);
  } else {
    authEmail = String(email || '').trim().toLowerCase();
    if (!authEmail) throw new Error('invalid_email');
  }

  const { data, error } = await client.auth.signUp({
    email: authEmail,
    password,
    options: {
      data: {
        full_name: String(fullName || '').trim() || null,
        clinic_name: String(clinicName || '').trim() || null,
        phone: normalizedPhone,
      },
    },
  });
  if (error) throw error;
  return { ...data, authEmail, phone: normalizedPhone };
}

export async function signInAccount({ method, email, phone, password }) {
  const client = requireClient();

  let authEmail = '';
  if (method === 'phone') {
    const normalizedPhone = normalizeAlgerianPhone(phone);
    if (!normalizedPhone) throw new Error('invalid_phone');
    authEmail = phoneAccountEmail(normalizedPhone);
  } else {
    authEmail = String(email || '').trim().toLowerCase();
    if (!authEmail) throw new Error('invalid_email');
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: authEmail,
    password,
  });
  if (error) throw error;
  return data;
}

// Email accounts: Supabase sends the reset link (Site URL in the dashboard is
// the redirect). Phone accounts have no mailbox, so the caller shows the
// "contact the administrator" message instead.
export async function requestPasswordReset(email) {
  const client = requireClient();
  const address = String(email || '').trim().toLowerCase();
  if (!address) throw new Error('invalid_email');
  const { error } = await client.auth.resetPasswordForEmail(address);
  if (error) throw error;
}

// Map common Supabase Auth errors to translation keys so the three languages
// stay consistent. Returns null for anything unknown (the caller shows the
// raw message instead of hiding useful information).
export function authErrorTranslationKey(message, { method } = {}) {
  const msg = String(message || '').toLowerCase();
  if (!msg) return null;
  if (msg.includes('invalid login credentials')) return 'auth.invalidCredentials';
  if (msg.includes('user already registered') || msg.includes('already been registered')) {
    return method === 'phone' ? 'auth.phoneInUse' : 'auth.emailInUse';
  }
  if (msg.includes('password should be at least') || msg.includes('password is too short')) {
    return 'auth.passwordMin';
  }
  if (msg.includes('email not confirmed')) return 'auth.emailNotConfirmed';
  if (msg.includes('invalid format') || msg.includes('unable to validate email')) {
    return 'auth.invalidEmail';
  }
  if (msg.includes('for security purposes') || msg.includes('rate limit')) {
    return 'auth.rateLimited';
  }
  if (msg.includes('invalid phone')) return 'auth.invalidPhone';
  return null;
}

export async function signOutAccount() {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
