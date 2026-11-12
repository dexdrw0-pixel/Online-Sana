// server/pairing.js
// =============================================================================
// LAN device pairing for the clinic server. Pure helpers with no Express
// dependency — the old Router-based implementation is moved to
// server/api/pairing.js; pairing/lanConfig and the security model stay the same.
//
// Security model: being on the clinic Wi-Fi is NOT authorization. A client
// wanting to reach this server must first pair by presenting the pairing code
// that the server operator reads from the server screen. Successful pairing
// issues a device token which is recorded in the server's config and must be
// sent as `X-Sana-Device` on every request from that machine. Loopback traffic
// (the server PC itself, already physically trusted) bypasses the device gate.
// =============================================================================

import crypto from 'node:crypto';
import { generatePairCode, readLanConfig, writeLanConfig } from './lanConfig.js';

export function loadDevices() {
  const cfg = readLanConfig();
  return Array.isArray(cfg?.devices) ? cfg.devices : [];
}

function saveDevices(devices) {
  const cfg = readLanConfig() || {};
  cfg.devices = devices;
  writeLanConfig(cfg);
}

/** True when the device record is currently valid (not past its expiresAt). */
export function isDeviceValid(device) {
  if (!device || typeof device.token !== 'string') return false;
  if (device.expiresAt && new Date(device.expiresAt).getTime() <= Date.now()) return false;
  return true;
}

/** Default lifetime of a paired device token, overridable via deviceTokenTtlDays. */
export function deviceTokenTtlDays() {
  const days = Number(readLanConfig()?.deviceTokenTtlDays);
  return Number.isFinite(days) && days > 0 ? days : 365;
}

/** True for loopback addresses (server PC itself, already trusted). */
export function isTrustedLocal(req) {
  const addr = req.socket?.remoteAddress || req.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function lanModeEnabled() {
  return process.env.SANA_MODE === 'server';
}

/** True when this request must carry a valid device token. */
export function requiresDevice(req) {
  return lanModeEnabled() && !isTrustedLocal(req);
}

/**
 * Device token from the request. Normal API calls send it as `X-Sana-Device`;
 * direct file URLs (`<img src>`, links, PDFs opened in a browser tab) cannot
 * carry custom headers, so `?device=<token>` is accepted there as well.
 */
export function deviceTokenFrom(req) {
  const headers = req?.headers || {};
  const headerToken = headers['x-sana-device'] || headers['X-Sana-Device'];
  if (headerToken) return headerToken;
  const query = req?.query || {};
  return typeof query.device === 'string' && query.device ? query.device : null;
}

/**
 * True when this peer is trusted: either loopback (server PC itself) or
 * carrying a currently-paired device token. Used by both the gate and the
 * health endpoint (which must report pairing state without blocking).
 */
export function deviceTrusted(req) {
  if (!requiresDevice(req)) return true;
  const token = deviceTokenFrom(req);
  if (!token) return false;
  return loadDevices().some((d) => d.token === token && isDeviceValid(d));
}

/**
 * Validate that a request is allowed through the LAN device gate.
 * Returns null on success, or { status, body } for a rejection.
 */
export function enforceDeviceGate(req) {
  if (!requiresDevice(req)) return null;
  const token = deviceTokenFrom(req);
  if (token && loadDevices().some((d) => d.token === token && isDeviceValid(d))) return null;
  return { status: 403, body: { error: 'Pairing required', code: 'PAIRING_REQUIRED' } };
}

/**
 * Verify a pairing code and issue a device token. Returns { ok, serverId,
 * clinicName, deviceToken } on success, or throws on invalid code.
 */
export function verifyPairCode(code) {
  const cfg = readLanConfig();
  if (!lanModeEnabled() || !cfg?.pairingCode) {
    throw new Error('Pairing is not enabled on this server');
  }
  if (typeof code !== 'string' || code.trim().toUpperCase() !== cfg.pairingCode.toUpperCase()) {
    throw new Error('Invalid pairing code');
  }
  const devices = loadDevices();
  const token = crypto.randomBytes(24).toString('hex');
  devices.push({
    id: crypto.randomUUID(),
    token,
    name: 'LAN client',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + deviceTokenTtlDays() * 86400000).toISOString(),
  });
  saveDevices(devices);
  return {
    ok: true,
    serverId: cfg.serverId,
    clinicName: cfg.clinicName || null,
    deviceToken: token,
    expiresAt: devices[devices.length - 1].expiresAt,
  };
}

/** Remove a paired device by id (or legacy token). Returns true when revoked. */
export function revokeDeviceById(id) {
  const devices = loadDevices();
  const next = devices.filter((d) => d.id !== id && d.token !== id);
  if (next.length === devices.length) return false;
  saveDevices(next);
  return true;
}

/** Rotate the pairing code (server operator presses "regenerate"). */
export function regeneratePairingCode() {
  const cfg = readLanConfig() || {};
  cfg.pairingCode = generatePairCode();
  writeLanConfig(cfg);
  return cfg.pairingCode;
}

export { loadDevices as listDevices, generatePairCode };