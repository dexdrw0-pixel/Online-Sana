import { Router } from 'express';
import { query } from '../db.js';
import { completeOverdueAppointments } from '../autoComplete.js';
import {
  clinicScheduling,
  schedulingDoctors,
  doctorWindow,
  isSlotFree,
  findFreeSlots,
  serviceDurationMin,
} from '../lib/availability.js';

const router = Router();

export const APPT_STATUSES = ['Booked', 'Completed', 'Cancelled'];

function normalizeStatus(s) {
  if (s === 'Canceled') return 'Cancelled';
  return APPT_STATUSES.includes(s) ? s : null;
}

const APPT_SELECT =
  `SELECT a.*, jsonb_build_object(
     'id', p.id, 'name', p.name, 'phone_number', p.phone_number, 'notes', p.notes
   ) AS patients
   FROM appointments a
   LEFT JOIN patients p ON p.id = a.patient_id
   WHERE a.clinic_id = $1`;

// GET /api/appointments?start=&end=&patientId= — optionally filtered by date range.
router.get('/', async (req, res, next) => {
  try {
    // Auto-status housekeeping before serving: past-dated Booked -> Completed.
    await completeOverdueAppointments(req.auth.clinicId);
    const { start, end } = req.query;
    const clauses = ['a.clinic_id = $1'];
    const values = [req.auth.clinicId];
    if (start) { values.push(start); clauses.push(`a.appointment_date >= $${values.length}`); }
    if (end)   { values.push(end);   clauses.push(`a.appointment_date <= $${values.length}`); }
    const { rows } = await query(
      `SELECT a.*, jsonb_build_object(
         'id', p.id, 'name', p.name, 'phone_number', p.phone_number, 'notes', p.notes
       ) AS patients
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.appointment_date, a.appointment_time`,
      values
    );
    return res.json(rows || []);
  } catch (err) {
    return next(err);
  }
});

// GET /api/appointments/availability — free-slot search across doctors/days.
// Query: doctor_id (repeatable or comma list; default: all active doctors),
// from/to (YYYY-MM-DD; default: today → +6 days), duration (min; or
// service_id/service name to resolve), buffer (min; default: clinic setting).
// NOTE: registered before '/:id' so Express doesn't swallow the path.
router.get('/availability', async (req, res, next) => {
  try {
    const clinicId = req.auth.clinicId;
    const clinic = await clinicScheduling(clinicId);
    const rawDocs = req.query.doctor_id;
    const doctorIds = rawDocs
      ? String(rawDocs).split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    let duration = Number(req.query.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      const svc = req.query.service_id || req.query.service || null;
      duration = await serviceDurationMin(clinicId, svc);
    }
    const today = new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const from = req.query.from || iso(today);
    const toD = new Date(today);
    toD.setDate(toD.getDate() + 6);
    const to = req.query.to || iso(toD);
    const rawBuf = Number(req.query.buffer);
    const slots = await findFreeSlots({
      clinicId,
      doctorIds,
      from,
      to,
      duration,
      buffer: Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : null,
    });
    return res.json({ duration, buffer: Number.isFinite(rawBuf) && rawBuf >= 0 ? rawBuf : clinic.buffer, slots });
  } catch (err) {
    return next(err);
  }
});

// GET /api/appointments/occupancy?from=&to= — per-day, per-doctor capacity for
// the Planning view. NOTE: also before '/:id'.
router.get('/occupancy', async (req, res, next) => {
  try {
    const clinicId = req.auth.clinicId;
    const { dayOccupancy } = await import('../lib/availability.js');
    const today = new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const from = req.query.from || iso(today);
    const toD = new Date(today);
    toD.setDate(toD.getDate() + 27);
    const to = req.query.to || iso(toD);
    const days = [];
    const d = new Date(`${from}T12:00:00`);
    const end = new Date(`${to}T12:00:00`);
    while (d <= end && days.length < 60) {
      const key = iso(d);
      days.push({ date: key, doctors: await dayOccupancy(clinicId, key) });
      d.setDate(d.getDate() + 1);
    }
    return res.json({ days });
  } catch (err) {
    return next(err);
  }
});

// GET /api/appointments/:id — one appointment (same embedded patient shape).
router.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await query(
      APPT_SELECT + ' AND a.id = $2',
      [req.auth.clinicId, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Appointment not found' });
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

// GET /api/appointments/patient/:patientId — all appointments for a patient.
// Mirror of the client-side fetchPatientAppointments (order date desc, time desc).
router.get('/patient/:patientId', async (req, res, next) => {
  try {
    await completeOverdueAppointments(req.auth.clinicId);
    const { rows } = await query(
      `SELECT a.*, jsonb_build_object(
         'id', p.id, 'name', p.name, 'phone_number', p.phone_number, 'notes', p.notes
       ) AS patients
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE a.clinic_id = $1 AND a.patient_id = $2
       ORDER BY a.appointment_date DESC, a.appointment_time DESC`,
      [req.auth.clinicId, req.params.patientId]
    );
    return res.json(rows || []);
  } catch (err) {
    return next(err);
  }
});

// POST /api/appointments/book — delegates to the atomic book_appointment RPC.
router.post('/book', async (req, res, next) => {
  try {
    const b = req.body || {};
    // Duration-aware overlap guard (the RPC only checks exact-time clashes).
    // Resolves the service duration server-side; rejects true overlaps.
    if (b.p_doctor_id && b.p_date && b.p_time) {
      const clinic = await clinicScheduling(req.auth.clinicId);
      let duration = Number(b.p_duration);
      if (!Number.isFinite(duration) || duration <= 0) {
        duration = await serviceDurationMin(req.auth.clinicId, b.p_service || null);
      }
      const parts = String(b.p_time).split(':').map(Number);
      const startMin = (parts[0] || 0) * 60 + (parts[1] || 0);
      const doctors = await schedulingDoctors(req.auth.clinicId);
      const doc = doctors.find((d) => d.id === b.p_doctor_id);
      const check = await isSlotFree({
        clinicId: req.auth.clinicId,
        doctorId: b.p_doctor_id,
        date: b.p_date,
        startMin,
        duration,
        buffer: 0,
        clinic,
        window: doc ? doctorWindow(doc, clinic) : undefined,
      });
      if (!check.free) {
        const slots = await findFreeSlots({
          clinicId: req.auth.clinicId,
          doctorIds: [b.p_doctor_id],
          from: b.p_date,
          to: b.p_date,
          duration,
          buffer: 0,
          limit: 3,
        });
        return res.status(409).json({
          error: 'Slot unavailable',
          details: { conflict: true, reason: check.reason, suggestedSlots: slots },
        });
      }
    }
    const { rows } = await query(
      `SELECT * FROM book_appointment($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        req.auth.clinicId,
        b.p_date || null,
        b.p_time || null,
        b.p_patient_id || null,
        b.p_doctor_id || null,
        b.p_name || null,
        b.p_phone || null,
        b.p_service || null,
        b.p_price ?? 0,
      ]
    );
    const r = rows[0] || {};
    return res.status(201).json(r);
  } catch (err) {
    // The RPC raises 'SLOT_UNAVAILABLE:<name>:<HH:MM>' for conflicts.
    if (typeof err?.message === 'string') {
      const m = err.message.match(/^SLOT_UNAVAILABLE:([^:]*):(\d{2}:\d{2})/);
      if (m) {
        const [, conflictName, conflictTime] = m;
        const body = req.body || {};
        const suggestedSlots = await computeSuggestedSlots(
          req.auth.clinicId, body, conflictTime || body.p_time
        );
        return res.status(409).json({
          error: 'Slot unavailable',
          details: { conflictName: conflictName || 'Unknown', conflictTime, suggestedSlots },
        });
      }
    }
    return next(err);
  }
});

async function computeSuggestedSlots(clinicId, body, conflictTime) {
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
    const { rows } = await query(
      `SELECT id FROM appointments
       WHERE clinic_id = $1 AND doctor_id = $2 AND appointment_date = $3
         AND appointment_time = $4 AND status = 'Booked'
       LIMIT 1`,
      [clinicId, body.p_doctor_id, body.p_date, `${candTime}:00`]
    );
    if (rows.length === 0) suggestions.push({ date: body.p_date, time: candTime });
  }
  return suggestions;
}

// PATCH /api/appointments/:id — update fields; reschedule runs a
// duration-aware overlap check against the real service duration.
router.patch('/:id', async (req, res, next) => {
  try {
    const b = req.body || {};
    if (b.p_status !== undefined) {
      const normalized = normalizeStatus(b.p_status);
      if (!normalized) {
        return res.status(400).json({ error: 'Invalid status. Expected Booked, Completed or Cancelled.' });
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
      if (val !== undefined) { values.push(val); updates.push(`${key} = $${values.length}`); }
    }
    // Status audit stamps for the patient timeline (never silently dropped).
    if (b.p_status === 'Completed') {
      values.push(new Date().toISOString());
      updates.push(`completed_at = COALESCE(completed_at, $${values.length})`);
    }
    if (b.p_status === 'Cancelled') {
      values.push(new Date().toISOString());
      updates.push(`canceled_at = COALESCE(canceled_at, $${values.length})`);
    }
    if (updates.length === 0) return res.json({ unchanged: true });

    // Reschedule: verify the target window is free for this doctor (excluding
    // self). Current-row values fill anything the caller didn't send, so a
    // time-only move can never skip the check.
    if (b.p_date !== undefined || b.p_time !== undefined || b.p_doctor_id !== undefined) {
      const { rows: cur } = await query(
        `SELECT clinic_id, doctor_id, appointment_date, appointment_time,
                service_requested, status
         FROM appointments WHERE id = $1 AND clinic_id = $2`,
        [req.params.id, req.auth.clinicId]
      );
      if (cur.length === 0) return res.status(404).json({ error: 'Appointment not found' });
      const row = cur[0];
      const effectiveDoctor = b.p_doctor_id ?? row.doctor_id;
      const effectiveDate = b.p_date ?? String(row.appointment_date).slice(0, 10);
      const effectiveTime = b.p_time ?? String(row.appointment_time).slice(0, 5);
      if (effectiveDoctor && effectiveDate && effectiveTime) {
        const clinic = await clinicScheduling(req.auth.clinicId);
        let duration = Number(b.p_duration);
        if (!Number.isFinite(duration) || duration <= 0) {
          duration = await serviceDurationMin(
            req.auth.clinicId, b.p_service ?? row.service_requested
          );
        }
        const tparts = String(effectiveTime).split(':').map(Number);
        const startMin = (tparts[0] || 0) * 60 + (tparts[1] || 0);
        const doctors = await schedulingDoctors(req.auth.clinicId);
        const doc = doctors.find((d) => d.id === effectiveDoctor);
        const check = await isSlotFree({
          clinicId: req.auth.clinicId,
          doctorId: effectiveDoctor,
          date: effectiveDate,
          startMin,
          duration,
          buffer: 0,
          excludeId: req.params.id,
          clinic,
          window: doc ? doctorWindow(doc, clinic) : undefined,
        });
        if (!check.free) {
          return res.status(409).json({
            error: 'Slot unavailable',
            details: { conflict: true, reason: check.reason },
          });
        }
      }
    }

    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE appointments SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    return res.json(rows[0] || {});
  } catch (err) {
    return next(err);
  }
});

// POST /api/appointments/:id/cancel
router.post('/:id/cancel', async (req, res, next) => {
  try {
    const { rows } = await query(
      `UPDATE appointments
        SET status = 'Cancelled',
            canceled_at = COALESCE(canceled_at, now())
        WHERE id = $1 AND clinic_id = $2
        RETURNING *`,
      [req.params.id, req.auth.clinicId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Appointment not found' });
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

export default router;