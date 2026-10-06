// server/session.js
// =============================================================================
// Authentication primitives on SQLite, replacing the old express+pg server/auth.js.
// Hashes go through bcryptjs (pure JS, packaged with the app); sessions are
// opaque bearer tokens stored in `sessions` with a TTL. resolveSession() feeds
// both transports (IPC and the LAN HTTP adapter) — a handler never sees the
// token, only `req.auth = { token, user, clinicId, clinic }`.
// =============================================================================

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { get, run } from '../db/index.js';

const SESSION_TTL_MS =
  (Number(process.env.SESSION_TTL_DAYS) || 30) * 24 * 60 * 60 * 1000;

export function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

/** Create a session row and return { token, expiresAt }. */
export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  run(db, 'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, userId, expiresAt);
  return { token, expiresAt };
}

/** Destroy a session (logout). Always safe. */
export function destroySession(db, token) {
  if (!token) return;
  run(db, 'DELETE FROM sessions WHERE token = ?', token);
}

/**
 * Resolve { token, user, clinicId, clinic } for a bearer token, or null.
 * Lazily purges the sessions row when expired. Same shape the old
 * requireAuth() middleware attached to req.auth, so handlers are unchanged.
 */
export function resolveSession(db, token) {
  if (!token) return null;
  const row = get(
    db,
    `SELECT u.id       AS user_id,
            u.email    AS user_email,
            u.owner_name AS user_owner_name,
            u.phone    AS user_phone,
            c.id       AS clinic_id,
            c.name     AS clinic_name,
            c.phone    AS clinic_phone,
            c.address,
            c.business_hours_open,
            c.business_hours_close,
            c.instagram_handle,
            c.facebook_page,
            c.logo_url,
            c.owner_name AS clinic_owner_name,
            c.plan,
            c.email    AS clinic_email,
            c.currency,
            c.slot_buffer_minutes,
            c.is_active,
            c.created_at,
            c.license_id,
            c.ai_webhook_url,
            s.expires_at,
            s.created_at AS session_created
       FROM sessions s
       JOIN app_users u ON u.id = s.user_id
       JOIN clinics c ON c.user_id = u.id
      WHERE s.token = ?`,
    token
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run(db, 'DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  return {
    token,
    user: { id: row.user_id, email: row.user_email, owner_name: row.user_owner_name, phone: row.user_phone },
    clinicId: row.clinic_id,
    clinic: {
      id: row.clinic_id,
      name: row.clinic_name,
      phone: row.clinic_phone,
      address: row.address,
      business_hours_open: row.business_hours_open,
      business_hours_close: row.business_hours_close,
      instagram_handle: row.instagram_handle,
      facebook_page: row.facebook_page,
      logo_url: row.logo_url,
      owner_name: row.clinic_owner_name,
      plan: row.plan,
      email: row.clinic_email,
      ai_webhook_url: row.ai_webhook_url,
      currency: row.currency,
      slot_buffer_minutes: row.slot_buffer_minutes,
    },
  };
}