// server/api/appointments.js — list / availability / occupancy / book / patch / cancel.
// Port of server/routes/appointments.js. Booking delegates to the atomic
// db/bookAppointment.js transaction; the duration-aware overlap guard and the
// suggested-slot computation are preserved verbatim.

import { get, all, nowIso, normalizeMoneyRows } from '../../db/index.js';
import { bookAppointment } from '../../db/bookAppointment.js';
import { completeOverdueAppointments } from '../autoComplete.js';
import {
  clinicScheduling,
  schedulingDoctors,
  doctorWindow,
  isSlotFree,
  findFreeSlots,
  serviceDurationMin,
  dayOccupancy,
} from '../lib/availability.js';
import { ok, badRequest, notFound, conflict, HttpError } from './util.js';

const APPT_STATUSES = ['Booked', 'Completed', 'Cancelled'];

function normalizeStatus(s) {
  if (s === 'Canceled') return 'Cancelled';
  return APPT_STATUSES.includes(s) ? s : null;
}

function isoDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Appointments are returned with the legacy embedded `patients` object
// (id, name, phone_number, notes) so every existing renderer screen keeps
// working unchanged (api.js maps row.patients.name / row.patients.phone_number).
function embedPatient(stdRows, patientRows) {
  return stdRows.map((a) => {
    const p = patientRows.find((r) => r.id === a.patient_id) || {};
    return {
      ...a,
      patients: { id: p.id ?? null, name: p.name ?? null, phone_number: p.phone_number ?? null, notes: p.notes ?? null },
    };
  });
}

function moneyOut(rows) {
  normalizeMoneyRows(rows);
  return rows;
}

/** GET /appointments?start=&end= */
function listAppointments(db, req) {
  completeOverdueAppointments(db, req.auth.clinicId);
  const clauses = ['a.clinic_id = ?'];
  const values = [req.auth.clinicId];
  if (req.query.start) {
    values.push(req.query.start);
    clauses.push('a.appointment_date >= ?');
  }
  if (req.query.end) {
    values.push(req.query.end);
    clauses.push('a.appointment_date <= ?');
  }
  const rows = all(
    db,
    `SELECT a.* FROM appointments a
      WHERE ${clauses.join(' AND ')}
      ORDER BY a.appointment_date, a.appointment_time`,
    values
  );
  const patients = all(db, `SELECT id, name, phone_number, notes FROM patients WHERE clinic_id = ?`,
    req.auth.clinicId);
  return ok(embedPatient(moneyOut(rows), patients) || []);
}

/** GET /appointments/availability */
function availability(db, req) {
  const clinicId = req.auth.clinicId;
  const clinic = clinicScheduling(db, clinicId);
  const rawDocs = req.query.doctor_id;
  const doctorIds = rawDocs
    ? String(rawDocs).split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  let duration = Number(req.query.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    const svc = req.query.service_id || req.query.service || null;
    duration = serviceDurationMin(db, clinicId, svc);
  }
  const today = new Date();
  const from = req.query.from || isoDay(today);
  const toD = new Date(today);
  toD.setDate(toD.getDate() + 6);
  const to = req.query.to || isoDay(toD);
  const rawBuf = Number(req.query.buffer);
  const slots = findFreeSlots({
    db, clinicId, doctorIds, from, to, duration,
    buffer: Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : null,
  });
  return ok({
    duration,
    buffer: Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : clinic.buffer,
    slots,
  });
}

/** GET /appointments/occupancy?from=&to= */
function occupancy(db, req) {
  const clinicId = req.auth.clinicId;
  const today = new Date();
  const from = req.query.from || isoDay(today);
  const toD = new Date(today);
  toD.setDate(toD.getDate() + 27);
  const to = req.query.to || isoDay(toD);
  const days = [];
  const d = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (d <= end && days.length < 60) {
    const key = isoDay(d);
    days.push({ date: key, doctors: dayOccupancy(db, clinicId, key) });
    d.setDate(d.getDate() + 1);
  }
  return ok({ days });
}

/** GET /appointments/:id */
function getAppointment(db, req) {
  const rows = all(
    db,
    `SELECT a.* FROM appointments a WHERE a.clinic_id = ? AND a.id = ?`,
    [req.auth.clinicId, req.params.id]
  );
  if (rows.length === 0) throw notFound('Appointment not found');
  const patients = all(db, `SELECT id, name, phone_number, notes FROM patients WHERE clinic_id = ?`,
    req.auth.clinicId);
  return ok(embedPatient(moneyOut(rows), patients)[0]);
}

/** GET /appointments/patient/:patientId */
function patientAppointments(db, req) {
  completeOverdueAppointments(db, req.auth.clinicId);
  const rows = all(
    db,
    `SELECT a.* FROM appointments a
      WHERE a.clinic_id = ? AND a.patient_id = ?
      ORDER BY a.appointment_date DESC, a.appointment_time DESC`,
    [req.auth.clinicId, req.params.patientId]
  );
  const patients = all(db, `SELECT id, name, phone_number, notes FROM patients WHERE clinic_id = ?`,
    req.auth.clinicId);
  return ok(embedPatient(moneyOut(rows), patients) || []);
}

function computeSuggestedSlots(db, clinicId, body, conflictTime) {
  const norm = String(conflictTime || '');
  if (!norm) return [];
  const dur = 30;
  const parts = norm.split(':').map(Number);
  const h = parts[0];
  const m = parts[1];
  if (!Number.isFinite(h) || !Number.isFinite(m)) return [];
  const startMin = h * 60 + m;
  const suggestions = [];
  for (let offset = dur; offset <= 120 && suggestions.length < 3; offset += dur) {
    const candidateMin = startMin + offset;
    if (candidateMin >= 20 * 60) break;
    const cH = Math.floor(candidateMin / 60);
    const cM = candidateMin % 60;
    const candTime = `${String(cH).padStart(2, '0')}:${String(cM).padStart(2, '0')}`;
    const clash = get(
      db,
      `SELECT id FROM appointments
        WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ?
          AND appointment_time = ? AND status = 'Booked'
        LIMIT 1`,
      [clinicId, body.p_doctor_id, body.p_date, `${candTime}:00`]
    );
    if (!clash) suggestions.push({ date: body.p_date, time: candTime });
  }
  return suggestions;
}

/** POST /appointments/book — delegates to the atomic booking transaction. */
function book(db, req) {
  const b = req.body || {};
  const clinicId = req.auth.clinicId;

  // Duration-aware overlap guard (the transaction only checks exact-time
  // clashes). Resolves the service duration server-side; rejects overlaps.
  if (b.p_doctor_id && b.p_date && b.p_time) {
    const clinic = clinicScheduling(db, clinicId);
    let duration = Number(b.p_duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      duration = serviceDurationMin(db, clinicId, b.p_service || null);
    }
    const parts = String(b.p_time).split(':').map(Number);
    const startMin = (parts[0] || 0) * 60 + (parts[1] || 0);
    const doctors = schedulingDoctors(db, clinicId);
    const doc = doctors.find((d) => d.id === b.p_doctor_id);
    const check = isSlotFree({
      db, clinicId, doctorId: b.p_doctor_id, date: b.p_date, startMin,
      duration, buffer: 0, clinic, window: doc ? doctorWindow(doc, clinic) : undefined,
    });
    if (!check.free) {
      const slots = findFreeSlots({
        db, clinicId, doctorIds: [b.p_doctor_id], from: b.p_date, to: b.p_date,
        duration, buffer: 0, limit: 3,
      });
      throw new HttpError(409, {
        error: 'Slot unavailable',
        details: { conflict: true, reason: check.reason, suggestedSlots: slots },
      });
    }
  }

  try {
    const pPrice = b.p_price ?? 0;
    if (!Number.isFinite(Number(pPrice)) || Number(pPrice) < 0) throw badRequest('price cannot be negative');
    const r = bookAppointment(db, {
      clinicId,
      date: b.p_date || null,
      time: b.p_time || null,
      patientId: b.p_patient_id || null,
      doctorId: b.p_doctor_id || null,
      name: b.p_name || null,
      phone: b.p_phone || null,
      service: b.p_service || null,
      price: pPrice,
    });
    return ok(r, 201);
  } catch (err) {
    if (typeof err?.message === 'string') {
      const m = err.message;
      if (m.startsWith('PATIENT_NOT_FOUND:') || m.startsWith('DOCTOR_NOT_FOUND:')) {
        const [_marker, ...rest] = m.split(':');
        throw notFound(rest.join(':'));
      }
      if (m.startsWith('INVALID_DATE:') || m.startsWith('INVALID_TIME:')) {
        const [_marker, ...rest] = m.split(':');
        throw badRequest(rest.join(':'));
      }
      const slot = m.match(/^SLOT_UNAVAILABLE:([^:]*):(\d{2}:\d{2})/);
      if (slot) {
        const [, conflictName, conflictTime] = slot;
        const suggestedSlots = computeSuggestedSlots(db, clinicId, b, conflictTime || b.p_time);
        throw new HttpError(409, {
          error: 'Slot unavailable',
          details: { conflictName: conflictName || 'Unknown', conflictTime, suggestedSlots },
        });
      }
    }
    throw err;
  }
}

/** PATCH /appointments/:id — update fields; reschedule runs overlap check. */
function patchAppointment(db, req) {
  const b = req.body || {};
  if (b.p_status !== undefined) {
    const normalized = normalizeStatus(b.p_status);
    if (!normalized) {
      throw badRequest('Invalid status. Expected Booked, Completed or Cancelled.');
    }
    b.p_status = normalized;
  }
  const updates = [];
  const values = [];
  const editable = {
    appointment_date: b.p_date,
    appointment_time: b.p_time,
    doctor_id: b.p_doctor_id,
    service_requested: b.p_service,
    price: b.p_price,
    amount_paid: b.p_amount_paid,
    status: b.p_status,
    patient_id: b.patient_id,
  };
  for (const [key, val] of Object.entries(editable)) {
    if (val !== undefined) {
      if (key === 'price' || key === 'amount_paid') {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0) {
          throw badRequest(key === 'price' ? 'price cannot be negative' : 'amount paid cannot be negative');
        }
      }
      values.push(key === 'price' || key === 'amount_paid' ? Math.round(Number(val) * 100) : val);
      updates.push(`${key} = ?`);
    }
  }
  // Status audit stamps for the patient timeline (never silently dropped).
  if (b.p_status === 'Completed') {
    values.push(nowIso());
    updates.push(`completed_at = COALESCE(completed_at, ?)`);
  }
  if (b.p_status === 'Cancelled') {
    values.push(nowIso());
    updates.push(`canceled_at = COALESCE(canceled_at, ?)`);
  }
  if (updates.length === 0) return ok({ unchanged: true });

  // Reschedule: verify the target window is free, excluding self.
  if (b.p_date !== undefined || b.p_time !== undefined || b.p_doctor_id !== undefined) {
    const cur = get(
      db,
      `SELECT clinic_id, doctor_id, appointment_date, appointment_time, service_requested, status
        FROM appointments WHERE id = ? AND clinic_id = ?`,
      [req.params.id, req.auth.clinicId]
    );
    if (!cur) throw notFound('Appointment not found');
    const effectiveDoctor = b.p_doctor_id ?? cur.doctor_id;
    const effectiveDate = b.p_date ?? String(cur.appointment_date).slice(0, 10);
    const effectiveTime = b.p_time ?? String(cur.appointment_time).slice(0, 5);
    if (effectiveDoctor && effectiveDate && effectiveTime) {
      const clinic = clinicScheduling(db, req.auth.clinicId);
      let duration = Number(b.p_duration);
      if (!Number.isFinite(duration) || duration <= 0) {
        duration = serviceDurationMin(db, req.auth.clinicId, b.p_service ?? cur.service_requested);
      }
      const tparts = String(effectiveTime).split(':').map(Number);
      const startMin = (tparts[0] || 0) * 60 + (tparts[1] || 0);
      const doctors = schedulingDoctors(db, req.auth.clinicId);
      const doc = doctors.find((d) => d.id === effectiveDoctor);
      const check = isSlotFree({
        db, clinicId: req.auth.clinicId,
        doctorId: effectiveDoctor, date: effectiveDate, startMin,
        duration, buffer: 0, excludeId: req.params.id,
        clinic, window: doc ? doctorWindow(doc, clinic) : undefined,
      });
      if (!check.free) {
        throw new HttpError(409, {
          error: 'Slot unavailable',
          details: { conflict: true, reason: check.reason },
        });
      }
    }
  }

  values.push(req.params.id, req.auth.clinicId);
  const row = get(
    db,
    `UPDATE appointments SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`,
    values
  );
  if (!row) throw notFound('Appointment not found');
  return ok(normalizeMoneyRows([row])[0]);
}

/** POST /appointments/:id/cancel */
function cancelAppointment(db, req) {
  const row = get(
    db,
    `UPDATE appointments
       SET status = 'Cancelled', canceled_at = COALESCE(canceled_at, ?)
      WHERE id = ? AND clinic_id = ?
      RETURNING *`,
    [nowIso(), req.params.id, req.auth.clinicId]
  );
  if (!row) throw notFound('Appointment not found');
  return ok(normalizeMoneyRows([row])[0]);
}

export default (db) => [
  { method: 'GET', path: '/appointments', handler: (req) => listAppointments(db, req) },
  { method: 'GET', path: '/appointments/availability', handler: (req) => availability(db, req) },
  { method: 'GET', path: '/appointments/occupancy', handler: (req) => occupancy(db, req) },
  { method: 'GET', path: '/appointments/:id', handler: (req) => getAppointment(db, req) },
  { method: 'GET', path: '/appointments/patient/:patientId', handler: (req) => patientAppointments(db, req) },
  { method: 'POST', path: '/appointments/book', handler: (req) => book(db, req) },
  { method: 'PATCH', path: '/appointments/:id', handler: (req) => patchAppointment(db, req) },
  { method: 'POST', path: '/appointments/:id/cancel', handler: (req) => cancelAppointment(db, req) },
];