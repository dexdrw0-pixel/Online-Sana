// License helpers: device fingerprint, key hashing, localStorage state,
// and thin wrappers around the Supabase license RPCs.
//
// Storage shape:
//   localStorage['sana_device_id'] -> string (stable random UUID)
//   localStorage['sana_license']   -> JSON { license_id, expires_at, plan?,
//                                            clinic_id?, clinic_setup_complete? }
//
// NEVER query the `licenses` table directly — always go through RPCs.

import { supabase, isSupabaseConfigured } from './supabaseClient';
import { apiFetch, getToken, setToken } from './apiClient';

export const DEVICE_STORAGE_KEY = 'sana_device_id';
export const LICENSE_STORAGE_KEY = 'sana_license';

function randomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts (e.g. some Electron file:// edge cases).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Stable per-device fingerprint: generate once, reuse on every launch.
export function getDeviceFingerprint() {
  try {
    let id = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (!id) {
      id = randomId();
      localStorage.setItem(DEVICE_STORAGE_KEY, id);
    }
    return id;
  } catch {
    // localStorage unavailable (private mode etc.) — fall back to an
    // in-memory id so RPCs still work for this session.
    if (!getDeviceFingerprint._mem) getDeviceFingerprint._mem = randomId();
    return getDeviceFingerprint._mem;
  }
}

// SHA-256 hash the (trimmed) license key via Web Crypto, hex-encoded.
// NOTE: the key is treated as opaque — no plan parsing, no case folding.
// Only surrounding whitespace is trimmed. If the server normalizes keys
// differently (e.g. uppercases before hashing), adjust here to match.
export async function sha256Hex(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function readLicense() {
  try {
    const raw = localStorage.getItem(LICENSE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeLicense(patch) {
  const current = readLicense() || {};
  const next = { ...current, ...patch };
  try {
    localStorage.setItem(LICENSE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors — in-memory state still lets this session continue
  }
  return next;
}

export function clearLicense() {
  try {
    localStorage.removeItem(LICENSE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isExpiredLocal(license) {
  if (!license?.expires_at) return false;
  return new Date(license.expires_at).getTime() <= Date.now();
}

export function needsClinicSetup(license) {
  return license && license.clinic_setup_complete !== true;
}

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error(
      'License service is not configured (missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).'
    );
  }
}

// POST-activation: { success, expires_at, plan, license_id } or { success: false, error }
export async function rpcActivateLicense({ keyHash, deviceFingerprint }) {
  requireSupabase();
  const { data, error } = await supabase.rpc('activate_license', {
    p_key_hash: keyHash,
    p_device_fingerprint: deviceFingerprint,
  });
  if (error) throw error;
  return data;
}

// Background check: { valid, expires_at } or { valid: false, error }
export async function rpcCheckLicenseStatus({ licenseId, deviceFingerprint }) {
  requireSupabase();
  const { data, error } = await supabase.rpc('check_license_status', {
    p_license_id: licenseId,
    p_device_fingerprint: deviceFingerprint,
  });
  if (error) throw error;
  return data;
}

// Clinic link: { success, clinic_id } or { success: false, error }
export async function rpcLinkLicenseToClinic({ licenseId, clinicName, ownerName, deviceFingerprint }) {
  requireSupabase();
  const { data, error } = await supabase.rpc('link_license_to_clinic', {
    p_license_id: licenseId,
    p_clinic_name: clinicName,
    p_owner_name: ownerName,
    p_device_fingerprint: deviceFingerprint,
  });
  if (error) throw error;
  return data;
}

// Map backend error codes to user-facing messages.
export function licenseErrorMessage(code, fallback = 'Activation failed. Please try again.') {
  switch (code) {
    case 'invalid_key':
      return 'Invalid license key. Please check the key and try again.';
    case 'expired':
      return 'This license has expired.';
    case 'already_activated_elsewhere':
      return 'This license is already active on another device.';
    case 'revoked':
      return 'This license has been revoked.';
    default:
      return fallback;
  }
}

// ── Local session bridge ───────────────────────────────────────────────────
// The dashboard reads/writes the LOCAL database behind a bearer session
// (sana_token). After a license is activated + linked in Supabase, mirror the
// licensed clinic locally and adopt the issued session. The server endpoint is
// idempotent by license_id, so healing a lost session is a single call.

export async function establishLocalSession({ licenseId, clinicName, ownerName, plan }) {
  const deviceFingerprint = getDeviceFingerprint();
  // In Electron, record the activated license in the server's on-disk ledger
  // BEFORE the network call: the HTTP endpoint only mirrors/repairs licenses
  // it can tie to this install, so the embedded app seeds it through the
  // main-process channel (not over the network API).
  if (typeof window !== 'undefined' && window.sanaDesktop?.registerLicense) {
    await window.sanaDesktop.registerLicense({
      license_id: licenseId,
      fingerprint: deviceFingerprint,
      clinic_name: clinicName,
      owner_name: ownerName,
      plan: plan ?? null,
    });
  }
  const data = await apiFetch('/auth/license', {
    method: 'POST',
    body: {
      license_id: licenseId,
      clinic_name: clinicName,
      owner_name: ownerName,
      plan: plan ?? null,
      device_fingerprint: deviceFingerprint,
    },
  });
  if (!data?.token || !data?.clinic) {
    throw new Error('The local service did not return a session.');
  }
  setToken(data.token);
  return data;
}

// Re-create the local session from the cached license (after a token expiry,
// DB reinstall, etc.). Returns the session { token, clinic } or null when
// there is nothing to heal (no token needed, or no completed setup cached).
// Throws when the local service is unreachable or refuses.
export async function ensureLocalSession() {
  if (getToken()) return null;
  const license = readLicense();
  if (!license?.license_id || license.clinic_setup_complete !== true || isExpiredLocal(license)) {
    return null;
  }
  return establishLocalSession({
    licenseId: license.license_id,
    clinicName: license.clinic_name,
    ownerName: license.owner_name,
    plan: license.plan,
  });
}
