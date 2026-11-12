// server/transport/http.js — the app's HTTP transport. Session is Bearer/X-Sana
// token, device gate enforced by server/api/index.js, JSON + multipart (multer)
// uploads, static downloads at GET /files/<stored_name> (token-authorized).
// In SANA_MODE=server it binds 0.0.0.0 so LAN clients reach it; otherwise
// loopback. Drop-in replacement for the old Express app (same /api paths, same
// JSON envelopes, same error shape { error: message }).

import http from 'node:http';
import path from 'node:path';
import { createReadStream, statSync, existsSync, mkdirSync } from 'node:fs';
import multer from 'multer';
import { createApi } from '../api/index.js';
import { resolveSession } from '../session.js';
import { enforceDeviceGate } from '../pairing.js';
import { saveUploadedFile, safeStoredName } from '../api/files.js';
import { filesDir, diskPathForStored } from '../filesStore.js';
import { get, uuid } from '../../db/index.js';

const API_PREFIX = '/api';
const MAX_BODY = 30 * 1024 * 1024;

function jsonReply(res, status, body) {
  const text = JSON.stringify(body ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Sana-Device, X-Sana-Token',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function errorReply(res, err) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err && err.status >= 400 && err.status < 600) {
    jsonReply(res, err.status, { error: err.payload?.error || err.message || 'Error' });
    return;
  }
  console.error('[http] unhandled:', err);
  jsonReply(res, 500, { error: 'Internal server error' });
}

function parseQuery(url) {
  const out = {};
  const raw = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  for (const part of raw.split('&')) {
    if (!part) continue;
    const [k, ...rest] = part.split('=');
    const key = decodeURIComponent(k.replace(/\+/g, ' '));
    if (!key) continue;
    const val = decodeURIComponent(rest.join('=').replace(/\+/g, ' '));
    if (out[key] !== undefined) {
      out[key] = Array.isArray(out[key]) ? [...out[key], val] : [out[key], val];
    } else {
      out[key] = val;
    }
  }
  return out;
}

function tokenFrom(req) {
  const h = req.headers['x-sana-token'] || (typeof req.headers.authorization === 'string'
    ? req.headers.authorization.replace(/^Bearer\s+/i, '') : null);
  return h || (req.url.includes('?') ? parseQuery(req.url).token : null);
}

export function startHttpTransport({ db, ctx, host = '127.0.0.1', port = 4100, logger = () => {} }) {
  const api = createApi(db, ctx);
  const filesPath = filesDir();
  mkdirSync(filesPath, { recursive: true });
  logger(`files dir ready: ${filesPath}`);
  const upload = multer({
    storage: multer.diskStorage({
      destination: filesDir(),
      filename: (req, file, cb) => cb(null, `${uuid()}${path.extname(file.originalname || '').slice(0, 12)}`),
    }),
    limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  });

  /** Multipart POST /patients/:patientId/files → persist + insert row. */
  function handleUpload(req, res, patientId, clinicId) {
    upload.single('file')(req, res, (err) => {
      if (err) {
        jsonReply(res, err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, { error: err.message || 'Upload failed' });
        return;
      }
      if (!req.file) {
        jsonReply(res, 400, { error: 'No file received' });
        return;
      }
      try {
        const row = saveUploadedFile(db, clinicId, patientId, {
          tempPath: req.file.path,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
        });
        jsonReply(res, 201, row);
      } catch (e2) {
        jsonReply(res, e2.status || 500, { error: e2.message || 'Upload failed' });
      }
    });
  }

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const pathname = url.split('?')[0].split('#')[0];

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Sana-Device, X-Sana-Token',
      });
      res.end();
      return;
    }

    // Static file downloads: GET /files/<stored_name>. Stored names must pass
    // trailing-slash/resolve safety checks. Like every other non-public route
    // this is device-gated in LAN/server mode, then the token is required AND
    // the file's owning clinic must match the session's clinic (404 on any
    // mismatch so foreign stored names are indistinguishable from missing).
    if (pathname.startsWith('/files/')) {
      // Direct file URLs carry the device token in the query (browser <img> /
      // <a> requests cannot attach the X-Sana-Device header).
      const gate = enforceDeviceGate({ socket: req.socket, headers: req.headers, query: parseQuery(url) });
      if (gate) {
        jsonReply(res, gate.status, gate.body);
        return;
      }
      const stored = safeStoredName(decodeURIComponent(pathname.slice('/files/'.length)));
      if (!stored) {
        jsonReply(res, 404, { error: 'Not found' });
        return;
      }
      const session = resolveSession(db, tokenFrom(req));
      if (!session) {
        jsonReply(res, 401, { error: 'Missing or invalid session token' });
        return;
      }
      const owner = get(db, 'SELECT id, clinic_id, file_type FROM patient_files WHERE stored_name = ?', stored);
      if (!owner || owner.clinic_id !== session.clinicId) {
        jsonReply(res, 404, { error: 'File not found' });
        return;
      }
      const disk = diskPathForStored(stored);
      if (!existsSync(disk)) {
        jsonReply(res, 404, { error: 'File not found' });
        return;
      }
      const stat = statSync(disk);
      // Preserve the stored MIME type so images render and PDFs open inline on
      // LAN clients instead of being force-downloaded as octet-stream. Reject
      // malformed values before they reach a header.
      const storedType = String(owner.file_type || '');
      const contentType = /^[\w.+-]+\/[\w.+-]+$/.test(storedType)
        ? storedType
        : 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      createReadStream(disk).pipe(res);
      return;
    }

    if (!pathname.startsWith(API_PREFIX)) {
      jsonReply(res, 404, { error: 'Not found' });
      return;
    }

    // Upload shortcut first (multipart bodies skip JSON parsing).
    const upMatch = pathname.match(/^\/api\/patients\/([^/]+)\/files$/);
    if (upMatch && req.method === 'POST' && (req.headers['content-type'] || '').includes('multipart/form-data')) {
      const gate = enforceDeviceGate({ socket: req.socket, headers: req.headers });
      if (gate) {
        jsonReply(res, gate.status, gate.body);
        return;
      }
      const session = resolveSession(db, tokenFrom(req));
      if (!session) {
        jsonReply(res, 401, { error: 'Missing or invalid session token' });
        return;
      }
      handleUpload(req, res, decodeURIComponent(upMatch[1]), session.clinicId);
      return;
    }

    let body;
    if (req.method !== 'GET' && req.method !== 'DELETE') {
      body = [];
      req.on('data', (chunk) => {
        if (Buffer.isBuffer(chunk) && body.length < MAX_BODY) body.push(chunk);
      });
      req.on('end', () => {
        handleApi().catch((err) => errorReply(res, err));
      });
      return;
    }
    handleApi().catch((err) => errorReply(res, err));

    function handleApi() {
      let parsed = undefined;
      if (req.method !== 'GET' && req.method !== 'DELETE') {
        const raw = Buffer.concat(body).toString('utf8');
        if (raw.trim()) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            jsonReply(res, 400, { error: 'Invalid JSON body' });
            return Promise.resolve();
          }
        }
      }
      return dispatchRequest(parsed);
    }

    async function dispatchRequest(parsed) {
      const result = await api.handle(req.method, pathname, {
        headers: req.headers,
        query: parseQuery(url),
        token: tokenFrom(req),
        socket: req.socket,
        body: parsed,
      });
      if (!result) {
        jsonReply(res, 404, { error: 'Not found' });
        return;
      }
      jsonReply(res, result.status, result.body);
    }
  });

  server.listen(port, host, () => {
    logger(`[http] ${host}:${port} (${ctx.serverMode})`);
  });

  // A bind failure (e.g. EADDRINUSE from another instance or a stale process)
  // must surface through the boot path's health poll as a clear error instead
  // of crashing the main process as an uncaught 'error' event.
  server.on('error', (err) => {
    logger(`[http] ${host}:${port} failed to start: ${err?.message}`);
    if (err?.code === 'EADDRINUSE') {
      logger(`[http] port ${port} is already in use by another process`);
    }
  });

  return {
    server,
    shutdown() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}