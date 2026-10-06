// server/api/pairing.js — LAN pairing routes. Both are `public: true` (pre-gate)
// so a freshly launched client can pair before it holds a device token.

import { verifyPairCode, deviceTrusted, lanModeEnabled, loadDevices } from '../pairing.js';
import { readLanConfig } from '../lanConfig.js';
import { get } from '../../db/index.js';
import { createRateLimiter, ipKey } from '../rateLimit.js';
import { ok, badRequest, unauthorized, HttpError } from './util.js';

// The pairing code is short (6 chars) and shown on the server operator's
// screen — guessing it over the LAN must be stopped fast. 5 wrong codes lock
// the peer for the lock window.
const pairingLimiter = createRateLimiter({ limit: 5, windowMs: 15 * 60 * 1000, lockMs: 15 * 60 * 1000 });

/** GET /pairing/status */
function pairingStatus(db, req, ctx) {
  const online = lanModeEnabled();
  const cfg = readLanConfig();
  let serverId = null;
  let clinicName = null;
  if (online && cfg) {
    serverId = cfg.serverId ?? null;
    const clinic = cfg.clinicName
      ? null
      : get(db, 'SELECT name FROM clinics ORDER BY created_at ASC LIMIT 1', []);
    clinicName = cfg.clinicName ?? clinic?.name ?? null;
  }
  return ok({
    online,
    isServer: online,
    serverId,
    clinicName,
    deviceCount: loadDevices().length,
    alreadyPaired: online ? deviceTrusted(req) : false,
    mode: ctx.serverMode,
  });
}

/** POST /pairing/verify — { code } → { deviceToken }. */
function pairingVerify(db, req) {
  const code = req.body?.code;
  if (typeof code !== 'string' || !code.trim()) throw badRequest('code is required');
  const key = `pairing:${ipKey(req)}`;
  const gate = pairingLimiter.check(key);
  if (!gate.ok) throw new HttpError(429, { error: 'Too many failed pairing attempts. Try again later.' });
  try {
    const result = verifyPairCode(code);
    pairingLimiter.reset(key);
    return ok(result);
  } catch (err) {
    pairingLimiter.hit(key);
    throw unauthorized(err?.message || 'Invalid pairing code');
  }
}

export default (db, ctx) => [
  { method: 'GET', path: '/pairing/status', public: true, handler: (req) => pairingStatus(db, req, ctx) },
  { method: 'POST', path: '/pairing/verify', public: true, handler: (req) => pairingVerify(db, req) },
];