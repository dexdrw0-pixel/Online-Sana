// Local presence marker for the Supabase session.
//
// The real session (access + refresh token) is owned by supabase-js and kept in
// its own storage. `sana_token` only mirrors the current access token so the
// existing route guards (which are synchronous) can tell "we had a session"
// apart from "fresh install". apiClient still clears it on a 401, exactly like
// the offline build did.

const TOKEN_KEY = 'sana_token';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // localStorage unavailable — the supabase-js session still works.
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function tokenQueryString() {
  const t = getToken();
  return t ? `?token=${encodeURIComponent(t)}` : '';
}
