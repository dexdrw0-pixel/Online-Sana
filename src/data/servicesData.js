import { apiFetch } from '../lib/apiClient';

let cached = [];
let listeners = [];
let pendingFetch = null;

function notify() {
  for (const fn of listeners) fn(cached);
}

export async function fetchServices() {
  // Concurrent callers share one request. A failed refresh must not wipe the
  // list already on screen.
  if (pendingFetch) return pendingFetch;
  pendingFetch = (async () => {
    try {
      const data = await apiFetch('/services');
      cached = data || [];
    } catch (err) {
      console.error('[fetchServices]', err.message);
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

export function getServices() {
  return cached;
}

export function getServiceName(serviceId) {
  if (!serviceId) return undefined;
  const svc = cached.find(s => s.id === serviceId);
  return svc?.name;
}

export async function addService({ name, price, duration }, clinicId) {
  const data = await apiFetch('/services', {
    method: 'POST',
    body: { name, price: +price, duration: +duration, clinic_id: clinicId },
  });
  cached = [...cached, data];
  notify();
  return data;
}

export async function updateService(id, updates) {
  await apiFetch(`/services/${id}`, { method: 'PATCH', body: updates });
  cached = cached.map(s => s.id === id ? { ...s, ...updates } : s);
  notify();
}

export async function deleteService(id) {
  await apiFetch(`/services/${id}`, { method: 'DELETE' });
  cached = cached.filter(s => s.id !== id);
  notify();
}