import { useTranslation } from 'react-i18next';
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts';
import { formatCurrency } from '../utils/formatCurrency';

export default function GaugeCard({ collected = 0, pending = 0, overdue = 0 }) {
  const { t } = useTranslation();
  const SEGMENTS = [
    { name: t('gaugeCard.collected'), color: '#4CD964' },
    { name: t('gaugeCard.pending'), color: '#F0A93B' },
    { name: t('gaugeCard.overdue'), color: '#E8604C' },
  ];
  const data = [
    { name: SEGMENTS[0].name, value: Math.max(collected, 1) },
    { name: SEGMENTS[1].name, value: Math.max(pending, 1) },
    { name: SEGMENTS[2].name, value: Math.max(overdue, 1) },
  ];
  const total = collected + pending + overdue;

  return (
    <div className="bg-white dark:bg-[#1A2235] dark:border dark:border-gray-700/50 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">{t('gaugeCard.revenueBreakdown')}</h3>
      </div>

      <div className="flex flex-col items-center">
        <div className="w-full max-w-[200px] mx-auto">
          <ResponsiveContainer width="100%" height={140}>
            <PieChart>
              <Pie
                data={data}
                cx="50%"
                cy="100%"
                startAngle={180}
                endAngle={0}
                innerRadius="55%"
                outerRadius="90%"
                dataKey="value"
                stroke="none"
              >
                {data.map((entry, i) => (
                  <Cell key={i} fill={SEGMENTS[i].color} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
        </div>
        <p className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100 -mt-2">{formatCurrency(total)}</p>
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{t('gaugeCard.totalRevenue')}</p>
      </div>

      <div className="flex justify-center gap-5 mt-4">
        {SEGMENTS.map((seg, i) => {
          const val = data[i].value;
          return (
            <div key={seg.name} className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: seg.color }} />
              <span className="text-xs text-gray-500 dark:text-gray-400">{seg.name}</span>
              <span className="text-xs font-semibold text-[#1C1C1E] dark:text-gray-100">{formatCurrency(val)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
