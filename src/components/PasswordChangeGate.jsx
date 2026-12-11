import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import AuthLayout from './auth/AuthLayout';
import PasswordChangeForm from './PasswordChangeForm';
import { SUPPORT_CONTACT } from '../lib/accountConfig';

// Full-screen gate shown only for active cloud accounts whose password was
// reset by an administrator. It replaces every route, so no sidebar/navigation
// is mounted until the password has been changed.
export default function PasswordChangeGate() {
  const { t } = useTranslation();

  return (
    <AuthLayout
      footer={
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('auth.contact', { contact: SUPPORT_CONTACT })}
        </p>
      }
    >
      <div className="flex items-center gap-3 mb-2">
        <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
          <KeyRound className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
            {t('passwordChange.gateTitle', 'Set a new password')}
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t('passwordChange.gateSubtitle', 'Required before you can continue')}
          </p>
        </div>
      </div>

      <p className="mt-5 text-sm text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-[#0F1420] border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3 leading-relaxed">
        {t('passwordChange.gateDescription', 'An administrator reset your password. Choose a new one to continue.')}
      </p>

      <PasswordChangeForm variant="gate" />
    </AuthLayout>
  );
}
