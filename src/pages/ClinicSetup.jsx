import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Building2 } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion } from '../lib/motion';
import {
  getDeviceFingerprint,
  readLicense,
  writeLicense,
  clearLicense,
  isExpiredLocal,
  rpcLinkLicenseToClinic,
  establishLocalSession,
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

// NOTE: this file is ClinicSetup (route /setup). It is intentionally NOT
// named Setup.jsx — src/pages/Setup.jsx is the unrelated Electron
// server/client-mode first-run screen rendered by SetupGate in App.jsx.
export default function ClinicSetup() {
  const [clinicName, setClinicName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { isDark, toggle: toggleTheme } = useTheme();
  const { adoptSession } = useAuth();
  const navigate = useNavigate();
  const reduced = useReducedMotion();

  // Guard: no usable license -> activate first; already set up -> dashboard.
  const license = readLicense();
  if (!license || !license.license_id || isExpiredLocal(license)) {
    navigate('/activate', { replace: true });
    return null;
  }
  if (license.clinic_setup_complete === true) {
    navigate('/dashboard', { replace: true });
    return null;
  }

  const handleUseDifferentKey = () => {
    clearLicense();
    navigate('/activate', { replace: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const name = clinicName.trim();
    const owner = ownerName.trim();
    if (!name || !owner) {
      setError('Please enter both the clinic name and the owner\u2019s name.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await rpcLinkLicenseToClinic({
        licenseId: license.license_id,
        clinicName: name,
        ownerName: owner,
        deviceFingerprint: getDeviceFingerprint(),
      });

      if (!result?.success) {
        // The license may already be linked from an earlier half-finished
        // attempt (linked in the cloud, no local session yet). In that case
        // fall through to the local session step instead of stranding the user.
        let healed = false;
        try {
          const session = await establishLocalSession({
            licenseId: license.license_id,
            clinicName: name,
            ownerName: owner,
            plan: license.plan,
          });
          healed = !!session?.clinic;
          if (healed) {
            adoptSession(session);
            await writeLicense({
              clinic_name: name,
              owner_name: owner,
              clinic_setup_complete: true,
            });
            navigate('/dashboard', { replace: true });
            return;
          }
        } catch {
          // fall through to the link error below
        }
        if (!healed) setError(licenseErrorMessage(result?.error));
        return;
      }

      // Link succeeded: mirror the clinic locally (issues the bearer session
      // the dashboard needs) before entering. Without this step the dashboard
      // loads with no session and every data request fails.
      let session;
      try {
        session = await establishLocalSession({
          licenseId: license.license_id,
          clinicName: name,
          ownerName: owner,
          plan: result.plan ?? license.plan,
        });
      } catch (err) {
        setError(
          'Clinic linked, but the local service did not start a session. ' +
            'Make sure the Sana background service is running, then try again. ' +
            `(${err?.message || 'connection failed'})`
        );
        return;
      }
      adoptSession(session);
      await writeLicense({
        clinic_id: result.clinic_id,
        clinic_name: name,
        owner_name: owner,
        clinic_setup_complete: true,
      });
      // Seed the dashboard's existing display-name lookup so the sidebar /
      // top bar show the clinic name immediately.
      try {
        localStorage.setItem(
          `sana-clinic-settings-${session.clinic.id}`,
          JSON.stringify({ clinicName: name })
        );
      } catch {
        // ignore — display fallback still works via sana_license
      }
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err?.message || 'Could not save your clinic. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={`min-h-screen flex ${isDark ? 'bg-[#0F1420]' : 'bg-gray-50'}`}>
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
          <div className="text-center mb-6">
            <div className="flex items-center justify-center gap-2">
              <SanaLogo className="w-7 h-7" />
              <span className="text-3xl font-bold text-[#0f1a2e] dark:text-gray-100">SANA</span>
            </div>
            <p className="text-gray-500 dark:text-gray-400 mt-1">License activated — one last step</p>
          </div>

          <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl p-8 md:p-10">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                <Building2 className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">Set up your clinic</h1>
                <p className="text-sm text-gray-500 dark:text-gray-400">This is shown once — it links your license to your clinic.</p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-5 mt-6">
              <div>
                <label htmlFor="clinic-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  Clinic name
                </label>
                <input
                  id="clinic-name"
                  type="text"
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  placeholder="e.g. Clinique El Amel"
                  autoComplete="organization"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20"
                  required
                />
              </div>

              <div>
                <label htmlFor="owner-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  Clinic owner&apos;s name
                </label>
                <input
                  id="owner-name"
                  type="text"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="e.g. Dr. Amine Benali"
                  autoComplete="name"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20"
                  required
                />
              </div>

              <AnimatePresence mode="wait">
                {error && (
                  <motion.p
                    key="error-msg"
                    initial={reduced ? undefined : { opacity: 0, x: -8 }}
                    animate={reduced ? undefined : { opacity: 1, x: 0 }}
                    exit={reduced ? undefined : { opacity: 0, x: 8 }}
                    transition={{ duration: 0.2 }}
                    className="text-red-500 text-sm bg-red-50 dark:bg-red-900/20 dark:text-red-400 px-4 py-2 rounded-lg"
                  >
                    {error}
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
                    <span className="text-white">Saving…</span>
                  </>
                ) : (
                  <span className="text-white">Continue to dashboard</span>
                )}
              </motion.button>
            </form>
          </div>

          <div className="mt-6 text-center">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Wrong key?{' '}
              <button onClick={handleUseDifferentKey} className="text-[#4CD964] dark:text-[#6BD879] font-medium hover:underline cursor-pointer">
                Use a different license key
              </button>
            </p>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
