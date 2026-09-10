import { useRef, useEffect } from 'react';

export default function Checkbox({ checked, onChange, indeterminate = false, className = '' }) {
  const ref = useRef(null);

  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  const border = checked
    ? 'border-green-600 dark:border-green-500'
    : indeterminate
      ? 'border-green-600/50 dark:border-green-500/40'
      : 'border-gray-300 dark:border-gray-600';

  const bg = checked
    ? 'bg-green-600 dark:bg-green-500'
    : indeterminate
      ? 'bg-green-600/30 dark:bg-green-500/20'
      : 'bg-white dark:bg-[#0F1420]';

  return (
    <label className={`relative inline-flex items-center justify-center w-5 h-5 cursor-pointer ${className}`}>
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        onChange={e => onChange?.(!checked, e)}
        className="peer absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
      />
      <span className={`absolute inset-0 rounded-md border ${border} ${bg} peer-hover:border-green-400 dark:peer-hover:border-green-500 transition-all duration-150`}>
        {indeterminate && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="w-2.5 h-0.5 rounded-full bg-green-600 dark:bg-green-400" />
          </span>
        )}
        {checked && !indeterminate && (
          <span className="absolute inset-0 flex items-center justify-center transition-all duration-150 scale-100">
            <svg className="w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </span>
        )}
      </span>
    </label>
  );
}
