// server/provision.js
// =
// Self-contained PostgreSQL for the packaged app.
//
// On first run we:
//   1. pick a free loopback port (5433 by default), generate random passwords
//   2. `initdb` a fresh cluster inside the per-user data dir
//   3. `pg_ctl start` it (no Windows service, no admin rights)
//   4. create the `sana_app` role + `sana` database
//   5. apply supabase/migrations/*.sql once (tracked in schema_migrations)
//   6. persist the chosen port + credentials in db-config.json next to it
//
// Subsequent launches just `pg_ctl start` the same cluster (or reuse it if an
// orphaned postgres still holds the port) and return the connection URL.
//
// The binaries ship with the app under resources/postgres (vendor/postgres in
// dev). Everything binds to 127.0.0.1 only. In dev (`npm run server`) the
// external PostgreSQL on 6666 configured in .env is still used — provisioning
// only activates from Electron's packaged main path.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

const DEFAULT_PORT = 5433;
const PORTS_TO_TRY = 8;
const START_TIMEOUT_MS = 90_000;

// ── Paths ────────────────────────────────────────────────────────────────────

function binDir() {
  if (process.env.SANA_DB_BIN) return process.env.SANA_DB_BIN;
  // Packaged: binaries live in resources/postgres (electron enforces app.asar
  // only for resources listed under build.extraResources).
  if (process.versions.electron && !process.defaultApp) {
    return path.join(process.resourcesPath, 'postgres', 'bin');
  }
  return path.join(APP_ROOT, 'vendor', 'postgres', 'bin');
}

function migrationDir() {
  if (process.env.SANA_DB_MIGRATIONS) return process.env.SANA_DB_MIGRATIONS;
  if (process.versions.electron && !process.defaultApp) {
    return path.join(process.resourcesPath, 'migrations');
  }
  return path.join(APP_ROOT, 'supabase', 'migrations');
}

// ── Small helpers ────────────────────────────────────────────────────────────

function randomPassword(len = 24) {
  return crypto.randomBytes(len).toString('base64').replace(/[+/=]/g, '').slice(0, 24);
}

// Wraps a bundled PostgreSQL helper (initdb.exe / pg_ctl.exe). Captures
// stdout/stderr, logs spawn + exit + the child PID, and distinguishes a
// "could not even start the process" (missing runtime DLL, STATUS_DLL_NOT_FOUND
// 0xC0000135) from a normal non-zero exit.
function runBin(file, args, { timeout = 120_000, logger } = {}) {
  return new Promise((resolve, reject) => {
    const exe = path.join(binDir(), file);
    const tl = (msg) => { try { logger?.log(msg); } catch { /* ignore */ } };
    const child = spawn(exe, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('spawn', () => tl(`${file} spawned (pid=${child.pid})`));
    child.on('error', (e) => {
      // e.g. spawn ENOENT / DLL_NOT_FOUND — the promise must reject, never hang.
      tl(`${file} FAILED to spawn: ${e?.message} (code ${e?.code ?? 'n/a'})`);
      reject(e);
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${file} timed out after ${timeout}ms: ${err.trim() || out.trim() || 'no output'}`));
    }, timeout);
    timer.unref?.();
    // NOTE: resolve on 'exit', not 'close'. After `pg_ctl start` the server
    // (postmaster) keeps the inherited stdio handles open on Windows, so the
    // streams never "close" while the database runs.
    child.on('exit', (code) => {
      tl(`${file} exited (pid=${child.pid}) code=${code}`);
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${file} exited ${code}: ${err.trim() || out.trim() || 'no output'}`));
    });
  });
}

// pg_ctl status gates on THIS data directory (0 = the dir's server is up).
function pgCtlStatus(dataDir) {
  const res = spawnSync(
    path.join(binDir(), 'pg_ctl.exe'),
    ['status', '-D', dataDir],
    { windowsHide: true, timeout: 10_000, encoding: 'utf8' }
  );
  return res.status === 0;
}

// Reads the port from postmaster.pid (line 4) when our cluster is running.
function runningPortOf(dataDir) {
  const pidfile = path.join(dataDir, 'postmaster.pid');
  try {
    const lines = fs.readFileSync(pidfile, 'utf8').split(/\r?\n/);
    return pathsEqual(lines[0].trim(), dataDir) ? Number(lines[3].trim()) || null : null;
  } catch {
    return null;
  }
}

function pathsEqual(a, b) {
  if (!a || !b) return false;
  return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

// PID of the running postmaster for THIS data dir (postmaster.pid first
// integer line — layout-agnostic), or null when the cluster is not running.
function postmasterPidOf(dataDir) {
  try {
    const lines = fs.readFileSync(path.join(dataDir, 'postmaster.pid'), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const n = Number(line.trim());
      if (Number.isInteger(n) && n > 0) return n;
    }
  } catch {
    /* not running or unreadable */
  }
  return null;
}

// A log-safe version of the connection URL — never writes credentials to disk.
function redactedUrl(port, db) {
  return `127.0.0.1:${port}/${db}`;
}

function canListen(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen({ host: '127.0.0.1', port }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function pickFreePort(start) {
  for (let p = start; p < start + PORTS_TO_TRY; p += 1) {
    if (await canListen(p)) return p;
  }
  throw new Error(`No free port found between ${start} and ${start + PORTS_TO_TRY}`);
}

// pg_ctl's own stderr for a failed start is often just "could not start
// server, examine the log" (and localized at that — French Windows says
// "n'a pas pu démarrer le serveur"). The actionable detail — address in use,
// stale lock, data-directory mismatch — only lands in the server log file, so
// sniff its tail to decide whether another port is worth trying.
function logShowsBindFailure(logfile) {
  let tail = '';
  try {
    tail = fs.readFileSync(logfile, 'utf8').slice(-6000).toLowerCase();
  } catch {
    return false;
  }
  return (
    tail.includes('could not bind') ||
    tail.includes('could not create any tcp/ip sockets') ||
    tail.includes('is another postmaster already running') ||
    tail.includes('is another server running') ||
    tail.includes('only one usage of each socket') ||
    (tail.includes('lock file') && tail.includes('already exists'))
  );
}

function quoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

// ── Config persistence ───────────────────────────────────────────────────────

function readConfig(configFile) {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    return null;
  }
}

// Main config, falling back to the rolling .bak copy written on every
// successful save — a lost/truncated db-config.json must never strand an
// already-initialized cluster (its credentials only live in this file).
function readConfigWithBackup(configFile) {
  const main = readConfig(configFile);
  if (main && main.appPassword && main.superPassword) return main;
  const bak = readConfig(path.join(path.dirname(configFile), 'db-config.bak.json'));
  if (bak && bak.appPassword && bak.superPassword) return bak;
  return main || null;
}

function writeConfig(configFile, cfg) {
  // Rolling backup first (previous contents), then an atomic tmp→rename write
  // so a power cut / crash can never leave a half-written config behind.
  const dir = path.dirname(configFile);
  try {
    const prev = readConfig(configFile);
    if (prev) {
      fs.writeFileSync(
        path.join(dir, 'db-config.bak.json'),
        JSON.stringify(prev, null, 2),
        { mode: 0o600 }
      );
    }
  } catch { /* keep going even if the backup write fails */ }
  const tmp = `${configFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    fs.renameSync(tmp, configFile);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

let currentCluster = null;

/**
 * Boot the embedded PostgreSQL cluster. Returns `{ url, port, dataDir }`.
 * Safe to call repeatedly — reuses an initialized cluster.
 */
export async function bootEmbeddedDb(opts = {}) {
  // Accept either a plain log function or a { log(...) } logger object (the
  // startup logger from main.js). Never let logging break the boot path.
  const logger = opts.logger;
  const logFn =
    (logger && typeof logger.log === 'function' && logger.log.bind(logger)) ||
    (typeof logger === 'function' ? logger : null);
  const tl = (...p) => { try { logFn?.(...p); } catch { /* ignore */ } };
  const bin = binDir();
  const postgresExe = path.join(bin, 'postgres.exe');
  tl(`provision: binaries: ${bin}`);
  if (!fs.existsSync(postgresExe)) {
    tl(`provision: FAIL — ${postgresExe} is missing; installing the VC++ 2015-2022 redistributable fixes DLL_NOT_FOUND errors`);
    throw new Error(`Embedded PostgreSQL missing: ${postgresExe}`);
  }
  tl(`provision: postgres.exe present (${fs.statSync(postgresExe).size} bytes)`);

  const dataDir = opts.dataDir || process.env.SANA_DB_DATA_DIR || path.join(APP_ROOT, '.sana-db', 'pgdata');
  const configFile = opts.configFile || process.env.SANA_DB_CONFIG || path.join(path.dirname(dataDir), 'db-config.json');
  fs.mkdirSync(dataDir, { recursive: true });
  tl(`provision: data dir: ${dataDir}`);
  tl(`provision: config file: ${configFile}`);

  const existing = readConfigWithBackup(configFile);
  let initialized = fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  tl(`provision: cluster initialized: ${initialized}`);

  let port = existing?.port || opts.port || Number(process.env.SANA_DB_PORT) || DEFAULT_PORT;
  let appPassword = existing?.appPassword;
  let superPassword = existing?.superPassword;

  if (initialized) {
    if (!appPassword || !superPassword) {
      throw new Error(
        `Database is initialized but db-config.json is missing its credentials ` +
        `(and no db-config.bak.json recovery copy exists). Do NOT delete the data ` +
        `directory — restore a previous db-config.json (or db-config.bak.json) and relaunch.`
      );
    }
    // Reusing an existing cluster. Discovery happens through postmaster.pid:
    // find where (if anywhere) THIS data directory is currently running and
    // which port it holds, so we never mistake a foreign server for ours.
    const runningPort = await runningPortOf(dataDir);
    if (runningPort) port = runningPort;
  } else {
    // Fresh cluster — generate credentials and initdb.
    tl('provision: fresh cluster — generating credentials');
    appPassword = randomPassword();
    superPassword = randomPassword();
    port = opts.port || Number(process.env.SANA_DB_PORT) || (await pickFreePort(port));
    tl(`provision: picked loopback port ${port}`);

    const pwfile = path.join(os.tmpdir(), `sana-initdb-${process.pid}-${Date.now()}.pw`);
    fs.writeFileSync(pwfile, superPassword, { mode: 0o600 });
    try {
      tl(`provision: running initdb.exe -D ${dataDir} (this is where a missing MSVC runtime fails on clean PCs)`);
      await runBin('initdb.exe', [
        '-D', dataDir,
        '-U', 'postgres',
        '-A', 'scram-sha-256',
        '-E', 'UTF8',
        '--locale=C',
        '--pwfile', pwfile,
      ], { logger: tl });
      tl(`provision: initdb.exe ok`);
    } finally {
      fs.rmSync(pwfile, { force: true });
    }
    initialized = true;
  }

  // Start the cluster if it is not already running. If the port we want is
  // held by an unrelated service, fall through to the next free port.
  // The pg log file is unique per data directory: two clusters on one machine
  // (e.g. dev .sana-db + packaged userData, or two versions side by side) may
  // briefly target the same port, and pg_ctl fails with "Permission denied"
  // when another postmaster already holds an identically-named log file open.
  const dirTag = crypto.createHash('sha1').update(dataDir.toLowerCase()).digest('hex').slice(0, 8);
  const logfile = path.join(os.tmpdir(), `sana-pg-${port}-${dirTag}.log`);
  tl(`provision: pg_ctl status for ${dataDir}: running=${await pgCtlStatus(dataDir)}`);
  if (!(await pgCtlStatus(dataDir))) {
    let started = false;
    for (let attempt = 0; attempt < PORTS_TO_TRY && !started; attempt += 1) {
      const fallbackLog = attempt === 0 ? logfile : path.join(os.tmpdir(), `sana-pg-${port + attempt}-${dirTag}.log`);
      try {
        tl(`provision: starting postmaster on port ${port} (attempt ${attempt + 1})`);
        await runBin('pg_ctl.exe', [
          'start',
          '-D', dataDir,
          '-l', fallbackLog,
          '-w',
          '-t', String(Math.ceil(START_TIMEOUT_MS / 1000)),
          '-o', `-p ${port} -h 127.0.0.1 -c listen_addresses=127.0.0.1 -c logging_collector=off`,
        ], { logger: tl });
      } catch (err) {
        // Port held by something else — try the next free port. pg_ctl's own
        // message for this is often just "could not start server" (localized),
        // so also sniff the server log where the real bind error lands.
        const msg = String(err?.message || '').toLowerCase();
        if (msg.includes('address already in use') ||
            msg.includes('another server might be running') ||
            logShowsBindFailure(fallbackLog)) {
          tl(`provision: port ${port} busy (see ${fallbackLog}) → picking next free port`);
          port = await pickFreePort(port + 1);
          continue;
        }
        throw err;
      }
      started = await pgCtlStatus(dataDir);
      if (!started) {
        // pg_ctl said started but the pid file gate disagrees; bump once more.
        tl(`provision: pid-file gate not met on port ${port} → next port`);
        port = await pickFreePort(port + 1);
      }
    }
    if (!(await pgCtlStatus(dataDir))) {
      throw new Error(`PostgreSQL did not start on port ${port}; see ${logfile}`);
    }
    if (port !== Number(existing?.port)) {
      // Port changed (conflict) — persist so later launches stay consistent.
      writeConfig(configFile, { ...existing, port, dataDir });
    }
  }
  const pid = postmasterPidOf(dataDir);
  tl(`provision: postmaster up — port ${port}, pid ${pid ?? 'n/a'}, log ${logfile}`);

  // Create role + database (idempotent).
  tl('provision: creating sana_app role + sana database');
  const sup = new Pool({
    connectionString: `postgresql://postgres:${encodeURIComponent(superPassword)}@127.0.0.1:${port}/postgres`,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });
  try {
    const { rows } = await sup.query(`SELECT 1 AS e FROM pg_roles WHERE rolname = 'sana_app'`);
    if (rows.length === 0) {
      await sup.query(
        `CREATE ROLE sana_app LOGIN PASSWORD ${quoteLiteral(appPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE`
      );
    } else {
      await sup.query(`ALTER ROLE sana_app WITH LOGIN PASSWORD ${quoteLiteral(appPassword)}`);
    }
    await sup.query('ALTER ROLE sana_app SET search_path = public');
    const db = await sup.query(`SELECT 1 AS e FROM pg_database WHERE datname = 'sana'`);
    if (db.rows.length === 0) {
      await sup.query('CREATE DATABASE sana OWNER sana_app');
    }
  } finally {
    await sup.end();
  }
  tl('provision: role + database ok');

  // Apply migrations once, tracked idempotently.
  const url = `postgresql://sana_app:${encodeURIComponent(appPassword)}@127.0.0.1:${port}/sana`;
  const appPool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 10_000 });
  try {
    await appPool.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (file text PRIMARY KEY, applied_at timestamptz DEFAULT now())'
    );
    const applied = new Set(
      (await appPool.query('SELECT file FROM schema_migrations')).rows.map((r) => r.file)
    );
    const files = fs
      .readdirSync(migrationDir())
      .filter((f) => f.endsWith('.sql'))
      .sort();
    tl(`provision: migrations dir ${migrationDir()} — ${files.length} file(s), ${applied.size} already applied`);
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationDir(), file), 'utf8');
      await appPool.query(sql);
      await appPool.query('INSERT INTO schema_migrations (file) VALUES ($1)', [file]);
      tl(`provision: applied migration ${file}`);
    }
  } finally {
    await appPool.end();
  }

  writeConfig(configFile, {
    port,
    dataDir,
    appPassword,
    superPassword,
    schemaVersion: 2,
  });

  currentCluster = { port, dataDir, url };
  tl(`provision: ready — ${redactedUrl(port, 'sana')} (data dir ${dataDir})`);
  return { url, port, dataDir };
}

/** Stop the embedded cluster (best-effort; called on app quit). */
export async function stopEmbeddedDb() {
  const cluster = currentCluster;
  if (!cluster) return;
  try {
    await runBin('pg_ctl.exe', ['stop', '-D', cluster.dataDir, '-m', 'fast'], { timeout: 20_000 });
  } catch (err) {
    console.warn('[sana] graceful stop failed, forcing immediate stop:', err?.message);
    try {
      await runBin('pg_ctl.exe', ['stop', '-D', cluster.dataDir, '-m', 'immediate'], { timeout: 20_000 });
    } catch (err2) {
      console.warn('[sana] stop could not reach postmaster:', err2?.message);
    }
  }
  currentCluster = null;
}