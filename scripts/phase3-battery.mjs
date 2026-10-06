// scripts/phase3-battery.mjs
// =============================================================================
// Phase 3 end-to-end verification: boot the real HTTP transport + SQLite layer
// (exactly what the Electron main process runs), then exercise every API family
// with real HTTP requests and assert the wire shapes the renderer depends on.
//
//   node scripts/phase3-battery.mjs
//
// Exits 0 (all PASS) or 1 (any FAIL). Uses a throwaway data dir + config.
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sana-phase3-'));
process.env.SANA_DB_DIR = path.join(work, 'db');
process.env.SANA_CONFIG_FILE = path.join(work, 'app-config.json');
process.env.SANA_MODE = 'single';
process.env.DATA_DIR = path.join(work, 'data');

const { openDatabase } = await import('../db/index.js');
const { startHttpTransport } = await import('../server/transport/http.js');

const db = openDatabase({ file: path.join(work, 'db', 'sana.sqlite') });

const ctx = {
  serverMode: 'single',
  port: 0,
  hostname: '127.0.0.1',
  serverId: null,
  clinicName: null,
  pairingCode: null,
};

const transport = startHttpTransport({ db, ctx, host: '127.0.0.1', port: 0 });
await new Promise((resolve) => transport.server.once('listening', resolve));
const port = transport.server.address().port;
const BASE = `http://127.0.0.1:${port}/api`;

let token = null;
let pass = 0;
let fail = 0;

function ok(name) { pass += 1; console.log(`  ok  ${name}`); }
function bad(name, detail = '') {
  fail += 1;
  console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
}

async function req(method, pathName, { json, form, token: tk = token } = {}) {
  const headers = {};
  if (tk) headers.Authorization = `Bearer ${tk}`;
  let body;
  if (form) {
    body = form;
  } else if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const res = await fetch(`${BASE}${pathName}`, { method, headers, body });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data, res };
}

const checks = [];
function expect(name, cond, detail) {
  checks.push({ name, cond: Boolean(cond), detail });
}

console.log('\n[1] health (public, pre-gate)');
{
  const { status, data } = await req('GET', '/health', { token: null });
  expect('GET /health -> 200', status === 200);
  expect('health body.ok === true', data?.ok === true);
}

console.log('\n[2] auth life-cycle');
{
  const r0 = await req('GET', '/auth/me', { token: null });
  expect('GET /auth/me without token -> 401', r0.status === 401, `${r0.status}`);

  const s = await req('POST', '/auth/signup', {
    json: { email: 'owner@clinic.test', password: 'correct horse battery staple', clinicName: 'Test Clinic', ownerName: 'Dr Test' },
  });
  expect('POST /auth/signup -> 201', s.status === 201, `${s.status}`);
  expect('signup returns clinicId', !!s.data?.clinicId);

  const dup = await req('POST', '/auth/signup', {
    json: { email: 'owner@clinic.test', password: 'correct horse battery staple', clinicName: 'Other' },
  });
  expect('duplicate email -> 409', dup.status === 409, `${dup.status}`);

  const l = await req('POST', '/auth/login', { json: { email: 'OWNER@clinic.test', password: 'wrong' } });
  expect('wrong password -> 401', l.status === 401, `${l.status}`);

  const login = await req('POST', '/auth/login', { json: { email: 'owner@clinic.test', password: 'correct horse battery staple' } });
  expect('POST /auth/login -> 200', login.status === 200, `${login.status}`);
  expect('login returns session token', typeof login.data?.token === 'string' && login.data?.token.length > 20);
  expect('login returns clinic name', login.data?.clinic?.name === 'Test Clinic');
  token = login.data.token;

  const me = await req('GET', '/auth/me');
  expect('GET /auth/me -> 200', me.status === 200, `${me.status}`);
  expect('me.user.email', me.data?.user?.email === 'owner@clinic.test');
  expect('me.clinic.name', me.data?.clinic?.name === 'Test Clinic');
}

console.log('\n[3] clinic + catalog');
{
  const p = await req('PATCH', '/clinics/' + 'null', { json: { name: 'Renamed Clinic' } });
  expect('PATCH clinics/:id (bogus id) -> 404', p.status === 404, `${p.status}`);

  const me = await req('GET', '/auth/me');
  const clinicId = me.data.clinic.id;
  const up = await req('PATCH', `/clinics/${clinicId}`, { json: { name: 'Renamed Clinic', slot_buffer_minutes: 15 } });
  expect('PATCH clinics/:id -> 200', up.status === 200, `${up.status}`);
  expect('clinic renamed', up.data?.name === 'Renamed Clinic');
  expect('clinic slot_buffer_minutes updated', up.data?.slot_buffer_minutes === 15, String(up.data?.slot_buffer_minutes));

  const doc = await req('POST', '/doctors', { json: { name: 'Dr Ada Lovelace', specialty: 'Cardiology', is_active: true } });
  expect('POST /doctors -> 201', doc.status === 201, `${doc.status}`);
  expect('doctor is_active round-trips true', doc.data?.is_active === true, String(doc.data?.is_active));
  const doctorId = doc.data.id;

  const doc2 = await req('POST', '/doctors', { json: { name: 'Dr Grace Hopper', specialty: 'Radiology' } });
  const doctor2Id = doc2.data.id;

  const svc = await req('POST', '/services', { json: { name: 'Consultation', price: 150.5, duration: 30 } });
  expect('POST /services -> 201', svc.status === 201, `${svc.status}`);
  expect('service price normalized to dinars (150.5)', svc.data?.price === 150.5, String(svc.data?.price));
  const serviceId = svc.data.id;

  const list = await req('GET', '/services');
  expect('GET /services lists service', list.data?.some((s) => s.id === serviceId));
}

console.log('\n[4] patients (search / lookup / group / notes)');
let patientId;
{
  const created = await req('POST', '/patients', { json: { name: 'Jean-Paul François', phone: '+216 55 123 456' } });
  expect('POST /patients -> 201', created.status === 201, `${created.status}`);
  patientId = created.data.id;

  const again = await req('POST', '/patients', { json: { name: 'jean-paul françois', phone: '+216 55 123 456' } });
  expect('find-or-create returns existing canonical (folded name + phone)', again.status === 200 && again.data?.id === patientId,
    `status ${again.status}, id ${again.data?.id} vs ${patientId}`);

  const search = await req('GET', '/patients/search?q=franc');
  expect('accent-insensitive search finds the patient', search.data?.some((p) => p.id === patientId), JSON.stringify(search.data));

  const lookup = await req('GET', '/patients/lookup?phone=+21655123456');
  expect('phone lookup strips formatting', lookup.data?.id === patientId);

  const grpEmpty = await req('GET', '/patients/group?phone=%2B216%2098%20765%20432');
  expect('group with unknown phone -> []', Array.isArray(grpEmpty.data) && grpEmpty.data.length === 0);

  const note = await req('POST', `/patients/${patientId}/notes`, { json: { note_text: 'First consult follow-up' } });
  expect('POST patient note -> 201', note.status === 201, `${note.status}`);
  const noteId = note.data.id;

  const patched = await req('PATCH', `/patients/notes/${noteId}`, { json: { note_text: 'Revised note' } });
  expect('PATCH patient note -> 200', patched.status === 200 && patched.data.note_text === 'Revised note', `${patched.status}`);
}

console.log('\n[5] inventory');
{
  const item = await req('POST', '/inventory/items', { json: { name: 'Paracetamol 500mg', unit: 'box', quantity_on_hand: 10, reorder_threshold: 5, unit_cost: 2.5 } });
  expect('POST /inventory/items -> 201', item.status === 201, `${item.status}`);
  expect('unit_cost normalized (2.5)', item.data?.unit_cost === 2.5, String(item.data?.unit_cost));
  const itemId = item.data.id;

  const restock = await req('POST', '/inventory/transactions', { json: { item_id: itemId, change_type: 'restock', quantity_change: 5 } });
  expect('restock -> 201', restock.status === 201, `${restock.status}`);

  const after = await req('GET', '/inventory/items');
  const row = after.data.find((i) => i.id === itemId);
  expect('trigger applied restock (qty 15)', row?.quantity_on_hand === 15, `qty ${row?.quantity_on_hand}`);

  const over = await req('POST', '/inventory/transactions', { json: { item_id: itemId, change_type: 'usage', quantity_change: -50 } });
  expect('insufficient stock -> 400', over.status === 400, `${over.status} ${JSON.stringify(over.data)}`);

  const tx = await req('GET', '/inventory/transactions');
  expect('GET /inventory/transactions lists the restock', tx.data?.some((t) => t.item_id === itemId));
}

console.log('\n[6] appointments: book / availability / occupancy / patch / list');
let appointmentId;
{
  const me = await req('GET', '/auth/me');
  const clinicId = me.data.clinic.id;
  const doc = await req('GET', '/doctors');
  const svc = await req('GET', '/services');

  const avail = await req('GET', '/appointments/availability?from=2026-01-05&to=2026-01-11');
  expect('GET /appointments/availability -> 200', avail.status === 200, `${avail.status}`);
  const firstSlot = avail.data?.slots?.[0] || null;
  expect('availability returns at least one slot', !!firstSlot, JSON.stringify(avail.data?.slots?.slice?.(0, 2)));
  const slotDate = firstSlot?.date || '2026-01-05';
  const slotTime = firstSlot?.time || '09:00';

  const book = await req('POST', '/appointments/book', {
    json: {
      p_patient_id: patientId, p_doctor_id: doc.data[0].id, p_service: svc.data[0].name,
      p_date: slotDate, p_time: slotTime, p_price: 120.99,
    },
  });
  expect('POST /appointments/book -> 201', book.status === 201, `${book.status}`);
  appointmentId = book.data.appointment_id;

  const clash = await req('POST', '/appointments/book', {
    json: { p_patient_id: patientId, p_doctor_id: doc.data[0].id, p_service: svc.data[0].name, p_date: slotDate, p_time: slotTime, p_price: 50 },
  });
  expect('same-second booking -> 409', clash.status === 409, `${clash.status} ${JSON.stringify(clash.data)}`);

  // Reschedule to a free slot via PATCH.
  const list = await req('GET', '/appointments');
  expect('GET /appointments lists the booking', list.data?.some((a) => a.id === appointmentId));
  const theAppt = list.data.find((a) => a.id === appointmentId);
  expect('appointment embeds patients object', theAppt?.patients?.id === patientId, JSON.stringify(theAppt?.patients));

  const occ = await req('GET', '/appointments/occupancy?from=2026-01-05&to=2026-01-05');
  expect('GET /appointments/occupancy -> 200 with days', occ.status === 200 && Array.isArray(occ.data?.days), `${occ.status}`);

  const otherSlot = avail.data.slots.find((s) => s.date !== slotDate || s.time !== slotTime);
  if (otherSlot) {
    const resched = await req('PATCH', `/appointments/${appointmentId}`, {
      json: { p_date: otherSlot.date, p_time: otherSlot.time },
    });
    expect('PATCH /appointments/:id (reschedule) -> 200', resched.status === 200, `${resched.status}`);

    const getOne = await req('GET', `/appointments/${appointmentId}`);
    expect('reschedule persisted date', getOne.data?.appointment_date === otherSlot.date, `${getOne.data?.appointment_date} vs ${otherSlot.date}`);
  }

  const cancel = await req('POST', `/appointments/${appointmentId}/cancel`);
  expect('POST cancel -> 200 + status Cancelled', cancel.status === 200 && cancel.data?.status === 'Cancelled', `${cancel.status} ${cancel.data?.status}`);
}

console.log('\n[7] payments (amount_paid write-through + void)');
{
  const appts = await req('GET', '/appointments');
  const appt = appts.data.find((a) => a.status === 'Cancelled');
  const pay = await req('POST', '/payments', {
    json: { owner_type: 'appointment', owner_id: appt.id, patient_id: patientId, method: 'cash', amount: 80 },
  });
  expect('POST /payments -> 201', pay.status === 201, `${pay.status} ${JSON.stringify(pay.data)} ${pay.data?.error || ''}`);
  const payId = pay.data.id;

  const apptNow = (await req('GET', `/appointments/${appt.id}`)).data;
  expect('appointment amount_paid write-through (80.00)', Math.abs((apptNow.amount_paid || 0) - 80) < 0.001, String(apptNow.amount_paid));

  const voided = await req('DELETE', `/payments/${payId}`);
  expect('DELETE /payments/:id (soft void) -> 200', voided.status === 200, `${voided.status}`);
  const list = await req('GET', '/payments');
  expect('voided payment hidden from list', !list.data.some((p) => p.id === payId), JSON.stringify(list.data));
}

console.log('\n[8] treatment plans + timeline');
{
  const plan = await req('POST', `/patients/${patientId}/plans`, { json: { diagnosis: 'Root canal', procedures: 'X-ray, extraction, filling', status: 'In Progress' } });
  expect('POST patient plan -> 201', plan.status === 201, `${plan.status}`);
  const planId = plan.data.id;

  const item = await req('POST', `/plans/${planId}/items`, { json: { description: 'Composite filling', quantity: 1, unit_price: 220, discount_pct: 10 } });
  expect('POST plan item -> 201', item.status === 201, `${item.status}`);

  const plansList = await req('GET', `/patients/${patientId}/plans`);
  expect('patient plans list -> 200', plansList.status === 200, `${plansList.status}`);
  const withTotal = plansList.data.find((p) => p.id === planId);
  // Phase 1 design: plan items are Name + Price only (quantity/discount
  // normalized to 1/0), so subtotal = unit_price.
  expect('plan total computed (220)', Math.abs((withTotal?.total || 0) - 220) < 0.001, String(withTotal?.total));

  const patch = await req('PATCH', `/patients/plans/${planId}`, { json: { status: 'Completed' } });
  expect('PATCH plan status -> 200', patch.status === 200 && patch.data?.status === 'Completed', `${patch.status}`);

  const tl = await req('GET', `/patients/${patientId}/timeline`);
  expect('timeline -> 200 object with events', tl.status === 200 && Array.isArray(tl.data?.events), `${tl.status}`);
  const kinds = tl.data.events.map((e) => e.kind);
  expect('timeline has appointment_created', kinds.includes('appointment_created'), kinds.join(','));
  expect('timeline has appointment_canceled', kinds.includes('appointment_canceled'), kinds.join(','));
  expect('timeline has plan_created', kinds.includes('plan_created'), kinds.join(','));
  // plan_status only fires after a 60s gap (parity with the old SQL guard).
  expect('timeline has note event', kinds.includes('note'), kinds.join(','));
  expect('timeline sorted newest-first', (() => {
    for (let i = 1; i < tl.data.events.length; i += 1) {
      if (String(tl.data.events[i - 1].occurred_at) < String(tl.data.events[i].occurred_at)) return false;
    }
    return true;
  })());

  const items = await req('GET', `/plans/${planId}/items`);
  expect('plan items list -> 200', items.status === 200, `${items.status}`);

  const del = await req('DELETE', `/plans/items/${item.data.id}`);
  expect('DELETE plan item -> 200', del.status === 200, `${del.status}`);

  const delPlan = await req('DELETE', `/plans/${planId}`);
  expect('DELETE plan -> 200', delPlan.status === 200, `${delPlan.status}`);
}

console.log('\n[9] files: multipart upload + listing + download + delete');
{
  const form = new FormData();
  form.append('file', new Blob([Buffer.from('%PDF-1.4 fake pdf bytes')], { type: 'application/pdf' }), 'report.pdf');
  const up = await req('POST', `/patients/${patientId}/files`, { form });
  expect('multipart upload -> 201', up.status === 201, `${up.status} ${JSON.stringify(up.data)}`);
  const fileId = up.data.id;
  const stored = up.data.path;
  expect('upload returns path (stored_name)', typeof stored === 'string' && stored.startsWith('patient_files/'), String(stored));

  const dlRes = await fetch(`${BASE.replace('/api', '')}/files/${stored}?token=${encodeURIComponent(token)}`);
  expect('download serves bytes', dlRes.status === 200, `${dlRes.status}`);
  const bytes = Buffer.from(await dlRes.arrayBuffer());
  expect('download bytes match', bytes.toString('utf8').includes('%PDF-1.4'), bytes.toString('utf8').slice(0, 20));

  const list = await req('GET', '/files');
  expect('GET /files lists the upload', list.data?.some((f) => f.id === fileId));

  const del = await req('DELETE', `/files/${fileId}`);
  expect('DELETE /files/:id -> 200', del.status === 200, `${del.status}`);
}

console.log('\n[9b] per-patient files listing');
{
  const form2 = new FormData();
  form2.append('file', new Blob([Buffer.from('%PDF-1.4 patient pdf bytes')], { type: 'application/pdf' }), 'patient_report.pdf');
  const up2 = await req('POST', `/patients/${patientId}/files`, { form: form2 });
  expect('patient file upload -> 201', up2.status === 201, `${up2.status}`);

  const patFiles = await req('GET', `/patients/${patientId}/files`);
  expect('GET /patients/:id/files -> 200', patFiles.status === 200, `${patFiles.status}`);
  expect('returns file array', Array.isArray(patFiles.data), typeof patFiles.data);
  expect('row has file_url (renderer contract)', patFiles.data?.length > 0 && typeof patFiles.data[0].file_url === 'string', JSON.stringify(patFiles.data?.[0]));
  expect('row has file_size (renderer contract)', typeof patFiles.data?.[0]?.file_size === 'number', String(patFiles.data?.[0]?.file_size));

  await req('DELETE', `/files/${up2.data.id}`);
}

console.log('\n[10] LAN surface + guards');
{
  const st = await req('GET', '/lan/status');
  expect('GET /lan/status -> 200', st.status === 200, `${st.status}`);
  expect('single mode lanEligible false', st.data?.lanEligible === false, String(st.data?.lanEligible));

  const pairing = await req('GET', '/pairing/status', { token: null });
  expect('GET /pairing/status (public) -> 200', pairing.status === 200, `${pairing.status}`);
  expect('pairing online flag matches mode', pairing.data?.online === false, String(pairing.data?.online));

  const gw = await req('GET', '/appointments', { token: 'deadbeef' });
  expect('stale token -> 401', gw.status === 401, `${gw.status}`);
}

console.log('\n[11] view of app_status_valid + misc helpers');
{
  const me = await req('GET', '/auth/me');
  const clinicId = me.data.clinic.id;
  const chk = await req('GET', `/appointments/occupancy?from=2026-01-05&to=2026-01-06`);
  expect('occupancy days count 2', chk.data?.days?.length === 2, String(chk.data?.days?.length));
}

// ── Drain + close ────────────────────────────────────────────────────────────
await new Promise((resolve) => transport.server.close(resolve));
db.close();

console.log('\n──────────────────────────────────────────────────');
for (const c of checks) {
  if (c.cond) ok(c.name);
  else bad(c.name, c.detail);
}
console.log(`\nPhase 3 battery: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('PASS');