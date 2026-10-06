// db/bookAppointment.js
// =============================================================================
// JS port of the old `book_appointment()` Postgres SECURITY DEFINER RPC
// (supabase/migrations/00001_init.sql, section 7). Atomicity is guaranteed by
// wrapping the whole flow in one better-sqlite3 db.transaction() — either every
// patient/appointment insert happens or none of it does.
//
// Behaviour parity notes:
//   - Patient resolution: by patient_id, else by exact phone, else by folded
//     name (Phase 1 accepted folding the exact-name match so "emilie" finds
//     stored "Émilie"). New patients get name_search populated at insert.
//   - Slot conflict: exact clinic + doctor + date + time + status='Booked'
//     race is caught INSIDE the transaction; the handler still runs the
//     duration-aware overlap check before calling this (see ipc/handlers).
//   - Errors keep their old contract so response mapping is unchanged:
//       Invalid patient id -> Error('Patient <id> not found for this clinic')
//       Missing identifier   -> Error('A patient_id or a phone number is required to book an appointment')
//       Exact-slot clash     -> Error('SLOT_UNAVAILABLE:<patient>:<HH:MM>')
// =============================================================================

import { uuid, foldForSearch, toCents } from './index.js';

/** True when value is a real calendar date in YYYY-MM-DD (rejects 2026-02-30). */
function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t)) return false;
  return new Date(t).toISOString().slice(0, 10) === value;
}

/** Normalize an incoming time to HH:MM:SS (accepts HH:MM or HH:MM:SS). */
export function normalizeTime(value) {
  const s = String(value ?? '').trim();
  if (!s) return s;
  const parts = s.split(':');
  return parts.length === 2 ? `${s}:00` : s;
}

/**
 * Atomically book an appointment, resolving / creating the patient the same way
 * the old RPC did.
 * @param {import('better-sqlite3').Database} db
 * @param {object} opts
 * @param {string} opts.clinicId
 * @param {string} opts.date            YYYY-MM-DD
 * @param {string} opts.time            HH:MM or HH:MM:SS
 * @param {string|null} [opts.patientId]
 * @param {string|null} [opts.doctorId]
 * @param {string|null} [opts.name]
 * @param {string|null} [opts.phone]
 * @param {string|null} [opts.service]
 * @param {number} [opts.price]         dinars (converted to cents for storage)
 * @returns {{ appointment_id: string, patient_id: string,
 *             patient_created: boolean, warned_duplicate: boolean,
 *             matched_patient_name: string|null }}
 */
export function bookAppointment(db, opts = {}) {
  const {
    clinicId,
    date,
    time,
    patientId = null,
    doctorId = null,
    name = null,
    phone = null,
    service = null,
    price = 0,
  } = opts;

  // ── Input validation (strictly within the current clinic) ─────────────────
  if (!clinicId) throw new Error('A clinic is required to book an appointment');
  if (typeof date !== 'string' || !isValidDateString(date)) {
    throw new Error('INVALID_DATE:p_date must be a real calendar date in YYYY-MM-DD format');
  }
  const vTime = normalizeTime(time);
  if (!vTime) throw new Error('INVALID_TIME:a start time is required to book an appointment');

  const tx = db.transaction(() => {
    const vPhone = String(phone ?? '').trim();
    const vName = String(name ?? '').trim();
    const vPrice = toCents(price);

    let vPatientId = null;
    let vPatientCreated = false;
    let vWarned = false;
    let vMatchedName = null;

    // ── Resolve the patient ────────────────────────────────────────────────
    if (patientId) {
      const row = db.prepare('SELECT id, name FROM patients WHERE id = ? AND clinic_id = ?').get(patientId, clinicId);
      if (!row) throw new Error(`PATIENT_NOT_FOUND:Patient ${patientId} not found for this clinic`);
      vPatientId = row.id;
      vMatchedName = row.name ?? null;
    } else if (vPhone !== '') {
      const row = db.prepare(
        `SELECT id, name FROM patients
          WHERE clinic_id = ? AND phone_number = ?
          ORDER BY created_at ASC, id ASC
          LIMIT 1`
      ).get(clinicId, vPhone);
      if (!row) {
        const pid = uuid();
        const resolvedName = vName !== '' ? vName : 'Unknown';
        db.prepare(
          `INSERT INTO patients (id, clinic_id, name, phone_number, name_search)
           VALUES (?, ?, ?, ?, ?)`
        ).run(pid, clinicId, resolvedName, vPhone, foldForSearch(resolvedName));
        vPatientId = pid;
        vPatientCreated = true;
      } else {
        vPatientId = row.id;
        vMatchedName = row.name ?? null;
        if (vName !== '' && foldForSearch(vName) !== foldForSearch(vMatchedName ?? '')) {
          vWarned = true;
        }
      }
    } else if (vName !== '') {
      const needle = foldForSearch(vName);
      const row = db.prepare(
        `SELECT id FROM patients
          WHERE clinic_id = ? AND name_search = ?
          ORDER BY created_at ASC, id ASC
          LIMIT 1`
      ).get(clinicId, needle);
      if (!row) {
        const pid = uuid();
        db.prepare(
          `INSERT INTO patients (id, clinic_id, name, phone_number, name_search)
           VALUES (?, ?, ?, '', ?)`
        ).run(pid, clinicId, vName, needle);
        vPatientId = pid;
        vPatientCreated = true;
      } else {
        vPatientId = row.id;
      }
    } else {
      throw new Error('A patient_id or a phone number is required to book an appointment');
    }

    // ── Exact-slot conflict check (same doctrine as the old RPC) ───────────
    if (doctorId) {
      const doc = db.prepare('SELECT id FROM doctors WHERE id = ? AND clinic_id = ?').get(doctorId, clinicId);
      if (!doc) throw new Error(`DOCTOR_NOT_FOUND:Doctor ${doctorId} not found for this clinic`);
      const conflict = db.prepare(
        `SELECT p.name AS name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
          WHERE a.clinic_id = ? AND a.doctor_id = ?
            AND a.appointment_date = ? AND a.appointment_time = ?
            AND a.status = 'Booked'
          LIMIT 1`
      ).get(clinicId, doctorId, date, vTime);
      if (conflict) {
        throw new Error(`SLOT_UNAVAILABLE:${conflict.name}:${String(vTime).slice(0, 5)}`);
      }
    }

    // ── Insert the appointment ─────────────────────────────────────────────
    const appointmentId = uuid();
    db.prepare(
      `INSERT INTO appointments
         (id, clinic_id, patient_id, doctor_id, appointment_date, appointment_time,
          service_requested, price, status, amount_paid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Booked', 0)`
    ).run(appointmentId, clinicId, vPatientId, doctorId, date, vTime, service ?? null, vPrice);

    return {
      appointment_id: appointmentId,
      patient_id: vPatientId,
      patient_created: vPatientCreated,
      warned_duplicate: vWarned,
      matched_patient_name: vMatchedName,
    };
  });

  return tx();
}