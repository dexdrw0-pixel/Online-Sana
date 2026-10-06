// src/lib/workingHours.js — doctor working-hours primitives.
//
// Stored shape (written by the Doctors form):
//   working_hours = {
//     days: {                  // per weekday, 0 = Sunday … 6 = Saturday
//       0: { open:'08:00', close:'17:00', off:false },
//       …
//     },
//     open, close, daysOff     // legacy mirror kept for older records/clients
//   }
// Older records only have { open, close, daysOff } and still resolve to the
// same window on every working day, so nothing needs migrating.
//
// A close time EARLIER than open means the shift ends the next day
// (22:00 → 06:00). windowBounds() resolves that to minutes past the start day,
// so scheduling math stays a single linear comparison.

export const WEEKDAY_KEYS = [0, 1, 2, 3, 4, 5, 6];

const toMin = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

const pad2 = (n) => String(n).padStart(2, '0');
const validHHMM = (v) => typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v);

/** Minutes since midnight for a 'HH:MM' string. */
export function minutesOf(hhmm) {
  return toMin(hhmm);
}

/** 'HH:MM' from minutes past midnight. */
export function hhmmFromMinutes(total) {
  const v = ((Number(total) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
}

/** True when the shift crosses midnight (close <= open). */
export function crossesMidnight(w) {
  if (!w || !validHHMM(w.open) || !validHHMM(w.close)) return false;
  return toMin(w.close) <= toMin(w.open);
}

/**
 * { start, end } in minutes, where end may exceed 1440 for an overnight shift.
 * Returns null when the window has no usable hours (a day off).
 */
export function windowBounds(w) {
  if (!w || !validHHMM(w.open) || !validHHMM(w.close)) return null;
  const start = toMin(w.open);
  let end = toMin(w.close);
  if (end <= start) end += 1440;
  return { start, end };
}

/**
 * Per-day schedule for a doctor, normalized to a full 7-day map. Reads the new
 * `days` map when present, otherwise derives it from the legacy shape.
 */
export function scheduleDays(doctor, clinicHours = {}) {
  const wh = doctor?.working_hours || {};
  const fallbackOpen = validHHMM(wh.open) ? wh.open : (clinicHours.open || '08:00');
  const fallbackClose = validHHMM(wh.close) ? wh.close : (clinicHours.close || '18:00');
  const legacyOff = Array.isArray(wh.daysOff) ? wh.daysOff : [];
  const days = {};

  for (const d of WEEKDAY_KEYS) {
    const stored = wh.days?.[d] ?? wh.days?.[String(d)];
    if (stored && typeof stored === 'object') {
      const off = stored.off === true;
      const open = validHHMM(stored.open) ? stored.open : (off ? null : fallbackOpen);
      const close = validHHMM(stored.close) ? stored.close : (off ? null : fallbackClose);
      days[d] = { open: off ? null : open, close: off ? null : close, off };
    } else if (wh.days && Object.keys(wh.days).length > 0) {
      // A partially-filled `days` map means "unspecified day" = clinic default.
      days[d] = { open: fallbackOpen, close: fallbackClose, off: false };
    } else {
      const off = legacyOff.includes(d);
      days[d] = { open: off ? null : fallbackOpen, close: off ? null : fallbackClose, off };
    }
  }
  return days;
}

/** The window in force on a given local date, or an off-day window. */
export function workingWindow(doctor, clinicHours = {}, dateStr) {
  const days = scheduleDays(doctor, clinicHours);

  if (dateStr) {
    const weekday = new Date(`${dateStr}T12:00:00`).getDay();
    const day = days[weekday];
    if (day?.off) return { open: null, close: null, daysOff: [weekday], off: true, day };
    return { open: day?.open ?? null, close: day?.close ?? null, daysOff: [], off: false, day };
  }

  // No date: the widest window across the working week, which is what the
  // calendar grid needs to size its columns.
  let open = null;
  let close = null;
  let widest = -1;
  for (const d of WEEKDAY_KEYS) {
    const day = days[d];
    if (day.off || !day.open || !day.close) continue;
    const start = toMin(day.open);
    const end = toMin(day.close) + (crossesMidnight(day) ? 1440 : 0);
    if (open === null || start < toMin(open)) open = day.open;
    if (end > widest) { widest = end; close = day.close; }
  }
  if (open === null) {
    return { open: clinicHours.open || '08:00', close: clinicHours.close || '18:00', daysOff: [], off: false };
  }
  return { open, close, daysOff: [], off: false };
}

export function isWorkingDate(dateStr, window) {
  const d = new Date(`${dateStr}T12:00:00`);
  if (window?.off) return false;
  if (Array.isArray(window?.daysOff) && window.daysOff.length) return !window.daysOff.includes(d.getDay());
  return true;
}

/** Human summary of a schedule, e.g. [Sun–Thu 08:00–17:00, Fri–Sat day off]. */
export function scheduleSummary(doctor, clinicHours = {}, translate = (key) => key) {
  const days = scheduleDays(doctor, clinicHours);
  const groups = [];
  for (const d of WEEKDAY_KEYS) {
    const day = days[d];
    const label = !day.off && day.open ? `${day.open}\u2013${day.close}` : translate('doctors.dayOff');
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.days.push(d);
    else groups.push({ label, days: [d] });
  }
  return groups;
}