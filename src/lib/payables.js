// Pure payable-item rules for the patient Payments tab.
//
// There is no /payables endpoint: the client builds its list from the patient's
// appointments and treatment plans. Every paid/outstanding figure comes from
// statsRules.js, so a voided payment is excluded on every surface.

import {
  PLAN_PAYABLE_STATUSES,
  countsAsRevenue,
  expectedRevenueOf,
  normalizePlanStatus,
  planPaidOf,
  planTotalOf,
  revenueOf,
  outstandingOf,
  roundMoney,
} from './statsRules.js';

export { PLAN_PAYABLE_STATUSES };

export function planMoneyFields(plan, payments) {
  const total = planTotalOf(plan);
  const paid = planPaidOf(plan, payments);
  if (!Array.isArray(payments) && Number.isFinite(Number(plan?.remaining))) {
    return { total, paid, remaining: roundMoney(plan.remaining) };
  }
  return { total, paid, remaining: roundMoney(total - paid) };
}

export function appointmentPayableState(appt, payments) {
  const total = roundMoney(expectedRevenueOf(appt));
  const paid = roundMoney(revenueOf(appt, payments));
  const remaining = roundMoney(outstandingOf(appt, payments));
  if (!countsAsRevenue(appt?.status)) {
    return { total, paid, remaining, payable: false, counted: false, reason: 'cancelled' };
  }
  if (total <= 0) {
    return { total, paid, remaining, payable: false, counted: true, reason: 'noTotal' };
  }
  if (remaining < 0) {
    return { total, paid, remaining, payable: false, counted: true, reason: 'overpaid' };
  }
  if (remaining === 0) {
    return { total, paid, remaining, payable: false, counted: true, reason: 'paid' };
  }
  return { total, paid, remaining, payable: true, counted: true, reason: null };
}

export function planPayableState(plan, payments) {
  const { total, paid, remaining } = planMoneyFields(plan, payments);
  const status = normalizePlanStatus(plan?.status || 'In Progress');
  if (!PLAN_PAYABLE_STATUSES.includes(status)) {
    return { total, paid, remaining, status, payable: false, counted: false, reason: 'cancelled' };
  }
  if (total <= 0) {
    return { total, paid, remaining, status, payable: false, counted: true, reason: 'noTotal' };
  }
  if (remaining < 0) {
    return { total, paid, remaining, status, payable: false, counted: true, reason: 'overpaid' };
  }
  if (remaining === 0) {
    return { total, paid, remaining, status, payable: false, counted: true, reason: 'paid' };
  }
  return { total, paid, remaining, status, payable: true, counted: true, reason: null };
}

export function buildPayableItems({ appointments = [], plans = [], payments } = {}) {
  const appointmentItems = (appointments || []).map((appt) => {
    const id = appt?.id || appt?.appointment_id;
    return {
      kind: 'appointment',
      key: `appointment:${id}`,
      id,
      ownerType: 'appointment',
      ownerId: id,
      appointmentId: id,
      title: appt?.service_requested || '',
      date: appt?.appointment_date || '',
      status: appt?.status || '',
      ...appointmentPayableState(appt, payments),
    };
  });

  const planItems = (plans || []).map((plan) => {
    const id = plan?.id;
    return {
      kind: 'plan',
      key: `plan:${id}`,
      id,
      ownerType: 'treatment_plan',
      ownerId: id,
      appointmentId: null,
      title: plan?.diagnosis || '',
      date: plan?.created_at ? String(plan.created_at).slice(0, 10) : '',
      ...planPayableState(plan, payments),
    };
  });

  return [...appointmentItems, ...planItems];
}

export function payableTotals(items = []) {
  return items.reduce((acc, item) => {
    if (!item?.counted) return acc;
    acc.totalCost += Number(item.total) || 0;
    acc.totalPaid += Number(item.paid) || 0;
    acc.remaining += Number(item.remaining) || 0;
    return acc;
  }, { totalCost: 0, totalPaid: 0, remaining: 0 });
}
