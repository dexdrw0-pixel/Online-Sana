import { useTranslation } from 'react-i18next';

// Segmented control matching the Settings tabs / existing design system.
export default function MethodToggle({ value, onChange, disabled = false }) {
  const { t } = useTranslation();
  const options = [
    { id: 'email', label: t('auth.methodEmail') },
    { id: 'phone', label: t('auth.methodPhone') },
  ];

  return (
    <div className="flex bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5 w-fit">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          disabled={disabled}
          onClick={() => onChange(option.id)}
          className={`px-4 py-2 rounded-md text-sm font-medium transition-all cursor-pointer disabled:opacity-60 ${
            value === option.id
              ? 'bg-white dark:bg-[#1A2235] shadow-sm text-[#1C1C1E] dark:text-gray-100'
              : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
