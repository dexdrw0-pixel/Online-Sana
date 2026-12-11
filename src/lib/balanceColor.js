// UI mapping for the shared balanceTone() rule. Money semantics live in
// statsRules.js; this file only decides which Tailwind class to paint.
import { balanceTone } from './statsRules.js';

const BALANCE_TEXT_CLASS = {
  orange: 'text-orange-500',
  amber: 'text-amber-600 dark:text-amber-400',
  green: 'text-green-600 dark:text-green-400',
  neutral: 'text-gray-400 dark:text-gray-500',
};

export function balanceTextClass(total, outstanding) {
  return BALANCE_TEXT_CLASS[balanceTone(total, outstanding)] || BALANCE_TEXT_CLASS.neutral;
}
