// Preload script — the only bridge between the renderer and the main process.
// Exposes a small, deliberate API surface: the current runtime config (mode,
// API base, pairing state) plus the first-run role selection + LAN discovery.
// No Node/Electron internals are exposed directly.
const { contextBridge, ipcRenderer } = require('electron');

// read-only config snapshot taken synchronously at page load. `apiBase` /
// `fileBase` differ between modes (loopback for embedded servers, the clinic
// server's address for LAN clients), so apiClient.js prefers this over its
// build-time constant.
const CONFIG = ipcRenderer.sendSync('sana:get-config');

contextBridge.exposeInMainWorld('sanaDesktop', {
  platform: process.platform,
  isElectron: true,
  config: CONFIG,

  // First-run role selection: 'server' | 'client' | 'single'.
  applyMode: (payload) => ipcRenderer.invoke('sana:apply-mode', payload),

  // Server-mode presets (pairing code + this machine's LAN address).
  prepareServer: () => ipcRenderer.invoke('sana:prepare-server'),

  // UDP LAN scan for clinic servers (returns discovered candidates).
  scanServers: () => ipcRenderer.invoke('sana:scan'),

  // Toggle Windows auto-start (server mode).
  setAutostart: (enabled) => ipcRenderer.invoke('sana:set-autostart', enabled),

  // Current mode/serverId (for the Settings screen).
  getStatus: () => ipcRenderer.invoke('sana:status'),

  // Loading/error screen support: last boot error + persistent log path, and
  // an idempotent re-run of the local boot (the error screen's Retry button).
  getBootError: () => ipcRenderer.invoke('sana:get-boot-error'),
  retryBoot: () => ipcRenderer.invoke('sana:retry-boot'),

  // Offline document printing: self-contained HTML -> PDF file (save dialog).
  printPdf: (payload) => ipcRenderer.invoke('sana:print-pdf', payload),

  // Records an activated license in the server-side on-disk ledger so
  // POST /api/auth/license will accept it (the HTTP endpoint only mirrors
  // licenses provisioned for this install). No-op on invalid input.
  registerLicense: (payload) => ipcRenderer.invoke('sana:register-license', payload),

  // Encrypted at-rest license cache (main process + OS keychain). The renderer
  // must use these instead of storing the license (and its expiry) as
  // plaintext localStorage.
  license: {
    get: () => ipcRenderer.invoke('sana:license:get'),
    set: (payload) => ipcRenderer.invoke('sana:license:set', payload),
    clear: () => ipcRenderer.invoke('sana:license:clear'),
  },
});