// scripts/db-smoke.mjs
// =============================================================================
// Phase 2 verification: exercises the new SQLite layer end to end without a UI.
//   - schema applies (tables / indexes / triggers)
//   - money round-trip (dinars <-> INTEGER cents)
//   - foldForSearch finds accented French names with an ASCII query
//   - both triggers fire (inventory quantity, conversation timestamp)
//   - bookAppointment(): create/new + slot conflict + named/phone dedupe + validation
//   - RETURNING support (SQLite >= 3.35) and foreign_keys enforcement
//
// Run: npm run db:smoke   (or: node scripts/db-smoke.mjs)
// =============================================================================

import assert from 'node:assert/strict';
import {
  openDatabase,
  get,
  all,
  run,
  toCents,
  fromCents,
  foldForSearch,
  normalizeMoneyRows,
  uuid,
} from '../db/index.js';
import { bookAppointment } from '../db/bookAppointment.js';

const results = [];
const push = (label, value) => results.push(`  ✓ ${label}${value === undefined ? '' : ` — ${value}`}`);

const db = openDatabase({ file: ':memory:', logger: null });

// ── Schema ───────────────────────────────────────────────────────────────────
const version = get(db, 'SELECT sqlite_version() AS v').v;
push('SQLite version', version);

const tables = all(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name);
push('tables', tables.length);
assert.ok(tables.includes('payments') && tables.includes('clinics') && tables.includes('appointments'));

const triggers = all(db, "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").map((t) => t.name);
push('triggers', triggers.join(', '));
assert.deepStrictEqual(triggers, ['on_chat_message_insert', 'trg_apply_inventory_transaction']);

// RETURNTING (SQLite >= 3.35) — verified, usable from handlers in Phase 3.
const major = Number(version.split('.')[0]);
const min = Number(version.split('.')[1]);
assert.ok(major > 3 || (major === 3 && min >= 35), 'RETURNING requires SQLite >= 3.35');

// ── Core data ────────────────────────────────────────────────────────────────
const CLINIC = uuid();
run(db, 'INSERT INTO clinics (id, user_id, name, plan, is_active) VALUES (?, ?, ?, ?, ?)', CLINIC, null, 'Test Clinic', 'basic', 1);

// ── Money ────────────────────────────────────────────────────────────────────
run(db, 'INSERT INTO services (id, clinic_id, name, price, duration) VALUES (?, ?, ?, ?, ?)', uuid(), CLINIC, 'Root Canal', toCents(25000.5), 45);
const [svc] = normalizeMoneyRows([get(db, 'SELECT * FROM services WHERE clinic_id = ?', CLINIC)]);
assert.strictEqual(svc.price, 25000.5, 'cents -> dinars round trip');
assert.strictEqual(toCents(25000.5), 2500050, 'dinars -> cents');
assert.strictEqual(Number(fromCents(svc.price * 100)), svc.price);
push('money', `25000.5 dinars ⇄ ${toCents(25000.5)} cents`);

// ── Accented French search (shadow column + foldForSearch) ───────────────────
run(db, 'INSERT INTO patients (id, clinic_id, name, phone_number, name_search) VALUES (?, ?, ?, ?, ?)', uuid(), CLINIC, 'Émilie', '0555 12 34', foldForSearch('Émilie'));
const found = get(db, 'SELECT name FROM patients WHERE clinic_id = ? AND name_search LIKE ?', CLINIC, `%${foldForSearch('emilie')}%`);
assert.ok(found, 'folded search should find Émilie');
push('french search', `query "emilie" → ${found.name}`);

// ── Trigger: inventory ───────────────────────────────────────────────────────
const itemId = uuid();
run(db, 'INSERT INTO inventory_items (id, clinic_id, name, quantity_on_hand, unit_cost) VALUES (?, ?, ?, ?, ?)', itemId, CLINIC, 'Bandage', 10, toCents(150));
run(db, 'INSERT INTO inventory_transactions (id, clinic_id, item_id, change_type, quantity_change, note) VALUES (?, ?, ?, ?, ?, ?)', uuid(), CLINIC, itemId, 'usage', -2, null);
const inv = get(db, 'SELECT quantity_on_hand, updated_at FROM inventory_items WHERE id = ?', itemId);
assert.strictEqual(inv.quantity_on_hand, 8, 'inventory trigger should have applied -2');
push('inventory trigger', `usage -2 → qty ${inv.quantity_on_hand} (updated_at ${inv.updated_at})`);

// ── Trigger: conversation timestamp ──────────────────────────────────────────
const convId = uuid();
run(db, 'INSERT INTO conversations (id, clinic_id, title) VALUES (?, ?, ?)', convId, CLINIC, 'Chat');
run(db, "UPDATE conversations SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", convId);
run(db, 'INSERT INTO chat_messages (id, conversation_id, role, content, metadata) VALUES (?, ?, ?, ?, ?)', uuid(), convId, 'user', 'hello', '{}');
const conv = get(db, 'SELECT updated_at FROM conversations WHERE id = ?', convId);
assert.ok(conv.updated_at > '2020-01-01T00:00:00.000Z', 'chat message should bump conversation.updated_at');
push('conversation trigger', `updated_at bumped → ${conv.updated_at}`);

// ── bookAppointment ──────────────────────────────────────────────────────────
const DOC = uuid();
run(db, 'INSERT INTO doctors (id, clinic_id, name, is_active) VALUES (?, ?, ?, ?)', DOC, CLINIC, 'Dr Amir', 1);

const booked = bookAppointment(db, {
  clinicId: CLINIC, date: '2026-09-15', time: '09:00', doctorId: DOC,
  name: 'Sana', phone: '0661 234 567', service: 'Consultation', price: 1500,
});
assert.ok(booked.appointment_id, 'creates an appointment');
assert.strictEqual(booked.patient_created, true);
assert.strictEqual(booked.matched_patient_name, null);
push('bookAppointment create', JSON.stringify(booked));

// Time normalization: 09:00 stored as 09:00:00.
const storedTime = get(db, 'SELECT appointment_time FROM appointments WHERE id = ?', booked.appointment_id).appointment_time;
assert.strictEqual(storedTime, '09:00:00');
push('time normalization', `09:00 → stored ${storedTime}`);

// Validation: no patient id, phone, or name → reject.
assert.throws(
  () => bookAppointment(db, { clinicId: CLINIC, date: '2026-09-15', time: '10:00', doctorId: DOC }),
  /phone number is required/
);
push('bookAppointment validation', 'rejected booking with no patient identifier');

// Exact-slot conflict → SLOT_UNAVAILABLE.
assert.throws(
  () => bookAppointment(db, { clinicId: CLINIC, date: '2026-09-15', time: '09:00', doctorId: DOC, phone: '06619999' }),
  /SLOT_UNAVAILABLE:Sana:09:00/
);
push('bookAppointment conflict', 'duplicate 09:00 slot → SLOT_UNAVAILABLE');

// Accent-insensitive name dedupe: "emilie" reuses stored "Émilie".
const reused = bookAppointment(db, {
  clinicId: CLINIC, date: '2026-09-15', time: '12:00', doctorId: DOC, name: 'emilie', price: 100,
});
assert.strictEqual(reused.patient_created, false, 'accents should not duplicate patients');
push('bookAppointment accent dedupe', `name "emilie" reused Émilie's patient record`);

// Existing phone dedupe + warned_duplicate when a different name is provided.
const warned = bookAppointment(db, {
  clinicId: CLINIC, date: '2026-09-15', time: '11:00', doctorId: DOC,
  name: 'Sarah', phone: '0661 234 567', service: 'Checkup', price: 100,
});
assert.strictEqual(warned.patient_created, false, 'same phone should reuse the patient');
assert.strictEqual(warned.warned_duplicate, true, 'different name for known phone should warn');
push('bookAppointment reuse + warn', `phone 0661… → reuse, warned_duplicate=${warned.warned_duplicate}`);

// ── Foreign key enforcement ───────────────────────────────────────────────────
assert.throws(
  () => run(db, "INSERT INTO payments (id, clinic_id, owner_type, owner_id, amount) VALUES (?, ?, 'appointment', ?, ?)", uuid(), uuid(), uuid(), toCents(10)),
  /FOREIGN KEY/
);
push('foreign_keys', 'orphan clinic_id on payments rejected');

// ── RETURNING works (handlers can rely on it) ────────────────────────────────
const throwawayId = uuid();
run(db, 'INSERT INTO patients (id, clinic_id, name, name_search) VALUES (?, ?, ?, ?)', throwawayId, CLINIC, 'Temp', 'temp');
const returned = get(db, 'DELETE FROM patients WHERE id = ? RETURNING id', throwawayId);
assert.strictEqual(returned.id, throwawayId);
push('RETURNING', 'DELETE … RETURNING id round-tripped');

console.log('\nSQLite layer smoke test');
console.log(results.join('\n'));
console.log('\nPASS');