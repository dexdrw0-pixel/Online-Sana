import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { query } from '../db.js';

const router = Router();

const envDataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const DATA_DIR = path.isAbsolute(envDataDir)
  ? path.normalize(envDataDir)
  : path.resolve(process.cwd(), envDataDir);
const FILES_DIR = path.join(DATA_DIR, 'patient_files');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(FILES_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(FILES_DIR, { recursive: true });
    cb(null, FILES_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').slice(0, 32);
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

const MAX_FILE_STORE = 200;

async function assertPatientInClinic(req, res, next) {
  const { rows } = await query(
    'SELECT id FROM patients WHERE id = $1 AND clinic_id = $2',
    [req.params.patientId, req.auth.clinicId]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Patient not found' });
  return next();
}

async function countFiles(clinicId) {
  const { rows } = await query(
    'SELECT COUNT(*)::int AS c FROM patient_files WHERE clinic_id = $1',
    [clinicId]
  );
  return rows[0]?.c || 0;
}

async function deleteOnDisk(fileUrl) {
  const safe = path.normalize(String(fileUrl || ''));
  if (safe.startsWith('patient_files')) {
    const abs = path.resolve(DATA_DIR, safe);
    if (abs.startsWith(path.resolve(DATA_DIR))) {
      try { fs.unlinkSync(abs); } catch { /* already gone */ }
    }
  }
}

// GET /api/patients/:patientId/files
router.get('/:patientId/files', assertPatientInClinic, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM patient_files WHERE patient_id = $1 AND clinic_id = $2 ORDER BY created_at DESC',
      [req.params.patientId, req.auth.clinicId]
    );
    return res.json(rows || []);
  } catch (err) { return next(err); }
});

// POST /api/patients/:patientId/files — multipart upload (field name: file)
router.post('/:patientId/files', assertPatientInClinic, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const count = await countFiles(req.auth.clinicId);
    if (count >= MAX_FILE_STORE) {
      await deleteOnDisk(`patient_files/${req.file.filename}`);
      return res.status(400).json({ error: `Storage limit reached (${MAX_FILE_STORE} files)` });
    }

    const fileUrl = `patient_files/${req.file.filename}`;
    const { rows } = await query(
      `INSERT INTO patient_files (clinic_id, patient_id, file_name, file_url, file_type, file_size_bytes, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        req.auth.clinicId,
        req.params.patientId,
        req.file.originalname,
        fileUrl,
        req.file.mimetype || 'application/octet-stream',
        req.file.size,
        req.body.uploaded_by || null,
      ]
    );
    return res.status(201).json({ path: fileUrl, row: rows[0] });
  } catch (err) {
    if (req.file) await deleteOnDisk(`patient_files/${req.file.filename}`);
    return next(err);
  }
});

// DELETE /api/files/:fileId
router.delete('/:fileId', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM patient_files WHERE id = $1 AND clinic_id = $2',
      [req.params.fileId, req.auth.clinicId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = rows[0];
    await query('DELETE FROM patient_files WHERE id = $1', [req.params.fileId]);
    await deleteOnDisk(file.file_url);
    return res.json({ success: true });
  } catch (err) { return next(err); }
});

// Static serving: /files/patient_files/... (token required via ?token=).
export async function serveFile(req, res) {
  const fileUrl = req.path.replace(/^\//, ''); // e.g. patient_files/<file>
  const safe = path.normalize(String(fileUrl || ''));
  if (safe.includes('..') || !safe.startsWith('patient_files')) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const abs = path.resolve(DATA_DIR, safe);
  if (!abs.startsWith(path.resolve(DATA_DIR)) || !fs.existsSync(abs)) {
    return res.status(404).json({ error: 'Not found' });
  }
  return res.sendFile(abs);
}

export default router;