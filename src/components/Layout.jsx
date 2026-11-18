import { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { fetchDoctors } from '../data/doctorsData';
import { fetchServices } from '../data/servicesData';
import { Toaster, toast } from 'react-hot-toast';
import TopBar from './TopBar';
import ConnectionBanner from './ConnectionBanner';
import { pageTransition, spring, useReducedMotion } from '../lib/motion';
import {
  LayoutDashboard, Calendar, CalendarClock, Users, BarChart3, Stethoscope,
  Briefcase, Globe, Sun, Moon, Settings, LogOut, ChevronLeft, Check, Package
} from 'lucide-react';

const SETTINGS_PREFIX = 'sana-clinic-settings';

const navItems = [
  { to: '/dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/calendar', labelKey: 'nav.calendar', icon: Calendar },
  { to: '/appointments', labelKey: 'nav.appointments', icon: CalendarClock },
  { to: '/patients', labelKey: 'nav.patients', icon: Users },
  { to: '/analytics', labelKey: 'nav.analytics', icon: BarChart3 },
  { to: '/doctors', labelKey: 'nav.doctors', icon: Stethoscope },
  { to: '/services', labelKey: 'nav.services', icon: Briefcase },
  { to: '/inventory', labelKey: 'nav.inventory', icon: Package },
];

function loadClinicSettings(slug) {
  if (!slug) return null;
  try {
    const raw = localStorage.getItem(`${SETTINGS_PREFIX}-${slug}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

const ICON_PROPS = { size: 20, strokeWidth: 1.75, className: 'shrink-0' };

export default function Layout({ children }) {
  const { t, i18n } = useTranslation();
  const { logout, clinic, clinicId, profile } = useAuth();
  const { isDark, toggle: toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('sana-sidebar-collapsed') === 'true'; } catch { return false; }
  });
  const toggleCollapsed = () => {
    setCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem('sana-sidebar-collapsed', next); } catch {}
      return next;
    });
  };
  const reduced = useReducedMotion();

  // Warn once per session when the subscription is about to end. Reuses the
  // existing react-hot-toast setup; no new UI pattern.
  useEffect(() => {
    if (!profile?.subscription_expires_at) return;
    const msLeft = new Date(profile.subscription_expires_at).getTime() - Date.now();
    if (!Number.isFinite(msLeft) || msLeft <= 0) return;
    const daysLeft = Math.ceil(msLeft / 86400000);
    if (daysLeft > 7) return;

    const key = `sana-expiry-warned-${profile.subscription_expires_at}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch {
      // Storage can be unavailable; the toast is only a reminder.
    }
    toast(t('auth.expiryWarning', { days: daysLeft }), { duration: 6000 });
  }, [profile?.subscription_expires_at, t]);

  const [langOpen, setLangOpen] = useState(false);
  const langRef = useRef(null);

  const LANGUAGES = [
    { code: 'en', label: 'English' },
    { code: 'fr', label: 'Français' },
    { code: 'ar', label: 'العربية' },
  ];
  const currentLang = LANGUAGES.find(l => l.code === i18n.language) || LANGUAGES[0];

  useEffect(() => {
    if (!langOpen) return;
    const handler = (e) => {
      if (langRef.current && !langRef.current.contains(e.target)) setLangOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [langOpen]);

  const [savedSettings, setSavedSettings] = useState(() => loadClinicSettings(clinicId));

  useEffect(() => {
    setSavedSettings(loadClinicSettings(clinicId));
  }, [clinicId]);

  useEffect(() => {
    if (clinicId) {
      fetchDoctors();
      fetchServices();
    }
  }, [clinicId]);

  const displayName =
    savedSettings?.clinicName || clinic?.name || 'Clinic';
  const displayLogo = savedSettings?.logoUrl;

  const handleLogout = async () => {
    // Signs the Supabase session out and clears the local account state.
    await logout();
    navigate('/login');
  };

  const isActive = (to) => location.pathname === to;

  const animProps = reduced ? {} : {
    ...pageTransition,
    initial: 'initial',
    animate: 'animate',
    exit: 'exit',
  };

  return (
    <div className="flex h-screen bg-[#F5F4F0] dark:bg-[#0F1420]">
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/30 z-40 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`fixed lg:static inset-y-0 left-0 z-50 flex flex-col shrink-0 bg-white dark:bg-[#0F1B2E] border-r border-gray-200 dark:border-gray-700/50 rtl:right-0 rtl:left-auto rtl:border-r-0 rtl:border-l transition-transform duration-300 ease-in-out w-64 ${
        collapsed ? 'lg:w-16' : 'lg:w-64'
      } ${
        sidebarOpen ? 'translate-x-0' : 'max-lg:-translate-x-full max-lg:rtl:translate-x-full'
      } lg:translate-x-0`}>
        <div className="p-5 border-b border-gray-100 dark:border-gray-700/30">
          <div className="flex items-center justify-center lg:justify-start gap-2.5">
            {displayLogo ? (
              <img src={displayLogo} alt="" className="w-8 h-8 rounded-lg object-cover shrink-0" />
            ) : (
              <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0" style={{ backgroundColor: 'var(--primary)' }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-5 h-5">
                  <circle cx="12" cy="12" r="2.5" />
                  <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)" opacity="0.4" />
                  <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-60 12 12)" opacity="0.4" />
                  <ellipse cx="12" cy="12" rx="10" ry="4" opacity="0.4" />
                </svg>
              </div>
            )}
            <div className={`${collapsed ? 'lg:hidden' : ''}`}>
              <h1 className="text-lg font-bold tracking-tight leading-tight text-[#1C1C1E] dark:text-gray-100">SANA</h1>
              <p className="text-[10px] text-gray-400 dark:text-gray-500 leading-tight">{t('layout.dashboardSubtitle')}</p>
            </div>
          </div>
        </div>

        <nav className="p-3 space-y-1">
          {navItems.map(item => {
            const active = isActive(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setSidebarOpen(false)}
                title={collapsed ? t(item.labelKey) : undefined}
                className={`relative flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'text-white'
                    : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#1A2235] hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                {active && (reduced ? (
                  <div className="absolute inset-0 rounded-xl" style={{ backgroundColor: 'var(--primary)' }} />
                ) : (
                  <motion.div
                    layoutId="active-pill"
                    className="absolute inset-0 rounded-xl"
                    style={{ backgroundColor: 'var(--primary)' }}
                    transition={spring}
                  />
                ))}
                <div className={`flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 relative z-10 w-full`}>
                  <Icon {...ICON_PROPS} />
                  <span className={`${collapsed ? 'lg:hidden' : ''} ${active ? 'font-semibold' : ''}`}>{t(item.labelKey)}</span>
                </div>
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto">
          <div className="border-t border-gray-100 dark:border-gray-700/30 mx-3 my-2" />

          <div className="mx-3 space-y-1">
            <div className="relative" ref={langRef}>
              <button
                onClick={() => setLangOpen(prev => !prev)}
                title={collapsed ? currentLang.label : undefined}
                className={`flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 px-4 py-2.5 w-full rounded-xl text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-[#1A2235] transition-colors cursor-pointer`}
              >
                <Globe {...ICON_PROPS} />
                <span className={`${collapsed ? 'lg:hidden' : ''}`}>{currentLang.label}</span>
              </button>
              {langOpen && (
                <div className={`absolute z-50 min-w-[160px] bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 overflow-hidden ${
                  collapsed
                    ? 'left-0 top-full mt-1 lg:left-full lg:top-0 lg:ml-2 rtl:lg:right-full rtl:lg:left-auto rtl:lg:mr-2 rtl:lg:ml-0'
                    : 'left-0 top-full mt-1'
                }`}>
                  {LANGUAGES.map(lang => (
                    <button
                      key={lang.code}
                      onClick={() => { i18n.changeLanguage(lang.code); setLangOpen(false); }}
                      className={`w-full flex items-center gap-3 px-3 py-2 text-sm transition-colors cursor-pointer ${
                        lang.code === i18n.language
                          ? 'text-[var(--primary)]'
                          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420]'
                      }`}
                    >
                      <span className="flex-1 text-left">{lang.label}</span>
                      {lang.code === i18n.language && (
                        <Check size={16} strokeWidth={2} className="shrink-0" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              onClick={toggleTheme}
              title={collapsed ? (isDark ? t('common.lightMode') : t('common.darkMode')) : undefined}
              className={`flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 px-4 py-2.5 w-full rounded-xl text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-[#1A2235] transition-colors cursor-pointer`}
            >
              {isDark ? <Sun {...ICON_PROPS} /> : <Moon {...ICON_PROPS} />}
              <span className={`${collapsed ? 'lg:hidden' : ''}`}>{isDark ? t('common.lightMode') : t('common.darkMode')}</span>
            </button>

            <Link
              to="/settings"
              onClick={() => setSidebarOpen(false)}
              title={collapsed ? t('nav.settings') : undefined}
              className={`relative flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                location.pathname === '/settings'
                  ? 'text-white'
                  : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#1A2235] hover:text-gray-700 dark:hover:text-gray-200'
              }`}
            >
              {location.pathname === '/settings' && (reduced ? (
                <div className="absolute inset-0 rounded-xl" style={{ backgroundColor: 'var(--primary)' }} />
              ) : (
                <motion.div
                  layoutId="active-pill"
                  className="absolute inset-0 rounded-xl"
                  style={{ backgroundColor: 'var(--primary)' }}
                  transition={spring}
                />
              ))}
              <div className={`flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 relative z-10 w-full`}>
                <Settings {...ICON_PROPS} />
                <span className={`${collapsed ? 'lg:hidden' : ''}`}>{t('nav.settings')}</span>
              </div>
            </Link>

            <button
              onClick={handleLogout}
              title={collapsed ? t('common.logout') : undefined}
              className={`flex items-center justify-center ${collapsed ? '' : 'lg:justify-start'} gap-3 px-4 py-2.5 w-full rounded-xl text-sm text-gray-500 dark:text-gray-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors cursor-pointer`}
            >
              <LogOut {...ICON_PROPS} />
              <span className={`${collapsed ? 'lg:hidden' : ''}`}>{t('common.logout')}</span>
            </button>
          </div>

          <div className="hidden lg:flex items-center justify-center py-3 mx-3">
            <button
              onClick={toggleCollapsed}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-200 dark:border-gray-700/30 text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-[#1A2235] hover:text-gray-600 dark:hover:text-gray-300 transition-colors cursor-pointer"
              title={collapsed ? t('common.expand') : t('common.collapse')}
            >
              <ChevronLeft size={16} strokeWidth={2} className={`transition-transform duration-300 ${collapsed ? 'rotate-180' : 'rtl:rotate-180'}`} />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <ConnectionBanner />
        <TopBar clinicName={displayName} onToggleSidebar={() => setSidebarOpen(true)} />
        <main className="flex-1 overflow-auto p-6">
          <AnimatePresence mode="wait">
            <motion.div key={location.pathname} {...animProps}>
              {children}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3000,
          style: { borderRadius: '12px', padding: '12px 16px', fontSize: '0.875rem' },
          success: { iconTheme: { primary: '#4CD964', secondary: '#fff' } },
          error: { iconTheme: { primary: '#E8604C', secondary: '#fff' } },
        }}
      />
    </div>
  );
}
