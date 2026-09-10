import pg from 'pg';

const { Pool } = pg;

// node-postgres returns NUMERIC/DECIMAL as strings by default. Money fields
// (price, amount_paid) are summed client-side with plain `+`, which would
// concatenate strings instead of adding. Parse numerics as JS numbers so every
// route JSON payload carries real numbers.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value) => {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
});

// count(*) / bigint aggregates come back as strings too; coerce to number.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => {
  if (value === null) return null;
  return Number(value);
});

// Postgres DATE (OID 1082) is serialized by node-postgres as a JS Date,
// whose UTC JSON string ("2026-09-02T23:00:00.000Z") is the calendar day
// BEFORE the real date in positive-UTC-offset timezones (e.g. Africa/Algiers).
// Return the plain "YYYY-MM-DD" column text instead so every consumer gets a
// calendar-day string.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

const FALLBACK_URL = 'postgresql://sana_app:sana_app@127.0.0.1:6666/sana';

// Lazy singleton: the pool is built on first use from the CURRENT
// process.env.DATABASE_URL, not at module load. Both boot paths rewrite
// DATABASE_URL after imports resolve (server/index.js embedded fallback,
// Electron main.js provisioned cluster), so an eagerly-constructed pool would
// pin a stale URL and every query would fail.
let pool = null;

export function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL || FALLBACK_URL, max: 10 });
  }
  return pool;
}

export async function query(text, params) {
  return getPool().query(text, params);
}