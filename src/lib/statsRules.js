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

/** Money is stored as numeric(12,2); keep client sums at the same precision. */
export function roundMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function ownerIdOf(row) {
  return row?.owner_id ?? row?.ownerId ?? row?.appointment_id ?? null;
}

function paymentIsVoided(payment) {
  return Boolean(payment?.voided_at || payment?.voided);
}

/** Non-voided ledger rows for one owner — the single definition of "paid". */
export function activePaymentsFor(payments, ownerType, ownerId) {
  if (!Array.isArray(payments) || ownerId == null) return [];
  const wanted = String(ownerId);
  return payments.filter((payment) => {
    const type = payment?.owner_type || payment?.ownerType;
    return type === ownerType
      && String(ownerIdOf(payment)) === wanted
      && !paymentIsVoided(payment);
  });
}

export function paidFromPayments(payments, ownerType, ownerId) {
  return roundMoney(activePaymentsFor(payments, ownerType, ownerId)
    .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));
}

// Rule 3 — per-appointment money helpers. When a ledger array is supplied the
// paid figure is summed from NON-VOIDED rows; otherwise the server-maintained
// `amount_paid` mirror is used (migration 008 keeps that mirror correct for
// record/update/void on both owner types). Cancelled appointments still count
// as appointments, but never as money.

/** Money actually collected on an appointment (0 for cancelled). */
export function revenueOf(appointment, payments) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  if (Array.isArray(payments)) {
    return paidFromPayments(payments, 'appointment', appointment?.id || appointment?.appointment_id);
  }
  return roundMoney(appointment?.amount_paid);
}

/** Agreed total for an appointment (0 for cancelled). */
export function expectedRevenueOf(appointment) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  return roundMoney(appointment?.price);
}

/**
 * Still owed on an appointment: price − amount paid, floored at 0 so an
 * overpaid (deposit) appointment shows a 0 balance instead of a negative one.
 * The Patients page uses this same helper, which is what makes the sum of the
 * patient balances equal the Outstanding figure on Dashboard/Analytics.
 */
export function outstandingOf(appointment, payments) {
  if (!countsAsRevenue(appointment?.status)) return 0;
  const price = expectedRevenueOf(appointment);
  const paid = revenueOf(appointment, payments);
  return roundMoney(Math.max(0, price - paid));
}

/** Sum of outstandingOf() over a list — used by the Patients page per patient. */
export function outstandingTotal(appointments, payments) {
  let sum = 0;
  for (const appointment of appointments || []) sum += outstandingOf(appointment, payments);
  return roundMoney(sum);
}

// ── Treatment plans ──────────────────────────────────────────────────────────
// Same paid/outstanding definition as appointments; only the owner type and
// the source of the total differ.

export const PLAN_PAYABLE_STATUSES = ['In Progress', 'Completed'];

/** Plans have no visit date; attribution uses the plan's own event date. */
export function dateKeyOfPlan(plan) {
  const raw = plan?.created_at || plan?.status_time || plan?.updated_at;
  if (!raw) return '';
  return String(raw).slice(0, 10);
}

export function normalizePlanStatus(status) {
  if (['Planned', 'Draft', 'Approved'].includes(status)) return 'In Progress';
  if (status === 'Canceled') return 'Cancelled';
  return ['In Progress', 'Completed', 'Cancelled'].includes(status) ? status : null;
}

export function planCountsAsRevenue(status) {
  return PLAN_PAYABLE_STATUSES.includes(normalizePlanStatus(status));
}

export function planTotalOf(plan) {
  if (Number.isFinite(Number(plan?.total))) return roundMoney(plan.total);
  const items = Array.isArray(plan?.items) ? plan.items : [];
  return roundMoney(items.reduce((sum, item) => sum + roundMoney(item?.subtotal), 0));
}

export function planPaidOf(plan, payments) {
  if (Array.isArray(payments)) {
    return paidFromPayments(payments, 'treatment_plan', plan?.id);
  }
  if (Number.isFinite(Number(plan?.paid))) return roundMoney(plan.paid);
  if (Number.isFinite(Number(plan?.amount_paid))) return roundMoney(plan.amount_paid);
  const rows = Array.isArray(plan?.payments) ? plan.payments : [];
  return roundMoney(rows
    .filter((payment) => !paymentIsVoided(payment))
    .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));
}

export function planOutstandingOf(plan, payments) {
  if (!planCountsAsRevenue(plan?.status || 'In Progress')) return 0;
  return roundMoney(Math.max(0, planTotalOf(plan) - planPaidOf(plan, payments)));
}

/**
 * Badge tone shared by every balance surface.
 *   orange — money is still owed
 *   amber  — overpaid (legacy/deposit) row
 *   green  — settled AND there was a real total
 *   neutral — no billable total, so "0" is not an achievement
 */
export function balanceTone(total, outstanding) {
  const owed = roundMoney(outstanding);
  if (owed > 0) return 'orange';
  if (owed < 0) return 'amber';
  if (roundMoney(total) <= 0) return 'neutral';
  return 'green';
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
