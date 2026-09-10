import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Download, Upload, SlidersHorizontal, Trash2 } from 'lucide-react';
import { logInventoryTransaction } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

const inputClass = 'w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none';
const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';

const TYPES = [
  { value: 'restock', icon: Download, labelKey: 'inventory.restock' },
  { value: 'usage', icon: Upload, labelKey: 'inventory.usage' },
  { value: 'adjustment', icon: SlidersHorizontal, labelKey: 'inventory.adjustment' },
  { value: 'waste', icon: Trash2, labelKey: 'inventory.waste' },
];

export default function StockChangeModal({ item, clinicId, onClose, onSaved }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();

  const [type, setType] = useState('restock');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const currentQty = item?.quantity_on_hand ?? 0;
  const parsed = qty.trim() === '' ? NaN : parseFloat(qty);
  const isAdjustment = type === 'adjustment';
  const rawValid = Number.isFinite(parsed) && parsed !== 0 && (isAdjustment ? parsed !== 0 : parsed > 0);
  const signed = rawValid ? (isAdjustment ? parsed : type === 'restock' ? Math.abs(parsed) : -Math.abs(parsed)) : NaN;
  const newQty = currentQty + (Number.isFinite(signed) ? signed : 0);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!rawValid) {
      toast.error(t('inventory.quantityError'));
      return;
    }
    setSubmitting(true);
    try {
      await logInventoryTransaction({
        clinic_id: clinicId,
        item_id: item.id,
        change_type: type,
        quantity_change: signed,
        note,
      });
      toast.success(t('inventory.stockLogged'));
      onSaved();
    } catch (err) {
      toast.error(err?.message || t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      variants={reduced ? undefined : modalBackdrop}
      initial="hidden"
      animate="visible"
      exit="exit"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/40" />
      <motion.div
        className="relative w-full max-w-md bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl max-h-[90vh] overflow-y-auto"
        variants={reduced ? undefined : modalContent}
        initial="hidden"
        animate="visible"
        exit="exit"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
          <div>
            <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('inventory.logStockChange')}</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">{item?.name}</p>
          </div>
          <button onClick={onClose}
            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
            <span className="text-sm text-gray-500 dark:text-gray-400">{t('inventory.currentQuantity')}</span>
            <span className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">{currentQty} {item?.unit || ''}</span>
          </div>

          <div>
            <label className={labelClass}>{t('inventory.changeType')}</label>
            <div className="grid grid-cols-2 gap-2">
              {TYPES.map(({ value, icon: Icon, labelKey }) => {
                const selected = type === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setType(value)}
                    className={`flex items-center gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer border ${
                      selected
                        ? 'bg-[#4CD964]/10 dark:bg-[#6BD879]/15 text-[#16a34a] dark:text-[#6BD879] border-[#4CD964]/40 dark:border-[#6BD879]/40'
                        : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className={labelClass}>{t('inventory.quantity')}</label>
            <input
              type="number"
              step="any"
              value={qty}
              onChange={e => setQty(e.target.value)}
              className={inputClass}
              placeholder={isAdjustment ? t('inventory.adjustmentHint') : t('inventory.amountHint')}
              required
            />
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-1.5">
              {isAdjustment ? t('inventory.adjustmentTip') : t('inventory.signedTip')}
            </p>
          </div>

          <div>
            <label className={labelClass}>{t('inventory.noteOptional')}</label>
            <input type="text" value={note} onChange={e => setNote(e.target.value)} className={inputClass} />
          </div>

          {Number.isFinite(signed) && (
            <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
              <span className="text-sm text-gray-500 dark:text-gray-400">{t('inventory.newQuantity')}</span>
              <span className={`text-sm font-semibold ${newQty < 0 ? 'text-orange-500' : 'text-green-600 dark:text-green-400'}`}>
                {newQty} {item?.unit || ''}
              </span>
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <motion.button
              type="submit"
              disabled={submitting || !rawValid}
              {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
              className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer"
            >
              {submitting ? t('common.saving') : t('inventory.logStockChange')}
            </motion.button>
            <motion.button
              type="button"
              onClick={onClose}
              {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
              className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
            >
              {t('common.cancel')}
            </motion.button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}