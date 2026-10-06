// Per-day working-hours tests. Run: node scripts/planning-smoke.mjs
import assert from 'node:assert/strict';
import {
  scheduleDays, workingWindow, windowBounds, crossesMidnight, isWorkingDate,
  scheduleSummary, hhmmFromMinutes, minutesOf,
} from '../src/lib/workingHours.js';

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

console.log(`\n${passed} checks passed`);