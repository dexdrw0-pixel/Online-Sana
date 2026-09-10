import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { createInventoryItem, updateInventoryItem } from '../api';
import DatePicker from './DatePicker';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

const inputClass = 'w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none';
const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';

const toDateInput = (v) => {
  if (!v) return '';
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : String(v);
};

export default function AddInventoryItemModal({ item, clinicId, onClose, onSaved }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const isEdit = !!item;

  const [form, setForm] = useState({
    name: item?.name ?? '',
    category: item?.category ?? '',
    unit: item?.unit ?? '',
    quantity_on_hand: item?.quantity_on_hand != null ? String(item.quantity_on_hand) : '0',
    reorder_threshold: item?.reorder_threshold != null ? String(item.reorder_threshold) : '0',
    unit_cost: item?.unit_cost != null ? String(item.unit_cost) : '',
    supplier: item?.supplier ?? '',
    expiry_date: toDateInput(item?.expiry_date),
  });
  const [submitting, setSubmitting] = useState(false);

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('inventory.itemNameRequired'));
      return;
    }
    const threshold = parseFloat(form.reorder_threshold);
    const cost = form.unit_cost.trim() === '' ? null : parseFloat(form.unit_cost);
    if (!Number.isFinite(threshold) || threshold < 0) {
      toast.error(t('inventory.numberError'));
      return;
    }
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) {
      toast.error(t('inventory.numberError'));
      return;
    }

    const payload = {
      name: form.name,
      category: form.category,
      unit: form.unit,
      reorder_threshold: threshold,
      unit_cost: cost,
      supplier: form.supplier,
      expiry_date: form.expiry_date || null,
    };

    setSubmitting(true);
    try {
      if (isEdit) {
        await updateInventoryItem(item.id, payload);
        toast.success(t('inventory.itemUpdated'));
      } else {
        const qty = parseFloat(form.quantity_on_hand);
        if (!Number.isFinite(qty) || qty < 0) {
          toast.error(t('inventory.numberError'));
          return;
        }
        await createInventoryItem({ clinic_id: clinicId, ...payload, quantity_on_hand: qty });
        toast.success(t('inventory.itemAdded'));
      }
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
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{isEdit ? t('inventory.editItem') : t('inventory.addItem')}</h3>
          <button onClick={onClose}
            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className={labelClass}>{t('inventory.name')} *</label>
            <input type="text" value={form.name} onChange={set('name')} className={inputClass} required placeholder={t('inventory.namePlaceholder')} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>{t('inventory.category')}</label>
              <input type="text" value={form.category} onChange={set('category')} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>{t('inventory.unit')}</label>
              <input type="text" value={form.unit} onChange={set('unit')} className={inputClass} placeholder={t('inventory.unitPlaceholder')} />
            </div>
          </div>

          {isEdit ? (
            <div>
              <label className={labelClass}>{t('inventory.quantityOnHand')}</label>
              <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
                <span className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">{form.quantity_on_hand} {form.unit || ''}</span>
                <span className="inline-flex items-center gap-1.5 text-xs text-gray-400 dark:text-gray-500">
                  <Info className="w-3.5 h-3.5" /> {t('inventory.quantityReadOnlyHint')}
                </span>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>{t('inventory.quantityOnHand')}</label>
                <input type="number" min="0" value={form.quantity_on_hand} onChange={set('quantity_on_hand')} className={inputClass} />
              </div>
              <div>
                <label className={labelClass}>{t('inventory.reorderThreshold')}</label>
                <input type="number" min="0" value={form.reorder_threshold} onChange={set('reorder_threshold')} className={inputClass} />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>{t('inventory.unitCost')}</label>
              <input type="number" min="0" step="0.01" value={form.unit_cost} onChange={set('unit_cost')} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>{t('inventory.expiryDate')}</label>
              <DatePicker
                value={form.expiry_date}
                onChange={(v) => setForm({ ...form, expiry_date: v })}
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className={labelClass}>{t('inventory.supplier')}</label>
            <input type="text" value={form.supplier} onChange={set('supplier')} className={inputClass} />
          </div>

          <div className="flex gap-3 pt-2">
            <motion.button
              type="submit"
              disabled={submitting}
              {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
              className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer"
            >
              {submitting ? t('common.saving') : isEdit ? t('common.saveChanges') : t('inventory.addItem')}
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