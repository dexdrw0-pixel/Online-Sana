// Single Supabase client for the cloud build.
//
// The whole application data layer now goes through this client. Only the
// project URL and the *publishable/anon* key are used — never a service_role
// key, which must never be shipped to a renderer.
//
// Required Vite env vars:
//   VITE_SUPABASE_URL
//   VITE_SUPABASE_ANON_KEY
//
// If either is missing, `supabase` is null and callers surface a clear
// "not configured" error instead of crashing at import time.

import { createClient } from '@supabase/supabase-js';

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

if (!isSupabaseConfigured) {
  console.warn(
    '[supabase] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set. ' +
      'Account login and all cloud data access will be unavailable until they are configured.'
  );
}

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Electron loads the SPA from file:// (and the dev build from
        // localhost); there is no OAuth redirect to detect.
        detectSessionInUrl: false,
      },
    })
  : null;
