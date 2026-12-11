// scripts/stats-smoke.mjs
// =============================================================================
// Verification for the shared stats layer (src/lib/statsRules.js,
// src/lib/stats.js, src/utils/dates.js) — the single place Dashboard, Analytics,
// Calendar and the Patients page now derive every number from.
//
// Covers the reported bug cases:
//   * a Saturday appointment that the old rolling 30/7-day windows dropped
//   * a still-Booked appointment with a PARTIAL payment (must add to revenue)
//   * a Cancelled appointment that already had money paid against it
//   * week boundaries on Sunday / Saturday
//   * appointments at 23:30 and 00:00 on consecutive days
//   * a week that straddles two months
//   * "month" meaning the calendar month, not a rolling 30 days
//   * the sum of patient balances equalling the Outstanding figure
//
// Run: npm run test:stats   (or: node scripts/stats-smoke.mjs)
// =============================================================================

import assert from 'node:assert/strict';

import {
  dateKey,
  getTodayKey,
  getWeekRange,
  getMonthRange,
  getDayRange,
  getPreviousRange,
  isWithinRange,
  eachDayOfRange,
  rangeLength,
  shiftDays,
  parseAppointmentDate,
  startOfDay,
  endOfDay,
} from '../src/utils/dates.js';
import {
  activePaymentsFor,
  balanceTone,
  countsAsAppointment,
  countsAsRevenue,
  paidFromPayments,
  planOutstandingOf,
  planPaidOf,
  revenueOf,
  expectedRevenueOf,
  outstandingOf,
  outstandingTotal,
} from '../src/lib/statsRules.js';
import {
  computeStatsForRange,
  computeTodayStats,
  computeWeekStats,
  computeMonthStats,
} from '../src/lib/stats.js';

const results = [];
let passed = 0;
const push = (label, value) => results.push(`  OK  ${label}${value === undefined ? '' : ` -> ${value}`}`);

function check(label, fn) {
  fn();
  passed += 1;
  push(label);
}

// Build an appointment exactly as api.mapAppointment produces it:
// appointment_date is a LOCAL calendar date, money already in dinars.
function appt(over = {}) {
  return {
    appointment_id: over.appointment_id || `a${Math.random().toString(36).slice(2, 9)}`,
    patient_id: over.patient_id ?? null,
    name: over.name || 'Test Patient',
    appointment_date: '2026-09-28',
    appointment_time: '10:00',
    status: 'Booked',
    service_requested: 'Consultation',
    price: 0,
    amount_paid: 0,
    ...over,
  };
}

// =============================================================================
// Dates — local calendar dates, never UTC.
// =============================================================================
check('dateKey() reads the LOCAL day from a Date, not toISOString()', () => {
  assert.equal(dateKey(new Date(2026, 8, 16, 23, 30)), '2026-09-16');
  assert.equal(dateKey(new Date(2026, 8, 17, 0, 0)), '2026-09-17');
});

check('23:30 and 00:00 on consecutive days stay on their own day', () => {
  const late = appt({ appointment_date: '2026-09-16', appointment_time: '23:30' });
  const early = appt({ appointment_date: '2026-09-17', appointment_time: '00:00' });
  assert.equal(dateKey(late.appointment_date), '2026-09-16');
  assert.equal(dateKey(early.appointment_date), '2026-09-17');
  const range = { start: '2026-09-16', end: '2026-09-16' };
  assert.ok(isWithinRange(late.appointment_date, range));
  assert.ok(!isWithinRange(early.appointment_date, range));
  const nextDay = computeStatsForRange([late, early], getDayRange('2026-09-16'));
  assert.equal(nextDay.counts.total, 1, '00:00 next-day appointment must not leak back');
});

check('a timestamped value is truncated to its own calendar date', () => {
  assert.equal(dateKey('2026-09-16T23:30:00Z'), '2026-09-16');
  assert.equal(dateKey('not-a-date'), null);
});

check('startOfDay / endOfDay bracket the local day', () => {
  assert.equal(startOfDay('2026-09-16').getHours(), 0);
  assert.equal(endOfDay('2026-09-16').getHours(), 23);
  assert.equal(endOfDay('2026-09-16').getMilliseconds(), 999);
});

// =============================================================================
// Week = Sunday -> Saturday, both ends inclusive.
// =============================================================================
check('getWeekRange() runs Sunday -> Saturday and includes Saturday', () => {
  // 2026-10-01 is a Thursday; that week is Sun 2026-09-27 -> Sat 2026-10-03.
  assert.deepEqual(getWeekRange('2026-10-01'), { start: '2026-09-27', end: '2026-10-03' });
  // A Sunday and a Saturday both map to the same week.
  assert.deepEqual(getWeekRange('2026-09-27'), { start: '2026-09-27', end: '2026-10-03' });
  assert.deepEqual(getWeekRange('2026-10-03'), { start: '2026-09-27', end: '2026-10-03' });
  // Saturday is the LAST day, never the first day of the next week.
  assert.deepEqual(getWeekRange('2026-10-04'), { start: '2026-10-04', end: '2026-10-10' });
});

check('a week always spans 7 days', () => {
  for (const ref of ['2026-01-01', '2026-02-28', '2026-09-16', '2026-12-31']) {
    const w = getWeekRange(ref);
    assert.equal(rangeLength(w), 7, `${ref} -> ${w.start}..${w.end}`);
  }
});

check('a week may straddle two months (2026-08-30 -> 2026-09-05)', () => {
  assert.deepEqual(getWeekRange('2026-09-02'), { start: '2026-08-30', end: '2026-09-05' });
  // The reference date resolves to the September calendar month.
  assert.deepEqual(getMonthRange('2026-09-02'), { start: '2026-09-01', end: '2026-09-30' });
  const straddled = computeStatsForRange(
    [
      appt({ appointment_date: '2026-08-30', status: 'Completed', price: 1000, amount_paid: 1000 }),
      appt({ appointment_date: '2026-09-01', status: 'Completed', price: 1000, amount_paid: 1000 }),
      appt({ appointment_date: '2026-09-05', status: 'Completed', price: 1000, amount_paid: 1000 }),
      appt({ appointment_date: '2026-09-06', status: 'Completed', price: 9999, amount_paid: 9999 }),
    ],
    getWeekRange('2026-09-02')
  );
  assert.equal(straddled.counts.total, 3, 'the Saturday belongs to this week, the 6th does not');
  assert.equal(straddled.money.totalRevenue, 3000);
});

// =============================================================================
// Month = the CALENDAR month, not a rolling 30 days.
// =============================================================================
check('getMonthRange() is the calendar month, not rolling 30 days', () => {
  assert.deepEqual(getMonthRange('2026-10-01'), { start: '2026-10-01', end: '2026-10-31' });
  assert.deepEqual(getMonthRange('2026-09-16'), { start: '2026-09-01', end: '2026-09-30' });
  assert.deepEqual(getMonthRange('2026-02-10'), { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(rangeLength(getMonthRange('2026-10-01')), 31);
  assert.equal(rangeLength(getMonthRange('2026-09-16')), 30);
});

check('the month range never leaks in the neighbouring month', () => {
  const sept = computeStatsForRange(
    [
      appt({ appointment_date: '2026-08-31', status: 'Completed', price: 500, amount_paid: 500 }),
      appt({ appointment_date: '2026-09-01', status: 'Completed', price: 500, amount_paid: 500 }),
      appt({ appointment_date: '2026-09-30', status: 'Completed', price: 500, amount_paid: 500 }),
      appt({ appointment_date: '2026-10-01', status: 'Completed', price: 7777, amount_paid: 7777 }),
    ],
    getMonthRange('2026-09-16')
  );
  assert.equal(sept.counts.total, 2);
  assert.equal(sept.money.totalRevenue, 1000);
});

check('getPreviousRange() shifts by exactly one week / one month', () => {
  const week = getWeekRange('2026-10-01');
  assert.deepEqual(getPreviousRange(week, { unit: 'week' }), { start: '2026-09-20', end: '2026-09-26' });
  const month = getMonthRange('2026-10-01');
  assert.deepEqual(getPreviousRange(month, { unit: 'month' }), { start: '2026-09-01', end: '2026-09-30' });
  assert.deepEqual(getPreviousRange({ start: '2026-10-01', end: '2026-10-01' }, { unit: 'day' }), { start: '2026-09-30', end: '2026-09-30' });
});

// =============================================================================
// Status / money rules.
// =============================================================================
check('every stored status counts as an appointment', () => {
  for (const s of ['Booked', 'Completed', 'Cancelled', 'Canceled']) {
    assert.ok(countsAsAppointment(s), s);
  }
  assert.ok(!countsAsAppointment('Pending'));
  assert.ok(!countsAsAppointment(undefined));
});

check('only Booked/Completed carry money; Cancelled never does', () => {
  assert.ok(countsAsRevenue('Booked'));
  assert.ok(countsAsRevenue('Completed'));
  assert.ok(!countsAsRevenue('Cancelled'));
  assert.ok(!countsAsRevenue('Canceled'), 'US spelling normalizes to Cancelled');
});

check('a partially paid BOOKED appointment counts as collected revenue', () => {
  const b = appt({ status: 'Booked', price: 3000, amount_paid: 1000 });
  assert.equal(revenueOf(b), 1000);
  assert.equal(expectedRevenueOf(b), 3000);
  assert.equal(outstandingOf(b), 2000);
});

check('a CANCELLED appointment with money paid is not revenue and not owed', () => {
  const c = appt({ status: 'Cancelled', price: 3000, amount_paid: 1000 });
  assert.equal(revenueOf(c), 0);
  assert.equal(expectedRevenueOf(c), 0);
  assert.equal(outstandingOf(c), 0);
});

check('profile-style totals exclude cancelled visits from cost, paid and balance', () => {
  // Same reduce PatientProfile now performs with the shared statsRules helpers.
  const history = [
    appt({ appointment_id: 'profile-booked', status: 'Booked', price: 3000, amount_paid: 1000 }),
    appt({ appointment_id: 'profile-cancelled', status: 'Cancelled', price: 3000, amount_paid: 1000 }),
    appt({ appointment_id: 'profile-done', status: 'Completed', price: 2000, amount_paid: 2000 }),
  ];
  const summary = history.reduce((acc, a) => {
    acc.totalCost += expectedRevenueOf(a);
    acc.totalPaid += revenueOf(a);
    acc.remaining += outstandingOf(a);
    return acc;
  }, { totalCost: 0, totalPaid: 0, remaining: 0 });
  assert.deepEqual(summary, { totalCost: 5000, totalPaid: 3000, remaining: 2000 });
});

check('an overpaid appointment shows a 0 balance, never a negative one', () => {
  const o = appt({ status: 'Completed', price: 1000, amount_paid: 1500 });
  assert.equal(outstandingOf(o), 0);
  assert.equal(revenueOf(o), 1500, 'the full collected amount still counts as revenue');
});

// =============================================================================
// The reported bug, end to end, on one shared week range.
// Week = Sun 2026-09-27 .. Sat 2026-10-03 (the week containing 2026-10-01).
//   A  2026-09-28  Completed  3 000 paid 3 000
//   B  2026-10-03  Booked      3 000 paid 1 000   <- Saturday, partial payment
//   C  2026-09-29  Cancelled   3 000 paid 1 000   <- paid, then cancelled
//   D  2026-09-20  Completed  3 000 paid 3 000   <- previous week
//   E  2026-10-04  Completed  9 999 paid 9 999   <- next week
// =============================================================================
const A = appt({ appointment_id: 'A', patient_id: 'pA', name: 'A', appointment_date: '2026-09-28', status: 'Completed', price: 3000, amount_paid: 3000 });
const B = appt({ appointment_id: 'B', patient_id: 'pB', name: 'B', appointment_date: '2026-10-03', status: 'Booked', price: 3000, amount_paid: 1000 });
const C = appt({ appointment_id: 'C', patient_id: 'pC', name: 'C', appointment_date: '2026-09-29', status: 'Cancelled', price: 3000, amount_paid: 1000 });
const D = appt({ appointment_id: 'D', patient_id: 'pA', name: 'A', appointment_date: '2026-09-20', status: 'Completed', price: 3000, amount_paid: 3000 });
const E = appt({ appointment_id: 'E', patient_id: 'pE', name: 'E', appointment_date: '2026-10-04', status: 'Completed', price: 9999, amount_paid: 9999 });
const DATA = [A, B, C, D, E];

check('the shared week range counts the Saturday appointment (3 / 1 / 1)', () => {
  const s = computeStatsForRange(DATA, getWeekRange('2026-10-01'));
  assert.equal(s.counts.total, 3);
  assert.equal(s.counts.completed, 1);
  assert.equal(s.counts.booked, 1);
  assert.equal(s.counts.cancelled, 1);
});

check('revenue = 3 000 collected + 1 000 partial = 4 000', () => {
  const s = computeStatsForRange(DATA, getWeekRange('2026-10-01'));
  assert.equal(s.money.totalRevenue, 4000);
  assert.equal(s.money.expectedRevenue, 6000, 'the cancelled 3 000 is not expected');
  assert.equal(s.money.outstandingBalance, 2000, 'only B is still owed');
});

check('the previous week is Sun 2026-09-20 .. Sat 2026-09-26 and holds D alone', () => {
  const prev = computeStatsForRange(DATA, getPreviousRange(getWeekRange('2026-10-01'), { unit: 'week' }));
  assert.deepEqual(prev.range, { start: '2026-09-20', end: '2026-09-26' });
  assert.equal(prev.counts.total, 1);
  assert.equal(prev.money.totalRevenue, 3000);
});

check('the next Saturday E is outside this week', () => {
  const s = computeStatsForRange(DATA, getWeekRange('2026-10-01'));
  assert.ok(!s.appointments.some((a) => a.appointment_id === 'E'));
});

check('the week day series spans all 7 days, zero-filled', () => {
  const s = computeStatsForRange(DATA, getWeekRange('2026-10-01'));
  assert.equal(s.daySeries.length, 7);
  assert.deepEqual(s.daySeries.map((d) => d.date), [
    '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30',
    '2026-10-01', '2026-10-02', '2026-10-03',
  ]);
  const sat = s.daySeries.find((d) => d.date === '2026-10-03');
  assert.equal(sat.appointments, 1);
  assert.equal(sat.booked, 1);
  assert.equal(sat.revenue, 1000);
  assert.equal(sat.outstanding, 2000);
  const empty = s.daySeries.find((d) => d.date === '2026-09-27');
  assert.equal(empty.appointments, 0, 'an empty day is still plotted');
  // Per-day money must add up to the period totals.
  const sumRevenue = s.daySeries.reduce((sum, d) => sum + d.revenue, 0);
  assert.equal(sumRevenue, s.money.totalRevenue);
  const sumAppts = s.daySeries.reduce((sum, d) => sum + d.appointments, 0);
  assert.equal(sumAppts, s.counts.total);
});

check('Dashboard, Analytics and Calendar agree: week and month from one service', () => {
  const week = computeStatsForRange(DATA, getWeekRange('2026-10-01'));
  const alsoWeek = computeWeekStats(DATA, '2026-10-01');
  assert.deepEqual(week.counts, alsoWeek.counts);
  assert.deepEqual(week.money, alsoWeek.money);

  const month = computeStatsForRange(DATA, getMonthRange('2026-10-01'));
  const alsoMonth = computeMonthStats(DATA, '2026-10-01');
  assert.deepEqual(month.counts, alsoMonth.counts);
  // October holds B (Saturday, still Booked) and E — the partial payment counts.
  assert.equal(month.counts.total, 2);
  assert.equal(month.counts.booked, 1);
  assert.equal(month.money.totalRevenue, 10999);
});

check("today's stats are the same service limited to today", () => {
  const today = computeTodayStats(DATA, '2026-10-01');
  assert.equal(today.range.start, '2026-10-01');
  assert.equal(today.range.end, '2026-10-01');
  assert.equal(today.count, 0);
  assert.equal(computeTodayStats(DATA, '2026-10-03').booked, 1, "Saturday B counts as today when it is");
});

// =============================================================================
// The 2026-09-16 case.
// =============================================================================
check('2026-09-16 falls in the week Sun 2026-09-13 .. Sat 2026-09-19', () => {
  assert.deepEqual(getWeekRange('2026-09-16'), { start: '2026-09-13', end: '2026-09-19' });
  const data = [
    appt({ appointment_date: '2026-09-16', appointment_time: '23:30', status: 'Booked', price: 3000, amount_paid: 1000, patient_id: 'p1' }),
    appt({ appointment_date: '2026-09-17', appointment_time: '00:00', status: 'Completed', price: 3000, amount_paid: 3000, patient_id: 'p2' }),
    appt({ appointment_date: '2026-09-19', status: 'Cancelled', price: 3000, amount_paid: 3000, patient_id: 'p3' }),
    appt({ appointment_date: '2026-09-12', status: 'Completed', price: 3000, amount_paid: 3000, patient_id: 'p4' }),
    appt({ appointment_date: '2026-09-20', status: 'Completed', price: 3000, amount_paid: 3000, patient_id: 'p5' }),
  ];
  const s = computeStatsForRange(data, getWeekRange('2026-09-16'));
  assert.equal(s.counts.total, 3);
  assert.equal(s.counts.booked, 1);
  assert.equal(s.counts.completed, 1);
  assert.equal(s.counts.cancelled, 1);
  assert.equal(s.money.totalRevenue, 4000, '23:30 partial + next-day 00:00 full');
  assert.equal(s.money.outstandingBalance, 2000);
  // The 12th (Saturday before) and the 20th (Monday after) are out.
  assert.ok(!s.appointments.some((a) => a.appointment_date === '2026-09-12'));
  assert.ok(!s.appointments.some((a) => a.appointment_date === '2026-09-20'));
});

check('a 23:30 appointment and a 00:00 one never merge into a single day', () => {
  const s = computeStatsForRange(
    [
      appt({ appointment_date: '2026-09-16', appointment_time: '23:30', status: 'Completed', price: 1000, amount_paid: 1000 }),
      appt({ appointment_date: '2026-09-17', appointment_time: '00:00', status: 'Completed', price: 1000, amount_paid: 1000 }),
    ],
    getWeekRange('2026-09-16')
  );
  assert.equal(s.daySeries.find((d) => d.date === '2026-09-16').appointments, 1);
  assert.equal(s.daySeries.find((d) => d.date === '2026-09-17').appointments, 1);
});

// =============================================================================
// Patients balances must equal the Outstanding figure.
// =============================================================================
check('sum of patient balances === Outstanding, with cancelled excluded', () => {
  const byPatient = new Map();
  for (const a of DATA) {
    const key = a.patient_id;
    if (!byPatient.has(key)) byPatient.set(key, []);
    byPatient.get(key).push(a);
  }
  let balances = 0;
  for (const list of byPatient.values()) balances += outstandingTotal(list);
  const outstanding = computeStatsForRange(DATA, getWeekRange('2026-10-01')).money.outstandingBalance;
  assert.equal(balances, outstanding);
  assert.equal(balances, 2000, "patient C's cancelled 1 000 must not be owed");
});

check('a patient with no appointments has a 0 balance', () => {
  assert.equal(outstandingTotal([]), 0);
  assert.equal(outstandingTotal(undefined), 0);
});

// =============================================================================
// New-patient series (Analytics growth curve).
// =============================================================================
check('the new-patient series counts each patient once, on their first day', () => {
  const data = [
    appt({ appointment_date: '2026-09-28', patient_id: 'p1', status: 'Completed', price: 100, amount_paid: 100 }),
    appt({ appointment_date: '2026-09-29', patient_id: 'p1', status: 'Completed', price: 100, amount_paid: 100 }),
    appt({ appointment_date: '2026-09-29', patient_id: 'p2', status: 'Cancelled', price: 100, amount_paid: 0 }),
    appt({ appointment_date: '2026-10-02', patient_id: 'p3', status: 'Booked', price: 100, amount_paid: 0 }),
  ];
  const s = computeStatsForRange(data, getWeekRange('2026-10-01'));
  const on = (d) => s.newPatientsPerDay.find((x) => x.date === d).unique;
  assert.equal(on('2026-09-28'), 1, 'p1 first visit');
  assert.equal(on('2026-09-29'), 1, 'p2 first visit; p1 is a repeat');
  assert.equal(on('2026-10-02'), 1, 'p3 first visit');
  assert.equal(on('2026-10-01'), 0);
  assert.equal(s.newPatientsPerDay.length, 7, 'zero-filled like every other series');
  assert.equal(s.counts.uniquePatients, 3);
});

// =============================================================================
// Range helpers used by the Calendar grid.
// =============================================================================
check('eachDayOfRange() and shiftDays() walk local calendar days', () => {
  const week = getWeekRange('2026-10-01');
  const days = eachDayOfRange(week);
  assert.equal(days.length, 7);
  assert.equal(days[0], '2026-09-27');
  assert.equal(days[6], '2026-10-03');
  // Month end rollover.
  assert.equal(dateKey(shiftDays('2026-01-31', 1)), '2026-02-01');
  assert.equal(dateKey(shiftDays('2026-03-01', -1)), '2026-02-28');
  assert.equal(dateKey(shiftDays(new Date(2026, 11, 31), 1)), '2027-01-01');
});

check('getTodayKey() agrees with dateKey(new Date())', () => {
  assert.equal(getTodayKey(), dateKey(new Date()));
  assert.equal(getTodayKey('2026-09-16'), '2026-09-16');
});

check('parseAppointmentDate() always returns local midnight', () => {
  const d = parseAppointmentDate('2026-09-16T23:30:00');
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 8);
  assert.equal(d.getDate(), 16);
  assert.equal(d.getHours(), 0);
});

check('getDayRange() is a one-day inclusive range', () => {
  assert.deepEqual(getDayRange('2026-10-03'), { start: '2026-10-03', end: '2026-10-03' });
  assert.equal(rangeLength(getDayRange('2026-10-03')), 1);
});

check('an inverted or empty range yields no days instead of throwing', () => {
  assert.deepEqual(eachDayOfRange({ start: '2026-10-03', end: '2026-09-27' }), []);
  assert.equal(rangeLength({ start: '2026-10-03', end: '2026-09-27' }), 0);
  assert.equal(rangeLength(null), 0);
  assert.equal(computeStatsForRange(DATA, null), null);
  assert.equal(computeStatsForRange(undefined, getWeekRange('2026-10-01')).counts.total, 0);
});

// =============================================================================
// Void regression — a voided ledger row is never paid money, on either owner.
// =============================================================================
function voidedPayment(ownerType, ownerId, amount) {
  return {
    owner_type: ownerType,
    owner_id: ownerId,
    appointment_id: ownerType === 'appointment' ? ownerId : null,
    amount,
    method: 'cash',
    voided_at: '2026-11-24T09:00:00Z',
  };
}

function activePayment(ownerType, ownerId, amount) {
  return { ...voidedPayment(ownerType, ownerId, amount), voided_at: null };
}

check('a full 1 700 payment that is voided leaves the full 1 700 outstanding', () => {
  // amount_paid is deliberately stale: the ledger must win when supplied.
  const a = appt({ appointment_id: 'void-full', status: 'Booked', price: 1700, amount_paid: 1700 });
  const ledger = [voidedPayment('appointment', 'void-full', 1700)];
  assert.equal(activePaymentsFor(ledger, 'appointment', 'void-full').length, 0);
  assert.equal(paidFromPayments(ledger, 'appointment', 'void-full'), 0);
  assert.equal(revenueOf(a, ledger), 0);
  assert.equal(outstandingOf(a, ledger), 1700);
  assert.equal(balanceTone(expectedRevenueOf(a), outstandingOf(a, ledger)), 'orange');

  const plan = { id: 'plan-void-full', status: 'In Progress', total: 1700, paid: 1700, remaining: 0 };
  const planLedger = [voidedPayment('treatment_plan', 'plan-void-full', 1700)];
  assert.equal(planPaidOf(plan, planLedger), 0, 'stale plan.paid must not survive a void');
  assert.equal(planOutstandingOf(plan, planLedger), 1700);
});

check('a partial payment that is voided leaves the full 1 700 outstanding', () => {
  const a = appt({ appointment_id: 'void-partial', status: 'Booked', price: 1700, amount_paid: 500 });
  const ledger = [voidedPayment('appointment', 'void-partial', 500)];
  assert.equal(paidFromPayments(ledger, 'appointment', 'void-partial'), 0);
  assert.equal(revenueOf(a, ledger), 0);
  assert.equal(outstandingOf(a, ledger), 1700);

  // A different, still-active partial payment on the same owner is counted.
  const mixed = [activePayment('appointment', 'void-partial', 300), ...ledger];
  assert.equal(paidFromPayments(mixed, 'appointment', 'void-partial'), 300);
  assert.equal(outstandingOf(a, mixed), 1400);
});

check('void then re-pay counts only the new non-voided payment', () => {
  const a = appt({ appointment_id: 'void-repay', status: 'Booked', price: 1700, amount_paid: 0 });
  const ledger = [
    voidedPayment('appointment', 'void-repay', 1700),
    activePayment('appointment', 'void-repay', 1700),
  ];
  assert.equal(paidFromPayments(ledger, 'appointment', 'void-repay'), 1700);
  assert.equal(revenueOf(a, ledger), 1700);
  assert.equal(outstandingOf(a, ledger), 0);
  assert.equal(balanceTone(expectedRevenueOf(a), outstandingOf(a, ledger)), 'green');
});

check('a cancelled appointment with a voided payment counts as an appointment, never as money', () => {
  const c = appt({
    appointment_id: 'void-cancelled',
    appointment_date: '2026-11-24',
    status: 'Cancelled',
    price: 1700,
    amount_paid: 1700, // stale mirror
  });
  const ledger = [voidedPayment('appointment', 'void-cancelled', 1700)];
  assert.equal(revenueOf(c, ledger), 0);
  assert.equal(expectedRevenueOf(c), 0);
  assert.equal(outstandingOf(c, ledger), 0);
  assert.equal(balanceTone(expectedRevenueOf(c), outstandingOf(c, ledger)), 'neutral');
  const stats = computeStatsForRange([c], getDayRange('2026-11-24'));
  assert.equal(stats.counts.total, 1);
  assert.equal(stats.money.totalRevenue, 0);
  assert.equal(stats.money.expectedRevenue, 0);
  assert.equal(stats.money.outstandingBalance, 0);
});

check('Dashboard/Analytics plan cards follow the same void rule', () => {
  const range = getDayRange('2026-11-24');
  const plan = {
    id: 'plan-dash',
    status: 'In Progress',
    total: 1700,
    paid: 0,
    remaining: 1700,
    created_at: '2026-11-24T09:00:00Z',
  };
  const voided = computeStatsForRange([], range, [plan]);
  assert.equal(voided.money.totalRevenue, 0);
  assert.equal(voided.money.expectedRevenue, 1700);
  assert.equal(voided.money.outstandingBalance, 1700);
  assert.equal(voided.daySeries.find((d) => d.date === '2026-11-24').outstanding, 1700);

  const repaid = computeStatsForRange([], range, [{ ...plan, paid: 1700, remaining: 0 }]);
  assert.equal(repaid.money.totalRevenue, 1700);
  assert.equal(repaid.money.outstandingBalance, 0);

  const cancelled = computeStatsForRange([], range, [{ ...plan, status: 'Cancelled', paid: 1700, remaining: 0 }]);
  assert.equal(cancelled.money.expectedRevenue, 0, 'a cancelled plan is not billable');
  assert.equal(cancelled.money.totalRevenue, 0);
  assert.equal(cancelled.money.outstandingBalance, 0);
});

// =============================================================================
console.log('\nstats-smoke: shared stats layer\n');
console.log(results.join('\n'));
console.log(`\n${passed} checks passed.`);