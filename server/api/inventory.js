// server/api/inventory.js — items + transactions. Port of
// server/routes/inventory.js. unit_cost is INTEGER cents; quantity columns are
// REAL. The trg_apply_inventory_transaction trigger adjusts quantity_on_hand.

import { get, all, run, uuid, toCents, normalizeMoneyRows } from '../../db/index.js';
import { ok, badRequest, notFound } from './util.js';

const VALID_CHANGE_TYPES = ['restock', 'usage', 'adjustment', 'waste'];

/** GET /inventory/items */
function listItems(db, req) {
  const rows = all(db, 'SELECT * FROM inventory_items WHERE clinic_id = ? ORDER BY name', req.auth.clinicId);
  normalizeMoneyRows(rows, ['unit_cost']);
  return ok(rows || []);
}

/** POST /inventory/items */
function createItem(db, req) {
  const b = req.body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) throw badRequest('Name is required');
  const row = get(
    db,
    `INSERT INTO inventory_items (id, clinic_id, name, category, unit, quantity_on_hand, reorder_threshold, unit_cost, supplier, expiry_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [
      uuid(), req.auth.clinicId, name,
      b.category?.trim() || null,
      b.unit?.trim() || 'unit',
      Number(b.quantity_on_hand) || 0,
      Number(b.reorder_threshold) || 0,
      b.unit_cost === undefined || b.unit_cost === null ? null : toCents(Number(b.unit_cost)),
      b.supplier?.trim() || null,
      b.expiry_date || null,
    ]
  );
  return ok(normalizeMoneyRows([row], ['unit_cost'])[0], 201);
}

/** PATCH /inventory/items/:id */
function patchItem(db, req) {
  const b = req.body || {};
  const updates = [];
  const values = [];
  for (const key of ['name', 'category', 'unit', 'reorder_threshold', 'unit_cost', 'supplier', 'expiry_date']) {
    if (b[key] !== undefined) {
      values.push(key === 'unit_cost' ? toCents(Number(b[key])) : b[key]);
      updates.push(`${key} = ?`);
    }
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.id, req.auth.clinicId);
  const row = get(db, `UPDATE inventory_items SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`, values);
  if (!row) throw notFound('Item not found');
  return ok(normalizeMoneyRows([row], ['unit_cost'])[0]);
}

/** POST /inventory/transactions */
function createTransaction(db, req) {
  const b = req.body || {};
  const itemId = b.item_id;
  if (!itemId) throw badRequest('item_id is required');
  const changeType = String(b.change_type || '').toLowerCase();
  if (!VALID_CHANGE_TYPES.includes(changeType)) {
    throw badRequest(`Invalid change_type "${changeType}". Use ${VALID_CHANGE_TYPES.join(', ')}.`);
  }
  const quantityChange = Number(b.quantity_change);
  if (!Number.isFinite(quantityChange) || quantityChange === 0) {
    throw badRequest('quantity_change must be a non-zero number');
  }
  const item = get(db, 'SELECT id, name, quantity_on_hand FROM inventory_items WHERE id = ? AND clinic_id = ?',
    [itemId, req.auth.clinicId]);
  if (!item) throw notFound('Item not found');

  if (changeType === 'restock' && quantityChange <= 0) {
    throw badRequest('restock requires a positive quantity_change');
  }
  if ((changeType === 'usage' || changeType === 'waste') && quantityChange >= 0) {
    throw badRequest('usage/waste requires a negative quantity_change');
  }
  if ((changeType === 'usage' || changeType === 'waste') && Math.abs(quantityChange) > item.quantity_on_hand) {
    throw badRequest(`Insufficient stock for "${item.name}": only ${item.quantity_on_hand} in stock`);
  }

  // trg_apply_inventory_transaction updates inventory_items.quantity_on_hand.
  const row = get(
    db,
    `INSERT INTO inventory_transactions (id, clinic_id, item_id, change_type, quantity_change, note)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    [uuid(), req.auth.clinicId, itemId, changeType, quantityChange, b.note?.trim() || null]
  );
  return ok(row, 201);
}

/** GET /inventory/transactions?itemId= */
function listTransactions(db, req) {
  const itemId = req.query.itemId || null;
  const values = [req.auth.clinicId];
  let filter = 'WHERE t.clinic_id = ?';
  if (itemId) {
    values.push(itemId);
    filter += ' AND t.item_id = ?';
  }
  const rows = all(
    db,
    `SELECT t.*, i.name AS item_name
       FROM inventory_transactions t
       LEFT JOIN inventory_items i ON i.id = t.item_id
       ${filter}
       ORDER BY t.created_at DESC`,
    values
  );
  return ok(rows || []);
}

export default (db) => [
  { method: 'GET', path: '/inventory/items', handler: (req) => listItems(db, req) },
  { method: 'POST', path: '/inventory/items', handler: (req) => createItem(db, req) },
  { method: 'PATCH', path: '/inventory/items/:id', handler: (req) => patchItem(db, req) },
  { method: 'POST', path: '/inventory/transactions', handler: (req) => createTransaction(db, req) },
  { method: 'GET', path: '/inventory/transactions', handler: (req) => listTransactions(db, req) },
];