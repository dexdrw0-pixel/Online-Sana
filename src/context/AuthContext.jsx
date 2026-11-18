import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { apiFetch, setToken, clearToken } from '../lib/apiClient';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { invalidateContextCache } from '../lib/cloudApi';
import { fetchProfile, fetchProfileWithRetry, accountState } from '../lib/account';

const AuthContext = createContext(null);

// Account states:
//   loading   -> session/profile still being resolved
//   signedOut -> no Supabase session
//   pending   -> signed in but awaiting admin approval
//   suspended -> signed in but suspended
//   expired   -> active but subscription_expires_at is in the past
//   active    -> full access (RLS enforces the same rule server-side)
export function AuthProvider({ children }) {
  const [profile, setProfile] = useState(null);
  const [accountStatus, setAccountStatus] = useState('loading');
  const [clinic, setClinic] = useState(null);
  const [clinicId, setClinicId] = useState(null);
  const [user, setUser] = useState(null);
  const [initializing, setInitializing] = useState(true);

  const mountedRef = useRef(true);
  const loadSeq = useRef(0);

  const clearAccount = useCallback(() => {
    setProfile(null);
    setAccountStatus('signedOut');
    setClinic(null);
    setClinicId(null);
    setUser(null);
  }, []);

  // Loads the profile that decides access, then (only when active) the clinic
  // context. The clinic fetch is a normal /auth/me request, so it is subject to
  // the same RLS as every other call.
  const applySession = useCallback(
    async (session, { retryProfile = false } = {}) => {
      const seq = ++loadSeq.current;

      if (!session?.user) {
        clearToken();
        clearAccount();
        return 'signedOut';
      }

      if (session.access_token) setToken(session.access_token);
      setUser(session.user);

      let nextProfile = null;
      try {
        nextProfile = retryProfile
          ? await fetchProfileWithRetry(session.user.id)
          : await fetchProfile(session.user.id);
      } catch {
        // A transient profile read failure must not pretend the account is
        // approved. Keep the session and let the user retry from the screen.
        nextProfile = null;
      }

      if (!mountedRef.current || seq !== loadSeq.current) return accountState(nextProfile);

      const status = accountState(nextProfile);
      setProfile(nextProfile);
      setAccountStatus(status);

      if (status === 'active') {
        try {
          const data = await apiFetch('/auth/me', { timeoutMs: 15000 });
          if (!mountedRef.current || seq !== loadSeq.current) return status;
          setClinic(data?.clinic || null);
          setClinicId(data?.clinic?.id || null);
        } catch {
          if (!mountedRef.current || seq !== loadSeq.current) return status;
          // Keep the active state: the guard shows a retry screen rather than
          // bouncing to login on a transient network failure.
          setClinic(null);
          setClinicId(null);
        }
      } else {
        setClinic(null);
        setClinicId(null);
      }

      return status;
    },
    [clearAccount]
  );

  useEffect(() => {
    mountedRef.current = true;
    let subscription = null;

    const bootstrap = async () => {
      if (!isSupabaseConfigured || !supabase) {
        clearToken();
        if (mountedRef.current) {
          setAccountStatus('signedOut');
          setInitializing(false);
        }
        return;
      }

      try {
        const { data } = await supabase.auth.getSession();
        await applySession(data?.session);
      } catch {
        // Network failure during boot: if a local marker exists, treat it as
        // "signed out but retryable" rather than crashing.
        if (mountedRef.current) {
          clearToken();
          setAccountStatus('signedOut');
        }
      } finally {
        if (mountedRef.current) setInitializing(false);
      }
    };

    bootstrap();

    if (isSupabaseConfigured && supabase) {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          clearToken();
          invalidateContextCache();
          if (mountedRef.current) clearAccount();
          return;
        }
        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          invalidateContextCache();
          void applySession(session);
        }
      });
      subscription = data?.subscription || null;
    }

    return () => {
      mountedRef.current = false;
      subscription?.unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Used by the pending/suspended/expired screens ("Check again").
  const refreshAccount = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) {
      clearAccount();
      return 'signedOut';
    }
    try {
      const { data } = await supabase.auth.getSession();
      return await applySession(data?.session, { retryProfile: true });
    } catch {
      return accountState(profile);
    }
  }, [applySession, clearAccount, profile]);

  const logout = useCallback(async () => {
    try {
      if (isSupabaseConfigured && supabase) {
        await supabase.auth.signOut();
      }
    } catch {
      // Local sign-out still happens below.
    }
    clearToken();
    invalidateContextCache();
    clearAccount();
  }, [clearAccount]);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        accountStatus,
        clinic,
        clinicId,
        isAuthenticated: accountStatus === 'active',
        initializing,
        refreshAccount,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
