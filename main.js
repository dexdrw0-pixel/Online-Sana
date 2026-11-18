import { app, BrowserWindow, shell, ipcMain, dialog, Menu } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { openDatabase } from './db/index.js';
import { startHttpTransport } from './server/transport/http.js';
import { registerIpcTransport } from './server/transport/ipc.js';
import {
  readLanConfig,
  writeLanConfig,
  generatePairCode,
  registerLicensedClinic,
} from './server/lanConfig.js';
import { startDiscoveryBeacon, scanForServers, localIPv4, DISCOVERY_PORT } from './server/discovery.js';
import { scheduleBackups } from './server/backup.js';
import crypto from 'node:crypto';
import { createStartupLogger } from './server/startupLog.js';
import { createLicenseStore } from './server/licenseStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// This branch is the Sana Cloud build: renderer -> Supabase only. Setting
// SANA_CLOUD=0 restores the old embedded-server boot for local debugging; the
// complete offline implementation lives untouched on `main`.
const CLOUD_MODE = process.env.SANA_CLOUD !== '0';

const isDev = !app.isPackaged;
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
const API_PORT = Number(process.env.API_PORT) || 4100;
// An entire boot (provision + API start + health) must never exceed this; past
// it we force the visible error state instead of leaving the spinner forever.
const STARTUP_TIMEOUT_MS = 120_000;

let mainWindow = null;
let discoveryBeacon = null;
let backupScheduler = null;
let ipcTransport = null;
let dbHandle = null;
let httpTransport = null;
let lastBootError = null;
let bootInFlight = false;
// The in-flight runBoot() promise. The watchdog can reject the race while the
// underlying boot is still running; this keeps that abandoned run observable so
// a manual Retry cannot start a second boot on top of it.
let bootRun = null;

// The loading/error screen ships unpackaged at the repo root and packaged as
// an extraResource under resourcesPath — one helper covers both.
function loadingHtmlPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'loading.html')
    : path.join(__dirname, 'loading.html');
}

// ── Persistent startup log ───────────────────────────────────────────────────
// Lives in userData/logs/startup-<date>.log so a stuck first launch on a clean
// offline PC always leaves a traceable file: version, packaged mode, paths,
// PIDs, spawn/exit codes, stdout/stderr, error stacks and readiness.
const slog = createStartupLogger(path.join(app.getPath('userData'), 'logs'));
slog.log('=== Sana Clinic Dashboard startup ===');
slog.log('app version:', app.getVersion(), '| isPackaged:', app.isPackaged);
slog.log('execPath:', process.execPath);
slog.log('resourcesPath:', process.resourcesPath);
slog.log('platform:', process.platform, '| node:', process.versions.node, '| electron:', process.versions.electron);
slog.log('startup log file:', slog.file);

process.on('uncaughtException', (err) => {
  slog.error('uncaughtException:', err?.stack || err);
});
process.on('unhandledRejection', (reason) => {
  slog.error('unhandledRejection:', reason instanceof Error ? reason.stack : reason);
});

// ── Config / mode ────────────────────────────────────────────────────────────
// The per-install LAN config decides whether this computer is the clinic
// server, a LAN client, or a standalone single-user machine. It lives in the
// userData dir and is created by the first-run setup screen.
function ensureServerConfig() {
  const existing = readLanConfig();
  if (existing?.serverId) return existing;
  const cfg = existing || {};
  cfg.serverId = crypto.randomUUID();
  cfg.mode = cfg.mode || null;
  if (cfg.mode === 'server' && !cfg.pairingCode) cfg.pairingCode = generatePairCode();
  writeLanConfig(cfg);
  return readLanConfig();
}

function buildRendererConfig(mode, cfg) {
  // Sana Cloud build: there is no local/LAN HTTP service at all. The renderer
  // talks straight to Supabase, so the historical base URLs and pairing fields
  // are empty and the first-run LAN role screen is never forced. The offline
  // build remains available on the untouched `main` branch.
  if (CLOUD_MODE) {
    return {
      mode: 'cloud',
      apiBase: '',
      fileBase: '',
      serverId: null,
      deviceToken: null,
      clinicName: null,
      autostart: false,
      needsSetup: false,
      lanAddress: null,
    };
  }

  // The renderer always talks to loopback for an embedded server; for a LAN
  // client the base is the paired clinic server's address.
  const apiBase =
    mode === 'client' && cfg?.serverAddress
      ? `${cfg.serverAddress}/api`
      : `http://127.0.0.1:${API_PORT}/api`;
  const fileBase =
    mode === 'client' && cfg?.serverAddress
      ? cfg.serverAddress
      : `http://127.0.0.1:${API_PORT}`;

  return {
    mode: mode || null,
    apiBase,
    fileBase,
    // For client machines this is the *paired clinic server's* id (used to
    // detect "wrong server" in the connection banner); for server/single it is
    // this machine's own identity.
    serverId: mode === 'client' ? cfg?.clientServerId || null : cfg?.serverId || null,
    // Client-only pairing state (what clinic server this machine is attached to)
    deviceToken: cfg?.deviceToken || null,
    clinicName: cfg?.clinicName || null,
    autostart: !!cfg?.autostart,
    needsSetup: !mode,
    lanAddress: mode === 'server' ? localIPv4() : null,
  };
}

// ── IPC (only available in Electron, never in the Vite dev browser) ─────────
function registerIpc() {
  // Initial config the renderer reads on boot (setup gate + API base).
  ipcMain.on('sana:get-config', (event) => {
    const cfg = readLanConfig() || {};
    event.returnValue = buildRendererConfig(cfg.mode, cfg);
  });

  // First-run role choice. Writes the config then relaunches so the chosen
  // mode takes effect cleanly (server provisioning happens at startup).
  ipcMain.handle('sana:apply-mode', async (_event, payload) => {
    const { mode, serverAddress, deviceToken, serverId, autostart } = payload || {};
    const cfg = readLanConfig() || {};
    cfg.serverId = cfg.serverId || crypto.randomUUID();
    cfg.mode = mode;
    cfg.autostart = !!autostart;
    if (mode === 'server') {
      if (!cfg.pairingCode) cfg.pairingCode = generatePairCode();
      // Best effort: Public-profile networks (hotspots) block inbound by
      // default, so open the API + discovery ports before relaunching.
      void ensureFirewallRules();
    } else if (mode === 'client') {
      cfg.serverAddress = serverAddress;
      cfg.deviceToken = deviceToken;
      // The server we are paired with — its id, not ours. Lets the UI detect
      // if we later attach to the wrong clinic server.
      if (serverId) cfg.clientServerId = serverId;
    }
    writeLanConfig(cfg);
    // Release the lock before spawning the replacement, otherwise the new
    // process can lose the single-instance race and exit immediately.
    app.releaseSingleInstanceLock();
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  // Server-side presets for the setup screen (generated, not readable before).
  ipcMain.handle('sana:prepare-server', async () => {
    const cfg = readLanConfig() || {};
    const code = cfg.pairingCode || generatePairCode();
    cfg.pairingCode = code;
    writeLanConfig(cfg);
    return { pairingCode: code, lanAddress: localIPv4() };
  });

  ipcMain.handle('sana:scan', async () => scanForServers());

  ipcMain.handle('sana:set-autostart', async (_event, enabled) => {
    const cfg = readLanConfig() || {};
    cfg.autostart = !!enabled;
    writeLanConfig(cfg);
    applyAutostart(cfg.mode, cfg.autostart);
    return { ok: true };
  });

  ipcMain.handle('sana:status', async () => {
    const cfg = readLanConfig() || {};
    if (CLOUD_MODE) return { mode: 'cloud', serverId: null, autostart: false };
    return { mode: cfg.mode, serverId: cfg.serverId, autostart: !!cfg.autostart };
  });

  // Loading screen consults this to render the error state (and Retry).
  ipcMain.handle('sana:get-boot-error', async () => ({
    error: lastBootError,
    logPath: slog.file,
    booted: !lastBootError,
  }));

  // Re-runs the whole boot from the visible error screen. Idempotent — the
  // schema is applied on every open and the port listener retries on conflict.
  ipcMain.handle('sana:retry-boot', async () => {
    if (bootRun) return { ok: false, error: 'startup still in progress' };
    if (bootInFlight || !mainWindow) return { ok: false, error: 'boot already in progress' };
    const cfg = readLanConfig() || {};
    if (CLOUD_MODE) return { ok: true, error: null, booted: true };
    if (cfg.mode === 'client') return { ok: false, error: 'client mode needs no local boot' };
    bootInFlight = true;
    try {
      lastBootError = null;
      slog.log('boot retry requested');
      await bootWithTimeout(mainWindow, cfg.mode || 'single');
      slog.log('boot retry succeeded');
      return { ok: true };
    } catch (err) {
      lastBootError = err?.message || String(err);
      await showBootError(mainWindow, err);
      return { ok: false, error: lastBootError };
    } finally {
      bootInFlight = false;
    }
  });

  // Offline document printing: render self-contained HTML to PDF via a hidden
  // window (no network, no native deps), then a save dialog.
  ipcMain.handle('sana:print-pdf', async (_event, payload) => {
    const { html, filename } = payload || {};
    if (!html || typeof html !== 'string') return { ok: false, error: 'empty document' };
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    try {
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save document',
        defaultPath: filename || 'document.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const fs = await import('node:fs');
      fs.writeFileSync(filePath, pdf);
      slog.log('pdf saved:', filePath);
      return { ok: true, path: filePath };
    } catch (err) {
      slog.error('print-pdf failed:', err?.message);
      return { ok: false, error: err?.message || 'print failed' };
    } finally {
      if (!win.isDestroyed()) win.close();
    }
  });

  // Records an activated license in the server-side ledger (app-config.json)
  // BEFORE /auth/license is called over the network. This is the trusted seed
  // for the mirror endpoint: it only ever accepts license IDs the embedded
  // app itself registered here — a raw HTTP call with an arbitrary UUID can
  // never mint a session.
  ipcMain.handle('sana:register-license', async (_event, payload) => {
    const licenseId = String(payload?.license_id || '').trim();
    const fingerprint = String(payload?.fingerprint || '').trim();
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(licenseId) || fingerprint.length < 16) {
      return { ok: false, error: 'invalid license or fingerprint' };
    }
    try {
      registerLicensedClinic({
        license_id: licenseId,
        fingerprint,
        clinic_name: String(payload.clinic_name || '').trim() || null,
        owner_name: String(payload.owner_name || '').trim() || null,
        plan: payload.plan === 'premium' ? 'premium' : 'basic',
      });
      slog.log('license registered:', licenseId);
      return { ok: true };
    } catch (err) {
      slog.error('register-license failed:', err?.message);
      return { ok: false, error: err?.message || 'failed to register license' };
    }
  });

  // Encrypted at-rest license cache (server/licenseStore.js). The renderer uses
  // these instead of writing `sana_license` to localStorage, so the expiry is
  // not stored as plain text and cannot be hand-edited into a later date.
  const licenseStore = createLicenseStore(app.getPath('userData'));
  ipcMain.handle('sana:license:get', async () => {
    const result = await licenseStore.load();
    if (!result.ok) {
      // Tampered blob, or a cache encrypted under a different Windows
      // account/machine. The renderer treats this as "no cached license".
      slog.warn('license cache unreadable:', result.error);
    }
    return result;
  });
  ipcMain.handle('sana:license:set', async (_event, payload) => {
    const result = licenseStore.save(payload);
    if (!result.ok) {
      slog.error('license cache save failed:', result.error);
    } else if (!result.encrypted) {
      slog.warn('license cache saved WITHOUT OS encryption (safeStorage unavailable)');
    }
    return result;
  });
  ipcMain.handle('sana:license:clear', async () => licenseStore.clear());
}

function applyAutostart(mode, enabled) {
  if (process.platform !== 'win32' || !enabled || mode !== 'server') {
    if (mode !== 'server') return;
  }
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: ['--autostart'],
  });
}

// ── Firewall (server mode) ───────────────────────────────────────────────────
// Phone hotspots and guest networks show up as "Public" in Windows, which
// blocks inbound traffic by default — that's why the clinic server is
// unreachable from a second laptop on a hotspot. When a machine becomes the
// server we create inbound rules (TCP API + UDP discovery) on all profiles.
// The helper script self-elevates via UAC, so the first server setup shows one
// permission prompt; afterwards the rules persist and no prompt reappears.
async function firewallRuleExists(name) {
  return new Promise((resolve) => {
    execFile(
      'netsh',
      ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => resolve(!err && String(stdout || '').includes(name))
    );
  });
}

async function ensureFirewallRules() {
  if (process.platform !== 'win32') return;
  try {
    const [api, discovery] = await Promise.all([
      firewallRuleExists('SanaClinicServerAPI'),
      firewallRuleExists('SanaClinicDiscovery'),
    ]);
    if (api && discovery) return;

    const script = app.isPackaged
      ? path.join(process.resourcesPath, 'firewall.ps1')
      : path.join(__dirname, 'scripts', 'firewall.ps1');
    await new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-File', script,
          '-Port', String(API_PORT),
          '-DiscoveryPort', String(DISCOVERY_PORT),
        ],
        { windowsHide: true }
      );
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    });
    console.log('[sana] firewall rules ensured');
  } catch (err) {
    console.warn('[sana] firewall setup skipped:', err?.message);
  }
}

// ── Local API server ─────────────────────────────────────────────────────────
// The dashboard owns its database as a single SQLite file in the per-user data
// dir (no server process, no postgres). The HTTP transport runs directly in the
// Electron main process and is the renderer's API during Phase 3 (the IPC
// transport is registered alongside and switch over happens in Phase 4).
//
// startLocalServer is idempotent: it tears down any previous listener/DB first,
// so a failed boot followed by Retry (or a mode relaunch) can never double-bind
// the API port or leak an open database handle.
function stopLocalServer() {
  ipcTransport?.remove?.();
  ipcTransport = null;
  try {
    httpTransport?.shutdown?.();
  } catch {
    /* best effort */
  }
  httpTransport = null;
  try {
    dbHandle?.close?.();
  } catch {
    /* best effort */
  }
  dbHandle = null;
}

async function startLocalServer(bindHost) {
  stopLocalServer();
  const userData = app.getPath('userData');
  const dataDir = path.join(userData, 'data');
  // All writable app data lives under userData/data and must never resolve
  // inside the archive. Point SANA_DB_DIR (db/index.js dataDir() -> SQLite +
  // patient_files) and DATA_DIR (server/backup.js) at the same place. Without
  // SANA_DB_DIR set, dataDir() falls back to APP_ROOT/.sana-db, which in a
  // packaged build is app.asar/.sana-db — a path whose app.asar component is a
  // regular FILE, so any mkdirSync/open beneath it fails with ENOTDIR.
  process.env.SANA_DB_DIR = process.env.SANA_DB_DIR || dataDir;
  process.env.DATA_DIR = process.env.DATA_DIR || dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.API_PORT = String(API_PORT);
  process.env.API_HOST = bindHost;
  process.env.SANA_MODE = process.env.SANA_MODE || 'single';

  const sqlitePath = path.join(userData, 'data', 'sana.sqlite');
  const logger = (msg) => slog.log(String(msg).replace(/\s+/g, ' '));
  dbHandle = openDatabase({ file: sqlitePath, logger });
  slog.log(`SQLite open: ${sqlitePath}`);
  slog.log(`data dir: ${dataDir}`);

  const mode = process.env.SANA_MODE;
  const cfg = readLanConfig() || {};
  const ctx = {
    serverMode: mode,
    port: API_PORT,
    hostname: localIPv4(),
    serverId: cfg.serverId || null,
    clinicName: cfg.clinicName || null,
    pairingCode: cfg.pairingCode || null,
  };

  httpTransport = startHttpTransport({
    db: dbHandle,
    ctx,
    host: bindHost,
    port: API_PORT,
    logger: (msg) => slog.log(String(msg)),
  });
  // waitForApi() only proves that *something* answers on this port. If our own
  // listener failed to bind (EADDRINUSE), that something is another process —
  // possibly another Sana instance. Fail the boot here instead of silently
  // using a server this process does not own.
  await new Promise((resolve, reject) => {
    const server = httpTransport.server;
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });
  ipcTransport = registerIpcTransport({ db: dbHandle, ctx, logger: slog });

  await waitForApi(API_PORT, 30_000);
  slog.log(`API healthy: http://127.0.0.1:${API_PORT}/api/health`);
}

// Simple loopback health poll so the renderer never mounts against a half-open
// port (the very first provision can take several seconds on old hardware).
async function waitForApi(port, timeoutMs) {
  const { default: http } = await import('node:http');
  const deadline = Date.now() + timeoutMs;
  const attempt = () =>
    new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 2000 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
  for (;;) {
    if (await attempt()) return;
    if (Date.now() > deadline) throw new Error(`API server did not become healthy on port ${port}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

// In server mode, keep the discovery beacon's clinic name fresh by polling the
// loopback health endpoint (the name is filled once the owner signs up).
function startDiscoveryWithName() {
  const cfg = readLanConfig() || {};
  discoveryBeacon = startDiscoveryBeacon({
    name: cfg.clinicName || 'Sana Clinic',
    id: cfg.serverId,
    port: API_PORT,
  });
  const refresh = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${API_PORT}/api/health`);
      const data = await res.json();
      if (data?.clinicName) discoveryBeacon?.setName(data.clinicName);
    } catch {
      /* ignore — name stays as-is */
    }
  };
  refresh();
  const interval = setInterval(refresh, 15_000);
  interval.unref?.();
}

async function createWindow() {
  const userData = app.getPath('userData');
  // Config file lives in the per-user data dir; reading/writing it must always
  // target this path, never the dev fallback under the home dir.
  process.env.SANA_CONFIG_FILE = path.join(userData, 'app-config.json');
  ensureServerConfig();
  const cfg = readLanConfig() || {};
  const mode = CLOUD_MODE ? 'cloud' : cfg.mode;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0a0f1a',
    title: 'Sana — Clinic Dashboard',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });

  // Recover once from a failed load or renderer crash. Without this the window
  // stays blank until the user closes and relaunches the app.
  let recoveryAttempts = 0;
  const recover = (reason) => {
    if (recoveryAttempts >= 1) return;
    recoveryAttempts += 1;
    slog.error('renderer recovery reload:', reason);
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.reload();
    }
  };

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    slog.error('did-fail-load:', errorCode, errorDescription, '| url:', validatedURL);
    // -3 is ERR_ABORTED (an intentional navigation); ignore it.
    if (isMainFrame !== false && errorCode !== -3) recover(`did-fail-load ${errorCode}`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    slog.error('render-process-gone:', JSON.stringify(details));
    recover('render-process-gone');
  });
  mainWindow.on('unresponsive', () => {
    slog.error('unresponsive');
    recover('unresponsive');
  });

  // Open external links in the system browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    // Dev mode still owns its database: `npm run electron:*` loads the Vite
    // dev server, so we boot the embedded SQLite + HTTP transport the same way
    // the packaged app does, then load the dev URL instead of dist/index.html.
    // LAN client machines keep no local server (the renderer reaches the clinic
    // server over the network and the UI owns health gating). Cloud builds
    // likewise own no local database or HTTP transport.
    if (CLOUD_MODE || mode === 'client') {
      await mainWindow.loadURL(VITE_DEV_SERVER_URL);
      return;
    }
    bootInFlight = true;
    try {
      await bootWithTimeout(mainWindow, mode || 'single');
      lastBootError = null;
    } catch (err) {
      lastBootError = err?.message || String(err);
      await showBootError(mainWindow, err);
    } finally {
      bootInFlight = false;
    }
    return;
  }

  // Loading screen + error screen live next to the bundled binaries.
  const appHtml = path.join(__dirname, 'dist', 'index.html');

  if (CLOUD_MODE || mode === 'client') {
    // LAN client: no embedded database, no API server on this machine. The
    // renderer talks to the clinic server over the network, so we boot the SPA
    // straight away (health gating happens in the UI's connection banner).
    // Cloud build: same — Supabase is the only backend.
    await mainWindow.loadFile(appHtml);
    return;
  }

  // server | single: provision + run the API, then mount the SPA.
  bootInFlight = true;
  try {
    await bootWithTimeout(mainWindow, mode || 'single');
    lastBootError = null;
  } catch (err) {
    lastBootError = err?.message || String(err);
    await showBootError(mainWindow, err);
  } finally {
    bootInFlight = false;
  }
}

// server | single boot, idempotent. Called from createWindow and from the
// loading screen's Retry button. SQLite open + transport start are cheap and
// safe to re-run (schema apply is idempotent).
async function runBoot(mainWindow, mode) {
  await mainWindow.loadFile(loadingHtmlPath());

  const bindHost = mode === 'server' ? '0.0.0.0' : '127.0.0.1';
  process.env.SANA_MODE = mode;
  await startLocalServer(bindHost);

  if (mode === 'server') {
    startDiscoveryWithName();
    backupScheduler = scheduleBackups(dbHandle, { logger: slog });
    applyAutostart(mode, readLanConfig()?.autostart);
    // Fire-and-forget: open ports in Windows Firewall if not already present.
    // The prompt is only shown once (on first server setup).
    void ensureFirewallRules();
  } else {
    // Single-user machines also keep a rotating snapshot, off by default.
    if (process.env.SANA_BACKUPS !== '0') {
      backupScheduler = scheduleBackups(dbHandle, { logger: slog });
    }
  }

  if (isDev) {
    await mainWindow.loadURL(VITE_DEV_SERVER_URL);
    slog.log('SPA mounted (vite dev)');
  } else {
    await mainWindow.loadFile(path.join(__dirname, 'dist', 'index.html'));
    slog.log('SPA mounted (dist/index.html)');
  }
}

// Hard watchdog: even a wedged initdb/pg_ctl must end in a visible error, not
// an eternal spinner. Transient first-attempt failures (AV warm-up, port
// release timing, orphan reuse) are retried silently before any error screen —
// on a clean PC the first launch must not look broken. Retries are generous so
// the "couldn't start" screen only appears after a genuinely sustained failure.
const BOOT_RETRY_ATTEMPTS = 8;
const BOOT_RETRY_DELAY_MS = 3000;
async function bootWithTimeout(mainWindow, mode) {
  let lastErr = null;
  for (let attempt = 1; attempt <= BOOT_RETRY_ATTEMPTS; attempt += 1) {
    slog.log(`boot attempt ${attempt}/${BOOT_RETRY_ATTEMPTS}`);
    let timer;
    const watchdog = new Promise(
      (_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Startup did not finish within ${Math.round(STARTUP_TIMEOUT_MS / 1000)}s. See the startup log for the exact failure.`)),
          STARTUP_TIMEOUT_MS
        );
      }
    );
    try {
      const run = runBoot(mainWindow, mode);
      bootRun = run;
      // Clear the guard as soon as the underlying boot settles, even if the
      // watchdog already won the race.
      const settle = () => {
        if (bootRun === run) bootRun = null;
      };
      run.then(settle, settle);
      await Promise.race([run, watchdog]);
      if (attempt > 1) slog.log(`boot succeeded on attempt ${attempt}`);
      return;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      slog.error(`boot attempt ${attempt} failed:`, err?.message);
      // The watchdog fired while runBoot is still alive. Retrying now would
      // start a second boot (stopLocalServer/openDatabase/loadFile) on top of
      // the abandoned one. Show the error screen; the user can Retry.
      if (err?.message?.startsWith('Startup did not finish')) break;
      if (attempt < BOOT_RETRY_ATTEMPTS) {
        slog.log(`waiting ${BOOT_RETRY_DELAY_MS}ms before retry`);
        await new Promise((r) => setTimeout(r, BOOT_RETRY_DELAY_MS));
      }
    }
  }
  throw lastErr;
}

// Render the visible error state (the loading.html page) with the reason and
// the log file path, and never leave the loop.
async function showBootError(mainWindow, err) {
  const msg = err?.message || String(err || 'Unknown startup error');
  slog.error('boot failed:', err?.stack || msg);
  try {
    await mainWindow.loadFile(loadingHtmlPath(), {
      query: {
        error: encodeURIComponent(msg),
        logfile: encodeURIComponent(slog.file || ''),
      },
    });
  } catch (loadErr) {
    slog.error('error screen failed to load:', loadErr?.message);
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
}

// A second launch must focus the existing window instead of starting a second
// embedded server/database against the same userData directory. Without this,
// the new process can hit EADDRINUSE and then silently boot against the first
// process's API (waitForApi only checks for any HTTP 200 on the port).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    registerIpc();
    // Always remove the native application menu (File, View, ...). The app is
    // fully self-contained and the menu bar is never needed.
    Menu.setApplicationMenu(null);
    try {
      await createWindow();
    } catch (err) {
      // createWindow can reject before a window exists (e.g. config write
      // failure). Surface it instead of leaving the app silently windowless.
      slog.error('createWindow failed:', err?.stack || err);
      dialog.showErrorBox('Sana failed to start', err?.message || String(err));
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Stop transports and close the SQLite database cleanly with the app.
app.on('will-quit', () => {
  discoveryBeacon?.close();
  backupScheduler?.stop?.();
  ipcTransport?.remove?.();
  try {
    httpTransport?.shutdown?.();
  } catch {
    /* best effort */
  }
  try {
    dbHandle?.close?.();
  } catch {
    /* best effort */
  }
});