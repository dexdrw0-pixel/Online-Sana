// Supabase-backed implementation of every API path the renderer uses.
//
// `src/lib/apiClient.js` keeps the historical `apiFetch(path, opts)` contract
// and delegates here. The UI (src/api.js, doctorsData, servicesData, pages)
// therefore keeps calling exactly the same paths and receiving exactly the same
// response shapes; only the transport changed (SQLite/local HTTP -> Supabase).
//
// Money is already stored as numeric dinars in the cloud schema, so responses
// are NOT divided by 100 (the offline server did cents -> dinars at its own
// boundary; the cloud boundary is the database itself).

import { supabase, isSupabaseConfigured } from './supabaseClient';

const BUCKET = 'patient-files';
const SIGNED_URL_TTL = 60 * 60; // 1 hour, short-lived by design
const MAX_FILE_STORE = 200;
const FILE_ALLOWED_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/svg+xml'];
const FILE_MAX_SIZE = 20 * 1024 * 1024;
const FILE_BLOCKED_EXT = ['exe', 'dll', 'bat', 'cmd', 'php', 'js', 'html', 'sh'];

export class CloudApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
    this.data = data;
  }
}

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new CloudApiError(
      503,
      'Sana Cloud is not configured (missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).'
    );
  }
  return supabase;
}

function isNetworkError(err) {
  const msg = String(err?.message || '');
  return (
    err?.name === 'TypeError' ||
    err?.name === 'AbortError' ||
    /failed to fetch|fetch failed|networkerror|network request failed|load failed|timeout/i.test(msg)
  );
}

function mapPgError(error, fallbackStatus = 400) {
  if (!error) return null;
  if (isNetworkError(error)) {
    return new CloudApiError(
      0,
      'Cannot reach Sana Cloud. Check your internet connection and try again.'
    );
  }
  const message =
    (typeof error.message === 'string' && error.message) ||
    (typeof error.error_description === 'string' && error.error_description) ||
    (typeof error.details === 'string' && error.details) ||
    'Request failed';
  let status = Number(error.status) || fallbackStatus;
  if (error.code === 'PGRST301' || /jwt expired|invalid claim|not authenticated/i.test(message)) {
    status = 401;
  }
  if (error.code === '42501') status = 403;
  if (error.code === 'PGRST116') status = 404;
  const mapped = new CloudApiError(status || 400, message, error.details ? { details: error.details } : null);
  return mapped;
}

function throwPg(error, fallbackStatus) {
  const mapped = mapPgError(error, fallbackStatus);
  if (mapped) throw mapped;
}

function badRequest(message) {
  throw new CloudApiError(400, message);
}

function notFound(message) {
  throw new CloudApiError(404, message);
}

function num(value) {
  if (value === null || value === undefined || value === '') return value;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

const MONEY_KEYS = [
  'price',
  'amount_paid',
  'amount',
  'unit_price',
  'subtotal',
  'unit_cost',
  'total',
  'paid',
  'remaining',
];

function moneyOut(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  for (const key of MONEY_KEYS) {
    if (out[key] !== undefined && out[key] !== null) out[key] = num(out[key]);
  }
  return out;
}

function moneyOutRows(rows) {
  return (rows || []).map(moneyOut);
}

// ── Search folding (mirrors public.fold_search in 001_init.sql) ─────────────

const FOLD_FROM = 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ';
const FOLD_TO = 'aaaaaaceeeeiiiinooooouuuuyyoa';

export function foldForSearch(value) {
  let out = '';
  const s = String(value ?? '').toLowerCase();
  for (const ch of s) {
    const idx = FOLD_FROM.indexOf(ch);
    out += idx >= 0 ? FOLD_TO[idx] : ch;
  }
  return out;
}

// ── Local date/time helpers ──────────────────────────────────────────────────

function isoDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function localTime(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(
    2,
    '0'
  )}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function addDays(dateString, days) {
  const d = new Date(`${dateString}T12:00:00`);
  d.setDate(d.getDate() + days);
  return isoDay(d);
}

function eachDate(from, to) {
  const out = [];
  const d = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (d <= end) {
    out.push(isoDay(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

function toMins(t) {
  const parts = String(t || '').split(':').map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
}

function minsToTime(total) {
  const h = Math.floor(total / 60) % 24;
  const m = ((total % 60) + 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// RFC 4122 v4 UUID. crypto.randomUUID is missing in some older Electron
// renderers; the fallback must still produce a valid uuid for Postgres.
function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20
  )}-${hex.slice(20)}`;
}

// ── Session / clinic context ────────────────────────────────────────────────

const CONTEXT_TTL_MS = 60_000;
let contextCache = null;

export function invalidateContextCache() {
  contextCache = null;
}

async function getContext({ force = false } = {}) {
  const client = requireClient();
  const { data: authData, error: authError } = await client.auth.getSession();
  if (authError) throwPg(authError, 401);
  const session = authData?.session;
  if (!session?.user) throw new CloudApiError(401, 'Session expired');

  const userId = session.user.id;
  if (
    !force &&
    contextCache &&
    contextCache.userId === userId &&
    Date.now() - contextCache.loadedAt < CONTEXT_TTL_MS
  ) {
    return contextCache;
  }

  const { data: member, error: memberError } = await client
    .from('clinic_members')
    .select('clinic_id, role, full_name, is_active, created_at')
    .eq('user_id', userId)
    .eq('is_active', true)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  throwPg(memberError, 403);

  let clinic = null;
  if (member?.clinic_id) {
    const { data: clinicRow, error: clinicError } = await client
      .from('clinics')
      .select('*')
      .eq('id', member.clinic_id)
      .maybeSingle();
    throwPg(clinicError, 403);
    clinic = clinicRow || null;
  }

  contextCache = {
    userId,
    email: session.user.email || null,
    clinicId: member?.clinic_id || null,
    role: member?.role || null,
    fullName: member?.full_name || null,
    clinic,
    loadedAt: Date.now(),
  };
  return contextCache;
}

function requireClinic(ctx) {
  if (!ctx?.clinicId) {
    throw new CloudApiError(403, 'No clinic is linked to this account.');
  }
  return ctx.clinicId;
}

// ── Scheduling engine (port of server/lib/availability.js) ──────────────────

function clinicScheduling(clinic) {
  const c = clinic || {};
  return {
    open: c.business_hours_open || '08:00',
    close: c.business_hours_close || '18:00',
    buffer: Number.isFinite(Number(c.slot_buffer_minutes)) ? Number(c.slot_buffer_minutes) : 10,
    currency: c.currency || 'DZD',
  };
}

function schedulingDoctors(doctors) {
  return (doctors || [])
    .filter((d) => d.is_active !== false)
    .slice()
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function doctorWindow(doctor, clinic) {
  const wh =
    doctor?.working_hours && typeof doctor.working_hours === 'object'
      ? doctor.working_hours
      : {};
  return {
    open: wh.open || clinic.open,
    close: wh.close || clinic.close,
    daysOff: Array.isArray(wh.daysOff) ? wh.daysOff : [],
  };
}

function serviceDurationMin(services, serviceRef) {
  if (!serviceRef) return 30;
  const ref = String(serviceRef);
  const list = services || [];
  const byId = list.find((s) => s.id === ref);
  const byName = list.find((s) => String(s.name || '').toLowerCase() === ref.toLowerCase());
  const d = Number((byId || byName)?.duration);
  return d > 0 ? d : 30;
}

function dayBlocks(appointments, services, doctorId, date, excludeId = null) {
  return (appointments || [])
    .filter(
      (a) =>
        a.doctor_id === doctorId &&
        String(a.appointment_date).slice(0, 10) === date &&
        a.status === 'Booked' &&
        (!excludeId || a.id !== excludeId)
    )
    .map((a) => {
      const start = toMins(a.appointment_time);
      const dur = serviceDurationMin(services, a.service_requested);
      return { id: a.id, start, end: start + dur };
    })
    .sort((a, b) => a.start - b.start);
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function isSlotFree({
  appointments,
  services,
  clinic,
  doctorId,
  date,
  startMin,
  duration,
  buffer = 0,
  excludeId = null,
  blocks = null,
  window = null,
}) {
  const clin = clinic || clinicScheduling(null);
  const win = window || { open: clin.open, close: clin.close, daysOff: [] };
  const weekday = new Date(`${date}T12:00:00`).getDay();
  if (win.daysOff.includes(weekday)) return { free: false, reason: 'day-off' };
  const openMin = toMins(win.open);
  const closeMin = toMins(win.close);
  if (startMin < openMin || startMin + duration > closeMin) {
    return { free: false, reason: 'outside-hours' };
  }
  const list =
    blocks || dayBlocks(appointments, services, doctorId, date, excludeId);
  const s = startMin - buffer;
  const e = startMin + duration + buffer;
  for (const b of list) {
    if (overlaps(s, e, b.start, b.end)) return { free: false, reason: 'overlap' };
  }
  return { free: true, reason: null };
}

function findFreeSlots({
  appointments,
  services,
  doctors,
  clinic,
  doctorIds = null,
  from,
  to,
  duration = 30,
  buffer = null,
  stepMin = 15,
  limit = 60,
}) {
  const clin = clinicScheduling(clinic);
  const buf = buffer ?? clin.buffer;
  const allDoctors = schedulingDoctors(doctors);
  const selected =
    doctorIds && doctorIds.length
      ? allDoctors.filter((d) => doctorIds.includes(d.id))
      : allDoctors;
  if (selected.length === 0) return [];
  const dates = eachDate(from, to);
  const slots = [];
  for (const date of dates) {
    for (const doc of selected) {
      const win = doctorWindow(doc, clin);
      const weekday = new Date(`${date}T12:00:00`).getDay();
      if (win.daysOff.includes(weekday)) continue;
      const blocks = dayBlocks(appointments, services, doc.id, date);
      const openMin = toMins(win.open);
      const closeMin = toMins(win.close);
      for (let m = openMin; m + duration <= closeMin && slots.length < limit; m += stepMin) {
        const chk = isSlotFree({
          appointments,
          services,
          clinic: clin,
          doctorId: doc.id,
          date,
          startMin: m,
          duration,
          buffer: buf,
          blocks,
          window: win,
        });
        if (chk.free) {
          slots.push({ date, time: minsToTime(m), doctor_id: doc.id, doctor_name: doc.name });
        }
      }
      if (slots.length >= limit) break;
    }
    if (slots.length >= limit) break;
  }
  return slots;
}

function dayOccupancy({ appointments, services, doctors, clinic, date }) {
  const clin = clinicScheduling(clinic);
  const out = [];
  for (const doc of schedulingDoctors(doctors)) {
    const win = doctorWindow(doc, clin);
    const weekday = new Date(`${date}T12:00:00`).getDay();
    const available = win.daysOff.includes(weekday)
      ? 0
      : Math.max(0, toMins(win.close) - toMins(win.open));
    const blocks = available > 0 ? dayBlocks(appointments, services, doc.id, date) : [];
    const booked = blocks.reduce((s, b) => s + Math.max(0, b.end - b.start), 0);
    out.push({
      doctor_id: doc.id,
      doctor_name: doc.name,
      doctor_color: doc.color || null,
      available_minutes: available,
      booked_minutes: Math.min(booked, available),
      appointment_count: blocks.length,
      occupancy: available > 0 ? Math.min(1, booked / available) : 0,
      fully_booked: available > 0 && booked >= available,
    });
  }
  return out;
}

async function loadSchedulingData(ctx, from, to) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const [{ data: doctors, error: dErr }, { data: services, error: sErr }, { data: appts, error: aErr }] =
    await Promise.all([
      client.from('doctors').select('id, name, color, working_hours, is_active').eq('clinic_id', clinicId),
      client.from('services').select('id, name, duration').eq('clinic_id', clinicId),
      client
        .from('appointments')
        .select('id, doctor_id, appointment_date, appointment_time, service_requested, status')
        .eq('clinic_id', clinicId)
        .eq('status', 'Booked')
        .gte('appointment_date', from)
        .lte('appointment_date', to),
    ]);
  throwPg(dErr);
  throwPg(sErr);
  throwPg(aErr);
  return {
    clinic: ctx.clinic,
    doctors: doctors || [],
    services: services || [],
    appointments: appts || [],
  };
}

// ── Shared patient embedding ────────────────────────────────────────────────

async function patientsById(ctx, ids) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (list.length === 0) return new Map();
  const client = requireClient();
  const { data, error } = await client
    .from('patients')
    .select('id, name, phone_number, notes')
    .eq('clinic_id', requireClinic(ctx))
    .in('id', list);
  throwPg(error);
  return new Map((data || []).map((p) => [p.id, p]));
}

function embedPatient(row, map) {
  const p = map.get(row.patient_id) || {};
  return {
    ...row,
    patients: {
      id: p.id ?? null,
      name: p.name ?? null,
      phone_number: p.phone_number ?? null,
      notes: p.notes ?? null,
    },
  };
}

async function embedPatients(ctx, rows) {
  const map = await patientsById(ctx, (rows || []).map((r) => r.patient_id));
  return (rows || []).map((r) => embedPatient(r, map));
}

// ── Appointments ────────────────────────────────────────────────────────────

async function completeOverdue(ctx) {
  const client = requireClient();
  const { error } = await client.rpc('complete_overdue_appointments', {
    p_today: isoDay(),
    p_now: localTime(),
  });
  // Auto-complete is best-effort, exactly like the offline server's call.
  if (error) console.warn('[complete_overdue_appointments]', error.message);
}

async function listAppointments(ctx, params) {
  await completeOverdue(ctx);
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  let query = client
    .from('appointments')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('appointment_date', { ascending: true })
    .order('appointment_time', { ascending: true });
  if (params.get('start')) query = query.gte('appointment_date', params.get('start'));
  if (params.get('end')) query = query.lte('appointment_date', params.get('end'));
  const { data, error } = await query;
  throwPg(error);
  return embedPatients(ctx, moneyOutRows(data));
}

async function getAppointment(ctx, id) {
  const client = requireClient();
  const { data, error } = await client
    .from('appointments')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', id)
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Appointment not found');
  const embedded = await embedPatients(ctx, [moneyOut(data)]);
  return embedded[0];
}

async function patientAppointments(ctx, patientId) {
  await completeOverdue(ctx);
  const client = requireClient();
  const { data, error } = await client
    .from('appointments')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .eq('patient_id', patientId)
    .order('appointment_date', { ascending: false })
    .order('appointment_time', { ascending: false });
  throwPg(error);
  return embedPatients(ctx, moneyOutRows(data));
}

function parseDateRange(params, defaultDays) {
  const today = isoDay();
  const from = params.get('from') || today;
  const to = params.get('to') || addDays(today, defaultDays);
  return { from, to };
}

async function availability(ctx, params) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const rawDocs = params.get('doctor_id');
  const doctorIds = rawDocs
    ? String(rawDocs)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  let duration = Number(params.get('duration'));
  if (!Number.isFinite(duration) || duration <= 0) {
    const { data: services, error } = await client
      .from('services')
      .select('id, name, duration')
      .eq('clinic_id', clinicId);
    throwPg(error);
    duration = serviceDurationMin(services, params.get('service_id') || params.get('service'));
  }

  const { from, to } = parseDateRange(params, 6);
  const rawBuf = Number(params.get('buffer'));
  const scheduling = await loadSchedulingData(ctx, from, to);
  const clinicWindow = clinicScheduling(ctx.clinic);
  const slots = findFreeSlots({
    ...scheduling,
    doctorIds,
    from,
    to,
    duration,
    buffer: Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : null,
  });
  return {
    duration,
    buffer:
      Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : clinicWindow.buffer,
    slots,
  };
}

async function occupancy(ctx, params) {
  const { from, to } = parseDateRange(params, 27);
  const scheduling = await loadSchedulingData(ctx, from, to);
  const days = [];
  for (const date of eachDate(from, to)) {
    if (days.length >= 60) break;
    days.push({ date, doctors: dayOccupancy({ ...scheduling, date }) });
  }
  return { days };
}

async function suggestedSlots(ctx, { date, time, doctorId }) {
  const norm = String(time || '');
  if (!norm) return [];
  const [h, m] = norm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return [];
  const startMin = h * 60 + m;
  const scheduling = await loadSchedulingData(ctx, date, date);
  const suggestions = [];
  for (let offset = 30; offset <= 120 && suggestions.length < 3; offset += 30) {
    const candidateMin = startMin + offset;
    if (candidateMin >= 20 * 60) break;
    const candTime = minsToTime(candidateMin);
    const clash = (scheduling.appointments || []).some(
      (a) =>
        a.doctor_id === doctorId &&
        String(a.appointment_date).slice(0, 10) === date &&
        String(a.appointment_time).slice(0, 5) === candTime &&
        a.status === 'Booked'
    );
    if (!clash) suggestions.push({ date, time: candTime });
  }
  return suggestions;
}

async function bookAppointment(ctx, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const pPrice = body.p_price ?? 0;
  if (!Number.isFinite(Number(pPrice)) || Number(pPrice) < 0) {
    badRequest('price cannot be negative');
  }

  const { data, error } = await client.rpc('book_appointment', {
    p_clinic_id: clinicId,
    p_date: body.p_date || null,
    p_time: body.p_time || null,
    p_patient_id: body.p_patient_id || null,
    p_doctor_id: body.p_doctor_id || null,
    p_name: body.p_name || null,
    p_phone: body.p_phone || null,
    p_service: body.p_service || null,
    p_price: pPrice,
    p_duration: body.p_duration ?? null,
  });

  if (error) {
    const msg = String(error.message || '');
    const patientMarker = msg.match(/^PATIENT_NOT_FOUND:(.*)$/s);
    if (patientMarker) throw new CloudApiError(404, patientMarker[1].trim());
    const doctorMarker = msg.match(/^DOCTOR_NOT_FOUND:(.*)$/s);
    if (doctorMarker) throw new CloudApiError(404, doctorMarker[1].trim());
    const invalidDate = msg.match(/^INVALID_DATE:(.*)$/s);
    if (invalidDate) throw new CloudApiError(400, invalidDate[1].trim());
    const invalidTime = msg.match(/^INVALID_TIME:(.*)$/s);
    if (invalidTime) throw new CloudApiError(400, invalidTime[1].trim());
    const slot = msg.match(/^SLOT_UNAVAILABLE:([^:]*):(\d{2}:\d{2})/);
    if (slot) {
      const [, conflictName, conflictTime] = slot;
      const suggestions = await suggestedSlots(ctx, {
        date: body.p_date,
        time: conflictTime || body.p_time,
        doctorId: body.p_doctor_id,
      });
      throw new CloudApiError(409, 'Slot unavailable', {
        error: 'Slot unavailable',
        details: {
          conflictName: conflictName || 'Unknown',
          conflictTime,
          suggestedSlots: suggestions,
        },
      });
    }
    throwPg(error);
  }

  const row = Array.isArray(data) ? data[0] : data;
  return {
    appointment_id: row?.appointment_id,
    patient_id: row?.patient_id,
    patient_created: !!row?.patient_created,
    warned_duplicate: !!row?.warned_duplicate,
    matched_patient_name: row?.matched_patient_name || null,
  };
}

async function patchAppointment(ctx, id, body) {
  const client = requireClient();
  // The offline PATCH route accepted both `p_*` fields and the raw
  // `patient_id`; the atomic RPC only reads `p_patient_id`, so keep the
  // legacy alias working.
  const patch = { ...(body || {}) };
  if (patch.p_patient_id === undefined && patch.patient_id !== undefined) {
    patch.p_patient_id = patch.patient_id;
  }
  delete patch.patient_id;
  // Money is ledger-only: never let a generic appointment PATCH write it.
  delete patch.amount_paid;
  delete patch.p_amount_paid;
  const { data, error } = await client.rpc('update_appointment', {
    p_appointment_id: id,
    p_patch: patch,
  });
  if (error) {
    const msg = String(error.message || '');
    const slot = msg.match(/^SLOT_UNAVAILABLE:([^:]*):(\d{2}:\d{2})/);
    if (slot) {
      throw new CloudApiError(409, 'Slot unavailable', {
        error: 'Slot unavailable',
        details: { conflict: true, reason: 'overlap' },
      });
    }
    const missing = msg.match(/^Appointment not found$/);
    if (missing) throw new CloudApiError(404, 'Appointment not found');
    throwPg(error);
  }
  return moneyOut(Array.isArray(data) ? data[0] : data);
}

async function cancelAppointment(ctx, id) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: current, error: findError } = await client
    .from('appointments')
    .select('id, canceled_at')
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .maybeSingle();
  throwPg(findError);
  if (!current) notFound('Appointment not found');
  const { data, error } = await client
    .from('appointments')
    .update({
      status: 'Cancelled',
      canceled_at: current.canceled_at || new Date().toISOString(),
    })
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Appointment not found');
  return moneyOut(data);
}

// ── Patients ────────────────────────────────────────────────────────────────

async function listPatients(ctx) {
  const client = requireClient();
  const { data, error } = await client
    .from('patients')
    .select('id, name, phone_number, notes, created_at')
    .eq('clinic_id', requireClinic(ctx));
  throwPg(error);
  return (data || []).sort((a, b) =>
    String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase())
  );
}

async function searchPatients(ctx, q) {
  const term = String(q || '').trim();
  if (!term) return [];
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const folded = `%${foldForSearch(term)}%`;
  const [nameRes, phoneRes] = await Promise.all([
    client
      .from('patients')
      .select('id, name, phone_number, created_at')
      .eq('clinic_id', clinicId)
      .ilike('name_search', folded)
      .order('created_at', { ascending: false })
      .limit(50),
    client
      .from('patients')
      .select('id, name, phone_number, created_at')
      .eq('clinic_id', clinicId)
      .ilike('phone_number', folded)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);
  throwPg(nameRes.error);
  throwPg(phoneRes.error);
  const seen = new Set();
  return [...(nameRes.data || []), ...(phoneRes.data || [])]
    .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 50);
}

async function patientGroup(ctx, params) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const phone = String(params.get('phone') || '');
  const patientId = params.get('patientId') || null;
  const { data, error } = await client
    .from('patients')
    .select('id, name, phone_number')
    .eq('clinic_id', clinicId)
    .order('created_at', { ascending: false })
    .limit(500);
  throwPg(error);
  const target = phone.replace(/\s+/g, '');
  const result = (data || []).filter(
    (p) => p.phone_number && String(p.phone_number).replace(/\s+/g, '') === target
  );
  if (patientId && !result.some((p) => p.id === patientId)) {
    const { data: me, error: meError } = await client
      .from('patients')
      .select('id, name, phone_number')
      .eq('clinic_id', clinicId)
      .eq('id', patientId)
      .maybeSingle();
    throwPg(meError);
    if (me) result.push(me);
  }
  return result;
}

function normalizePhoneDigits(phone) {
  return String(phone || '')
    .replace(/[^\d+]/g, '')
    .replace(/^\+/, '');
}

async function lookupPatient(ctx, params) {
  const phone = String(params.get('phone') || '');
  const digits = normalizePhoneDigits(phone);
  if (!digits) return null;
  const client = requireClient();
  const { data, error } = await client
    .from('patients')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .ilike('phone_number', `%${digits}%`)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(20);
  throwPg(error);
  return (
    (data || []).find((r) => normalizePhoneDigits(r.phone_number) === digits) || null
  );
}

async function findOrCreatePatient(ctx, body) {
  const client = requireClient();
  requireClinic(ctx);
  const { data, error } = await client.rpc('find_or_create_patient', {
    p_name: body.name || '',
    p_phone: body.phone || '',
  });
  throwPg(error);
  return data;
}

async function getPatient(ctx, id) {
  const client = requireClient();
  const { data, error } = await client
    .from('patients')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', id)
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Patient not found');
  return data;
}

async function patchPatient(ctx, id, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const updates = {};
  for (const key of ['name', 'phone_number', 'notes']) {
    if (body[key] !== undefined) updates[key] = body[key];
  }
  if (Object.keys(updates).length === 0) return { unchanged: true };
  const { data, error } = await client
    .from('patients')
    .update(updates)
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Patient not found');
  return data;
}

async function listPatientNotes(ctx, patientId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: patient, error: patientError } = await client
    .from('patients')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', patientId)
    .maybeSingle();
  throwPg(patientError);
  if (!patient) notFound('Patient not found');
  const { data, error } = await client
    .from('patient_notes')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('patient_id', patientId)
    .order('created_at', { ascending: false });
  throwPg(error);
  const doctorIds = [...new Set((data || []).map((n) => n.doctor_id).filter(Boolean))];
  let doctors = [];
  if (doctorIds.length) {
    const res = await client
      .from('doctors')
      .select('id, name')
      .eq('clinic_id', clinicId)
      .in('id', doctorIds);
    throwPg(res.error);
    doctors = res.data || [];
  }
  const map = new Map(doctors.map((d) => [d.id, d.name]));
  return (data || []).map((n) => ({ ...n, doctor_name: map.get(n.doctor_id) || null }));
}

async function createPatientNote(ctx, patientId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data, error } = await client
    .from('patient_notes')
    .insert({
      clinic_id: clinicId,
      patient_id: patientId,
      doctor_id: body.doctor_id || null,
      note_text: body.note_text || '',
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return data;
}

async function patchPatientNote(ctx, noteId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const updates = {};
  if (body.note_text !== undefined) updates.note_text = body.note_text;
  if (body.doctor_id !== undefined) updates.doctor_id = body.doctor_id;
  if (Object.keys(updates).length === 0) return { unchanged: true };
  const { data, error } = await client
    .from('patient_notes')
    .update(updates)
    .eq('clinic_id', clinicId)
    .eq('id', noteId)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Note not found');
  return data;
}

async function deletePatientNote(ctx, noteId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data, error } = await client
    .from('patient_notes')
    .delete()
    .eq('clinic_id', clinicId)
    .eq('id', noteId)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Note not found');
  return { success: true };
}

async function listPatientPlans(ctx, patientId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: patient, error: patientError } = await client
    .from('patients')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', patientId)
    .maybeSingle();
  throwPg(patientError);
  if (!patient) notFound('Patient not found');

  const { data: plans, error } = await client
    .from('treatment_plans')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('patient_id', patientId)
    .order('created_at', { ascending: false });
  throwPg(error);
  const ids = (plans || []).map((p) => p.id);
  if (ids.length === 0) return [];
  const [{ data: items, error: iErr }, { data: payments, error: pErr }] = await Promise.all([
    client.from('treatment_plan_items').select('plan_id, subtotal').eq('clinic_id', clinicId).in('plan_id', ids),
    client
      .from('payments')
      .select('owner_id, amount')
      .eq('clinic_id', clinicId)
      .eq('owner_type', 'treatment_plan')
      .is('voided_at', null)
      .in('owner_id', ids),
  ]);
  throwPg(iErr);
  throwPg(pErr);
  const totals = new Map();
  for (const it of items || []) {
    totals.set(it.plan_id, (totals.get(it.plan_id) || 0) + Number(it.subtotal || 0));
  }
  const paid = new Map();
  for (const p of payments || []) {
    paid.set(p.owner_id, (paid.get(p.owner_id) || 0) + Number(p.amount || 0));
  }
  return (plans || []).map((p) => {
    const total = totals.get(p.id) || 0;
    const paidAmt = paid.get(p.id) || 0;
    return { ...p, total, paid: paidAmt, remaining: total - paidAmt };
  });
}

function normalizePlanStatus(value) {
  if (value === 'Planned' || value === 'Draft' || value === 'Approved') return 'In Progress';
  if (value === 'Canceled') return 'Cancelled';
  return ['In Progress', 'Completed', 'Cancelled'].includes(value) ? value : null;
}

async function createPatientPlan(ctx, patientId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const status = normalizePlanStatus(body.status || 'In Progress');
  if (!status) badRequest('Invalid plan status');
  const { data, error } = await client.rpc('create_plan_with_items', {
    p_patient_id: patientId,
    p_doctor_id: body.doctor_id || null,
    p_diagnosis: body.diagnosis || '',
    p_procedures: body.procedures || '',
    p_status: status,
    p_notes: body.notes || '',
    p_items: [],
  });
  if (error) {
    if (/Patient not found/i.test(error.message)) throw new CloudApiError(404, 'Patient not found');
    throwPg(error);
  }
  return { ...data, clinic_id: clinicId };
}

async function updatePatientPlan(ctx, planId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: current, error: findError } = await client
    .from('treatment_plans')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(findError);
  if (!current) notFound('Plan not found');

  const { data, error } = await client.rpc('update_plan', {
    p_plan_id: planId,
    p_diagnosis: body.diagnosis !== undefined ? body.diagnosis : null,
    p_procedures: body.procedures !== undefined ? body.procedures : null,
    p_notes: body.notes !== undefined ? body.notes : null,
    p_doctor_id: body.doctor_id !== undefined ? body.doctor_id : current.doctor_id,
    p_status: body.status !== undefined ? body.status : null,
    p_note: '',
  });
  if (error) {
    if (/Plan not found/i.test(error.message)) throw new CloudApiError(404, 'Plan not found');
    throwPg(error);
  }
  return data;
}

async function deletePatientPlan(ctx, planId) {
  const client = requireClient();
  const { data, error } = await client
    .from('treatment_plans')
    .delete()
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', planId)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Plan not found');
  return { success: true };
}

// ── Timeline ────────────────────────────────────────────────────────────────

const TIMELINE_TYPES = ['appointment', 'plan', 'payment', 'note', 'file'];

function resolveServiceMeta(services, ref) {
  if (!ref) return '';
  const folded = foldForSearch(ref);
  const byId = (services || []).find((s) => s.id === ref);
  if (byId) return byId.name;
  const byName = (services || []).find((s) => foldForSearch(s.name) === folded);
  if (byName) return byName.name;
  return ref;
}

async function patientTimeline(ctx, patientId, params) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: patient, error: patientError } = await client
    .from('patients')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', patientId)
    .maybeSingle();
  throwPg(patientError);
  if (!patient) notFound('Patient not found');

  const want = String(params.get('types') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const types = want.length ? TIMELINE_TYPES.filter((t) => want.includes(t)) : [...TIMELINE_TYPES];
  const limit = Math.min(Math.max(Number(params.get('limit')) || 10, 1), 50);
  const before = params.get('before') || null;
  if (types.length === 0) return { events: [], hasMore: false };

  const [{ data: services, error: sErr }, { data: doctors, error: dErr }] = await Promise.all([
    client.from('services').select('id, name').eq('clinic_id', clinicId),
    client.from('doctors').select('id, name').eq('clinic_id', clinicId),
  ]);
  throwPg(sErr);
  throwPg(dErr);
  const doctorName = (id) => {
    if (!id) return '';
    return (doctors || []).find((d) => d.id === id)?.name || '';
  };

  const events = [];

  if (types.includes('appointment')) {
    const { data, error } = await client
      .from('appointments')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('patient_id', patientId);
    throwPg(error);
    for (const a of data || []) {
      const title = resolveServiceMeta(services, a.service_requested);
      const time = String(a.appointment_time).slice(0, 5);
      const date = String(a.appointment_date).slice(0, 10);
      const subtitle = `${date} · ${time}` + (a.doctor_id ? ` · ${doctorName(a.doctor_id)}` : '');
      const extra = { appointment_id: a.id, doctor_id: a.doctor_id, date, time };
      events.push({
        kind: 'appointment_created',
        occurred_at: a.created_at,
        ref_id: a.id,
        title,
        subtitle,
        amount: null,
        status: a.status,
        extra,
      });
      if (a.status === 'Completed') {
        events.push({
          kind: 'appointment_completed',
          occurred_at: a.completed_at ?? a.created_at,
          ref_id: a.id,
          title,
          subtitle,
          amount: null,
          status: a.status,
          extra,
        });
      }
      if (a.status === 'Cancelled') {
        events.push({
          kind: 'appointment_canceled',
          occurred_at: a.canceled_at ?? a.created_at,
          ref_id: a.id,
          title,
          subtitle,
          amount: null,
          status: a.status,
          extra,
        });
      }
    }
  }

  if (types.includes('plan')) {
    const { data, error } = await client
      .from('treatment_plans')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('patient_id', patientId);
    throwPg(error);
    for (const p of data || []) {
      const subtitle = p.doctor_id ? doctorName(p.doctor_id) : '';
      const extra = { plan_id: p.id };
      events.push({
        kind: 'plan_created',
        occurred_at: p.created_at,
        ref_id: p.id,
        title: p.diagnosis || '',
        subtitle,
        amount: null,
        status: p.status,
        extra,
      });
      if (p.approved_at) {
        events.push({
          kind: 'plan_approved',
          occurred_at: p.approved_at,
          ref_id: p.id,
          title: p.diagnosis || '',
          subtitle,
          amount: null,
          status: p.status,
          extra,
        });
      }
      if (
        p.status_time &&
        new Date(p.status_time).getTime() - new Date(p.created_at).getTime() > 60_000
      ) {
        events.push({
          kind: 'plan_status',
          occurred_at: p.status_time,
          ref_id: p.id,
          title: p.diagnosis || '',
          subtitle,
          amount: null,
          status: p.status,
          extra,
        });
      }
    }
  }

  if (types.includes('payment')) {
    const { data: payments, error } = await client
      .from('payments')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('patient_id', patientId)
      .is('voided_at', null);
    throwPg(error);
    const apptIds = (payments || [])
      .filter((p) => p.owner_type === 'appointment')
      .map((p) => p.owner_id);
    const planIds = (payments || [])
      .filter((p) => p.owner_type === 'treatment_plan')
      .map((p) => p.owner_id);
    const apptMap = new Map();
    const planMap = new Map();
    if (apptIds.length) {
      const res = await client
        .from('appointments')
        .select('id, service_requested, appointment_date')
        .eq('clinic_id', clinicId)
        .in('id', apptIds);
      throwPg(res.error);
      for (const a of res.data || []) apptMap.set(a.id, a);
    }
    if (planIds.length) {
      const res = await client
        .from('treatment_plans')
        .select('id, diagnosis')
        .eq('clinic_id', clinicId)
        .in('id', planIds);
      throwPg(res.error);
      for (const p of res.data || []) planMap.set(p.id, p);
    }
    for (const pm of payments || []) {
      const appt = pm.owner_type === 'appointment' ? apptMap.get(pm.owner_id) : null;
      const plan = pm.owner_type === 'treatment_plan' ? planMap.get(pm.owner_id) : null;
      const title = appt?.service_requested || plan?.diagnosis || 'Payment';
      const date = appt?.appointment_date ? String(appt.appointment_date).slice(0, 10) : '';
      const subtitle = pm.method + (date ? ` · ${date}` : '');
      events.push({
        kind: 'payment',
        occurred_at: pm.paid_at,
        ref_id: pm.id,
        title,
        subtitle,
        amount: Number(pm.amount || 0),
        status: null,
        extra: {
          payment_id: pm.id,
          owner_type: pm.owner_type,
          owner_id: pm.owner_id,
          appointment_id: pm.appointment_id,
        },
      });
    }
  }

  if (types.includes('note')) {
    const { data, error } = await client
      .from('patient_notes')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('patient_id', patientId);
    throwPg(error);
    for (const n of data || []) {
      events.push({
        kind: 'note',
        occurred_at: n.created_at,
        ref_id: n.id,
        title: String(n.note_text || '').slice(0, 90),
        subtitle: doctorName(n.doctor_id),
        amount: null,
        status: null,
        extra: { note_id: n.id },
      });
    }
  }

  if (types.includes('file')) {
    const { data, error } = await client
      .from('patient_files')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('patient_id', patientId);
    throwPg(error);
    for (const f of data || []) {
      events.push({
        kind: 'file',
        occurred_at: f.created_at,
        ref_id: f.id,
        title: f.file_name,
        subtitle: f.file_type || '',
        amount: null,
        status: null,
        extra: {
          file_id: f.id,
          file_size_bytes: f.file_size_bytes,
          file_type: f.file_type,
        },
      });
    }
  }

  const filtered = before
    ? events.filter((e) => String(e.occurred_at) < before)
    : events;
  filtered.sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  const hasMore = filtered.length > limit;
  return { events: filtered.slice(0, limit), hasMore };
}

// ── Plans (modern) ──────────────────────────────────────────────────────────

async function planFinancials(ctx, planId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const [{ data: items, error: iErr, count }, { data: payments, error: pErr }] = await Promise.all([
    client
      .from('treatment_plan_items')
      .select('subtotal', { count: 'exact' })
      .eq('clinic_id', clinicId)
      .eq('plan_id', planId),
    client
      .from('payments')
      .select('amount')
      .eq('clinic_id', clinicId)
      .eq('owner_type', 'treatment_plan')
      .eq('owner_id', planId)
      .is('voided_at', null),
  ]);
  throwPg(iErr);
  throwPg(pErr);
  const total = (items || []).reduce((sum, i) => sum + Number(i.subtotal || 0), 0);
  const paid = (payments || []).reduce((sum, p) => sum + Number(p.amount || 0), 0);
  return {
    total,
    paid,
    remaining: total - paid,
    item_count: count ?? (items || []).length,
  };
}

async function listClinicPlans(ctx, params) {
  const client = requireClient();
  requireClinic(ctx);
  // list_clinic_plans applies status / doctor / q filters and the 300-row cap
  // inside Postgres, matching the offline GET /plans SQL exactly.
  const { data, error } = await client.rpc('list_clinic_plans', {
    p_status: params.get('status') || null,
    p_doctor_id: params.get('doctor_id') || null,
    p_q: params.get('q') || null,
  });
  throwPg(error);
  return moneyOutRows(data || []);
}

async function getPlan(ctx, planId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: plan, error } = await client
    .from('treatment_plans')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(error);
  if (!plan) notFound('Plan not found');

  const [itemsRes, patientRes, doctorRes, financials] = await Promise.all([
    client
      .from('treatment_plan_items')
      .select('*')
      .eq('clinic_id', clinicId)
      .eq('plan_id', planId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    plan.patient_id
      ? client.from('patients').select('id, name, phone_number').eq('clinic_id', clinicId).eq('id', plan.patient_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    plan.doctor_id
      ? client.from('doctors').select('id, name').eq('clinic_id', clinicId).eq('id', plan.doctor_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    planFinancials(ctx, planId),
  ]);
  throwPg(itemsRes.error);
  throwPg(patientRes.error);
  throwPg(doctorRes.error);
  return {
    ...plan,
    patient_name: patientRes.data?.name || null,
    patient_phone: patientRes.data?.phone_number || null,
    doctor_name: doctorRes.data?.name || null,
    items: moneyOutRows(itemsRes.data),
    ...financials,
  };
}

async function createPlanFull(ctx, body) {
  if (!body.patient_id) badRequest('patient_id is required');
  const client = requireClient();
  requireClinic(ctx);
  const status = body.status || 'In Progress';
  const { data, error } = await client.rpc('create_plan_with_items', {
    p_patient_id: body.patient_id,
    p_doctor_id: body.doctor_id || null,
    p_diagnosis: body.diagnosis || '',
    p_procedures: body.procedures || '',
    p_status: status,
    p_notes: body.notes || '',
    p_items: Array.isArray(body.items) ? body.items : [],
  });
  if (error) {
    if (/Patient not found/i.test(error.message)) throw new CloudApiError(404, 'Patient not found');
    throwPg(error);
  }
  const financials = await planFinancials(ctx, data.id);
  return { ...data, ...financials };
}

async function patchPlanFull(ctx, planId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: current, error: findError } = await client
    .from('treatment_plans')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(findError);
  if (!current) notFound('Plan not found');

  const { data, error } = await client.rpc('update_plan', {
    p_plan_id: planId,
    p_diagnosis: body.diagnosis !== undefined ? body.diagnosis : null,
    p_procedures: body.procedures !== undefined ? body.procedures : null,
    p_notes: body.notes !== undefined ? body.notes : null,
    p_doctor_id: body.doctor_id !== undefined ? body.doctor_id : current.doctor_id,
    p_status: body.status !== undefined ? body.status : null,
    p_note: body.note || '',
  });
  if (error) {
    if (/Plan not found/i.test(error.message)) throw new CloudApiError(404, 'Plan not found');
    throwPg(error);
  }
  return data;
}

async function deletePlanFull(ctx, planId) {
  const client = requireClient();
  const { data, error } = await client
    .from('treatment_plans')
    .delete()
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', planId)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Plan not found');
  return { success: true };
}

async function planHistory(ctx, planId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: plan, error: planError } = await client
    .from('treatment_plans')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(planError);
  if (!plan) notFound('Plan not found');
  const ctxInfo = ctx;
  const { data, error } = await client
    .from('treatment_plan_status_history')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('plan_id', planId)
    .order('changed_at', { ascending: false });
  throwPg(error);
  // The offline server joined app_users for the changer's display name. The
  // cloud schema has no app_users; we can only resolve the current user's own
  // name (clinic_members RLS exposes just the caller's row).
  return (data || []).map((h) => ({
    ...h,
    changed_by_name: h.changed_by && h.changed_by === ctxInfo.userId ? ctxInfo.fullName : null,
  }));
}

async function listPlanItems(ctx, planId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: plan, error: planError } = await client
    .from('treatment_plans')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(planError);
  if (!plan) notFound('Plan not found');
  const { data, error } = await client
    .from('treatment_plan_items')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('plan_id', planId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  throwPg(error);
  return moneyOutRows(data);
}

async function addPlanItem(ctx, planId, body) {
  if (!String(body.description || '').trim()) badRequest('description is required');
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: plan, error: planError } = await client
    .from('treatment_plans')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', planId)
    .maybeSingle();
  throwPg(planError);
  if (!plan) notFound('Plan not found');

  const { data: last, error: lastError } = await client
    .from('treatment_plan_items')
    .select('sort_order')
    .eq('clinic_id', clinicId)
    .eq('plan_id', planId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle();
  throwPg(lastError);
  const price = Number(body.unit_price) || 0;
  const { data, error } = await client
    .from('treatment_plan_items')
    .insert({
      clinic_id: clinicId,
      plan_id: planId,
      description: String(body.description).trim(),
      quantity: 1,
      unit_price: price < 0 ? 0 : price,
      discount_pct: 0,
      subtotal: price < 0 ? 0 : price,
      sort_order: Number(last?.sort_order ?? -1) + 1,
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return moneyOut(data);
}

async function patchPlanItem(ctx, itemId, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: cur, error: curError } = await client
    .from('treatment_plan_items')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', itemId)
    .maybeSingle();
  throwPg(curError);
  if (!cur) notFound('Item not found');
  const price =
    body.unit_price !== undefined ? Math.max(0, Number(body.unit_price) || 0) : Number(cur.unit_price) || 0;
  const { data, error } = await client
    .from('treatment_plan_items')
    .update({
      description: body.description !== undefined ? String(body.description) : cur.description,
      quantity: 1,
      unit_price: price,
      discount_pct: 0,
      subtotal: price,
    })
    .eq('clinic_id', clinicId)
    .eq('id', itemId)
    .select('*')
    .maybeSingle();
  throwPg(error);
  return moneyOut(data);
}

async function deletePlanItem(ctx, itemId) {
  const client = requireClient();
  const { data, error } = await client
    .from('treatment_plan_items')
    .delete()
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', itemId)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Item not found');
  return { success: true };
}

// ── Payments ────────────────────────────────────────────────────────────────

async function listPayments(ctx, params) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const showVoided = ['true', '1', 'yes'].includes(String(params.get('show_voided') || '').toLowerCase());
  let query = client
    .from('payments')
    .select('*')
    .eq('clinic_id', clinicId);
  // Default stays receipt-only. Voided rows are opt-in so totals and the
  // normal payment history never change accidentally.
  if (!showVoided) query = query.is('voided_at', null);
  if (params.get('owner_type') && params.get('owner_id')) {
    query = query.eq('owner_type', params.get('owner_type')).eq('owner_id', params.get('owner_id'));
  }
  if (params.get('patient_id')) query = query.eq('patient_id', params.get('patient_id'));
  query = query.order('paid_at', { ascending: false }).order('created_at', { ascending: false });
  const { data, error } = await query;
  throwPg(error);
  return moneyOutRows(data).map((p) => ({
    ...p,
    created_by_name: p.created_by && p.created_by === ctx.userId ? ctx.fullName : null,
  }));
}

async function createPayment(ctx, body) {
  const client = requireClient();
  requireClinic(ctx);
  if (!['appointment', 'treatment_plan'].includes(body.owner_type)) {
    badRequest('owner_type must be appointment or treatment_plan');
  }
  if (!body.owner_id) badRequest('owner_id is required');
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) badRequest('amount must be a positive number');
  if (amount < 0.01) badRequest('amount is too small (minimum 0.01)');

  const { data, error } = await client.rpc('record_payment', {
    p_owner_type: body.owner_type,
    p_owner_id: body.owner_id,
    p_appointment_id: body.appointment_id || null,
    p_amount: amount,
    p_method: body.method || 'cash',
    p_note: body.note || '',
    p_paid_at: body.paid_at || new Date().toISOString(),
  });
  if (error) {
    if (/Owner record not found/i.test(error.message)) {
      throw new CloudApiError(404, 'Owner record not found');
    }
    throwPg(error);
  }
  return moneyOut(data);
}

async function patchPayment(ctx, paymentId, body) {
  if (body.amount !== undefined) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) badRequest('amount must be a positive number');
    if (amount < 0.01) badRequest('amount is too small (minimum 0.01)');
  }
  if (body.method !== undefined && !['cash', 'card', 'transfer'].includes(body.method)) {
    badRequest('Invalid payment method');
  }
  if (
    body.amount === undefined &&
    body.method === undefined &&
    body.note === undefined &&
    body.paid_at === undefined
  ) {
    return { unchanged: true };
  }
  const client = requireClient();
  const { data, error } = await client.rpc('update_payment', {
    p_payment_id: paymentId,
    p_amount: body.amount ?? null,
    p_method: body.method ?? null,
    p_note: body.note ?? null,
    p_paid_at: body.paid_at ?? null,
  });
  if (error) {
    if (/Payment not found/i.test(error.message)) {
      throw new CloudApiError(404, 'Payment not found');
    }
    throwPg(error);
  }
  return moneyOut(data);
}

async function voidPayment(ctx, paymentId) {
  const client = requireClient();
  const { error } = await client.rpc('void_payment', { p_payment_id: paymentId });
  if (error) {
    if (/Payment not found/i.test(error.message)) {
      throw new CloudApiError(404, 'Payment not found');
    }
    throwPg(error);
  }
  return { success: true };
}

// ── Inventory ───────────────────────────────────────────────────────────────

async function listInventoryItems(ctx) {
  const client = requireClient();
  const { data, error } = await client
    .from('inventory_items')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .order('name', { ascending: true });
  throwPg(error);
  return moneyOutRows(data);
}

async function createInventoryItem(ctx, body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) badRequest('Name is required');
  const client = requireClient();
  const { data, error } = await client
    .from('inventory_items')
    .insert({
      clinic_id: requireClinic(ctx),
      name,
      category: body.category?.trim() || null,
      unit: body.unit?.trim() || 'unit',
      quantity_on_hand: Number(body.quantity_on_hand) || 0,
      reorder_threshold: Number(body.reorder_threshold) || 0,
      unit_cost:
        body.unit_cost === undefined || body.unit_cost === null
          ? null
          : Number(body.unit_cost),
      supplier: body.supplier?.trim() || null,
      expiry_date: body.expiry_date || null,
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return moneyOut(data);
}

async function patchInventoryItem(ctx, id, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const updates = {};
  for (const key of [
    'name',
    'category',
    'unit',
    'reorder_threshold',
    'unit_cost',
    'supplier',
    'expiry_date',
  ]) {
    if (body[key] !== undefined) {
      updates[key] = key === 'unit_cost' && body[key] !== null ? Number(body[key]) : body[key];
    }
  }
  if (Object.keys(updates).length === 0) return { unchanged: true };
  const { data, error } = await client
    .from('inventory_items')
    .update(updates)
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Item not found');
  return moneyOut(data);
}

async function createInventoryTransaction(ctx, body) {
  if (!body.item_id) badRequest('item_id is required');
  const changeType = String(body.change_type || '').toLowerCase();
  if (!['restock', 'usage', 'adjustment', 'waste'].includes(changeType)) {
    badRequest(
      `Invalid change_type "${changeType}". Use restock, usage, adjustment, waste.`
    );
  }
  const quantityChange = Number(body.quantity_change);
  if (!Number.isFinite(quantityChange) || quantityChange === 0) {
    badRequest('quantity_change must be a non-zero number');
  }
  if (changeType === 'restock' && quantityChange <= 0) {
    badRequest('restock requires a positive quantity_change');
  }
  if ((changeType === 'usage' || changeType === 'waste') && quantityChange >= 0) {
    badRequest('usage/waste requires a negative quantity_change');
  }
  const client = requireClient();
  requireClinic(ctx);
  const { data, error } = await client.rpc('log_inventory_transaction', {
    p_item_id: body.item_id,
    p_change_type: changeType,
    p_quantity_change: quantityChange,
    p_note: body.note?.trim() || null,
  });
  if (error) {
    if (/Item not found/i.test(error.message)) throw new CloudApiError(404, 'Item not found');
    throwPg(error);
  }
  return data;
}

async function listInventoryTransactions(ctx, params) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  let query = client.from('inventory_transactions').select('*').eq('clinic_id', clinicId);
  if (params.get('itemId')) query = query.eq('item_id', params.get('itemId'));
  query = query.order('created_at', { ascending: false });
  const { data, error } = await query;
  throwPg(error);
  const itemIds = [...new Set((data || []).map((t) => t.item_id).filter(Boolean))];
  let items = [];
  if (itemIds.length) {
    const res = await client
      .from('inventory_items')
      .select('id, name')
      .eq('clinic_id', clinicId)
      .in('id', itemIds);
    throwPg(res.error);
    items = res.data || [];
  }
  const map = new Map(items.map((i) => [i.id, i.name]));
  return (data || []).map((t) => ({ ...t, item_name: map.get(t.item_id) || null }));
}

// ── Catalog (doctors + services) ────────────────────────────────────────────

function doctorOut(row) {
  if (!row) return row;
  const working =
    row.working_hours && typeof row.working_hours === 'object' && Object.keys(row.working_hours).length
      ? row.working_hours
      : null;
  return { ...row, working_hours: working };
}

async function listDoctors(ctx) {
  const client = requireClient();
  const { data, error } = await client
    .from('doctors')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .order('name', { ascending: true });
  throwPg(error);
  return (data || []).map(doctorOut);
}

async function createDoctor(ctx, body) {
  if (!body.name) badRequest('Name is required');
  const client = requireClient();
  const { data, error } = await client
    .from('doctors')
    .insert({
      clinic_id: requireClinic(ctx),
      name: body.name,
      specialty: body.specialty || null,
      phone: body.phone || null,
      is_active: body.is_active !== false,
      color: body.color || null,
      working_hours:
        body.working_hours !== undefined && body.working_hours !== null
          ? body.working_hours
          : null,
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return doctorOut(data);
}

async function patchDoctor(ctx, id, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const updates = {};
  for (const key of ['name', 'specialty', 'phone', 'is_active', 'color', 'working_hours']) {
    if (body[key] !== undefined) updates[key] = body[key];
  }
  if (Object.keys(updates).length === 0) return { unchanged: true };
  const { data, error } = await client
    .from('doctors')
    .update(updates)
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Doctor not found');
  return doctorOut(data);
}

async function deleteDoctor(ctx, id) {
  const client = requireClient();
  const { data, error } = await client
    .from('doctors')
    .delete()
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', id)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Doctor not found');
  return { success: true };
}

async function listServices(ctx) {
  const client = requireClient();
  const { data, error } = await client
    .from('services')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .order('name', { ascending: true });
  throwPg(error);
  return moneyOutRows(data);
}

async function createService(ctx, body) {
  const name =
    typeof body.name === 'string'
      ? body.name.trim().replace(/\b\w/g, (c) => c.toUpperCase())
      : '';
  if (!name) badRequest('Name is required');
  const client = requireClient();
  const price = Number(body.price) > 0 ? Number(body.price) : 0;
  const duration = Number(body.duration) > 0 ? Number(body.duration) : 30;
  const { data, error } = await client
    .from('services')
    .insert({
      clinic_id: requireClinic(ctx),
      name,
      price,
      duration,
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return moneyOut(data);
}

async function patchService(ctx, id, body) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const updates = {};
  for (const key of ['name', 'price', 'duration']) {
    if (body[key] !== undefined) {
      if (key === 'price') {
        const n = Number(body.price);
        if (!Number.isFinite(n)) badRequest('price must be a number');
        if (n < 0) badRequest('price cannot be negative');
        updates.price = n;
      } else {
        updates[key] = body[key];
      }
    }
  }
  if (Object.keys(updates).length === 0) return { unchanged: true };
  const { data, error } = await client
    .from('services')
    .update(updates)
    .eq('clinic_id', clinicId)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Service not found');
  return moneyOut(data);
}

async function deleteService(ctx, id) {
  const client = requireClient();
  const { data, error } = await client
    .from('services')
    .delete()
    .eq('clinic_id', requireClinic(ctx))
    .eq('id', id)
    .select('id')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Service not found');
  return { success: true };
}

// ── Clinic ──────────────────────────────────────────────────────────────────

const CLINIC_EDITABLE = [
  'name',
  'phone',
  'address',
  'business_hours_open',
  'business_hours_close',
  'logo_url',
  'instagram_handle',
  'facebook_page',
  'owner_name',
  'email',
  'currency',
  'slot_buffer_minutes',
];

async function getClinic(ctx, id) {
  if (id !== ctx.clinicId) notFound('Clinic not found');
  const client = requireClient();
  const { data, error } = await client
    .from('clinics')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Clinic not found');
  return data;
}

async function patchClinic(ctx, id, body) {
  if (id !== ctx.clinicId) notFound('Clinic not found');
  const updates = {};
  for (const key of CLINIC_EDITABLE) {
    if (body[key] !== undefined) updates[key] = body[key];
  }
  if (Object.keys(updates).length === 0) badRequest('No editable fields provided');
  const client = requireClient();
  const { data, error } = await client
    .from('clinics')
    .update(updates)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  throwPg(error);
  if (!data) notFound('Clinic not found');
  invalidateContextCache();
  return data;
}

// ── Patient files (private Storage bucket) ──────────────────────────────────

function storagePathFor(row) {
  return row?.stored_name || row?.file_url || '';
}

async function signFilePaths(rows) {
  const paths = [
    ...new Set(
      (rows || [])
        .map(storagePathFor)
        .filter((p) => p && !/^https?:\/\//i.test(p))
    ),
  ];
  if (paths.length === 0) return new Map();
  const client = requireClient();
  const { data, error } = await client.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_TTL);
  if (error) {
    console.warn('[storage] signed URL failed:', error.message);
    return new Map();
  }
  return new Map((data || []).map((d) => [d.path, d.signedUrl]));
}

async function patientFileRows(ctx, patientId) {
  const client = requireClient();
  const { data, error } = await client
    .from('patient_files')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .eq('patient_id', patientId)
    .order('created_at', { ascending: false });
  throwPg(error);
  const signed = await signFilePaths(data);
  return (data || []).map((r) => {
    const path = storagePathFor(r);
    const absolute = /^https?:\/\//i.test(path) ? path : signed.get(path) || null;
    return {
      ...r,
      path,
      file_url: absolute,
      file_size: r.file_size_bytes,
    };
  });
}

async function listFiles(ctx) {
  const client = requireClient();
  const { data, error } = await client
    .from('patient_files')
    .select('*')
    .eq('clinic_id', requireClinic(ctx))
    .order('created_at', { ascending: false })
    .limit(MAX_FILE_STORE);
  throwPg(error);
  const signed = await signFilePaths(data);
  return (data || []).map((r) => {
    const path = storagePathFor(r);
    return { ...r, path, file_url: signed.get(path) || null };
  });
}

function validateUpload(file) {
  const ext = String(file.name || '').split('.').pop()?.toLowerCase();
  if (FILE_BLOCKED_EXT.includes(ext)) badRequest('File type not allowed');
  if (!FILE_ALLOWED_TYPES.includes(file.type)) {
    badRequest('Only PDF, PNG, JPG, JPEG, SVG allowed');
  }
  if (file.size > FILE_MAX_SIZE) badRequest('File must be under 20 MB');
}

async function assertFileStoreNotFull(ctx) {
  const client = requireClient();
  const { count, error } = await client
    .from('patient_files')
    .select('id', { count: 'exact', head: true })
    .eq('clinic_id', requireClinic(ctx));
  throwPg(error);
  if ((count || 0) >= MAX_FILE_STORE) {
    badRequest(`Cannot add file: the store is full (${MAX_FILE_STORE} files).`);
  }
}

async function uploadPatientFile(ctx, patientId, formData) {
  const file = formData?.get?.('file');
  if (!file) badRequest('file is required');
  validateUpload(file);
  await assertFileStoreNotFull(ctx);

  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: patient, error: patientError } = await client
    .from('patients')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', patientId)
    .maybeSingle();
  throwPg(patientError);
  if (!patient) notFound('Patient not found');

  const id = newUuid();
  const ext = String(file.name || '')
    .slice(String(file.name || '').lastIndexOf('.'))
    .replace(/[^a-zA-Z0-9.]/g, '')
    .slice(0, 12);
  // Clinic-prefixed path: the Storage policies compare the first folder with
  // current_clinic_id(), so a clinic can never read another clinic's object.
  const path = `${clinicId}/${id}${ext}`;

  const { error: uploadError } = await client.storage.from(BUCKET).upload(path, file, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  });
  if (uploadError) throwPg(uploadError, 400);

  const { data: row, error: rowError } = await client
    .from('patient_files')
    .insert({
      id,
      clinic_id: clinicId,
      patient_id: patientId,
      file_name: file.name || 'file',
      file_type: file.type || '',
      file_size_bytes: file.size ?? 0,
      stored_name: path,
      file_url: path,
    })
    .select('*')
    .maybeSingle();
  if (rowError) {
    // Do not leave an orphan object behind if the row insert was rejected.
    await client.storage.from(BUCKET).remove([path]);
    throwPg(rowError);
  }
  return { ...row, path };
}

async function registerFile(ctx, body) {
  const fileName = String(body.fileName || '').trim();
  if (!fileName) badRequest('fileName is required');
  const patientId = body.patientId || null;
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  if (patientId) {
    const { data: patient, error } = await client
      .from('patients')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('id', patientId)
      .maybeSingle();
    throwPg(error);
    if (!patient) notFound('Patient not found');
  }
  await assertFileStoreNotFull(ctx);
  const id = newUuid();
  const ext = String(fileName).slice(String(fileName).lastIndexOf('.')).slice(0, 12);
  const path = `${clinicId}/${id}${ext}`;
  const { data, error } = await client
    .from('patient_files')
    .insert({
      id,
      clinic_id: clinicId,
      patient_id: patientId,
      file_name: fileName,
      file_type: String(body.fileType || ''),
      file_size_bytes: Number(body.fileSizeBytes) || 0,
      stored_name: path,
      file_url: path,
    })
    .select('*')
    .maybeSingle();
  throwPg(error);
  return { ...data, path };
}

async function deletePatientFile(ctx, fileId) {
  const client = requireClient();
  const clinicId = requireClinic(ctx);
  const { data: row, error: findError } = await client
    .from('patient_files')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', fileId)
    .maybeSingle();
  throwPg(findError);
  if (!row) notFound('File not found');
  const path = storagePathFor(row);
  if (path && !/^https?:\/\//i.test(path)) {
    const { error: removeError } = await client.storage.from(BUCKET).remove([path]);
    if (removeError) console.warn('[storage] remove failed:', removeError.message);
  }
  const { error } = await client.from('patient_files').delete().eq('clinic_id', clinicId).eq('id', fileId);
  throwPg(error);
  return { success: true };
}

// ── Auth / health / LAN compatibility ───────────────────────────────────────

async function authMe(ctx) {
  return {
    user: {
      id: ctx.userId,
      email: ctx.email,
      owner_name: ctx.clinic?.owner_name || ctx.fullName || null,
      phone: ctx.clinic?.phone || null,
    },
    clinic: ctx.clinic || null,
  };
}

async function authLogout() {
  const client = requireClient();
  const { error } = await client.auth.signOut();
  if (error) throwPg(error);
  invalidateContextCache();
  return { success: true };
}

function lanStatus() {
  return { mode: 'cloud', pairingCode: null, lanAddress: null, autostart: false, serverId: null };
}

// ── Router ──────────────────────────────────────────────────────────────────

async function route(path, options) {
  const client = requireClient();
  const method = String(options.method || 'GET').toUpperCase();
  const raw = String(path || '');
  const [pathname, search] = raw.split('?');
  const params = new URLSearchParams(search || '');
  const parts = pathname.split('/').filter(Boolean);
  const body = options.body;
  const formData = options.formData;

  // Public / transport compatibility endpoints.
  if (method === 'GET' && pathname === '/health') {
    let clinicName = null;
    try {
      const { data } = await client.auth.getSession();
      if (data?.session?.user) {
        const { data: member } = await client
          .from('clinic_members')
          .select('clinic_id')
          .eq('user_id', data.session.user.id)
          .limit(1)
          .maybeSingle();
        if (member?.clinic_id) {
          const { data: clinic } = await client
            .from('clinics')
            .select('name')
            .eq('id', member.clinic_id)
            .maybeSingle();
          clinicName = clinic?.name || null;
        }
      }
    } catch {
      // health is best-effort
    }
    return { ok: true, trusted: true, serverId: null, clinicName };
  }

  if (pathname === '/lan/status') return lanStatus();
  if (pathname === '/lan/backups') return { backups: [] };
  if (pathname === '/lan/regenerate' || pathname === '/lan/backup') {
    return method === 'POST' ? { success: true } : { success: false };
  }

  if (method === 'POST' && pathname === '/auth/logout') return authLogout();

  const ctx = await getContext();

  if (method === 'GET' && pathname === '/auth/me') return authMe(ctx);

  // Appointments
  if (parts[0] === 'appointments') {
    if (parts[1] === 'availability' && method === 'GET') return availability(ctx, params);
    if (parts[1] === 'occupancy' && method === 'GET') return occupancy(ctx, params);
    if (parts[1] === 'book' && method === 'POST') return bookAppointment(ctx, body || {});
    if (parts[1] === 'patient' && parts[2] && method === 'GET') {
      return patientAppointments(ctx, parts[2]);
    }
    if (!parts[1] && method === 'GET') return listAppointments(ctx, params);
    if (parts[1] && parts[2] === 'cancel' && method === 'POST') {
      return cancelAppointment(ctx, parts[1]);
    }
    if (parts[1] && method === 'GET') return getAppointment(ctx, parts[1]);
    if (parts[1] && method === 'PATCH') return patchAppointment(ctx, parts[1], body || {});
  }

  // Patients (+ notes / plans / files / timeline)
  if (parts[0] === 'patients') {
    if (parts[1] === 'search' && method === 'GET') return searchPatients(ctx, params.get('q'));
    if (parts[1] === 'group' && method === 'GET') return patientGroup(ctx, params);
    if (parts[1] === 'lookup' && method === 'GET') return lookupPatient(ctx, params);
    if (parts[1] === 'notes' && parts[2] && method === 'PATCH') {
      return patchPatientNote(ctx, parts[2], body || {});
    }
    if (parts[1] === 'notes' && parts[2] && method === 'DELETE') {
      return deletePatientNote(ctx, parts[2]);
    }
    if (parts[1] === 'plans' && parts[2] && method === 'PATCH') {
      return updatePatientPlan(ctx, parts[2], body || {});
    }
    if (parts[1] === 'plans' && parts[2] && method === 'DELETE') {
      return deletePatientPlan(ctx, parts[2]);
    }
    if (!parts[1] && method === 'GET') return listPatients(ctx);
    if (!parts[1] && method === 'POST') return findOrCreatePatient(ctx, body || {});
    if (parts[1] && parts[2] === 'notes' && method === 'GET') {
      return listPatientNotes(ctx, parts[1]);
    }
    if (parts[1] && parts[2] === 'notes' && method === 'POST') {
      return createPatientNote(ctx, parts[1], body || {});
    }
    if (parts[1] && parts[2] === 'plans' && method === 'GET') {
      return listPatientPlans(ctx, parts[1]);
    }
    if (parts[1] && parts[2] === 'plans' && method === 'POST') {
      return createPatientPlan(ctx, parts[1], body || {});
    }
    if (parts[1] && parts[2] === 'timeline' && method === 'GET') {
      return patientTimeline(ctx, parts[1], params);
    }
    if (parts[1] && parts[2] === 'files' && method === 'GET') {
      return patientFileRows(ctx, parts[1]);
    }
    if (parts[1] && parts[2] === 'files' && method === 'POST') {
      return uploadPatientFile(ctx, parts[1], formData);
    }
    if (parts[1] && !parts[2] && method === 'GET') return getPatient(ctx, parts[1]);
    if (parts[1] && !parts[2] && method === 'PATCH') {
      return patchPatient(ctx, parts[1], body || {});
    }
  }

  // Files
  if (parts[0] === 'files') {
    if (!parts[1] && method === 'GET') return listFiles(ctx);
    if (!parts[1] && method === 'POST') return registerFile(ctx, body || {});
    if (parts[1] && method === 'DELETE') return deletePatientFile(ctx, parts[1]);
  }

  // Plans
  if (parts[0] === 'plans') {
    if (parts[1] === 'items' && parts[2] && method === 'PATCH') {
      return patchPlanItem(ctx, parts[2], body || {});
    }
    if (parts[1] === 'items' && parts[2] && method === 'DELETE') {
      return deletePlanItem(ctx, parts[2]);
    }
    if (!parts[1] && method === 'GET') return listClinicPlans(ctx, params);
    if (!parts[1] && method === 'POST') return createPlanFull(ctx, body || {});
    if (parts[1] && parts[2] === 'history' && method === 'GET') {
      return planHistory(ctx, parts[1]);
    }
    if (parts[1] && parts[2] === 'items' && method === 'GET') {
      return listPlanItems(ctx, parts[1]);
    }
    if (parts[1] && parts[2] === 'items' && method === 'POST') {
      return addPlanItem(ctx, parts[1], body || {});
    }
    if (parts[1] && !parts[2] && method === 'GET') return getPlan(ctx, parts[1]);
    if (parts[1] && !parts[2] && method === 'PATCH') {
      return patchPlanFull(ctx, parts[1], body || {});
    }
    if (parts[1] && !parts[2] && method === 'DELETE') return deletePlanFull(ctx, parts[1]);
  }

  // Payments
  if (parts[0] === 'payments') {
    if (!parts[1] && method === 'GET') return listPayments(ctx, params);
    if (!parts[1] && method === 'POST') return createPayment(ctx, body || {});
    if (parts[1] && method === 'PATCH') return patchPayment(ctx, parts[1], body || {});
    if (parts[1] && method === 'DELETE') return voidPayment(ctx, parts[1]);
  }

  // Inventory
  if (parts[0] === 'inventory') {
    if (parts[1] === 'items' && method === 'GET') return listInventoryItems(ctx);
    if (parts[1] === 'items' && method === 'POST') return createInventoryItem(ctx, body || {});
    if (parts[1] === 'items' && parts[2] && method === 'PATCH') {
      return patchInventoryItem(ctx, parts[2], body || {});
    }
    if (parts[1] === 'transactions' && method === 'GET') {
      return listInventoryTransactions(ctx, params);
    }
    if (parts[1] === 'transactions' && method === 'POST') {
      return createInventoryTransaction(ctx, body || {});
    }
  }

  // Catalog
  if (parts[0] === 'doctors') {
    if (!parts[1] && method === 'GET') return listDoctors(ctx);
    if (!parts[1] && method === 'POST') return createDoctor(ctx, body || {});
    if (parts[1] && method === 'PATCH') return patchDoctor(ctx, parts[1], body || {});
    if (parts[1] && method === 'DELETE') return deleteDoctor(ctx, parts[1]);
  }
  if (parts[0] === 'services') {
    if (!parts[1] && method === 'GET') return listServices(ctx);
    if (!parts[1] && method === 'POST') return createService(ctx, body || {});
    if (parts[1] && method === 'PATCH') return patchService(ctx, parts[1], body || {});
    if (parts[1] && method === 'DELETE') return deleteService(ctx, parts[1]);
  }

  // Clinic
  if (parts[0] === 'clinics' && parts[1]) {
    if (method === 'GET') return getClinic(ctx, parts[1]);
    if (method === 'PATCH') return patchClinic(ctx, parts[1], body || {});
  }

  throw new CloudApiError(404, `Unknown API path: ${method} ${pathname}`);
}

function withTimeout(promise, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new CloudApiError(0, 'The request timed out. Check your connection and try again.'));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Execute one API call against Supabase.
 * Throws CloudApiError on any failure (callers in apiClient map 401/Errs).
 */
export async function cloudFetch(path, options = {}) {
  try {
    return await withTimeout(route(path, options), options.timeoutMs);
  } catch (error) {
    if (error instanceof CloudApiError) throw error;
    const mapped = mapPgError(error, 400);
    if (mapped) throw mapped;
    throw new CloudApiError(500, error?.message || 'Request failed');
  }
}
