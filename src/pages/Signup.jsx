import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AuthLayout from '../components/auth/AuthLayout';
import MethodToggle from '../components/auth/MethodToggle';
import { useAuth } from '../context/AuthContext';
import {
  signUpAccount,
  normalizeAlgerianPhone,
  authErrorTranslationKey,
} from '../lib/account';

const inputClass =
  'w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20';

const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5';

const errorClass =
  'text-sm px-4 py-2 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40';

export default function Signup() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refreshAccount } = useAuth();

  const [method, setMethod] = useState('email');
  const [fullName, setFullName] = useState('');
  const [clinicName, setClinicName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!fullName.trim() || !clinicName.trim() || !identifier.trim()) {
      setError(t('auth.signupFieldsRequired'));
      return;
    }
    if (method === 'phone' && !normalizeAlgerianPhone(identifier)) {
      setError(t('auth.invalidPhone'));
      return;
    }
    if (password.length < 8) {
      setError(t('auth.passwordMin'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('auth.passwordMismatch'));
      return;
    }

    setSubmitting(true);
    try {
      const result = await signUpAccount({
        method,
        fullName,
        clinicName,
        email: identifier,
        phone: identifier,
        password,
      });

      // With "Confirm email" disabled, Supabase returns a session immediately.
      // If it is still enabled, the account exists but cannot sign in yet.
      if (!result?.session) {
        setError(t('auth.confirmEmailEnabled'));
        return;
      }

      const status = await refreshAccount();
      if (status === 'active') navigate('/calendar', { replace: true });
      else if (status === 'suspended') navigate('/suspended', { replace: true });
      else if (status === 'expired') navigate('/expired', { replace: true });
      else navigate('/pending', { replace: true });
    } catch (err) {
      const key = authErrorTranslationKey(err?.message, { method });
      setError(key ? t(key) : err?.message || t('auth.genericError'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      footer={
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('auth.haveAccount')}{' '}
          <Link
            to="/login"
            className="text-[#4CD964] dark:text-[#6BD879] font-medium hover:underline cursor-pointer"
          >
            {t('auth.signInLink')}
          </Link>
        </p>
      }
    >
      <div className="flex items-center gap-3 mb-2">
        <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
          <UserPlus className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
            {t('auth.signupTitle')}
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('auth.signupSubtitle')}</p>
        </div>
      </div>

      <div className="mt-5">
        <MethodToggle value={method} onChange={setMethod} disabled={submitting} />
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 mt-5">
        <div>
          <label htmlFor="signup-name" className={labelClass}>{t('auth.fullName')}</label>
          <input
            id="signup-name"
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder={t('auth.fullNamePlaceholder')}
            autoComplete="name"
            className={inputClass}
            required
          />
        </div>

        <div>
          <label htmlFor="signup-clinic" className={labelClass}>{t('auth.clinicName')}</label>
          <input
            id="signup-clinic"
            type="text"
            value={clinicName}
            onChange={(e) => setClinicName(e.target.value)}
            placeholder={t('auth.clinicNamePlaceholder')}
            autoComplete="organization"
            className={inputClass}
            required
          />
        </div>

        <div>
          <label htmlFor="signup-identifier" className={labelClass}>
            {method === 'phone' ? t('auth.phone') : t('auth.email')}
          </label>
          <input
            id="signup-identifier"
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
          <label htmlFor="signup-password" className={labelClass}>{t('auth.password')}</label>
          <input
            id="signup-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('auth.passwordMinHint')}
            autoComplete="new-password"
            minLength={8}
            className={inputClass}
            required
          />
        </div>

        <div>
          <label htmlFor="signup-confirm" className={labelClass}>{t('auth.confirmPassword')}</label>
          <input
            id="signup-confirm"
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t('auth.confirmPasswordPlaceholder')}
            autoComplete="new-password"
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
          {submitting ? t('auth.creating') : t('auth.create')}
        </button>
      </form>
    </AuthLayout>
  );
}
