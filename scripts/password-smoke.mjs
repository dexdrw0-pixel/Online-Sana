// Offline checks for password validation, phone-derived auth email and safe
// error mapping. No network, no database, no credentials.

import assert from 'node:assert/strict';
import {
  MIN_PASSWORD_LENGTH,
  normalizeAlgerianPhone,
  phoneAccountEmail,
  passwordErrorKey,
  validatePasswordChange,
} from '../src/lib/password.js';

let passed = 0;
function check(name, run) {
  run();
  passed += 1;
  console.log(`PASS  ${name}`);
}

check('minimum password length is 8', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
});

check('phone normaliser accepts local, international and spaced forms', () => {
  assert.equal(normalizeAlgerianPhone('0555123456'), '213555123456');
  assert.equal(normalizeAlgerianPhone('+213 555 12 34 56'), '213555123456');
  assert.equal(normalizeAlgerianPhone('00213555123456'), '213555123456');
  assert.equal(normalizeAlgerianPhone('555123456'), '213555123456');
});

check('password auth email is derived from the normalised phone', () => {
  assert.equal(phoneAccountEmail('0555123456'), '213555123456@phone.sana.app');
  assert.equal(phoneAccountEmail('213555123456'), '213555123456@phone.sana.app');
  assert.equal(phoneAccountEmail('0455123456'), null);
  assert.equal(phoneAccountEmail(''), null);
});

check('validation requires every field', () => {
  assert.equal(validatePasswordChange({ currentPassword: '', newPassword: 'newpassword1', confirmPassword: 'newpassword1' }).code, 'currentRequired');
  assert.equal(validatePasswordChange({ currentPassword: 'oldpassword1', newPassword: '', confirmPassword: '' }).code, 'newRequired');
  assert.equal(validatePasswordChange({ currentPassword: 'oldpassword1', newPassword: 'newpassword1', confirmPassword: '' }).code, 'confirmRequired');
});

check('validation rejects short, identical and mismatched passwords', () => {
  assert.equal(validatePasswordChange({ currentPassword: 'oldpassword1', newPassword: 'short', confirmPassword: 'short' }).code, 'tooShort');
  assert.equal(validatePasswordChange({ currentPassword: 'samepassword', newPassword: 'samepassword', confirmPassword: 'samepassword' }).code, 'sameAsCurrent');
  assert.equal(validatePasswordChange({ currentPassword: 'oldpassword1', newPassword: 'newpassword1', confirmPassword: 'newpassword2' }).code, 'mismatch');
});

check('validation accepts a distinct confirmed password of 8+ characters', () => {
  assert.deepEqual(
    validatePasswordChange({ currentPassword: 'oldpassword1', newPassword: 'newpassword1', confirmPassword: 'newpassword1' }),
    { valid: true, code: null }
  );
});

check('raw Supabase messages map to fixed keys', () => {
  const cases = [
    [{ message: 'Invalid login credentials' }, 'invalidCurrent'],
    [{ message: 'Weak password: too short' }, 'weak'],
    [{ message: 'For security purposes, please wait' }, 'rateLimited'],
    [{ name: 'TypeError', message: 'Failed to fetch' }, 'network'],
    [{ message: 'Database error: relation foo does not exist and secret details' }, 'generic'],
    [null, 'generic'],
  ];
  for (const [error, expected] of cases) {
    assert.equal(passwordErrorKey(error), expected);
  }
});

check('error mapping never returns raw message text', () => {
  const raw = 'Invalid login credentials for 213555123456@phone.sana.app';
  const key = passwordErrorKey({ message: raw });
  assert.equal(key, 'invalidCurrent');
  assert.ok(!key.includes(raw));
});

check('explicit failure codes survive mapping', () => {
  assert.equal(passwordErrorKey({ passwordErrorKey: 'sameAsCurrent' }), 'sameAsCurrent');
});

console.log(`\n== Result: ${passed} checks passed, 0 failed ==`);
