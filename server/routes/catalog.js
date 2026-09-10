import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

// --- Doctors -----------------------------------------------------------------

// GET /api/doctors
router.get('/doctors', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM doctors WHERE clinic_id = $1 ORDER BY name',
      [req.auth.clinicId]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/doctors
router.post('/doctors', async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Name is required' });
    const { rows } = await query(
      `INSERT INTO doctors (clinic_id, name, specialty, phone, is_active, color, working_hours)
       VALUES ($1, $2, $3, $4, true, $5, $6) RETURNING *`,
      [req.auth.clinicId, b.name, b.specialty || null, b.phone || null, b.color || null, b.working_hours || null]
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/doctors/:id
router.patch('/doctors/:id', async (req, res, next) => {
  try {
    const b = req.body || {};
    const updates = [];
    const values = [];
    for (const key of ['name', 'specialty', 'phone', 'is_active', 'color', 'working_hours']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE doctors SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Doctor not found' });
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// DELETE /api/doctors/:id
router.delete('/doctors/:id', async (req, res, next) => {
  try {
    const { rowCount } = await query(
      'DELETE FROM doctors WHERE id = $1 AND clinic_id = $2',
      [req.params.id, req.auth.clinicId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Doctor not found' });
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

// --- Services (columns: name, price, duration) --------------------------------

// GET /api/services
router.get('/services', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM services WHERE clinic_id = $1 ORDER BY name',
      [req.auth.clinicId]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/services
router.post('/services', async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = typeof b.name === 'string' ? b.name.trim().replace(/\b\w/g, (c) => c.toUpperCase()) : '';
    if (!name) return res.status(400).json({ error: 'Name is required' });
    const price = Number(b.price) > 0 ? Number(b.price) : 0;
    const duration = Number(b.duration) > 0 ? Number(b.duration) : 30;
    const { rows } = await query(
      `INSERT INTO services (clinic_id, name, price, duration)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.auth.clinicId, name, price, duration]
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/services/:id
router.patch('/services/:id', async (req, res, next) => {
  try {
    const b = req.body || {};
    const updates = [];
    const values = [];
    for (const key of ['name', 'price', 'duration']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE services SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Service not found' });
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// DELETE /api/services/:id
router.delete('/services/:id', async (req, res, next) => {
  try {
    const { rowCount } = await query(
      'DELETE FROM services WHERE id = $1 AND clinic_id = $2',
      [req.params.id, req.auth.clinicId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Service not found' });
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

export default router;