#!/usr/bin/env node
// =============================================================================
// Sana — one-way SQLite -> Supabase migration helper.
// -----------------------------------------------------------------------------
// This script is STANDALONE and is never started by the app. Run it only when
// you deliberately want to copy an offline clinic database into Sana Cloud.
//
// Prerequisites
//   1. Run supabase/migrations/001_init.sql in the target project first.
//   2. Provide a service_role key in the environment (it is required to write
//      across clinics and to upload files; it must never be shipped to the
//      renderer or committed):
//
//        PowerShell:
//          $env:SUPABASE_URL="https://<project>.supabase.co"
//          $env:SUPABASE_SERVICE_ROLE_KEY="<service-role-key>"
//
//        (VITE_SUPABASE_URL is accepted as a fallback for the URL.)
//
// Usage
//   node scripts/migrate-sqlite-to-supabase.js --dry-run
//   node scripts/migrate-sqlite-to-supabase.js --apply --license <license-uuid>
//
// Options
//   --db <path>          SQLite file (default SANA_DB_SQLITE, then
//                        ./.sana-db/sana.sqlite)
//   --data-dir <path>    Directory that contains patient_files/ (default
//                        DATA_DIR, then ./data)
//   --license <uuid>     Cloud license id to attach the local clinic to. When
//                        omitted, each local clinic's own license_id is used.
//   --skip-files         Do not upload patient files (rows still migrate).
//   --apply              Actually write. Without it the script only reports.
//   --yes                Skip the interactive confirmation.
//   --batch <n>          Rows per upsert batch (default 200).
//
// Guarantees / limits
//   - IDs are preserved, so re-running is idempotent (upsert by primary key).
//   - Money columns are converted from SQLite integer cents to numeric dinars.
//   - app_users/sessions are NOT migrated (cloud auth is Supabase Auth). Any
//     audit columns that referenced a local app_user are written as NULL.
//   - The clinic's auth user is taken from licenses.auth_user_id if the license
//     has already been provisioned; otherwise activate the license in the app
//     after the import to create the membership.
//   - Patient files are uploaded to the private `patient-files` bucket under
//     <clinic_id>/<file_id><ext>, matching the Storage RLS policies.
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const BUCKET = 'patient-files';
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

// ── Arguments / environment ─────────────────────────────────────────────────

function parseArgs(argv) {
  const out = {
    db: null,
    dataDir: null,
    license: null,
    skipFiles: false,
    apply: false,
    yes: false,
    batch: 200,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db') out.db = argv[++i];
    else if (arg === '--data-dir') out.dataDir = argv[++i];
    else if (arg === '--license') out.license = argv[++i];
    else if (arg === '--skip-files') out.skipFiles = true;
    else if (arg === '--apply') out.apply = true;
    else if (arg === '--dry-run') out.apply = false;
    else if (arg === '--yes') out.yes = true;
    else if (arg === '--batch') out.batch = Math.max(1, Number(argv[++i]) || 200);
    else if (arg === '--help' || arg === '-h') {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 55).join('\n'));
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  return out;
}

function loadDotEnv() {
  // Optional convenience only. Values already present in process.env win.
  for (const name of ['.env', '.env.local', '.env.migration']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const key = m[1];
      let value = m[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

function resolveDbPath(arg) {
  if (arg) return path.resolve(arg);
  if (process.env.SANA_DB_SQLITE) return path.resolve(process.env.SANA_DB_SQLITE);
  return path.join(ROOT, '.sana-db', 'sana.sqlite');
}

function resolveDataDir(arg) {
  if (arg) return path.resolve(arg);
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  return path.join(ROOT, 'data');
}

// ── Conversion helpers ─────────────────────────────────────────────────────

function moneyFromCents(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Number((n / 100).toFixed(2));
}

function bool(value) {
  return value === 1 || value === true || value === '1' || value === 'true';
}

function nullable(value) {
  return value === undefined ? null : value;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function asUuid(value) {
  if (!value) return null;
  const s = String(value).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) ? s : null;
}

function readTable(db, name) {
  try {
    return db.prepare(`SELECT * FROM ${name}`).all();
  } catch {
    return [];
  }
}

function log(...args) {
  console.log(...args);
}

// ── Migration ──────────────────────────────────────────────────────────────

async function main() {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRole) {
    console.error(
      'Missing SUPABASE_URL (or VITE_SUPABASE_URL) and/or SUPABASE_SERVICE_ROLE_KEY.\n' +
        'See the header of this script for the required environment variables.'
    );
    process.exit(2);
  }

  const dbPath = resolveDbPath(args.db);
  if (!fs.existsSync(dbPath)) {
    console.error(`SQLite database not found: ${dbPath}`);
    process.exit(2);
  }
  const dataDir = resolveDataDir(args.dataDir);

  log(`SQLite : ${dbPath}`);
  log(`files  : ${args.skipFiles ? '(skipped)' : path.join(dataDir, 'patient_files')}`);
  log(`target : ${url}`);
  log(`mode   : ${args.apply ? 'APPLY' : 'DRY RUN (nothing will be written)'}`);

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const supabase = createClient(url, serviceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Client-Info': 'sana-sqlite-migration' } },
  });

  // ── Clinics + license mapping ───────────────────────────────────────────
  const localClinics = readTable(db, 'clinics');
  if (localClinics.length === 0) {
    console.error('No clinics found in the SQLite database. Nothing to import.');
    process.exit(1);
  }

  const { data: licenses, error: licenseError } = await supabase
    .from('licenses')
    .select('id, auth_user_id, plan');
  if (licenseError) {
    console.error(
      `Could not read public.licenses (${licenseError.message}). ` +
        'Run supabase/migrations/001_init.sql first and use a service_role key.'
    );
    process.exit(1);
  }

  const licenseById = new Map((licenses || []).map((l) => [l.id, l]));
  let clinicsToImport = localClinics;

  if (args.license) {
    const license = licenseById.get(args.license);
    if (!license) {
      console.error(`License ${args.license} does not exist in the cloud project.`);
      process.exit(1);
    }
    const matching = localClinics.filter((c) => c.license_id === args.license);
    const chosen = matching.length ? matching : [localClinics[0]];
    clinicsToImport = chosen.map((c) => ({ ...c, license_id: args.license }));
  }

  const clinicMap = new Map(); // local clinic id -> cloud clinic id
  const clinicUser = new Map(); // cloud clinic id -> auth user id
  for (const c of clinicsToImport) {
    const licenseId = args.license || c.license_id || null;
    const license = licenseId ? licenseById.get(licenseId) : null;
    if (!licenseId || !license) {
      console.warn(
        `Skipping clinic "${c.name}" (${c.id}): no matching cloud license. ` +
          'Pass --license <uuid> to attach it to an existing license.'
      );
      continue;
    }

    const { data: existing, error } = await supabase
      .from('clinics')
      .select('id')
      .eq('license_id', licenseId)
      .maybeSingle();
    if (error) {
      console.error(`Could not look up the cloud clinic for license ${licenseId}: ${error.message}`);
      process.exit(1);
    }
    clinicMap.set(c.id, existing?.id || c.id);
    if (license.auth_user_id) clinicUser.set(existing?.id || c.id, license.auth_user_id);
  }

  if (clinicMap.size === 0) {
    console.error('No local clinic could be linked to a cloud license.');
    process.exit(1);
  }

  const activeClinicIds = new Set(clinicMap.keys());
  const cloudId = (localId) => clinicMap.get(localId) || localId;

  const rowsFor = (table, filter) => {
    const rows = readTable(db, table);
    if (!filter) return rows;
    return rows.filter((r) => filter(r));
  };

  // Inventory: the cloud trigger applies each transaction delta to the item.
  // Store the pre-transaction quantity so the final number matches SQLite.
  const inventoryItems = rowsFor('inventory_items', (r) => activeClinicIds.has(r.clinic_id));
  const inventoryTx = rowsFor('inventory_transactions', (r) => activeClinicIds.has(r.clinic_id));
  const txDeltaByItem = new Map();
  for (const t of inventoryTx) {
    txDeltaByItem.set(t.item_id, (txDeltaByItem.get(t.item_id) || 0) + Number(t.quantity_change || 0));
  }

  const patients = rowsFor('patients', (r) => activeClinicIds.has(r.clinic_id));
  const doctors = rowsFor('doctors', (r) => activeClinicIds.has(r.clinic_id));
  const services = rowsFor('services', (r) => activeClinicIds.has(r.clinic_id));
  const appointments = rowsFor('appointments', (r) => activeClinicIds.has(r.clinic_id));
  const payments = rowsFor('payments', (r) => activeClinicIds.has(r.clinic_id));
  const plans = rowsFor('treatment_plans', (r) => activeClinicIds.has(r.clinic_id));
  const planIds = new Set(plans.map((p) => p.id));
  const planClinic = new Map(plans.map((p) => [p.id, p.clinic_id]));
  const planItems = rowsFor('treatment_plan_items', (r) => planIds.has(r.plan_id));
  const planHistory = rowsFor('treatment_plan_status_history', (r) => planIds.has(r.plan_id));
  const notes = rowsFor('patient_notes', (r) => activeClinicIds.has(r.clinic_id));
  const files = rowsFor('patient_files', (r) => activeClinicIds.has(r.clinic_id));
  const conversations = rowsFor('conversations', (r) => activeClinicIds.has(r.clinic_id));
  const conversationIds = new Set(conversations.map((c) => c.id));
  const chatMessages = rowsFor('chat_messages', (r) => conversationIds.has(r.conversation_id));

  log('\nRows found:');
  log(`  clinics                    ${clinicMap.size}`);
  log(`  patients                   ${patients.length}`);
  log(`  doctors                    ${doctors.length}`);
  log(`  services                   ${services.length}`);
  log(`  appointments               ${appointments.length}`);
  log(`  payments                   ${payments.length}`);
  log(`  treatment plans            ${plans.length}`);
  log(`  treatment plan items       ${planItems.length}`);
  log(`  plan status history        ${planHistory.length}`);
  log(`  patient notes              ${notes.length}`);
  log(`  patient files              ${files.length}`);
  log(`  inventory items            ${inventoryItems.length}`);
  log(`  inventory transactions     ${inventoryTx.length}`);
  log(`  conversations              ${conversations.length}`);
  log(`  chat messages              ${chatMessages.length}`);

  if (!args.apply) {
    log('\nDry run complete. Re-run with --apply to write these rows.');
    db.close();
    return;
  }

  if (!args.yes && process.stdin.isTTY) {
    const readline = await import('node:readline/promises');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(
      `\nWrite ${clinicMap.size} clinic(s) and the rows above to ${url}? Type "yes" to continue: `
    );
    rl.close();
    if (answer.trim().toLowerCase() !== 'yes') {
      log('Aborted. Nothing was written.');
      db.close();
      return;
    }
  }

  async function upsert(table, rows, onConflict = 'id') {
    if (!rows.length) return;
    for (let i = 0; i < rows.length; i += args.batch) {
      const chunk = rows.slice(i, i + args.batch);
      const { error } = await supabase.from(table).upsert(chunk, { onConflict });
      if (error) {
        throw new Error(`${table} upsert failed (rows ${i}-${i + chunk.length - 1}): ${error.message}`);
      }
      log(`  ${table}: ${Math.min(i + chunk.length, rows.length)}/${rows.length}`);
    }
  }

  // 1. clinics
  await upsert(
    'clinics',
    clinicsToImport
      .filter((c) => clinicMap.has(c.id))
      .map((c) => {
        const id = cloudId(c.id);
        return {
          id,
          user_id: clinicUser.get(id) || null,
          name: c.name,
          phone: nullable(c.phone),
          address: nullable(c.address),
          business_hours_open: nullable(c.business_hours_open),
          business_hours_close: nullable(c.business_hours_close),
          instagram_handle: nullable(c.instagram_handle),
          facebook_page: nullable(c.facebook_page),
          logo_url: nullable(c.logo_url),
          is_active: bool(c.is_active),
          created_at: c.created_at,
          owner_name: nullable(c.owner_name),
          plan: c.plan === 'premium' ? 'premium' : 'basic',
          email: nullable(c.email),
          ai_webhook_url: nullable(c.ai_webhook_url),
          currency: c.currency || 'DZD',
          slot_buffer_minutes: Number.isFinite(Number(c.slot_buffer_minutes))
            ? Number(c.slot_buffer_minutes)
            : 10,
          license_id: args.license || c.license_id || null,
        };
      })
  );

  // 2. clinic membership for an already-provisioned license
  const members = [];
  for (const c of clinicsToImport) {
    if (!clinicMap.has(c.id)) continue;
    const id = cloudId(c.id);
    const userId = clinicUser.get(id);
    if (!userId) continue;
    members.push({
      clinic_id: id,
      user_id: userId,
      role: 'owner',
      full_name: c.owner_name || null,
      is_active: true,
    });
  }
  if (members.length) await upsert('clinic_members', members, 'clinic_id,user_id');

  // 3. patients (name_search is generated by a trigger)
  await upsert(
    'patients',
    patients.map((p) => ({
      id: p.id,
      clinic_id: cloudId(p.clinic_id),
      name: p.name,
      phone_number: nullable(p.phone_number),
      created_at: p.created_at,
      notes: nullable(p.notes),
    }))
  );

  // 4. doctors
  await upsert(
    'doctors',
    doctors.map((d) => ({
      id: d.id,
      clinic_id: cloudId(d.clinic_id),
      name: d.name,
      specialty: nullable(d.specialty),
      phone: nullable(d.phone),
      is_active: bool(d.is_active),
      color: nullable(d.color),
      working_hours: parseJson(d.working_hours, null),
    }))
  );

  // 5. services
  await upsert(
    'services',
    services.map((s) => ({
      id: s.id,
      clinic_id: cloudId(s.clinic_id),
      name: s.name,
      price: moneyFromCents(s.price) ?? 0,
      duration: Number(s.duration) > 0 ? Number(s.duration) : 30,
    }))
  );

  // 6. treatment plans
  await upsert(
    'treatment_plans',
    plans.map((p) => ({
      id: p.id,
      patient_id: p.patient_id,
      clinic_id: cloudId(p.clinic_id),
      doctor_id: nullable(p.doctor_id),
      diagnosis: p.diagnosis,
      procedures: nullable(p.procedures),
      status: p.status || 'In Progress',
      notes: nullable(p.notes),
      created_at: p.created_at,
      status_time: nullable(p.status_time),
      approved_by: null, // local app_users are not cloud auth users
      approved_at: nullable(p.approved_at),
      updated_at: p.updated_at,
    }))
  );

  // 7. plan items
  await upsert(
    'treatment_plan_items',
    planItems.map((i) => ({
      id: i.id,
      plan_id: i.plan_id,
      clinic_id: cloudId(planClinic.get(i.plan_id)),
      description: i.description || '',
      quantity: Number(i.quantity ?? 1),
      unit_price: moneyFromCents(i.unit_price) ?? 0,
      discount_pct: Number(i.discount_pct ?? 0),
      subtotal: moneyFromCents(i.subtotal) ?? 0,
      sort_order: Number(i.sort_order ?? 0),
      created_at: i.created_at,
    }))
  );

  // 8. plan status history
  await upsert(
    'treatment_plan_status_history',
    planHistory.map((h) => ({
      id: h.id,
      plan_id: h.plan_id,
      clinic_id: cloudId(planClinic.get(h.plan_id)),
      from_status: nullable(h.from_status),
      to_status: h.to_status,
      changed_by: null,
      changed_at: h.changed_at,
      note: h.note || '',
    }))
  );

  // 9. patient notes
  await upsert(
    'patient_notes',
    notes.map((n) => ({
      id: n.id,
      patient_id: n.patient_id,
      clinic_id: cloudId(n.clinic_id),
      doctor_id: nullable(n.doctor_id),
      note_text: n.note_text,
      created_at: n.created_at,
    }))
  );

  // 10. appointments
  await upsert(
    'appointments',
    appointments.map((a) => ({
      id: a.id,
      clinic_id: cloudId(a.clinic_id),
      doctor_id: nullable(a.doctor_id),
      patient_id: nullable(a.patient_id),
      appointment_date: a.appointment_date,
      appointment_time: a.appointment_time,
      status: a.status || 'Booked',
      service_requested: nullable(a.service_requested),
      price: moneyFromCents(a.price) ?? 0,
      amount_paid: moneyFromCents(a.amount_paid) ?? 0,
      created_at: a.created_at,
      reminder_sent: bool(a.reminder_sent),
      completed_at: nullable(a.completed_at),
      canceled_at: nullable(a.canceled_at),
    }))
  );

  // 11. payments
  await upsert(
    'payments',
    payments.map((p) => ({
      id: p.id,
      clinic_id: cloudId(p.clinic_id),
      patient_id: nullable(p.patient_id),
      owner_type: p.owner_type,
      owner_id: p.owner_id,
      appointment_id: nullable(p.appointment_id),
      amount: moneyFromCents(p.amount) ?? 0,
      method: p.method || 'cash',
      note: p.note || '',
      paid_at: p.paid_at,
      created_by: null,
      created_at: p.created_at,
      voided_at: nullable(p.voided_at),
    }))
  );

  // 12. inventory items. Undo future transaction deltas so the trigger lands on
  //     the exact quantity SQLite currently reports.
  await upsert(
    'inventory_items',
    inventoryItems.map((i) => {
      const delta = txDeltaByItem.get(i.id) || 0;
      return {
        id: i.id,
        clinic_id: cloudId(i.clinic_id),
        name: i.name,
        category: nullable(i.category),
        unit: i.unit || 'unit',
        quantity_on_hand: Number(i.quantity_on_hand || 0) - delta,
        reorder_threshold: Number(i.reorder_threshold || 0),
        unit_cost: moneyFromCents(i.unit_cost),
        supplier: nullable(i.supplier),
        expiry_date: nullable(i.expiry_date),
        created_at: i.created_at,
        updated_at: i.updated_at,
      };
    })
  );

  // 13. inventory transactions (trigger applies quantity_change)
  await upsert(
    'inventory_transactions',
    inventoryTx.map((t) => ({
      id: t.id,
      clinic_id: cloudId(t.clinic_id),
      item_id: t.item_id,
      change_type: t.change_type,
      quantity_change: Number(t.quantity_change),
      note: nullable(t.note),
      created_at: t.created_at,
    }))
  );

  // 14. conversations
  await upsert(
    'conversations',
    conversations.map((c) => ({
      id: c.id,
      clinic_id: cloudId(c.clinic_id),
      title: c.title || 'New conversation',
      created_at: c.created_at,
      updated_at: c.updated_at,
      user_id: asUuid(c.user_id) || ZERO_UUID,
      channel: c.channel || 'dashboard',
    }))
  );

  // 15. chat messages
  const convClinic = new Map(conversations.map((c) => [c.id, c.clinic_id]));
  await upsert(
    'chat_messages',
    chatMessages.map((m) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      clinic_id: cloudId(convClinic.get(m.conversation_id)),
      role: m.role,
      content: m.content || '',
      metadata: parseJson(m.metadata, {}),
      created_at: m.created_at,
    }))
  );

  // 16. patient files (row + Storage object)
  const fileRows = [];
  for (const f of files) {
    const clinicId = cloudId(f.clinic_id);
    let storagePath = '';
    let uploaded = false;

    if (!args.skipFiles && f.stored_name) {
      const localPath = path.join(dataDir, f.stored_name);
      if (fs.existsSync(localPath)) {
        const ext = path.extname(f.stored_name || f.file_name || '').replace(/[^a-zA-Z0-9.]/g, '');
        storagePath = `${clinicId}/${f.id}${ext}`;
        const bytes = fs.readFileSync(localPath);
        const { error } = await supabase.storage.from(BUCKET).upload(storagePath, bytes, {
          contentType: f.file_type || 'application/octet-stream',
          upsert: true,
        });
        if (error) {
          console.warn(`  patient file ${f.id}: upload failed (${error.message})`);
          storagePath = '';
        } else {
          uploaded = true;
        }
      } else {
        console.warn(`  patient file ${f.id}: missing on disk (${localPath})`);
      }
    }

    fileRows.push({
      id: f.id,
      patient_id: nullable(f.patient_id),
      clinic_id: clinicId,
      file_url: storagePath,
      file_type: f.file_type || '',
      file_size_bytes: Number(f.file_size_bytes || 0),
      uploaded_by: nullable(f.uploaded_by),
      created_at: f.created_at,
      file_name: f.file_name || '',
      stored_name: storagePath,
    });
    if (uploaded) log(`  patient file ${f.id}: uploaded`);
  }
  await upsert('patient_files', fileRows);

  log('\nMigration complete.');
  log('Next: activate the license on the client so it creates the auth user and');
  log('clinic membership (or use an already-provisioned license).');
  db.close();
}

main().catch((error) => {
  console.error('\nMigration failed:', error?.message || error);
  process.exit(1);
});
