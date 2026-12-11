import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en/translation.json';
import ar from './locales/ar/translation.json';
import fr from './locales/fr/translation.json';

const LOCALE_KEY = 'sana-locale';

let savedLocale;
try {
  savedLocale = localStorage.getItem(LOCALE_KEY);
  if (savedLocale !== 'en' && savedLocale !== 'ar' && savedLocale !== 'fr') {
    const browserLang = (navigator.language || (navigator.languages && navigator.languages[0]) || '').toLowerCase().slice(0, 2);
    savedLocale = browserLang === 'fr' ? 'fr' : browserLang === 'ar' ? 'ar' : 'en';
  }
} catch { savedLocale = 'en'; }

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar }, fr: { translation: fr } },
  lng: savedLocale,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

i18n.on('languageChanged', (lng) => {
  if (lng === 'en' || lng === 'ar' || lng === 'fr') {
    try { localStorage.setItem(LOCALE_KEY, lng); } catch {}
  }
  const dir = lng === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.setAttribute('dir', dir);
  document.documentElement.setAttribute('lang', lng);
  document.documentElement.classList.toggle('rtl', dir === 'rtl');
});

// Apply initial dir
const initDir = savedLocale === 'ar' ? 'rtl' : 'ltr';
document.documentElement.setAttribute('dir', initDir);
document.documentElement.setAttribute('lang', savedLocale);
document.documentElement.classList.toggle('rtl', initDir === 'rtl');

export default i18n;
