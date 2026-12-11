import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { apiFetch } from '../lib/apiClient';
import { useAuth } from './AuthContext';

const ConnectionContext = createContext(null);

// Polls Sana Cloud reachability. The offline build also distinguished LAN
// servers/paired devices; in the cloud build those states cannot occur, so the
// banner only ever shows "connected" or "unavailable". The context shape and
// the existing ConnectionBanner translations are unchanged.
//
//   connecting  -> first check in flight
//   connected   -> Supabase answered
//   unavailable -> Supabase unreachable (offline / DNS / project paused)
const POLL_MS = 15000;

export function ConnectionProvider({ children }) {
  const { user, accountStatus } = useAuth();
  const hasSession = Boolean(user && accountStatus !== 'signedOut');
  const [status, setStatus] = useState('connecting');
  const [lastChecked, setLastChecked] = useState(null);
  const controllersRef = useRef(new Set());
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    if (!hasSession || inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    controllersRef.current.add(controller);
    try {
      const data = await apiFetch('/health', {
        timeoutMs: POLL_MS,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(data?.ok ? 'connected' : 'unavailable');
    } catch {
      if (!controller.signal.aborted) setStatus('unavailable');
    } finally {
      controllersRef.current.delete(controller);
      inFlight.current = false;
      if (!controller.signal.aborted) setLastChecked(new Date());
    }
  }, [hasSession]);

  useEffect(() => {
    if (!hasSession) return undefined;
    const controllers = controllersRef.current;
    check();
    const timer = setInterval(check, POLL_MS);
    return () => {
      clearInterval(timer);
      for (const controller of controllers) controller.abort();
      controllers.clear();
      inFlight.current = false;
    };
  }, [check, hasSession]);

  return (
    <ConnectionContext.Provider value={{ status, lastChecked, recheck: check }}>
      {children}
    </ConnectionContext.Provider>
  );
}

export const useConnection = () => {
  const ctx = useContext(ConnectionContext);
  if (!ctx) throw new Error('useConnection must be used within ConnectionProvider');
  return ctx;
};
