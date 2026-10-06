// server/api/plans.js — modern treatment plan system.
// Port of server/routes/plans.js. Money (unit_price/subtotal) is INTEGER cents
// in SQLite; totals are computed in cents and converted back to dinars at the
// boundary so every payload keeps the old numeric shape.

import { get, all, run, uuid, nowIso, toCents, fromCents, foldForSearch, normalizeMoneyRows } from '../../db/index.js';
import { ok, badRequest, notFound } from './util.js';

const PLAN_STATUSES = ['In Progress', 'Completed', 'Cancelled'];

const PLAN_TRANSITIONS = {
  'In Progress': ['Completed', 'Cancelled'],
  Completed: [],
  Cancelled: ['In Progress'],
};

function normalizePlanStatus(s) {
  if (s === 'Planned' || s === 'Draft' || s === 'Approved') return 'In Progress';
  if (s === 'Canceled') return 'Cancelled';
  return PLAN_STATUSES.includes(s) ? s : null;
}

// Procedures are Name + Price only (legacy quantity/discount columns are left
// untouched but normalized to quantity=1, discount=0, subtotal=unit_price).
function normalizedItem(b) {
  const price = toCents(Number(b.unit_price) || 0);
  return {
    description: String(b.description || '').trim(),
    quantity: 1,
    unit_price: price,
    discount_pct: 0,
    subtotal: price,
  };
}

function planBelongsTo(db, planId, clinicId) {
  if (!get(db, 'SELECT id FROM treatment_plans WHERE id = ? AND clinic_id = ?', planId, clinicId)) {
    throw notFound('Plan not found');
  }
}

function planFinancials(db, clinicId, planId) {
  const items = get(
    db,
    'SELECT COALESCE(SUM(subtotal), 0) AS total, COUNT(*) AS count FROM treatment_plan_items WHERE plan_id = ?',
    planId
  );
  const paid = get(
    db,
    `SELECT COALESCE(SUM(amount), 0) AS paid FROM payments
      WHERE clinic_id = ? AND owner_type = 'treatment_plan' AND owner_id = ?
        AND voided_at IS NULL`,
    [clinicId, planId]
  );
  const totalCents = Number(items?.total) || 0;
  const paidCents = Number(paid?.paid) || 0;
  return {
    total: fromCents(totalCents),
    paid: fromCents(paidCents),
    remaining: fromCents(totalCents - paidCents),
    item_count: Number(items?.count) || 0,
  };
}

function recordHistory(db, planId, from, to, changedBy, note = '') {
  run(db,
    'INSERT INTO treatment_plan_status_history (id, plan_id, from_status, to_status, changed_by, note) VALUES (?, ?, ?, ?, ?, ?)',
    [uuid(), planId, from, to, changedBy || null, note]
  );
}

/** GET /plans — clinic-wide list with totals. Filters: status, doctor_id, q. */
function listPlans(db, req) {
  const clauses = ['p.clinic_id = ?'];
  const values = [req.auth.clinicId];
  if (req.query.status) {
    values.push(req.query.status);
    clauses.push('p.status = ?');
  }
  if (req.query.doctor_id) {
    values.push(req.query.doctor_id);
    clauses.push('p.doctor_id = ?');
  }
  if (req.query.q) {
    const q = req.query.q;
    const like = `%${q}%`;
    const folded = `%${foldForSearch(q)}%`;
    values.push(folded, like);
    clauses.push('(pt.name_search LIKE ? OR p.diagnosis LIKE ?)');
  }
  const rows = all(
    db,
    `SELECT p.*,
       pt.name AS patient_name, pt.phone_number AS patient_phone,
       d.name AS doctor_name,
       COALESCE((SELECT SUM(i.subtotal) FROM treatment_plan_items i WHERE i.plan_id = p.id), 0) AS total_cents,
       COALESCE((SELECT SUM(pm.amount) FROM payments pm
                 WHERE pm.clinic_id = p.clinic_id AND pm.owner_type = 'treatment_plan' AND pm.owner_id = p.id AND pm.voided_at IS NULL), 0) AS paid_cents
      FROM treatment_plans p
      LEFT JOIN patients pt ON pt.id = p.patient_id
      LEFT JOIN doctors d ON d.id = p.doctor_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY p.created_at DESC
      LIMIT 300`,
    values
  );
  return ok((rows || []).map((r) => {
    const totalCents = Number(r.total_cents) || 0;
    const paidCents = Number(r.paid_cents) || 0;
    const total = fromCents(totalCents);
    const paid = fromCents(paidCents);
    delete r.total_cents;
    delete r.paid_cents;
    return {
      ...r,
      total,
      paid,
      remaining: fromCents(totalCents - paidCents),
    };
  }));
}

/** GET /plans/:id — plan + items + financial summary + names. */
function getPlan(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  const plan = get(
    db,
    `SELECT p.*,
       pt.name AS patient_name, pt.phone_number AS patient_phone,
       d.name AS doctor_name
      FROM treatment_plans p
      LEFT JOIN patients pt ON pt.id = p.patient_id
      LEFT JOIN doctors d ON d.id = p.doctor_id
      WHERE p.id = ? AND p.clinic_id = ?`,
    [req.params.id, req.auth.clinicId]
  );
  const items = all(db, 'SELECT * FROM treatment_plan_items WHERE plan_id = ? ORDER BY sort_order, created_at', req.params.id);
  normalizeMoneyRows(items);
  const financials = planFinancials(db, req.auth.clinicId, req.params.id);
  return ok({ ...plan, items: items || [], ...financials });
}

/** POST /plans — create (items[] optional, created atomically). */
function createPlan(db, req) {
  const b = req.body || {};
  if (!b.patient_id) throw badRequest('patient_id is required');
  const status = normalizePlanStatus(b.status || 'In Progress');
  if (!status) throw badRequest('Invalid plan status');
  if (!get(db, 'SELECT id FROM patients WHERE id = ? AND clinic_id = ?', b.patient_id, req.auth.clinicId)) {
    throw notFound('Patient not found');
  }
  const tx = db.transaction(() => {
    const planId = uuid();
    run(db,
      `INSERT INTO treatment_plans
         (id, clinic_id, patient_id, doctor_id, diagnosis, procedures, status, notes, status_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [planId, req.auth.clinicId, b.patient_id, b.doctor_id || null,
        b.diagnosis || '', b.procedures || '', status, b.notes || '', nowIso()]
    );
    const items = Array.isArray(b.items) ? b.items : [];
    for (let i = 0; i < items.length; i += 1) {
      const it = normalizedItem(items[i] || {});
      if (!it.description) continue;
      run(db,
        `INSERT INTO treatment_plan_items
           (id, plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), planId, it.description, it.quantity, it.unit_price, it.discount_pct, it.subtotal, i]
      );
    }
    recordHistory(db, planId, null, status, req.auth.user.id, 'Plan created');
    return planId;
  });
  const planId = tx();
  const plan = get(db, 'SELECT * FROM treatment_plans WHERE id = ?', planId);
  const financials = planFinancials(db, req.auth.clinicId, planId);
  return ok({ ...plan, ...financials }, 201);
}

/** PATCH /plans/:id — core fields; status changes validated + historized. */
function patchPlan(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  const b = req.body || {};
  const current = get(db, 'SELECT * FROM treatment_plans WHERE id = ? AND clinic_id = ?',
    [req.params.id, req.auth.clinicId]);
  const updates = [];
  const values = [];
  for (const key of ['diagnosis', 'procedures', 'notes', 'doctor_id']) {
    if (b[key] !== undefined) {
      values.push(b[key]);
      updates.push(`${key} = ?`);
    }
  }
  let statusChanged = false;
  if (b.status !== undefined) {
    const next = normalizePlanStatus(b.status);
    if (!next) throw badRequest('Invalid plan status');
    const allowed = PLAN_TRANSITIONS[current.status] || [];
    if (next !== current.status && !allowed.includes(next)) {
      throw badRequest(`Cannot move plan from ${current.status} to ${next}`);
    }
    if (next !== current.status) {
      statusChanged = true;
      values.push(next);
      updates.push(`status = ?, status_time = ?`);
      values.push(nowIso());
    }
  }
  updates.push('updated_at = ?');
  values.push(nowIso());
  values.push(req.params.id, req.auth.clinicId);
  const row = get(db, `UPDATE treatment_plans SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`, values);
  if (!row) throw notFound('Plan not found');
  if (statusChanged) {
    recordHistory(db, req.params.id, current.status, row.status, req.auth.user.id, b.note || '');
  }
  return ok(row || {});
}

/** DELETE /plans/:id — items + history cascade. */
function deletePlan(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  run(db, 'DELETE FROM treatment_plans WHERE id = ? AND clinic_id = ?', req.params.id, req.auth.clinicId);
  return ok({ success: true });
}

/** GET /plans/:id/history — approval/status audit trail. */
function planHistory(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  const rows = all(
    db,
    `SELECT h.*, u.owner_name AS changed_by_name
       FROM treatment_plan_status_history h
       LEFT JOIN app_users u ON u.id = h.changed_by
      WHERE h.plan_id = ? ORDER BY h.changed_at DESC`,
    req.params.id
  );
  return ok(rows || []);
}

/** GET /plans/:id/items — line items (money normalized to dinars). */
function planItems(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  const rows = all(db, 'SELECT * FROM treatment_plan_items WHERE plan_id = ? ORDER BY sort_order, created_at', req.params.id);
  normalizeMoneyRows(rows);
  return ok(rows || []);
}

/** POST /plans/:id/items — add one line item. */
function addPlanItem(db, req) {
  planBelongsTo(db, req.params.id, req.auth.clinicId);
  const b = req.body || {};
  if (!String(b.description || '').trim()) throw badRequest('description is required');
  const max = get(db, 'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM treatment_plan_items WHERE plan_id = ?', req.params.id);
  const it = normalizedItem(b);
  const row = get(
    db,
    `INSERT INTO treatment_plan_items
       (id, plan_id, description, quantity, unit_price, discount_pct, subtotal, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [uuid(), req.params.id, it.description, it.quantity,
      it.unit_price, it.discount_pct, it.subtotal,
      Number(max?.next) || 0]
  );
  run(db, 'UPDATE treatment_plans SET updated_at = ? WHERE id = ?', [nowIso(), req.params.id]);
  return ok(normalizeMoneyRows([row])[0], 201);
}

/** PATCH /plans/items/:itemId — edit one line item. */
function patchPlanItem(db, req) {
  const b = req.body || {};
  const cur = get(
    db,
    `SELECT i.* FROM treatment_plan_items i
      JOIN treatment_plans p ON p.id = i.plan_id
     WHERE i.id = ? AND p.clinic_id = ?`,
    [req.params.itemId, req.auth.clinicId]
  );
  if (!cur) throw notFound('Item not found');
  const price = toCents(b.unit_price !== undefined ? Number(b.unit_price) || 0 : fromCents(Number(cur.unit_price) || 0));
  const merged = {
    description: b.description !== undefined ? String(b.description) : cur.description,
    quantity: 1,
    unit_price: price,
    discount_pct: 0,
  };
  const row = get(
    db,
    `UPDATE treatment_plan_items
      SET description = ?, quantity = ?, unit_price = ?, discount_pct = ?, subtotal = ?
     WHERE id = ? RETURNING *`,
    [merged.description, merged.quantity, merged.unit_price, merged.discount_pct, merged.unit_price, req.params.itemId]
  );
  run(db, 'UPDATE treatment_plans SET updated_at = ? WHERE id = ?', [nowIso(), cur.plan_id]);
  return ok(normalizeMoneyRows([row])[0]);
}

/** DELETE /plans/items/:itemId */
function deletePlanItem(db, req) {
  const cur = get(
    db,
    `SELECT i.id, i.plan_id FROM treatment_plan_items i
      INNER JOIN treatment_plans p ON p.id = i.plan_id
      WHERE i.id = ? AND p.clinic_id = ?`,
    [req.params.itemId, req.auth.clinicId]
  );
  if (!cur) throw notFound('Item not found');
  const res = run(db, 'DELETE FROM treatment_plan_items WHERE id = ? AND plan_id = ?', [cur.id, cur.plan_id]);
  if (res.changes === 0) throw notFound('Item not found');
  run(db, 'UPDATE treatment_plans SET updated_at = ? WHERE id = ?', [nowIso(), cur.plan_id]);
  return ok({ success: true });
}

export default (db) => [
  { method: 'GET', path: '/plans', handler: (req) => listPlans(db, req) },
  { method: 'POST', path: '/plans', handler: (req) => createPlan(db, req) },
  { method: 'GET', path: '/plans/:id', handler: (req) => getPlan(db, req) },
  { method: 'PATCH', path: '/plans/:id', handler: (req) => patchPlan(db, req) },
  { method: 'DELETE', path: '/plans/:id', handler: (req) => deletePlan(db, req) },
  { method: 'GET', path: '/plans/:id/history', handler: (req) => planHistory(db, req) },
  { method: 'GET', path: '/plans/:id/items', handler: (req) => planItems(db, req) },
  { method: 'POST', path: '/plans/:id/items', handler: (req) => addPlanItem(db, req) },
  { method: 'PATCH', path: '/plans/items/:itemId', handler: (req) => patchPlanItem(db, req) },
  { method: 'DELETE', path: '/plans/items/:itemId', handler: (req) => deletePlanItem(db, req) },
];