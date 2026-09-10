// Locale-aware money formatting. Locale follows the app language
// (localStorage `sana-locale`, same source i18n uses); currency comes from
// the clinic settings (default DZD). Falls back to en-US grouping.
export function formatCurrency(amount, decimals = 0, currency = 'DZD') {
  const num = Number(amount) || 0;
  const lang = (() => {
    try {
      return localStorage.getItem('sana-locale') || (typeof navigator !== 'undefined' ? navigator.language : 'en');
    } catch {
      return 'en';
    }
  })();
  const tag = String(lang).startsWith('ar') ? 'ar-DZ' : String(lang).startsWith('fr') ? 'fr-DZ' : 'en-DZ';
  try {
    return `${num.toLocaleString(tag, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${currency || 'DZD'}`;
  } catch {
    return `${num.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${currency || 'DZD'}`;
  }
}
