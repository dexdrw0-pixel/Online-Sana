import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { en } from '../translations/en';
import { ar } from '../translations/ar';
import { fr } from '../translations/fr';

const LOCALE_KEY = 'sana-locale';
const LOCALE_DIR = { en: 'ltr', ar: 'rtl', fr: 'ltr' };

const translations = { en, ar, fr };

function getInitialLocale() {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    if (saved === 'en' || saved === 'ar' || saved === 'fr') return saved;
  } catch {}
  return 'en';
}

function flatKeys(obj, prefix = '') {
  let result = {};
  for (const [key, val] of Object.entries(obj)) {
    const k = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object') {
      Object.assign(result, flatKeys(val, k));
    } else {
      result[k] = val;
    }
  }
  return result;
}

const flatCache = {};

function getFlat(locale) {
  if (!flatCache[locale]) {
    flatCache[locale] = flatKeys(translations[locale] || translations.en);
  }
  return flatCache[locale];
}

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const [locale, setLocaleState] = useState(getInitialLocale);
  const appliedRef = useRef(false);

  const apply = useCallback((loc) => {
    const dir = LOCALE_DIR[loc] || 'ltr';
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', loc);
    if (dir === 'rtl') {
      document.documentElement.classList.add('rtl');
    } else {
      document.documentElement.classList.remove('rtl');
    }
  }, []);

  useEffect(() => {
    if (!appliedRef.current) {
      apply(locale);
      appliedRef.current = true;
    }
  }, [locale, apply]);

  const setLocale = useCallback((loc) => {
    if (loc === locale || !translations[loc]) return;
    setLocaleState(loc);
    apply(loc);
    try { localStorage.setItem(LOCALE_KEY, loc); } catch {}
  }, [locale, apply]);

  const t = useCallback((key, fallback) => {
    const flat = getFlat(locale);
    if (flat[key] !== undefined) return flat[key];
    const enFlat = getFlat('en');
    return enFlat[key] !== undefined ? enFlat[key] : (fallback || key);
  }, [locale]);

  return (
    <LanguageContext.Provider value={{ locale, setLocale, t, dir: LOCALE_DIR[locale] }}>
      {children}
    </LanguageContext.Provider>
  );
}

export const useLanguage = () => {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used within LanguageProvider');
  return ctx;
};
