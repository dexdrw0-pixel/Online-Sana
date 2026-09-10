import { Pencil, Trash2 } from 'lucide-react';

export default function CardActions({ onEdit, onDelete, editLabel, deleteLabel, editDisabled }) {
  const handle = (fn) => (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (fn) fn();
  };
  return (
    <div className="flex items-center gap-1 shrink-0">
      {onEdit && (
        <button
          onClick={handle(onEdit)}
          disabled={editDisabled}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-[#4CD964] dark:text-[#6BD879] hover:bg-[#4CD964]/10 dark:hover:bg-[#6BD879]/10 disabled:opacity-50 transition-colors cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5" />
          {editLabel}
        </button>
      )}
      {onDelete && (
        <button
          onClick={handle(onDelete)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-red-500 hover:bg-red-500/10 dark:hover:bg-red-500/10 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          {deleteLabel}
        </button>
      )}
    </div>
  );
}