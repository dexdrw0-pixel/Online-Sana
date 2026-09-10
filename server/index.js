import 'dotenv/config';
import pg from 'pg';
import { bootEmbeddedDb } from './provision.js';
import { completeOverdueAppointments } from './autoComplete.js';

const PORT = Number(process.env.API_PORT) || 4100;
const HOST = process.env.API_HOST || '127.0.0.1';

// The dev/standalone server no longer hard-requires the system PostgreSQL
// service on :6666 (which needs admin rights to start and is stopped on most
// machines). If DATABASE_URL answers, it is used as-is — preserving any data
// already living in the external database. Otherwise we boot the same
// self-contained embedded cluster the packaged app uses (vendor/postgres
// binaries, project-local .sana-db data dir, migrations applied once). Either
// way the app is fully usable offline with zero manual DB setup.
async function ensureDatabase() {
  const configured = process.env.DATABASE_URL;
  if (configured) {
    const probe = new pg.Pool({
      connectionString: configured,
      max: 1,
      connectionTimeoutMillis: 3000,
    });
    try {
      await probe.query('SELECT 1');
      console.log('[sana-api] using external PostgreSQL (DATABASE_URL)');
      return;
    } catch (err) {
      console.warn(`[sana-api] external DB unreachable (${err?.message || err}) — falling back to the embedded cluster`);
    } finally {
      await probe.end().catch(() => {});
    }
  }
  const db = await bootEmbeddedDb({ logger: console });
  process.env.DATABASE_URL = db.url;
  console.log(`[sana-api] embedded PostgreSQL ready: 127.0.0.1:${db.port}`);
}

async function main() {
  await ensureDatabase();

  // Imported late on purpose: server/db.js builds its pool from
  // process.env.DATABASE_URL at module load, so the fallback above must run
  // first.
  const { default: app } = await import('./app.js');

  const server = app.listen(PORT, HOST, () => {
    console.log(`[sana-api] listening on http://${HOST}:${PORT}`);
  });

  // Background housekeeping: flip past Booked appointments to Completed so the
  // clinic never has to. Sweep on boot (catches anything missed while the app
  // was closed) then every 5 minutes while the app is running.
  completeOverdueAppointments().catch((err) => {
    console.warn('[autoComplete] initial sweep failed:', err?.message);
  });
  setInterval(() => {
    completeOverdueAppointments().catch((err) => {
      console.warn('[autoComplete] sweep failed:', err?.message);
    });
  }, 5 * 60 * 1000).unref();

  // Allow Electron's spawn to probe startup + graceful shutdown.
  if (process.send) {
    process.send({ ready: true, port: PORT });
  }

  const shutdown = (signal) => {
    console.log(`[sana-api] ${signal} — shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[sana-api] failed to start:', err?.message || err);
  process.exit(1);
});
