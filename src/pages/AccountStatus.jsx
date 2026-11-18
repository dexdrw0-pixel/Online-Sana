import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock3, Ban, AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AuthLayout from '../components/auth/AuthLayout';
import { useAuth } from '../context/AuthContext';
import { SUPPORT_CONTACT } from '../lib/accountConfig';
import { planLabelKey } from '../lib/plans';

const COPY = {
  pending: {
    icon: Clock3,
    title: 'auth.pendingTitle',
    body: 'auth.pendingBody',
    tone: 'amber',
  },
  suspended: {
    icon: Ban,
    title: 'auth.suspendedTitle',
    body: 'auth.suspendedBody',
    tone: 'red',
  },
  expired: {
    icon: AlertTriangle,
    title: 'auth.expiredTitle',
    body: 'auth.expiredBody',
    tone: 'red',
  },
};

export default function AccountStatus() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { accountStatus, profile, refreshAccount, logout } = useAuth();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const variant = COPY[accountStatus] ? accountStatus : 'pending';
  const copy = COPY[variant];
  const Icon = copy.icon;

  useEffect(() => {
    if (accountStatus === 'active') navigate('/calendar', { replace: true });
    else if (accountStatus === 'signedOut') navigate('/login', { replace: true });
  }, [accountStatus, navigate]);

  const handleCheck = async () => {
    setChecking(true);
    setError('');
    setNotice('');
    try {
      const status = await refreshAccount();
      if (status === 'active') navigate('/calendar', { replace: true });
      else if (status === 'signedOut') navigate('/login', { replace: true });
      else setNotice(t('auth.stillLocked'));
    } catch {
      setError(t('auth.genericError'));
    } finally {
      setChecking(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const iconTone =
    copy.tone === 'red'
      ? 'bg-red-500/10 dark:bg-red-400/15'
      : 'bg-[#4CD964]/10 dark:bg-[#6BD879]/20';
  const iconColor =
    copy.tone === 'red'
      ? 'text-red-500 dark:text-red-400'
      : 'text-[#16a34a] dark:text-[#6BD879]';

  return (
    <AuthLayout>
      <div className="text-center">
        <div className={`w-12 h-12 rounded-xl ${iconTone} flex items-center justify-center mx-auto`}>
          <Icon className={`w-6 h-6 ${iconColor}`} />
        </div>
        <h1 className="mt-4 text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
          {t(copy.title)}
        </h1>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
          {t(copy.body)}
        </p>

        {variant === 'pending' && profile?.requested_plan && (
          <div className="mt-4 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] px-4 py-3">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-200">
              {t('auth.requestedPlan', {
                plan: t(planLabelKey(profile.requested_plan)),
              })}
            </p>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
              {t('auth.subscriptionStartsOnActivation')}
            </p>
          </div>
        )}

        <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
          {t('auth.contact', { contact: SUPPORT_CONTACT })}
        </p>

        {error && (
          <p className="mt-4 text-sm px-4 py-2 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40">
            {error}
          </p>
        )}

        {!error && notice && (
          <p className="mt-4 text-sm px-4 py-2 rounded-lg bg-gray-50 text-gray-600 border border-gray-200 dark:bg-gray-800/40 dark:text-gray-300 dark:border-gray-700">
            {notice}
          </p>
        )}

        <div className="mt-7 space-y-3">
          <button
            type="button"
            onClick={handleCheck}
            disabled={checking}
            className="w-full py-3.5 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer disabled:opacity-60 text-white"
            style={{
              background: 'linear-gradient(123deg, #4CD964, #1C1C1E)',
              boxShadow: '0 0 0 1px rgba(15,139,139,0.3), 0 4px 20px rgba(15,139,139,0.2)',
            }}
          >
            {checking ? t('auth.checking') : t('auth.checkAgain')}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="w-full py-3 rounded-full text-sm font-semibold tracking-wider uppercase cursor-pointer border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-[#4CD964] transition-colors"
          >
            {t('auth.logout')}
          </button>
        </div>
      </div>
    </AuthLayout>
  );
}
