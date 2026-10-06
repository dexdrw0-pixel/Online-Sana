// server/backup.js
// =============================================================================
// Safe local backups of the clinic SQLite database. Replaces the old pg_dump-
// based backup with SQLite's atomic VACUUM INTO (produces a consistent .sqlite
// copy). Because SQLite WAL mode allows concurrent readers during a write, the
// copy is taken at the moment VACUUM INTO opens the WAL, so the live app is
// never blocked.
//
// Backups land in <DATA_DIR>/backups, named by timestamp, and are rotated to
// keep BACKUP_KEEP most recent copies. Restoration replaces the live database
// file while the app is offline (operator-initiated).
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

const KEEP = Number(process.env.BACKUP_KEEP) || 14;

export function backupDir() {
  const base = process.env.DATA_DIR || path.join(APP_ROOT, 'data');
  return path.join(base, 'backups');
}

/**
 * Create a consistent backup copy of the running SQLite database using
 * VACUUM INTO. The `.sqlite` file is a standalone valid database that can be
 * opened with any SQLite tool or swapped in as the live database.
 */
export function runBackup(db) {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `sana-backup-${stamp}.sqlite`);
  try {
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  } catch (err) {
    try { fs.unlinkSync(file); } catch { /* best effort */ }
    throw err;
  }
  rotate(dir);
  return { file, size: fs.existsSync(file) ? fs.statSync(file).size : 0 };
}

/** Delete oldest backups beyond BACKUP_KEEP. */
function rotate(dir) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f.startsWith('sana-backup-'));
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
 * List available backups (name, size, mtime). Does NOT open the files.
 */
export function listBackups() {
  const dir = backupDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sqlite'))
      .map((f) => {
        const s = fs.statSync(path.join(dir, f));
        return { name: f, size: s.size, mtime: s.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

/**
 * Restore a backup by replacing the live database file. Must only be run
 * while the live app is shut down (the db file must not be open).
 * Returns basic metadata about the restored backup.
 */
export function restoreBackup(filePath, targetDbPath) {
  if (!fs.existsSync(filePath)) throw new Error('Backup file not found');
  fs.copyFileSync(filePath, targetDbPath);
  return { restored: true, size: fs.statSync(targetDbPath).size };
}

/** Schedule periodic backups. Returns { stop() }. */
export function scheduleBackups(db, { initialDelayMs = 30_000, intervalMs = 6 * 60 * 60 * 1000 } = {}) {
  if (process.env.SANA_DISABLE_BACKUPS === '1') return null;
  const tick = () => {
    try {
      runBackup(db);
    } catch (err) {
      console.warn('[backup] failed:', err?.message);
    }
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