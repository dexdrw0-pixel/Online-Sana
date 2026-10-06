const iconPaths = {
  calendar: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
  dollar: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  wallet: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z',
  xcircle: 'M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z',
  checkcircle: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  users: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z',
  box: 'M21 8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16V8zM3.3 7l8.7 5 8.7-5M12 22V12',
  alert: 'M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0zM12 9v4m0 4h.01',
  packagex: 'M21 10V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l2-1.14M7.5 4.27l9 5.15M3.29 7L12 12l8.71-5M12 22V12m4.5 3.5l4 4m0-4l-4 4',
};

export default function KpiCard({ icon = 'calendar', label, value, change, color, valueClass, onClick }) {
  const isUp = change?.direction === 'up';
  const changeColor = isUp ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400';
  const changeBg = isUp ? 'bg-green-50 dark:bg-green-900/20' : 'bg-red-50 dark:bg-red-900/20';

  const content = (
    <>
      <div className="flex items-start justify-between gap-2 min-h-10">
        <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/10 flex items-center justify-center shrink-0">
          <svg className="w-5 h-5 text-[#4CD964] dark:text-[#6BD879]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d={iconPaths[icon] || iconPaths.calendar} />
          </svg>
        </div>
        {change && (
          <span className={`inline-flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-full max-w-[60%] truncate ${changeColor} ${changeBg}`}>
            <svg className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={isUp ? 'M5 10l7-7m0 0l7 7m-7-7v18' : 'M19 14l-7 7m0 0l-7-7m7 7V3'} />
            </svg>
            {change.display || `${change.value}%`}
          </span>
        )}
      </div>
      <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider truncate mt-3">{label}</p>
      <p className={`text-2xl font-bold mt-1 truncate ${valueClass || ''}`} style={{ color: valueClass ? undefined : (color || undefined) }}>{value}</p>
    </>
  );

  const cls = `bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5 ${
    onClick ? 'w-full text-left transition-colors hover:bg-gray-50 dark:hover:bg-[#0F1420] cursor-pointer' : ''
  }`;

  if (onClick) {
    return <button type="button" className={cls} onClick={onClick}>{content}</button>;
  }
  return <div className={cls}>{content}</div>;
}