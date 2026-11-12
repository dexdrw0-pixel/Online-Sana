import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { KeyRound } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion } from '../lib/motion';
import {
  getDeviceFingerprint,
  sha256Hex,
  writeLicense,
  readLicense,
  isExpiredLocal,
  rpcActivateLicense,
  ensureLocalSession,
  licenseErrorMessage,
} from '../lib/license';

function SanaLogo({ className = '' }) {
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
        <radialGradient id="activateGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4CD964" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#4CD964" stopOpacity="0" />
        </radialGradient>
        <filter id="activateGlowFilter">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <circle cx="100" cy="100" r="80" fill="url(#activateGlow)" />
      <circle cx="100" cy="100" r="6" fill="#6BD879" filter="url(#activateGlowFilter)" />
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
          <p className="text-white/50 text-sm max-w-xs leading-relaxed">Enter your license key to activate Sana for this device.</p>
        </div>
      </div>
    </div>
  );
}

const REASON_MESSAGES = {
  expired: 'Your license has expired. Please enter a valid license key.',
  revoked: 'This license has been revoked. Please enter a valid license key.',
  disabled: 'This license has been disabled. Please contact support.',
};

export default function Activate() {
  const [licenseKey, setLicenseKey] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [healFailed, setHealFailed] = useState(false);
  const [healAttempt, setHealAttempt] = useState(0);
  const { isDark, toggle: toggleTheme } = useTheme();
  const { adoptSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const reduced = useReducedMotion();

  const existing = readLicense();
  const hasUsableLicense = existing && !isExpiredLocal(existing);

  // Already licensed: forward without asking for the key again. If the local
  // session is missing (expired token, fresh DB…), heal it silently from the
  // cached license first — otherwise the dashboard would load session-less.
  useEffect(() => {
    if (!hasUsableLicense) return;
    if (existing.clinic_setup_complete === true) {
      setHealFailed(false);
      ensureLocalSession()
        .then((session) => {
          if (session) adoptSession(session);
          navigate('/dashboard', { replace: true });
        })
        .catch((err) => {
          setHealFailed(true);
          setError(
            'Could not reach the local Sana service. ' +
              'Make sure it is running, then try again. ' +
              `(${err?.message || 'connection failed'})`
          );
        });
    } else {
      navigate('/setup', { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [healAttempt]);

  if (hasUsableLicense) {
    // A cached, unexpired license is not a reason to ask for the key again.
    // If the local session cannot be healed, offer a retry instead.
    return (
      <div className={`min-h-screen flex items-center justify-center ${isDark ? 'bg-[#0F1420]' : 'bg-gray-50'}`}>
        <div className="text-center space-y-3 px-6">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {healFailed ? (error || 'Could not reach the local Sana service.') : 'Reconnecting…'}
          </p>
          {healFailed && (
            <button
              type="button"
              onClick={() => { setError(''); setHealFailed(false); setHealAttempt((n) => n + 1); }}
              className="px-4 py-2 rounded-full text-sm font-semibold border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/5"
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const reasonMessage = REASON_MESSAGES[searchParams.get('reason')] || '';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const key = licenseKey.trim();
    if (!key) {
      setError('Please enter your license key.');
      return;
    }

    setSubmitting(true);
    try {
      const deviceFingerprint = getDeviceFingerprint();
      const keyHash = await sha256Hex(key);
      const result = await rpcActivateLicense({
        keyHash,
        deviceFingerprint,
      });

      if (result?.success) {
        // A successful activation whose expiry is already in the local past
        // means this PC's clock is wrong — not that the key is bad. Navigating
        // on would bounce straight back here (ClinicSetup re-checks local
        // expiry), trapping the user in a loop with no explanation.
        if (result.expires_at && new Date(result.expires_at).getTime() <= Date.now()) {
          setError(
            `The license server accepted this key, but this computer's date is set past the ` +
              `license expiry (${new Date(result.expires_at).toLocaleDateString()}). ` +
              'Correct the Windows date and time, then try again. No data was changed.'
          );
          return;
        }
        const current = readLicense();
        const sameLicense = current?.license_id === result.license_id;
        await writeLicense({
          license_id: result.license_id,
          expires_at: result.expires_at,
          plan: result.plan ?? null,
          // Re-activating the same key on the same machine keeps the existing
          // clinic setup. A different key starts setup from scratch.
          ...(sameLicense
            ? {}
            : {
                clinic_id: null,
                clinic_name: null,
                owner_name: null,
                clinic_setup_complete: false,
              }),
        });
        navigate('/setup', { replace: true });
      } else {
        setError(licenseErrorMessage(result?.error));
      }
    } catch (err) {
      // RPC-level failures arrive as { error: code } above. Anything thrown
      // here is a transport/server error: keep the cached license untouched.
      const message = typeof err?.message === 'string' ? err.message : '';
      const network =
        err?.name === 'TypeError' ||
        /failed to fetch|networkerror|network request failed|timeout|fetch/i.test(message);
      const code = !network && message && message.length < 64 ? message : null;
      setError(
        licenseErrorMessage(
          code,
          network
            ? 'Could not reach the license server. Your existing license was not changed. Please check your connection and try again.'
            : message || 'The license server could not complete the request. Your existing license was not changed. Please try again.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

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
          className="w-full max-w-md"
        >
          <div className="lg:hidden text-center mb-6">
            <div className="flex items-center justify-center gap-2">
              <SanaLogo className="w-7 h-7" />
              <span className="text-3xl font-bold text-[#0f1a2e] dark:text-gray-100">SANA</span>
            </div>
            <p className="text-gray-500 dark:text-gray-400 mt-1">Clinic Dashboard</p>
          </div>

          <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl p-8 md:p-10">
            <div className="hidden lg:flex items-center gap-2 mb-7">
              <SanaLogo className="w-7 h-7" />
              <span className="text-lg font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">SANA</span>
            </div>

            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                <KeyRound className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">Activate your license</h1>
                <p className="text-sm text-gray-500 dark:text-gray-400">Enter the license key provided for your clinic.</p>
              </div>
            </div>

            {existing?.license_id && isExpiredLocal(existing) && (
              <div className="mt-5 text-sm px-4 py-2.5 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40">
                The license stored on this device expired on{' '}
                {new Date(existing.expires_at).toLocaleDateString()}. If that date looks wrong,
                check the Windows date and time, then restart Sana.
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5 mt-6">
              <div>
                <label htmlFor="license-key" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  License key
                </label>
                <input
                  id="license-key"
                  type="text"
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  placeholder="SANA-6M-XXXX-XXXX-XXXX-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20 font-mono tracking-wide"
                  required
                />
              </div>

              <AnimatePresence mode="wait">
                {(error || reasonMessage) && (
                  <motion.p
                    key={error || reasonMessage}
                    initial={reduced ? undefined : { opacity: 0, x: -8 }}
                    animate={reduced ? undefined : { opacity: 1, x: 0 }}
                    exit={reduced ? undefined : { opacity: 0, x: 8 }}
                    transition={{ duration: 0.2 }}
                    className="text-sm px-4 py-2 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40 data-[error=true]:bg-red-50 data-[error=true]:text-red-500 data-[error=true]:border-transparent dark:data-[error=true]:bg-red-900/20 dark:data-[error=true]:text-red-400"
                    data-error={Boolean(error)}
                  >
                    {error || reasonMessage}
                  </motion.p>
                )}
              </AnimatePresence>

              <motion.button
                type="submit"
                disabled={submitting}
                whileTap={reduced ? undefined : { scale: 0.97 }}
                className="w-full py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer disabled:opacity-60 flex items-center justify-center gap-2"
                style={{
                  background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
                  boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
                }}
              >
                {submitting ? (
                  <>
                    <svg className="animate-spin w-4 h-4 text-white" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <span className="text-white">Activating…</span>
                  </>
                ) : (
                  <span className="text-white">Activate</span>
                )}
              </motion.button>

              {healFailed && (
                <button
                  type="button"
                  onClick={() => { setError(''); setHealAttempt((n) => n + 1); }}
                  className="w-full py-3 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-[#4CD964] transition-colors"
                >
                  Retry connection
                </button>
              )}
            </form>
          </div>

          <p className="mt-6 text-center text-xs text-gray-400 dark:text-gray-500">
            This license is tied to this device. Contact support if you need to move it.
          </p>
        </motion.div>
      </div>
    </div>
  );
}
