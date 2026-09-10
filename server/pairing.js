// server/pairing.js
// =
// LAN device pairing for the clinic server.
//
// Security model: being on the clinic Wi-Fi is NOT authorization. A client
// wanting to reach this server must first pair by presenting the pairing code
// that the server operator reads from the server screen. Successful pairing
// issues a device token which is recorded in the server's config and must be
// sent as `x-sana-device` on every request from that machine. Loopback traffic
// (the server PC itself, already physically trusted) bypasses the device gate.
//
// User-level authorization is unchanged: even a paired device still needs a
// real clinic login (email + password → bearer session) to see data. Pairing
// only gates who may even attempt login over the LAN.

import { Router } from 'express';
import crypto from 'node:crypto';
import { generatePairCode, readLanConfig, writeLanConfig } from './lanConfig.js';

function loadDevices() {
  const cfg = readLanConfig();
  return Array.isArray(cfg?.devices) ? cfg.devices : [];
}

function saveDevices(devices) {
  const cfg = readLanConfig() || {};
  cfg.devices = devices;
  writeLanConfig(cfg);
}

function isTrustedLocal(req) {
  const addr = req.socket?.remoteAddress || '';
  // Loopback surfaces as ::1 or ::ffff:127.0.0.1 depending on listener.
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function lanModeEnabled() {
  return process.env.SANA_MODE === 'server';
}

/** True when this request must carry a valid device token. */
export function requiresDevice(req) {
  return lanModeEnabled() && !isTrustedLocal(req);
}

/**
 * True when this peer is trusted: either loopback (server PC itself) or
 * carrying a currently-paired device token. Used by both the gate and the
 * health endpoint (which must report pairing state without blocking).
 */
export function deviceTrusted(req) {
  if (!requiresDevice(req)) return true;
  const token = req.headers['x-sana-device'];
  if (!token) return false;
  return loadDevices().some((d) => d.token === token);
}

/**
 * Express middleware: after pairing routes, require a valid device token for
 * non-loopback traffic in server mode.
 */
export function requireLanDevice(req, res, next) {
  if (!requiresDevice(req)) return next();
  const token = req.headers['x-sana-device'];
  const devices = loadDevices();
  if (token && devices.some((d) => d.token === token)) return next();
  return res.status(403).json({ error: 'Pairing required', code: 'PAIRING_REQUIRED' });
}

const router = Router();

// GET /api/pairing/status — lets clients confirm this is a Sana clinic server
// and whether a pairing code is even set up (needed pre-pairing).
router.get('/status', (_req, res) => {
  const cfg = readLanConfig();
  const serverMode = lanModeEnabled();
  res.json({
    service: 'sana-clinic',
    serverId: cfg?.serverId || null,
    clinicName: cfg?.clinicName || null,
    pairingEnabled: serverMode && !!cfg?.pairingCode,
    mode: process.env.SANA_MODE || 'single',
  });
});

// POST /api/pairing/verify — present the code shown on the server screen;
// on success the caller is issued a device token it must send from now on.
// Errors are deliberately generic so the code cannot be snooped by guessing.
router.post('/verify', async (req, res, next) => {
  try {
    const cfg = readLanConfig();
    if (!lanModeEnabled() || !cfg?.pairingCode) {
      return res.status(403).json({ error: 'Pairing is not enabled on this server' });
    }
    const { code, deviceName } = req.body || {};
    if (typeof code !== 'string' || code.trim().toUpperCase() !== cfg.pairingCode.toUpperCase()) {
      return res.status(403).json({ error: 'Invalid pairing code' });
    }

    const devices = loadDevices();
    const token = crypto.randomBytes(24).toString('hex');
    devices.push({
      token,
      name: typeof deviceName === 'string' ? deviceName.slice(0, 60) : 'Unknown device',
      createdAt: new Date().toISOString(),
    });
    saveDevices(devices);

    return res.json({
      ok: true,
      serverId: cfg.serverId,
      clinicName: cfg.clinicName || null,
      deviceToken: token,
    });
  } catch (err) {
    return next(err);
  }
});

// Rotates the pairing code (server operator presses "regenerate"). Existing
// device tokens stay valid; the next client must use the new code.
export function regeneratePairingCode() {
  const cfg = readLanConfig() || {};
  cfg.pairingCode = generatePairCode();
  writeLanConfig(cfg);
  return cfg.pairingCode;
}

export { loadDevices, generatePairCode };
export default router;