import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

const VALID_CHANGE_TYPES = ['restock', 'usage', 'adjustment', 'waste'];

// GET /api/inventory/items
router.get('/items', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM inventory_items WHERE clinic_id = $1 ORDER BY name',
      [req.auth.clinicId]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/inventory/items
router.post('/items', async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) return res.status(400).json({ error: 'Name is required' });
    const { rows } = await query(
      `INSERT INTO inventory_items (clinic_id, name, category, unit, quantity_on_hand, reorder_threshold, unit_cost, supplier, expiry_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        req.auth.clinicId, name,
        b.category?.trim() || null,
        b.unit?.trim() || 'unit',
        b.quantity_on_hand ?? 0,
        b.reorder_threshold ?? 0,
        b.unit_cost ?? null,
        b.supplier?.trim() || null,
        b.expiry_date || null,
      ]
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/inventory/items/:id
router.patch('/items/:id', async (req, res, next) => {
  try {
    const b = req.body || {};
    const updates = [];
    const values = [];
    for (const key of ['name', 'category', 'unit', 'reorder_threshold', 'unit_cost', 'supplier', 'expiry_date']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE inventory_items SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Item not found' });
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// POST /api/inventory/transactions
router.post('/transactions', async (req, res, next) => {
  try {
    const b = req.body || {};
    const itemId = b.item_id;
    if (!itemId) return res.status(400).json({ error: 'item_id is required' });

    const changeType = String(b.change_type || '').toLowerCase();
    if (!VALID_CHANGE_TYPES.includes(changeType)) {
      return res.status(400).json({ error: `Invalid change_type "${changeType}". Use ${VALID_CHANGE_TYPES.join(', ')}.` });
    }

    const quantityChange = Number(b.quantity_change);
    if (!Number.isFinite(quantityChange) || quantityChange === 0) {
      return res.status(400).json({ error: 'quantity_change must be a non-zero number' });
    }

    const { rows: itemRows } = await query(
      'SELECT id, name, quantity_on_hand FROM inventory_items WHERE id = $1 AND clinic_id = $2',
      [itemId, req.auth.clinicId]
    );
    if (itemRows.length === 0) return res.status(404).json({ error: 'Item not found' });
    const item = itemRows[0];

    if (changeType === 'restock' && quantityChange <= 0) {
      return res.status(400).json({ error: 'restock requires a positive quantity_change' });
    }
    if ((changeType === 'usage' || changeType === 'waste') && quantityChange >= 0) {
      return res.status(400).json({ error: 'usage/waste requires a negative quantity_change' });
    }
    if ((changeType === 'usage' || changeType === 'waste') && Math.abs(quantityChange) > item.quantity_on_hand) {
      return res.status(400).json({ error: `Insufficient stock for "${item.name}": only ${item.quantity_on_hand} in stock` });
    }

    // The trigger trg_apply_inventory_transaction will update quantity_on_hand.
    const { rows } = await query(
      `INSERT INTO inventory_transactions (clinic_id, item_id, change_type, quantity_change, note)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.auth.clinicId, itemId, changeType, quantityChange, b.note?.trim() || null]
    );

    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// GET /api/inventory/transactions?itemId=
router.get('/transactions', async (req, res, next) => {
  try {
    const itemId = req.query.itemId || null;
    const values = [req.auth.clinicId];
    let filter = 'WHERE t.clinic_id = $1';
    if (itemId) { values.push(itemId); filter += ` AND t.item_id = $${values.length}`; }
    const { rows } = await query(
      `SELECT t.*, i.name AS item_name
       FROM inventory_transactions t
       LEFT JOIN inventory_items i ON i.id = t.item_id
       ${filter}
       ORDER BY t.created_at DESC`,
      values
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

export default router;