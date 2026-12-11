// Pure planning money helpers. No app-data/browser imports so the editor and
// the cheap Node smoke tests can share exactly the same normalization rule.

// Per-item prices come from a numeric text input. Keep the editor tolerant of
// empty/blanks and a comma decimal separator, but never persist a negative,
// infinite or NaN value.
export function normalizeItemPrice(value) {
  if (value === '' || value === null || value === undefined) return 0;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}
