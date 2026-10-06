import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchAppointments, onDataChanged } from '../api';
import { dateKey, getTodayKey } from '../utils/dates';
import {
  computeStatsForRange,
  computeTodayStats,
  computeWeekStats,
  computeMonthStats,
} from '../lib/stats';
import { loadLevelFor, DAILY_CAPACITY_SLOTS } from '../lib/statsRules';
import { useAuth } from './AuthContext';

// Polling interval for LAN mode: another device (or the n8n / AI agent) can
// write to the same SQLite file without a push channel, so a short interval
// plus a focus refetch picks those changes up without a manual reload.
const POLL_MS = 20000;
const APPT_FETCH_START = '2024-01-01';
const APPT_FETCH_END = '2027-12-31';

const StatsContext = createContext(null);

export function StatsProvider({ children }) {
  const { clinicId } = useAuth();
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const inFlight = useRef(false);

  const reload = useCallback(async ({ silent = false } = {}) => {
    // Never hit the API before a clinic session exists: on /activate, /setup
    // and the login screen there is nothing to report on yet, and a failed call
    // would paint an empty dataset over a good one.
    if (!clinicId || inFlight.current) return;
    inFlight.current = true;
    if (!silent) setLoading(true);
    try {
      const data = await fetchAppointments(APPT_FETCH_START, APPT_FETCH_END);
      setAppointments(Array.isArray(data) ? data : []);
    } catch {
      // Keep the last good dataset on a transient failure rather than blanking
      // every screen.
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [clinicId]);

  useEffect(() => {
    if (!clinicId) {
      setAppointments([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    reload();
  }, [clinicId, reload]);

  // Same-device writes (dashboard / calendar / AI agent routed through the
  // local API) fire the data-changed bus; refetch immediately.
  useEffect(() => onDataChanged(() => { reload({ silent: true }); }), [reload]);

  // Cross-device (LAN Server/Client) and out-of-process writes: poll on an
  // interval and refetch whenever the window regains focus.
  useEffect(() => {
    if (!clinicId) return undefined;
    const timer = setInterval(() => reload({ silent: true }), POLL_MS);
    const onFocus = () => reload({ silent: true });
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [clinicId, reload]);

  // The one normalized dataset every stat is derived from. `appointment_date`
  // is already sliced to "YYYY-MM-DD" by api.mapAppointment; dateKey is a cheap
  // guard so a malformed row can never poison a range comparison.
  const data = useMemo(
    () => (appointments || []).map((a) => ({ ...a, appointment_date: dateKey(a.appointment_date) })),
    [appointments]
  );

  const value = useMemo(() => {
    const today = computeTodayStats(data);
    const week = computeWeekStats(data);
    const month = computeMonthStats(data);

    return {
      appointments: data,
      loading,
      reload,
      today,
      week,
      month,
      todayKey: getTodayKey(),
      // Range-scoped access so the Calendar can show the summary for whatever
      // week/month the user navigated to, through the very same service.
      statsForRange: (range) => computeStatsForRange(data, range),
      todayCapacity: Math.min(today.count, DAILY_CAPACITY_SLOTS),
      dailyCapacitySlots: DAILY_CAPACITY_SLOTS,
      todayLoadLevel: loadLevelFor(today.count),
    };
  }, [data, loading, reload]);

  return <StatsContext.Provider value={value}>{children}</StatsContext.Provider>;
}

export function useClinicStats() {
  const ctx = useContext(StatsContext);
  if (!ctx) throw new Error('useClinicStats must be used within StatsProvider');
  return ctx;
}
