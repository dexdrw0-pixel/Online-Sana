import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { DndContext, useDraggable, useDroppable, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { useClinicStats } from '../context/StatsContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/apiClient';
import { updateAppointment } from '../api';
import { pushNotification } from '../hooks/useNotifications';
import AppointmentModal from '../components/AppointmentModal';
import BookAppointmentFlow from '../components/BookAppointmentFlow';
import DatePicker from '../components/DatePicker';
import DragConfirmModal from '../components/DragConfirmModal';
import AppointmentQuickActions from '../components/AppointmentQuickActions';
import FindSlotModal from '../components/FindSlotModal';
import PlanningView from '../components/PlanningView';
import PatientProfile from '../components/PatientProfile';
import { useReducedMotion } from '../lib/motion';
import { getDoctors, getDoctorForAppointment, fetchDoctors, ATTENDANCE_OPTIONS } from '../data/doctorsData';
import { getWeekRange, getMonthRange, parseAppointmentDate, shiftDays } from '../utils/dates';
import { getServiceName, fetchServices } from '../data/servicesData';
import { formatCurrency } from '../utils/formatCurrency';
import { appointmentDuration, workingWindow, windowBounds } from '../lib/planning';
import toast from 'react-hot-toast';

const SLOT_DURATIONS = [15, 30, 60];
const PLANNING_WINDOW_DAYS = 28;
const FILTER_STORE_KEY = 'sana-calendar-filters-v1';

// Status rail colors (single accent per state; paired with labels, never color alone).
const STATUS_RAIL = {
  Booked: '#F5B942',
  Completed: '#4CD964',
  Cancelled: '#E8604C',
};

const TRAFFIC_COLORS = { low: '#22c55e', medium: '#f97316', busy: '#ef4444' };
const ATTENDANCE_DOT = { present: '#22c55e', 'on-leave': '#facc15', 'out-of-clinic': '#ef4444' };

function toMinutes(time) {
  const [h, m] = String(time || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function addMinutes(time, min) {
  const total = toMinutes(time) + min;
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatHour(hour, t) {
  const am = t?.('calendar.am') || 'AM';
  const pm = t?.('calendar.pm') || 'PM';
  if (hour === 0) return `12 ${am}`;
  if (hour < 12) return `${hour} ${am}`;
  if (hour === 12) return `12 ${pm}`;
  return `${hour - 12} ${pm}`;
}

// The Calendar week view uses the SAME helper as the stats layer, so the week
// it draws and the week Dashboard/Analytics count are identical (Sun→Sat,
// local calendar dates, both ends inclusive).
function getWeekDays(date) {
  const { start, end } = getWeekRange(date);
  const days = [];
  let cursor = parseAppointmentDate(start);
  const last = parseAppointmentDate(end);
  while (cursor && last && cursor <= last) {
    days.push(new Date(cursor));
    cursor = shiftDays(cursor, 1);
  }
  return days;
}

function getMonthDays(date) {
  // Padded to whole Sun→Sat weeks. The padded cells can fall outside the month;
  // the month-view filter below uses getMonthRange() so only real days of the
  // month ever receive appointments.
  const { start } = getMonthRange(date);
  const startDate = parseAppointmentDate(start);
  const days = [];
  const pad = startDate.getDay();
  let cursor = shiftDays(startDate, -pad);
  for (let i = 0; i < 42; i++) {
    days.push(new Date(cursor));
    cursor = shiftDays(cursor, 1);
  }
  return days;
}

function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function getCurrentTimeOffset(viewStartMin, hourHeight) {
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const viewEnd = viewStartMin + 24 * 60;
  if (minutes < viewStartMin || minutes > Math.min(viewEnd, 24 * 60)) return null;
  return ((minutes - viewStartMin) / 60) * hourHeight;
}

// Overlap-column layout, computed per (day, doctor) lane.
function layoutOverlapping(appointments, slotDur, viewStartMin, hourHeight) {
  if (!appointments.length) return [];
  const withLayout = appointments.map(a => {
    const dur = Number(a.duration) > 0 ? Number(a.duration) : slotDur;
    return {
      ...a,
      startMinutes: toMinutes(a.appointment_time),
      endMinutes: toMinutes(a.appointment_time) + dur,
      _duration: dur,
    };
  });
  withLayout.sort((a, b) => a.startMinutes - b.startMinutes || (b.endMinutes - b.startMinutes) - (a.endMinutes - a.startMinutes));
  const columns = [];
  for (const appt of withLayout) {
    let placed = false;
    for (let ci = 0; ci < columns.length; ci++) {
      const overlaps = columns[ci].some(e => appt.startMinutes < e.endMinutes && appt.endMinutes > e.startMinutes);
      if (!overlaps) {
        columns[ci].push(appt);
        appt.colIdx = ci;
        placed = true;
        break;
      }
    }
    if (!placed) {
      columns.push([appt]);
      appt.colIdx = columns.length - 1;
    }
  }
  const total = Math.max(columns.length, 1);
  for (const appt of withLayout) {
    appt.width = 1 / total;
    appt.left = (appt.colIdx || 0) / total;
    appt.top = ((appt.startMinutes - viewStartMin) / 60) * hourHeight;
    appt.height = ((appt.endMinutes - appt.startMinutes) / 60) * hourHeight;
    appt.endTimeDisplay = addMinutes(appt.appointment_time, appt._duration);
  }
  return withLayout;
}

function getTrafficLevel(count) {
  if (count === 0) return 'low';
  if (count <= 3) return 'low';
  if (count <= 7) return 'medium';
  return 'busy';
}

function exportToCSV(appointments, filename = 'appointments.csv') {
  const headers = ['Name', 'Phone', 'Date', 'Time', 'Status', 'Service', 'Price', 'Amount Paid', 'Doctor'];
  const rows = appointments.map(a => [
    a.name,
    a.phone_number,
    a.appointment_date,
    a.appointment_time,
    a.status,
    getServiceName(a.service_requested) || a.service_requested,
    a.price || 0,
    a.amount_paid || 0,
    a.doctor || getDoctorForAppointment(a)?.name,
  ]);
  const csv = [headers, ...rows].map(r => r.map(c => {
    let s = String(c ?? '');
    if (/^[=+\-@\t\r\n]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const slideVariants = {
  enter: (dir) => ({ x: dir > 0 ? 200 : -200, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (dir) => ({ x: dir > 0 ? -200 : 200, opacity: 0 }),
};

const tapProps = (reduced) => reduced ? {} : { whileTap: { scale: 0.97 } };

const FILTER_DROPDOWN_ANIM = {
  initial: { opacity: 0, scale: 0.95, y: -4 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.95, y: -4 },
};

function loadStoredFilters() {
  try {
    const raw = localStorage.getItem(FILTER_STORE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    return {
      statusFilters: Array.isArray(p.statusFilters) ? p.statusFilters : undefined,
      serviceFilters: Array.isArray(p.serviceFilters) ? p.serviceFilters : undefined,
      doctorIds: Array.isArray(p.doctorIds) ? p.doctorIds : undefined,
      slotDuration: [15, 30, 60].includes(p.slotDuration) ? p.slotDuration : undefined,
      density: ['comfortable', 'compact'].includes(p.density) ? p.density : undefined,
    };
  } catch {
    return null;
  }
}

export default function CalendarPage() {
  const { t, i18n } = useTranslation();
  // Same dataset and same stats service as Dashboard/Analytics.
  const { appointments, loading, reload, statsForRange, ensureRangeLoaded } = useClinicStats();
  const { clinic, clinicId } = useAuth();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [view, setView] = useState('week');

  // Navigating beyond the default rolling window loads the wider range on demand.
  useEffect(() => {
    const range = view === 'month' ? getMonthRange(currentDate) : getWeekRange(currentDate);
    ensureRangeLoaded(range);
  }, [currentDate, view, ensureRangeLoaded]);

  const [selectedAppt, setSelectedAppt] = useState(null);
  const [quick, setQuick] = useState(null); // { appt, x, y }
  const [patientAppt, setPatientAppt] = useState(null); // PatientProfile drawer
  const [showAddForm, setShowAddForm] = useState(false);
  const [addFormPrefill, setAddFormPrefill] = useState(null);
  const [slotInitialPatient, setSlotInitialPatient] = useState(null);
  const [findSlot, setFindSlot] = useState(null); // { initialDoctorId, initialDate } | null
  const [direction, setDirection] = useState(0);
  const reduced = useReducedMotion();

  const stored = useMemo(loadStoredFilters, []);
  const [statusFilters, setStatusFilters] = useState(stored?.statusFilters || ['Booked', 'Completed', 'Cancelled']);
  const [serviceFilters, setServiceFilters] = useState(stored?.serviceFilters || []);
  const [doctorIds, setDoctorIds] = useState(stored?.doctorIds || []);
  const [slotDuration, setSlotDuration] = useState(stored?.slotDuration || 30);
  const [density, setDensity] = useState(stored?.density || 'comfortable');
  const [doctors, setDoctors] = useState(() => getDoctors());
  const [servicesVersion, setServicesVersion] = useState(0);

  const [doctorAttendance, setDoctorAttendance] = useState(() => {
    const map = {};
    getDoctors().forEach(d => { map[d.id] = 'present'; });
    return map;
  });
  const [dragCandidate, setDragCandidate] = useState(null);
  const [dragSubmitting, setDragSubmitting] = useState(false);
  const [undoMove, setUndoMove] = useState(null);
  const [showFilterDropdown, setShowFilterDropdown] = useState(false);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const filterRef = useRef(null);
  const filterBtnRef = useRef(null);
  const exportRef = useRef(null);
  const exportBtnRef = useRef(null);
  const dateInputRef = useRef(null);
  const reminderFired = useRef(false);
  const undoTimer = useRef(null);

  const hourHeight = density === 'compact' ? 56 : 80;

  // Click-vs-hold: a quick click opens the appointment card; only a
  // press-and-hold followed by movement starts a drag (classic behavior).
  // Without this, any tiny pointer jitter during a click starts a drag and
  // the card never opens.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { delay: 200, tolerance: 8 } })
  );

  // Warm module caches (durations, names) once.
  useEffect(() => {
    fetchDoctors().then((list) => {
      setDoctors(list || []);
      setDoctorAttendance((prev) => {
        const next = { ...prev };
        (list || []).forEach((d) => { if (!next[d.id]) next[d.id] = 'present'; });
        return next;
      });
    }).catch(() => {});
    fetchServices().then(() => setServicesVersion((v) => v + 1)).catch(() => {});
  }, []);

  // Persist filters.
  useEffect(() => {
    try {
      localStorage.setItem(FILTER_STORE_KEY, JSON.stringify({
        statusFilters, serviceFilters, doctorIds, slotDuration, density,
      }));
    } catch { /* ignore */ }
  }, [statusFilters, serviceFilters, doctorIds, slotDuration, density]);

  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  const activeDoctors = useMemo(
    () => (doctors || []).filter((d) => d.is_active !== false),
    [doctors]
  );
  const visibleDoctors = useMemo(() => {
    if (!doctorIds.length) return activeDoctors;
    const picked = activeDoctors.filter((d) => doctorIds.includes(d.id));
    return picked.length ? picked : activeDoctors;
  }, [activeDoctors, doctorIds]);

  const clinicHours = useMemo(() => ({
    open: clinic?.business_hours_open || '08:00',
    close: clinic?.business_hours_close || '18:00',
  }), [clinic?.business_hours_open, clinic?.business_hours_close]);

  const [liveClinicHours, setLiveClinicHours] = useState(null);
  useEffect(() => {
    if (!clinicId) return;
    let mounted = true;
    apiFetch(`/clinics/${clinicId}`)
      .then((data) => {
        if (mounted && data) setLiveClinicHours({ open: data.business_hours_open, close: data.business_hours_close });
      })
      .catch(() => {});
    return () => { mounted = false; };
  }, [clinicId]);

  // Grid window = the clinic's business hours saved in settings (fallback 08:00–18:00).
  const { viewStartMin, hours } = useMemo(() => {
    const clinicHoursResolved = liveClinicHours || clinicHours;
    const clinicStart = toMinutes(clinicHoursResolved.open);
    const clinicEnd = toMinutes(clinicHoursResolved.close);
    let start = Number.isFinite(clinicStart) ? clinicStart : 8 * 60;
    let end = Number.isFinite(clinicEnd) ? clinicEnd : 18 * 60;
    if (!(end > start)) {
      start = 8 * 60;
      end = 18 * 60;
    }
    const list = [];
    for (let h = Math.floor(start / 60); h * 60 < end; h++) list.push(h);
    return { viewStartMin: start, viewEndMin: end, hours: list };
  }, [clinicHours, liveClinicHours]);

  const uniqueServices = useMemo(() => {
    const s = new Set();
    appointments.forEach(a => { if (a.service_requested) s.add(a.service_requested); });
    return Array.from(s).sort();
  }, [appointments]);

  // Attach real durations once (services cache versioned).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const withDur = useMemo(() => {
    void servicesVersion;
    return appointments.map((a) => ({ ...a, duration: appointmentDuration(a, slotDuration) }));
  }, [appointments, slotDuration, servicesVersion]);

  const resolveDoctorId = useCallback((appt) => {
    if (appt.doctor_id) return appt.doctor_id;
    if (appt.doctor) {
      const list = getDoctors();
      const found = list.find((d) => d.id === appt.doctor || d.name === appt.doctor);
      if (found) return found.id;
    }
    return activeDoctors[0]?.id || '__none';
  }, [activeDoctors]);

  useEffect(() => {
    if (reminderFired.current || appointments.length === 0) return;
    const now = new Date();
    for (const a of appointments) {
      const d = new Date(a.appointment_date + 'T' + (a.appointment_time || '00:00'));
      const diff = d.getTime() - now.getTime();
      if (diff > 0 && diff <= 40 * 60 * 1000 && a.status === 'Booked') {
        pushNotification(t('calendar.reminderBody', { name: a.name }), '');
        break;
      }
    }
    reminderFired.current = true;
  }, [appointments, t]);

  useEffect(() => {
    if (!showFilterDropdown) return;
    const handler = (e) => {
      if (
        filterRef.current && !filterRef.current.contains(e.target) &&
        filterBtnRef.current && !filterBtnRef.current.contains(e.target)
      ) {
        setShowFilterDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showFilterDropdown]);

  useEffect(() => {
    if (!showExportDropdown) return;
    const handler = (e) => {
      if (
        exportRef.current && !exportRef.current.contains(e.target) &&
        exportBtnRef.current && !exportBtnRef.current.contains(e.target)
      ) {
        setShowExportDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showExportDropdown]);

  const toggleStatusFilter = (status) => {
    setStatusFilters(prev =>
      prev.includes(status) ? prev.filter(s => s !== status) : [...prev, status]
    );
  };

  const toggleServiceFilter = (service) => {
    setServiceFilters(prev =>
      prev.includes(service) ? prev.filter(s => s !== service) : [...prev, service]
    );
  };

  const toggleDoctor = (id) => {
    setDoctorIds(prev => (prev.includes(id) ? prev.filter(d => d !== id) : [...prev, id]));
  };

  const clearFilters = () => {
    setStatusFilters(['Booked', 'Completed', 'Cancelled']);
    setServiceFilters([]);
    setDoctorIds([]);
  };

  const anyFilterActive = statusFilters.length < 3 || serviceFilters.length > 0 || doctorIds.length > 0;

  const navigate = useCallback((dir) => {
    setDirection(dir);
    const d = new Date(currentDate);
    if (view === 'day') d.setDate(d.getDate() + dir);
    else if (view === 'week') d.setDate(d.getDate() + dir * 7);
    else if (view === 'month') d.setMonth(d.getMonth() + dir);
    else if (view === 'planning') d.setDate(d.getDate() + dir * PLANNING_WINDOW_DAYS);
    setCurrentDate(d);
  }, [currentDate, view]);

  const goToday = useCallback(() => {
    setDirection(0);
    setCurrentDate(new Date());
  }, []);

  const changeView = useCallback((v) => {
    setDirection(0);
    setView(v);
  }, []);

  // Keyboard: arrows move, T = today, G = jump-to-date.
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.key === 'ArrowLeft') navigate(-1);
      else if (e.key === 'ArrowRight') navigate(1);
      else if (e.key === 't' || e.key === 'T') goToday();
      else if (e.key === 'g' || e.key === 'G') dateInputRef.current?.querySelector?.('input')?.focus?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, goToday]);

  const weekDays = useMemo(() => getWeekDays(currentDate), [currentDate]);

  // The visible range is expressed as the SAME inclusive date-key range the
  // stats service consumes, so the grid and the numbers cannot disagree.
  const visibleRange = useMemo(() => {
    if (view === 'day') {
      const key = fmtDate(currentDate);
      return { start: key, end: key };
    }
    if (view === 'week') return getWeekRange(currentDate);
    if (view === 'month') return getMonthRange(currentDate);
    const start = fmtDate(currentDate);
    const end = fmtDate(shiftDays(currentDate, PLANNING_WINDOW_DAYS - 1));
    return { start, end };
  }, [view, currentDate]);

  // Week summary for the week the user is looking at, computed by the shared
  // service — navigate to another week and these numbers follow it.
  const weekSummary = useMemo(() => statsForRange(getWeekRange(currentDate)), [statsForRange, currentDate]);

  const monthDays = useMemo(() => getMonthDays(currentDate), [currentDate]);
  const planningEnd = useMemo(() => shiftDays(currentDate, PLANNING_WINDOW_DAYS - 1), [currentDate]);

  // Range membership is a comparison on local calendar-date strings against the
  // same inclusive range the stats service uses — no Date object boundaries, so
  // no UTC/local drift at the edges.
  const filtered = useMemo(() => {
    return withDur.filter(a => {
      if (!statusFilters.includes(a.status)) return false;
      if (serviceFilters.length > 0 && !serviceFilters.includes(a.service_requested)) return false;
      if (doctorIds.length > 0 && !doctorIds.includes(resolveDoctorId(a))) return false;
      if (view === 'planning') return false;
      const d = a.appointment_date;
      return d >= visibleRange.start && d <= visibleRange.end;
    });
  }, [withDur, view, visibleRange, statusFilters, serviceFilters, doctorIds, resolveDoctorId]);

  const days = useMemo(() => {
    if (view === 'day') return [currentDate];
    if (view === 'week') return weekDays;
    if (view === 'month') return monthDays;
    return [];
  }, [view, currentDate, weekDays, monthDays]);

  // date -> doctorId -> laid-out cards (multi-doctor lanes).
  const laneMap = useMemo(() => {
    const byDay = {};
    for (const appt of filtered) {
      const key = appt.appointment_date;
      if (!byDay[key]) byDay[key] = {};
      const docId = resolveDoctorId(appt);
      if (!byDay[key][docId]) byDay[key][docId] = [];
      byDay[key][docId].push(appt);
    }
    const result = {};
    for (const [dateStr, perDoc] of Object.entries(byDay)) {
      result[dateStr] = {};
      for (const [docId, list] of Object.entries(perDoc)) {
        result[dateStr][docId] = layoutOverlapping(list, slotDuration, viewStartMin, hourHeight);
      }
    }
    return result;
  }, [filtered, slotDuration, viewStartMin, hourHeight, resolveDoctorId]);

  const monthYearLabel = (() => {
    const locale = i18n.language;
    if (view === 'planning') {
      const s = currentDate.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
      const e = planningEnd.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
      return `${s} – ${e}`;
    }
    const d = view === 'week' ? weekDays[0] : currentDate;
    const month = d.toLocaleDateString(locale, { month: 'long' });
    const year = d.getFullYear();
    if (view === 'week') {
      const endMonth = weekDays[6].toLocaleDateString(locale, { month: 'long' });
      if (endMonth !== month) return `${month} - ${endMonth} ${year}`;
    }
    return `${month}, ${year}`;
  })();

  const gridKey = `${view}-${currentDate.toISOString().slice(0, 10)}`;

  const openQuick = useCallback((appt, evt) => {
    const x = evt?.clientX ?? window.innerWidth / 2;
    const y = evt?.clientY ?? window.innerHeight / 3;
    setQuick({ appt, x, y });
  }, []);

  const handleSlotClick = (date, time, doctorId) => {
    if (doctorId && doctorId !== '__none') {
      const att = doctorAttendance[doctorId] || 'present';
      if (att !== 'present') {
        toast.error(t('planning.doctorUnavailable'));
        return;
      }
    }
    setAddFormPrefill({ date, time, doctorId: doctorId && doctorId !== '__none' ? doctorId : undefined });
    setSlotInitialPatient(null);
    setShowAddForm(true);
  };

  const handleAddFormClose = () => {
    setShowAddForm(false);
    setAddFormPrefill(null);
    setSlotInitialPatient(null);
  };

  function timeOverlap(startA, durA, startB, durB) {
    const toM = val => toMinutes(val);
    const sA = toM(startA), eA = sA + durA;
    const sB = toM(startB), eB = sB + durB;
    return sA < eB && sB < eA;
  }

  const laneWindowFor = useCallback((doctorId, dateStr) => {
    const doc = visibleDoctors.find((d) => d.id === doctorId);
    const w = workingWindow(doc, clinicHours, dateStr);
    return { w, weekday: new Date(`${dateStr}T12:00:00`).getDay() };
  }, [visibleDoctors, clinicHours]);

  const applyMove = useCallback(async (appt, target) => {
    const dur = appointmentDuration(appt, slotDuration);
    const originDoctor = resolveDoctorId(appt);
    const doctorChanged = target.doctorId && target.doctorId !== '__none' && target.doctorId !== originDoctor;
    await updateAppointment({
      p_appointment_id: appt.appointment_id,
      p_date: target.date,
      p_time: target.time,
      ...(doctorChanged ? { p_doctor_id: target.doctorId } : {}),
      p_duration: dur,
    });
    pushNotification(t('appointmentModal.rescheduledNotif'), `Moved to ${target.date} at ${target.time}`);
    reload();
    return { origin: { date: appt.appointment_date, time: appt.appointment_time, doctor_id: originDoctor }, dur };
  }, [reload, resolveDoctorId, slotDuration, t]);

  const showUndo = useCallback((appt, origin) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndoMove({ apptId: appt.appointment_id, origin });
    undoTimer.current = setTimeout(() => setUndoMove(null), 6000);
  }, []);

  const doUndo = useCallback(async () => {
    if (!undoMove) return;
    const { apptId, origin } = undoMove;
    setUndoMove(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    try {
      await updateAppointment({
        p_appointment_id: apptId,
        p_date: origin.date,
        p_time: origin.time,
        p_doctor_id: origin.doctor_id === '__none' ? undefined : origin.doctor_id,
      });
      toast.success(t('calendar.rescheduled'));
      reload();
    } catch {
      toast.error(t('common.error'));
    }
  }, [undoMove, reload, t]);

  const handleDrop = useCallback(({ active, over }) => {
    if (!over) return;
    const parts = String(over.id).split('|');
    if (parts.length < 3) return;
    const [targetDate, targetDoctorId, targetTime] = parts;
    const appt = withDur.find(a => a.appointment_id === active.id);
    if (!appt || !targetTime) return;
    const originDoctor = resolveDoctorId(appt);
    if (appt.appointment_date === targetDate && appt.appointment_time === targetTime && originDoctor === targetDoctorId) return;

    const dur = appointmentDuration(appt, slotDuration);
    // Working-hours + day-off guard for the target lane.
    const { w, weekday } = laneWindowFor(targetDoctorId, targetDate);
    const bounds = windowBounds(w);
    const start = toMinutes(targetTime);
    const offDay = w.daysOff.includes(weekday) || w.off === true;
    if (offDay || !bounds || start < bounds.start || start + dur > bounds.end) {
      toast.error(t('planning.outsideHours'));
      return;
    }
    if ((doctorAttendance[targetDoctorId] || 'present') !== 'present') {
      toast.error(t('planning.doctorUnavailable'));
      return;
    }
    // Overlap guard against the target doctor's booked appointments.
    const hasConflict = withDur.some(a =>
      a.appointment_id !== appt.appointment_id &&
      a.appointment_date === targetDate &&
      resolveDoctorId(a) === targetDoctorId &&
      a.status === 'Booked' &&
      timeOverlap(targetTime, dur, a.appointment_time, appointmentDuration(a, slotDuration))
    );
    if (hasConflict) {
      toast.error(t('calendar.slotUnavailable'));
      return;
    }
    const doctorChanged = targetDoctorId !== originDoctor;
    const dayChanged = targetDate !== appt.appointment_date;
    if (!doctorChanged && !dayChanged) {
      // Same doctor, same day: instant apply + Undo.
      applyMove(appt, { date: targetDate, time: targetTime, doctorId: targetDoctorId })
        .then(({ origin }) => {
          toast.success(t('calendar.rescheduled'));
          showUndo(appt, origin);
        })
        .catch((err) => {
          toast.error(err?.message || t('common.error'));
        });
      return;
    }
    setDragCandidate({ appointment: appt, targetDate, targetTime, targetDoctorId });
  }, [withDur, resolveDoctorId, slotDuration, laneWindowFor, doctorAttendance, applyMove, showUndo, t]);

  const handleMonthDrop = useCallback(({ active, over }) => {
    if (!over) return;
    const targetDate = over.id;
    const appt = withDur.find(a => a.appointment_id === active.id);
    if (!appt || !targetDate) return;
    if (appt.appointment_date === targetDate) return;
    const originDoctor = resolveDoctorId(appt);
    const dur = appointmentDuration(appt, slotDuration);
    const hasConflict = withDur.some(a =>
      a.appointment_id !== appt.appointment_id &&
      a.appointment_date === targetDate &&
      resolveDoctorId(a) === originDoctor &&
      a.status === 'Booked' &&
      timeOverlap(appt.appointment_time, dur, a.appointment_time, appointmentDuration(a, slotDuration))
    );
    if (hasConflict) {
      toast.error(t('calendar.slotUnavailable'));
      return;
    }
    setDragCandidate({ appointment: appt, targetDate, targetTime: appt.appointment_time, targetDoctorId: originDoctor });
  }, [withDur, resolveDoctorId, slotDuration, t]);

  const confirmReschedule = async () => {
    if (!dragCandidate) return;
    setDragSubmitting(true);
    try {
      await applyMove(dragCandidate.appointment, {
        date: dragCandidate.targetDate,
        time: dragCandidate.targetTime,
        doctorId: dragCandidate.targetDoctorId,
      });
      toast.success(t('calendar.rescheduled'));
    } catch (err) {
      toast.error(err?.message || t('common.error'));
    } finally {
      setDragSubmitting(false);
      setDragCandidate(null);
    }
  };

  const handleAttendanceChange = (doctorId, status) => {
    setDoctorAttendance(prev => ({ ...prev, [doctorId]: status }));
  };

  const lanes = useMemo(() => {
    if (visibleDoctors.length) return visibleDoctors;
    return [{ id: '__none', name: t('calendar.unassigned') }];
  }, [visibleDoctors, t]);

  const today = new Date();

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-12 bg-gray-100 dark:bg-[#1A2235] rounded-xl animate-pulse" />
        <div className="h-[600px] bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
      </div>
    );
  }

  const dragTargetDoctorName = dragCandidate?.targetDoctorId
    ? (lanes.find((d) => d.id === dragCandidate.targetDoctorId)?.name || '')
    : '';

  return (
    <div className="space-y-4 flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between flex-wrap gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <button onClick={() => navigate(-1)} {...tapProps(reduced)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-[#1A2235] text-gray-500 dark:text-gray-400 cursor-pointer transition-colors" aria-label="Previous">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <h2 className="text-base font-semibold text-gray-800 dark:text-gray-100 min-w-[140px]">{monthYearLabel}</h2>
          <button onClick={() => navigate(1)} {...tapProps(reduced)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-[#1A2235] text-gray-500 dark:text-gray-400 cursor-pointer transition-colors" aria-label="Next">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
          </button>
          <button
            onClick={goToday}
            className="px-2.5 py-1 text-xs font-medium rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#1A2235] transition-colors cursor-pointer"
          >
            {t('common.today')}
          </button>
          <div ref={dateInputRef} className="relative">
            <DatePicker
              value={fmtDate(currentDate)}
              onChange={(v) => { if (v) { setDirection(0); setCurrentDate(new Date(v + 'T12:00:00')); } }}
              placeholder={t('calendar.jumpToDate')}
              className="px-2 py-1 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-gray-600 dark:text-gray-300 outline-none cursor-pointer w-32"
            />
          </div>
</div>

      {/* Week summary — computed by the shared stats service for the SAME
          Sunday→Saturday week the grid is showing, so these numbers always match
          what Dashboard and Analytics report for that week. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
        {[
          { label: t('calendar.summaryTotal'), value: weekSummary?.counts?.total ?? 0, color: 'text-gray-800 dark:text-gray-100' },
          { label: t('calendar.summaryRevenue'), value: formatCurrency(weekSummary?.money?.totalRevenue ?? 0), color: 'text-[#16a34a] dark:text-[#6BD879]' },
          { label: t('calendar.summaryOutstanding'), value: formatCurrency(weekSummary?.money?.outstandingBalance ?? 0), color: 'text-[#f97316] dark:text-orange-400' },
          { label: t('calendar.summaryCancelled'), value: weekSummary?.counts?.cancelled ?? 0, color: 'text-[#E8604C] dark:text-[#E8604C]' },
        ].map((stat) => (
          <div key={stat.label} className="bg-white dark:bg-[#1A2235] rounded-xl border border-gray-100 dark:border-gray-700/50 px-4 py-3 shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none">
            <p className="text-[10px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{stat.label}</p>
            <p className={`text-base font-bold mt-0.5 ${stat.color}`}>{stat.value}</p>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end flex-wrap gap-2 shrink-0">
        <div className="flex items-center gap-2 bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5">
          {[
            { key: 'day', label: t('calendar.day') },
            { key: 'week', label: t('calendar.week') },
            { key: 'month', label: t('calendar.month') },
            { key: 'planning', label: t('calendar.planning') },
          ].map(v => {
            const isActive = view === v.key;
            return (
              <button
                key={v.key}
                onClick={() => changeView(v.key)}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all cursor-pointer ${
                  isActive ? 'bg-white dark:bg-[#1A2235] shadow-sm text-gray-800 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                {v.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap shrink-0">
          {/* GROUP 1 — Filters: doctor selector + status/service popover */}
          <div className="flex items-center gap-2">
            <DoctorSelector
              doctors={activeDoctors}
              doctorIds={doctorIds}
              onToggle={toggleDoctor}
              onClear={() => setDoctorIds([])}
              attendance={doctorAttendance}
              onAttendanceChange={handleAttendanceChange}
              t={t}
            />

            {/* Status + service filters */}
            <div className="relative">
              <button
                ref={filterBtnRef}
                onClick={() => setShowFilterDropdown(prev => !prev)}
                className={`p-2 rounded-lg border cursor-pointer transition-colors ${
                  anyFilterActive
                    ? 'border-[#4CD964] dark:border-[#6BD879] text-[#4CD964] dark:text-[#6BD879] bg-[#4CD964]/10 dark:bg-[#6BD879]/10'
                    : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#1A2235]'
                }`}
                aria-label={t('common.filter')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z" /></svg>
              </button>
              <AnimatePresence>
                {showFilterDropdown && (
                  <motion.div
                    ref={filterRef}
                    {...FILTER_DROPDOWN_ANIM}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="absolute top-full start-0 mt-2 w-64 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 z-50 p-3 space-y-3"
                  >
                    <div>
                      <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">{t('calendar.status')}</p>
                      <div className="space-y-1">
                        {['Booked', 'Completed', 'Cancelled'].map(s => {
                          const checked = statusFilters.includes(s);
                          const rail = STATUS_RAIL[s];
                          return (
                            <label key={s} className="flex items-center gap-2 cursor-pointer group">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleStatusFilter(s)}
                                className="w-3.5 h-3.5 rounded border-gray-300 dark:border-gray-600 text-[#4CD964] focus:ring-[#4CD964] cursor-pointer"
                              />
                              <span className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300 group-hover:text-gray-800 dark:group-hover:text-gray-100">
                                <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: rail }} />
                                {s}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                    {uniqueServices.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">{t('calendar.service')}</p>
                        <div className="space-y-1 max-h-32 overflow-y-auto">
                          {uniqueServices.map(svc => {
                            const checked = serviceFilters.length === 0 || serviceFilters.includes(svc);
                            return (
                              <label key={svc} className="flex items-center gap-2 cursor-pointer group">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleServiceFilter(svc)}
                                  className="w-3.5 h-3.5 rounded border-gray-300 dark:border-gray-600 text-[#4CD964] focus:ring-[#4CD964] cursor-pointer"
                                />
                                <span className="text-sm text-gray-600 dark:text-gray-300 group-hover:text-gray-800 dark:group-hover:text-gray-100">{getServiceName(svc) || svc}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {anyFilterActive && (
                      <button onClick={clearFilters} className="w-full text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer text-center pt-1">
                        {t('common.clearFilters')}
                      </button>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* GROUP 2 — Calendar display */}
          <div className="flex items-center gap-2">
          {/* Slot duration */}
          <select
            value={slotDuration}
            onChange={(e) => setSlotDuration(Number(e.target.value))}
            className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-600 dark:text-gray-300 cursor-pointer outline-none focus:ring-2 focus:ring-[#4CD964]/40"
          >
            {SLOT_DURATIONS.map(d => (
              <option key={d} value={d}>{d} {t('calendar.min')}</option>
            ))}
          </select>

          {/* Density */}
          <button
            onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
            title={t('calendar.density')}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
              density === 'compact'
                ? 'border-[#4CD964] dark:border-[#6BD879] text-[#16a34a] dark:text-[#6BD879] bg-[#4CD964]/10'
                : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#1A2235]'
            }`}
          >
            {density === 'compact' ? t('calendar.compact') : t('calendar.comfortable')}
          </button>
          </div>

          {/* GROUP 3 — Actions */}
          <div className="flex items-center gap-2 flex-wrap ms-auto">
          {/* Find slot */}
          <button
            onClick={() => setFindSlot({ initialDoctorId: doctorIds.length === 1 ? doctorIds[0] : undefined, initialDate: fmtDate(currentDate) })}
            className="px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {t('findSlot.title')}
          </button>

          {/* Export button */}
          <div className="relative">
            <button
              ref={exportBtnRef}
              onClick={() => setShowExportDropdown(prev => !prev)}
              className="p-2 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#1A2235] cursor-pointer transition-colors"
              aria-label={t('common.export')}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </button>
            <AnimatePresence>
              {showExportDropdown && (
                <motion.div
                  ref={exportRef}
                  {...FILTER_DROPDOWN_ANIM}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                  className="absolute top-full end-0 mt-2 w-48 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 z-50 overflow-hidden"
                >
                  <div className="p-1 space-y-0.5">
                    <button
                      onClick={() => { exportToCSV(filtered, 'calendar-view.csv'); setShowExportDropdown(false); }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-800 dark:hover:text-gray-200 transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                      {t('calendar.exportTitle')}
                    </button>
                    <button
                      onClick={() => { exportToCSV(appointments, 'all-appointments.csv'); setShowExportDropdown(false); }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-800 dark:hover:text-gray-200 transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      {t('common.export')}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <motion.button
            onClick={() => handleSlotClick(fmtDate(currentDate), null, doctorIds.length === 1 ? doctorIds[0] : undefined)}
            {...tapProps(reduced)}
            className="flex items-center gap-1.5 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium text-sm transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
            {t('common.addNew')}
          </motion.button>
          </div>
        </div>
      </div>

      <AnimatePresence mode="wait" custom={direction}>
        <motion.div
          key={gridKey}
          custom={direction}
          variants={!reduced ? slideVariants : undefined}
          initial={reduced ? undefined : 'enter'}
          animate={reduced ? undefined : 'center'}
          exit={reduced ? undefined : 'exit'}
          transition={reduced ? undefined : { duration: 0.2, ease: 'easeInOut' }}
          className="flex-1 min-h-0"
        >
          {(view === 'week' || view === 'day') && (
            <DndContext sensors={sensors} onDragEnd={handleDrop}>
              <WeekView
                days={days}
                lanes={lanes}
                laneMap={laneMap}
                hours={hours}
                viewStartMin={viewStartMin}
                hourHeight={hourHeight}
                doctorAttendance={doctorAttendance}
                onSelectAppt={openQuick}
                onSlotClick={handleSlotClick}
                today={today}
                reduced={reduced}
              />
            </DndContext>
          )}
          {view === 'month' && (
            <DndContext sensors={sensors} onDragEnd={handleMonthDrop}>
              <MonthView
                days={monthDays}
                appointments={filtered}
                currentDate={currentDate}
                onSelectAppt={openQuick}
                today={today}
                onNavigateDate={(d) => { setDirection(0); setCurrentDate(d); changeView('week'); }}
              />
            </DndContext>
          )}
          {view === 'planning' && (
            <PlanningView
              startDate={currentDate}
              windowDays={PLANNING_WINDOW_DAYS}
              doctors={activeDoctors}
              onSelectDate={(d) => { setDirection(0); setCurrentDate(d); changeView('week'); }}
              onFindSlot={({ doctorId, date }) => setFindSlot({ initialDoctorId: doctorId, initialDate: date })}
            />
          )}
        </motion.div>
      </AnimatePresence>

      <DragConfirmModal
        open={!!dragCandidate}
        appointment={dragCandidate?.appointment}
        targetDate={dragCandidate?.targetDate}
        targetTime={dragCandidate?.targetTime}
        targetDoctorName={dragTargetDoctorName}
        onConfirm={confirmReschedule}
        onCancel={() => setDragCandidate(null)}
        submitting={dragSubmitting}
      />

      {quick && (
        <AppointmentQuickActions
          appt={quick.appt}
          x={quick.x}
          y={quick.y}
          onClose={() => setQuick(null)}
          onOpenDetails={() => { setSelectedAppt(quick.appt); setQuick(null); }}
          onOpenPatient={() => { setPatientAppt(quick.appt); setQuick(null); }}
          onUpdated={() => { setQuick(null); reload(); }}
        />
      )}

      {selectedAppt && (
        <AppointmentModal
          appointment={selectedAppt}
          onClose={() => setSelectedAppt(null)}
          onUpdate={() => { reload(); setSelectedAppt(null); }}
        />
      )}

      {patientAppt && (
        <PatientProfile
          appointment={patientAppt}
          onClose={() => setPatientAppt(null)}
          onUpdate={() => { reload(); }}
        />
      )}

      {findSlot && (
        <FindSlotModal
          onClose={() => setFindSlot(null)}
          initialDoctorId={findSlot.initialDoctorId}
          initialDate={findSlot.initialDate}
          onSelectSlot={(slot, { patient, serviceId }) => {
            setFindSlot(null);
            setAddFormPrefill({ date: slot.date, time: slot.time, doctorId: slot.doctor_id, serviceId });
            setSlotInitialPatient(patient || null);
            setShowAddForm(true);
          }}
        />
      )}

      {showAddForm && (
        <BookAppointmentFlow
          prefill={addFormPrefill}
          defaultDuration={slotDuration}
          initialPatient={slotInitialPatient}
          startAtForm={!!slotInitialPatient}
          onClose={handleAddFormClose}
          onSuccess={() => { reload(); handleAddFormClose(); toast.success(t('calendar.appointmentBooked')); }}
        />
      )}

      {undoMove && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-3 px-4 py-2.5 rounded-xl bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 text-sm shadow-xl">
          <span>{t('calendar.rescheduled')}</span>
          <button onClick={doUndo} className="font-semibold underline underline-offset-2 cursor-pointer">
            {t('calendar.undo')}
          </button>
        </div>
      )}
    </div>
  );
}

function DoctorSelector({ doctors, doctorIds, onToggle, onClear, attendance, onAttendanceChange, t }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target) &&
        btnRef.current && !btnRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open ]);

  const all = doctorIds.length === 0;
  const label = all
    ? t('calendar.allDoctors')
    : doctorIds.length === 1
      ? (doctors.find((d) => d.id === doctorIds[0])?.name || t('calendar.allDoctors'))
      : t('calendar.nDoctors', { count: doctorIds.length });

  return (
    <div className="relative">
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer max-w-[220px]"
        aria-label={t('calendar.doctor')}
      >
        <span className="flex -space-x-1 shrink-0" aria-hidden>
          {(all ? doctors.slice(0, 3) : doctors.filter((d) => doctorIds.includes(d.id)).slice(0, 3)).map((d) => (
            <span key={d.id} className="w-2 h-2 rounded-full border border-white dark:border-[#1A2235]" style={{ backgroundColor: d.color || '#4f8cff' }} />
          ))}
        </span>
        <span className="truncate">{label}</span>
        <svg className={`w-3 h-3 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={panelRef}
            {...FILTER_DROPDOWN_ANIM}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute top-full start-0 mt-2 w-64 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 z-50 p-2"
          >
            <label className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-gray-50 dark:hover:bg-[#0F1420] cursor-pointer">
              <input
                type="checkbox"
                checked={all}
                onChange={onClear}
                className="w-3.5 h-3.5 rounded border-gray-300 dark:border-gray-600 text-[#4CD964] focus:ring-[#4CD964] cursor-pointer"
              />
              <span className={`text-sm ${all ? 'font-semibold text-[#16a34a] dark:text-[#6BD879]' : 'text-gray-600 dark:text-gray-300'}`}>
                {t('calendar.allDoctors')}
              </span>
            </label>
            <div className="my-1 border-t border-gray-100 dark:border-gray-700/50" />
            <div className="max-h-64 overflow-y-auto space-y-0.5">
              {doctors.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-gray-400 dark:text-gray-500">{t('doctors.noDoctors')}</p>
              )}
              {doctors.map((doc) => {
                const checked = all || doctorIds.includes(doc.id);
                const att = attendance[doc.id] || 'present';
                return (
                  <div key={doc.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-gray-50 dark:hover:bg-[#0F1420]">
                    <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggle(doc.id)}
                        className="w-3.5 h-3.5 shrink-0 rounded border-gray-300 dark:border-gray-600 text-[#4CD964] focus:ring-[#4CD964] cursor-pointer"
                      />
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: doc.color || '#4f8cff' }} />
                      <span className="text-sm text-gray-600 dark:text-gray-300 truncate">{doc.name}</span>
                    </label>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ATTENDANCE_DOT[att] || '#22c55e' }} />
                    <select
                      value={att}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onAttendanceChange(doc.id, e.target.value)}
                      title={doc.name}
                      className="text-[10px] bg-transparent text-gray-400 dark:text-gray-500 border-none outline-none cursor-pointer shrink-0"
                    >
                      {ATTENDANCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.value === 'present' ? t('calendar.present') : opt.value === 'on-leave' ? t('calendar.onLeave') : t('calendar.outOfClinic')}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function TrafficIndicator({ count }) {
  const level = getTrafficLevel(count);
  const color = TRAFFIC_COLORS[level];
  const dots = level === 'low' ? 1 : level === 'medium' ? 2 : 3;
  return (
    <div className="flex items-center gap-0.5 justify-center mt-0.5">
      {[0, 1, 2].map(i => (
        <span
          key={i}
          className="w-1 h-1 rounded-full transition-colors"
          style={{ backgroundColor: i < dots ? color : '#e5e7eb' }}
        />
      ))}
    </div>
  );
}

function WeekView({ days, lanes, laneMap, hours, viewStartMin, hourHeight, doctorAttendance, onSelectAppt, onSlotClick, today, reduced: _reduced }) {
  const { t, i18n } = useTranslation();
  const [hoveredAppt, setHoveredAppt] = useState(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  const trafficMap = useMemo(() => {
    const map = {};
    for (const dateStr of Object.keys(laneMap)) {
      let n = 0;
      for (const list of Object.values(laneMap[dateStr])) n += list.length;
      map[dateStr] = n;
    }
    return map;
  }, [laneMap]);

  const currentTimeOffset = getCurrentTimeOffset(viewStartMin, hourHeight);
  const gridHeight = ((hours.length) * hourHeight);

  const handleMouseEnter = (appt, e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHoveredAppt(appt);
    setTooltipPos({ x: rect.left + rect.width / 2, y: rect.top - 8 });
  };

  const handleMouseLeave = () => setHoveredAppt(null);

  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-sm dark:border dark:border-gray-700/50 overflow-hidden flex flex-col h-full">
      {/* Day headers */}
      <div className="flex border-b border-gray-200 dark:border-gray-700/50 bg-gray-50/50 dark:bg-[#0F1420]/50">
        <div className="w-16 shrink-0" />
        {days.map((date, i) => {
          const isTodayDate = isSameDay(date, today);
          const showMonth = i === 0 || date.getMonth() !== days[i - 1].getMonth();
          const dateStr = fmtDate(date);
          const dayCount = trafficMap[dateStr] || 0;
          return (
            <div key={i} className="flex-1 min-w-0 border-r border-gray-100 dark:border-gray-700/30 last:border-r-0">
              <div className={`text-center py-2 ${isTodayDate ? 'bg-green-50/70 dark:bg-green-900/20' : ''}`}>
                <div className="flex items-baseline justify-center gap-1">
                  {showMonth && (
                    <span className="text-[10px] font-medium text-gray-400 dark:text-gray-500 uppercase">
                      {date.toLocaleDateString(i18n.language, { month: 'short' })}
                    </span>
                  )}
                  <span className={`text-lg font-bold leading-none ${isTodayDate ? 'text-green-600 dark:text-green-400' : 'text-gray-800 dark:text-gray-100'}`}>
                    {date.getDate()}
                  </span>
                </div>
                <div className={`text-[11px] mt-0.5 ${isTodayDate ? 'text-green-600 dark:text-green-400 font-medium' : 'text-gray-400 dark:text-gray-500'}`}>
                  {date.toLocaleDateString(i18n.language, { weekday: 'short' })}
                </div>
                <TrafficIndicator count={dayCount} />
              </div>
              {/* Doctor lane labels */}
              {lanes.length > 1 && (
                <div className="flex border-t border-gray-100 dark:border-gray-700/30">
                  {lanes.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex-1 min-w-0 px-1 py-1 text-center truncate text-[10px] font-medium text-gray-500 dark:text-gray-400 border-r border-gray-100 dark:border-gray-700/30 last:border-r-0"
                      title={doc.name}
                    >
                      <span className="inline-block w-1.5 h-1.5 rounded-full me-1" style={{ backgroundColor: doc.color || '#4f8cff' }} />
                      {doc.name}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="overflow-y-auto relative flex-1" style={{ maxHeight: 'calc(100vh - 200px)' }}>
        <div className="flex relative" style={{ minHeight: `${gridHeight}px` }}>
          <div className="w-16 shrink-0 relative z-10 bg-white dark:bg-[#1A2235]">
            {hours.map((hour, i) => (
              <div key={hour} className="relative" style={{ height: hourHeight }}>
                <span className={`absolute ${i === 0 ? 'top-0' : '-top-2.5'} end-2 text-[11px] font-medium text-gray-400 dark:text-gray-500`}>
                  {formatHour(hour, t)}
                </span>
              </div>
            ))}
          </div>

          {days.map((date, di) => {
            const dateStr = fmtDate(date);
            const perDoc = laneMap[dateStr] || {};
            const isTodayDate = isSameDay(date, today);

            return (
              <div key={di} className="flex-1 min-w-0 border-r border-gray-100 dark:border-gray-700/30 last:border-r-0 relative flex">
                {lanes.map((doc) => {
                  const laidOut = perDoc[doc.id] || [];
                  const att = doctorAttendance[doc.id] || 'present';
                  const unavailable = doc.id !== '__none' && att !== 'present';
                  return (
                    <div key={doc.id} className="flex-1 min-w-[140px] border-r border-gray-100 dark:border-gray-700/30 last:border-r-0 relative">
                      <div className="relative">
                        {hours.map((hour) => {
                          const slotTime = `${String(hour).padStart(2, '0')}:00`;
                          return (
                            <HourDropZone key={hour} droppableId={`${dateStr}|${doc.id}|${slotTime}`}>
                              <div
                                className="border-t border-gray-100 dark:border-gray-700/20 relative group"
                                style={{ height: hourHeight }}
                                onClick={() => onSlotClick(dateStr, slotTime, doc.id)}
                              >
                                <div className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer z-5 bg-[#4CD964]/5 dark:bg-[#6BD879]/5 flex items-center justify-center">
                                  <span className="text-[9px] text-[#4CD964] dark:text-[#6BD879] font-medium opacity-60">+</span>
                                </div>
                              </div>
                            </HourDropZone>
                          );
                        })}

                        {unavailable && (
                          <div
                            className="absolute inset-0 z-10 pointer-events-none"
                            style={{ backgroundImage: 'repeating-linear-gradient(45deg, rgba(148,163,184,0.12) 0 8px, transparent 8px 16px)' }}
                            title={doc.name}
                          />
                        )}

                        {isTodayDate && (
                          <div className="absolute inset-0 bg-green-50/40 dark:bg-green-900/10 pointer-events-none" style={{ height: '100%' }} />
                        )}

                        {laidOut.map((appt) => (
                          <CalendarCard
                            key={appt.appointment_id}
                            appt={appt}
                            densityAware
                            onSelect={onSelectAppt}
                            onMouseEnter={handleMouseEnter}
                            onMouseLeave={handleMouseLeave}
                          />
                        ))}

                        {isTodayDate && currentTimeOffset !== null && lanes.indexOf(doc) === 0 && (
                          <div
                            className="absolute left-0 right-0 z-20 pointer-events-none"
                            style={{ top: `${currentTimeOffset}px` }}
                          >
                            <div className="flex items-center">
                              <div className="w-2 h-2 rounded-full bg-red-500 -ms-1" />
                              <div className="flex-1 h-px bg-red-500" />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {hoveredAppt && (
          <div
            className="fixed z-50 px-3 py-2 rounded-lg bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 text-xs shadow-lg pointer-events-none whitespace-nowrap"
            style={{ left: tooltipPos.x, top: tooltipPos.y, transform: 'translate(-50%, -100%)' }}
          >
            <p className="font-semibold">{hoveredAppt.name}</p>
            <p className="opacity-80">{getServiceName(hoveredAppt.service_requested) || hoveredAppt.service_requested} &middot; {hoveredAppt.phone_number}</p>
          </div>
        )}
      </div>
    </div>
  );
}

// Appointment card: name first, time+service second, status as left rail.
// Booked cards are draggable; Completed/Cancelled open quick actions on click.
function CalendarCard({ appt, onSelect, onMouseEnter, onMouseLeave }) {
  const dragOccurred = useRef(false);
  const draggable = appt.status === 'Booked';
  const dnd = useDraggable(
    draggable ? { id: appt.appointment_id } : { id: `static-${appt.appointment_id}`, disabled: true }
  );
  const { attributes, listeners, setNodeRef, transform, isDragging } = dnd;
  const rail = STATUS_RAIL[appt.status] || STATUS_RAIL.Booked;
  const service = getServiceName(appt.service_requested) || appt.service_requested;
  // Very short appointments show the name only; everything else gets both lines.
  const showService = appt.height >= 30 && !!service;

  useEffect(() => {
    if (isDragging) dragOccurred.current = true;
  }, [isDragging]);

  const handleClick = (e) => {
    if (dragOccurred.current) {
      dragOccurred.current = false;
      return;
    }
    onSelect(appt, e);
  };

  const cancelled = appt.status === 'Cancelled';
  const completed = appt.status === 'Completed';

  const style = {
    top: `${appt.top}px`,
    height: `${Math.max(appt.height, 24)}px`,
    left: `${(appt.left || 0) * 100 + 1}%`,
    width: `${(appt.width || 1) * 100 - 2}%`,
    borderLeft: `3px solid ${rail}`,
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    zIndex: isDragging ? 100 : 10,
    opacity: isDragging ? 0.7 : cancelled ? 0.55 : 1,
    touchAction: 'none',
  };

  return (
    <div
      ref={setNodeRef}
      {...(draggable ? attributes : {})}
      {...(draggable ? listeners : {})}
      onClick={handleClick}
      onMouseEnter={(e) => onMouseEnter(appt, e)}
      onMouseLeave={onMouseLeave}
      style={style}
      className={`absolute rounded-lg px-1.5 py-0.5 overflow-hidden border border-gray-200 dark:border-gray-600/40 transition-transform hover:scale-[1.03] hover:z-20 hover:shadow-md ${
        draggable ? 'cursor-grab bg-white dark:bg-[#232c44]' : 'cursor-pointer bg-gray-50 dark:bg-[#1c2436]'
      }`}
    >
      <div className={`font-bold leading-tight truncate text-gray-800 dark:text-gray-100 text-xs ${cancelled ? 'line-through' : ''}`}>
        {completed && <span className="text-green-600 dark:text-green-400 me-0.5">✓ </span>}
        {appt.name}
      </div>
      {showService && (
        <div className="text-[10px] leading-tight truncate text-gray-500 dark:text-gray-400">
          {service}
        </div>
      )}
    </div>
  );
}

function HourDropZone({ droppableId, children }) {
  const { setNodeRef, isOver } = useDroppable({ id: droppableId });

  return (
    <div
      ref={setNodeRef}
      className={`relative ${isOver ? 'bg-[#4CD964]/10 dark:bg-[#6BD879]/10' : ''}`}
    >
      {children}
    </div>
  );
}

function MonthDropZone({ dateStr, children }) {
  const { setNodeRef, isOver } = useDroppable({ id: dateStr });
  return (
    <div ref={setNodeRef} className={`flex-1 flex flex-col ${isOver ? 'bg-[#4CD964]/10 dark:bg-[#6BD879]/10' : ''}`}>
      {children}
    </div>
  );
}

function DraggableMonthAppointment({ appt, onSelect }) {
  const dragOccurred = useRef(false);
  const draggable = appt.status === 'Booked';
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable(
    draggable ? { id: appt.appointment_id } : { id: `static-${appt.appointment_id}`, disabled: true }
  );
  const rail = STATUS_RAIL[appt.status] || STATUS_RAIL.Booked;
  const service = getServiceName(appt.service_requested) || appt.service_requested;

  useEffect(() => {
    if (isDragging) dragOccurred.current = true;
  }, [isDragging]);

  const handleClick = (e) => {
    if (dragOccurred.current) {
      dragOccurred.current = false;
      return;
    }
    onSelect(appt, e);
  };

  const style = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    zIndex: isDragging ? 100 : 1,
    opacity: isDragging ? 0.7 : appt.status === 'Cancelled' ? 0.55 : 1,
    touchAction: 'none',
    borderLeft: `3px solid ${rail}`,
  };

  return (
    <button
      ref={setNodeRef}
      {...(draggable ? attributes : {})}
      {...(draggable ? listeners : {})}
      onClick={handleClick}
      style={style}
      className={`w-full text-start truncate rounded px-1 py-0.5 text-[10px] transition-all hover:scale-[1.02] hover:shadow-sm border border-gray-200 dark:border-gray-600/40 bg-white dark:bg-[#232c44] text-gray-700 dark:text-gray-200 ${draggable ? 'cursor-grab' : 'cursor-pointer'} ${appt.status === 'Cancelled' ? 'line-through' : ''}`}
    >
      <span className="font-bold">{appt.name}</span>
      {service && <span className="font-normal opacity-70"> · {service}</span>}
    </button>
  );
}

function MonthView({ days, appointments, currentDate, onSelectAppt, today, onNavigateDate }) {
  const { t } = useTranslation();
  const apptMap = useMemo(() => {
    const map = {};
    for (const appt of appointments) {
      const d = appt.appointment_date;
      if (!map[d]) map[d] = [];
      map[d].push(appt);
    }
    return map;
  }, [appointments]);

  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-sm dark:border dark:border-gray-700/50 overflow-hidden flex flex-col" style={{ height: 'calc(100vh - 220px)' }}>
      <div className="grid grid-cols-7 border-b border-gray-200 dark:border-gray-700/50 bg-gray-50/50 dark:bg-[#0F1420]/50 shrink-0">
        {['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(d => (
          <div key={d} className="text-center py-2 text-[11px] font-medium text-gray-400 dark:text-gray-500 uppercase tracking-wider border-r border-gray-100 dark:border-gray-700/30 last:border-r-0">
            {t(`calendar.${d}`)}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 flex-1 overflow-hidden" style={{ gridTemplateRows: 'repeat(6, 1fr)' }}>
        {days.map((date, i) => {
          const dateStr = fmtDate(date);
          const dayAppts = apptMap[dateStr] || [];
          const isCurrentMonth = date.getMonth() === currentDate.getMonth();
          const isTodayDate = isSameDay(date, today);
          const booked = dayAppts.filter((a) => a.status === 'Booked').length;
          const completed = dayAppts.filter((a) => a.status === 'Completed').length;
          const cancelled = dayAppts.filter((a) => a.status === 'Cancelled' || a.status === 'Canceled').length;
          const total = booked + completed + cancelled;

          return (
            <div
              key={i}
              className={`border-b border-r border-gray-100 dark:border-gray-700/30 p-1.5 relative transition-colors flex flex-col overflow-hidden ${
                !isCurrentMonth ? 'bg-gray-50/50 dark:bg-[#0F1420]/30' : ''
              } ${isTodayDate ? 'bg-green-50/40 dark:bg-green-900/20' : ''}`}
            >
              <MonthDropZone dateStr={dateStr}>
                <div className="flex items-center justify-between">
                  <button
                    onClick={() => onNavigateDate(date)}
                    title={t('calendar.openDay')}
                    className={`inline-flex items-center justify-center text-xs font-medium w-6 h-6 shrink-0 cursor-pointer hover:ring-2 hover:ring-[#4CD964]/50 rounded-full ${
                      isTodayDate ? 'bg-green-600 text-white rounded-full' :
                      isCurrentMonth ? 'text-gray-700 dark:text-gray-300' : 'text-gray-300 dark:text-gray-600'
                    }`}
                  >
                    {date.getDate()}
                  </button>
                  <span className="text-[10px] text-gray-400 dark:text-gray-500 font-medium px-1">{total > 0 ? total : ''}</span>
                </div>
                {total > 0 && (
                  <div className="mt-1 h-1 rounded-full overflow-hidden flex bg-gray-100 dark:bg-gray-700/50">
                    {booked > 0 && <div style={{ width: `${(booked / total) * 100}%`, backgroundColor: STATUS_RAIL.Booked }} />}
                    {completed > 0 && <div style={{ width: `${(completed / total) * 100}%`, backgroundColor: STATUS_RAIL.Completed }} />}
                    {cancelled > 0 && <div style={{ width: `${(cancelled / total) * 100}%`, backgroundColor: STATUS_RAIL.Cancelled }} />}
                  </div>
                )}
                <div className="mt-0.5 space-y-0.5 overflow-hidden flex-1">
                  {dayAppts.slice(0, 3).map(appt => (
                    <DraggableMonthAppointment
                      key={appt.appointment_id}
                      appt={appt}
                      onSelect={onSelectAppt}
                    />
                  ))}
                  {dayAppts.length > 3 && (
                    <button
                      onClick={() => onNavigateDate(date)}
                      className="text-[10px] text-gray-400 dark:text-gray-500 font-medium px-1 hover:text-green-600 dark:hover:text-green-400 cursor-pointer"
                    >
                      +{dayAppts.length - 3} {t('calendar.more')}
                    </button>
                  )}
                </div>
              </MonthDropZone>
            </div>
          );
        })}
      </div>
    </div>
  );
}
