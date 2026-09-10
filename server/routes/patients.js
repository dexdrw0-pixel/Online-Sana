import { Router } from 'express';
import { query } from '../db.js';
import { normalizePlanStatus, PLAN_STATUSES } from './plans.js';

const router = Router();

async function patientBelongsTo(req, res, next) {
  const { rows } = await query(
    'SELECT id FROM patients WHERE id = $1 AND clinic_id = $2',
    [req.params.patientId || req.params.id, req.auth.clinicId]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Patient not found' });
  return next();
}

// GET /api/patients/search?q=
router.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json([]);
    const { rows } = await query(
      `SELECT id, name, phone_number, created_at
       FROM patients WHERE clinic_id = $1
         AND (name ILIKE $2 OR phone_number ILIKE $2)
       ORDER BY created_at DESC LIMIT 50`,
      [req.auth.clinicId, `%${q}%`]
    );
    return res.json(rows);
  } catch (err) { return next(err); }
});

// GET /api/patients/group?phone=&patientId=
router.get('/group', async (req, res, next) => {
  try {
    const phone = String(req.query.phone || '');
    const patientId = req.query.patientId || null;
    const { rows } = await query(
      `SELECT id, name, phone_number FROM patients
       WHERE clinic_id = $1
       ORDER BY created_at DESC LIMIT 500`,
      [req.auth.clinicId]
    );
    const result = (rows || []).filter((p) => {
      if (p.phone_number) return String(p.phone_number).replace(/\s+/g, '') === phone.replace(/\s+/g, '');
      return false;
    });
    if (patientId && !result.some((p) => p.id === patientId)) {
      const { rows: me } = await query(
        'SELECT id, name, phone_number FROM patients WHERE id = $1 AND clinic_id = $2',
        [patientId, req.auth.clinicId]
      );
      if (me.length > 0) result.push(me[0]);
    }
    return res.json(result);
  } catch (err) { return next(err); }
});

// GET /api/patients/lookup?phone= — earliest-created canonical patient with an
// exact (normalized) phone match.
router.get('/lookup', async (req, res, next) => {
  try {
    const phone = String(req.query.phone || '');
    const digits = phone.replace(/[^\d+]/g, '').replace(/^\+/, '');
    if (!digits) return res.json(null);
    const { rows } = await query(
      `SELECT * FROM patients
       WHERE clinic_id = $1 AND phone_number ILIKE '%' || $2 || '%'
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [req.auth.clinicId, digits]
    );
    const canonical = rows.find(r => r.phone_number && r.phone_number.replace(/[^\d+]/g, '').replace(/^\+/, '') === digits) || null;
    return res.json(canonical);
  } catch (err) { return next(err); }
});

// POST /api/patients — find-or-create: canonical lookup by exact phone, then by
// exact name, then insert (mirrors the old client-side findOrCreatePatient).
router.post('/', async (req, res, next) => {
  try {
    const b = req.body || {};
    const phone = String(b.phone || '').trim();
    const name = String(b.name || '').trim();

    const base = await query(
      `SELECT * FROM patients
       WHERE clinic_id = $1 AND phone_number ILIKE '%' || $2 || '%'
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [req.auth.clinicId, phone.replace(/[^\d+]/g, '').replace(/^\+/, '')]
    );
    if (phone) {
      const canonical = base.rows.find(r => r.phone_number && r.phone_number.replace(/[^\d+]/g, '').replace(/^\+/, '') === phone.replace(/[^\d+]/g, '').replace(/^\+/, ''));
      if (canonical) return res.json(canonical);
    }
    if (name) {
      const { rows } = await query(
        'SELECT * FROM patients WHERE clinic_id = $1 AND name = $2 ORDER BY created_at ASC LIMIT 1',
        [req.auth.clinicId, name]
      );
      if (rows.length > 0) return res.json(rows[0]);
    }
    const { rows } = await query(
      'INSERT INTO patients (clinic_id, name, phone_number) VALUES ($1, $2, $3) RETURNING *',
      [req.auth.clinicId, name || 'Unknown', phone || '']
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

// GET /api/patients/:id
router.get('/:id', patientBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM patients WHERE id = $1 AND clinic_id = $2',
      [req.params.id, req.auth.clinicId]
    );
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

// PATCH /api/patients/:id
router.patch('/:id', patientBelongsTo, async (req, res, next) => {
  try {
    const b = req.body || {};
    const updates = [];
    const values = [];
    for (const key of ['name', 'phone_number', 'notes']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.id, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE patients SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    return res.json(rows[0] || {});
  } catch (err) { return next(err); }
});

// --- Patient notes (column: note_text) ---------------------------------------

router.get('/:patientId/notes', patientBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT n.*, d.name AS doctor_name
       FROM patient_notes n
       LEFT JOIN doctors d ON d.id = n.doctor_id AND d.clinic_id = n.clinic_id
       WHERE n.patient_id = $1 AND n.clinic_id = $2
       ORDER BY n.created_at DESC`,
      [req.params.patientId, req.auth.clinicId]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

router.post('/:patientId/notes', patientBelongsTo, async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows } = await query(
      `INSERT INTO patient_notes (clinic_id, patient_id, doctor_id, note_text)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.auth.clinicId, req.params.patientId, b.doctor_id || null, b.note_text || '']
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

router.patch('/notes/:noteId', async (req, res, next) => {
  try {
    const { rows } = await query(
      `UPDATE patient_notes SET note_text = COALESCE($3, note_text),
        doctor_id = COALESCE($4, doctor_id)
       WHERE id = $1 AND clinic_id = $2 RETURNING *`,
      [req.params.noteId, req.auth.clinicId, req.body?.note_text ?? null, req.body?.doctor_id ?? null]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Note not found' });
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

router.delete('/notes/:noteId', async (req, res, next) => {
  try {
    const { rowCount } = await query(
      'DELETE FROM patient_notes WHERE id = $1 AND clinic_id = $2',
      [req.params.noteId, req.auth.clinicId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Note not found' });
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

// --- Unified patient timeline (derived; no separate event store) ---------------
// GET /api/patients/:patientId/timeline?types=appointment,plan,payment,note,file&limit=&before=
// `before` is an ISO timestamp cursor for pagination. Returns newest first.
router.get('/:patientId/timeline', patientBelongsTo, async (req, res, next) => {
  try {
    const all = ['appointment', 'plan', 'payment', 'note', 'file'];
    const want = String(req.query.types || '').split(',').map((s) => s.trim()).filter(Boolean);
    const types = want.length ? all.filter((t) => want.includes(t)) : all;
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
    const before = req.query.before || null;

    const parts = [];
    if (types.includes('appointment')) {
      parts.push(`
        SELECT 'appointment_created' AS kind, a.created_at AS occurred_at,
          a.id::text AS ref_id,
          COALESCE((SELECT s.name FROM services s WHERE s.clinic_id = a.clinic_id
                     AND (s.id::text = a.service_requested OR s.name ILIKE a.service_requested)
                     ORDER BY CASE WHEN s.id::text = a.service_requested THEN 0 ELSE 1 END
                     LIMIT 1), a.service_requested, '') AS title,
          (a.appointment_date::text || ' · ' || substring(a.appointment_time::text, 1, 5) ||
           COALESCE(' · ' || (SELECT d.name FROM doctors d WHERE d.id = a.doctor_id), '')) AS subtitle,
          NULL::numeric AS amount, a.status AS status,
          jsonb_build_object('appointment_id', a.id, 'doctor_id', a.doctor_id,
            'date', a.appointment_date, 'time', substring(a.appointment_time::text, 1, 5)) AS extra
        FROM appointments a
        WHERE a.clinic_id = $1 AND a.patient_id = $2`);
      parts.push(`
        SELECT 'appointment_completed' AS kind,
          COALESCE(a.completed_at, a.created_at) AS occurred_at,
          a.id::text AS ref_id,
          COALESCE((SELECT s.name FROM services s WHERE s.clinic_id = a.clinic_id
                     AND (s.id::text = a.service_requested OR s.name ILIKE a.service_requested)
                     ORDER BY CASE WHEN s.id::text = a.service_requested THEN 0 ELSE 1 END
                     LIMIT 1), a.service_requested, '') AS title,
          (a.appointment_date::text || ' · ' || substring(a.appointment_time::text, 1, 5) ||
           COALESCE(' · ' || (SELECT d.name FROM doctors d WHERE d.id = a.doctor_id), '')) AS subtitle,
          NULL::numeric AS amount, a.status AS status,
          jsonb_build_object('appointment_id', a.id, 'doctor_id', a.doctor_id,
            'date', a.appointment_date, 'time', substring(a.appointment_time::text, 1, 5)) AS extra
        FROM appointments a
        WHERE a.clinic_id = $1 AND a.patient_id = $2 AND a.status = 'Completed'`);
      parts.push(`
        SELECT 'appointment_canceled' AS kind,
          COALESCE(a.canceled_at, a.created_at) AS occurred_at,
          a.id::text AS ref_id,
          COALESCE((SELECT s.name FROM services s WHERE s.clinic_id = a.clinic_id
                     AND (s.id::text = a.service_requested OR s.name ILIKE a.service_requested)
                     ORDER BY CASE WHEN s.id::text = a.service_requested THEN 0 ELSE 1 END
                     LIMIT 1), a.service_requested, '') AS title,
          (a.appointment_date::text || ' · ' || substring(a.appointment_time::text, 1, 5) ||
           COALESCE(' · ' || (SELECT d.name FROM doctors d WHERE d.id = a.doctor_id), '')) AS subtitle,
          NULL::numeric AS amount, a.status AS status,
          jsonb_build_object('appointment_id', a.id, 'doctor_id', a.doctor_id,
            'date', a.appointment_date, 'time', substring(a.appointment_time::text, 1, 5)) AS extra
        FROM appointments a
        WHERE a.clinic_id = $1 AND a.patient_id = $2 AND a.status IN ('Cancelled', 'Canceled')`);
    }
    if (types.includes('plan')) {
      parts.push(`
        SELECT 'plan_created' AS kind, p.created_at AS occurred_at,
          p.id::text AS ref_id, COALESCE(p.diagnosis, '') AS title,
          COALESCE((SELECT d.name FROM doctors d WHERE d.id = p.doctor_id), '') AS subtitle,
          NULL::numeric AS amount, p.status AS status,
          jsonb_build_object('plan_id', p.id) AS extra
        FROM treatment_plans p
        WHERE p.clinic_id = $1 AND p.patient_id = $2`);
      parts.push(`
        SELECT 'plan_approved' AS kind, p.approved_at AS occurred_at,
          p.id::text AS ref_id, COALESCE(p.diagnosis, '') AS title,
          COALESCE((SELECT d.name FROM doctors d WHERE d.id = p.doctor_id), '') AS subtitle,
          NULL::numeric AS amount, p.status AS status,
          jsonb_build_object('plan_id', p.id) AS extra
        FROM treatment_plans p
        WHERE p.clinic_id = $1 AND p.patient_id = $2 AND p.approved_at IS NOT NULL`);
      parts.push(`
        SELECT 'plan_status' AS kind, p.status_time AS occurred_at,
          p.id::text AS ref_id, COALESCE(p.diagnosis, '') AS title,
          COALESCE((SELECT d.name FROM doctors d WHERE d.id = p.doctor_id), '') AS subtitle,
          NULL::numeric AS amount, p.status AS status,
          jsonb_build_object('plan_id', p.id) AS extra
        FROM treatment_plans p
        WHERE p.clinic_id = $1 AND p.patient_id = $2
          AND p.status_time IS NOT NULL
          AND EXTRACT(EPOCH FROM (p.status_time - p.created_at)) > 60`);
    }
    if (types.includes('payment')) {
      parts.push(`
        SELECT 'payment' AS kind, pm.paid_at AS occurred_at,
          pm.id::text AS ref_id,
          COALESCE(a.service_requested, tp.diagnosis, 'Payment') AS title,
          (pm.method || COALESCE(' · ' || a.appointment_date::text, '')) AS subtitle,
          pm.amount AS amount, NULL AS status,
          jsonb_build_object('payment_id', pm.id, 'owner_type', pm.owner_type,
            'owner_id', pm.owner_id, 'appointment_id', pm.appointment_id) AS extra
        FROM payments pm
        LEFT JOIN appointments a ON a.id = pm.owner_id AND pm.owner_type = 'appointment'
        LEFT JOIN treatment_plans tp ON tp.id = pm.owner_id AND pm.owner_type = 'treatment_plan'
        WHERE pm.clinic_id = $1 AND pm.patient_id = $2 AND pm.voided_at IS NULL`);
    }
    if (types.includes('note')) {
      parts.push(`
        SELECT 'note' AS kind, n.created_at AS occurred_at,
          n.id::text AS ref_id,
          LEFT(n.note_text, 90) AS title,
          COALESCE(d.name, '') AS subtitle,
          NULL::numeric AS amount, NULL AS status,
          jsonb_build_object('note_id', n.id) AS extra
        FROM patient_notes n
        LEFT JOIN doctors d ON d.id = n.doctor_id
        WHERE n.clinic_id = $1 AND n.patient_id = $2`);
    }
    if (types.includes('file')) {
      parts.push(`
        SELECT 'file' AS kind, f.created_at AS occurred_at,
          f.id::text AS ref_id, f.file_name AS title,
          COALESCE(f.file_type, '') AS subtitle,
          NULL::numeric AS amount, NULL AS status,
          jsonb_build_object('file_id', f.id, 'file_size_bytes', f.file_size_bytes,
            'file_type', f.file_type) AS extra
        FROM patient_files f
        WHERE f.clinic_id = $1 AND f.patient_id = $2`);
    }
    if (parts.length === 0) return res.json({ events: [], hasMore: false });

    const { rows } = await query(
      `SELECT * FROM (${parts.join(' UNION ALL ')}) u
       WHERE ($3::timestamptz IS NULL OR occurred_at < $3::timestamptz)
       ORDER BY occurred_at DESC
       LIMIT $4`,
      [req.auth.clinicId, req.params.patientId, before, limit + 1]
    );
    const hasMore = rows.length > limit;
    return res.json({ events: rows.slice(0, limit), hasMore });
  } catch (err) { return next(err); }
});

// --- Treatment plans (columns: diagnosis, procedures, status, doctor_id) ----

router.get('/:patientId/plans', patientBelongsTo, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT p.*,
         COALESCE((SELECT SUM(i.subtotal) FROM treatment_plan_items i WHERE i.plan_id = p.id), 0) AS total,
         COALESCE((SELECT SUM(pm.amount) FROM payments pm
                   WHERE pm.clinic_id = p.clinic_id AND pm.owner_type = 'treatment_plan' AND pm.owner_id = p.id AND pm.voided_at IS NULL), 0) AS paid
       FROM treatment_plans p
       WHERE patient_id = $1 AND clinic_id = $2
       ORDER BY created_at DESC`,
      [req.params.patientId, req.auth.clinicId]
    );
    return res.json((rows || []).map((r) => ({
      ...r,
      total: Number(r.total) || 0,
      paid: Number(r.paid) || 0,
      remaining: Math.round(((Number(r.total) || 0) - (Number(r.paid) || 0)) * 100) / 100,
    })));
  } catch (err) { return next(err); }
});

router.post('/:patientId/plans', patientBelongsTo, async (req, res, next) => {
  try {
    const b = req.body || {};
    const status = normalizePlanStatus(b.status || 'In Progress');
    if (!status) return res.status(400).json({ error: 'Invalid plan status' });
    const { rows } = await query(
      `INSERT INTO treatment_plans (clinic_id, patient_id, doctor_id, diagnosis, procedures, status, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        req.auth.clinicId, req.params.patientId,
        b.doctor_id || null, b.diagnosis || '', b.procedures || '',
        status, b.notes || '',
      ]
    );
    return res.status(201).json(rows[0]);
  } catch (err) { return next(err); }
});

router.patch('/plans/:planId', async (req, res, next) => {
  try {
    const b = req.body || {};
    const updates = [];
    const values = [];
    for (const key of ['diagnosis', 'procedures', 'notes', 'doctor_id']) {
      if (b[key] !== undefined) { values.push(b[key]); updates.push(`${key} = $${values.length}`); }
    }
    if (b.status !== undefined) {
      const normalized = normalizePlanStatus(b.status);
      if (!normalized || !PLAN_STATUSES.includes(normalized)) {
        return res.status(400).json({ error: 'Invalid plan status' });
      }
      values.push(normalized);
      updates.push(`status = $${values.length}, status_time = now()`);
    }
    if (updates.length === 0) return res.json({ unchanged: true });
    values.push(req.params.planId, req.auth.clinicId);
    const { rows } = await query(
      `UPDATE treatment_plans SET ${updates.join(', ')}
        WHERE id = $${values.length - 1} AND clinic_id = $${values.length}
        RETURNING *`,
      values
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Plan not found' });
    return res.json(rows[0]);
  } catch (err) { return next(err); }
});

router.delete('/plans/:planId', async (req, res, next) => {
  try {
    const { rowCount } = await query(
      'DELETE FROM treatment_plans WHERE id = $1 AND clinic_id = $2',
      [req.params.planId, req.auth.clinicId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Plan not found' });
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

export default router;