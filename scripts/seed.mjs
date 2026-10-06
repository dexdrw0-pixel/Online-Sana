#!/usr/bin/env node
// scripts/seed.mjs
// Populates the SQLite database with realistic fake dental-clinic data so you can
// exercise the full application flow.  Idempotent — re-running skips existing data.
//
// Usage:
//   node scripts/seed.mjs            (writes to the default .sana-db/sana.sqlite)
//   SANA_DB_DIR=/tmp/test node scripts/seed.mjs   (override DB location)

import { openDatabase, uuid, nowIso, toCents, foldForSearch, jsonStringify } from '../db/index.js';
import { hashPassword } from '../server/session.js';

// ── helpers ──────────────────────────────────────────────────────────────────
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function dateStr(daysOffset) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

function timeStr(hour, minute = 0) {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
}

function isoStr(daysOffset = 0, hour = 12) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  d.setHours(hour, randInt(0, 59), randInt(0, 59), 0);
  return d.toISOString();
}

// ── realistic data pools ─────────────────────────────────────────────────────
const CLINIC = {
  name: 'Cabinet Dentaire Sana',
  phone: '0555 12 34 56',
  address: '123 Rue Didouche Mourad, Alger Centre',
  businessHoursOpen: '08:00',
  businessHoursClose: '18:00',
  instagram: 'cabinet_sana_dz',
  facebook: 'CabinetDentaireSana',
  currency: 'DZD',
  slotBufferMinutes: 10,
};

const DOCTORS = [
  { name: 'Dr. Amira Benali',   specialty: 'General Dentistry',  color: '#4CD964', workingHours: { open: '08:00', close: '18:00', daysOff: [5, 6] } },
  { name: 'Dr. Karim Hadj',     specialty: 'Orthodontics',       color: '#5AC8FA', workingHours: { open: '09:00', close: '19:00', daysOff: [6] } },
  { name: 'Dr. Nadia Slimani',  specialty: 'Endodontics',        color: '#FF9500', workingHours: { open: '08:00', close: '17:00', daysOff: [5] } },
  { name: 'Dr. Youcef Benaissa', specialty: 'Oral Surgery',      color: '#E8604C', workingHours: { open: '08:30', close: '17:30', daysOff: [5, 6] } },
  { name: 'Dr. Sabrina Touati', specialty: 'Pediatric Dentistry', color: '#AF52DE', workingHours: { open: '09:00', close: '16:00', daysOff: [5, 6] } },
];

const SERVICES = [
  { name: 'Consultation',                  price: 1500,  duration: 15 },
  { name: 'Détartrage (Cleaning)',         price: 3000,  duration: 30 },
  { name: 'Plombage (Filling)',            price: 4000,  duration: 30 },
  { name: 'Extraction Simple',             price: 3500,  duration: 20 },
  { name: 'Extraction Compliquée',         price: 8000,  duration: 45 },
  { name: 'Couronne Porcelaine',           price: 35000, duration: 60 },
  { name: 'Bridge Dentaire',               price: 60000, duration: 90 },
  { name: 'Blanchiment',                   price: 25000, duration: 60 },
  { name: 'Traitement Canal',              price: 20000, duration: 60 },
  { name: 'Implant Dentaire',              price: 80000, duration: 90 },
  { name: 'Orthodontie (Braces)',          price: 150000, duration: 60 },
  { name: 'Prothèse Amovible',             price: 45000, duration: 45 },
];

const FIRST_NAMES_M = ['Mohamed', 'Ali', 'Ahmed', 'Yacine', 'Youcef', 'Abdelkader', 'Rachid', 'Karim', 'Omar', 'Samir', 'Nabil', 'Farid', 'Tarek', 'Djamel', 'Hicham', 'Reda', 'Anis', 'Sofiane'];
const FIRST_NAMES_F = ['Fatima', 'Amina', 'Khadija', 'Meriem', 'Nadia', 'Sabrina', 'Asma', 'Lina', 'Yasmine', 'Nesrine', 'Houda', 'Samira', 'Dalila', 'Imane', 'Salima', 'Wassila', 'Zineb', 'Mouna'];
const LAST_NAMES = ['Benali', 'Bouzid', 'Khelifi', 'Mebarki', 'Charef', 'Touati', 'Benaissa', 'Slimani', 'Hadj', 'Mansouri', 'Djaballah', 'Aoudia', 'Belkacem', 'Zeroual', 'Ait Ahmed', 'Moussaoui', 'Ferhat', 'Larbi', 'Brahimi', 'Tlemcani', 'Zidane', 'Kaci', 'Bouhadja', 'Rahal', 'Chenafi'];

const PATIENT_NOTES = [
  'Patient(e) anxieux(se), a besoin de réconfort.',
  'Allergie à la pénicilline.',
  'Antécédent de maladie parodontale.',
  'Porte un appareil orthodontique depuis 6 mois.',
  'Hygiène bucco-dentaire à améliorer.',
  'Dernière visite il y a 8 mois.',
  'Demande un devis pour blanchiment.',
  'Enfant coopérant bien avec le dentiste.',
  'Douleur signalée sur la molaire supérieure gauche.',
  'Patient(e) régulier(e), contrôle tous les 6 mois.',
  'A besoin d\'une couronne sur la dent 36.',
  'Suivi post-extraction — guérison normale.',
  'Grincement des dents la nuit (bruxisme).',
  'Grossesse — reporte les traitements non urgents.',
];

const DIAGNOSES = [
  'Cario-dentaire multiple',
  'Pulpite irréversible',
  'Parodontite chronique',
  'Malocclusion classe II',
  'Edentement partiel',
  'Fracture coronaire',
  'Abcès dentaire',
  'Bruxisme sévère',
];

// ── main ─────────────────────────────────────────────────────────────────────
console.log('Opening database...');
const db = openDatabase();

const existing = db.prepare('SELECT id FROM clinics LIMIT 1').get();
if (existing) {
  console.log('Database already has clinics — skipping seed. Delete the DB or run "npm run db:reset" first to re-seed.');
  process.exit(0);
}

const now = nowIso();
const insert = (table, cols) => db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);

const hash = await hashPassword('test1234');

const tx = db.transaction(() => {
  // ── clinic + user ────────────────────────────────────────────────────
  const userId = uuid();
  const clinicId = uuid();

  insert('app_users', ['id', 'email', 'password_hash', 'owner_name', 'phone', 'is_active', 'created_at'])
    .run(userId, 'test@sana.dz', hash, 'Dr. Amira Benali', '0555 12 34 56', 1, now);

  insert('clinics', ['id', 'user_id', 'name', 'phone', 'address', 'business_hours_open', 'business_hours_close',
    'instagram_handle', 'facebook_page', 'is_active', 'created_at', 'owner_name', 'plan', 'currency', 'slot_buffer_minutes'])
    .run(clinicId, userId, CLINIC.name, CLINIC.phone, CLINIC.address, CLINIC.businessHoursOpen, CLINIC.businessHoursClose,
      CLINIC.instagram, CLINIC.facebook, 1, now, 'Dr. Amira Benali', 'premium', CLINIC.currency, CLINIC.slotBufferMinutes);

  console.log(`  Clinic: ${CLINIC.name} (id: ${clinicId})`);

  // ── doctors ──────────────────────────────────────────────────────────
  const doctorRows = DOCTORS.map((d) => {
    const id = uuid();
    insert('doctors', ['id', 'clinic_id', 'name', 'specialty', 'phone', 'is_active', 'color', 'working_hours'])
      .run(id, clinicId, d.name, d.specialty, `0555 ${randInt(10,99)} ${randInt(10,99)} ${randInt(10,99)}`, 1, d.color, jsonStringify(d.workingHours));
    return { id, ...d };
  });
  console.log(`  Doctors: ${doctorRows.length}`);

  // ── services ─────────────────────────────────────────────────────────
  const serviceRows = SERVICES.map((s) => {
    const id = uuid();
    insert('services', ['id', 'clinic_id', 'name', 'price', 'duration'])
      .run(id, clinicId, s.name, toCents(s.price), s.duration);
    return { id, ...s };
  });
  console.log(`  Services: ${serviceRows.length}`);

  // ── patients ─────────────────────────────────────────────────────────
  const patientRows = [];
  for (let i = 0; i < 35; i++) {
    const id = uuid();
    const isMale = Math.random() > 0.5;
    const firstName = isMale ? pick(FIRST_NAMES_M) : pick(FIRST_NAMES_F);
    const lastName = pick(LAST_NAMES);
    const name = `${firstName} ${lastName}`;
    const phone = `0${pick(['5', '6', '7'])}${randInt(10,99)} ${randInt(10,99)} ${randInt(10,99)}`;
    const note = Math.random() < 0.4 ? pick(PATIENT_NOTES) : null;

    insert('patients', ['id', 'clinic_id', 'name', 'phone_number', 'created_at', 'notes', 'name_search'])
      .run(id, clinicId, name, phone, isoStr(-randInt(1, 90), randInt(8, 17)), note, foldForSearch(name));
    patientRows.push({ id, name });
  }
  console.log(`  Patients: ${patientRows.length}`);

  // ── appointments ─────────────────────────────────────────────────────
  const appointmentRows = [];
  const timeSlots = [8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 14, 14.5, 15, 15.5, 16, 16.5, 17];

  // Past appointments (last 21 days) — mix of Completed / Cancelled / Booked
  for (let day = -21; day < 0; day++) {
    const numAppts = randInt(2, 5);
    for (let j = 0; j < numAppts; j++) {
      const slot = pick(timeSlots);
      const hour = Math.floor(slot);
      const min = (slot % 1) * 60;
      const doc = pick(doctorRows);
      const patient = pick(patientRows);
      const svc = pick(serviceRows);
      const r = Math.random();
      const status = r < 0.8 ? 'Completed' : r < 0.92 ? 'Cancelled' : 'Booked';
      const priceCents = toCents(svc.price);
      const paidCents = status === 'Completed' ? (Math.random() < 0.85 ? priceCents : Math.round(priceCents * 0.5)) : 0;

      const id = uuid();
      insert('appointments', ['id', 'clinic_id', 'doctor_id', 'patient_id', 'appointment_date', 'appointment_time',
        'status', 'service_requested', 'price', 'amount_paid', 'created_at', 'completed_at', 'canceled_at'])
        .run(id, clinicId, doc.id, patient.id, dateStr(day), timeStr(hour, min),
          status, svc.name, priceCents, paidCents, isoStr(day - randInt(0, 3), randInt(8, 17)),
          status === 'Completed' ? isoStr(day, hour + 1) : null,
          status === 'Cancelled' ? isoStr(day, randInt(8, 12)) : null);
      appointmentRows.push({ id, patientId: patient.id, status, priceCents, paidCents });
    }
  }

  // Today + this week — mostly Booked
  for (let day = 0; day <= 7; day++) {
    const numAppts = randInt(3, 6);
    for (let j = 0; j < numAppts; j++) {
      const slot = pick(timeSlots);
      const hour = Math.floor(slot);
      const min = (slot % 1) * 60;
      const doc = pick(doctorRows);
      const patient = pick(patientRows);
      const svc = pick(serviceRows);
      const priceCents = toCents(svc.price);

      const id = uuid();
      insert('appointments', ['id', 'clinic_id', 'doctor_id', 'patient_id', 'appointment_date', 'appointment_time',
        'status', 'service_requested', 'price', 'amount_paid', 'created_at'])
        .run(id, clinicId, doc.id, patient.id, dateStr(day), timeStr(hour, min),
          'Booked', svc.name, priceCents, 0, isoStr(-randInt(0, 5), randInt(8, 17)));
      appointmentRows.push({ id, patientId: patient.id, status: 'Booked', priceCents, paidCents: 0 });
    }
  }

  // Future appointments (next 2 weeks)
  for (let day = 8; day <= 21; day++) {
    const numAppts = randInt(1, 4);
    for (let j = 0; j < numAppts; j++) {
      const slot = pick(timeSlots);
      const hour = Math.floor(slot);
      const min = (slot % 1) * 60;
      const doc = pick(doctorRows);
      const patient = pick(patientRows);
      const svc = pick(serviceRows);
      const priceCents = toCents(svc.price);

      const id = uuid();
      insert('appointments', ['id', 'clinic_id', 'doctor_id', 'patient_id', 'appointment_date', 'appointment_time',
        'status', 'service_requested', 'price', 'amount_paid', 'created_at'])
        .run(id, clinicId, doc.id, patient.id, dateStr(day), timeStr(hour, min),
          'Booked', svc.name, priceCents, 0, isoStr(-randInt(0, 2), randInt(8, 17)));
      appointmentRows.push({ id, patientId: patient.id, status: 'Booked', priceCents, paidCents: 0 });
    }
  }
  console.log(`  Appointments: ${appointmentRows.length}`);

  // ── payments (for completed appointments) ────────────────────────────
  const paymentRows = [];
  const methods = ['cash', 'card', 'transfer'];
  for (const appt of appointmentRows) {
    if (appt.status !== 'Completed' || appt.paidCents === 0) continue;
    const id = uuid();
    insert('payments', ['id', 'clinic_id', 'patient_id', 'owner_type', 'owner_id', 'appointment_id',
      'amount', 'method', 'note', 'paid_at', 'created_at'])
      .run(id, clinicId, appt.patientId, 'appointment', appt.id, appt.id,
        appt.paidCents, pick(methods), '', isoStr(-randInt(1, 20), randInt(10, 17)), now);
    paymentRows.push({ id });
  }
  console.log(`  Payments: ${paymentRows.length}`);

  // ── treatment plans ──────────────────────────────────────────────────
  const planRows = [];
  const planStatuses = ['In Progress', 'Completed', 'In Progress', 'In Progress'];
  for (let i = 0; i < 8; i++) {
    const patient = pick(patientRows);
    const doc = pick(doctorRows);
    const diag = pick(DIAGNOSES);
    const planId = uuid();
    const status = planStatuses[i % planStatuses.length];

    insert('treatment_plans', ['id', 'patient_id', 'clinic_id', 'doctor_id', 'diagnosis', 'procedures', 'status', 'notes', 'created_at', 'status_time', 'updated_at'])
      .run(planId, patient.id, clinicId, doc.id, diag, diag, status,
        `Plan de traitement pour ${patient.name}`,
        isoStr(-randInt(5, 30), randInt(9, 16)),
        isoStr(-randInt(0, 10), randInt(9, 16)), now);

    insert('treatment_plan_status_history', ['id', 'plan_id', 'from_status', 'to_status', 'changed_by', 'changed_at', 'note'])
      .run(uuid(), planId, null, 'In Progress', doc.name, isoStr(-randInt(5, 30), randInt(9, 16)), 'Plan créé');

    if (status === 'Completed') {
      insert('treatment_plan_status_history', ['id', 'plan_id', 'from_status', 'to_status', 'changed_by', 'changed_at', 'note'])
        .run(uuid(), planId, 'In Progress', 'Completed', doc.name, isoStr(-randInt(1, 5), randInt(9, 16)), 'Traitement terminé');
    }

    // Plan items (2-4 per plan)
    const numItems = randInt(2, 4);
    const usedServices = [];
    for (let j = 0; j < numItems; j++) {
      let svc;
      do { svc = pick(serviceRows); } while (usedServices.includes(svc.name));
      usedServices.push(svc.name);

      const itemPrice = toCents(svc.price);
      insert('treatment_plan_items', ['id', 'plan_id', 'description', 'quantity', 'unit_price', 'discount_pct', 'subtotal', 'sort_order', 'created_at'])
        .run(uuid(), planId, svc.name, 1, itemPrice, 0, itemPrice, j, now);
    }

    // Payments against plans (some partial)
    if (Math.random() < 0.6) {
      const totalCents = usedServices.reduce((sum, svcName) => {
        const svc = serviceRows.find((s) => s.name === svcName);
        return sum + toCents(svc.price);
      }, 0);
      const paidCents = Math.random() < 0.5 ? totalCents : Math.round(totalCents * 0.4);
      insert('payments', ['id', 'clinic_id', 'patient_id', 'owner_type', 'owner_id',
        'amount', 'method', 'note', 'paid_at', 'created_at'])
        .run(uuid(), clinicId, patient.id, 'treatment_plan', planId,
          paidCents, pick(methods), 'Acompte', isoStr(-randInt(1, 10), randInt(10, 17)), now);
    }

    planRows.push(planId);
  }
  console.log(`  Treatment plans: ${planRows.length}`);

  // ── patient notes ────────────────────────────────────────────────────
  let noteCount = 0;
  for (const patient of patientRows) {
    if (Math.random() > 0.4) continue;
    const numNotes = randInt(1, 3);
    for (let i = 0; i < numNotes; i++) {
      insert('patient_notes', ['id', 'patient_id', 'clinic_id', 'doctor_id', 'note_text', 'created_at'])
        .run(uuid(), patient.id, clinicId, pick(doctorRows).id, pick(PATIENT_NOTES), isoStr(-randInt(1, 60), randInt(8, 17)));
      noteCount++;
    }
  }
  console.log(`  Patient notes: ${noteCount}`);

  // ── inventory items ──────────────────────────────────────────────────
  const inventoryData = [
    { name: 'Gants en latex (boîte)',    category: 'Consommables', unit: 'box', qty: 50, threshold: 10, cost: 800,  supplier: 'MedSupply DZ' },
    { name: 'Masques chirurgicaux',       category: 'Consommables', unit: 'box', qty: 30, threshold: 5,  cost: 600,  supplier: 'MedSupply DZ' },
    { name: 'Aiguilles seringues 5ml',    category: 'Consommables', unit: 'box', qty: 20, threshold: 5,  cost: 1200, supplier: 'DentalTrade' },
    { name: 'Amalgame dentaire',          category: 'Matériaux',    unit: 'unit', qty: 15, threshold: 3, cost: 3500, supplier: 'DentalTrade' },
    { name: 'Résine composite',           category: 'Matériaux',    unit: 'unit', qty: 12, threshold: 3, cost: 5000, supplier: 'DentalTrade' },
    { name: 'Anesthésique local (lidocaïne)', category: 'Médicaments', unit: 'unit', qty: 25, threshold: 5, cost: 400, supplier: 'PharmDZ' },
    { name: 'Huile fluorée',              category: 'Prévention',   unit: 'unit', qty: 8,  threshold: 2, cost: 2000, supplier: 'DentalTrade' },
    { name: 'Plâtre d\'empreinte',        category: 'Matériaux',    unit: 'bag', qty: 10, threshold: 3, cost: 1500, supplier: 'DentalTrade' },
    { name: 'Bandelettes prophylactiques', category: 'Prévention',  unit: 'box', qty: 5,  threshold: 2, cost: 1000, supplier: 'MedSupply DZ' },
    { name: 'Couronnes provisoires',      category: 'Prothèses',    unit: 'unit', qty: 6,  threshold: 2, cost: 2500, supplier: 'DentalTrade' },
  ];

  let invCount = 0;
  for (const item of inventoryData) {
    const itemId = uuid();
    insert('inventory_items', ['id', 'clinic_id', 'name', 'category', 'unit', 'quantity_on_hand', 'reorder_threshold', 'unit_cost', 'supplier', 'created_at', 'updated_at'])
      .run(itemId, clinicId, item.name, item.category, item.unit, 0, item.threshold, item.cost, item.supplier, now, now);

    // Restock transaction
    insert('inventory_transactions', ['id', 'clinic_id', 'item_id', 'change_type', 'quantity_change', 'note', 'created_at'])
      .run(uuid(), clinicId, itemId, 'restock', item.qty, 'Stock initial', isoStr(-randInt(1, 30), randInt(8, 16)));
    invCount++;

    // Some usage transactions for realism
    if (Math.random() < 0.5) {
      const usageQty = -(randInt(1, Math.min(5, Math.floor(item.qty * 0.3))));
      insert('inventory_transactions', ['id', 'clinic_id', 'item_id', 'change_type', 'quantity_change', 'note', 'created_at'])
        .run(uuid(), clinicId, itemId, 'usage', usageQty, 'Utilisation clinique', isoStr(-randInt(0, 10), randInt(8, 16)));
      invCount++;
    }
  }
  console.log(`  Inventory items: ${inventoryData.length}, transactions: ${invCount}`);
});

console.log('\nSeeding database...');
tx();
console.log('\n✓ Database seeded successfully!');
console.log('  Login: test@sana.dz / test1234');
console.log('  5 doctors, 12 services, 35 patients, ~120+ appointments, payments, plans, inventory');
db.close();
