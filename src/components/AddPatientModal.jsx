import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { findOrCreatePatient } from '../api';
import { useAuth } from '../context/AuthContext';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

export default function AddPatientModal({ onClose, onSaved }) {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const reduced = useReducedMotion();

  const [name, setName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSave = async () => {
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      const patient = await findOrCreatePatient({
        clinic_id: clinicId,
        name: name.trim(),
        phone: phoneNumber.trim(),
      });
      toast.success(t('patients.added'));
      onSaved(patient);
    } catch (err) {
      const msg = err?.message || '';
      if (msg.includes('policy') || msg.includes('permission')) {
        toast.error(t('common.rlsError'));
      } else {
        toast.error(t('common.error'));
      }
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
        <div className="p-6 border-b border-gray-100 dark:border-gray-700/30">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('patients.addPatient')}</h3>
        </div>

        <div className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.name')}</label>
            <input type="text" value={name} onChange={e => setName(e.target.value)} autoFocus
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.phone')}</label>
            <input type="text" value={phoneNumber} onChange={e => setPhoneNumber(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
          </div>
        </div>

        <div className="p-6 border-t border-gray-100 dark:border-gray-700/30 flex gap-3">
          <motion.button
            type="button"
            onClick={handleSave}
            disabled={submitting || !name.trim()}
            {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
            className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
          >
            {submitting ? t('common.saving') : t('common.saveChanges')}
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
      </motion.div>
    </motion.div>
  );
}