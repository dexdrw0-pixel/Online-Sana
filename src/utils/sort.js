import { todayLocal } from './dates';

export function sortByNearestAppointment(appointments) {
  const todayStr = todayLocal();

  return [...appointments].sort((a, b) => {
    const aIsPast = a.appointment_date < todayStr;
    const bIsPast = b.appointment_date < todayStr;

    if (aIsPast && !bIsPast) return 1;
    if (!aIsPast && bIsPast) return -1;

    const dateCmp = a.appointment_date.localeCompare(b.appointment_date);
    if (dateCmp !== 0) return dateCmp;

    return a.appointment_time.localeCompare(b.appointment_time);
  });
}
