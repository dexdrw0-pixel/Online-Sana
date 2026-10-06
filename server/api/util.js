// server/api/util.js
// =============================================================================
// Small shared vocabulary for handler functions. Every handler returns
// { status, body }; helpers here express the statuses the old Express routes
// produced so the renderer's error handling keeps working unchanged.
// =============================================================================

export function ok(body, status = 200) {
  return { status, body };
}

export class HttpError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string|object} body  { error: message } or a details object
   */
  constructor(status, body) {
    super(typeof body === 'string' ? body : body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = typeof body === 'string' ? { error: body } : body;
    this.payload = typeof body === 'string' ? { error: body } : body;
    this.code = 'HTTP_ERROR';
  }
}

export const badRequest = (msg) => new HttpError(400, { error: msg });
export const unauthorized = (msg = 'Unauthorized') => new HttpError(401, { error: msg });
export const forbidden = (msg = 'Forbidden') => new HttpError(403, { error: msg });
export const notFound = (msg = 'Not found') => new HttpError(404, { error: msg });
export const conflict = (msg) => new HttpError(409, { error: msg });

/** ICU-compatible yes/no for transports. */
export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Coerce a boolean-ish incoming value so SQLite can bind it (0/1/null). */
export function boolVal(v) {
  if (v === true) return 1;
  if (v === false) return 0;
  if (v == null) return null;
  return v;
}

/** Convert stored INTEGER 0/1 columns to real booleans on read. */
export function normalizeBooleans(row, keys = ['is_active']) {
  if (!row) return row;
  for (const k of keys) {
    if (row[k] === 0) row[k] = false;
    else if (row[k] === 1) row[k] = true;
  }
  return row;
}

/** Map normalizeBooleans over a rows array (mutates in place). */
export function normalizeBooleanRows(rows, keys = ['is_active']) {
  if (!rows) return rows;
  for (const r of rows) normalizeBooleans(r, keys);
  return rows;
}