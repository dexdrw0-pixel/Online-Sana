// scripts/run-server.mjs
// Boots the real API (same transport main.js uses in Electron) against the real
// SQLite database, so the app can be exercised over HTTP exactly as it runs in
// production. Usage: node scripts/run-server.mjs [port]

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

process.env.SANA_MODE ||= 'single';
process.env.SANA_CONFIG_FILE ||= path.join(root, 'app-config.json');
process.env.DATA_DIR ||= path.join(root, 'data');

const { openDatabase } = await import('../db/index.js');
const { startHttpTransport } = await import('../server/transport/http.js');
const { readLanConfig } = await import('../server/lanConfig.js');

const port = Number(process.argv[2] || process.env.API_PORT || 4100);
const db = openDatabase({ file: path.join(root, '.sana-db', 'sana.sqlite') });
const cfg = readLanConfig() || {};

const ctx = {
  serverMode: process.env.SANA_MODE,
  port,
  hostname: '127.0.0.1',
  serverId: cfg.serverId || null,
  clinicName: null,
  pairingCode: null,
};

const transport = startHttpTransport({ db, ctx, host: '127.0.0.1', port });
await new Promise((resolve) => transport.server.once('listening', resolve));
console.log(`[run-server] API listening on http://127.0.0.1:${transport.server.address().port}`);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await transport.stop?.();
    db.close();
    process.exit(0);
  });
}