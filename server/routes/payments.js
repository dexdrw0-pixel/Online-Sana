// server/routes/payments.js
// Single source of truth for money movement. Each row is one received payment
// against exactly one owner (an appointment or a treatment plan); partial
// payments are multiple rows. Balances are always derived, never stored twice.
//
// For appointments the legacy `price`/`amount_paid` columns are kept in sync
// (write-through) so every existing screen keeps working unchanged.

import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

export const PAYMENT_METHODS = ['cash', 'card', 'transfer'];
export const PAYMENT_OWNERS = ['appointment', 'treatment_plan'];

async function appointmentPaidTotal(clinicId, appointmentId) {
  // Only non-voided payments count. Ever.
  const { rows } = await query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
     WHERE clinic_id = $1 AND owner_type = 'appointment' AND owner_id = $2
       AND voided_at IS NULL`,
    [clinicId, appointmentId]
  );
  return Number(rows[0]?.total) || 0;
}

async function syncAppointmentPaid(clinicId, appointmentId) {
  const total = await appointmentPaidTotal(clinicId, appointmentId);
  await query(
    'UPDATE appointments SET amount_paid = $3 WHERE id = $1 AND clinic_id = $2',
    [appointmentId, clinicId, total]
  );
  return total;
}

async function resolvePatient(clinicId, ownerType, ownerId, appointmentId) {
  if (appointmentId) {
    const { rows } = await query(
      'SELECT patient_id FROM appointments WHERE id = $1 AND clinic_id = $2',
      [appointmentId, clinicId]
    );
    if (rows[0]?.patient_id) return rows[0].patient_id;
  }
  if (ownerType === 'appointment') {
    const { rows } = await query(
      'SELECT patient_id FROM appointments WHERE id = $1 AND clinic_id = $2',
      [ownerId, clinicId]
    );
    if (rows.length === 0) return { missing: true };
    return rows[0].patient_id;
  }
  const { rows } = await query(
    'SELECT patient_id FROM treatment_plans WHERE id = $1 AND clinic_id = $2',
    [ownerId, clinicId]
  );
  if (rows.length === 0) return { missing: true };
  return rows[0].patient_id;
}

// GET /api/payments?owner_type=&owner_id= — payment history for one owner.
// GET /api/payments?patient_id= — every payment of one patient, newest first.
// Voided rows are INCLUDED (audit trail); callers must exclude them from sums.
router.get('/', async (req, res, next) => {
  try {
    const clauses = ['p.clinic_id = $1'];
    const values = [req.auth.clinicId];
    if (req.query.owner_type && req.query.owner_id) {
      values.push(req.query.owner_type, req.query.owner_id);
      clauses.push(`p.owner_type = $${values.length - 1} AND p.owner_id = $${values.length}`);
    }
    if (req.query.patient_id) {
      values.push(req.query.patient_id);
      clauses.push(`p.patient_id = $${values.length}`);
    }
    const { rows } = await query(
      `SELECT p.*, u.owner_name AS created_by_name
       FROM payments p
       LEFT JOIN app_users u ON u.id = p.created_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY p.paid_at DESC, p.created_at DESC`,
      values
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/payments — record one received payment.
router.post('/', async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!PAYMENT_OWNERS.includes(b.owner_type)) {
      return res.status(400).json({ error: 'owner_type must be appointment or treatment_plan' });
    }
    if (!b.owner_id) return res.status(400).json({ error: 'owner_id is required' });
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number' });
    }
    const method = PAYMENT_METHODS.includes(b.method) ? b.method : 'cash';
    const patientId = await resolvePatient(
      req.auth.clinicId, b.owner_type, b.owner_id, b.appointment_id || null
    );
    if (patientId && patientId.missing) {
      return res.status(404).json({ error: 'Owner record not found' });
    }
    const { rows } = await query(
      `INSERT INTO payments (clinic_id, patient_id, owner_type, owner_id,
          appointment_id, amount, method, note, paid_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, now()), $10)
       RETURNING *`,
      [
        req.auth.clinicId, patientId || null, b.owner_type, b.owner_id,
        b.appointment_id || null, amount, method, b.note || '',
        b.paid_at || null, req.auth.user.id,
      ]
    );
    // Write-through: appointment-level totals stay accurate for legacy screens.
    if (b.owner_type === 'appointment') {
      await syncAppointmentPaid(req.auth.clinicId, b.owner_id);
    }
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/payments/:id — edit amount/method/note/date of one payment.
// The ledger stays the single source of truth: appointment-level totals are
// re-synced, and plan totals are always derived, so edits can never drift.
router.patch('/:id', async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows: cur } = await query(
      'SELECT * FROM payments WHERE id = $1 AND clinic_id = $2',
      [req.params.id, req.auth.clinicId]
    );
    if (cur.length === 0) return res.status(404).json({ error: 'Payment not found' });
    const updates = [];
    const values = [];
    if (b.amount !== undefined) {
      const amount = Number(b.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: 'amount must be a positive number' });
      }
      values.push(amount);
      updates.push(`amount = $${values.length}`);
    }
    if (b.method !== undefined) {
      if (!PAYMENT_METHODS.includes(b.method)) {
        return res.status(400).json({ error: 'Invalid payment method' });
      }
      values.push(b.method);
      updates.push(`method = $${values.length}`);
    }
    if (b.note !== undefined) {
      values.push(String(b.note));
      updates.push(`note = $${values.length}`);
    }
    if (b.paid_at !== undefined) {
      values.push(b.paid_at || null);
      updates.push(`paid_at = COALESCE($${values.length}, now())`);
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE payments SET ${updates.join(', ')}
       WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
       RETURNING *`,
      values
    );
    if (rows[0].owner_type === 'appointment') {
      await syncAppointmentPaid(req.auth.clinicId, rows[0].owner_id);
    }
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// DELETE /api/payments/:id — soft-void one payment (e.g. entry mistake).
// The row is KEPT with voided_at set (audit trail); voided rows never count
// toward totals. Idempotent: voiding twice succeeds silently.
router.delete('/:id', async (req, res, next) => {
  try {
    const { rows } = await query(
      `UPDATE payments SET voided_at = COALESCE(voided_at, now())
       WHERE id = $1 AND clinic_id = $2
       RETURNING *`,
      [req.params.id, req.auth.clinicId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Payment not found' });
    if (rows[0].owner_type === 'appointment') {
      await syncAppointmentPaid(req.auth.clinicId, rows[0].owner_id);
    }
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

export default router;
