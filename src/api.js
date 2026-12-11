import { apiFetch, fileUrl } from './lib/apiClient';

function mapAppointment(row) {
  const rawDate = row?.appointment_date;
  return {
    ...row,
    appointment_date: rawDate ? String(rawDate).slice(0, 10) : rawDate,
    appointment_id: row.id,
    doctor: row.doctor_id,
    name: row.patients?.name || '',
    phone_number: row.patients?.phone_number || '',
  };
}

function toPatientIds(patientIdOrIds) {
  return Array.isArray(patientIdOrIds) ? patientIdOrIds : [patientIdOrIds];
}

function normalizePhone(phone) {
  return (phone || '').replace(/[^\d+]/g, '').replace(/^\+/, '');
}

// Identity key for a person. Duplicate profiles (same phone, different ids)
// collapse to the same key so the UI can dedupe them.
export function personKey(patient) {
  const digits = normalizePhone(patient?.phone_number);
  if (digits) return `phone:${digits}`;
  return `name:${(patient?.name || 'Unknown').trim().toLowerCase()}`;
}

export async function fetchAppointments(startDate, endDate) {
  const params = new URLSearchParams();
  if (startDate) params.set('start', startDate);
  if (endDate) params.set('end', endDate);
  const qs = params.toString() ? `?${params.toString()}` : '';
  try {
    const data = await apiFetch(`/appointments${qs}`);
    return (data || []).map(mapAppointment);
  } catch (err) {
    console.error('[fetchAppointments]', err.message);
    return [];
  }
}

export async function fetchPatientDetail(appointmentId) {
  const data = await apiFetch(`/appointments/${appointmentId}`);
  return mapAppointment(data);
}

// All patient ids that belong to the same real person (self + legacy duplicates).
export async function fetchPatientGroup({ clinic_id, patientId, phone }) {
  if (!clinic_id) return [patientId].filter(Boolean);
  const params = new URLSearchParams();
  if (phone) params.set('phone', phone);
  if (patientId) params.set('patientId', patientId);
  try {
    const rows = await apiFetch(`/patients/group?${params.toString()}`);
    const ids = (rows || []).map(r => r.id);
    if (patientId && !ids.includes(patientId)) ids.push(patientId);
    return ids;
  } catch (err) {
    console.error('[fetchPatientGroup]', err.message);
    return [patientId].filter(Boolean);
  }
}

async function findCanonicalPatientByPhone({ clinic_id, phone }) {
  void clinic_id; // server scopes lookup to the session's clinic
  const digits = normalizePhone(phone);
  if (!digits) return null;
  try {
    const data = await apiFetch(`/patients/lookup?phone=${encodeURIComponent(phone)}`);
    return data || null;
  } catch (err) {
    console.error('[findCanonicalPatientByPhone]', err.message);
    return null;
  }
}

async function findCanonicalPatientByName({ clinic_id, name }) {
  void clinic_id;
  if (!name?.trim()) return null;
  try {
    const rows = await apiFetch(`/patients/search?q=${encodeURIComponent(name.trim())}`);
    return (rows || []).find(r => (r.name || '').trim().toLowerCase() === name.trim().toLowerCase()) || null;
  } catch (err) {
    console.error('[findCanonicalPatientByName]', err.message);
    return null;
  }
}

// Server does the canonical lookup + create atomically (POST /api/patients).
export async function findOrCreatePatient({ clinic_id, name, phone }) {
  if (!clinic_id) throw new Error('clinic_id is required');
  const data = await apiFetch('/patients', {
    method: 'POST',
    body: { clinic_id, name, phone },
  });
  emitDataChanged();
  return data;
}

export async function fetchPatients() {
  try {
    const data = await apiFetch('/patients');
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[fetchPatients]', err.message);
    return [];
  }
}

export async function searchPatients({ clinic_id, query }) {
  if (!clinic_id) throw new Error('clinic_id is required');
  const q = (query || '').trim();
  if (!q) return [];
  const data = await apiFetch(`/patients/search?q=${encodeURIComponent(q)}`);
  const seen = new Set();
  const result = [];
  (data || []).forEach(p => {
    const key = personKey(p);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(p);
  });
  return result;
}

const SLOT_UNAVAILABLE_RE = /SLOT_UNAVAILABLE/;

// Single authoritative booking path — the local server always has the atomic
// book_appointment RPC available, so there is no client fallback anymore.
export async function bookAppointment({ p_clinic_id, p_doctor_id, p_name, p_phone, p_date, p_time, p_service, p_price, p_patient_id, p_duration }) {
  try {
    const rpcResult = await apiFetch('/appointments/book', {
      method: 'POST',
      body: {
        p_clinic_id,
        p_date,
        p_time,
        p_patient_id: p_patient_id || null,
        p_doctor_id: p_doctor_id || null,
        p_name: p_name || null,
        p_phone: p_phone || null,
        p_service: p_service || null,
        p_price: p_price ?? 0,
        p_duration: p_duration ?? null,
      },
    });
        emitDataChanged();
    return {
      appointment_id: rpcResult.appointment_id,
      patient_id: rpcResult.patient_id,
      patient_created: !!rpcResult.patient_created,
      warned_duplicate: !!rpcResult.warned_duplicate,
      matched_patient_name: rpcResult.matched_patient_name || null,
    };
  } catch (err) {
    if (err.status === 409) {
      // Shape the caller already understands: { message, details }.
      const details = err.data?.details || {};
      if (SLOT_UNAVAILABLE_RE.test(details.conflictName || '')) {
        throw { message: 'Slot unavailable', details: { conflictName: details.conflictName, conflictTime: details.conflictTime, suggestedSlots: details.suggestedSlots || [] } };
      }
      throw { message: err.data?.error || err.message, details: { ...details, suggestedSlots: details.suggestedSlots || [] } };
    }
    throw { message: err.message, details: {} };
  }
}

export async function findPatientByAppointment({ clinic_id, phone, name }) {
  if (phone?.trim()) {
    const existing = await findCanonicalPatientByPhone({ clinic_id, phone });
    if (existing) return existing;
  }
  if (name?.trim()) {
    return findCanonicalPatientByName({ clinic_id, name });
  }
  return null;
}

export async function fetchPatientAppointments(patientIds) {
  const ids = toPatientIds(patientIds).filter(Boolean);
  if (ids.length === 0) return [];
  const lists = await Promise.all(ids.map(id => apiFetch(`/appointments/patient/${id}`)));
  const merged = lists.flat() || [];
  const seen = new Set();
  return merged
    .sort((a, b) => String(b.appointment_date).localeCompare(String(a.appointment_date)) || String(b.appointment_time).localeCompare(String(a.appointment_time)))
    .filter(a => (seen.has(a.id) ? false : (seen.add(a.id), true)))
    .map(mapAppointment);
}

export async function updatePatient(patientId, { name, phone_number, notes }) {
  const updates = {};
  if (name !== undefined) updates.name = name;
  if (phone_number !== undefined) updates.phone_number = phone_number;
  if (notes !== undefined) updates.notes = notes;
  if (Object.keys(updates).length === 0) return;
  await apiFetch(`/patients/${patientId}`, { method: 'PATCH', body: updates });
  emitDataChanged();
}

export async function updatePatientNotes(patientId, notes) {
  await updatePatient(patientId, { notes });
}

export async function cancelAppointment(appointmentId) {
  const data = await apiFetch(`/appointments/${appointmentId}/cancel`, { method: 'POST' });
  emitDataChanged();
  return data;
}

// ─── Treatment Plans ────────────────────────────────────────────────────────

export async function fetchTreatmentPlans(patientIds) {
  const ids = toPatientIds(patientIds).filter(Boolean);
  if (ids.length === 0) return [];
  const lists = await Promise.all(ids.map(id => apiFetch(`/patients/${id}/plans`)));
  const merged = lists.flat() || [];
  const seen = new Set();
  return merged
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .filter(p => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

export async function createTreatmentPlan({ patient_id, clinic_id, doctor_id, diagnosis, procedures, status, notes }) {
  void clinic_id; // server scopes to the session's clinic
  const data = await apiFetch(`/patients/${patient_id}/plans`, {
    method: 'POST',
    body: { doctor_id, diagnosis, procedures, status, notes },
  });
  emitDataChanged();
  return data;
}

export async function updateTreatmentPlan(planId, updates) {
  const editable = {};
  for (const key of ['diagnosis', 'procedures', 'status', 'notes', 'doctor_id']) {
    if (updates[key] !== undefined) editable[key] = updates[key];
  }
  const data = await apiFetch(`/patients/plans/${planId}`, { method: 'PATCH', body: editable });
  emitDataChanged();
  return data;
}

export async function deleteTreatmentPlan(planId) {
  await apiFetch(`/patients/plans/${planId}`, { method: 'DELETE' });
  emitDataChanged();
}

// ─── Patient Notes ──────────────────────────────────────────────────────────

export async function fetchPatientNotes(patientIds) {
  const ids = toPatientIds(patientIds).filter(Boolean);
  if (ids.length === 0) return [];
  const lists = await Promise.all(ids.map(id => apiFetch(`/patients/${id}/notes`)));
  const merged = lists.flat() || [];
  const seen = new Set();
  return merged
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .filter(n => (seen.has(n.id) ? false : (seen.add(n.id), true)));
}

export async function createPatientNote({ patient_id, clinic_id, doctor_id, note_text }) {
  void clinic_id;
  const data = await apiFetch(`/patients/${patient_id}/notes`, {
    method: 'POST',
    body: { doctor_id, note_text },
  });
  emitDataChanged();
  return data;
}

export async function updatePatientNote(noteId, { note_text }) {
  const data = await apiFetch(`/patients/notes/${noteId}`, { method: 'PATCH', body: { note_text } });
  emitDataChanged();
  return data;
}

export async function deletePatientNote(noteId) {
  await apiFetch(`/patients/notes/${noteId}`, { method: 'DELETE' });
  emitDataChanged();
}

// ─── Patient Files ──────────────────────────────────────────────────────────

const FILE_ALLOWED_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/svg+xml'];
const FILE_MAX_SIZE = 20 * 1024 * 1024; // 20 MB
const FILE_BLOCKED_EXT = ['exe', 'dll', 'bat', 'cmd', 'php', 'js', 'html', 'sh'];

export function validateFile(file) {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (FILE_BLOCKED_EXT.includes(ext)) return 'File type not allowed';
  if (!FILE_ALLOWED_TYPES.includes(file.type)) return 'Only PDF, PNG, JPG, JPEG, SVG allowed';
  if (file.size > FILE_MAX_SIZE) return 'File must be under 20 MB';
  return null;
}

// Uploads AND records the file row in one multipart request (the server stores
// it on local disk and inserts patient_files). Returns the stored path.
export async function uploadPatientFile(patientId, file) {
  const formData = new FormData();
  formData.append('file', file);
  const data = await apiFetch(`/patients/${patientId}/files`, { method: 'POST', formData });
  emitDataChanged();
  return data.path;
}

// The row is already created by uploadPatientFile above; this exists to keep
// the old two-step callers working without double-inserting.
export async function createPatientFile() {
  return { success: true };
}

export function getPatientFileUrl(path) {
  return fileUrl(path);
}

// The disk file is removed together with the DB row on delete; no separate
// storage call exists locally.
export async function deletePatientFileStorage() {
  return undefined;
}

export async function fetchPatientFiles(patientIds) {
  const ids = toPatientIds(patientIds).filter(Boolean);
  if (ids.length === 0) return [];
  try {
    const lists = await Promise.all(ids.map(id => apiFetch(`/patients/${id}/files`)));
    const merged = lists.flat() || [];
    const seen = new Set();
    return merged
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .filter(f => (seen.has(f.id) ? false : (seen.add(f.id), true)));
  } catch (err) {
    console.error('[fetchPatientFiles]', err.message);
    return [];
  }
}

export async function deletePatientFile(fileId) {
  await apiFetch(`/files/${fileId}`, { method: 'DELETE' });
  emitDataChanged();
}

// ─── Appointments (update) ──────────────────────────────────────────────────

export async function updateAppointment({ p_appointment_id, p_date, p_time, p_doctor_id, p_service, p_price, p_status, p_duration }) {
  const body = {};
  if (p_date !== undefined) body.p_date = p_date;
  if (p_time !== undefined) body.p_time = p_time;
  if (p_doctor_id !== undefined) body.p_doctor_id = p_doctor_id;
  if (p_service !== undefined) body.p_service = p_service;
  if (p_price !== undefined) body.p_price = p_price;
  if (p_status !== undefined) body.p_status = p_status;
  if (p_duration !== undefined) body.p_duration = p_duration;
  if (Object.keys(body).length === 0) return;

  try {
    const data = await apiFetch(`/appointments/${p_appointment_id}`, { method: 'PATCH', body });
    emitDataChanged();
    return data;
  } catch (err) {
    if (err.status === 409) {
      throw { message: 'Slot unavailable', details: { conflict: true, ...(err.data?.details || {}) } };
    }
    throw { message: err.message, details: {} };
  }
}

// ─── Payments (single source of truth) ────────────────────────────────────
// Cross-cutting event bus so any surface that shows balances or revenue can
// refetch when a payment is recorded/edited/voided elsewhere.
const paymentsChangedListeners = new Set();

export function onPaymentsChanged(listener) {
  paymentsChangedListeners.add(listener);
  return () => paymentsChangedListeners.delete(listener);
}

export function emitPaymentsChanged() {
  for (const fn of paymentsChangedListeners) {
    try { fn(); } catch (err) { console.error('[emitPaymentsChanged]', err); }
  }
  emitDataChanged();
}

// ─── Data changed (any mutation) ──────────────────────────────────────────
// Broader bus: fired on ANY write (appointments, patients, plans, notes,
// payments, inventory, files) so mounted dashboards/analytics and hooks can
// refetch immediately instead of waiting for the next mount.
const dataChangedListeners = new Set();

export function onDataChanged(listener) {
  dataChangedListeners.add(listener);
  return () => dataChangedListeners.delete(listener);
}

export function emitDataChanged() {
  for (const fn of dataChangedListeners) {
    try { fn(); } catch (err) { console.error('[emitDataChanged]', err); }
  }
}

export async function fetchPayments({ owner_type, owner_id, patient_id, show_voided } = {}) {
  const params = new URLSearchParams();
  if (owner_type && owner_id) { params.set('owner_type', owner_type); params.set('owner_id', owner_id); }
  if (patient_id) params.set('patient_id', patient_id);
  if (show_voided) params.set('show_voided', 'true');
  const qs = params.toString() ? `?${params.toString()}` : '';
  try {
    return (await apiFetch(`/payments${qs}`)) || [];
  } catch (err) {
    console.error('[fetchPayments]', err.message);
    return [];
  }
}

export async function recordPayment({ owner_type, owner_id, appointment_id, amount, method, note, paid_at }) {
  const data = await apiFetch('/payments', {
    method: 'POST',
    body: { owner_type, owner_id, appointment_id, amount, method, note, paid_at },
  });
  emitDataChanged();
  return data;
}

export async function voidPayment(paymentId) {
  await apiFetch(`/payments/${paymentId}`, { method: 'DELETE' });
  emitDataChanged();
}

export async function updatePayment(paymentId, { amount, method, note, paid_at }) {
  const body = {};
  if (amount !== undefined) body.amount = amount;
  if (method !== undefined) body.method = method;
  if (note !== undefined) body.note = note;
  if (paid_at !== undefined) body.paid_at = paid_at;
  if (Object.keys(body).length === 0) return null;
  const data = await apiFetch(`/payments/${paymentId}`, { method: 'PATCH', body });
  emitDataChanged();
  return data;
}

// ─── Availability & occupancy ─────────────────────────────────────────────

export async function fetchAvailability({ doctor_ids, from, to, duration, service_id, buffer } = {}) {
  const params = new URLSearchParams();
  if (doctor_ids && doctor_ids.length) params.set('doctor_id', doctor_ids.join(','));
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (duration) params.set('duration', duration);
  if (service_id) params.set('service_id', service_id);
  if (buffer !== undefined && buffer !== null) params.set('buffer', buffer);
  const data = await apiFetch(`/appointments/availability?${params.toString()}`);
  return data || { slots: [] };
}

export async function fetchOccupancy({ from, to } = {}) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const data = await apiFetch(`/appointments/occupancy?${params.toString()}`);
  return data?.days || [];
}

// ─── Patient timeline (derived feed) ──────────────────────────────────────

export async function fetchPatientTimeline(patientId, { types, limit = 10, before } = {}) {
  if (!patientId) return { events: [], hasMore: false };
  const params = new URLSearchParams();
  if (types && types.length) params.set('types', types.join(','));
  params.set('limit', limit);
  if (before) params.set('before', before);
  try {
    const data = await apiFetch(`/patients/${patientId}/timeline?${params.toString()}`);
    return { events: data?.events || [], hasMore: !!data?.hasMore };
  } catch (err) {
    console.error('[fetchPatientTimeline]', err.message);
    return { events: [], hasMore: false };
  }
}

// ─── Treatment plans (structured) ─────────────────────────────────────────

export async function fetchClinicPlans({ status, doctor_id, q } = {}) {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (doctor_id) params.set('doctor_id', doctor_id);
  if (q) params.set('q', q);
  const qs = params.toString() ? `?${params.toString()}` : '';
  try {
    return (await apiFetch(`/plans${qs}`)) || [];
  } catch (err) {
    console.error('[fetchClinicPlans]', err.message);
    return [];
  }
}

export async function fetchPlan(planId) {
  return apiFetch(`/plans/${planId}`);
}

export async function createPlanFull({ patient_id, doctor_id, diagnosis, procedures, status, notes, items }) {
  const data = await apiFetch('/plans', {
    method: 'POST',
    body: { patient_id, doctor_id, diagnosis, procedures, status, notes, items },
  });
  emitDataChanged();
  return data;
}

export async function updatePlanFull(planId, updates) {
  const editable = {};
  for (const key of ['diagnosis', 'procedures', 'status', 'notes', 'doctor_id', 'note']) {
    if (updates[key] !== undefined) editable[key] = updates[key];
  }
  const data = await apiFetch(`/plans/${planId}`, { method: 'PATCH', body: editable });
  emitDataChanged();
  return data;
}

export async function fetchPlanHistory(planId) {
  try {
    return (await apiFetch(`/plans/${planId}/history`)) || [];
  } catch (err) {
    console.error('[fetchPlanHistory]', err.message);
    return [];
  }
}

export async function addPlanItem(planId, { description, quantity, unit_price, discount_pct }) {
  const data = await apiFetch(`/plans/${planId}/items`, {
    method: 'POST',
    body: { description, quantity, unit_price, discount_pct },
  });
  emitDataChanged();
  return data;
}

export async function updatePlanItem(itemId, updates) {
  const editable = {};
  for (const key of ['description', 'quantity', 'unit_price', 'discount_pct']) {
    if (updates[key] !== undefined) editable[key] = updates[key];
  }
  const data = await apiFetch(`/plans/items/${itemId}`, { method: 'PATCH', body: editable });
  emitDataChanged();
  return data;
}

export async function deletePlanItem(itemId) {
  await apiFetch(`/plans/items/${itemId}`, { method: 'DELETE' });
  emitDataChanged();
}

// ─── Inventory ──────────────────────────────────────────────────────────────

export const INVENTORY_ITEM_COLUMNS = 'id, clinic_id, name, category, unit, quantity_on_hand, reorder_threshold, unit_cost, supplier, expiry_date, created_at, updated_at';

export async function fetchInventoryItems(clinicId) {
  if (!clinicId) return [];
  try {
    return await apiFetch('/inventory/items');
  } catch (err) {
    console.error('[fetchInventoryItems]', err.message);
    return [];
  }
}

export async function createInventoryItem({ clinic_id, name, category, unit, quantity_on_hand, reorder_threshold, unit_cost, supplier, expiry_date }) {
  if (!clinic_id) throw new Error('clinic_id is required');
  if (!name?.trim()) throw new Error('name is required');
  const data = await apiFetch('/inventory/items', {
    method: 'POST',
    body: {
      clinic_id,
      name: name.trim(),
      category: category?.trim() || null,
      unit: unit?.trim() || null,
      quantity_on_hand: quantity_on_hand ?? 0,
      reorder_threshold: reorder_threshold ?? 0,
      unit_cost: unit_cost ?? null,
      supplier: supplier?.trim() || null,
      expiry_date: expiry_date || null,
    },
  });
  emitDataChanged();
  return data;
}

export async function updateInventoryItem(id, updates) {
  if (!id) throw new Error('item id is required');
  const data = await apiFetch(`/inventory/items/${id}`, { method: 'PATCH', body: updates });
  emitDataChanged();
  return data;
}

export const INVENTORY_CHANGE_TYPES = ['restock', 'usage', 'adjustment', 'waste'];

export async function logInventoryTransaction({ clinic_id, item_id, change_type, quantity_change, note }) {
  if (!clinic_id) throw new Error('clinic_id is required');
  if (!item_id) throw new Error('item_id is required');
  if (!INVENTORY_CHANGE_TYPES.includes(change_type)) throw new Error('invalid change_type');
  if (typeof quantity_change !== 'number' || !Number.isFinite(quantity_change) || quantity_change === 0) {
    throw new Error('quantity_change must be a non-zero number');
  }
  if (change_type === 'restock' && quantity_change <= 0) throw new Error('restock requires a positive quantity');
  if ((change_type === 'usage' || change_type === 'waste') && quantity_change >= 0) throw new Error('usage/waste requires a negative quantity');
  const data = await apiFetch('/inventory/transactions', {
    method: 'POST',
    body: { clinic_id, item_id, change_type, quantity_change, note: note?.trim() || null },
  });
  emitDataChanged();
  return data;
}