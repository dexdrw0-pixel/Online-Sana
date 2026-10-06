// server/autoComplete.js
// =============================================================================
// Auto-status housekeeping: any appointment still 'Booked' once its slot time
// has passed is flipped to 'Completed'. Clinic staff only manually mark the
// few appointments that are actually Cancelled; everything else is treated as
// done. A cheap predicate means the sweep is naturally idempotent.
// =============================================================================

import { run, nowIso } from '../db/index.js';

// NOTE: the previous version compared against SQLite's DATE('now') /
// TIME('now'), which are UTC. That drifts by the machine's UTC offset around
// local midnight — in Africa/Algiers (UTC+1) an appointment at 23:30 local was
// not swept until 00:30 the next morning. We now compare against the LOCAL
// calendar day and LOCAL time of day, which is what the Calendar week view and
// the shared stats range helpers use.
const OVERDUE_SQL = `
  UPDATE appointments
     SET status = 'Completed',
         completed_at = COALESCE(completed_at, ?)
   WHERE status = 'Booked'
     AND (appointment_date < ?
          OR (appointment_date = ? AND appointment_time <= ?))`;

function localNow() {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  return { day, time };
}

/** @param {string|undefined} clinicId scope the sweep to one clinic. */
export function completeOverdueAppointments(db, clinicId) {
  const { day, time } = localNow();
  const values = [nowIso(), day, day, time];
  if (clinicId) {
    run(db, `${OVERDUE_SQL} AND clinic_id = ?`, [...values, clinicId]);
  } else {
    run(db, OVERDUE_SQL, values);
  }
}
