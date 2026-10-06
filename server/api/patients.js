// server/api/patients.js — search / group / lookup / CRUD / notes / plans /
// timeline. Port of server/routes/patients.js. French-accent search uses the
// patients.name_search shadow column (foldForSearch) as agreed in Phase 1.
// The timeline is the dedicated rewrite (JS merge instead of one PG UNION ALL).

import { get, all, run, uuid, fromCents, foldForSearch } from '../../db/index.js';
import { ok, badRequest, notFound } from './util.js';

function patientBelongs(db, patientId, clinicId) {
  if (!get(db, 'SELECT id FROM patients WHERE id = ? AND clinic_id = ?', patientId, clinicId)) {
    throw notFound('Patient not found');
  }
}

const normalizePlanStatus = (() => {
  const PLAN_STATUSES = ['In Progress', 'Completed', 'Cancelled'];
  return (s) => {
    if (s === 'Planned' || s === 'Draft' || s === 'Approved') return 'In Progress';
    if (s === 'Canceled') return 'Cancelled';
    return PLAN_STATUSES.includes(s) ? s : null;
  };
})();

/** GET /patients — registry list (every clinic patient, with or without yet an appointment). */
function listPatients(db, req) {
  const rows = all(
    db,
    `SELECT id, name, phone_number, notes, created_at
       FROM patients
      WHERE clinic_id = ?
      ORDER BY name COLLATE NOCASE ASC`,
    req.auth.clinicId
  );
  return ok(rows || []);
}

/** GET /patients/search?q= — accent/case-insensitive via name_search. */
function searchPatients(db, req) {
  const q = String(req.query.q || '').trim();
  if (!q) return ok([]);
  const folded = `%${foldForSearch(q)}%`;
  const rows = all(
    db,
    `SELECT id, name, phone_number, created_at
       FROM patients WHERE clinic_id = ?
         AND (name_search LIKE ? OR phone_number LIKE ?)
      ORDER BY created_at DESC LIMIT 50`,
    [req.auth.clinicId, folded, folded]
  );
  return ok(rows);
}

/** GET /patients/group?phone=&patientId= */
function patientGroup(db, req) {
  const phone = String(req.query.phone || '');
  const patientId = req.query.patientId || null;
  const rows = all(
    db,
    'SELECT id, name, phone_number FROM patients WHERE clinic_id = ? ORDER BY created_at DESC LIMIT 500',
    req.auth.clinicId
  );
  const result = (rows || []).filter((p) => {
    if (p.phone_number) return String(p.phone_number).replace(/\s+/g, '') === phone.replace(/\s+/g, '');
    return false;
  });
  if (patientId && !result.some((p) => p.id === patientId)) {
    const me = get(db, 'SELECT id, name, phone_number FROM patients WHERE id = ? AND clinic_id = ?',
      patientId, req.auth.clinicId);
    if (me) result.push(me);
  }
  return ok(result);
}

/** GET /patients/lookup?phone= — earliest canonical patient with exact phone. */
function lookupPatient(db, req) {
  const phone = String(req.query.phone || '');
  const digits = phone.replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (!digits) return ok(null);
  const rows = all(
    db,
    `SELECT * FROM patients
      WHERE clinic_id = ? AND REPLACE(REPLACE(phone_number, ' ', ''), '-', '') LIKE '%' || ? || '%'
      ORDER BY created_at ASC, id ASC
      LIMIT 1`,
    [req.auth.clinicId, digits]
  );
  const canonical = rows.find(
    (r) => r.phone_number && r.phone_number.replace(/[^\d+]/g, '').replace(/^\+/, '') === digits
  ) || null;
  return ok(canonical);
}

/** POST /patients — find-or-create (canonical phone, then folded exact name). */
function findOrCreatePatient(db, req) {
  const b = req.body || {};
  const phone = String(b.phone || '').trim();
  const name = String(b.name || '').trim();

  if (phone) {
    const digits = phone.replace(/[^\d+]/g, '').replace(/^\+/, '');
    const rows = all(
      db,
      `SELECT * FROM patients
        WHERE clinic_id = ? AND phone_number LIKE '%' || ? || '%'
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
      [req.auth.clinicId, digits]
    );
    const canonical = rows.find(
      (r) => r.phone_number && r.phone_number.replace(/[^\d+]/g, '').replace(/^\+/, '') === digits
    );
    if (canonical) return ok(canonical);
  }
  if (name) {
    const exact = get(
      db,
      'SELECT * FROM patients WHERE clinic_id = ? AND name_search = ? ORDER BY created_at ASC LIMIT 1',
      [req.auth.clinicId, foldForSearch(name)]
    );
    if (exact) return ok(exact);
  }
  const resolvedName = name || 'Unknown';
  const row = get(
    db,
    'INSERT INTO patients (id, clinic_id, name, phone_number, name_search) VALUES (?, ?, ?, ?, ?) RETURNING *',
    [uuid(), req.auth.clinicId, resolvedName, phone, foldForSearch(resolvedName)]
  );
  return ok(row, 201);
}

/** GET /patients/:id */
function getPatient(db, req) {
  patientBelongs(db, req.params.id, req.auth.clinicId);
  const row = get(db, 'SELECT * FROM patients WHERE id = ? AND clinic_id = ?', req.params.id, req.auth.clinicId);
  return ok(row);
}

/** PATCH /patients/:id — keep name_search in sync with name. */
function patchPatient(db, req) {
  patientBelongs(db, req.params.id, req.auth.clinicId);
  const b = req.body || {};
  const updates = [];
  const values = [];
  for (const key of ['name', 'phone_number', 'notes']) {
    if (b[key] !== undefined) {
      if (key === 'name') {
        values.push(String(b[key]));
        updates.push('name = ?');
        values.push(foldForSearch(b[key]));
        updates.push('name_search = ?');
      } else {
        values.push(b[key]);
        updates.push(`${key} = ?`);
      }
    }
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.id, req.auth.clinicId);
  const row = get(db, `UPDATE patients SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`, values);
  return ok(row || {});
}

// ── Patient notes ────────────────────────────────────────────────────────────

function listNotes(db, req) {
  patientBelongs(db, req.params.patientId, req.auth.clinicId);
  const rows = all(
    db,
    `SELECT n.*, d.name AS doctor_name
       FROM patient_notes n
       LEFT JOIN doctors d ON d.id = n.doctor_id AND d.clinic_id = n.clinic_id
      WHERE n.patient_id = ? AND n.clinic_id = ?
      ORDER BY n.created_at DESC`,
    [req.params.patientId, req.auth.clinicId]
  );
  return ok(rows || []);
}

function createNote(db, req) {
  patientBelongs(db, req.params.patientId, req.auth.clinicId);
  const b = req.body || {};
  const row = get(
    db,
    'INSERT INTO patient_notes (id, clinic_id, patient_id, doctor_id, note_text) VALUES (?, ?, ?, ?, ?) RETURNING *',
    [uuid(), req.auth.clinicId, req.params.patientId, b.doctor_id || null, b.note_text || '']
  );
  return ok(row, 201);
}

function patchNote(db, req) {
  const row = get(
    db,
    'UPDATE patient_notes SET note_text = COALESCE(?, note_text), doctor_id = COALESCE(?, doctor_id) WHERE id = ? AND clinic_id = ? RETURNING *',
    [req.body?.note_text ?? null, req.body?.doctor_id ?? null, req.params.noteId, req.auth.clinicId]
  );
  if (!row) throw notFound('Note not found');
  return ok(row);
}

function deleteNote(db, req) {
  const res = run(db, 'DELETE FROM patient_notes WHERE id = ? AND clinic_id = ?', req.params.noteId, req.auth.clinicId);
  if (res.changes === 0) throw notFound('Note not found');
  return ok({ success: true });
}

// ── Treatment plans for one patient ──────────────────────────────────────────

function patientPlans(db, req) {
  patientBelongs(db, req.params.patientId, req.auth.clinicId);
  const rows = all(
    db,
    `SELECT p.*,
       COALESCE((SELECT SUM(i.subtotal) FROM treatment_plan_items i WHERE i.plan_id = p.id), 0) AS total_cents,
       COALESCE((SELECT SUM(pm.amount) FROM payments pm
                 WHERE pm.clinic_id = p.clinic_id AND pm.owner_type = 'treatment_plan' AND pm.owner_id = p.id AND pm.voided_at IS NULL), 0) AS paid_cents
      FROM treatment_plans p
      WHERE patient_id = ? AND clinic_id = ?
      ORDER BY created_at DESC`,
    [req.params.patientId, req.auth.clinicId]
  );
  return ok((rows || []).map((r) => {
    const tc = Number(r.total_cents) || 0;
    const pc = Number(r.paid_cents) || 0;
    delete r.total_cents;
    delete r.paid_cents;
    return { ...r, total: fromCents(tc), paid: fromCents(pc), remaining: fromCents(tc - pc) };
  }));
}

function createPatientPlan(db, req) {
  patientBelongs(db, req.params.patientId, req.auth.clinicId);
  const b = req.body || {};
  const status = normalizePlanStatus(b.status || 'In Progress');
  if (!status) throw badRequest('Invalid plan status');
  const row = get(
    db,
    `INSERT INTO treatment_plans (id, clinic_id, patient_id, doctor_id, diagnosis, procedures, status, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [uuid(), req.auth.clinicId, req.params.patientId,
      b.doctor_id || null, b.diagnosis || '', b.procedures || '', status, b.notes || '']
  );
  return ok(row, 201);
}

function patchPatientPlan(db, req) {
  const b = req.body || {};
  const updates = [];
  const values = [];
  for (const key of ['diagnosis', 'procedures', 'notes', 'doctor_id']) {
    if (b[key] !== undefined) {
      values.push(b[key]);
      updates.push(`${key} = ?`);
    }
  }
  if (b.status !== undefined) {
    const normalized = normalizePlanStatus(b.status);
    if (!normalized) throw badRequest('Invalid plan status');
    values.push(normalized);
    updates.push('status = ?');
    values.push(new Date().toISOString());
    updates.push('status_time = ?');
  }
  if (updates.length === 0) return ok({ unchanged: true });
  values.push(req.params.planId, req.auth.clinicId);
  const row = get(db, `UPDATE treatment_plans SET ${updates.join(', ')} WHERE id = ? AND clinic_id = ? RETURNING *`, values);
  if (!row) throw notFound('Plan not found');
  return ok(row);
}

function deletePatientPlan(db, req) {
  const res = run(db, 'DELETE FROM treatment_plans WHERE id = ? AND clinic_id = ?', req.params.planId, req.auth.clinicId);
  if (res.changes === 0) throw notFound('Plan not found');
  return ok({ success: true });
}

// ── Unified patient timeline (derived; no separate event store) ──────────────
// Dedicated rewrite of the old single PG UNION ALL: each typed section is tiny
// and deterministic, merged + sorted in JS. Pagination by `before` (ISO cursor)
// and `limit` (1..50), newest first. Payload shape is identical to the old one.

const TIMELINE_TYPES = ['appointment', 'plan', 'payment', 'note', 'file'];

function resolveServiceMeta(services, ref) {
  if (!ref) return '';
  const folded = foldForSearch(ref);
  const byId = services.find((s) => s.id === ref);
  if (byId) return byId.name;
  const byName = services.find((s) => foldForSearch(s.name) === folded);
  if (byName) return byName.name;
  return ref;
}

function timelineQuery(req, db) {
  const { clinicId, patientId } = { clinicId: req.auth.clinicId, patientId: req.params.patientId };
  patientBelongs(db, patientId, clinicId);
  const want = String(req.query.types || '').split(',').map((s) => s.trim()).filter(Boolean);
  const types = want.length ? TIMELINE_TYPES.filter((t) => want.includes(t)) : [...TIMELINE_TYPES];
  const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
  const before = req.query.before || null;

  if (types.length === 0) return ok({ events: [], hasMore: false });

  const services = all(db, 'SELECT id, name FROM services WHERE clinic_id = ?', clinicId);
  const doctors = all(db, 'SELECT id, name FROM doctors WHERE clinic_id = ?', clinicId);
  const doctorName = (id) => {
    if (!id) return '';
    const d = doctors.find((x) => x.id === id);
    return d ? d.name : '';
  };

  const events = [];

  if (types.includes('appointment')) {
    const rows = all(
      db,
      `SELECT * FROM appointments WHERE clinic_id = ? AND patient_id = ?`,
      [clinicId, patientId]
    );
    for (const a of rows) {
      const title = resolveServiceMeta(services, a.service_requested);
      const subtitle =
        `${a.appointment_date} · ${String(a.appointment_time).slice(0, 5)}` +
        (a.doctor_id ? ` · ${doctorName(a.doctor_id)}` : '');
      const extra = { appointment_id: a.id, doctor_id: a.doctor_id, date: a.appointment_date, time: String(a.appointment_time).slice(0, 5) };
      events.push({ kind: 'appointment_created', occurred_at: a.created_at, ref_id: a.id, title, subtitle, amount: null, status: a.status, extra });
      if (a.status === 'Completed') {
        events.push({ kind: 'appointment_completed', occurred_at: a.completed_at ?? a.created_at, ref_id: a.id, title, subtitle, amount: null, status: a.status, extra });
      }
      if (a.status === 'Cancelled') {
        events.push({ kind: 'appointment_canceled', occurred_at: a.canceled_at ?? a.created_at, ref_id: a.id, title, subtitle, amount: null, status: a.status, extra });
      }
    }
  }

  if (types.includes('plan')) {
    const rows = all(
      db,
      `SELECT * FROM treatment_plans WHERE clinic_id = ? AND patient_id = ?`,
      [clinicId, patientId]
    );
    for (const p of rows) {
      const subtitle = p.doctor_id ? doctorName(p.doctor_id) : '';
      const extra = { plan_id: p.id };
      events.push({ kind: 'plan_created', occurred_at: p.created_at, ref_id: p.id, title: p.diagnosis || '', subtitle, amount: null, status: p.status, extra });
      if (p.approved_at) {
        events.push({ kind: 'plan_approved', occurred_at: p.approved_at, ref_id: p.id, title: p.diagnosis || '', subtitle, amount: null, status: p.status, extra });
      }
      if (p.status_time && new Date(p.status_time).getTime() - new Date(p.created_at).getTime() > 60_000) {
        events.push({ kind: 'plan_status', occurred_at: p.status_time, ref_id: p.id, title: p.diagnosis || '', subtitle, amount: null, status: p.status, extra });
      }
    }
  }

  if (types.includes('payment')) {
    const rows = all(
      db,
      `SELECT pm.*, a.service_requested, a.appointment_date, tp.diagnosis
         FROM payments pm
         LEFT JOIN appointments a ON a.id = pm.owner_id AND pm.owner_type = 'appointment'
         LEFT JOIN treatment_plans tp ON tp.id = pm.owner_id AND pm.owner_type = 'treatment_plan'
        WHERE pm.clinic_id = ? AND pm.patient_id = ? AND pm.voided_at IS NULL`,
      [clinicId, patientId]
    );
    for (const pm of rows) {
      const title = pm.service_requested || pm.diagnosis || 'Payment';
      const subtitle = pm.method + (pm.appointment_date ? ` · ${pm.appointment_date}` : '');
      events.push({
        kind: 'payment',
        occurred_at: pm.paid_at,
        ref_id: pm.id,
        title,
        subtitle,
        amount: pm.amount / 100,
        status: null,
        extra: { payment_id: pm.id, owner_type: pm.owner_type, owner_id: pm.owner_id, appointment_id: pm.appointment_id },
      });
    }
  }

  if (types.includes('note')) {
    const rows = all(
      db,
      `SELECT n.*, d.name AS doctor_name
         FROM patient_notes n
         LEFT JOIN doctors d ON d.id = n.doctor_id
        WHERE n.clinic_id = ? AND n.patient_id = ?`,
      [clinicId, patientId]
    );
    for (const n of rows) {
      events.push({
        kind: 'note',
        occurred_at: n.created_at,
        ref_id: n.id,
        title: String(n.note_text || '').slice(0, 90),
        subtitle: n.doctor_name || '',
        amount: null,
        status: null,
        extra: { note_id: n.id },
      });
    }
  }

  if (types.includes('file')) {
    const rows = all(
      db,
      `SELECT * FROM patient_files WHERE clinic_id = ? AND patient_id = ?`,
      [clinicId, patientId]
    );
    for (const f of rows) {
      events.push({
        kind: 'file',
        occurred_at: f.created_at,
        ref_id: f.id,
        title: f.file_name,
        subtitle: f.file_type || '',
        amount: null,
        status: null,
        extra: { file_id: f.id, file_size_bytes: f.file_size_bytes, file_type: f.file_type },
      });
    }
  }

  const filtered = before ? events.filter((e) => String(e.occurred_at) < before) : events;
  filtered.sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  const hasMore = filtered.length > limit;
  return ok({ events: filtered.slice(0, limit), hasMore });
}

export default (db) => [
  { method: 'GET', path: '/patients', handler: (req) => listPatients(db, req) },
  { method: 'GET', path: '/patients/search', handler: (req) => searchPatients(db, req) },
  { method: 'GET', path: '/patients/group', handler: (req) => patientGroup(db, req) },
  { method: 'GET', path: '/patients/lookup', handler: (req) => lookupPatient(db, req) },
  { method: 'POST', path: '/patients', handler: (req) => findOrCreatePatient(db, req) },
  { method: 'GET', path: '/patients/:id', handler: (req) => getPatient(db, req) },
  { method: 'PATCH', path: '/patients/:id', handler: (req) => patchPatient(db, req) },
  { method: 'GET', path: '/patients/:patientId/notes', handler: (req) => listNotes(db, req) },
  { method: 'POST', path: '/patients/:patientId/notes', handler: (req) => createNote(db, req) },
  { method: 'PATCH', path: '/patients/notes/:noteId', handler: (req) => patchNote(db, req) },
  { method: 'DELETE', path: '/patients/notes/:noteId', handler: (req) => deleteNote(db, req) },
  { method: 'GET', path: '/patients/:patientId/timeline', handler: (req) => timelineQuery(req, db) },
  { method: 'GET', path: '/patients/:patientId/plans', handler: (req) => patientPlans(db, req) },
  { method: 'POST', path: '/patients/:patientId/plans', handler: (req) => createPatientPlan(db, req) },
  { method: 'PATCH', path: '/patients/plans/:planId', handler: (req) => patchPatientPlan(db, req) },
  { method: 'DELETE', path: '/patients/plans/:planId', handler: (req) => deletePatientPlan(db, req) },
];

export { TIMELINE_TYPES };