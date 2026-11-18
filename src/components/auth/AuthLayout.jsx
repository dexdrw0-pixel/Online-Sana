import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../context/ThemeContext';
import { useReducedMotion } from '../../lib/motion';

export function SanaLogo({ className = '' }) {
  return (
    <svg viewBox="0 0 200 200" className={className} aria-hidden="true">
      <circle cx="100" cy="100" r="5" fill="#6BD879" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.8" transform="rotate(0 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#6BD879" strokeWidth="1.5" opacity="0.8" transform="rotate(60 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="16" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.8" transform="rotate(120 100 100)" />
    </svg>
  );
}

function OrbitLogo() {
  return (
    <svg viewBox="0 0 200 200" className="w-full h-full">
      <defs>
        <radialGradient id="authGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4CD964" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#4CD964" stopOpacity="0" />
        </radialGradient>
        <filter id="authGlowFilter">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <circle cx="100" cy="100" r="80" fill="url(#authGlow)" />
      <circle cx="100" cy="100" r="6" fill="#6BD879" filter="url(#authGlowFilter)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.7" transform="rotate(0 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#6BD879" strokeWidth="1.5" opacity="0.7" transform="rotate(60 100 100)" />
      <ellipse cx="100" cy="100" rx="55" ry="18" fill="none" stroke="#4CD964" strokeWidth="1.5" opacity="0.7" transform="rotate(120 100 100)" />
      {[0, 60, 120].map((angle, i) => (
        <circle key={i} cx={100 + 55 * Math.cos((angle - 90) * Math.PI / 180)} cy={100 + 18 * Math.sin((angle - 90) * Math.PI / 180)} r="3" fill="#6BD879" opacity="0.9" />
      ))}
    </svg>
  );
}

function BrandPanel() {
  const { t } = useTranslation();
  return (
    <div className="hidden lg:flex flex-col items-center justify-center w-1/2 p-12 bg-[#0F1B2E] text-white relative overflow-hidden">
      <div className="absolute inset-0 pointer-events-none">
        <motion.div
          className="absolute top-1/4 left-1/4 w-[500px] h-[500px] rounded-full"
          style={{ background: 'rgba(15,139,139,0.1)', filter: 'blur(120px)', willChange: 'transform' }}
          animate={{ x: [0, 30, -20, 0], y: [0, -20, 30, 0] }}
          transition={{ duration: 25, repeat: Infinity, ease: 'easeInOut' }}
        />
        <motion.div
          className="absolute top-1/3 right-1/4 w-[400px] h-[400px] rounded-full"
          style={{ background: 'rgba(79,209,197,0.08)', filter: 'blur(100px)', willChange: 'transform' }}
          animate={{ x: [0, -25, 20, 0], y: [0, 25, -15, 0] }}
          transition={{ duration: 30, repeat: Infinity, ease: 'easeInOut' }}
        />
      </div>
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(15,139,139,0.08)_0%,transparent_70%)]" />
      <div className="relative z-10 flex flex-col items-center">
        <div className="w-64 h-64 md:w-72 md:h-72">
          <OrbitLogo />
        </div>
        <div className="mt-8 text-center">
          <div className="flex items-center justify-center gap-3 mb-3">
            <SanaLogo className="w-8 h-8" />
            <span className="text-3xl font-bold tracking-tight">SANA</span>
          </div>
          <p className="text-white/50 text-sm max-w-xs leading-relaxed">{t('auth.brandTagline')}</p>
        </div>
      </div>
    </div>
  );
}

// Shared shell for login/signup/account-status screens. It intentionally
// mirrors the previous activation screen (same colours, spacing, typography).
export default function AuthLayout({ children, footer = null, maxWidth = 'max-w-md' }) {
  const { isDark, toggle: toggleTheme } = useTheme();
  const { t } = useTranslation();
  const reduced = useReducedMotion();

  return (
    <div className={`min-h-screen flex ${isDark ? 'bg-[#0F1420]' : 'bg-gray-50'}`}>
      <BrandPanel />
      <div className="flex-1 flex items-center justify-center p-6 relative">
        <button
          onClick={toggleTheme}
          className="absolute top-4 right-4 p-2 rounded-xl text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-white/5 hover:text-gray-600 dark:hover:text-gray-300 transition-colors cursor-pointer"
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

        <motion.div
          initial={reduced ? undefined : { opacity: 0, y: 16 }}
          animate={reduced ? undefined : { opacity: 1, y: 0 }}
          transition={reduced ? undefined : { duration: 0.3, ease: 'easeOut' }}
          className={`w-full ${maxWidth}`}
        >
          <div className="lg:hidden text-center mb-6">
            <div className="flex items-center justify-center gap-2">
              <SanaLogo className="w-7 h-7" />
              <span className="text-3xl font-bold text-[#0f1a2e] dark:text-gray-100">SANA</span>
            </div>
            <p className="text-gray-500 dark:text-gray-400 mt-1">{t('auth.brandSubtitle')}</p>
          </div>

          <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl p-8 md:p-10">
            <div className="hidden lg:flex items-center gap-2 mb-7">
              <SanaLogo className="w-7 h-7" />
              <span className="text-lg font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">SANA</span>
            </div>
            {children}
          </div>

          {footer && <div className="mt-6 text-center">{footer}</div>}
        </motion.div>
      </div>
    </div>
  );
}
