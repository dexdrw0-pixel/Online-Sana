import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';

export default function DragConfirmModal({ open, appointment, targetDate, targetTime, targetDoctorName, onConfirm, onCancel, submitting }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={onCancel}
          variants={!reduced ? modalBackdrop : undefined}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <motion.div
            className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-sm"
            onClick={e => e.stopPropagation()}
            variants={!reduced ? modalContent : undefined}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="p-6 space-y-4">
              <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">
                {t('calendar.confirmReschedule')}
              </h2>

              {appointment && (
                <div className="text-sm text-gray-600 dark:text-gray-400 space-y-2">
                  <p><span className="font-medium text-gray-800 dark:text-gray-200">{appointment.name}</span></p>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="line-through text-gray-400">{appointment.appointment_date} {appointment.appointment_time}</span>
                    <span className="text-gray-300 dark:text-gray-600">&rarr;</span>
                    <span className="font-semibold text-green-600 dark:text-green-400">{targetDate} {targetTime}</span>
                  </div>
                  {targetDoctorName && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {t('calendar.moveToDoctor', { doctor: targetDoctorName })}
                    </p>
                  )}
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <motion.button
                  onClick={onConfirm}
                  disabled={submitting}
                  {...tapProps}
                  className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer"
                >
                  {submitting ? t('common.loading') : t('common.confirm')}
                </motion.button>
                <motion.button
                  onClick={onCancel}
                  disabled={submitting}
                  {...tapProps}
                  className="flex-1 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                >
                  {t('common.cancel')}
                </motion.button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
