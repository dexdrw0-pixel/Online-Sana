// Cloud-only password change flow. The two Auth calls are the only places a
// password is sent; nothing here logs, persists or reuses it after the call.

import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import { phoneAccountEmail, passwordErrorKey, passwordFailure, validatePasswordChange } from './password.js';

// Verifies the current password by signing in again, then updates it and clears
// the admin-reset flag through the narrow RPC in migration 009.
export async function changeAccountPassword({
  phone,
  currentPassword,
  newPassword,
  confirmPassword,
  expectedUserId = null,
}) {
  const validation = validatePasswordChange({ currentPassword, newPassword, confirmPassword });
  if (!validation.valid) throw passwordFailure(validation.code);

  if (!isSupabaseConfigured || !supabase) throw passwordFailure('notConfigured');

  const email = phoneAccountEmail(phone);
  if (!email) throw passwordFailure('invalidPhone');

  const { data: signedIn, error: signInError } = await supabase.auth.signInWithPassword({
    email,
    password: currentPassword,
  });
  if (signInError) throw passwordFailure(passwordErrorKey(signInError));
  if (expectedUserId && signedIn?.user?.id !== expectedUserId) {
    throw passwordFailure('generic');
  }

  const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
  if (updateError) throw passwordFailure(passwordErrorKey(updateError));

  // Migration 009 grants this RPC only to authenticated users and derives the
  // profile from auth.uid(), so it can only clear the caller's own flag.
  const { error: clearError } = await supabase.rpc('clear_must_change_password');
  if (clearError) throw passwordFailure('generic');

  return { userId: signedIn?.user?.id || expectedUserId || null };
}
