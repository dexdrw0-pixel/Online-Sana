// server/api/auth.js — signup / login / license / logout / me.
// Port of server/routes/auth.js onto SQLite. Session resolution lives in
// server/session.js; these handlers only return the same JSON shapes.

import crypto from 'node:crypto';
import { get, run, uuid, nowIso } from '../../db/index.js';
import { hashPassword, verifyPassword, createSession, destroySession } from '../session.js';
import { readLicensedClinics, registerLicensedClinic } from '../lanConfig.js';
import { deviceTrusted } from '../pairing.js';
import { createRateLimiter, ipKey } from '../rateLimit.js';
import { ok, badRequest, unauthorized, HttpError } from './util.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Auth endpoints are a network brute-force target, so failed attempts are
// rate-limited per peer (login also per login-name). 5 failures -> locked for
// the lock window; success (and the badge of a valid session) resets the key.
const loginLimiter = createRateLimiter({ limit: 5, windowMs: 15 * 60 * 1000, lockMs: 10 * 60 * 1000 });
const signupLimiter = createRateLimiter({ limit: 3, windowMs: 15 * 60 * 1000, lockMs: 30 * 60 * 1000 });

/** POST /auth/signup — create app user + clinic (active immediately). */
async function signup(db, req) {
  const b = req.body || {};
  // Emails are normalized to lowercase so signup and login always agree (and a
  // case-variant duplicate can never create two accounts for one mailbox).
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  const clinicName = typeof b.clinicName === 'string' ? b.clinicName.trim() : '';
  if (!email || !password || !clinicName) throw badRequest('Missing required fields');
  if (password.length < 8) throw badRequest('Password must be at least 8 characters');

  const signupKey = `signup:${ipKey(req)}`;
  const gate = signupLimiter.check(signupKey);
  if (!gate.ok) throw new HttpError(429, { error: 'Too many signup attempts. Try again later.' });
  if (get(db, 'SELECT id FROM app_users WHERE email = ?', email)) {
    signupLimiter.hit(signupKey);
    throw new HttpError(409, { error: 'An account with this email already exists' });
  }

  const hash = await hashPassword(password);
  const userId = uuid();
  run(
    db,
    'INSERT INTO app_users (id, email, password_hash, owner_name, phone, is_active) VALUES (?, ?, ?, ?, ?, 1)',
    [userId, email, hash, b.ownerName || null, b.phone || null]
  );

  // NOTE: the old Supabase Database Webhook fired a request to n8n
  // ("new-clinic-signup", which sent a Gmail notification) on clinics INSERT.
  // Per the owner's decision this alert is NOT being re-implemented.

  const clinicId = uuid();
  run(
    db,
    'INSERT INTO clinics (id, user_id, name, owner_name, phone, plan, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
    [clinicId, userId, clinicName, b.ownerName || null, b.phone || null, b.plan || 'basic']
  );

  return ok({ success: true, clinicId }, 201);
}

/** POST /auth/login — verify credentials, issue session token. */
async function login(db, req) {
  const b = req.body || {};
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  if (!email || !password) throw badRequest('Email and password are required');

  const loginKey = `login:${ipKey(req)}:${email}`;
  const gate = loginLimiter.check(loginKey);
  if (!gate.ok) throw new HttpError(429, { error: 'Too many failed attempts. Try again later.' });

  const user = get(db, 'SELECT * FROM app_users WHERE email = ?', email);
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    loginLimiter.hit(loginKey);
    throw unauthorized('Invalid credentials');
  }
  loginLimiter.reset(loginKey);

  const session = await createSession(db, user.id);
  const clinic = get(db, 'SELECT * FROM clinics WHERE user_id = ?', user.id) || null;

  return ok({
    token: session.token,
    user: { id: user.id, email: user.email, owner_name: user.owner_name, phone: user.phone },
    clinic,
  });
}

/** POST /auth/license — mirror a license-activated clinic into the LOCAL db. */
async function license(db, req) {
  const b = req.body || {};
  const licenseId = String(b.license_id || '').trim();
  const clinicName = String(b.clinic_name || '').trim();
  const ownerNameRaw = String(b.owner_name || '').trim();
  const ownerName = ownerNameRaw || null;
  const fingerprint = String(b.device_fingerprint || '').trim();
  if (!UUID_RE.test(licenseId)) throw badRequest('license_id must be a valid UUID');
  if (!clinicName) throw badRequest('clinic_name is required');
  if (fingerprint.length < 16) {
    throw new HttpError(403, { error: 'invalid_key', message: 'A valid device fingerprint is required' });
  }
  const plan = b.plan === 'premium' ? 'premium' : 'basic';

  // Validate the license against records genuinely provisioned for this
  // install: the on-disk ledger (app-config.json, seeded by the embedded app)
  // and/or clinics already mirrored in the local DB. An arbitrary UUID must
  // never mint a session.
  const ledger = readLicensedClinics();
  const entry = ledger.find((e) => e?.license_id === licenseId) || null;
  const existing = get(db, 'SELECT * FROM clinics WHERE license_id = ?', licenseId);

  // A license may be activated on more than one machine (the Supabase limit
  // decides how many). The ledger keeps every fingerprint seen on this
  // install; loopback and paired LAN devices are trusted to add a new one.
  const entryFingerprints = new Set(
    [
      ...(Array.isArray(entry?.fingerprints) ? entry.fingerprints : []),
      entry?.fingerprint,
    ].filter((f) => typeof f === 'string' && f.length > 0)
  );
  const trustedPeer = deviceTrusted(req);

  if (entryFingerprints.size > 0 && !entryFingerprints.has(fingerprint) && !trustedPeer) {
    throw new HttpError(403, { error: 'already_activated_elsewhere', message: 'This license is already linked to another device' });
  }

  // Unknown license: only provision it when something short of a raw network
  // claim proves the call is legitimate:
  //   - this is a brand-new install (no users/clinics), i.e. the first-run
  //     bootstrap on a clean device, or
  //   - the request is a loopback or paired LAN device.
  if (!entry && !existing) {
    const usersCount = get(db, 'SELECT COUNT(*) AS c FROM app_users')?.c || 0;
    const clinicsCount = get(db, 'SELECT COUNT(*) AS c FROM clinics')?.c || 0;
    const freshInstall = usersCount === 0 && clinicsCount === 0;
    if (!freshInstall && !trustedPeer) {
      throw new HttpError(403, { error: 'invalid_key', message: 'This license has not been provisioned for this device' });
    }
  }

  let userId;
  if (existing) {
    userId = existing.user_id;
    run(db, 'UPDATE clinics SET name = ?, owner_name = ?, plan = ?, is_active = 1 WHERE id = ?',
      [clinicName, ownerName, plan, existing.id]);
    if (ownerName) run(db, 'UPDATE app_users SET owner_name = ? WHERE id = ?', [ownerName, userId]);
  } else {
    const email = `license-${licenseId.toLowerCase()}@sana.local`;
    let userRow = get(db, 'SELECT id FROM app_users WHERE email = ?', email);
    if (userRow) {
      userId = userRow.id;
      if (ownerName) run(db, 'UPDATE app_users SET owner_name = ? WHERE id = ?', [ownerName, userId]);
    } else {
      const unusableHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
      userId = uuid();
      run(db, 'INSERT INTO app_users (id, email, password_hash, owner_name, is_active) VALUES (?, ?, ?, ?, 1)',
        [userId, email, unusableHash, ownerName]);
    }
    run(db,
      'INSERT INTO clinics (id, user_id, name, owner_name, plan, license_id, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
      [uuid(), userId, clinicName, ownerName, plan, licenseId]
    );
  }

  registerLicensedClinic({
    license_id: licenseId,
    fingerprint,
    clinic_name: clinicName,
    owner_name: ownerName,
    plan,
    updated_at: nowIso(),
  });

  const session = await createSession(db, userId);
  const clinic = get(db, 'SELECT * FROM clinics WHERE license_id = ?', licenseId);
  const user = get(db, 'SELECT id, email, owner_name, phone FROM app_users WHERE id = ?', userId);
  return ok({ token: session.token, user: user || null, clinic: clinic || null });
}

/** POST /auth/logout — destroy the current session. */
function logout(db, req) {
  destroySession(db, req.token || null);
  return ok({ success: true });
}

/** GET /auth/me — current user + clinic (auth required). */
function me(db, req) {
  return ok({ user: req.auth.user, clinic: req.auth.clinic });
}

export default (db) => [
  { method: 'POST', path: '/auth/signup', auth: false, handler: (req) => signup(db, req) },
  { method: 'POST', path: '/auth/login', auth: false, handler: (req) => login(db, req) },
  { method: 'POST', path: '/auth/license', auth: false, handler: (req) => license(db, req) },
  { method: 'POST', path: '/auth/logout', auth: false, handler: (req) => logout(db, req) },
  { method: 'GET', path: '/auth/me', auth: true, handler: (req) => me(db, req) },
];