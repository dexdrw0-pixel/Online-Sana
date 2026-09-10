import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

const CLINIC_EDITABLE = [
  'name',
  'phone',
  'address',
  'business_hours_open',
  'business_hours_close',
  'instagram_handle',
  'facebook_page',
  'owner_name',
  'email',
  'currency',
  'slot_buffer_minutes',
];

// GET /api/clinics/:id — the authenticated user's own clinic row only.
router.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM clinics WHERE id = $1 AND user_id = $2',
      [req.params.id, req.auth.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Clinic not found' });
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/clinics/:id — update own clinic (whitelisted fields).
router.patch('/:id', async (req, res, next) => {
  try {
    const updates = {};
    for (const key of CLINIC_EDITABLE) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No editable fields provided' });
    }
    const setClause = Object.entries(updates)
      .map(([k], i) => `${k} = $${i + 1}`)
      .join(', ');
    const values = [...Object.values(updates)];
    const { rows } = await query(
      `UPDATE clinics SET ${setClause}
        WHERE id = $${values.length + 1} AND user_id = $${values.length + 2}
        RETURNING *`,
      [...values, req.params.id, req.auth.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Clinic not found' });
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

export default router;