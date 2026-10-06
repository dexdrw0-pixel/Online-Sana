// server/rateLimit.js — small in-memory attempt limiter for auth-sensitive
// endpoints (login, signup, pairing verify). A burst of failed attempts locks
// the key until the window expires. State is in-memory per process: fine for a
// single-install desktop service, and it resets with a server restart.
// =============================================================================

export function createRateLimiter({
  limit = 5,
  windowMs = 15 * 60 * 1000,
  lockMs = 10 * 60 * 1000,
} = {}) {
  const buckets = new Map();

  function touch(key) {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now - b.windowStart >= windowMs) {
      b = { count: 0, windowStart: now, lockedUntil: 0 };
    }
    if (b.lockedUntil && now < b.lockedUntil) {
      b.lockedUntil = 0;
    }
    buckets.set(key, b);
    return b;
  }

  return {
    /** Returns { ok } — call BEFORE handling. When locked, also gives retryAfterMs. */
    check(key) {
      const b = touch(key);
      if (b.count >= limit) {
        b.lockedUntil = Date.now() + lockMs;
        return { ok: false, retryAfterMs: lockMs };
      }
      return { ok: true, remaining: Math.max(0, limit - b.count) };
    },
    /** Record a failure — call AFTER a rejected attempt. */
    hit(key) {
      const b = touch(key);
      b.count += 1;
    },
    /** Clear the key on success. */
    reset(key) {
      buckets.delete(key);
    },
  };
}

/** Stable key for a remote peer: loopback collapses to one address. */
export function ipKey(req) {
  const addr = req.remoteAddress || req.remoteAddressAddr || req.socket?.remoteAddress || 'unknown';
  return addr;
}