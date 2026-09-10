import express from 'express';
import { resolveSession } from './auth.js';
import authRoutes from './routes/auth.js';
import clinicRoutes from './routes/clinics.js';
import appointmentRoutes from './routes/appointments.js';
import patientRoutes from './routes/patients.js';
import plansRoutes from './routes/plans.js';
import paymentsRoutes from './routes/payments.js';
import catalogRoutes from './routes/catalog.js';
import inventoryRoutes from './routes/inventory.js';
import fileRoutes, { serveFile } from './routes/files.js';
import pairingRouter, { requireLanDevice, deviceTrusted } from './pairing.js';
import lanRouter from './routes/lan.js';
import { readLanConfig } from './lanConfig.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '30mb' }));

// CORS for the renderer and LAN clients: the SPA runs on a different origin
// (file:// or http://localhost:5173) than this API server. Permissive CORS is
// acceptable here because real authorization is enforced by sessions + the LAN
// device gate, not by the browser same-origin policy.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Sana-Device');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});

const SANA_MODE = process.env.SANA_MODE || 'single';

// Health check (unauthenticated, used by Electron launcher + LAN clients).
// Must run *before* the device gate so unpaired clients can learn both that a
// server exists and that pairing is required. `trusted` reflects the device
// gate for this peer (loopback or a valid token).
app.get('/api/health', (req, res) => {
  const cfg = readLanConfig();
  res.json({
    ok: true,
    service: 'sana-api',
    mode: SANA_MODE,
    serverId: cfg?.serverId || null,
    clinicName: cfg?.clinicName || null,
    trusted: deviceTrusted(req),
  });
});

// Pairing endpoints are public (they exist so a stranger can enroll — they
// gate nothing by themselves without the device gate + a login).
app.use('/api/pairing', pairingRouter);

// LAN device gate: in server mode, ALL non-loopback traffic (including login
// attempts) must carry a valid device token. Loopback (the server PC itself)
// is already trusted physically.
app.use('/api', requireLanDevice);

app.use('/api/auth', authRoutes);

// All business routes below require a valid session (approved clinic).
import { requireAuth } from './auth.js';
app.use('/api', requireAuth);

app.use('/api/clinics', clinicRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/plans', plansRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api', catalogRoutes);
app.use('/api/inventory', inventoryRoutes);
// Patient-file upload/list lives under /api/patients/:patientId/files,
// delete under /api/files/:id — mount the router on both prefixes.
app.use('/api/patients', fileRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/lan', lanRouter);

// Static file delivery under /files — token via ?token= or Authorization header
// (needed for <img src> and <a download> which cannot set headers).
app.use(
  '/files',
  async (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ')
      ? header.slice(7)
      : String(req.query.token || '');
    const session = await resolveSession(token);
    if (!session) return res.status(401).json({ error: 'Unauthorized' });
    req.auth = session;
    return next();
  },
  serveFile
);

// 404 for unknown API paths.
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Central error handler.
app.use((err, _req, res, _next) => {
  if (err?.name === 'MulterError') {
    return res.status(400).json({ error: err.message });
  }
  // normalize pg errors into something the client can surface
  const message =
    err?.message ||
    (err?.code ? `Database error (${err.code})` : 'Internal server error');
  if (err?.code && (err.code.startsWith('23') || err.code === 'P0001')) {
    return res.status(409).json({ error: message });
  }
  console.error('[api]', err);
  return res.status(err?.status || 500).json({ error: message });
});

export default app;