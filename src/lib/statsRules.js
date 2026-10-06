// Counting rules for every money/status statistic in the app. Defined ONCE so
// Dashboard, Analytics, Calendar and the Patients page cannot drift apart.
//
// Money model (see db/schema.sql):
//   * appointments.price        — the agreed total, in dinars (INTEGER cents
//                                 in SQLite, normalized to dinars at the API
//                                 boundary by db/converters.js).
//   * appointments.amount_paid  — the money ACTUALLY COLLECTED, written by
//                                 server/api/payments.js#syncAppointmentPaid as
//                                 the sum of the appointment's non-voided
//                                 payments rows. It is a mirror of the payments
//                                 table, so summing it is identical to summing
//                                 payments.paid_at in the same range.
//   * payments.paid_at          — when the money arrived.
//
// Reporting convention chosen here (and why):
//   REVENUE / OUTSTANDING are attributed to the date the appointment TAKES
//   PLACE (appointments.appointment_date), not to payments.paid_at. A clinic
//   thinks of "the 16th's takings" as the visits that happened on the 16th,
//   and it keeps that attribution stable when a payment is recorded late.
//   Consequence: money collected for an appointment is counted against the
//   period of the visit, so a payment recorded today for a visit in August
//   does not appear in today's cash. If you ever want a cash-flow view,
//   build it as a separate figure sourced from the payments table.

/** Every appointment status the app can store (server/api/appointments.js). */
export const APPOINTMENT_STATUSES = ['Booked', 'Completed', 'Cancelled'];

/** Alias kept for call sites that only need the closed-cancelled check. */
export const CANCELLED_STATUS = 'Cancelled';

/** Normalizes 'Canceled' (US spelling) and unknown values to a known status. */
export function normalizeStatus(status) {
  if (status === 'Canceled') return 'Cancelled';
  return APPOINTMENT_STATUSES.includes(status) ? status : null;
}

// Rule 1 — which statuses count as an appointment.
// Every status counts, cancelled included, so the KPI total always equals the
// number of appointments the Calendar draws for the same range.
export const COUNTED_STATUSES = APPOINTMENT_STATUSES;

export function countsAsAppointment(status) {
  return COUNTED_STATUSES.includes(normalizeStatus(status));
}

// Rule 2 — which statuses can contribute money.
// Cancelled appointments are NEVER revenue, never outstanding and never part
// of "expected revenue": the visit did not happen, so nothing is owed and
// anything already paid is a refund liability, not income.
export const REVENUE_STATUSES = ['Booked', 'Completed'];

export function countsAsRevenue(status) {
  return REVENUE_STATUSES.includes(normalizeStatus(status));
}

// Rule 3 — per-appointment money helpers. `amount_paid` is the collected money
// and is synced from the payments table, so a partial payment on a still
// `Booked` appointment counts as collected revenue (this was the bug).

/** Money actually collected on an appointment (0 for cancelled). */
export function revenueOf(appointment) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  return Number(appointment?.amount_paid) || 0;
}

/** Agreed total for an appointment (0 for cancelled). */
export function expectedRevenueOf(appointment) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  return Number(appointment?.price) || 0;
}

/**
 * Still owed on an appointment: price − amount paid, floored at 0 so an
 * overpaid (deposit) appointment shows a 0 balance instead of a negative one.
 * The Patients page uses this same helper, which is what makes the sum of the
 * patient balances equal the Outstanding figure on Dashboard/Analytics.
 */
export function outstandingOf(appointment) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  const price = Number(appointment?.price) || 0;
  const paid = Number(appointment?.amount_paid) || 0;
  return Math.max(0, price - paid);
}

/** Sum of outstandingOf() over a list — used by the Patients page per patient. */
export function outstandingTotal(appointments) {
  let sum = 0;
  for (const appointment of appointments || []) sum += outstandingOf(appointment);
  return sum;
}

/** Today's capacity denominator is a UI concern, but it lives here so the
 *  Dashboard can never disagree with itself about what "today's load" means. */
export const DAILY_CAPACITY_SLOTS = 20;

/** Load bands for the Dashboard "Today's Load" card, by appointment count. */
export function loadLevelFor(count) {
  if (count <= 3) return { key: 'light', color: '#22c55e', icon: '\uD83D\uDFE2' };
  if (count <= 7) return { key: 'moderate', color: '#f97316', icon: '\uD83D\uDFE0' };
  return { key: 'busy', color: '#ef4444', icon: '\uD83D\uDD34' };
}
