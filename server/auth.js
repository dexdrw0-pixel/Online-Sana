import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { query } from './db.js';

const SESSION_TTL_MS =
  (Number(process.env.SESSION_TTL_DAYS) || 30) * 24 * 60 * 60 * 1000;

export function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

export async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await query(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)',
    [token, userId, expiresAt]
  );
  return { token, expiresAt };
}

// Loads (user, clinic) for a bearer token. Lazily purges the row if expired.
export async function resolveSession(token) {
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id AS user_id, u.email, u.owner_name, u.phone,
            s.expires_at, s.created_at AS session_created,
            c.id AS clinic_id, c.*
       FROM sessions s
       JOIN app_users u ON u.id = s.user_id
       JOIN clinics c ON c.user_id = u.id
      WHERE s.token = $1`,
    [token]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await query('DELETE FROM sessions WHERE token = $1', [token]);
    return null;
  }
  const { user_id, email, owner_name, phone, clinic_id, ...clinic } = row;
  return {
    token,
    user: { id: user_id, email, owner_name, phone },
    clinicId: clinic_id,
    clinic: { id: clinic_id, ...clinic },
  };
}

const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/auth/signup', '/api/auth/license', '/api/health']);

export async function requireAuth(req, res, next) {
  if (PUBLIC_PATHS.has(req.path)) return next();

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const session = await resolveSession(token);

  if (!session) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  req.auth = session;
  return next();
}