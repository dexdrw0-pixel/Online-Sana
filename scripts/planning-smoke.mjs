// Per-day working-hours tests. Run: node scripts/planning-smoke.mjs
import assert from 'node:assert/strict';
import {
  scheduleDays, workingWindow, windowBounds, crossesMidnight, isWorkingDate,
  scheduleSummary, hhmmFromMinutes, minutesOf,
} from '../src/lib/workingHours.js';
import { normalizeItemPrice } from '../src/lib/planningMoney.js';
import { buildPlanPdfHtml } from '../src/lib/buildPlanPdfHtml.js';
import { balanceTone } from '../src/lib/statsRules.js';
import { planPayableState } from '../src/lib/payables.js';

let passed = 0;
const check = (label, fn) => { fn(); passed++; console.log('  ok', label); };

const CLINIC = { open: '08:00', close: '18:00' };
// 2026-10-04 is a Sunday, 2026-10-05 Monday, 2026-10-09 Friday, 2026-10-10 Saturday.
const SUN = '2026-10-04', MON = '2026-10-05', FRI = '2026-10-09', SAT = '2026-10-10';

console.log('planning smoke tests');

check('legacy open/close applies to every working day', () => {
  const days = scheduleDays({ working_hours: { open: '09:00', close: '17:00' } }, CLINIC);
  assert.equal(days[0].open, '09:00');
  assert.equal(days[6].close, '17:00');
  assert.equal(days[0].off, false);
});

check('legacy daysOff still marks days off', () => {
  const doc = { working_hours: { open: '09:00', close: '17:00', daysOff: [5, 6] } };
  const friday = workingWindow(doc, CLINIC, FRI);
  assert.equal(friday.off, true);
  assert.equal(isWorkingDate(FRI, friday), false);
  assert.equal(isWorkingDate(SUN, workingWindow(doc, CLINIC, SUN)), true);
});

check('per-day map gives each day its own window', () => {
  const doc = { working_hours: { days: {
    0: { open: '08:00', close: '12:00', off: false },
    1: { open: '13:00', close: '17:00', off: false },
  } } };
  const sun = workingWindow(doc, CLINIC, SUN);
  const mon = workingWindow(doc, CLINIC, MON);
  assert.deepEqual([sun.open, sun.close], ['08:00', '12:00']);
  assert.deepEqual([mon.open, mon.close], ['13:00', '17:00']);
});

check('a day missing from the map falls back to clinic hours', () => {
  const doc = { working_hours: { days: { 1: { open: '13:00', close: '17:00', off: false } } } };
  const sat = workingWindow(doc, CLINIC, SAT);
  assert.deepEqual([sat.open, sat.close], ['08:00', '18:00']);
});

check('off day inside the map returns no window', () => {
  const doc = { working_hours: { days: {
    0: { open: '', close: '', off: true },
    1: { open: '13:00', close: '17:00', off: false },
  } } };
  assert.equal(workingWindow(doc, CLINIC, SUN).off, true);
  assert.equal(workingWindow(doc, CLINIC, SUN).open, null);
});

check('overnight shift is detected and extends past midnight', () => {
  const night = { open: '22:00', close: '06:00' };
  assert.equal(crossesMidnight(night), true);
  assert.deepEqual(windowBounds(night), { start: 1320, end: 1800 });
  assert.equal(crossesMidnight({ open: '08:00', close: '17:00' }), false);
});

check('same-day shift bounds are unchanged', () => {
  assert.deepEqual(windowBounds({ open: '08:00', close: '17:00' }), { start: 480, end: 1020 });
});

check('an overnight appointment before the open time is rejected', () => {
  const bounds = windowBounds({ open: '22:00', close: '06:00' });
  const at01 = minutesOf('01:00');
  assert.ok(at01 < bounds.start);            // 01:00 belongs to the previous shift
  const at23 = minutesOf('23:00');
  assert.ok(at23 >= bounds.start && at23 + 30 <= bounds.end);
});

check('window with no usable hours has no bounds', () => {
  assert.equal(windowBounds({ open: null, close: null }), null);
  assert.equal(windowBounds(null), null);
});

check('widest window is used when no date is given', () => {
  const doc = { working_hours: { days: {
    0: { open: '08:00', close: '12:00', off: false },
    3: { open: '09:00', close: '19:00', off: false },
  } } };
  const w = workingWindow(doc, CLINIC);
  assert.deepEqual([w.open, w.close], ['08:00', '19:00']);
});

check('a fully-off week falls back to clinic hours for grid sizing', () => {
  const doc = { working_hours: { days: { 0: { off: true, open: '', close: '' } } } };
  const w = workingWindow(doc, CLINIC);
  assert.deepEqual([w.open, w.close], ['08:00', '18:00']);
});

check('summary groups consecutive identical days', () => {
  const doc = { working_hours: { days: {
    0: { open: '08:00', close: '17:00', off: false },
    1: { open: '08:00', close: '17:00', off: false },
    2: { open: '08:00', close: '17:00', off: false },
    3: { open: '08:00', close: '17:00', off: false },
    4: { open: '', close: '', off: true },
    5: { open: '', close: '', off: true },
    6: { open: '', close: '', off: true },
  } } };
  const groups = scheduleSummary(doc, CLINIC, (k) => k);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].days, [0, 1, 2, 3]);
  assert.equal(groups[1].days.length, 3);
});

check('hhmmFromMinutes wraps overnight values', () => {
  assert.equal(hhmmFromMinutes(1800), '06:00');
  assert.equal(hhmmFromMinutes(1320), '22:00');
  assert.equal(hhmmFromMinutes(510), '08:30');
});

check('normalizeItemPrice rejects blank/negative/NaN and rounds to cents', () => {
  assert.equal(normalizeItemPrice(''), 0);
  assert.equal(normalizeItemPrice(null), 0);
  assert.equal(normalizeItemPrice(-10), 0);
  assert.equal(normalizeItemPrice('not-a-number'), 0);
  assert.equal(normalizeItemPrice('1,5'), 1.5);
  assert.equal(normalizeItemPrice('1005'), 1005);
  assert.equal(normalizeItemPrice('12.345'), 12.35);
});

check('plan PDF renders item prices, total, paid and remaining', () => {
  const html = buildPlanPdfHtml({
    plan: { id: 'plan-123', patient_name: 'Test Patient', status: 'Approved', diagnosis: 'Checkup' },
    items: [
      { description: 'Cleaning', unit_price: 1500.5 },
      { description: 'Filling', unit_price: 200 },
    ],
    payments: [{ amount: 1000.5, method: 'cash', note: 'Deposit', paid_at: '2026-11-01T10:00:00Z' }],
    history: [],
    clinic: { name: 'Sana Clinic' },
    currency: 'DZD',
    locale: 'en',
    t: (_key, fallback) => fallback,
  });
  assert.match(html, /Cleaning/);
  assert.match(html, /Filling/);
  assert.match(html, /1,500\.50 DZD/);
  assert.match(html, /200\.00 DZD/);
  assert.match(html, /1,700\.50 DZD/);
  assert.match(html, /1,000\.50 DZD/);
  assert.match(html, /700\.00 DZD/);
});

// =============================================================================
// Treatment-plan payment lifecycle — the same void rule as the patient profile.
// =============================================================================
const voidedPlanPayment = (ownerId, amount) => ({
  owner_type: 'treatment_plan',
  owner_id: ownerId,
  amount,
  method: 'cash',
  voided_at: '2026-11-24T09:00:00Z',
});
const activePlanPayment = (ownerId, amount) => ({
  ...voidedPlanPayment(ownerId, amount),
  voided_at: null,
});

check('a plan payment that is voided returns the plan to its full outstanding balance', () => {
  const plan = { id: 'plan-full-void', status: 'In Progress', total: 1700, paid: 1700, remaining: 0 };
  const state = planPayableState(plan, [voidedPlanPayment('plan-full-void', 1700)]);
  assert.equal(state.total, 1700);
  assert.equal(state.paid, 0, 'the stale paid mirror is ignored when the ledger is available');
  assert.equal(state.remaining, 1700);
  assert.equal(state.payable, true);
  assert.equal(state.reason, null);
  assert.equal(balanceTone(state.total, state.remaining), 'orange');
});

check('a partial plan payment that is voided returns the plan to its full outstanding balance', () => {
  const plan = { id: 'plan-partial-void', status: 'Completed', total: 1700, paid: 500, remaining: 1200 };
  const state = planPayableState(plan, [voidedPlanPayment('plan-partial-void', 500)]);
  assert.equal(state.paid, 0);
  assert.equal(state.remaining, 1700);
  assert.equal(state.payable, true);
  assert.equal(balanceTone(state.total, state.remaining), 'orange');
});

check('a voided plan payment followed by a new payment is genuinely settled', () => {
  const plan = { id: 'plan-repay', status: 'In Progress', total: 1700, paid: 0, remaining: 1700 };
  const ledger = [
    voidedPlanPayment('plan-repay', 1700),
    activePlanPayment('plan-repay', 1700),
  ];
  const state = planPayableState(plan, ledger);
  assert.equal(state.paid, 1700);
  assert.equal(state.remaining, 0);
  assert.equal(state.payable, false);
  assert.equal(state.reason, 'paid');
  assert.equal(balanceTone(state.total, state.remaining), 'green');
});

check('a zero-total plan with no payments stays neutral, not green', () => {
  const state = planPayableState({ id: 'plan-zero', status: 'In Progress', total: 0, paid: 0, remaining: 0 }, []);
  assert.equal(state.reason, 'noTotal');
  assert.equal(balanceTone(state.total, state.remaining), 'neutral');
});

console.log(`\n${passed} checks passed`);