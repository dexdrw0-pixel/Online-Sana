// server/api/catalog.js — doctors + services (the old /api/catalog router).
// Port of server/routes/catalog.js onto SQLite. Money normalized at the
// boundary (price in cents → dinars out), working_hours JSON round-trips,
// is_active INTEGER <-> boolean round-trips.

import { get, all, run, uuid, toCents, normalizeMoneyRows, jsonParse, jsonStringify } from '../../db/index.js';
import { ok, badRequest, notFound, boolVal, normalizeBooleans } from './util.js';

// ── Doctors ──────────────────────────────────────────────────────────────────

/** GET /doctors */
function listDoctors(db, req) {
  const rows = all(db, 'SELECT * FROM doctors WHERE clinic_id = ? ORDER BY name', req.auth.clinicId);
  for (const r of rows) {
    r.working_hours = jsonParse(r.working_hours, null);
    if (Object.keys(r.working_hours || {}).length === 0) r.working_hours = null;
    normalizeBooleans(r);
  }
  return ok(rows || []);
}

/** POST /doctors */
function createDoctor(db, req) {
  const b = req.body || {};
  if (!b.name) throw badRequest('Name is required');
  const row = get(
    db,
    `INSERT INTO doctors (id, clinic_id, name, specialty, phone, is_active, color, working_hours)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?) RETURNING *`,
    [uuid(), req.auth.clinicId, b.name, b.specialty || null, b.phone || null,
      b.color || null,
      b.working_hours !== undefined && b.working_hours !== null
        ? jsonStringify(b.working_hours)
        : null]
  );
  return ok(doctorOut(row), 201);
}

function doctorOut(row) {
  if (!row) return row;
  row.working_hours = jsonParse(row.working_hours, null);
  if (Object.keys(row.working_hours || {}).length === 0) row.working_hours = null;
  normalizeBooleans(row);
  return row;
}

/** PATCH /doctors/:id */
function patchDoctor(db, req) {
  const b = req.body || {};
  const updates = [];
  const values = [];
  for (const key of ['name', 'specialty', 'phone', 'is_active', 'color', 'working_hours']) {
    if (b[key] !== undefined) {
      if (key === 'is_active') values.push(boolVal(b[key]));
      else if (key === 'working_hours') values.push(b[key] === null ? null : jsonStringify(b[key]));
      else values.push(b[key]);
      updates.push(`${key} = ?`);
    }
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.id, req.auth.clinicId);
  const row = get(
    db,
    `UPDATE doctors SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`,
    values
  );
  if (!row) throw notFound('Doctor not found');
  return ok(doctorOut(row));
}

/** DELETE /doctors/:id */
function deleteDoctor(db, req) {
  const res = run(db, 'DELETE FROM doctors WHERE id = ? AND clinic_id = ?', req.params.id, req.auth.clinicId);
  if (res.changes === 0) throw notFound('Doctor not found');
  return ok({ success: true });
}

// ── Services (columns: name, price [cents], duration) ───────────────────────

/** GET /services */
function listServices(db, req) {
  const rows = all(db, 'SELECT * FROM services WHERE clinic_id = ? ORDER BY name', req.auth.clinicId);
  normalizeMoneyRows(rows);
  return ok(rows || []);
}

/** POST /services */
function createService(db, req) {
  const b = req.body || {};
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  if (!name) throw badRequest('Name is required');
  const price = Number(b.price) > 0 ? Number(b.price) : 0;
  const duration = Number(b.duration) > 0 ? Number(b.duration) : 30;
  const row = get(
    db,
    'INSERT INTO services (id, clinic_id, name, price, duration) VALUES (?, ?, ?, ?, ?) RETURNING *',
    [uuid(), req.auth.clinicId, name, toCents(price), duration]
  );
  return ok(normalizeMoneyRows([row])[0], 201);
}

/** PATCH /services/:id */
function patchService(db, req) {
  const b = req.body || {};
  const updates = [];
  const values = [];
  for (const key of ['name', 'price', 'duration']) {
    if (b[key] !== undefined) {
      if (key === 'price') {
        const n = Number(b.price);
        if (!Number.isFinite(n)) throw badRequest('price must be a number');
        if (n < 0) throw badRequest('price cannot be negative');
      }
      values.push(key === 'price' ? toCents(b.price) : b[key]);
      updates.push(`${key} = ?`);
    }
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.id, req.auth.clinicId);
  const row = get(
    db,
    `UPDATE services SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`,
    values
  );
  if (!row) throw notFound('Service not found');
  return ok(normalizeMoneyRows([row])[0]);
}

/** DELETE /services/:id */
function deleteService(db, req) {
  const res = run(db, 'DELETE FROM services WHERE id = ? AND clinic_id = ?', req.params.id, req.auth.clinicId);
  if (res.changes === 0) throw notFound('Service not found');
  return ok({ success: true });
}

export default (db) => [
  { method: 'GET', path: '/doctors', handler: (req) => listDoctors(db, req) },
  { method: 'POST', path: '/doctors', handler: (req) => createDoctor(db, req) },
  { method: 'PATCH', path: '/doctors/:id', handler: (req) => patchDoctor(db, req) },
  { method: 'DELETE', path: '/doctors/:id', handler: (req) => deleteDoctor(db, req) },
  { method: 'GET', path: '/services', handler: (req) => listServices(db, req) },
  { method: 'POST', path: '/services', handler: (req) => createService(db, req) },
  { method: 'PATCH', path: '/services/:id', handler: (req) => patchService(db, req) },
  { method: 'DELETE', path: '/services/:id', handler: (req) => deleteService(db, req) },
];