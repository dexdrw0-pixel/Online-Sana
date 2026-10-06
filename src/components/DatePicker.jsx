import { useState, useRef, useEffect, useCallback, useMemo } from 'react';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const DAYS_RTL = ['Sa', 'Fr', 'Th', 'We', 'Tu', 'Mo', 'Su'];

function useClickOutside(ref, handler) {
  useEffect(() => {
    const onMouseDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) handler();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [ref, handler]);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDate(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function parseDateInput(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) {
    const y = +iso[1], m = +iso[2], d = +iso[3];
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) return formatDate(dt);
    return null;
  }
  const rev = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (rev) {
    const d = +rev[1], m = +rev[2], y = +rev[3];
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) return formatDate(dt);
    return null;
  }
  return null;
}

export default function DatePicker({ value, onChange, className, placeholder, required }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || '');
  const parsed = useMemo(() => value ? new Date(value + 'T00:00:00') : null, [value]);
  const [viewDate, setViewDate] = useState(() => parsed || new Date());
  const ref = useRef(null);
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';

  useEffect(() => { setDraft(value || ''); }, [value]);

  useClickOutside(ref, () => {
    setOpen(false);
    setDraft(value || '');
  });

  const commitDraft = () => {
    const iso = parseDateInput(draft);
    if (iso) {
      onChange(iso);
      setOpen(false);
    } else {
      setDraft(value || '');
    }
  };

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();

  const calendarDays = useMemo(() => {
    const first = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [year, month]);

  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  const isSelected = (d) => {
    if (!value || !d) return false;
    const sel = new Date(value + 'T00:00:00');
    return sel.getFullYear() === year && sel.getMonth() === month && sel.getDate() === d;
  };

  const isToday = (d) => {
    if (!d) return false;
    const t = new Date(todayStr + 'T00:00:00');
    return t.getFullYear() === year && t.getMonth() === month && t.getDate() === d;
  };

  const selectDay = (d) => {
    if (!d) return;
    const formatted = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    onChange(formatted);
    setOpen(false);
  };

  const prevMonth = () => setViewDate(new Date(year, month - 1, 1));
  const nextMonth = () => setViewDate(new Date(year, month + 1, 1));

  const dayHeaders = isRtl ? DAYS_RTL : DAYS;

  return (
    <div ref={ref} className="relative">
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => {
          if (parsed) setViewDate(parsed);
          setOpen(true);
        }}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitDraft();
          } else if (e.key === 'Escape') {
            setOpen(false);
            setDraft(value || '');
          }
        }}
        placeholder={placeholder || 'YYYY-MM-DD'}
        className={className || 'w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none'}
      />
      {open && (
        <div
          className={`absolute z-50 mt-1 bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl border border-gray-100 dark:border-gray-700/50 p-4 w-72 ${isRtl ? 'right-0' : 'left-0'}`}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="flex items-center justify-between mb-3">
            <button
              type="button"
              onClick={prevMonth}
              className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-100 dark:hover:bg-[#0F1420] text-gray-600 dark:text-gray-400 transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={isRtl ? 'M9 5l7 7-7 7' : 'M15 19l-7-7 7-7'} />
              </svg>
            </button>
            <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">
              {MONTHS[month]} {year}
            </span>
            <button
              type="button"
              onClick={nextMonth}
              className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-100 dark:hover:bg-[#0F1420] text-gray-600 dark:text-gray-400 transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={isRtl ? 'M15 19l-7-7 7-7' : 'M9 5l7 7-7 7'} />
              </svg>
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {dayHeaders.map((d, i) => (
              <div key={i} className="text-[11px] font-semibold text-gray-400 dark:text-gray-500 py-1">{d}</div>
            ))}
            {calendarDays.map((d, i) => (
              <button
                key={i}
                type="button"
                disabled={!d}
                onClick={() => selectDay(d)}
                className={`w-9 h-9 rounded-xl text-sm flex items-center justify-center transition-colors cursor-pointer ${
                  !d ? 'invisible' :
                  isSelected(d) ? 'bg-green-600 dark:bg-green-500 text-white font-semibold' :
                  isToday(d) ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 font-medium' :
                  'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#0F1420]'
                }`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
