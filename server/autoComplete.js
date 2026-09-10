// server/autoComplete.js
// Auto-status housekeeping: any appointment still 'Booked' once its slot time
// has passed is flipped to 'Completed'. Clinic staff only manually mark the
// few appointments that are actually Cancelled; everything else is treated as
// done. A cheap predicate means the sweep is naturally idempotent.

import { query } from './db.js';

const OVERDUE_SQL = `
  UPDATE appointments
     SET status = 'Completed'
   WHERE status = 'Booked'
     AND (appointment_date < CURRENT_DATE
          OR (appointment_date = CURRENT_DATE AND appointment_time <= CURRENT_TIME))`;

/** @param {string|undefined} clinicId scope the sweep to one clinic. */
export async function completeOverdueAppointments(clinicId) {
  if (clinicId) {
    await query(`${OVERDUE_SQL} AND clinic_id = $1`, [clinicId]);
  } else {
    await query(OVERDUE_SQL);
  }
}