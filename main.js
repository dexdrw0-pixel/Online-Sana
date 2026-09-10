import { app, BrowserWindow, shell, ipcMain, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { bootEmbeddedDb, stopEmbeddedDb } from './server/provision.js';
import {
  readLanConfig,
  writeLanConfig,
  generatePairCode,
} from './server/lanConfig.js';
import { startDiscoveryBeacon, scanForServers, localIPv4, DISCOVERY_PORT } from './server/discovery.js';
import { scheduleBackups } from './server/backup.js';
import crypto from 'node:crypto';
import { createStartupLogger } from './server/startupLog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isDev = !app.isPackaged;
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
const API_PORT = Number(process.env.API_PORT) || 4100;
// An entire boot (provision + API start + health) must never exceed this; past
// it we force the visible error state instead of leaving the spinner forever.
const STARTUP_TIMEOUT_MS = 120_000;

let mainWindow = null;
let discoveryBeacon = null;
let backupScheduler = null;
let lastBootError = null;
let bootInFlight = false;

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
    return { mode: cfg.mode, serverId: cfg.serverId, autostart: !!cfg.autostart };
  });

  // Loading screen consults this to render the error state (and Retry).
  ipcMain.handle('sana:get-boot-error', async () => ({
    error: lastBootError,
    logPath: slog.file,
    booted: !lastBootError,
  }));

  // Re-runs the whole boot from the visible error screen (idempotent — an
  // already-initialized cluster is just `pg_ctl start`ed again).
  ipcMain.handle('sana:retry-boot', async () => {
    if (bootInFlight || !mainWindow) return { ok: false, error: 'boot already in progress' };
    const cfg = readLanConfig() || {};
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
// In packaged builds the dashboard owns its database too: a bundled PostgreSQL
// cluster is provisioned inside the per-user data dir, then the Express server
// runs directly in the Electron main process. In dev the server + external
// PostgreSQL are started separately via `npm run server`.
async function startLocalServer(bindHost) {
  await loadBundledEnv();

  const userData = app.getPath('userData');
  process.env.DATA_DIR = process.env.DATA_DIR || path.join(userData, 'data');
  process.env.API_PORT = String(API_PORT);
  process.env.API_HOST = bindHost;

  // The embedded cluster owns the connection — never inherit .env's URL.
  delete process.env.DATABASE_URL;
  const db = await bootEmbeddedDb({
    dataDir: path.join(userData, 'pgdata'),
    configFile: path.join(userData, 'db-config.json'),
    logger: slog,
  });
  process.env.DATABASE_URL = db.url;
  slog.log(`embedded PostgreSQL ready: 127.0.0.1:${db.port} (data dir ${db.dataDir})`);

  await import('./server/index.js');
  await waitForApi(API_PORT, 30_000);
  slog.log(`API server healthy: http://127.0.0.1:${API_PORT}/api/health`);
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

// The *.env bundled with the app carries the server-only vars. DATA_DIR and
// DATABASE_URL are owned by the embedded provisioning and are never imported
// from the file. Vite's VITE_* renderer vars are stripped too. Already-present
// env vars win, so an operator-supplied configuration takes precedence.
async function loadBundledEnv() {
  try {
    const fs = await import('node:fs');
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (
        !trimmed ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('VITE_') ||
        trimmed.startsWith('DATABASE_URL') ||
        trimmed.startsWith('DATA_DIR') ||
        trimmed.startsWith('SANA_')
      ) {
        continue;
      }
      const eq = trimmed.indexOf('=');
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!key || process.env[key] !== undefined) continue;
      process.env[key] = value;
    }
  } catch (err) {
    console.warn('[sana] no bundled .env found:', err?.message);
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
  const mode = cfg.mode;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#0a0f1a',
    title: 'Sana — Clinic Dashboard',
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

  // Open external links in the system browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    await mainWindow.loadURL(VITE_DEV_SERVER_URL);
    return;
  }

  // Loading screen + error screen live next to the bundled binaries.
  const appHtml = path.join(__dirname, 'dist', 'index.html');

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    slog.error('did-fail-load:', errorCode, errorDescription, '| url:', validatedURL);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    slog.error('render-process-gone:', JSON.stringify(details));
  });

  if (mode === 'client') {
    // LAN client: no embedded database, no API server on this machine. The
    // renderer talks to the clinic server over the network, so we boot the SPA
    // straight away (health gating happens in the UI's connection banner).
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
// loading screen's Retry button. Distinguish "already running from an earlier
// attempt" is handled inside bootEmbeddedDb (reuses the initialized cluster).
async function runBoot(mainWindow, mode) {
  await mainWindow.loadFile(path.join(process.resourcesPath, 'loading.html'));

  const bindHost = mode === 'server' ? '0.0.0.0' : '127.0.0.1';
  process.env.SANA_MODE = mode;
  await startLocalServer(bindHost);

  if (mode === 'server') {
    startDiscoveryWithName();
    backupScheduler = scheduleBackups();
    applyAutostart(mode, readLanConfig()?.autostart);
    // Fire-and-forget: open ports in Windows Firewall if not already present.
    // The prompt is only shown once (on first server setup).
    void ensureFirewallRules();
  }

  await mainWindow.loadFile(path.join(__dirname, 'dist', 'index.html'));
  slog.log('SPA mounted (dist/index.html)');
}

// Hard watchdog: even a wedged initdb/pg_ctl must end in a visible error, not
// an eternal spinner. Transient first-attempt failures (AV warm-up, port
// release timing, orphan reuse) are retried silently before any error screen —
// on a clean PC the first launch must not look broken.
const BOOT_RETRY_ATTEMPTS = 3;
const BOOT_RETRY_DELAY_MS = 1500;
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
      await Promise.race([runBoot(mainWindow, mode), watchdog]);
      if (attempt > 1) slog.log(`boot succeeded on attempt ${attempt}`);
      return;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      slog.error(`boot attempt ${attempt} failed:`, err?.message);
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
    await mainWindow.loadFile(path.join(process.resourcesPath, 'loading.html'), {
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

app.whenReady().then(() => {
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Stop the embedded PostgreSQL cleanly with the app.
app.on('will-quit', () => {
  discoveryBeacon?.close();
  backupScheduler?.stop();
  stopEmbeddedDb();
});