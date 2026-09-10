import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { formatCurrency } from '../utils/formatCurrency';

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-xl shadow-lg dark:shadow-2xl border border-gray-100 dark:border-gray-700/50 p-3 text-xs">
      <p className="text-gray-500 dark:text-gray-400 mb-1.5 font-medium">{label}</p>
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
          <span className="text-gray-600 dark:text-gray-300">{p.name}:</span>
          <span className="font-semibold text-gray-800 dark:text-gray-100">{formatCurrency(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export default function AreaChartCard({ data, title }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('monthly');

  return (
    <div className="bg-white dark:bg-[#1A2235] dark:border dark:border-gray-700/50 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5 h-full flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">{title || t('areaChartCard.revenueOverview')}</h3>
        <div className="flex bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5">
          {['weekly', 'monthly'].map(opt => (
            <button
              key={opt}
              onClick={() => setFilter(opt)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer capitalize ${
                filter === opt ? 'bg-white dark:bg-[#1A2235] shadow-sm text-[#1C1C1E] dark:text-gray-100' : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
            <defs>
              <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#4CD964" stopOpacity={0.25} />
                <stop offset="100%" stopColor="#4CD964" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="outGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#F0A93B" stopOpacity={0.2} />
                <stop offset="100%" stopColor="#F0A93B" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} />
            <Tooltip content={<CustomTooltip />} />
            <Area type="monotone" dataKey="revenue" stroke="#4CD964" strokeWidth={2} fill="url(#revGrad)" name="Revenue" />
            <Area type="monotone" dataKey="outstanding" stroke="#F0A93B" strokeWidth={2} strokeDasharray="4 3" fill="url(#outGrad)" name="Outstanding" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}