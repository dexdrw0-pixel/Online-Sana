import { useState, useRef, useEffect, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { clearLicense } from '../lib/license';
import { clearToken } from '../lib/apiClient';
import { useTheme } from '../context/ThemeContext';
import { useClinicStats } from '../context/StatsContext';
import { useNotifications } from '../hooks/useNotifications';
import AppointmentModal from './AppointmentModal';
import { getPatientAvatar } from '../utils/patientAvatars';

const titles = (t) => ({
  '/dashboard': t('nav.dashboard'),
  '/calendar': t('nav.calendar'),
  '/appointments': t('nav.appointments'),
  '/patients': t('nav.patients'),
  '/analytics': t('nav.analytics'),
  '/doctors': t('nav.doctors'),
  '/services': t('nav.services'),
  '/inventory': t('nav.inventory'),
  '/settings': t('nav.settings'),
});

const SETTINGS_PREFIX = 'sana-clinic-settings';

function loadClinicSettings(slug) {
  if (!slug) return null;
  try {
    const raw = localStorage.getItem(`${SETTINGS_PREFIX}-${slug}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function timeAgo(date, t) {
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return t('topBar.justNow');
  if (mins < 60) return t('topBar.minAgo', { mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('topBar.hoursAgo', { hours });
  return t('topBar.daysAgo', { days: Math.floor(hours / 24) });
}

const dropdownAnim = {
  initial: { opacity: 0, scale: 0.95, y: -4 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.95, y: -4 },
};

export default function TopBar({ clinicName, onToggleSidebar }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { clinic, logout } = useAuth();
  const { isDark, toggle: toggleTheme } = useTheme();
  // Shares the single appointments dataset held by StatsProvider; no second
  // fetch and no second copy of the data.
  const { appointments } = useClinicStats();
  const [query, setQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [selectedAppt, setSelectedAppt] = useState(null);
  const { notifications, markAllRead } = useNotifications();
  const inputRef = useRef(null);
  const searchRef = useRef(null);
  const notifRef = useRef(null);
  const notifBtnRef = useRef(null);
  const profileRef = useRef(null);
  const profileBtnRef = useRef(null);

  const title = titles(t)[location.pathname] || t('nav.dashboard');
  const initial = clinicName?.charAt(0) || 'S';

  const savedSettings = loadClinicSettings(clinic?.slug);
  const displayLogo = savedSettings?.logoUrl;

  const results = query.trim()
    ? appointments.filter(a =>
        a.name?.toLowerCase().includes(query.toLowerCase())
      ).slice(0, 8)
    : [];

  const unreadCount = notifications.filter(n => !n.read).length;

  const closeAll = useCallback(() => {
    setShowSearch(false);
    setShowNotifications(false);
    setShowProfile(false);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if (
        showSearch && searchRef.current && !searchRef.current.contains(e.target) &&
        inputRef.current && !inputRef.current.contains(e.target)
      ) {
        setShowSearch(false);
      }
      if (
        showNotifications && notifRef.current && !notifRef.current.contains(e.target) &&
        notifBtnRef.current && !notifBtnRef.current.contains(e.target)
      ) {
        setShowNotifications(false);
      }
      if (
        showProfile && profileRef.current && !profileRef.current.contains(e.target) &&
        profileBtnRef.current && !profileBtnRef.current.contains(e.target)
      ) {
        setShowProfile(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSearch, showNotifications, showProfile]);

  const handleSelect = (appt) => {
    setSelectedAppt(appt);
    setQuery('');
    setShowSearch(false);
  };

  const handleLogout = () => {
    logout();
    clearToken();
    clearLicense();
    navigate('/activate');
  };

  return (
    <>
      <div className="flex items-center justify-between px-6 py-3 bg-white dark:bg-[#1A2235] border-b border-gray-100 dark:border-gray-700/50 shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={onToggleSidebar}
            className="lg:hidden p-2 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-[#0F1420] rounded-lg transition-colors cursor-pointer"
            aria-label="Open sidebar"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{title}</h1>
        </div>

        <div className="hidden sm:flex items-center flex-1 max-w-lg mx-8">
          <div className="relative w-full">
            <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              ref={inputRef}
              type="text"
              placeholder={t('topBar.searchPlaceholder')}
              value={query}
              onChange={e => { setQuery(e.target.value); setShowSearch(true); }}
              onFocus={() => { if (query) setShowSearch(true); }}
              className="w-full pl-9 pr-4 py-2.5 rounded-full bg-gray-100 dark:bg-[#0F1420] text-sm text-gray-600 dark:text-gray-300 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:ring-2 focus:ring-[#4CD964]/40 focus:bg-white dark:focus:bg-[#1A2235] transition-all"
            />

            {showSearch && (
              <div ref={searchRef} className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 max-h-80 overflow-y-auto z-40">
                {results.length === 0 && query.trim() ? (
                  <div className="px-4 py-6 text-center text-sm text-gray-400 dark:text-gray-500">{t('topBar.noResults')}</div>
                ) : (
                  results.map(appt => {
                    const avatar = getPatientAvatar(appt.name);
                    return (
                      <button
                        key={appt.appointment_id}
                        onClick={() => handleSelect(appt)}
                        className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-[#0F1420] text-left transition-colors cursor-pointer"
                      >
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                          style={{ backgroundColor: avatar.bg, color: avatar.text }}
                        >
                          {avatar.initials}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{appt.name}</p>
                          <p className="text-xs text-gray-400 dark:text-gray-500">{appt.phone_number} &middot; {appt.appointment_date}</p>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-700 dark:hover:text-gray-200 transition-colors cursor-pointer"
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark ? (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
              </svg>
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
              </svg>
            )}
          </button>

          <div className="relative">
            <button
              ref={notifBtnRef}
              onClick={() => { setShowNotifications(prev => !prev); setShowProfile(false); }}
              className="relative p-2 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-700 dark:hover:text-gray-200 transition-colors cursor-pointer"
              aria-label="Notifications"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
              </svg>
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#E8604C] text-[9px] font-bold text-white flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>
            <AnimatePresence>
              {showNotifications && (
                <motion.div
                  ref={notifRef}
                  {...dropdownAnim}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                  className="absolute top-full right-0 mt-2 w-80 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 z-50 overflow-hidden"
                >
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-700/30">
                    <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{t('topBar.notifications')}</span>
                    {unreadCount > 0 && (
                      <button onClick={markAllRead} className="text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer">
                        {t('topBar.markAllRead')}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto">
                    {notifications.map(n => (
                      <div key={n.id} className={`flex items-start gap-3 px-4 py-3 border-b border-gray-50 dark:border-gray-700/20 last:border-b-0 ${!n.read ? 'bg-[#4CD964]/5 dark:bg-[#6BD879]/5' : ''}`}>
                        <div className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${!n.read ? 'bg-[#4CD964] dark:bg-[#6BD879]' : 'bg-transparent'}`} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-100">{n.title}</p>
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{n.description}</p>
                          <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-1">{timeAgo(n.time, t)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative">
            <button
              ref={profileBtnRef}
              onClick={() => { setShowProfile(prev => !prev); setShowNotifications(false); }}
              className="flex items-center gap-3 pl-2 pr-1 py-1 rounded-xl hover:bg-gray-100 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
            >
              <div className="text-right hidden sm:block">
                <p className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">{clinicName || clinic?.name || 'Clinic'}</p>
                <p className="text-xs text-gray-400 dark:text-gray-500">{t('topBar.administrator')}</p>
              </div>
              <div className="w-9 h-9 rounded-full bg-[#2EA043] flex items-center justify-center text-white text-sm font-semibold shrink-0">
                {initial}
              </div>
            </button>
            <AnimatePresence>
              {showProfile && (
                <motion.div
                  ref={profileRef}
                  {...dropdownAnim}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                  className="absolute top-full right-0 mt-2 w-56 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 z-50 overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-700/30">
                    <div className="flex items-center gap-3">
                      {displayLogo ? (
                        <img src={displayLogo} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0" />
                      ) : (
                        <div className="w-9 h-9 rounded-lg bg-[#4CD964] flex items-center justify-center text-white shrink-0">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-5 h-5">
                            <circle cx="12" cy="12" r="2.5" />
                            <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)" opacity="0.4" />
                            <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-60 12 12)" opacity="0.4" />
                            <ellipse cx="12" cy="12" rx="10" ry="4" opacity="0.4" />
                          </svg>
                        </div>
                      )}
                      <div>
                        <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{clinicName || clinic?.name || 'Clinic'}</p>
                        <p className="text-[10px] text-gray-400 dark:text-gray-500">{t('topBar.administrator')}</p>
                      </div>
                    </div>
                  </div>
                  <div className="p-1 space-y-0.5">
                    <button
                      onClick={() => { closeAll(); navigate('/settings'); }}
                      className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-800 dark:hover:text-gray-200 transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      {t('topBar.settings')}
                    </button>
                    <button
                      onClick={handleLogout}
                      className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] hover:text-gray-800 dark:hover:text-gray-200 transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                      </svg>
                      {t('topBar.logout')}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {selectedAppt && (
        <AppointmentModal
          appointment={selectedAppt}
          onClose={() => setSelectedAppt(null)}
          onUpdate={() => { setSelectedAppt(null); }}
        />
      )}
    </>
  );
}
