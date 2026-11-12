// Supabase client for license RPCs only.
//
// The `licenses` and `license_activations` tables are fully RLS-locked (no
// direct client access) — the client must ONLY call the three RPC functions
// via supabase.rpc():
//   - activate_license(p_key_hash, p_device_fingerprint)
//   - check_license_status(p_license_id, p_device_fingerprint)
//   - link_license_to_clinic(p_license_id, p_clinic_name, p_owner_name, p_device_fingerprint)
//
// Requires build-time env vars (Vite):
//   VITE_SUPABASE_URL
//   VITE_SUPABASE_ANON_KEY
//
// If either is missing, `supabase` is null and the license lib surfaces a
// clear "not configured" error instead of crashing.

import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(url && anonKey);

if (!isSupabaseConfigured) {
  console.warn(
    '[supabase] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set. ' +
      'License activation (/activate) will be unavailable until they are configured.'
  );
}

export const supabase = isSupabaseConfigured ? createClient(url, anonKey) : null;
