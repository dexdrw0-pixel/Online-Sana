import { dateKey, getDayRange, getWeekRange, getMonthRange, eachDayOfRange, isWithinRange } from '../utils/dates.js';
import {
  countsAsAppointment,
  countsAsRevenue,
  dateKeyOfPlan,
  planCountsAsRevenue,
  planOutstandingOf,
  planPaidOf,
  planTotalOf,
  revenueOf,
  expectedRevenueOf,
  outstandingOf,
  roundMoney,
} from './statsRules.js';

// The shared data provider for stats. All stats are derived from an array of
// appointments already normalized (see api.mapAppointment): each appointment has
// appointment_date in "YYYY-MM-DD", appointment_time, status, price, amount_paid.
function keyOf(a) {
  return a?.appointment_id || `${a?.appointment_date || ''}:${a?.appointment_time || ''}:${a?.patient_id || a?.name || ''}`;
}

/**
 * Compute full stats for a given period range (returned by getWeekRange,
 * getMonthRange, etc). Both ends are inclusive date keys.
 */
export function computeStatsForRange(appointments, range, plans = []) {
  if (!range) return null;

  const current = (appointments || []).filter((a) => isWithinRange(a.appointment_date, range));
  // Treatment plans have no visit date; attribute them to their own event date
  // so a plan payment void changes the same collected/outstanding cards.
  const currentPlans = (plans || []).filter((plan) => {
    const day = dateKeyOfPlan(plan);
    return day && isWithinRange(day, range)
      && planCountsAsRevenue(plan?.status || 'In Progress');
  });
  const planRevenue = roundMoney(currentPlans.reduce((s, plan) => s + planPaidOf(plan), 0));
  const planExpected = roundMoney(currentPlans.reduce((s, plan) => s + planTotalOf(plan), 0));
  const planOutstanding = roundMoney(currentPlans.reduce((s, plan) => s + planOutstandingOf(plan), 0));

  const booked = current.filter((a) => a.status === 'Booked').length;
  const completed = current.filter((a) => a.status === 'Completed').length;
  const cancelled = current.filter((a) => a.status === 'Cancelled').length;
  const totalAppointments = current.filter((a) => countsAsAppointment(a.status)).length;

  const totalRevenue = roundMoney(current.filter((a) => countsAsRevenue(a.status))
    .reduce((s, a) => s + revenueOf(a), 0) + planRevenue);
  const expectedRevenue = roundMoney(current.filter((a) => countsAsRevenue(a.status))
    .reduce((s, a) => s + expectedRevenueOf(a), 0) + planExpected);
  const outstandingBalance = roundMoney(current.filter((a) => countsAsRevenue(a.status))
    .reduce((s, a) => s + outstandingOf(a), 0) + planOutstanding);

  // Day series spanning the full range. Revenue trend and per-day charts use
  // this so empty days produce zero rows (rather than dropping entire days).
  const dayMap = {};
  for (const dayKey of eachDayOfRange(range)) dayMap[dayKey] = {
    date: dayKey,
    appointments: 0,
    booked: 0,
    completed: 0,
    cancelled: 0,
    revenue: 0,
    expectedRevenue: 0,
    outstanding: 0,
  };
  for (const a of current) {
    const day = dateKey(a.appointment_date);
    if (!day || !dayMap[day]) continue;
    dayMap[day].appointments += countsAsAppointment(a.status) ? 1 : 0;
    if (a.status === 'Booked') dayMap[day].booked += 1;
    if (a.status === 'Completed') dayMap[day].completed += 1;
    if (a.status === 'Cancelled') dayMap[day].cancelled += 1;
    if (countsAsRevenue(a.status)) {
      dayMap[day].revenue += revenueOf(a);
      dayMap[day].expectedRevenue += expectedRevenueOf(a);
      dayMap[day].outstanding += outstandingOf(a);
    }
  }
  for (const plan of currentPlans) {
    const day = dateKeyOfPlan(plan);
    if (!day || !dayMap[day]) continue;
    dayMap[day].revenue += planPaidOf(plan);
    dayMap[day].expectedRevenue += planTotalOf(plan);
    dayMap[day].outstanding += planOutstandingOf(plan);
  }
  const appointmentsPerDay = Object.values(dayMap).sort((a, b) => a.date.localeCompare(b.date));

  // Service breakdown is based on revenue-applicable appointments (non-cancelled)
  // but the count is the number of appointments. The Analytics page counts
  // top services by how many such appointments exist in the period.
  const svcMap = {};
  for (const a of current.filter((x) => countsAsRevenue(x.status))) {
    const svc = a.service_requested || a.service || 'Unspecified';
    if (!svcMap[svc]) svcMap[svc] = { service: svc, count: 0, revenue: 0, outstanding: 0 };
    svcMap[svc].count += 1;
    svcMap[svc].revenue += revenueOf(a);
    svcMap[svc].outstanding += outstandingOf(a);
  }
  const topServices = Object.values(svcMap).sort((a, b) => b.count - a.count || b.revenue - a.revenue);

  // New-patient series: how many previously unseen patients had their first
  // appointment on each day of the range. Built from the same zero-filled day
  // list so the Analytics growth curve never skips a day.
  const patientsByDay = {};
  for (const a of current) {
    const day = dateKey(a.appointment_date);
    if (!day || !dayMap[day]) continue;
    const p = a.patient_id || keyOf(a);
    if (!p) continue;
    if (!patientsByDay[day]) patientsByDay[day] = new Set();
    patientsByDay[day].add(p);
  }
  const seenPatients = new Set();
  const newPatientsPerDay = appointmentsPerDay.map((day) => {
    let unique = 0;
    for (const p of patientsByDay[day.date] || []) {
      if (seenPatients.has(p)) continue;
      seenPatients.add(p);
      unique += 1;
    }
    return { date: day.date, unique };
  });

  return {
    range,
    appointments: current,
    counts: {
      total: totalAppointments,
      booked,
      completed,
      cancelled,
      uniquePatients: seenPatients.size,
    },
    money: {
      totalRevenue,
      expectedRevenue,
      outstandingBalance,
    },
    daySeries: appointmentsPerDay,
    newPatientsPerDay,
    topServices,
  };
}

export function computeTodayStats(appointments, reference, plans = []) {
  const range = getDayRange(reference ?? new Date());
  const s = computeStatsForRange(appointments, range, plans);
  const todayAppointments = s?.appointments || [];
  return {
    range,
    appointments: todayAppointments,
    count: todayAppointments.length,
    revenue: s?.money?.totalRevenue || 0,
    outstanding: s?.money?.outstandingBalance || 0,
    booked: s?.counts?.booked || 0,
    completed: s?.counts?.completed || 0,
    cancelled: s?.counts?.cancelled || 0,
    daySeries: s?.daySeries || [],
  };
}

export function computeWeekStats(appointments, reference, plans = []) {
  const range = getWeekRange(reference);
  return computeStatsForRange(appointments, range, plans);
}

export function computeMonthStats(appointments, reference, plans = []) {
  const range = getMonthRange(reference);
  return computeStatsForRange(appointments, range, plans);
}

export function computePeriodStats(appointments, period, reference, plans = []) {
  if (period === 'day') return computeStatsForRange(appointments, getDayRange(reference), plans);
  if (period === 'month') return computeStatsForRange(appointments, getMonthRange(reference), plans);
  return computeStatsForRange(appointments, getWeekRange(reference), plans);
}
