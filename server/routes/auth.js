import { Router } from 'express';
import crypto from 'node:crypto';
import { query } from '../db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  requireAuth,
} from '../auth.js';

const router = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// POST /api/auth/signup — create app user + clinic (active immediately).
router.post('/signup', async (req, res, next) => {
  try {
    const { email, password, ownerName, phone, clinicName, plan } = req.body || {};
    if (!email || !password || !clinicName) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const existing = await query('SELECT id FROM app_users WHERE email = $1', [email.trim()]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const hash = await hashPassword(password);
    const { rows: userRows } = await query(
      `INSERT INTO app_users (email, password_hash, owner_name, phone, is_active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id`,
      [email.trim(), hash, ownerName || null, phone || null]
    );

    const { rows: clinicRows } = await query(
      `INSERT INTO clinics (user_id, name, owner_name, phone, plan, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [userRows[0].id, clinicName.trim(), ownerName || null, phone || null, plan || 'basic']
    );

    // NOTE: the old Supabase Database Webhook fired a request to n8n
    // ("new-clinic-signup", which sent a Gmail notification) on clinics INSERT.
    // Per the owner's decision this alert is NOT being re-implemented.

    return res.status(201).json({ success: true, clinicId: clinicRows[0].id });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/login — verify credentials, issue session token.
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const { rows } = await query('SELECT * FROM app_users WHERE email = $1', [email.trim().toLowerCase()]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const user = rows[0];

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const session = await createSession(user.id);
    const { rows: clinicRows } = await query('SELECT * FROM clinics WHERE user_id = $1', [user.id]);
    const clinic = clinicRows[0] || null;

    return res.json({
      token: session.token,
      user: { id: user.id, email: user.email, owner_name: user.owner_name, phone: user.phone },
      clinic,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/license — establish a local session for a license-activated
// device. The license itself was already verified client-side via the Supabase
// RPCs (activate/link); this endpoint only mirrors the licensed clinic into
// the LOCAL database and issues a bearer session so the dashboard's
// authenticated routes work fully offline. Idempotent by license_id: safe to
// retry after a half-finished setup (linked in the cloud, no local session
// yet). Public like /auth/signup; loopback + LAN-device gated like the rest.
router.post('/license', async (req, res, next) => {
  try {
    const license_id = String(req.body?.license_id || '').trim();
    const clinicName = String(req.body?.clinic_name || '').trim();
    const ownerName = String(req.body?.owner_name || '').trim() || null;
    if (!UUID_RE.test(license_id)) {
      return res.status(400).json({ error: 'license_id must be a valid UUID' });
    }
    if (!clinicName) {
      return res.status(400).json({ error: 'clinic_name is required' });
    }
    // Local clinics.plan is CHECK-constrained to basic/premium; license plans
    // from Supabase use a different vocabulary, so only pass through known
    // values and default the rest.
    const plan = req.body?.plan === 'premium' ? 'premium' : 'basic';

    let userId;
    const { rows: clinicRows } = await query('SELECT * FROM clinics WHERE license_id = $1', [license_id]);
    if (clinicRows.length > 0) {
      const existing = clinicRows[0];
      userId = existing.user_id;
      await query(
        'UPDATE clinics SET name = $1, owner_name = $2, plan = $3, is_active = true WHERE id = $4',
        [clinicName, ownerName, plan, existing.id]
      );
      if (ownerName) {
        await query('UPDATE app_users SET owner_name = $1 WHERE id = $2', [ownerName, userId]);
      }
    } else {
      // Deterministic per-license login identity (never typed by a human, never
      // used with a password — the credential is the activated license itself).
      const email = `license-${license_id.toLowerCase()}@sana.local`;
      const { rows: userRows } = await query('SELECT id FROM app_users WHERE email = $1', [email]);
      if (userRows.length > 0) {
        userId = userRows[0].id;
        if (ownerName) {
          await query('UPDATE app_users SET owner_name = $1 WHERE id = $2', [ownerName, userId]);
        }
      } else {
        const unusableHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
        const created = await query(
          `INSERT INTO app_users (email, password_hash, owner_name, is_active)
           VALUES ($1, $2, $3, true)
           RETURNING id`,
          [email, unusableHash, ownerName]
        );
        userId = created.rows[0].id;
      }
      await query(
        `INSERT INTO clinics (user_id, name, owner_name, plan, license_id, is_active)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [userId, clinicName, ownerName, plan, license_id]
      );
    }

    const session = await createSession(userId);
    const { rows: fresh } = await query('SELECT * FROM clinics WHERE license_id = $1', [license_id]);
    const { rows: users } = await query('SELECT id, email, owner_name, phone FROM app_users WHERE id = $1', [userId]);
    return res.json({ token: session.token, user: users[0] || null, clinic: fresh[0] || null });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout — destroy the current session.
router.post('/logout', async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token) await query('DELETE FROM sessions WHERE token = $1', [token]);
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me — current user + clinic (works via requireAuth middleware).
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    return res.json({ user: req.auth.user, clinic: req.auth.clinic });
  } catch (err) {
    return next(err);
  }
});

export default router;