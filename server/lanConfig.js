// server/lanConfig.js
// =
// Persistent per-install configuration for LAN mode. In packaged builds the
// file lives in the Electron userData dir (path injected by main.js via
// SANA_CONFIG_FILE). In dev it falls back to ~/.sana/app-config.json.
//
// Shape:
//   {
//     mode: 'single' | 'server' | 'client',   // how this computer uses Sana
//     serverId: uuid,                         // stable identity (server mode)
//     pairingCode: 'A1B2C3',                  // shown by the server UI
//     serverAddress: 'http://192.168.1.50:4100', // client mode target
//     deviceToken: '...',                     // client mode pairing secret
//     deviceName: 'Reception PC',             // client mode human name
//     clientClinicId: uuid,                   // clinic the client paired with
//     autostart: false
//   }

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function lanConfigPath(baseDir) {
  if (process.env.SANA_CONFIG_FILE) return process.env.SANA_CONFIG_FILE;
  if (baseDir) return path.join(baseDir, 'app-config.json');
  return path.join(os.homedir(), '.sana', 'app-config.json');
}

export function readLanConfig() {
  const file = lanConfigPath();
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    // A missing file is a normal first run; do not resurrect a stale .bak.
    if (err?.code === 'ENOENT') return null;
    // A force-close can truncate the main file. Fall back to the last known
    // good copy instead of treating the whole config (including the license
    // ledger) as missing.
    try {
      return JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8'));
    } catch {
      return null;
    }
  }
}

export function writeLanConfig(cfg) {
  const file = lanConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(cfg, null, 2);

  // Keep a backup of the last valid file. Validate before copying so a corrupt
  // main file can never overwrite a good .bak.
  try {
    const previous = fs.readFileSync(file, 'utf8');
    JSON.parse(previous);
    fs.writeFileSync(`${file}.bak`, previous, { mode: 0o600 });
  } catch {
    // first write, or the current file is already corrupt — keep .bak as-is
  }

  // Write to a temp file and rename so a crash mid-write cannot leave a
  // truncated app-config.json.
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function generatePairCode() {
  // Short, human-readable code that still carries randomness.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += alphabet[crypto.randomInt(alphabet.length)];
  }
  return code;
}

// ── License ledger ─────────────────────────────────────────────────────────
// Server-side record of license IDs that were genuinely provisioned on THIS
// install, bound to the device fingerprints the renderer activated with.
// POST /auth/license validates against this ledger (plus the clinics table)
// instead of trusting an arbitrary client-supplied UUID. The ledger lives in
// the same per-install config file as devices/pairing, so it survives a DB
// reinstall and cannot be seeded over the network API.
//
// `fingerprints` keeps every machine that activated this license on this
// install (the Supabase limit decides how many are allowed). The legacy
// `fingerprint` field mirrors the most recent one for older readers.

export function readLicensedClinics() {
  const cfg = readLanConfig();
  return Array.isArray(cfg?.licensedClinics) ? cfg.licensedClinics : [];
}

export function registerLicensedClinic(entry) {
  const cfg = readLanConfig() || {};
  const list = Array.isArray(cfg.licensedClinics) ? cfg.licensedClinics : [];
  const idx = list.findIndex((e) => e?.license_id === entry.license_id);
  const previous = idx >= 0 ? list[idx] : null;

  const fingerprints = new Set(
    [
      ...(Array.isArray(previous?.fingerprints) ? previous.fingerprints : []),
      previous?.fingerprint,
      entry.fingerprint,
    ].filter((f) => typeof f === 'string' && f.length > 0)
  );

  const merged = {
    ...(previous || {}),
    ...entry,
    fingerprints: [...fingerprints],
  };
  // Keep the legacy single-value field in sync for older readers.
  merged.fingerprint = entry.fingerprint || previous?.fingerprint || null;

  if (idx >= 0) list[idx] = merged;
  else list.push(merged);
  cfg.licensedClinics = list;
  writeLanConfig(cfg);
  return merged;
}
