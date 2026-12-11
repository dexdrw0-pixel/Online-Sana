// RecordPaymentModal — record one received payment against an appointment or
// a treatment plan. Partial payments are separate rows; balances stay derived.
// With a `payment` prop it becomes an editor for that row (same ledger, same
// totals — the user can freely correct the paid amount).
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { recordPayment, updatePayment, emitPaymentsChanged } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { formatCurrency } from '../utils/formatCurrency';
import { clinicCurrency } from '../lib/planning';
import { useAuth } from '../context/AuthContext';
import { todayLocal } from '../utils/dates';
import DatePicker from './DatePicker';
import toast from 'react-hot-toast';

const METHODS = ['cash', 'card', 'transfer'];

export default function RecordPaymentModal({ ownerType, ownerId, appointmentId, patientName, remaining, payment, onClose, onSaved }) {
  const { t } = useTranslation();
  const { clinic } = useAuth();
  const reduced = useReducedMotion();
  const currency = clinicCurrency(clinic);
  const isEdit = !!payment;

  const [amount, setAmount] = useState(
    isEdit ? String(payment.amount ?? '') : (remaining != null && remaining > 0 ? String(remaining) : '')
  );
  const [method, setMethod] = useState(payment?.method || 'cash');
  const [note, setNote] = useState(payment?.note || '');
  const [paidAt, setPaidAt] = useState(
    payment?.paid_at ? String(payment.paid_at).slice(0, 10) : todayLocal()
  );
  const [submitting, setSubmitting] = useState(false);

  const save = async () => {
    // French keyboards/locales type decimals with a comma ("100,50") — accept
    // both separators so the amount never silently rejects as invalid.
    const value = Number(String(amount).replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      toast.error(t('payments.invalidAmount'));
      return;
    }
    // Overpayment guard: recording more than the balance is allowed (deposits
    // happen), but never silently — the plan then shows an amber Overpaid row.
    if (!isEdit && remaining != null && remaining > 0 && value > remaining) {
      const over = Math.round((value - remaining) * 100) / 100;
      if (!confirm(t('payments.overpayConfirm', { amount: formatCurrency(over, 2, currency) }))) return;
    }
    setSubmitting(true);
    try {
      let saved;
      if (isEdit) {
        saved = await updatePayment(payment.id, {
          amount: value,
          method,
          note: note.trim(),
          paid_at: paidAt ? new Date(`${paidAt}T12:00:00`).toISOString() : undefined,
        });
        toast.success(t('payments.updated'));
      } else {
        saved = await recordPayment({
          owner_type: ownerType,
          owner_id: ownerId,
          appointment_id: appointmentId || null,
          amount: value,
          method,
          note: note.trim(),
          paid_at: paidAt ? new Date(`${paidAt}T12:00:00`).toISOString() : undefined,
        });
        toast.success(t('payments.recorded'));
      }
      emitPaymentsChanged();
      onSaved(saved);
    } catch (err) {
      toast.error(err?.message || t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4"
        onClick={onClose}
        variants={!reduced ? modalBackdrop : undefined}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        <motion.div
          className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4"
          onClick={(e) => e.stopPropagation()}
          variants={!reduced ? modalContent : undefined}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{isEdit ? t('payments.editTitle') : t('payments.recordTitle')}</h3>
          {patientName && (
            <p className="text-sm text-gray-500 dark:text-gray-400">{patientName}</p>
          )}
          {remaining != null && (
            <div className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420] text-sm flex items-center justify-between">
              <span className="text-gray-500 dark:text-gray-400">{t('patientDrawer.remainingBalance')}</span>
              <button
                type="button"
                onClick={() => setAmount(String(remaining > 0 ? remaining : ''))}
                className="font-semibold text-orange-500 cursor-pointer hover:underline"
                title={t('payments.fillRemaining')}
              >
                {formatCurrency(remaining, 2, currency)}
              </button>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('payments.amount')}</label>
            <input
              type="number" min="0" step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('payments.method')}</label>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none cursor-pointer"
              >
                {METHODS.map((m) => (
                  <option key={m} value={m}>{t(`payments.method_${m}`)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('payments.paidAt')}</label>
              <DatePicker value={paidAt} onChange={setPaidAt} className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none" />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('payments.note')}</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('payments.notePlaceholder')}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
            />
          </div>

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={save}
              disabled={submitting}
              className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
            >
              {submitting ? t('common.saving') : t('payments.record')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
            >
              {t('common.cancel')}
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
