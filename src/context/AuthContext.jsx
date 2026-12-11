import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { apiFetch, setToken, clearToken } from '../lib/apiClient';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { invalidateContextCache } from '../lib/cloudApi';
import {
  fetchProfile,
  fetchProfileWithRetry,
  accountState,
  isRetryableAuthError,
  isDefinitiveAuthError,
} from '../lib/account';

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
  // Mirrors of the last known-good values, so a transient refetch can restore
  // them without waiting for React state to settle.
  const profileRef = useRef(null);
  const clinicRef = useRef(null);
  const clinicIdRef = useRef(null);

  const clearAccount = useCallback(() => {
    profileRef.current = null;
    clinicRef.current = null;
    clinicIdRef.current = null;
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

      // Start from the last known profile. Only a successful read replaces it.
      let nextProfile = profileRef.current;
      try {
        nextProfile = retryProfile
          ? await fetchProfileWithRetry(session.user.id)
          : await fetchProfile(session.user.id);
      } catch (err) {
        if (isDefinitiveAuthError(err)) {
          clearToken();
          invalidateContextCache();
          clearAccount();
          return 'signedOut';
        }
        // Network errors and 5xx are retryable: fall back to the last good
        // profile instead of downgrading the account or ending the session.
      }

      if (!mountedRef.current || seq !== loadSeq.current) return accountState(nextProfile);

      const status = accountState(nextProfile);
      profileRef.current = nextProfile;
      setProfile(nextProfile);
      setAccountStatus(status);

      if (status === 'active') {
        try {
          const data = await apiFetch('/auth/me', { timeoutMs: 15000 });
          if (!mountedRef.current || seq !== loadSeq.current) return status;
          const nextClinic = data?.clinic || null;
          clinicRef.current = nextClinic;
          clinicIdRef.current = nextClinic?.id || null;
          setClinic(nextClinic);
          setClinicId(nextClinic?.id || null);
        } catch (err) {
          if (!mountedRef.current || seq !== loadSeq.current) return status;
          if (isDefinitiveAuthError(err)) {
            clearToken();
            invalidateContextCache();
            clearAccount();
            return 'signedOut';
          }
          // Transient failure: keep the last known clinic context. The guard
          // shows a retry screen rather than bouncing to login.
        }
      } else {
        clinicRef.current = null;
        clinicIdRef.current = null;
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
      } catch (err) {
        // A failed getSession() must not log the user out. Keep the last known
        // session/profile and let a later auth event or manual retry resolve it.
        if (isDefinitiveAuthError(err) && !isRetryableAuthError(err)) {
          clearToken();
          invalidateContextCache();
          if (mountedRef.current) clearAccount();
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

  // Settings writes clinic scheduling/branding fields that cloudApi caches for
  // planning. Invalidate that cache and re-read /auth/me so the rest of the app
  // sees the saved values immediately. On a transient failure keep the last
  // known clinic instead of blanking it.
  const refreshClinic = useCallback(async () => {
    if (!clinicIdRef.current || !isSupabaseConfigured || !supabase) return clinicRef.current;
    try {
      invalidateContextCache();
      const data = await apiFetch('/auth/me', { timeoutMs: 15000 });
      const nextClinic = data?.clinic || null;
      clinicRef.current = nextClinic;
      clinicIdRef.current = nextClinic?.id || null;
      if (mountedRef.current) {
        setClinic(nextClinic);
        setClinicId(nextClinic?.id || null);
      }
      return nextClinic;
    } catch {
      return clinicRef.current;
    }
  }, []);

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
        refreshClinic,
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
