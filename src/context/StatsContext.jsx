import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchAppointments, fetchPatients, fetchTreatmentPlans, onDataChanged } from '../api';
import {
  dateKey,
  getTodayKey,
  getAppointmentFetchRange,
  rangeContains,
} from '../utils/dates';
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

const StatsContext = createContext(null);

export function StatsProvider({ children }) {
  const { clinicId } = useAuth();
  const [appointments, setAppointments] = useState([]);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  // One year back / two years ahead of today, widened only when a screen asks
  // for dates outside that window.
  const [fetchRange, setFetchRange] = useState(() => getAppointmentFetchRange());
  const fetchRangeRef = useRef(fetchRange);
  const inFlight = useRef(false);
  const pendingReload = useRef(false);
  const reloadRef = useRef(null);

  const ensureRangeLoaded = useCallback((requested) => {
    if (!requested?.start || !requested?.end || !clinicId) return;
    const current = fetchRangeRef.current;
    if (rangeContains(current, requested.start) && rangeContains(current, requested.end)) return;
    const next = {
      start: requested.start < current.start ? requested.start : current.start,
      end: requested.end > current.end ? requested.end : current.end,
    };
    fetchRangeRef.current = next;
    setFetchRange(next);
  }, [clinicId]);

  const reload = useCallback(async ({ silent = false } = {}) => {
    // Never hit the API before a clinic session exists: on the login, pending
    // and status screens there is nothing to report on yet, and a failed call
    // would paint an empty dataset over a good one.
    if (!clinicId) return;
    // A void/record can arrive while a fetch is running. Queue one more pass
    // instead of dropping the invalidation (no new polling loop).
    if (inFlight.current) {
      pendingReload.current = true;
      return;
    }
    inFlight.current = true;
    if (!silent) setLoading(true);
    try {
      const { start, end } = fetchRangeRef.current;
      const [data, patientRows] = await Promise.all([
        fetchAppointments(start, end),
        fetchPatients(),
      ]);
      setAppointments(Array.isArray(data) ? data : []);
      const ids = (Array.isArray(patientRows) ? patientRows : [])
        .map((patient) => patient.id).filter(Boolean);
      const planRows = ids.length > 0 ? await fetchTreatmentPlans(ids) : [];
      setPlans(Array.isArray(planRows) ? planRows : []);
    } catch {
      // Keep the last good dataset on a transient failure rather than blanking
      // every screen.
    } finally {
      inFlight.current = false;
      setLoading(false);
      if (pendingReload.current) {
        pendingReload.current = false;
        queueMicrotask(() => reloadRef.current?.({ silent: true }));
      }
    }
  }, [clinicId]);
  reloadRef.current = reload;

  useEffect(() => {
    fetchRangeRef.current = fetchRange;
    if (!clinicId) {
      setAppointments([]);
      setPlans([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    reload();
  }, [clinicId, fetchRange, reload]);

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
    const today = computeTodayStats(data, undefined, plans);
    const week = computeWeekStats(data, undefined, plans);
    const month = computeMonthStats(data, undefined, plans);

    return {
      appointments: data,
      plans,
      loading,
      reload,
      ensureRangeLoaded,
      fetchRange,
      today,
      week,
      month,
      todayKey: getTodayKey(),
      // Range-scoped access so the Calendar can show the summary for whatever
      // week/month the user navigated to, through the very same service.
      statsForRange: (range) => computeStatsForRange(data, range, plans),
      todayCapacity: Math.min(today.count, DAILY_CAPACITY_SLOTS),
      dailyCapacitySlots: DAILY_CAPACITY_SLOTS,
      todayLoadLevel: loadLevelFor(today.count),
    };
  }, [data, plans, loading, reload, ensureRangeLoaded, fetchRange]);

  return <StatsContext.Provider value={value}>{children}</StatsContext.Provider>;
}

export function useClinicStats() {
  const ctx = useContext(StatsContext);
  if (!ctx) throw new Error('useClinicStats must be used within StatsProvider');
  return ctx;
}
