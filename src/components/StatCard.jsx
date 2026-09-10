import { useState } from 'react';
import { useTranslation } from 'react-i18next';

function ThreeDotMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className="text-gray-300 dark:text-gray-500 hover:text-gray-500 dark:hover:text-gray-300 cursor-pointer leading-none p-0.5"
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 16 16">
          <circle cx="8" cy="3" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="8" cy="13" r="1.4" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 py-1 min-w-[130px] z-10">
          <button className="w-full text-left px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420]">{t('statCard.viewDetails')}</button>
          <button className="w-full text-left px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420]">{t('statCard.export')}</button>
        </div>
      )}
    </div>
  );
}

export default function StatCard({ label, value, change, period }) {
  const isUp = change?.direction === 'up';
  const changeColor = isUp ? 'text-green-700 dark:text-green-300 bg-green-100 dark:bg-green-900/40' : 'text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-900/40';

  return (
    <div className="bg-white dark:bg-[#1A2235] dark:border dark:border-gray-700/50 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5 relative">
      <div className="flex items-start justify-between">
        <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{label}</p>
        <ThreeDotMenu />
      </div>
      <p className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100 mt-2">{value}</p>
      {change && (
        <div className="flex items-center gap-1.5 mt-2">
          <span className={`inline-flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-full ${changeColor}`}>
            {isUp ? '\u2191' : '\u2193'} {change.value}%
          </span>
          {period && <span className="text-xs text-gray-400 dark:text-gray-500">{period}</span>}
        </div>
      )}
    </div>
  );
}