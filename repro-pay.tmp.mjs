// Repro: full Record Payment flow against dev server (port 4101).
import { spawn } from 'node:child_process';

const PORT = 4101;
const BASE = `http://127.0.0.1:${PORT}`;
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: 'D:/sana-dashboard-main',
  env: { ...process.env, API_PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d; });
child.stderr.on('data', (d) => { serverOut += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* retry */ }
    if (child.exitCode !== null) return false;
    await sleep(1000);
  }
  return false;
}

const results = [];
const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra}`);
const lid = '223e4567-e89b-12d3-a456-426614174001';

const ok = await waitHealth();
check('server boots', ok);
let token = null;
let apptId = null;
if (ok) {
  const j = (m, p, body, t) => fetch(`${BASE}${p}`, {
    method: m,
    headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

  let res = await j('POST', '/api/auth/license', {
    license_id: lid, clinic_name: 'Pay Test Clinic', owner_name: 'Pay Owner',
  });
  const sess = await res.json().catch(() => ({}));
  token = sess.token;
  check('license session', res.status === 200 && !!token, ` (${res.status})`);

  res = await j('POST', '/api/patients', { name: 'Pay Patient', phone: '5550001' }, token);
  const pat = await res.json().catch(() => ({}));
  check('create patient', res.status === 200 || res.status === 201, ` (${res.status} ${JSON.stringify(pat).slice(0, 120)})`);

  const pid = pat.id || pat.patient_id;
  res = await j('POST', '/api/appointments/book', {
    p_date: '2026-09-20', p_time: '10:00', p_patient_id: pid, p_service: 'Consult', p_price: 1000,
  }, token);
  const bk = await res.json().catch(() => ({}));
  apptId = bk.appointment_id;
  check('book appointment', !!apptId, ` (status ${res.status} ${JSON.stringify(bk).slice(0, 160)})`);

  if (apptId) {
    // Exactly what RecordPaymentModal sends:
    res = await j('POST', '/api/payments', {
      owner_type: 'appointment',
      owner_id: apptId,
      appointment_id: apptId,
      amount: 400,
      method: 'cash',
      note: 'repro',
      paid_at: new Date('2026-09-07T12:00:00').toISOString(),
    }, token);
    const pay = await res.json().catch(() => ({}));
    check('record payment', res.status === 201 && !!pay.id, ` (${res.status} ${JSON.stringify(pay).slice(0, 200)})`);

    res = await j('GET', `/api/payments?owner_type=appointment&owner_id=${apptId}`, null, token);
    const list = await res.json().catch(() => null);
    check('payment listed', res.status === 200 && Array.isArray(list) && list.length > 0, ` (${res.status})`);
  }
}

child.kill('SIGINT');
await sleep(2500);
if (child.exitCode === null) child.kill('SIGKILL');
console.log(results.join('\n'));
const fails = results.filter((r) => r.startsWith('FAIL'));
if (fails.length) {
  console.log('--- server output (tail) ---');
  console.log(serverOut.trim().split('\n').slice(-15).join('\n'));
}
console.log(fails.length === 0 ? 'PAY REPRO PASS' : 'PAY REPRO FAIL');
process.exit(fails.length === 0 ? 0 : 1);
