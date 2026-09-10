import { useTranslation } from 'react-i18next';

export default function StatusCard({ booked = 0, cancelled = 0, bookedTrend = "+5%", cancelledTrend = "-2%" }) {
  const { t } = useTranslation();
  const total = booked + cancelled;
  const bookedPct = total > 0 ? (booked / total) * 100 : 0;
  const cancelledPct = total > 0 ? (cancelled / total) * 100 : 0;

  return (
    <div className="bg-white dark:bg-[#1A2235] dark:border dark:border-gray-700/50 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
      <h3 className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 mb-4">{t('statusCard.appointmentsByStatus')}</h3>

      <div className="flex gap-6">
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#4CD964] shrink-0" />
            <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">{t('status.booked')}</span>
          </div>
          <p className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100 mt-1">{booked}</p>
          <span className="text-xs text-green-700 dark:text-green-300 font-medium">{bookedTrend}</span>

          <div className="mt-3 h-2 bg-gray-100 dark:bg-[#0F1420] rounded-full overflow-hidden">
            <div className="h-full rounded-full bg-[#4CD964] transition-all" style={{ width: `${bookedPct}%` }} />
          </div>
        </div>

        <div className="w-px bg-gray-100 dark:bg-gray-700/50 self-stretch" />

        <div className="flex-1">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#E8604C] shrink-0" />
            <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">{t('status.cancelled')}</span>
          </div>
          <p className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100 mt-1">{cancelled}</p>
          <span className="text-xs text-red-700 dark:text-red-300 font-medium">{cancelledTrend}</span>

          <div className="mt-3 h-2 bg-gray-100 dark:bg-[#0F1420] rounded-full overflow-hidden">
            <div className="h-full rounded-full bg-[#E8604C] transition-all" style={{ width: `${cancelledPct}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
}