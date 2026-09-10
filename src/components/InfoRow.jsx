export default function InfoRow({ icon: Icon, label, value, valueClass, variant = 'stacked', className = '' }) {
  if (variant === 'inline') {
    return (
      <span className={`inline-flex items-center gap-1.5 text-xs text-gray-400 dark:text-gray-500 ${className}`}>
        {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
        <span className="truncate">{value || '—'}</span>
      </span>
    );
  }
  return (
    <div className={className}>
      <div className="flex items-center gap-1.5 text-xs text-gray-400 dark:text-gray-500">
        {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
        <span className="uppercase tracking-wide">{label}</span>
      </div>
      <p className={`mt-0.5 text-sm font-medium ${valueClass || 'text-[#1C1C1E] dark:text-gray-100'}`}>{value || '—'}</p>
    </div>
  );
}