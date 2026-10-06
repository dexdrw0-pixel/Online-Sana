// db/index.js
// =============================================================================
// SQLite access layer for the Sana Clinic Dashboard. Replaces the old
// server/db.js (node-postgres pool) AND server/provision.js bootstrap: there is
// no server process, no port, and no embedded PostgreSQL anymore. The Electron
// main process (or a plain Node script) opens the database file directly with
// better-sqlite3.
//
// Usage (from the Electron main process):
//   import { openDatabase } from './db/index.js';
//   const db = openDatabase(); // dev default <root>/.sana-db/sana.sqlite
//
// The packaged main process passes an explicit path under app.getPath('userData'),
// mirroring the old provision dataDir() logic:
//   <SANA_DB_DIR env>  >  explicit { file } arg  >  <project>/.sana-db/sana.sqlite
//
// Helpers exported:
//   uuid(), nowIso()             application ids + timestamps (ISO-8601 UTC text)
//   openDatabase(opts)           open + PRAGMAs + apply schema (idempotent)
//   get/all/run/exists           thin prepared-statement helpers (params array or args)
//   Schema is applied from schema.sql on every open (IF NOT EXISTS).
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export * from './converters.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');

export const SQLITE_FILENAME = 'sana.sqlite';

/**
 * Directory that holds the SQLite database file. Parity with the old
 * provision.js dev default (<root>/.sana-db/); packaged builds override path
 * explicitly from Electron's userData dir (see openDatabase callers).
 */
export function dataDir() {
  if (process.env.SANA_DB_DIR) return path.resolve(process.env.SANA_DB_DIR);
  return path.join(APP_ROOT, '.sana-db');
}

/** Full path to the database file. */
export function sqliteFile() {
  return process.env.SANA_DB_SQLITE || path.join(dataDir(), SQLITE_FILENAME);
}

/** Fresh uuid for every TEXT primary key (replaces gen_random_uuid()). */
export function uuid() {
  return crypto.randomUUID();
}

/** Application timestamps in the format stored everywhere: ISO-8601 UTC text. */
export function nowIso() {
  return new Date().toISOString();
}

function writer(logger) {
  if (!logger) return () => {};
  if (typeof logger === 'function') return logger;
  if (typeof logger === 'object' && typeof logger.log === 'function') {
    return logger.log.bind(logger);
  }
  return () => {};
}

/** Apply db/schema.sql (idempotent via IF NOT EXISTS). Safe to call on boot. */
export function applySchema(db, logger) {
  const log = writer(logger);
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const before = Date.now();
  db.exec(sql);
  const tableCount = db
    .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get().c;
  log(`[db] schema applied (${tableCount} tables) in ${Date.now() - before}ms`);
}

/**
 * Open (or reuse) the SQLite database and make it ready for the app.
 * @param {object} options
 * @param {string} [options.file]  explicit .sqlite path (default: sqliteFile())
 * @param {boolean} [options.migrate] apply schema.sql on open (default true)
 * @param {object|Function} [options.logger] startup logger ({ log } or function)
 * @returns better-sqlite3 Database instance
 */
export function openDatabase(options = {}) {
  const { file = sqliteFile(), migrate = true, logger } = options;
  const log = writer(logger);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  log(`[db] opening ${file}`);

  const db = new Database(file);
  db.pragma('journal_mode = WAL');   // safe for more than one connection in-process
  db.pragma('foreign_keys = ON');    // must be per-connection; NOT on by default
  db.pragma('busy_timeout = 5000');  // wait out a competing writer instead of SQLITE_BUSY

  if (migrate) applySchema(db, logger);

  const version = db.prepare('SELECT sqlite_version() AS v').get().v;
  log(`[db] ready (SQLite ${version})`);
  return db;
}

// ── Thin prepared-statement helpers ──────────────────────────────────────────
// Accept either an array of params or plain varargs:
//   run(db, sql, [a, b])   ===   run(db, sql, a, b)

function bindArgs(params) {
  if (params.length === 1 && Array.isArray(params[0])) return params[0];
  return params;
}

/** Returns one row (or undefined). Supports RETURNING via .get(). */
export function get(db, sql, ...params) {
  const stmt = db.prepare(sql);
  const args = bindArgs(params);
  return args.length ? stmt.get(...args) : stmt.get();
}

/** Returns all rows. */
export function all(db, sql, ...params) {
  const stmt = db.prepare(sql);
  const args = bindArgs(params);
  return args.length ? stmt.all(...args) : stmt.all();
}

/** Runs a write; returns { changes, lastInsertRowid }. */
export function run(db, sql, ...params) {
  const stmt = db.prepare(sql);
  const args = bindArgs(params);
  return args.length ? stmt.run(...args) : stmt.run();
}

/** Convenience truthiness check for guard queries (rows.length === 0-style). */
export function exists(db, sql, ...params) {
  const stmt = db.prepare(sql);
  const args = bindArgs(params);
  return Boolean(args.length ? stmt.get(...args) : stmt.get());
}