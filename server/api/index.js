// server/api/index.js — route table. Each server/api/*.js module exports
//   default (db, ctx) => [{ method, path, handler, auth?, public? }]
//   - auth:   absent  → session required (default)
//   - auth:   false   → device-gated but no session (login/signup/license/logout)
//   - public: true    → bypasses the device gate too (health, pairing)
// Paths are registered WITHOUT the `/api` prefix; transports add it.
//
// The matcher gives literal segments priority over `:param` segments for
// Express parity (so GET /appointments/availability beats /appointments/:id).

import health from './health.js';
import auth from './auth.js';
import clinics from './clinics.js';
import catalog from './catalog.js';
import payments from './payments.js';
import plans from './plans.js';
import inventory from './inventory.js';
import appointments from './appointments.js';
import patients from './patients.js';
import files from './files.js';
import lan from './lan.js';
import pairing from './pairing.js';

import { resolveSession } from '../session.js';
import { enforceDeviceGate } from '../pairing.js';

const MODULES = [health, auth, clinics, catalog, payments, plans, inventory, appointments, patients, files, lan, pairing];

function segWeight(segs) {
  let w = 0;
  for (let i = 0; i < segs.length; i++) w = w * 2 + (segs[i].startsWith(':') ? 1 : 0);
  return w;
}

/**
 * Build the route table once for a db + transport context.
 * @returns {{ handle(method, pathname, req): {status, body}|null }}
 */
export function createApi(db, ctx = {}) {
  const literal = new Map(); // `${method}\0${path}` → route
  const globs = [];          // param routes sorted literal-first

  for (const mod of MODULES) {
    const defs = typeof mod === 'function' ? mod(db, ctx) : mod;
    for (const def of defs || []) {
      const segs = def.path.split('/').filter(Boolean);
      const record = { ...def, segs, params: {} };
      if (segs.some((s) => s.startsWith(':'))) {
        globs.push(record);
      } else {
        literal.set(`${def.method}\u0000/${segs.join('/')}`, record);
      }
    }
  }
  globs.sort((a, b) => segWeight(a.segs) - segWeight(b.segs));

  function matchParam(method, path) {
    const pathSegs = path.split('/').filter(Boolean);
    if (method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') return null;
    for (const g of globs) {
      if (g.method !== method || g.segs.length !== pathSegs.length) continue;
      const params = {};
      let match = true;
      for (let i = 0; i < g.segs.length; i++) {
        const pat = g.segs[i];
        if (pat.startsWith(':')) {
          params[pat.slice(1)] = decodeURIComponent(pathSegs[i]);
        } else if (pat !== pathSegs[i]) {
          match = false;
          break;
        }
      }
      if (match) return { ...g, params };
    }
    return null;
  }

  function sessionOf(req) {
    const token = req.token || (req.headers && (req.headers['x-sana-token'] || req.headers['authorization']?.replace(/^Bearer\s+/i, '')));
    if (!token) return null;
    const session = resolveSession(db, token);
    if (!session) return null;
    req.token = session.token || token;
    return session;
  }

  return {
    async handle(method, pathname, req) {
      let segments = pathname.split('?')[0].split('/').filter(Boolean);
      if (segments[0] === 'api') segments = segments.slice(1); // transports prefix /api
      const keyPath = `/${segments.join('/')}`;
      let route = literal.get(`${method}\u0000${keyPath}`);
      if (!route) route = matchParam(method, keyPath);
      if (!route) return null;

      if (!route.public) {
        const gate = enforceDeviceGate(req);
        if (gate) return gate;
      }

      // public routes are pre-gate AND session-free (health, pairing); all
      // other routes carry the device gate, and unless auth is explicitly off
      // they also require a valid session.
      if (route.auth !== false && !route.public) {
        const session = sessionOf(req);
        if (!session) return { status: 401, body: { error: 'Missing or invalid session token' } };
        req.auth = session;
      }

      const handlerReq = {
        params: route.params,
        query: req.query || {},
        body: req.body,
        headers: req.headers,
        token: req.token || null,
        socket: req.socket,
        remoteAddress: req.remoteAddress ?? req.socket?.remoteAddress ?? '127.0.0.1',
        auth: req.auth,
      };
      try {
        const result = await route.handler(handlerReq);
        return { status: result.status ?? 200, body: result.body };
      } catch (err) {
        if (err && err.code === 'HTTP_ERROR') {
          return { status: err.status, body: { ...err.payload, error: err.message } };
        }
        throw err;
      }
    },
  };
}