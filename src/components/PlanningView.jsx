// PlanningView — replaces the Year calendar. A forward-looking capacity board:
// occupancy per day (next 28 days), per-doctor workload, fully-booked flags,
// and the next available day per doctor with a one-click "find slot" shortcut.
// Operational (where can I fit this patient?), not a duplicate of Analytics.
import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchOccupancy } from '../api';
import { todayLocal } from '../utils/dates';

function fmtKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function PlanningView({ startDate, windowDays = 28, doctors, onSelectDate, onFindSlot }) {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState([]);
  const [loading, setLoading] = useState(true);

  const from = useMemo(() => fmtKey(startDate), [startDate]);
  const to = useMemo(() => {
    const d = new Date(startDate);
    d.setDate(d.getDate() + windowDays - 1);
    return fmtKey(d);
  }, [startDate, windowDays]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    fetchOccupancy({ from, to })
      .then((rows) => { if (live) setDays(rows || []); })
      .catch(() => { if (live) setDays([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [from, to]);

  const stats = useMemo(() => {
    let avail = 0;
    let booked = 0;
    let fullDays = 0;
    let best = null;
    for (const d of days) {
      const list = (d.doctors || []).filter((x) => x.available_minutes > 0);
      const da = list.reduce((s, x) => s + x.available_minutes, 0);
      const db = list.reduce((s, x) => s + x.booked_minutes, 0);
      if (da <= 0) continue;
      avail += da;
      booked += db;
      const allFull = list.length > 0 && list.every((x) => x.fully_booked);
      if (allFull) fullDays += 1;
      const ratio = db / da;
      if (!best || ratio < best.ratio) best = { date: d.date, ratio };
    }
    return {
      occupancy: avail > 0 ? booked / avail : 0,
      fullDays,
      quietest: best,
    };
  }, [days]);

  const nextFree = useMemo(() => {
    const out = {};
    for (const doc of doctors || []) {
      for (const d of days) {
        const row = (d.doctors || []).find((x) => x.doctor_id === doc.id);
        if (row && row.available_minutes > 0 && !row.fully_booked) {
          out[doc.id] = d.date;
          break;
        }
      }
    }
    return out;
  }, [days, doctors]);

  const dayLabel = (dateStr, style) => {
    const d = new Date(`${dateStr}T12:00:00`);
    return d.toLocaleDateString(i18n.language, style);
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-sm dark:border dark:border-gray-700/50 p-5 space-y-3" style={{ height: 'calc(100vh - 220px)' }}>
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="h-12 bg-gray-100 dark:bg-[#0F1420] rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-sm dark:border dark:border-gray-700/50 overflow-hidden flex flex-col" style={{ height: 'calc(100vh - 220px)' }}>
      <div className="flex items-center gap-4 px-5 py-3 border-b border-gray-200 dark:border-gray-700/50 shrink-0 flex-wrap">
        <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">
          {dayLabel(from, { month: 'short', day: 'numeric' })} – {dayLabel(to, { month: 'short', day: 'numeric', year: 'numeric' })}
        </span>
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {t('planning.avgOccupancy', { pct: Math.round(stats.occupancy * 100) })}
        </span>
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {t('planning.fullDays', { count: stats.fullDays })}
        </span>
        {stats.quietest && (
          <button
            onClick={() => onSelectDate(new Date(`${stats.quietest.date}T12:00:00`))}
            className="text-xs text-green-600 dark:text-green-400 hover:underline cursor-pointer"
          >
            {t('planning.quietest', { date: dayLabel(stats.quietest.date, { weekday: 'short', month: 'short', day: 'numeric' }) })}
          </button>
        )}
      </div>

      <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-700/30 bg-gray-50/50 dark:bg-[#0F1420]/40 shrink-0">
        <div className="flex flex-wrap gap-2">
          {(doctors || []).map((doc) => (
            <div
              key={doc.id}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1A2235] border border-gray-200 dark:border-gray-700/60 text-xs"
            >
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: doc.color || '#4f8cff' }} />
              <span className="font-medium text-gray-700 dark:text-gray-200 max-w-[110px] truncate">{doc.name}</span>
              {nextFree[doc.id] ? (
                <button
                  onClick={() => onFindSlot({ doctorId: doc.id, date: nextFree[doc.id] })}
                  className="text-green-600 dark:text-green-400 hover:underline cursor-pointer"
                >
                  {dayLabel(nextFree[doc.id], { weekday: 'short', day: 'numeric', month: 'short' })}
                </button>
              ) : (
                <span className="text-gray-400 dark:text-gray-500">{t('planning.fullyBooked')}</span>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="overflow-y-auto flex-1 divide-y divide-gray-100 dark:divide-gray-700/30">
        {days.map((d) => {
          const list = d.doctors || [];
          const working = list.filter((x) => x.available_minutes > 0);
          const da = working.reduce((s, x) => s + x.available_minutes, 0);
          const db = working.reduce((s, x) => s + x.booked_minutes, 0);
          const ratio = da > 0 ? Math.min(1, db / da) : 0;
          const isToday = d.date === todayLocal();
          const barColor = ratio >= 1 ? '#ef4444' : ratio >= 0.7 ? '#f59e0b' : '#22c55e';
          return (
            <button
              key={d.date}
              onClick={() => onSelectDate(new Date(`${d.date}T12:00:00`))}
              className={`w-full flex items-center gap-3 px-5 py-2.5 text-start hover:bg-gray-50 dark:hover:bg-[#0F1420]/60 transition-colors cursor-pointer ${isToday ? 'bg-green-50/50 dark:bg-green-900/10' : ''}`}
            >
              <div className="w-24 shrink-0">
                <p className={`text-sm font-semibold ${isToday ? 'text-green-600 dark:text-green-400' : 'text-gray-700 dark:text-gray-200'}`}>
                  {dayLabel(d.date, { weekday: 'short' })}
                </p>
                <p className="text-[11px] text-gray-400 dark:text-gray-500">{dayLabel(d.date, { day: 'numeric', month: 'short' })}</p>
              </div>
              <div className="flex-1 min-w-0">
                <div className="h-2.5 rounded-full bg-gray-100 dark:bg-gray-700/50 overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${Math.round(ratio * 100)}%`, backgroundColor: barColor }} />
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                  {working.length === 0 && (
                    <span className="text-[11px] text-gray-400 dark:text-gray-500">{t('planning.noWorkingDoctors')}</span>
                  )}
                  {working.map((x) => (
                    <span key={x.doctor_id} className="text-[11px] text-gray-500 dark:text-gray-400 inline-flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: x.doctor_color || '#4f8cff' }} />
                      {x.doctor_name}: {Math.round(x.occupancy * 100)}%
                      {x.fully_booked && <span className="text-red-500 font-semibold">· {t('planning.full')}</span>}
                    </span>
                  ))}
                </div>
              </div>
              <span className="text-xs text-gray-400 dark:text-gray-500 shrink-0 w-10 text-end">{Math.round(ratio * 100)}%</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
