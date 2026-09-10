const STATUS_STYLES = {
  booked: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  planned: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  completed: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  active: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  'in progress': 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
  cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  inactive: 'bg-gray-100 text-gray-500 dark:bg-gray-700/40 dark:text-gray-400',
  'partially paid': 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  paid: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  unpaid: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  'low stock': 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  'out of stock': 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
};

function statusKey(status) {
  const s = String(status || '').toLowerCase();
  if (s in STATUS_STYLES) return s;
  if (s.includes('cancelled')) return 'cancelled';
  if (s.includes('inactive')) return 'inactive';
  if (s.includes('complete')) return 'completed';
  if (s.includes('progress')) return 'in progress';
  if (s.includes('active')) return 'active';
  if (s.includes('plan')) return 'planned';
  if (s.includes('partially')) return 'partially paid';
  if (s.includes('unpaid')) return 'unpaid';
  if (s.includes('paid')) return 'paid';
  return 'booked';
}

export default function StatusBadge({ status, children }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${STATUS_STYLES[statusKey(status)] || STATUS_STYLES.booked}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />
      {children}
    </span>
  );
}