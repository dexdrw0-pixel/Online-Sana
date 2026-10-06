import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { AreaChart as AreaChartIcon } from 'lucide-react';
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { motion } from 'framer-motion';
import { chartDayLabel } from '../utils/dates';

const ID = 'appointments-gradient';

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <motion.div
      initial={{ opacity: 0, y: 4, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.15, ease: 'easeOut' }}
      className="bg-white dark:bg-[#1A2235] rounded-xl shadow-lg border border-gray-100 dark:border-gray-700/50 px-4 py-3 text-sm"
    >
      <p className="font-semibold text-gray-800 dark:text-gray-100 mb-1.5">{label}</p>
      {payload.map((entry, i) => (
        <div key={i} className="flex items-center gap-2 text-xs">
          <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-gray-500 dark:text-gray-400">{entry.name}:</span>
          <span className="font-semibold text-gray-800 dark:text-gray-100">{entry.value}</span>
        </div>
      ))}
    </motion.div>
  );
}

function CustomCursor({ points, height }) {
  if (!points?.length) return null;
  const { x } = points[0];
  return (
    <rect x={x - 0.5} y={0} width={1.5} height={height} fill="#94a3b8" opacity={0.3} />
  );
}

const LegendDot = ({ color, label }) => (
  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-gray-100 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-xs text-gray-500 dark:text-gray-400">
    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
    {label}
  </span>
);

const MicroStat = ({ label, value, trend }) => (
  <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-white/5 border border-gray-100 dark:border-white/10">
    <span className="text-[11px] text-gray-500 dark:text-gray-500">{label}</span>
    <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{value}</span>
    {trend === 'up' && (
      <svg className="w-3 h-3 text-green-500 dark:text-green-400" viewBox="0 0 24 24" fill="none" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
      </svg>
    )}
    {trend === 'down' && (
      <svg className="w-3 h-3 text-red-500 dark:text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
      </svg>
    )}
  </div>
);

/**
 * Renders the day series produced by the shared stats service. It computes no
 * dates, counts or money of its own — it only draws what `computeStatsForRange`
 * returned, which is why Dashboard, Analytics and Calendar always agree.
 */
export default function AppointmentsChart({ stats, previous, compact, period: controlledPeriod, onPeriodChange }) {
  const { t } = useTranslation();
  const [internalPeriod, setInternalPeriod] = useState('month');
  const period = controlledPeriod ?? internalPeriod;
  const setPeriod = onPeriodChange ?? setInternalPeriod;

  const { chartData, chartStats } = useMemo(() => {
    // The day series comes straight from the shared stats service, which
    // zero-fills every day of the range, so the x-axis always spans the whole
    // selected window.
    const currentArr = stats?.daySeries || [];
    const periodDays = currentArr.length;
    const currentTotal = stats?.counts?.total || 0;
    const prevTotal = previous?.counts?.total || 0;
    const avgPerDay = periodDays > 0 ? (currentTotal / periodDays).toFixed(1) : '0';

    const peakDay = currentArr.reduce((max, d) => (
      d.appointments > (max?.appointments ?? -1) ? d : max
    ), null);

    const pctChange = prevTotal > 0
      ? Math.round(((currentTotal - prevTotal) / prevTotal) * 100)
      : (currentTotal > 0 ? 100 : 0);

    return {
      chartData: currentArr,
      chartStats: {
        avgPerDay,
        peakDay,
        pctChange,
        trend: pctChange > 0 ? 'up' : pctChange < 0 ? 'down' : 'flat',
      },
    };
  }, [stats, previous]);

  const dateFormatter = (val) => chartDayLabel(val);

  const { booked: totalBooked, completed: totalCompleted, cancelled: totalCancelled } = stats?.counts || {};
  // "Sparse" meant "only one or two days had data"; with a zero-filled series
  // that test no longer applies, so base the compact layout on the range size.
  const isSparse = period === 'week';

  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5 sm:p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <AreaChartIcon className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">
            {t('appointmentsChart.title')}
          </h3>
          <div className="hidden sm:flex items-center gap-2">
            <LegendDot color="#4CD964" label={`${t('status.booked')} (${totalBooked || 0})`} />
            <LegendDot color="#3b9ae1" label={`${t('status.completed')} (${totalCompleted || 0})`} />
            <LegendDot color="#E8604C" label={`${t('status.cancelled')} (${totalCancelled || 0})`} />
          </div>
        </div>

        <div className="relative flex bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5">
          {['week', 'month'].map(opt => (
            <button
              key={opt}
              onClick={() => setPeriod(opt)}
              className="relative px-3 py-1.5 text-xs font-medium capitalize cursor-pointer transition-colors"
            >
              {period === opt && (
                <motion.div
                  layoutId="chart-pill"
                  className="absolute inset-0 bg-white dark:bg-[#1A2235] rounded-md shadow-sm"
                  transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                />
              )}
              <span className={`relative z-10 ${period === opt ? 'text-gray-800 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500'}`}>
                {opt}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-5">
        <MicroStat label={t('appointmentsChart.avgPerDay')} value={chartStats.avgPerDay} />
        <MicroStat
          label={t('appointmentsChart.peakDay')}
          value={chartStats.peakDay ? dateFormatter(chartStats.peakDay.date) : '—'}
        />
        <MicroStat
          label={t('appointmentsChart.change')}
          value={chartData.length === 0 && chartStats.pctChange === 0 ? '—' : `${chartStats.pctChange > 0 ? '+' : ''}${chartStats.pctChange}%`}
          trend={chartStats.trend}
        />
      </div>

      <div className={isSparse ? 'relative' : ''}>
        <ResponsiveContainer width="100%" height={isSparse ? (compact ? 140 : 180) : (compact ? 200 : 300)}>
          <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id={`${ID}-booked`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#4CD964" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#4CD964" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id={`${ID}-cancelled`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#E8604C" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#E8604C" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id={`${ID}-completed`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#3b9ae1" stopOpacity={0.3} />
                <stop offset="100%" stopColor="#3b9ae1" stopOpacity={0.02} />
              </linearGradient>
            </defs>

            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" className="dark:opacity-20" />
            <XAxis
              dataKey="date"
              tickFormatter={dateFormatter}
              tick={{ fontSize: 11, fill: '#9ca3af' }}
              axisLine={false}
              tickLine={false}
              interval={compact || isSparse ? 'preserveStartEnd' : undefined}
              angle={compact ? -20 : 0}
              textAnchor={compact ? 'end' : 'middle'}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fontSize: 11, fill: '#9ca3af' }}
              axisLine={false}
              tickLine={false}
              width={24}
            />

            <Tooltip content={<CustomTooltip />} cursor={<CustomCursor />} />

            <Area
              type="monotone"
              dataKey="booked"
              name={t('status.booked')}
              stroke="#4CD964"
              strokeWidth={2}
              fill={`url(#${ID}-booked)`}
              dot={false}
              activeDot={{ r: 6, fill: '#4CD964', stroke: '#fff', strokeWidth: 2 }}
              isAnimationActive
              animationDuration={800}
              animationEasing="ease-out"
            />
            <Area
              type="monotone"
              dataKey="completed"
              name={t('status.completed')}
              stroke="#3b9ae1"
              strokeWidth={2}
              fill={`url(#${ID}-completed)`}
              dot={false}
              activeDot={{ r: 6, fill: '#3b9ae1', stroke: '#fff', strokeWidth: 2 }}
              isAnimationActive
              animationDuration={800}
              animationEasing="ease-out"
            />
            <Area
              type="monotone"
              dataKey="cancelled"
              name={t('status.cancelled')}
              stroke="#E8604C"
              strokeWidth={2}
              fill={`url(#${ID}-cancelled)`}
              dot={false}
              activeDot={{ r: 6, fill: '#E8604C', stroke: '#fff', strokeWidth: 2 }}
              isAnimationActive
              animationDuration={800}
              animationEasing="ease-out"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
