// src/lib/planning.js â€” shared planning primitives for Calendar, Planning,
// Find-a-slot, Timeline and Treatment Plans. Single definitions so every
// surface resolves durations, colors, working hours and money the same way.

import { getServices } from '../data/servicesData.js';

// Working-hours primitives live in their own module (no app-data imports) so
// they can be unit-tested in plain Node. Re-exported here because most callers
// already import from this file.
export {
  WEEKDAY_KEYS, minutesOf, hhmmFromMinutes, crossesMidnight, windowBounds,
  scheduleDays, workingWindow, isWorkingDate, scheduleSummary,
} from './workingHours.js';

export const DOCTOR_PALETTE = ['#4f8cff', '#22c55e', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6'];

export function doctorColor(doctor, index = 0) {
  if (doctor?.color) return doctor.color;
  return DOCTOR_PALETTE[index % DOCTOR_PALETTE.length];
}

// services carry duration (minutes). service_requested may be an id or the
// service NAME (booking stores the name) â€” match either.
export function serviceDuration(serviceRef, fallback = 30) {
  if (!serviceRef) return fallback;
  const list = getServices() || [];
  const ref = String(serviceRef).trim().toLowerCase();
  const found = list.find(
    (s) => String(s.id) === String(serviceRef) || String(s.name || '').trim().toLowerCase() === ref
  );
  const d = Number(found?.duration);
  return d > 0 ? d : fallback;
}

export function appointmentDuration(appt, fallback = 30) {
  if (Number(appt?.duration) > 0) return Number(appt.duration);
  return serviceDuration(appt?.service_requested, fallback);
}


export function clinicCurrency(clinic) {
  return clinic?.currency || 'DZD';
}

// Shared pure money rule (also used by the Node smoke tests).
export { normalizeItemPrice } from './planningMoney.js';

// Money for a treatment plan object (server returns total/paid/remaining when
// available; otherwise derive from items/payments arrays).
export function planMoney(plan) {
  if (plan && Number.isFinite(Number(plan.total)) && Number.isFinite(Number(plan.paid))) {
    const total = Number(plan.total);
    const paid = Number(plan.paid);
    return { total, paid, remaining: Math.round((total - paid) * 100) / 100 };
  }
  const items = plan?.items || [];
  const payments = plan?.payments || [];
  const total = items.reduce((s, it) => s + (Number(it.subtotal) || 0), 0);
  const paid = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  return { total, paid, remaining: Math.round((total - paid) * 100) / 100 };
}

export const PLAN_STATUSES = ['In Progress', 'Completed', 'Cancelled'];

export const PLAN_TRANSITIONS = {
  'In Progress': ['Completed', 'Cancelled'],
  Completed: [],
  Cancelled: ['In Progress'],
};
