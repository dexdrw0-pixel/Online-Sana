import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { apiFetch } from '../lib/apiClient';

const ConnectionContext = createContext(null);

// Polls Sana Cloud reachability. The offline build also distinguished LAN
// servers/paired devices; in the cloud build those states cannot occur, so the
// banner only ever shows "connected" or "unavailable". The context shape and
// the existing ConnectionBanner translations are unchanged.
//
//   connecting  -> first check in flight
//   connected   -> Supabase answered
//   unavailable -> Supabase unreachable (offline / DNS / project paused)
const POLL_MS = 4000;

export function ConnectionProvider({ children }) {
  const [status, setStatus] = useState('connecting');
  const [lastChecked, setLastChecked] = useState(null);
  const timerRef = useRef(null);
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const data = await apiFetch('/health', { timeoutMs: 4000 });
      setStatus(data?.ok ? 'connected' : 'unavailable');
    } catch {
      setStatus('unavailable');
    } finally {
      inFlight.current = false;
      setLastChecked(new Date());
    }
  }, []);

  useEffect(() => {
    check();
    timerRef.current = setInterval(check, POLL_MS);
    return () => clearInterval(timerRef.current);
  }, [check]);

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
