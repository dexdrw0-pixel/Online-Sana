import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { apiFetch, getToken, setToken, clearToken } from '../lib/apiClient';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { invalidateContextCache } from '../lib/cloudApi';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [clinic, setClinic] = useState(null);
  const [clinicId, setClinicId] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    let mounted = true;
    let subscription = null;

    const bootstrap = async () => {
      let hasSession = false;

      if (isSupabaseConfigured && supabase) {
        // The real auth state is the Supabase session; sana_token is only a
        // synchronous presence marker used by route guards.
        try {
          const { data } = await supabase.auth.getSession();
          hasSession = Boolean(data?.session?.user);
          if (hasSession && data.session.access_token) setToken(data.session.access_token);
        } catch {
          // A transient failure is not a logout. If a marker exists, keep it so
          // the route guard can offer Retry instead of bouncing to /activate.
          hasSession = Boolean(getToken());
        }
      } else {
        hasSession = Boolean(getToken());
      }

      if (!hasSession) {
        if (getToken()) clearToken();
        if (mounted) setInitializing(false);
        return;
      }

      try {
        const data = await apiFetch('/auth/me', { timeoutMs: 15000 });
        if (!mounted) return;
        setClinic(data.clinic || null);
        setClinicId(data.clinic?.id || null);
        setIsAuthenticated(Boolean(data.clinic));
      } catch {
        if (!mounted) return;
        // A timeout/network failure is not a logout. apiClient clears the
        // marker on a real 401; otherwise keep it so the route guard shows a
        // reconnect/retry state instead of the activation page.
      } finally {
        if (mounted) setInitializing(false);
      }
    };

    bootstrap();

    if (isSupabaseConfigured && supabase) {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (session?.access_token) {
          setToken(session.access_token);
        } else if (event === 'SIGNED_OUT') {
          clearToken();
          invalidateContextCache();
          if (mounted) {
            setClinic(null);
            setClinicId(null);
            setIsAuthenticated(false);
          }
        }
        if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
          invalidateContextCache();
        }
      });
      subscription = data?.subscription || null;
    }

    return () => {
      mounted = false;
      subscription?.unsubscribe?.();
    };
  }, []);

  // Adopt a session established outside the password flow (license
  // activation). Stores the token and marks the clinic authenticated without
  // a round-trip — the session/account was just established.
  const adoptSession = useCallback(({ token, clinic }) => {
    if (token) setToken(token);
    setClinic(clinic || null);
    setClinicId(clinic?.id || null);
    setIsAuthenticated(!!clinic);
    setInitializing(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore — session is cleared locally regardless
    }
    clearToken();
    invalidateContextCache();
    setClinic(null);
    setClinicId(null);
    setIsAuthenticated(false);
  }, []);

  return (
    <AuthContext.Provider value={{ clinic, clinicId, isAuthenticated, adoptSession, logout, initializing }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
