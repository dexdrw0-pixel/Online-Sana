// server/filesStore.js — on-disk layout for uploaded patient files.
// Contents are stored under <dataDir>/patient_files; the database keeps the
// relative stored_name (`patient_files/<id>.<ext>`) which doubles as the
// download URL path. Guards against path-traversal in stored names.

import path from 'node:path';
import { dataDir } from '../db/index.js';

export const FILES_DIR = 'patient_files';
export const MAX_FILE_STORE = 200;

export function filesDir() {
  return path.join(dataDir(), FILES_DIR);
}

/** Resolve a stored_name (e.g. `patient_files/abc.pdf`) to an absolute path. */
export function diskPathForStored(storedName) {
  return path.join(dataDir(), storedName);
}

/** True only for well-formed relative paths inside patient_files/. */
export function safeStoredName(storedName) {
  const normative = storedName.split('/').filter(Boolean).join('/');
  if (normative.split('/')[0] !== FILES_DIR) return null;
  if (normative.includes('..')) return null;
  return normative;
}