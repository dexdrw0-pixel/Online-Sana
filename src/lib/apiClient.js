// The renderer's single API entry point.
//
// The offline build spoke HTTP to a local (or LAN) Node server. The cloud build
// delegates every path to `cloudApi.js`, which maps the same URL-shaped calls
// onto Supabase queries and RPCs. Keeping this thin adapter means src/api.js and
// every page keep calling `apiFetch('/...')` exactly as before.
//
// `API_BASE` / `FILE_BASE` remain exported for compatibility; they are no
// longer used for network requests. `fileUrl()` returns the absolute signed
// Storage URL that `cloudApi.js` puts on each file row.

import { cloudFetch, invalidateContextCache } from './cloudApi';
import { getToken, setToken, clearToken, tokenQueryString } from './sessionStore';

export { getToken, setToken, clearToken, tokenQueryString };

const desktop = (typeof window !== 'undefined' && window.sanaDesktop?.config) || null;

// Historical constants. Nothing in the cloud path fetches these origins.
export const API_BASE = desktop?.apiBase || import.meta.env.VITE_API_URL || '';

export const FILE_BASE = desktop?.fileBase || import.meta.env.VITE_FILE_URL || '';

// Central fetch wrapper with the historical contract: resolves the parsed
// response body, throws an Error with { status, data } for API failures, and
// clears the local session marker + throws exactly "Session expired" on 401.
export async function apiFetch(path, { method = 'GET', body, formData, timeoutMs } = {}) {
  let data;
  try {
    data = await cloudFetch(path, { method, body, formData, timeoutMs });
  } catch (error) {
    if (error?.status === 401) {
      clearToken();
      invalidateContextCache();
      // No forced navigation here: route guards (RequireValidLicense + the
      // automatic session healing in /activate) own every redirect.
      throw new Error('Session expired');
    }
    throw error;
  }
  return data;
}

// Cloud file rows already carry a short-lived signed URL in `file_url`.
// Relative/legacy paths are returned unchanged (the UI hides unusable links).
export function fileUrl(path) {
  if (!path) return null;
  return path;
}

export function uploadFileUrl(patientId) {
  return API_BASE ? `${API_BASE}/patients/${patientId}/files` : `/patients/${patientId}/files`;
}
