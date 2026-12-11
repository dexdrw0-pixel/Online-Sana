// Pure password helpers shared by the Settings form, the forced-password gate
// and the offline test script. No Supabase client and no secrets live here.

import { PHONE_EMAIL_DOMAIN } from './accountConfig.js';
import { normalizeAlgerianPhone } from './phone.js';

export const MIN_PASSWORD_LENGTH = 8;

export { normalizeAlgerianPhone };

// Supabase Auth stores phone accounts under a synthetic email. Accept either a
// raw phone or an already-normalised one, and return null for invalid input.
export function phoneAccountEmail(phone) {
  const normalized = normalizeAlgerianPhone(phone);
  return normalized ? `${normalized}@${PHONE_EMAIL_DOMAIN}` : null;
}

// Returns a stable code, never user input, so callers can translate it.
export function validatePasswordChange({ currentPassword = '', newPassword = '', confirmPassword = '' }) {
  if (!currentPassword) return { valid: false, code: 'currentRequired' };
  if (!newPassword) return { valid: false, code: 'newRequired' };
  if (String(newPassword).length < MIN_PASSWORD_LENGTH) return { valid: false, code: 'tooShort' };
  if (newPassword === currentPassword) return { valid: false, code: 'sameAsCurrent' };
  if (!confirmPassword) return { valid: false, code: 'confirmRequired' };
  if (newPassword !== confirmPassword) return { valid: false, code: 'mismatch' };
  return { valid: true, code: null };
}

// Maps any Supabase/auth/network error to a fixed translation key. The raw
// message is deliberately discarded: it must never reach the UI or a log.
export function passwordErrorKey(error) {
  if (error?.passwordErrorKey) return String(error.passwordErrorKey);

  const message = String(error?.message || error?.error_description || '').toLowerCase();
  const code = String(error?.code || error?.name || '').toLowerCase();
  if (!message && !code) return 'generic';

  if (
    message.includes('invalid login credentials') ||
    message.includes('invalid password') ||
    message.includes('incorrect password') ||
    message.includes('email not confirmed')
  ) {
    return 'invalidCurrent';
  }
  if (
    code === 'network_error' ||
    message.includes('failed to fetch') ||
    message.includes('fetch failed') ||
    message.includes('load failed') ||
    message.includes('network') ||
    message.includes('timeout') ||
    message.includes('temporarily unavailable')
  ) {
    return 'network';
  }
  if (message.includes('for security purposes') || message.includes('rate limit')) {
    return 'rateLimited';
  }
  if (
    message.includes('password should be at least') ||
    message.includes('password is too short') ||
    message.includes('weak password') ||
    message.includes('password is weak')
  ) {
    return 'weak';
  }
  return 'generic';
}

export function passwordFailure(code) {
  const error = new Error(code);
  error.passwordErrorKey = code;
  return error;
}
