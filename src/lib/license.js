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
import { getToken, setToken, clearToken } from './apiClient';
import { invalidateContextCache } from './cloudApi';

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

// ── Cloud session bridge ────────────────────────────────────────────────────
// The dashboard's data layer authenticates with Supabase Auth (RLS uses the
// JWT's auth.uid()). There is no signup/login screen: activation provisions a
// synthetic account for the license via the security-definer
// provision_license_account() RPC, then this client signs in with a generated
// per-device secret. The secret is kept with the license cache so healing a
// lost session later is a single sign-in.

const AUTH_SECRET_BYTES = 24;

function randomSecret() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(AUTH_SECRET_BYTES);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Non-secure-context fallback. Still >= 16 chars, as the RPC requires.
  return `${randomId()}${randomId()}`.replace(/-/g, '');
}

export function licenseAccountEmail(licenseId) {
  return `license-${String(licenseId || '').toLowerCase()}@sana.local`;
}

// Provision (idempotently) + sign in. Returns { token, clinic, user } so the
// existing pages can keep calling adoptSession(session) unchanged.
export async function establishLocalSession({ licenseId, clinicName, ownerName, plan }) {
  requireSupabase();
  if (!licenseId) throw new Error('This device has no license to start a session with.');

  const deviceFingerprint = getDeviceFingerprint();
  const secret = readLicense()?.auth_secret || randomSecret();

  const { data, error } = await supabase.rpc('provision_license_account', {
    p_license_id: licenseId,
    p_device_fingerprint: deviceFingerprint,
    p_secret: secret,
    p_clinic_name: clinicName || null,
    p_owner_name: ownerName || null,
    p_plan: plan ?? null,
  });
  if (error) throw error;

  if (!data?.success) {
    const failure = new Error(
      licenseErrorMessage(data?.error, 'Could not start a cloud session for this license.')
    );
    failure.code = data?.error;
    throw failure;
  }

  const email = data.email || licenseAccountEmail(licenseId);
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email,
    password: secret,
  });
  if (authError) {
    const failure = new Error(
      authError.message || 'Could not sign in to the cloud account for this license.'
    );
    failure.status = authError.status;
    throw failure;
  }

  const accessToken = authData?.session?.access_token;
  if (!accessToken) {
    throw new Error('The cloud service did not return a session.');
  }

  setToken(accessToken);
  invalidateContextCache();
  // Persist the generated secret next to the license so the session can be
  // re-established without another activation prompt.
  await writeLicense({ auth_secret: secret, auth_email: email });

  return {
    token: accessToken,
    clinic: data.clinic || null,
    user: authData.session.user || null,
  };
}

// Re-establish the Supabase session from the cached license (after a token
// expiry, cleared browser storage, etc.). Returns the session { token, clinic }
// when it had to heal, or null when a live session already exists / there is
// nothing to heal. Throws when the cloud service is unreachable or refuses.
export async function ensureLocalSession() {
  if (isSupabaseConfigured && supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        // supabase-js refreshed the session; keep the synchronous marker in
        // sync and let AuthContext's /auth/me round-trip do the rest.
        setToken(data.session.access_token);
        return null;
      }
      // No real session: a stale marker must not make the guard think we are
      // connected, so drop it before healing.
      if (getToken()) clearToken();
    } catch {
      // Treat a failed session read like a missing one and try to heal.
    }
  } else if (getToken()) {
    return null;
  }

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
