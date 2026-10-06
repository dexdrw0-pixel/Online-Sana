// server/lib/availability.js
// =============================================================================
// Central scheduling engine for the planning calendar. Everything that asks
// "is this doctor free here?" or "where is the next free slot?" goes through
// these functions so double-booking can never slip through a side path.
//
// Model notes:
// - Only `Booked` appointments occupy time. Completed/Cancelled never block.
// - appointment_time is a local TIME ("HH:MM:SS"), appointment_date a local
//   DATE ("YYYY-MM-DD") — no timezone math anywhere (single-computer clinic).
// - Service durations come from `services` (matched by id or exact name);
//   anything unresolvable falls back to 30 minutes. Port of the old Postgres
//   server/lib/availability.js against SQLite (all functions take db first).
// =============================================================================

import { get, all } from '../../db/index.js';

function toMins(t) {
  const parts = String(t || '').split(':').map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
}

export function minsToTime(total) {
  const h = Math.floor(total / 60) % 24;
  const m = ((total % 60) + 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

export function clinicScheduling(db, clinicId) {
  const c = get(
    db,
    `SELECT business_hours_open, business_hours_close, slot_buffer_minutes, currency
       FROM clinics WHERE id = ?`,
    clinicId
  ) || {};
  return {
    open: c.business_hours_open || '08:00',
    close: c.business_hours_close || '18:00',
    buffer: Number.isFinite(Number(c.slot_buffer_minutes)) ? Number(c.slot_buffer_minutes) : 10,
    currency: c.currency || 'DZD',
  };
}

export function schedulingDoctors(db, clinicId) {
  return all(
    db,
    `SELECT id, name, color, working_hours FROM doctors
      WHERE clinic_id = ? AND COALESCE(is_active, 1) = 1
      ORDER BY name`,
    clinicId
  );
}

// Per-doctor working window. working_hours is a JSON text column containing
// {open, close, daysOff[]} (JS weekday 0=Sunday). Falls back to clinic hours.
export function doctorWindow(doctor, clinic) {
  let wh = {};
  try {
    wh = JSON.parse(doctor?.working_hours || '{}') || {};
  } catch {
    wh = {};
  }
  return {
    open: wh.open || clinic.open,
    close: wh.close || clinic.close,
    daysOff: Array.isArray(wh.daysOff) ? wh.daysOff : [],
  };
}

export function serviceDurationMin(db, clinicId, serviceRef) {
  if (!serviceRef) return 30;
  const ref = String(serviceRef);
  const row = get(
    db,
    `SELECT duration FROM services WHERE clinic_id = ?
       AND (id = ? OR name = ?)
     ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END
     LIMIT 1`,
    [clinicId, ref, ref, ref]
  );
  const d = Number(row?.duration);
  return d > 0 ? d : 30;
}

// Active (blocking) appointments for one doctor + day, each with its real
// duration in minutes. Pass `excludeId` when moving an existing appointment.
export function dayBlocks(db, clinicId, doctorId, date, excludeId = null) {
  const blocks = excludeId
    ? all(
        db,
        `SELECT a.id, a.appointment_time,
                COALESCE(
                  (SELECT s.duration FROM services s
                    WHERE s.clinic_id = a.clinic_id
                      AND (s.id = a.service_requested OR s.name = a.service_requested COLLATE NOCASE)
                    ORDER BY CASE WHEN s.id = a.service_requested THEN 0 ELSE 1 END
                    LIMIT 1),
                  30) AS duration
           FROM appointments a
          WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
            AND a.status = 'Booked' AND a.id <> ?
          ORDER BY a.appointment_time`,
        [clinicId, doctorId, date, excludeId]
      )
    : all(
        db,
        `SELECT a.id, a.appointment_time,
                COALESCE(
                  (SELECT s.duration FROM services s
                    WHERE s.clinic_id = a.clinic_id
                      AND (s.id = a.service_requested OR s.name = a.service_requested COLLATE NOCASE)
                    ORDER BY CASE WHEN s.id = a.service_requested THEN 0 ELSE 1 END
                    LIMIT 1),
                  30) AS duration
           FROM appointments a
          WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
            AND a.status = 'Booked'
          ORDER BY a.appointment_time`,
        [clinicId, doctorId, date]
      );
  return blocks.map((r) => {
    const start = toMins(r.appointment_time);
    const dur = Number(r.duration) > 0 ? Number(r.duration) : 30;
    return { id: r.id, start, end: start + dur };
  });
}

/**
 * Is `[startMin, startMin + duration)` bookable for this doctor on `date`
 * (YYYY-MM-DD)? Returns { free, reason } where reason is one of
 * null | 'day-off' | 'outside-hours' | 'overlap'.
 */
export function isSlotFree({
  db, clinicId, doctorId, date, startMin, duration,
  buffer = 0, excludeId = null, blocks = null, window = null, clinic = null,
}) {
  const clin = clinic || clinicScheduling(db, clinicId);
  const win = window || { open: clin.open, close: clin.close, daysOff: [] };
  const weekday = new Date(`${date}T12:00:00`).getDay();
  if (win.daysOff.includes(weekday)) return { free: false, reason: 'day-off' };
  const openMin = toMins(win.open);
  const closeMin = toMins(win.close);
  if (startMin < openMin || startMin + duration > closeMin) {
    return { free: false, reason: 'outside-hours' };
  }
  const list = blocks || dayBlocks(db, clinicId, doctorId, date, excludeId);
  const s = startMin - buffer;
  const e = startMin + duration + buffer;
  for (const b of list) {
    if (overlaps(s, e, b.start, b.end)) return { free: false, reason: 'overlap' };
  }
  return { free: true, reason: null };
}

function eachDate(from, to) {
  const out = [];
  const d = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (d <= end) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    out.push(`${y}-${m}-${day}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/**
 * Search free slots across doctors and days. Returns up to `limit` slots:
 * [{ date, time, doctor_id, doctor_name }], ordered by date then time.
 */
export function findFreeSlots({
  db, clinicId, doctorIds = null, from, to, duration = 30, buffer = null,
  stepMin = 15, limit = 60,
}) {
  const clinic = clinicScheduling(db, clinicId);
  const buf = buffer ?? clinic.buffer;
  const allDoctors = schedulingDoctors(db, clinicId);
  const doctors = doctorIds && doctorIds.length
    ? allDoctors.filter((d) => doctorIds.includes(d.id))
    : allDoctors;
  if (doctors.length === 0) return [];
  const dates = eachDate(from, to);
  const slots = [];
  for (const date of dates) {
    for (const doc of doctors) {
      const win = doctorWindow(doc, clinic);
      const weekday = new Date(`${date}T12:00:00`).getDay();
      if (win.daysOff.includes(weekday)) continue;
      const blocks = dayBlocks(db, clinicId, doc.id, date);
      const openMin = toMins(win.open);
      const closeMin = toMins(win.close);
      for (let m = openMin; m + duration <= closeMin && slots.length < limit; m += stepMin) {
        const chk = isSlotFree({
          db, clinicId, doctorId: doc.id, date, startMin: m, duration,
          buffer: buf, blocks, window: win, clinic,
        });
        if (chk.free) {
          slots.push({ date, time: minsToTime(m), doctor_id: doc.id, doctor_name: doc.name });
        }
      }
      if (slots.length >= limit) break;
    }
    if (slots.length >= limit) break;
  }
  return slots;
}

/**
 * Day occupancy for the Planning view: per doctor, booked minutes vs
 * available minutes (working window minus day-off).
 */
export function dayOccupancy(db, clinicId, date) {
  const clinic = clinicScheduling(db, clinicId);
  const doctors = schedulingDoctors(db, clinicId);
  const out = [];
  for (const doc of doctors) {
    const win = doctorWindow(doc, clinic);
    const weekday = new Date(`${date}T12:00:00`).getDay();
    const available = win.daysOff.includes(weekday)
      ? 0
      : Math.max(0, toMins(win.close) - toMins(win.open));
    const blocks = available > 0 ? dayBlocks(db, clinicId, doc.id, date) : [];
    const booked = blocks.reduce((s, b) => s + Math.max(0, b.end - b.start), 0);
    const count = blocks.length;
    out.push({
      doctor_id: doc.id,
      doctor_name: doc.name,
      doctor_color: doc.color || null,
      available_minutes: available,
      booked_minutes: Math.min(booked, available),
      appointment_count: count,
      occupancy: available > 0 ? Math.min(1, booked / available) : 0,
      fully_booked: available > 0 && booked >= available,
    });
  }
  return out;
}