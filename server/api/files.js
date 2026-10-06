// server/api/files.js — patient file upload and listing. Port of
// server/routes/files.js. Contents live on disk under <dataDir>/patient_files;
// stored_name (used as the download URL path AND the local disk path) keeps the
// legacy renderer contract: upload returns `{ path, ... }` and downloads are
// `GET /files/<stored_name>?token=...` (served by the HTTP transport).

import { rmSync, statSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { get, all, run, uuid } from '../../db/index.js';
import { ok, badRequest, notFound } from './util.js';
import { MAX_FILE_STORE, filesDir, diskPathForStored, safeStoredName } from '../filesStore.js';

/**
 * Persist an uploaded file (already written to a temp location by the
 * transport) and insert its DB row. Returns the stored row with `path`.
 */
export function saveUploadedFile(db, clinicId, patientId, { tempPath, originalName, mimeType, sizeBytes }) {
  const count = get(db, 'SELECT COUNT(*) AS n FROM patient_files WHERE clinic_id = ?', clinicId)?.n || 0;
  if (count >= MAX_FILE_STORE) throw badRequest(`Cannot add file: the store is full (${MAX_FILE_STORE} files).`);

  // Never attach a file to a patient that does not belong to this clinic.
  if (patientId) {
    const patient = get(db, 'SELECT id FROM patients WHERE id = ? AND clinic_id = ?', patientId, clinicId);
    if (!patient) throw notFound('Patient not found');
  }

  const id = uuid();
  const ext = path.extname(originalName || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const fileNameOnDisk = `${id}${ext}`;
  const stored = `patient_files/${fileNameOnDisk}`;

  const dest = diskPathForStored(stored);
  const finalSize = moveIntoStore(tempPath, dest);

  const row = get(
    db,
    `INSERT INTO patient_files (id, clinic_id, patient_id, file_name, file_type, file_size_bytes, stored_name)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [id, clinicId, patientId, originalName || 'file', mimeType || '', sizeBytes ?? finalSize ?? 0, stored]
  );
  return { ...row, path: stored };
}

function moveIntoStore(tempPath, dest) {
  mkdirSync(path.dirname(dest), { recursive: true });
  renameSync(tempPath, dest);
  return statSync(dest).size;
}

/** GET /files — list files for the clinic, newest first, capped by MAX_FILE_STORE. */
function listFiles(db, req) {
  const rows = all(
    db,
    `SELECT f.*, p.name AS patient_name
       FROM patient_files f
       LEFT JOIN patients p ON p.id = f.patient_id
      WHERE f.clinic_id = ?
      ORDER BY f.created_at DESC
      LIMIT ${MAX_FILE_STORE}`,
    req.auth.clinicId
  );
  return ok((rows || []).map((r) => ({ ...r, path: r.stored_name })));
}

/** POST /files — metadata-only registration (kept for compatibility/testing). */
function registerFile(db, req) {
  const b = req.body || {};
  const patientId = b.patientId || null;
  const fileName = String(b.fileName || '').trim();
  if (!fileName) throw badRequest('fileName is required');
  if (patientId) {
    const patient = get(db, 'SELECT id FROM patients WHERE id = ? AND clinic_id = ?', patientId, req.auth.clinicId);
    if (!patient) throw notFound('Patient not found');
  }
  const count = get(db, 'SELECT COUNT(*) AS n FROM patient_files WHERE clinic_id = ?', req.auth.clinicId)?.n || 0;
  if (count >= MAX_FILE_STORE) throw badRequest(`Cannot add file: the store is full (${MAX_FILE_STORE} files).`);
  const id = uuid();
  const ext = path.extname(fileName).slice(0, 12);
  const stored = `patient_files/${id}${ext}`;
  const row = get(
    db,
    'INSERT INTO patient_files (id, clinic_id, patient_id, file_name, file_type, file_size_bytes, stored_name) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *',
    [id, req.auth.clinicId, patientId, fileName, String(b.fileType || ''), Number(b.fileSizeBytes) || 0, stored]
  );
  return ok({ ...row, path: stored }, 201);
}

/** GET /patients/:patientId/files — list files for one patient (renderer contract). */
function listPatientFiles(db, req) {
  const rows = all(
    db,
    `SELECT f.*, p.name AS patient_name
       FROM patient_files f
       LEFT JOIN patients p ON p.id = f.patient_id
      WHERE f.clinic_id = ? AND f.patient_id = ?
      ORDER BY f.created_at DESC`,
    [req.auth.clinicId, req.params.patientId]
  );
  return ok(
    (rows || []).map((r) => ({
      ...r,
      path: r.stored_name,
      file_url: r.stored_name,
      file_size: r.file_size_bytes,
    }))
  );
}

/** DELETE /files/:id — removes the DB row and the on-disk file. */
function deleteFile(db, req) {
  const row = get(db, 'SELECT * FROM patient_files WHERE id = ? AND clinic_id = ?', req.params.id, req.auth.clinicId);
  if (!row) throw notFound('File not found');
  run(db, 'DELETE FROM patient_files WHERE id = ?', req.params.id);
  const disk = diskPathForStored(row.stored_name);
  try {
    rmSync(disk, { force: true });
  } catch {
    // best effort; orphaned disk file is harmless
  }
  return ok({ success: true });
}

export default (db) => [
  { method: 'GET', path: '/files', handler: (req) => listFiles(db, req) },
  { method: 'POST', path: '/files', handler: (req) => registerFile(db, req) },
  { method: 'DELETE', path: '/files/:id', handler: (req) => deleteFile(db, req) },
  { method: 'GET', path: '/patients/:patientId/files', handler: (req) => listPatientFiles(db, req) },
];

export { filesDir, safeStoredName };