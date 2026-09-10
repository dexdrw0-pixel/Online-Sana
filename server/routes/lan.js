// server/routes/lan.js
// =
// LAN/server-management endpoints for the Settings screen:
//   GET  /api/lan/status      current mode, server info, pairing state
//   POST /api/lan/regenerate  rotate the pairing code (server mode)
//   GET  /api/lan/backups     list saved backups
//   POST /api/lan/backup      trigger an immediate backup
//   POST /api/lan/devicepairs list currently-paired devices (server mode)
//
// All routes require an authenticated session (mounted after requireAuth
// except the bare status call, which needs pairing awareness for the client
// connection banner — see app.js wiring).

import { Router } from 'express';
import { runBackup, listBackups } from '../backup.js';
import { readLanConfig } from '../lanConfig.js';
import {
  regeneratePairingCode,
  loadDevices,
  requiresDevice,
} from '../pairing.js';

const router = Router();

// GET /api/lan/status — mode + server identity. Authorized users only.
router.get('/status', (_req, res) => {
  const cfg = readLanConfig() || {};
  res.json({
    mode: process.env.SANA_MODE || 'single',
    serverId: cfg.serverId || null,
    clinicName: cfg.clinicName || null,
    pairingCode: cfg.pairingCode || null,
    pairingEnabled: process.env.SANA_MODE === 'server' && !!cfg.pairingCode,
    deviceGate: process.env.SANA_MODE === 'server',
    autostart: !!cfg.autostart,
  });
});

// POST /api/lan/regenerate — new pairing code for the server.
router.post('/regenerate', (req, res) => {
  if (process.env.SANA_MODE !== 'server') {
    return res.status(400).json({ error: 'Not a clinic server' });
  }
  const code = regeneratePairingCode();
  res.json({ ok: true, pairingCode: code });
});

// GET /api/lan/devices — paired devices (server mode).
router.get('/devices', (_req, res) => {
  if (process.env.SANA_MODE !== 'server') {
    return res.json({ devices: [] });
  }
  const devices = loadDevices().map((d) => ({
    name: d.name,
    createdAt: d.createdAt,
  }));
  res.json({ devices });
});

// GET /api/lan/backups
router.get('/backups', (_req, res) => {
  res.json({ backups: listBackups() });
});

// POST /api/lan/backup — run now (in the background is fine; pg snapshot-safe).
router.post('/backup', async (_req, res, next) => {
  try {
    const result = await runBackup();
    res.json({ ok: true, ...result });
  } catch (err) {
    return next(err);
  }
});

export { requiresDevice };
export default router;