// server/transport/ipc.js — IPC transport used by the bundled desktop app
// (renderer switches to it in Phase 4). Loopback-only semantics: `socket` is
// pinned to 127.0.0.1 so the LAN device gate treats IPC as trusted local.
//
// Channels:
//   sana:api          { method, path, query, body, token } → { ok, status, body }
//   sana:file:read    { storedName } → { ok, data: ArrayBuffer }  (Phase 4)

import { ipcMain } from 'electron';
import { createApi } from '../api/index.js';
import { readFile } from 'node:fs/promises';
import { diskPathForStored, safeStoredName } from '../filesStore.js';

export function registerIpcTransport({ db, ctx, logger = () => {} }) {
  const api = createApi(db, ctx);
  const ipcReq = (payload) => {
    const body = payload?.body;
    const token = payload?.token || body?.token || null;
    return {
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        'x-sana-token': token || '',
        'content-type': body !== undefined ? 'application/json' : '',
      },
      token,
      query: payload?.query || {},
      body,
    };
  };

  ipcMain.handle('sana:api', async (_event, payload = {}) => {
    try {
      const req = ipcReq(payload);
      const result = api.handle(String(payload.method || 'GET').toUpperCase(), payload.path || '/', req);
      if (!result) return { ok: false, status: 404, body: { error: 'Not found' } };
      return { ok: result.status < 400, status: result.status, body: result.body };
    } catch (err) {
      logger(`[ipc] unhandled: ${err?.stack || err}`);
      return { ok: false, status: 500, body: { error: 'Internal server error' } };
    }
  });

  ipcMain.handle('sana:file:read', async (_event, storedName) => {
    const stored = safeStoredName(storedName);
    if (!stored) return { ok: false, error: 'Invalid file path' };
    try {
      const buf = await readFile(diskPathForStored(stored));
      return { ok: true, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    } catch {
      return { ok: false, error: 'File not found' };
    }
  });

  return {
    remove() {
      ipcMain.removeHandler('sana:api');
      ipcMain.removeHandler('sana:file:read');
    },
  };
}