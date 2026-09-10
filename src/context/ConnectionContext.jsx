import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE } from '../lib/apiClient';

// Sentinel for "request carries our device token" — same value apiClient sends.
const DEVICE_HEADER = 'X-Sana-Device';

const ConnectionContext = createContext(null);

const desktop = (typeof window !== 'undefined' && window.sanaDesktop?.config) || null;

// Polls this machine's configured API endpoint. In client mode the endpoint is
// the clinic server on the LAN, so this directly drives the status banner:
//   connecting  -> first check in flight
//   connected   -> server healthy (same clinic, if known)
//   unavailable -> server unreachable (off / network cable out)
//   wrong-server-> a server answered but it is not the clinic we paired with
//   pairing     -> endpoint answers but refuses us (device gate) while unpaired
const POLL_MS = 4000;

export function ConnectionProvider({ children }) {
  const [status, setStatus] = useState('connecting');
  const [lastChecked, setLastChecked] = useState(null);
  const timerRef = useRef(null);
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const started = Date.now();
    try {
      const res = await fetch(`${API_BASE}/health`, {
        headers: desktop?.deviceToken ? { [DEVICE_HEADER]: desktop.deviceToken } : {},
        signal: AbortSignal.timeout(2500),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.trusted === false) {
        // The server answered but refuses us at the device gate.
        setStatus('pairing');
      } else if (res.ok) {
        // Client machines remember which clinic server they paired with; a
        // different serverId means the wrong clinic answered.
        if (desktop?.mode === 'client' && desktop?.serverId && data?.serverId && data.serverId !== desktop.serverId) {
          setStatus('wrong-server');
        } else if (data?.ok) {
          setStatus('connected');
        } else {
          setStatus('unavailable');
        }
      } else {
        setStatus('unavailable');
      }
    } catch {
      setStatus('unavailable');
    } finally {
      inFlight.current = false;
      setLastChecked(new Date());
      void started;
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