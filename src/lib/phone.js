// Algerian mobile number normalisation, shared by the app and the verifier.
//
// Accepts 05/06/07XXXXXXXX, 5/6/7XXXXXXXX, +213XXXXXXXXX, 00213XXXXXXXXX and
// 213XXXXXXXXX. Returns the canonical 213XXXXXXXXX form, or null when invalid.

export function normalizeAlgerianPhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (!digits) return null;

  if (digits.length === 14 && digits.startsWith('00213')) return digits.slice(2);
  if (digits.length === 12 && digits.startsWith('213')) return digits;
  if (digits.length === 10 && digits.startsWith('0') && /^0[567]/.test(digits)) {
    return `213${digits.slice(1)}`;
  }
  if (digits.length === 9 && /^[567]/.test(digits)) return `213${digits}`;
  return null;
}
