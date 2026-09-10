// server/backup.js
// =
// Safe local backups of the clinic database.
//
// Uses pg_dump (shipped with the embedded PostgreSQL) in a portable custom
// format. Because PostgreSQL takes a consistent snapshot even while the API is
// serving writes, a backup never corrupts and never blocks the clinic. Backups
// land in <DATA_DIR>/backups, are named by timestamp, and are rotated to keep
// BACKUP_KEEP most recent copies. Restoration uses pg_restore against the same
// cluster (see restoreBackup).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

const KEEP = Number(process.env.BACKUP_KEEP) || 14;

function binDir() {
  if (process.env.SANA_DB_BIN) return process.env.SANA_DB_BIN;
  if (process.versions.electron && !process.defaultApp) {
    return path.join(process.resourcesPath, 'postgres', 'bin');
  }
  return path.join(APP_ROOT, 'vendor', 'postgres', 'bin');
}

export function backupDir() {
  const base = process.env.DATA_DIR || path.join(APP_ROOT, 'data');
  return path.join(base, 'backups');
}

function connectionString() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — cannot back up');
  return url;
}

function runCommand(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${path.basename(file)} exited ${code}: ${err.trim() || out.trim() || 'no output'}`));
    });
  });
}

export async function runBackup() {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `sana-backup-${stamp}.dump`);

  await runCommand(path.join(binDir(), 'pg_dump.exe'), [
    '--format=custom',
    '--blobs',
    '--no-owner',
    '--file', file,
    connectionString(),
  ]);
  await rotate(dir);
  return { file, size: fs.existsSync(file) ? fs.statSync(file).size : 0 };
}

/** Delete oldest backups beyond BACKUP_KEEP. */
export async function rotate(dir) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.dump') && f.startsWith('sana-backup-'));
  } catch {
    return;
  }
  files.sort(); // timestamp-prefixed filenames sort chronologically
  const extra = files.slice(0, Math.max(0, files.length - KEEP));
  for (const f of extra) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      /* best-effort */
    }
  }
}

/**
 * Restore a backup file into the running 'sana' database.
 * Drops and recreates the schema, so it must only be run offline / with
 * operator consent. Returns the pg_restore output.
 */
export async function restoreBackup(filePath) {
  return runCommand(path.join(binDir(), 'pg_restore.exe'), [
    '--clean',
    '--if-exists',
    '--no-owner',
    '--dbname', connectionString(),
    filePath,
  ]).then((r) => r);
}

export function listBackups() {
  const dir = backupDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.dump'))
      .map((f) => {
        const s = fs.statSync(path.join(dir, f));
        return { name: f, size: s.size, mtime: s.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

/** Schedule a backup every `intervalMs` after an initial backup. */
export function scheduleBackups({ initialDelayMs = 30_000, intervalMs = 6 * 60 * 60 * 1000 } = {}) {
  if (process.env.SANA_DISABLE_BACKUPS === '1') return null;
  const tick = () => {
    runBackup().catch((err) => console.warn('[backup] failed:', err?.message));
  };
  const initial = setTimeout(tick, initialDelayMs);
  const interval = setInterval(tick, intervalMs);
  return {
    stop() {
      clearTimeout(initial);
      clearInterval(interval);
    },
  };
}