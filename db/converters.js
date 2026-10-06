// db/converters.js
// Value conversion at the application boundary between the SQLite layer and the
// rest of the app. Money is stored as INTEGER cents (exact decimal math), jsonb
// content as TEXT, and searchable names through an ASCII fold. All conversions
// are pure functions with no DB import so they are trivially unit-testable.

const MONEY_COLUMN_NAMES = [
  'price',
  'amount_paid',
  'amount',
  'unit_price',
  'subtotal',
  'unit_cost',
];

const MONEY_COLUMNS = new Set(MONEY_COLUMN_NAMES);

/** number (dinars) -> integer cents, rounds half-away-from-zero. */
export function toCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** integer cents -> number (dinars). */
export function fromCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return 0;
  return n / 100;
}

/** Mutates and returns a single row object: cents -> dinars for money fields. */
export function normalizeMoney(row) {
  if (!row) return row;
  for (const key of Object.keys(row)) {
    if (typeof row[key] === 'number' && MONEY_COLUMNS.has(key)) row[key] = row[key] / 100;
  }
  return row;
}

/** Maps normalizeMoney over a rows array (mutates in place). */
export function normalizeMoneyRows(rows) {
  if (!rows) return rows;
  for (const row of rows) normalizeMoney(row);
  return rows;
}

/**
 * ASCII-fold a searchable string: NFD-decompose, strip combining diacritics,
 * lowercase. "Émilie" -> "emilie", so SQLite LIKE (ASCII-only folding) finds
 * accented French names (é, à, ç, ...) regardless of case or accents.
 */
export function foldForSearch(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/** Parse stored JSON text into an object (jsonb -> TEXT columns). */
export function jsonParse(text, fallback = {}) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** Serialize a value into stored JSON text. */
export function jsonStringify(value) {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return '{}';
  }
}

/** Read-only copy of the money column names (for diagnostics/tests). */
export function moneyColumnNames() {
  return [...MONEY_COLUMN_NAMES];
}