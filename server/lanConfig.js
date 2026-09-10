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
  } catch {
    return null;
  }
}

export function writeLanConfig(cfg) {
  const file = lanConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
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