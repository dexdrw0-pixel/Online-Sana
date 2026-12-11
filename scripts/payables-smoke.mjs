// Pure payable-item tests. Run: node scripts/payables-smoke.mjs
import assert from 'node:assert/strict';
import {
  buildPayableItems,
  payableTotals,
  planPayableState,
  PLAN_PAYABLE_STATUSES,
} from '../src/lib/payables.js';

let passed = 0;
const check = (label, fn) => { fn(); passed++; console.log('  ok', label); };

console.log('payable-item smoke tests');

check('in-progress plan with a balance is payable', () => {
  const state = planPayableState({ status: 'In Progress', total: 500, paid: 200, remaining: 300 });
  assert.equal(state.payable, true);
  assert.equal(state.reason, null);
  assert.equal(state.remaining, 300);
});

check('completed plan with a balance is also payable', () => {
  assert.deepEqual(PLAN_PAYABLE_STATUSES, ['In Progress', 'Completed']);
  assert.equal(planPayableState({ status: 'Completed', total: 100, paid: 40 }).payable, true);
});

check('cancelled plan is not payable and keeps a reason', () => {
  const state = planPayableState({ status: 'Cancelled', total: 500, paid: 0, remaining: 500 });
  assert.equal(state.payable, false);
  assert.equal(state.counted, false);
  assert.equal(state.reason, 'cancelled');
});

check('fully paid plan is not payable', () => {
  const state = planPayableState({ status: 'In Progress', total: 500, paid: 500, remaining: 0 });
  assert.equal(state.payable, false);
  assert.equal(state.reason, 'paid');
});

check('zero-total plan is not payable', () => {
  const state = planPayableState({ status: 'In Progress', total: 0, paid: 0, remaining: 0 });
  assert.equal(state.payable, false);
  assert.equal(state.reason, 'noTotal');
});

check('overpaid plan is not payable', () => {
  const state = planPayableState({ status: 'Completed', total: 100, paid: 120, remaining: -20 });
  assert.equal(state.payable, false);
  assert.equal(state.reason, 'overpaid');
});

check('payable list contains appointments and treatment plans', () => {
  const items = buildPayableItems({
    appointments: [
      { id: 'a1', appointment_id: 'a1', status: 'Booked', price: 100, amount_paid: 30, service_requested: 'Cleaning' },
      { id: 'a2', appointment_id: 'a2', status: 'Cancelled', price: 100, amount_paid: 0 },
    ],
    plans: [
      { id: 'p1', status: 'In Progress', diagnosis: 'Implant', total: 500, paid: 200, remaining: 300 },
      { id: 'p2', status: 'Cancelled', diagnosis: 'Old plan', total: 200, paid: 0, remaining: 200 },
    ],
  });
  assert.deepEqual(items.map(i => i.key), ['appointment:a1', 'appointment:a2', 'plan:p1', 'plan:p2']);
  const plan = items.find(i => i.key === 'plan:p1');
  assert.equal(plan.ownerType, 'treatment_plan');
  assert.equal(plan.ownerId, 'p1');
  assert.equal(plan.appointmentId, null);
  assert.equal(plan.payable, true);
  assert.equal(items.find(i => i.key === 'appointment:a1').payable, true);
  assert.equal(items.find(i => i.key === 'appointment:a2').payable, false);
  assert.equal(items.find(i => i.key === 'plan:p2').payable, false);
});

check('summary excludes cancelled work but includes both payable kinds', () => {
  const items = buildPayableItems({
    appointments: [
      { id: 'a1', appointment_id: 'a1', status: 'Completed', price: 100, amount_paid: 30 },
      { id: 'a2', appointment_id: 'a2', status: 'Cancelled', price: 500, amount_paid: 0 },
    ],
    plans: [{ id: 'p1', status: 'In Progress', total: 400, paid: 100, remaining: 300 }],
  });
  assert.deepEqual(payableTotals(items), { totalCost: 500, totalPaid: 130, remaining: 370 });
});

console.log(`\n${passed} checks passed.`);
