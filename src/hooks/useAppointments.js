import { useState, useEffect, useCallback, useMemo } from 'react';
import { fetchAppointments, onPaymentsChanged } from '../api';

export function useAppointments() {
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAppointments('2024-01-01', '2027-12-31');
      setAppointments(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  useEffect(() => onPaymentsChanged(() => { reload(); }), [reload]);

  const displayAppointments = useMemo(() => {
    const now = new Date();
    return appointments.map(a => {
      if (a.status !== 'Booked') return a;
      const apptDate = new Date(a.appointment_date + 'T' + (a.appointment_time || '00:00'));
      if (apptDate < now) {
        return { ...a, status: 'Completed' };
      }
      return a;
    });
  }, [appointments]);

  return { appointments: displayAppointments, loading, error, reload };
}
