import { useState, useCallback } from 'react';
import { apiFetch } from '../lib/apiClient';

export const ATTENDANCE_OPTIONS = [
  { value: 'present', labelKey: 'calendar.present', color: '#22c55e' },
  { value: 'on-leave', labelKey: 'calendar.onLeave', color: '#facc15' },
  { value: 'out-of-clinic', labelKey: 'calendar.outOfClinic', color: '#ef4444' },
];

let cached = [];
let listeners = [];
let pendingFetch = null;

function notify() {
  for (const fn of listeners) fn(cached);
}

export async function fetchDoctors() {
  // Concurrent callers share one request. A failed refresh must not wipe the
  // list already on screen.
  if (pendingFetch) return pendingFetch;
  pendingFetch = (async () => {
    try {
      const data = await apiFetch('/doctors');
      cached = data || [];
    } catch (err) {
      console.error('[fetchDoctors]', err.message);
    }
    notify();
    return cached;
  })();
  try {
    return await pendingFetch;
  } finally {
    pendingFetch = null;
  }
}

export function getDoctors() {
  return cached;
}

export async function addDoctor({ name, specialty, phone, is_active = true, color, working_hours }, clinicId) {
  const data = await apiFetch('/doctors', {
    method: 'POST',
    body: { name, specialty, phone, is_active, clinic_id: clinicId, color, working_hours },
  });
  cached = [...cached, data];
  notify();
  return data;
}

export async function updateDoctor(id, updates) {
  await apiFetch(`/doctors/${id}`, { method: 'PATCH', body: updates });
  cached = cached.map(d => d.id === id ? { ...d, ...updates } : d);
  notify();
}

export async function deleteDoctor(id) {
  await apiFetch(`/doctors/${id}`, { method: 'DELETE' });
  cached = cached.filter(d => d.id !== id);
  notify();
}

export function getDoctorForAppointment(appt) {
  const doctors = getDoctors();
  if (appt.doctor_id) {
    const found = doctors.find(d => d.id === appt.doctor_id);
    if (found) return found;
  }
  if (appt.doctor) {
    const found = doctors.find(d => d.id === appt.doctor || d.name === appt.doctor);
    if (found) return found;
  }
  return doctors[0] || null;
}

export function useDoctors() {
  const [list, setList] = useState(() => cached);
  const subscribe = useCallback(() => {
    const handler = (v) => setList([...v]);
    listeners = [...listeners, handler];
    return () => { listeners = listeners.filter(fn => fn !== handler); };
  }, []);
  return { doctors: list, subscribe };
}