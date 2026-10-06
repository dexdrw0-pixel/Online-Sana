// server/api/payments.js — single source of truth for money movement.
// Port of server/routes/payments.js. amount is stored as INTEGER cents in
// SQLite; the write-through that keeps appointments.amount_paid accurate is
// preserved exactly. Money and timestamps are normalized at the boundary.

import { get, all, run, uuid, nowIso, toCents, normalizeMoneyRows } from '../../db/index.js';
import { ok, badRequest, notFound, HttpError } from './util.js';

const PAYMENT_METHODS = ['cash', 'card', 'transfer'];
const PAYMENT_OWNERS = ['appointment', 'treatment_plan'];

function appointmentPaidTotal(db, clinicId, appointmentId) {
  const row = get(
    db,
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
      WHERE clinic_id = ? AND owner_type = 'appointment' AND owner_id = ?
        AND voided_at IS NULL`,
    [clinicId, appointmentId]
  );
  return Number(row?.total) || 0;
}

function ownerPaidCents(db, clinicId, ownerType, ownerId) {
  const row = get(
    db,
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
      WHERE clinic_id = ? AND owner_type = ? AND owner_id = ? AND voided_at IS NULL`,
    [clinicId, ownerType, ownerId]
  );
  return Number(row?.total) || 0;
}

/** Ceiling a payment may not push the owner beyond: appointment.price or plan total. */
function ownerBalanceCents(db, clinicId, ownerType, ownerId) {
  if (ownerType === 'appointment') {
    const a = get(db, 'SELECT price FROM appointments WHERE id = ? AND clinic_id = ?', [ownerId, clinicId]);
    return a ? Number(a.price) || 0 : 0;
  }
  const p = get(db, 'SELECT COALESCE(SUM(subtotal), 0) AS total FROM treatment_plan_items WHERE plan_id = ?', [ownerId]);
  return Number(p?.total) || 0;
}

/** Reject money that is not at least one cent (positive sub-cent rounds to 0). */
function parsePositiveCents(amount) {
  const cents = toCents(amount);
  if (cents < 1) throw badRequest('amount is too small (minimum 0.01)');
  return cents;
}

function syncAppointmentPaid(db, clinicId, appointmentId) {
  const total = appointmentPaidTotal(db, clinicId, appointmentId);
  run(db, 'UPDATE appointments SET amount_paid = ? WHERE id = ? AND clinic_id = ?',
    [total, appointmentId, clinicId]);
  return total;
}

function resolvePatient(db, clinicId, ownerType, ownerId, appointmentId) {
  if (appointmentId) {
    const a = get(db, 'SELECT patient_id FROM appointments WHERE id = ? AND clinic_id = ?',
      [appointmentId, clinicId]);
    if (a?.patient_id) return a.patient_id;
  }
  if (ownerType === 'appointment') {
    const a = get(db, 'SELECT patient_id FROM appointments WHERE id = ? AND clinic_id = ?',
      [ownerId, clinicId]);
    if (!a) return { missing: true };
    return a.patient_id;
  }
  const p = get(db, 'SELECT patient_id FROM treatment_plans WHERE id = ? AND clinic_id = ?',
    [ownerId, clinicId]);
  if (!p) return { missing: true };
  return p.patient_id;
}

/** GET /payments?owner_type=&owner_id= | ?patient_id= — active payments only. */
function listPayments(db, req) {
  const clauses = ['p.clinic_id = ?', 'p.voided_at IS NULL'];
  const values = [req.auth.clinicId];
  if (req.query.owner_type && req.query.owner_id) {
    values.push(req.query.owner_type, req.query.owner_id);
    clauses.push('p.owner_type = ? AND p.owner_id = ?');
  }
  if (req.query.patient_id) {
    values.push(req.query.patient_id);
    clauses.push('p.patient_id = ?');
  }
  const rows = all(
    db,
    `SELECT p.*, u.owner_name AS created_by_name
       FROM payments p
       LEFT JOIN app_users u ON u.id = p.created_by
      WHERE ${clauses.join(' AND ')}
      ORDER BY p.paid_at DESC, p.created_at DESC`,
    values
  );
  normalizeMoneyRows(rows);
  return ok(rows || []);
}

/** POST /payments — record one received payment. */
function createPayment(db, req) {
  const b = req.body || {};
  if (!PAYMENT_OWNERS.includes(b.owner_type)) {
    throw badRequest('owner_type must be appointment or treatment_plan');
  }
  if (!b.owner_id) throw badRequest('owner_id is required');
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw badRequest('amount must be a positive number');
  }
  const method = PAYMENT_METHODS.includes(b.method) ? b.method : 'cash';
  const patientId = resolvePatient(db, req.auth.clinicId, b.owner_type, b.owner_id, b.appointment_id || null);
  if (patientId && patientId.missing) throw notFound('Owner record not found');

  const cents = parsePositiveCents(amount);
  const paidCents = ownerPaidCents(db, req.auth.clinicId, b.owner_type, b.owner_id);
  const maxCents = ownerBalanceCents(db, req.auth.clinicId, b.owner_type, b.owner_id);
  if (paidCents + cents > maxCents) {
    throw badRequest('Payment exceeds the outstanding balance');
  }

  const row = get(
    db,
    `INSERT INTO payments (id, clinic_id, patient_id, owner_type, owner_id,
        appointment_id, amount, method, note, paid_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [
      uuid(), req.auth.clinicId, patientId || null, b.owner_type, b.owner_id,
      b.appointment_id || null, cents, method, b.note || '',
      b.paid_at || nowIso(), req.auth.user.id,
    ]
  );
  if (b.owner_type === 'appointment') {
    syncAppointmentPaid(db, req.auth.clinicId, b.owner_id);
  }
  return ok(normalizeMoneyRows([row])[0], 201);
}

/** PATCH /payments/:id — edit amount/method/note/date. */
function patchPayment(db, req) {
  const b = req.body || {};
  const cur = get(db, 'SELECT * FROM payments WHERE id = ? AND clinic_id = ?',
    [req.params.id, req.auth.clinicId]);
  if (!cur) throw notFound('Payment not found');
  const updates = [];
  const values = [];
  if (b.amount !== undefined) {
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw badRequest('amount must be a positive number');
    }
    const cents = parsePositiveCents(amount);
    const paidCents = ownerPaidCents(db, req.auth.clinicId, cur.owner_type, cur.owner_id);
    const maxCents = ownerBalanceCents(db, req.auth.clinicId, cur.owner_type, cur.owner_id);
    if ((paidCents - (Number(cur.amount) || 0)) + cents > maxCents) {
      throw badRequest('Payment exceeds the outstanding balance');
    }
    values.push(cents);
    updates.push('amount = ?');
  }
  if (b.method !== undefined) {
    if (!PAYMENT_METHODS.includes(b.method)) throw badRequest('Invalid payment method');
    values.push(b.method);
    updates.push('method = ?');
  }
  if (b.note !== undefined) {
    values.push(String(b.note));
    updates.push('note = ?');
  }
  if (b.paid_at !== undefined) {
    values.push(b.paid_at || nowIso());
    updates.push('paid_at = ?');
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.id, req.auth.clinicId);
  const row = get(
    db,
    `UPDATE payments SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`,
    values
  );
  if (row.owner_type === 'appointment') {
    syncAppointmentPaid(db, req.auth.clinicId, row.owner_id);
  }
  return ok(normalizeMoneyRows([row])[0]);
}

/** DELETE /payments/:id — soft-void one payment (kept for audit). */
function voidPayment(db, req) {
  const cur = get(db, 'SELECT * FROM payments WHERE id = ? AND clinic_id = ?',
    [req.params.id, req.auth.clinicId]);
  if (!cur) throw notFound('Payment not found');
  const row = get(
    db,
    'UPDATE payments SET voided_at = COALESCE(voided_at, ?) WHERE id = ? AND clinic_id = ? RETURNING *',
    [nowIso(), req.params.id, req.auth.clinicId]
  );
  if (row.owner_type === 'appointment') {
    syncAppointmentPaid(db, req.auth.clinicId, row.owner_id);
  }
  return ok({ success: true });
}

export default (db) => [
  { method: 'GET', path: '/payments', handler: (req) => listPayments(db, req) },
  { method: 'POST', path: '/payments', handler: (req) => createPayment(db, req) },
  { method: 'PATCH', path: '/payments/:id', handler: (req) => patchPayment(db, req) },
  { method: 'DELETE', path: '/payments/:id', handler: (req) => voidPayment(db, req) },
];