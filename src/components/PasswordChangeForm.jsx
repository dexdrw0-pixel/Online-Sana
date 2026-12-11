import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { passwordErrorKey } from '../lib/password';
import { changeAccountPassword } from '../lib/passwordChange';

const EMPTY = { currentPassword: '', newPassword: '', confirmPassword: '' };

const inputClass =
  'w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none transition-all duration-200 focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20';

const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5';

export default function PasswordChangeForm({ variant = 'settings', onSuccess }) {
  const { t } = useTranslation();
  const { user, profile, refreshAccount } = useAuth();
  const [values, setValues] = useState(EMPTY);
  const [errorKey, setErrorKey] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const isGate = variant === 'gate';
  const prefix = `password-${variant}`;

  const handleChange = (field) => (event) => {
    setValues((prev) => ({ ...prev, [field]: event.target.value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (busy) return;

    setErrorKey(null);
    setDone(false);
    setBusy(true);

    // Keep the password in component state only long enough to submit it.
    const payload = { ...values };
    setValues(EMPTY);

    let succeeded = false;
    try {
      const phone =
        profile?.phone ||
        user?.user_metadata?.phone ||
        user?.phone ||
        String(user?.email || '').split('@')[0];

      await changeAccountPassword({
        phone,
        currentPassword: payload.currentPassword,
        newPassword: payload.newPassword,
        confirmPassword: payload.confirmPassword,
        expectedUserId: user?.id || null,
      });
      await refreshAccount();
      setDone(true);
      succeeded = true;
    } catch (error) {
      // Only a fixed key is rendered. The underlying error is never logged or
      // passed to the UI, so it cannot surface a raw backend message.
      setErrorKey(passwordErrorKey(error));
    } finally {
      setBusy(false);
      if (succeeded) onSuccess?.();
    }
  };

  return (
    <form onSubmit={handleSubmit} className={isGate ? 'space-y-5 mt-6' : 'space-y-4'}>
      <div>
        <label htmlFor={`${prefix}-current`} className={labelClass}>
          {t('passwordChange.currentPassword', 'Current password')}
        </label>
        <input
          id={`${prefix}-current`}
          type="password"
          dir="auto"
          value={values.currentPassword}
          onChange={handleChange('currentPassword')}
          placeholder={t('passwordChange.currentPlaceholder', 'Current password')}
          autoComplete="current-password"
          className={inputClass}
          required
        />
      </div>

      <div>
        <label htmlFor={`${prefix}-new`} className={labelClass}>
          {t('passwordChange.newPassword', 'New password')}
        </label>
        <input
          id={`${prefix}-new`}
          type="password"
          dir="auto"
          value={values.newPassword}
          onChange={handleChange('newPassword')}
          placeholder={t('passwordChange.newPlaceholder', 'At least 8 characters')}
          autoComplete="new-password"
          minLength={8}
          className={inputClass}
          required
        />
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1.5">
          {t('auth.passwordMinHint', 'At least 8 characters')}
        </p>
      </div>

      <div>
        <label htmlFor={`${prefix}-confirm`} className={labelClass}>
          {t('passwordChange.confirmNewPassword', 'Confirm new password')}
        </label>
        <input
          id={`${prefix}-confirm`}
          type="password"
          dir="auto"
          value={values.confirmPassword}
          onChange={handleChange('confirmPassword')}
          placeholder={t('passwordChange.confirmPlaceholder', 'Repeat the new password')}
          autoComplete="new-password"
          minLength={8}
          className={inputClass}
          required
        />
      </div>

      {errorKey && (
        <p role="alert" className="text-sm px-4 py-2 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-900/40">
          {t(`passwordChange.errors.${errorKey}`, 'Could not update the password.')}
        </p>
      )}

      {done && !isGate && (
        <p role="status" className="text-sm px-4 py-2 rounded-lg bg-green-50 text-green-700 border border-green-200 dark:bg-green-900/20 dark:text-green-300 dark:border-green-900/40">
          {t('passwordChange.success', 'Password updated.')}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full py-3 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2"
      >
        {busy ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <KeyRound className="w-4 h-4" aria-hidden="true" />
        )}
        {busy
          ? t('passwordChange.updating', 'Updating...')
          : isGate
            ? t('passwordChange.setPassword', 'Set password')
            : t('passwordChange.submit', 'Update password')}
      </button>
    </form>
  );
}
