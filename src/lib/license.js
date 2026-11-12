// License helpers: device fingerprint, key hashing, localStorage state,
// and thin wrappers around the Supabase license RPCs.
//
// Storage shape:
//   Electron: encrypted cache owned by the main process
//             (window.sanaDesktop.license, safeStorage/DPAPI on Windows).
//             The license — including its expiry — is never written as
//             plaintext, and hand-editing the blob makes decryption fail.
//   Browser/dev fallback: localStorage['sana_license'] (plaintext; dev only).
//   localStorage['sana_device_id'] -> string (stable random UUID)
//
// NEVER query the `licenses` or `license_activations` tables directly — always
// go through RPCs.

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

function desktopLicenseApi() {
  return (typeof window !== 'undefined' && window.sanaDesktop?.license) || null;
}

function readLegacyLicense() {
  try {
    const raw = localStorage.getItem(LICENSE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function removeLegacyLicense() {
  try {
    localStorage.removeItem(LICENSE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

let cachedLicense = null;
let licenseHydrated = false;

// Load the license cache once, before React mounts. In Electron this decrypts
// the main-process blob; a legacy plaintext localStorage copy (from an older
// build) is migrated into the encrypted store and then deleted.
//
// `force` re-reads after a failure. A transient read error (file briefly held
// open by a virus scanner, encryption API not ready yet) must not be latched as
// "no license", or a licensed clinic would be sent to the activation screen.
export async function hydrateLicense({ force = false } = {}) {
  if (licenseHydrated && !force) return cachedLicense;

  const api = desktopLicenseApi();
  if (!api) {
    licenseHydrated = true;
    cachedLicense = readLegacyLicense();
    return cachedLicense;
  }

  let result = null;
  try {
    result = await api.get();
  } catch {
    result = { ok: false };
  }

  if (result?.ok && result.data && typeof result.data === 'object') {
    cachedLicense = result.data;
    licenseHydrated = true;
    removeLegacyLicense(); // the encrypted copy is authoritative
    return cachedLicense;
  }

  // No encrypted cache yet (first launch after upgrade) or it could not be
  // decrypted: migrate/restore from the legacy plaintext copy when present.
  const legacy = readLegacyLicense();
  if (legacy && legacy.license_id) {
    cachedLicense = legacy;
    licenseHydrated = true;
    try {
      const saved = await api.set(legacy);
      if (saved?.ok) removeLegacyLicense();
    } catch {
      // keep the legacy copy as a fallback so a clinic is never locked out
    }
    return cachedLicense;
  }

  cachedLicense = null;
  // Only latch when the main process definitively reported "nothing stored"
  // (ok: true, data: null). A read/decrypt failure stays unlatched so a retry
  // can still recover the cache instead of falling through to activation.
  if (result?.ok === true) licenseHydrated = true;
  return null;
}

export function isLicenseHydrated() {
  return licenseHydrated;
}

export function readLicense() {
  if (licenseHydrated) return cachedLicense;
  // Called before hydration (or in a plain browser): best-effort legacy read.
  return readLegacyLicense();
}

export async function writeLicense(patch) {
  const current = readLicense() || {};
  const next = { ...current, ...patch };
  cachedLicense = next;

  const api = desktopLicenseApi();
  if (api) {
    try {
      await api.set(next);
      removeLegacyLicense();
    } catch {
      // Keep the in-memory state; the next write retries persistence.
    }
  } else {
    try {
      localStorage.setItem(LICENSE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors — in-memory state still lets this session continue
    }
  }
  return next;
}

export function clearLicense() {
  cachedLicense = null;
  const api = desktopLicenseApi();
  if (api) {
    Promise.resolve(api.clear()).catch(() => {});
  }
  removeLegacyLicense();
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

// POST-activation: { success, expires_at, plan, license_id, reactivated? }
// or { success: false, error }.
// Error codes: invalid_key, invalid_fingerprint, expired, revoked, disabled,
// activation_limit_reached.
export async function rpcActivateLicense({ keyHash, deviceFingerprint }) {
  requireSupabase();
  const { data, error } = await supabase.rpc('activate_license', {
    p_key_hash: keyHash,
    p_device_fingerprint: deviceFingerprint,
  });
  if (error) throw error;
  return data;
}

// Background check: { valid, expires_at } or { valid: false, error }.
// Error codes: expired, revoked, disabled, not_activated, not_found.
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

// Definitive server verdicts that justify removing the cached local license.
// Anything else (network failure, unknown server error, not_activated, …) must
// keep the cached license so an outage cannot lock a working clinic out.
export const TERMINAL_LICENSE_ERRORS = new Set(['expired', 'revoked', 'disabled']);

export function isTerminalLicenseError(code) {
  return TERMINAL_LICENSE_ERRORS.has(code);
}

// Map backend error codes to user-facing messages.
export function licenseErrorMessage(code, fallback = 'Activation failed. Please try again.') {
  switch (code) {
    case 'invalid_key':
      return 'Invalid license key. Please check the key and try again.';
    case 'invalid_fingerprint':
      return 'Could not identify this device. Please restart Sana and try again.';
    case 'expired':
      return 'This license has expired. Please contact support to renew it.';
    case 'revoked':
      return 'This license has been revoked. Please contact support.';
    case 'disabled':
      return 'This license has been disabled. Please contact support.';
    case 'activation_limit_reached':
      return 'Activation limit reached, contact support';
    case 'not_activated':
      return 'This device is not activated for this license. Please enter your license key again.';
    case 'not_found':
      return 'This license could not be found. Please check the key and try again.';
    case 'already_activated_elsewhere':
      return 'This license is already active on another device. Contact support to move it.';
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
    timeoutMs: 15000,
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
