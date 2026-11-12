// server/licenseStore.js
// Encrypted at-rest cache for the activated license (license id, expiry, plan,
// clinic info). The renderer no longer keeps `sana_license` as plaintext in
// localStorage: the blob is written here by the main process and protected
// with Electron's safeStorage (DPAPI on Windows).
//
// What this buys:
//   - the file is not human-readable and cannot be hand-edited into a later
//     expiry date (tampering makes decryption fail);
//   - it is bound to the current Windows user account, so copying the file to
//     another PC/profile does not transfer a working license.
//
// What it does NOT buy: a process running as the same Windows user can still
// ask the OS to decrypt it (or simply run the app), so this is protection
// against casual reading/editing and file theft, not against a determined
// local user. The authoritative expiry remains server-side in Supabase.
import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';

const FILE_NAME = 'license.dat';
const TMP_NAME = 'license.dat.tmp';
const MAX_BYTES = 16 * 1024;
// 1 = DPAPI-encrypted, 0 = plaintext fallback (only if the OS keychain is
// unavailable, so a clinic is never locked out by a missing encryption API).
const TAG_ENCRYPTED = 1;
const TAG_PLAINTEXT = 0;

// A virus scanner or backup agent can briefly hold the file open at boot,
// which surfaces as EBUSY/EPERM. Treating that as "no license" would drop a
// working clinic onto the activation screen, so transient errors are retried.
const TRANSIENT_READ_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN']);
const READ_ATTEMPTS = 4;
const READ_RETRY_DELAY_MS = 120;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function encryptionAvailable() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function createLicenseStore(dir) {
  const file = path.join(dir, FILE_NAME);
  const tmp = path.join(dir, TMP_NAME);

  /** @returns {Promise<{ ok: boolean, data?: object|null, encrypted?: boolean, error?: string }>} */
  async function load() {
    let raw = null;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = fs.readFileSync(file);
        break;
      } catch (err) {
        if (err?.code === 'ENOENT') return { ok: true, data: null };
        if (attempt + 1 < READ_ATTEMPTS && TRANSIENT_READ_CODES.has(err?.code)) {
          await sleep(READ_RETRY_DELAY_MS * (attempt + 1));
          continue;
        }
        return { ok: false, error: 'read-failed' };
      }
    }
    if (raw.length === 0) return { ok: true, data: null };

    const tag = raw[0];
    const body = raw.subarray(1);
    try {
      if (tag === TAG_ENCRYPTED) {
        if (!encryptionAvailable()) return { ok: false, error: 'encryption-unavailable' };
        const json = safeStorage.decryptString(body);
        const data = JSON.parse(json);
        if (!isPlainObject(data)) return { ok: false, error: 'invalid-payload' };
        return { ok: true, data, encrypted: true };
      }
      if (tag === TAG_PLAINTEXT) {
        const data = JSON.parse(body.toString('utf8'));
        if (!isPlainObject(data)) return { ok: false, error: 'invalid-payload' };
        return { ok: true, data, encrypted: false };
      }
      return { ok: false, error: 'unknown-format' };
    } catch {
      // Tampered, truncated or encrypted by another user/machine.
      return { ok: false, error: 'decrypt-failed' };
    }
  }

  /** @returns {{ ok: boolean, encrypted: boolean, error?: string }} */
  function save(data) {
    if (!isPlainObject(data)) return { ok: false, encrypted: false, error: 'invalid-payload' };
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json, 'utf8') > MAX_BYTES) {
      return { ok: false, encrypted: false, error: 'payload-too-large' };
    }

    const encrypted = encryptionAvailable();
    let buf;
    try {
      buf = encrypted
        ? Buffer.concat([Buffer.from([TAG_ENCRYPTED]), safeStorage.encryptString(json)])
        : Buffer.concat([Buffer.from([TAG_PLAINTEXT]), Buffer.from(json, 'utf8')]);
    } catch {
      return { ok: false, encrypted: false, error: 'encrypt-failed' };
    }

    try {
      fs.mkdirSync(dir, { recursive: true });
      // Temp + rename so a crash mid-write can never leave a half file that
      // would fail to decrypt on the next launch.
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, file);
      return { ok: true, encrypted };
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
      return { ok: false, encrypted: false, error: 'write-failed' };
    }
  }

  function clear() {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* best effort */
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return { ok: true };
  }

  return { file, load, save, clear };
}
