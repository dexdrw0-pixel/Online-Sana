// server/api/clinics.js — GET/PATCH the authenticated user's own clinic.
// Port of server/routes/clinics.js.

import { get, run } from '../../db/index.js';
import { ok, badRequest, notFound } from './util.js';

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

/** GET /clinics/:id — the authenticated user's own clinic row only. */
function clinicGet(db, req) {
  const row = get(db, 'SELECT * FROM clinics WHERE id = ? AND user_id = ?', req.params.id, req.auth.user.id);
  if (!row) throw notFound('Clinic not found');
  return ok(row);
}

/** PATCH /clinics/:id — update own clinic (whitelisted fields). */
function clinicPatch(db, req) {
  const updates = {};
  for (const key of CLINIC_EDITABLE) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (Object.keys(updates).length === 0) throw badRequest('No editable fields provided');
  const setClause = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  const row = get(
    db,
    `UPDATE clinics SET ${setClause} WHERE id = ? AND user_id = ? RETURNING *`,
    [...Object.values(updates), req.params.id, req.auth.user.id]
  );
  if (!row) throw notFound('Clinic not found');
  return ok(row);
}

export default (db) => [
  { method: 'GET', path: '/clinics/:id', handler: (req) => clinicGet(db, req) },
  { method: 'PATCH', path: '/clinics/:id', handler: (req) => clinicPatch(db, req) },
];