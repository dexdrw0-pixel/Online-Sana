export default function CardHeader({ icon: Icon, title, subtitle, actions, className = '' }) {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      {Icon && (
        <div className="w-9 h-9 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 truncate">{title}</p>
        {subtitle && <p className="text-xs text-gray-400 dark:text-gray-500 truncate">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}