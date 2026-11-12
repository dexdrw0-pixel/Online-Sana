// The renderer's single HTTP client. Prefers the runtime config exposed by the
// Electron preload (this changes in client mode to point at the clinic server
// on the LAN); falls back to the build-time Vite env for browser/dev usage.
const desktop = (typeof window !== 'undefined' && window.sanaDesktop?.config) || null;

export const API_BASE = desktop?.apiBase || import.meta.env.VITE_API_URL || 'http://127.0.0.1:4100/api';

export const FILE_BASE = desktop?.fileBase || import.meta.env.VITE_FILE_URL || 'http://127.0.0.1:4100';

// Connected clinic-mode device token (client machines present this on every
// request; the server's LAN device gate requires it for non-loopback traffic).
const DEVICE_TOKEN = desktop?.deviceToken || null;

const TOKEN_KEY = 'sana_token';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function tokenQueryString() {
  const t = getToken();
  return t ? `?token=${encodeURIComponent(t)}` : '';
}

// Central fetch wrapper. Attaches the bearer token, parses JSON, and maps
// HTTP errors + server { error: message } payloads into thrown Errors so the
// UI can surface them the same way it did with PostgREST failures.
export async function apiFetch(path, { method = 'GET', body, formData, timeoutMs } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (DEVICE_TOKEN) headers['X-Sana-Device'] = DEVICE_TOKEN;

  let payload;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: payload,
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch {
    const hint =
      desktop?.mode === 'client'
        ? 'Cannot reach the clinic server. Check that the Sana server computer is on and connected to the clinic network.'
        : 'Cannot reach the local server. Is Sana running?';
    throw new Error(hint);
  }

  if (res.status === 401) {
    clearToken();
    // NOTE: no forced navigation here. Route guards (RequireValidLicense +
    // /activate's session healing) own all redirects; navigating from inside
    // the fetch layer caused an /activate <-> /dashboard redirect loop whenever
    // the local session was missing.
    throw new Error('Session expired');
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (typeof data?.error === 'string' && data.error) ||
      data?.error?.message ||
      `Request failed (${res.status})`;
    const error = new Error(message);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

export function fileUrl(path) {
  if (!path) return null;
  // Browser <img>/<a> requests cannot send X-Sana-Device, so the paired device
  // token goes in the query alongside the session token. The LAN server
  // accepts it for the /files/ download route only.
  const params = new URLSearchParams();
  const sessionToken = getToken();
  if (sessionToken) params.set('token', sessionToken);
  if (DEVICE_TOKEN) params.set('device', DEVICE_TOKEN);
  const qs = params.toString();
  return `${FILE_BASE}/files/${path}${qs ? `?${qs}` : ''}`;
}

export function uploadFileUrl(patientId) {
  return `${API_BASE}/patients/${patientId}/files`;
}