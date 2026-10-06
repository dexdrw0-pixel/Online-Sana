// server/api/health.js
// GET /api/health — unauthenticated probe used by the boot gate and LAN
// clients to learn both that a server exists and whether pairing is required.

import { readLanConfig } from '../lanConfig.js';
import { deviceTrusted } from '../pairing.js';

export default (db) => [
  {
    method: 'GET',
    path: '/health',
    public: true,
    handler(req) {
      const cfg = readLanConfig();
      return {
        status: 200,
        body: {
          ok: true,
          service: 'sana-api',
          mode: process.env.SANA_MODE || 'single',
          serverId: cfg?.serverId || null,
          clinicName: cfg?.clinicName || null,
          trusted: deviceTrusted(req),
        },
      };
    },
  },
];