import { useState, useRef, useEffect, useMemo } from 'react';

function useClickOutside(ref, handler) {
  useEffect(() => {
    const onMouseDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) handler();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [ref, handler]);
}

function parseTimeInput(text) {
  const s = String(text || '').trim();
  const m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return null;
  return `${String(+m[1]).padStart(2, '0')}:${m[2]}`;
}

export default function TimePicker({ value, onChange, className, placeholder, required, interval }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || '');
  const ref = useRef(null);
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';

  useEffect(() => { setDraft(value || ''); }, [value]);

  useClickOutside(ref, () => {
    setOpen(false);
    setDraft(value || '');
  });

  const commitDraft = () => {
    const t = parseTimeInput(draft);
    if (t) {
      onChange(t);
      setOpen(false);
    } else {
      setDraft(value || '');
    }
  };

  const step = interval || 30;

  const slots = useMemo(() => {
    const list = [];
    for (let h = 0; h < 24; h++) {
      for (let m = 0; m < 60; m += step) {
        list.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
      }
    }
    return list;
  }, [step]);

  return (
    <div ref={ref} className="relative">
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => setOpen(true)}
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
        placeholder={placeholder || 'HH:MM'}
        className={className || 'w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none'}
      />
      {open && (
        <div
          className={`absolute z-50 mt-1 bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl border border-gray-100 dark:border-gray-700/50 w-36 max-h-60 overflow-y-auto ${isRtl ? 'right-0' : 'left-0'}`}
          onMouseDown={(e) => e.preventDefault()}
        >
          {slots.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => { onChange(t); setOpen(false); }}
              className={`w-full px-4 py-2 text-sm text-left transition-colors cursor-pointer ${
                value === t
                  ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 font-medium'
                  : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
