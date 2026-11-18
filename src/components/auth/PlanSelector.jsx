import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { PLANS } from '../../lib/plans';

// Three selectable cards using the app's existing input/card styling. Prices
// come from src/lib/plans.js, never from this component.
export default function PlanSelector({ value, onChange, disabled = false }) {
  const { t } = useTranslation();

  return (
    <div className="grid grid-cols-3 gap-2">
      {PLANS.map((plan) => {
        const selected = value === plan.id;
        return (
          <button
            key={plan.id}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onChange(plan.id)}
            className={`relative flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-3 min-h-[68px] text-center transition-all cursor-pointer disabled:opacity-60 ${
              selected
                ? 'border-[#4CD964] bg-[#4CD964]/10 dark:bg-[#6BD879]/10 text-[#16a34a] dark:text-[#6BD879]'
                : 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-600 dark:text-gray-300 hover:border-[#4CD964]/60'
            }`}
          >
            {selected && (
              <span className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#4CD964] text-white">
                <Check className="w-3 h-3" strokeWidth={3} />
              </span>
            )}
            <span className="text-sm font-semibold leading-tight">{t(plan.labelKey)}</span>
            {plan.priceText ? (
              <span className="text-[11px] text-gray-500 dark:text-gray-400">{plan.priceText}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
