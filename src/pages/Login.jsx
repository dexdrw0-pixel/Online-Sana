import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogIn, MailQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AuthLayout from '../components/auth/AuthLayout';
import MethodToggle from '../components/auth/MethodToggle';
import { useAuth } from '../context/AuthContext';
import {
  signInAccount,
  requestPasswordReset,
  authErrorTranslationKey,
} from '../lib/account';

const inputClass =
  'w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20';

const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5';

const errorClass =
  'text-sm px-4 py-2 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40';

export default function Login() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refreshAccount } = useAuth();

  const [method, setMethod] = useState('email');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [view, setView] = useState('login'); // login | reset
  const [resetEmail, setResetEmail] = useState('');
  const [resetSent, setResetSent] = useState(false);

  const goForStatus = (status) => {
    if (status === 'active') navigate('/calendar', { replace: true });
    else if (status === 'suspended') navigate('/suspended', { replace: true });
    else if (status === 'expired') navigate('/expired', { replace: true });
    else if (status === 'pending') navigate('/pending', { replace: true });
    else navigate('/login', { replace: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!identifier.trim() || !password) {
      setError(t('auth.credentialsRequired'));
      return;
    }

    setSubmitting(true);
    try {
      await signInAccount({
        method,
        email: identifier,
        phone: identifier,
        password,
      });
      const status = await refreshAccount();
      goForStatus(status);
    } catch (err) {
      const key = authErrorTranslationKey(err?.message, { method });
      setError(key ? t(key) : err?.message || t('auth.genericError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setError('');
    if (!resetEmail.trim()) {
      setError(t('auth.emailRequired'));
      return;
    }
    setSubmitting(true);
    try {
      await requestPasswordReset(resetEmail);
      setResetSent(true);
    } catch (err) {
      const key = authErrorTranslationKey(err?.message);
      setError(key ? t(key) : err?.message || t('auth.genericError'));
    } finally {
      setSubmitting(false);
    }
  };

  if (view === 'reset') {
    return (
      <AuthLayout
        footer={
          <button
            type="button"
            onClick={() => { setView('login'); setResetSent(false); setError(''); }}
            className="text-sm text-[#4CD964] dark:text-[#6BD879] font-medium hover:underline cursor-pointer"
          >
            {t('auth.backToSignIn')}
          </button>
        }
      >
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <MailQuestion className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
              {t('auth.resetTitle')}
            </h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('auth.resetSubtitle')}</p>
          </div>
        </div>

        {method === 'phone' ? (
          <p className="mt-6 text-sm text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-[#0F1420] border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3">
            {t('auth.phoneReset')}
          </p>
        ) : resetSent ? (
          <p className="mt-6 text-sm text-[#16a34a] dark:text-[#6BD879] bg-[#4CD964]/10 dark:bg-[#6BD879]/10 border border-[#4CD964]/30 rounded-xl px-4 py-3">
            {t('auth.resetSent')}
          </p>
        ) : (
          <form onSubmit={handleReset} className="space-y-5 mt-6">
            <div>
              <label htmlFor="reset-email" className={labelClass}>{t('auth.email')}</label>
              <input
                id="reset-email"
                type="email"
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
                placeholder={t('auth.emailPlaceholder')}
                autoComplete="email"
                className={inputClass}
                required
              />
            </div>
            {error && <p className={errorClass}>{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer disabled:opacity-60 text-white"
              style={{
                background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
                boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
              }}
            >
              {submitting ? t('auth.sending') : t('auth.sendReset')}
            </button>
          </form>
        )}
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      footer={
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('auth.noAccount')}{' '}
          <Link
            to="/signup"
            className="text-[#4CD964] dark:text-[#6BD879] font-medium hover:underline cursor-pointer"
          >
            {t('auth.createAccount')}
          </Link>
        </p>
      }
    >
      <div className="flex items-center gap-3 mb-2">
        <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
          <LogIn className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
            {t('auth.loginTitle')}
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('auth.loginSubtitle')}</p>
        </div>
      </div>

      <div className="mt-5">
        <MethodToggle value={method} onChange={setMethod} disabled={submitting} />
      </div>

      <form onSubmit={handleSubmit} className="space-y-5 mt-5">
        <div>
          <label htmlFor="login-identifier" className={labelClass}>
            {method === 'phone' ? t('auth.phone') : t('auth.email')}
          </label>
          <input
            id="login-identifier"
            type={method === 'phone' ? 'tel' : 'email'}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={method === 'phone' ? t('auth.phonePlaceholder') : t('auth.emailPlaceholder')}
            autoComplete={method === 'phone' ? 'tel' : 'email'}
            className={inputClass}
            required
          />
        </div>

        <div>
          <label htmlFor="login-password" className={labelClass}>{t('auth.password')}</label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('auth.passwordPlaceholder')}
            autoComplete="current-password"
            minLength={8}
            className={inputClass}
            required
          />
        </div>

        {error && <p className={errorClass}>{error}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer disabled:opacity-60 text-white"
          style={{
            background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
            boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
          }}
        >
          {submitting ? t('auth.signingIn') : t('auth.signIn')}
        </button>

        <button
          type="button"
          onClick={() => {
            setView('reset');
            setError('');
            setResetEmail(method === 'email' ? identifier : '');
          }}
          className="w-full text-center text-sm text-gray-500 dark:text-gray-400 hover:text-[#4CD964] dark:hover:text-[#6BD879] cursor-pointer"
        >
          {t('auth.forgotPassword')}
        </button>
      </form>
    </AuthLayout>
  );
}
