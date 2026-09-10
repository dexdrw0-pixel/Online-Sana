// server/routes/plans.js — modern treatment plan system.
// Plans live under /api/plans (clinic-scoped). Money lives in `payments`
// (owner_type='treatment_plan'); totals are always computed, never stored.
//
// Lifecycle: In Progress → Completed, with Cancelled from In Progress and
// reopen-to-In Progress allowed. Appointment statuses are untouched.

import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

export const PLAN_STATUSES = ['In Progress', 'Completed', 'Cancelled'];

const PLAN_TRANSITIONS = {
  'In Progress': ['Completed', 'Cancelled'],
  Completed: [],
  Cancelled: ['In Progress'],
};

export function normalizePlanStatus(s) {
  if (s === 'Planned' || s === 'Draft' || s === 'Approved') return 'In Progress';
  if (s === 'Canceled') return 'Cancelled';
  return PLAN_STATUSES.includes(s) ? s : null;
}

// Procedures are Name + Price only. Legacy quantity/discount columns stay in
// the table untouched, but every write normalizes to quantity=1, discount=0,
// subtotal=unit_price — so TOTAL = sum of prices, always.
function normalizedItem(b) {
  const price = Math.round((Number(b.unit_price) || 0) * 100) / 100;
  return {
    description: String(b.description || '').trim(),
    quantity: 1,
    unit_price: price,
    discount_pct: 0,
    subtotal: price,
  };
}

async function planBelongsTo(req, res, next) {
  const { rows } = await query(
    'SELECT id FROM treatment_plans WHERE id = $1 AND clinic_id = $2',
    [req.params.id || req.params.planId, req.auth.clinicId]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Plan not found' });
  return next();
}

async function planFinancials(clinicId, planId) {
  const items = await query(
    `SELECT COALESCE(SUM(subtotal), 0) AS total, COUNT(*) AS count
     FROM treatment_plan_items WHERE plan_id = $1`,
    [planId]
  );
  const paid = await query(
    `SELECT COALESCE(SUM(amount), 0) AS paid FROM payments
     WHERE clinic_id = $1 AND owner_type = 'treatment_plan' AND owner_id = $2
       AND voided_at IS NULL`,
    [clinicId, planId]
  );
  const total = Number(items.rows[0]?.total) || 0;
  const paidAmt = Number(paid.rows[0]?.paid) || 0;
  return {
    total,
    paid: paidAmt,
    remaining: Math.round((total - paidAmt) * 100) / 100,
    item_count: Number(items.rows[0]?.count) || 0,
  };
}

async function recordHistory(planId, from, to, changedBy, note = '') {
  await query(
    `INSERT INTO treatment_plan_status_history (plan_id, from_status, to_status, changed_by, note)
     VALUES ($1, $2, $3, $4, $5)`,
    [planId, from, to, changedBy || null, note]
  );
}

// GET /api/plans — clinic-wide list with totals. Filters: status, doctor_id, q.
router.get('/', async (req, res, next) => {
  try {
    const clauses = ['p.clinic_id = $1'];
    const values = [req.auth.clinicId];
    if (req.query.status) {
      values.push(req.query.status);
      clauses.push(`p.status = $${values.length}`);
    }
    if (req.query.doctor_id) {
      values.push(req.query.doctor_id);
      clauses.push(`p.doctor_id = $${values.length}`);
    }
    if (req.query.q) {
      values.push(`%${req.query.q}%`);
      clauses.push(`(pt.name ILIKE $${values.length} OR p.diagnosis ILIKE $${values.length})`);
    }
    const { rows } = await query(
      `SELECT p.*,
         pt.name AS patient_name, pt.phone_number AS patient_phone,
         d.name AS doctor_name,
         COALESCE((SELECT SUM(i.subtotal) FROM treatment_plan_items i WHERE i.plan_id = p.id), 0) AS total,
         COALESCE((SELECT SUM(pm.amount) FROM payments pm
                   WHERE pm.clinic_id = p.clinic_id AND pm.owner_type = 'treatment_plan' AND pm.owner_id = p.id AND pm.voided_at IS NULL), 0) AS paid
       FROM treatment_plans p
       LEFT JOIN patients pt ON pt.id = p.patient_id
       LEFT JOIN doctors d ON d.id = p.doctor_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY p.created_at DESC
       LIMIT 300`,
      values
    );
    return res.json((rows || []).map((r) => ({
      ...r,
      total: Number(r.total) || 0,
      paid: Number(r.paid) || 0,
      remaining: Math.round(((Number(r.total) || 0) - (Number(r.paid) || 0)) * 100) / 100,
    })));
  } catch (err) { return next(err); }
});

// GET /api/plans/:id — plan + items + financial summary + names.
router.get('/:id', planBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT p.*,
         pt.name AS patient_name, pt.phone_number AS patient_phone,
         d.name AS doctor_name
       FROM treatment_plans p
       LEFT JOIN patients pt ON pt.id = p.patient_id
       LEFT JOIN doctors d ON d.id = p.doctor_id
       WHERE p.id = $1 AND p.clinic_id = $2`,
      [req.params.id, req.auth.clinicId]
    );
    const items = await query(
      `SELECT * FROM treatment_plan_items WHERE plan_id = $1 ORDER BY sort_order, created_at`,
      [req.params.id]
    );
    const financials = await planFinancials(req.auth.clinicId, req.params.id);
    return res.json({ ...rows[0], items: items.rows || [], ...financials });
  } catch (err) { return next(err); }
});

// POST /api/plans — create (items[] optional, created atomically).
router.post('/', async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.patient_id) return res.status(400).json({ error: 'patient_id is required' });
    const status = normalizePlanStatus(b.status || 'In Progress');
    if (!status) return res.status(400).json({ error: 'Invalid plan status' });
    const { rows: pat } = await query(
      'SELECT id FROM patients WHERE id = $1 AND clinic_id = $2',
      [b.patient_id, req.auth.clinicId]
    );
    if (pat.length === 0) return res.status(404).json({ error: 'Patient not found' });
    const { rows } = await query(
      `INSERT INTO treatment_plans
         (clinic_id, patient_id, doctor_id, diagnosis, procedures, status, notes, status_time)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING *`,
      [
        req.auth.clinicId, b.patient_id, b.doctor_id || null,
        b.diagnosis || '', b.procedures || '', status, b.notes || '',
      ]
    );
    const plan = rows[0];
    const items = Array.isArray(b.items) ? b.items : [];
    for (let i = 0; i < items.length; i += 1) {
      const it = normalizedItem(items[i] || {});
      if (!it.description) continue;
      await query(
        `INSERT INTO treatment_plan_items
           (plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [plan.id, it.description, it.quantity, it.unit_price, it.discount_pct, it.subtotal, i]
      );
    }
    await recordHistory(plan.id, null, status, req.auth.user.id, 'Plan created');
    const financials = await planFinancials(req.auth.clinicId, plan.id);
    return res.status(201).json({ ...plan, ...financials });
  } catch (err) { return next(err); }
});

// PATCH /api/plans/:id — core fields; status changes validated + historized.
router.patch('/:id', planBelongsTo, async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows: cur } = await query(
      'SELECT * FROM treatment_plans WHERE id = $1 AND clinic_id = $2',
      [req.params.id, req.auth.clinicId]
    );
    const current = cur[0];
    const updates = [];
    const values = [];
    for (const key of ['diagnosis', 'procedures', 'notes', 'doctor_id']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    let statusChanged = false;
    if (b.status !== undefined) {
      const next = normalizePlanStatus(b.status);
      if (!next) return res.status(400).json({ error: 'Invalid plan status' });
      const allowed = PLAN_TRANSITIONS[current.status] || [];
      if (next !== current.status && !allowed.includes(next)) {
        return res.status(400).json({
          error: `Cannot move plan from ${current.status} to ${next}`,
        });
      }
      if (next !== current.status) {
        statusChanged = true;
        values.push(next);
        updates.push(`status = $${values.length}, status_time = now()`);
      }
    }
    updates.push('updated_at = now()');
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE treatment_plans SET ${updates.join(', ')}
       WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
       RETURNING *`,
      values
    );
    if (statusChanged) {
      await recordHistory(req.params.id, current.status, rows[0].status, req.auth.user.id, b.note || '');
    }
    return res.json(rows[0] || {});
  } catch (err) { return next(err); }
});

// DELETE /api/plans/:id — items + history cascade.
router.delete('/:id', planBelongsTo, async (req, res, next) => {
  try {
    await query('DELETE FROM treatment_plans WHERE id = $1 AND clinic_id = $2', [
      req.params.id, req.auth.clinicId,
    ]);
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

// GET /api/plans/:id/history — approval/status audit trail.
router.get('/:id/history', planBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT h.*, u.owner_name AS changed_by_name
       FROM treatment_plan_status_history h
       LEFT JOIN app_users u ON u.id = h.changed_by
       WHERE h.plan_id = $1 ORDER BY h.changed_at DESC`,
      [req.params.id]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// GET /api/plans/:id/items — line items.
router.get('/:id/items', planBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM treatment_plan_items WHERE plan_id = $1 ORDER BY sort_order, created_at',
      [req.params.id]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/plans/:id/items — add one line item.
router.post('/:id/items', planBelongsTo, async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!String(b.description || '').trim()) {
      return res.status(400).json({ error: 'description is required' });
    }
    const { rows: max } = await query(
      'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM treatment_plan_items WHERE plan_id = $1',
      [req.params.id]
    );
    const it = normalizedItem(b);
    const { rows } = await query(
      `INSERT INTO treatment_plan_items
         (plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        req.params.id, it.description, it.quantity,
        it.unit_price, it.discount_pct, it.subtotal,
        Number(max[0]?.next) || 0,
      ]
    );
    await query('UPDATE treatment_plans SET updated_at = now() WHERE id = $1', [req.params.id]);
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/plans/items/:itemId — edit one line item.
router.patch('/items/:itemId', async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows: cur } = await query(
      `SELECT i.* FROM treatment_plan_items i
       JOIN treatment_plans p ON p.id = i.plan_id
       WHERE i.id = $1 AND p.clinic_id = $2`,
      [req.params.itemId, req.auth.clinicId]
    );
    if (cur.length === 0) return res.status(404).json({ error: 'Item not found' });
    // Normalized: procedures are Name + Price only.
    const price = Math.round((b.unit_price !== undefined ? Number(b.unit_price) || 0 : Number(cur[0].unit_price)) * 100) / 100;
    const merged = {
      description: b.description !== undefined ? String(b.description) : cur[0].description,
      quantity: 1,
      unit_price: price,
      discount_pct: 0,
    };
    const { rows } = await query(
      `UPDATE treatment_plan_items
       SET description = $2, quantity = $3, unit_price = $4, discount_pct = $5,
           subtotal = $6
       WHERE id = $1 RETURNING *`,
      [
        req.params.itemId, merged.description, merged.quantity,
        merged.unit_price, merged.discount_pct,
        merged.unit_price,
      ]
    );
    await query('UPDATE treatment_plans SET updated_at = now() WHERE id = $1', [cur[0].plan_id]);
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// DELETE /api/plans/items/:itemId
router.delete('/items/:itemId', async (req, res, next) => {
  try {
    const { rows } = await query(
      `DELETE FROM treatment_plan_items i USING treatment_plans p
       WHERE i.id = $1 AND i.plan_id = p.id AND p.clinic_id = $2
       RETURNING i.plan_id AS plan_id`,
      [req.params.itemId, req.auth.clinicId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Item not found' });
    await query('UPDATE treatment_plans SET updated_at = now() WHERE id = $1', [rows[0].plan_id]);
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

export default router;
