// Local-time date helpers. The app runs in Africa/Algiers (UTC+1); anything
// derived from toISOString() is UTC and can shift "today" (or groups the charts
// build from it) by one day around local midnight, so we always build date
// strings from the LOCAL clock.

// "YYYY-MM-DD" for the local calendar day, never UTC.
export function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Parse a stored appointment date ("YYYY-MM-DD") as a LOCAL midnight Date.
// Only the first 10 characters are used, so a value that accidentally carries
// a time-of-day cannot produce an Invalid Date.
export function parseAppointmentDate(value) {
  const str = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  return new Date(`${str}T00:00:00`);
}

// Short safe tick label for charts: "MMM D" from a date string. Never throws,
// never renders "Invalid Date" — falls back to the raw string if unparseable.
export function chartDayLabel(value) {
  const str = String(value || '').slice(0, 10);
  const parsed = parseAppointmentDate(str);
  if (!parsed) return str;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}