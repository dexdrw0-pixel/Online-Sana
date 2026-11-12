import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { apiFetch, getToken, setToken, clearToken } from '../lib/apiClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [clinic, setClinic] = useState(null);
  const [clinicId, setClinicId] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      if (!getToken()) {
        if (mounted) setInitializing(false);
        return;
      }
      try {
        const data = await apiFetch('/auth/me', { timeoutMs: 15000 });
        if (!mounted) return;
        setClinic(data.clinic);
        setClinicId(data.clinic.id);
        setIsAuthenticated(true);
      } catch {
        if (!mounted) return;
        // A timeout/network failure is not a logout. apiClient clears the
        // token on a real 401; otherwise keep it so the route guard can offer
        // a reconnect/retry instead of showing the activation page.
      } finally {
        if (mounted) setInitializing(false);
      }
    };

    bootstrap();
    return () => { mounted = false; };
  }, []);

  // Adopt a session established outside the password flow (license
  // activation). Stores the token and marks the clinic authenticated without
  // a round-trip — the session row was just created server-side.
  const adoptSession = useCallback(({ token, clinic }) => {
    if (token) setToken(token);
    setClinic(clinic || null);
    setClinicId(clinic?.id || null);
    setIsAuthenticated(!!clinic);
    setInitializing(false);
  }, []);

  const logout = useCallback(async () => {    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore — session is cleared locally regardless
    }
    clearToken();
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
