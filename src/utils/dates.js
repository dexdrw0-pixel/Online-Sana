// Shared local-time date helpers — the single source of truth for "today",
// "this week" and "this month" across Dashboard, Analytics and Calendar.
//
// The app runs in Africa/Algiers (UTC+1), so anything derived from
// toISOString() is UTC and can shift "today" (or the day a chart point lands
// on) by one day around local midnight. Every helper here reads the LOCAL
// clock and compares on local calendar dates.
//
// Conventions used everywhere:
//   * a range is { start, end } where BOTH ends are local calendar dates
//     ("YYYY-MM-DD") and are INCLUSIVE;
//   * the week starts on Sunday and ends on Saturday;
//   * dates are compared as calendar-date strings, which is exactly
//     equivalent to lexical ordering because the format is zero-padded
//     ISO-like — an appointment at 23:59 stays on its own day and one at
//     00:00 does not leak into the previous day.

// "YYYY-MM-DD" for the local calendar day, never UTC.
export function dateKey(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const str = value.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(str) ? str : null;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Back-compat alias: the original name is still used by a few callers.
export const todayLocal = dateKey;

// Parse a stored appointment date ("YYYY-MM-DD") as a LOCAL midnight Date.
// Only the first 10 characters are used, so a value that accidentally carries
// a time-of-day cannot produce an Invalid Date.
export function parseAppointmentDate(value) {
  const str = dateKey(value);
  if (!str) return null;
  return new Date(`${str}T00:00:00`);
}

/** Start of the local day containing `value`, as a Date. */
export function startOfDay(value) {
  const key = dateKey(value);
  return key ? new Date(`${key}T00:00:00`) : null;
}

/** Last instant of the local day containing `value` (23:59:59.999). */
export function endOfDay(value) {
  const key = dateKey(value);
  return key ? new Date(`${key}T23:59:59.999`) : null;
}

/** Shift a date (or date string) by `n` local calendar days. */
export function shiftDays(value, n) {
  const key = dateKey(value);
  if (!key) return null;
  const d = new Date(`${key}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d;
}

// ── Named ranges ─────────────────────────────────────────────────────────────

/** Local "today" as a Date at local midnight. */
export function getToday(reference) {
  return new Date(`${dateKey(reference ?? new Date())}T00:00:00`);
}

/** Local "today" as a "YYYY-MM-DD" key. */
export function getTodayKey(reference) {
  return dateKey(reference ?? new Date());
}

const WEEK_LENGTH_DAYS = 7;

/**
 * The Sunday→Saturday calendar week that CONTAINS `reference`.
 * Both ends are inclusive date keys: { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' }.
 * `reference` defaults to now; it may be a Date or a "YYYY-MM-DD" string.
 */
export function getWeekRange(reference) {
  const today = getToday(reference);
  const start = shiftDays(today, -today.getDay());
  const end = shiftDays(start, WEEK_LENGTH_DAYS - 1);
  return { start: dateKey(start), end: dateKey(end) };
}

/** The calendar month that CONTAINS `reference`. Both ends inclusive. */
export function getMonthRange(reference) {
  const today = getToday(reference);
  const year = today.getFullYear();
  const month = today.getMonth();
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 0);
  return { start: dateKey(start), end: dateKey(end) };
}

/** The calendar day that contains `reference`. Both ends are the same day. */
export function getDayRange(reference) {
  const key = dateKey(reference ?? new Date());
  return { start: key, end: key };
}

/**
 * Default appointment fetch window: one year behind and two years ahead of the
 * reference date, centred on the LOCAL calendar day. Callers looking further
 * away can pass larger year counts to load a wider range on demand.
 */
export function getAppointmentFetchRange(reference, { pastYears = 1, futureYears = 2 } = {}) {
  const today = getToday(reference);
  const start = new Date(today.getFullYear() - pastYears, today.getMonth(), today.getDate());
  const end = new Date(today.getFullYear() + futureYears, today.getMonth(), today.getDate());
  return { start: dateKey(start), end: dateKey(end) };
}

/** True when an inclusive date key falls inside a { start, end } range. */
export function rangeContains(range, value) {
  const key = dateKey(value);
  if (!range?.start || !range?.end || !key) return false;
  return key >= range.start && key <= range.end;
}

/**
 * The equivalent range immediately BEFORE `range`, used for the
 * "vs last period" deltas. A week shifts by 7 days, a month by one calendar
 * month, a day by 1 day.
 */
export function getPreviousRange(range, { unit = 'week' } = {}) {
  if (!range) return null;
  if (unit === 'day') {
    const start = shiftDays(range.start, -1);
    return { start: dateKey(start), end: dateKey(start) };
  }
  if (unit === 'month') {
    // The whole calendar month before the one containing range.start. Deriving
    // both ends from the same month keeps the result ordered even when `range`
    // is a partial period.
    const startDate = parseAppointmentDate(range.start);
    if (!startDate) return null;
    const prevStart = new Date(startDate.getFullYear(), startDate.getMonth() - 1, 1);
    const prevEnd = new Date(prevStart.getFullYear(), prevStart.getMonth() + 1, 0);
    return { start: dateKey(prevStart), end: dateKey(prevEnd) };
  }
  const start = shiftDays(range.start, -WEEK_LENGTH_DAYS);
  const end = shiftDays(start, WEEK_LENGTH_DAYS - 1);
  return { start: dateKey(start), end: dateKey(end) };
}

/** Inclusive membership test for a { start, end } range. */
export function isWithinRange(date, range) {
  const key = dateKey(date);
  if (!key || !range) return false;
  return key >= range.start && key <= range.end;
}

/** Number of days in an inclusive range (0 when the range is inverted). */
export function rangeLength(range) {
  if (!range) return 0;
  const start = parseAppointmentDate(range.start);
  const end = parseAppointmentDate(range.end);
  if (!start || !end) return 0;
  const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  return days > 0 ? days : 0;
}

/**
 * Every day of an inclusive range as "YYYY-MM-DD" keys. Charts use this so a
 * series always spans the WHOLE selected range, including days with no data.
 */
export function eachDayOfRange(range) {
  const days = [];
  const total = rangeLength(range);
  if (total <= 0) return days;
  let cursor = parseAppointmentDate(range.start);
  for (let i = 0; i < total; i++) {
    days.push(dateKey(cursor));
    cursor = shiftDays(cursor, 1);
  }
  return days;
}

// Short safe tick label for charts: "MMM D" from a date string. Never throws,
// never renders "Invalid Date" — falls back to the raw string if unparseable.
export function chartDayLabel(value) {
  const str = String(value || '').slice(0, 10);
  const parsed = parseAppointmentDate(str);
  if (!parsed) return str;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
