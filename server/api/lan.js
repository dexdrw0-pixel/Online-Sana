// server/api/lan.js — LAN server status, pairing code, paired devices, backups.
// Port of server/routes/lan.js on top of db/index.js + pairing.js helpers.

import {
  listDevices,
  revokeDeviceById,
  lanModeEnabled,
  regeneratePairingCode,
  isTrustedLocal,
} from '../pairing.js';
import { listBackups, runBackup } from '../backup.js';
import { get } from '../../db/index.js';
import { readLanConfig } from '../lanConfig.js';
import { ok, forbidden, notFound } from './util.js';

/** GET /lan/status */
function lanStatus(db, req, ctx) {
  const clinic = get(db, 'SELECT name FROM clinics WHERE id = ?', req.auth.clinicId);
  const cfg = readLanConfig() || {};
  const pairingCode = ctx.pairingCode || cfg.pairingCode || null;
  return ok({
    lanEligible: lanModeEnabled(),
    serverName: (clinic?.name ?? 'Sana') + ' (LAN Server)',
    serverMode: ctx.serverMode,
    lanPort: ctx.port,
    lanServerUrl: `http://${ctx.hostname}:${ctx.port}`,
    serverId: ctx.serverId,
    // `pc` is the legacy field name; `pairingCode` is what the Settings UI
    // reads. Return both so older and current renderers work unchanged.
    pc: pairingCode,
    pairingCode,
    autostart: !!cfg.autostart,
    names: { you: req.auth.user?.name ?? req.auth.user?.email ?? 'You' },
  });
}

/** POST /lan/regenerate — rotates the pairing code. */
function regenerate(db, req, ctx) {
  if (!isTrustedLocal(req)) throw forbidden('Pairing code can only be regenerated from a trusted local request');
  const code = regeneratePairingCode();
  ctx.pairingCode = code;
  return ok({ pc: code, pairingCode: code });
}

/** GET /lan/devices */
function devices(db, req) {
  return ok(listDevices());
}

/** POST /lan/devices/:id/revoke — drop a paired device, invalidating its token. */
function revokeDevice(req) {
  if (!revokeDeviceById(req.params.id)) throw notFound('Device not found');
  return ok({ success: true });
}

/** GET /lan/backups */
function backups(db, req) {
  return ok(listBackups());
}

/** POST /lan/backup — immediately create a backup snapshot. */
function createBackup(db, req) {
  return ok({ backup: runBackup(db) });
}

export default (db, ctx) => [
  { method: 'GET', path: '/lan/status', handler: (req) => lanStatus(db, req, ctx) },
  { method: 'POST', path: '/lan/regenerate', handler: (req) => regenerate(db, req, ctx) },
  { method: 'GET', path: '/lan/devices', handler: (req) => devices(db, req) },
  { method: 'POST', path: '/lan/devices/:id/revoke', handler: (req) => revokeDevice(req) },
  { method: 'GET', path: '/lan/backups', handler: (req) => backups(db, req) },
  { method: 'POST', path: '/lan/backup', handler: (req) => createBackup(db, req) },
];