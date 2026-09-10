// AppointmentQuickActions — click a calendar card, get instant actions without
// opening the full page: open details, complete, cancel, open patient, reschedule.
import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Eye, Check, X, User, Move } from 'lucide-react';
import { cancelAppointment, updateAppointment } from '../api';
import { pushNotification } from '../hooks/useNotifications';
import { getServiceName } from '../data/servicesData';
import { appointmentDuration } from '../lib/planning';
import toast from 'react-hot-toast';

const POP_W = 264;
const POP_H = 300;

export default function AppointmentQuickActions({ appt, x, y, onClose, onOpenDetails, onOpenPatient, onUpdated }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(null);
  const ref = useRef(null);

  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    };
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  if (!appt) return null;
  const isBooked = appt.status === 'Booked';
  const dur = appointmentDuration(appt, 30);
  const left = Math.max(8, Math.min(x, window.innerWidth - POP_W - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - POP_H - 8));

  const doComplete = async () => {
    setBusy('complete');
    try {
      await updateAppointment({ p_appointment_id: appt.appointment_id, p_status: 'Completed' });
      pushNotification(t('appointmentModal.updatedToast'), `${appt.name}`);
      toast.success(t('appointmentModal.updatedToast'));
      onUpdated();
    } catch {
      toast.error(t('appointmentModal.updateFailed'));
    } finally {
      setBusy(null);
    }
  };

  const doCancel = async () => {
    if (!confirm(t('appointmentModal.cancelConfirm'))) return;
    setBusy('cancel');
    try {
      await cancelAppointment(appt.appointment_id);
      pushNotification(t('appointmentModal.cancelledNotif'), `${appt.name}`);
      toast.success(t('appointmentModal.cancelledToast'));
      onUpdated();
    } catch {
      toast.error(t('appointmentModal.cancelFailed'));
    } finally {
      setBusy(null);
    }
  };

  const btn =
    'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer text-start';
  const idle = 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#0F1420]';

  return (
    <AnimatePresence>
      <motion.div
        ref={ref}
        initial={{ opacity: 0, scale: 0.96, y: -4 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: -4 }}
        transition={{ duration: 0.12 }}
        className="fixed z-[70] rounded-xl shadow-xl border border-gray-100 dark:border-gray-700/60 bg-white dark:bg-[#1A2235] p-2"
        style={{ left, top, width: POP_W }}
      >
        <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700/40 mb-1">
          <p className="text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">{appt.name}</p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {getServiceName(appt.service_requested) || appt.service_requested} · {appt.appointment_time} ({dur} {t('calendar.min')})
          </p>
        </div>
        <button onClick={onOpenDetails} className={`${btn} ${idle}`}>
          <Eye className="w-4 h-4 text-gray-400" /> {t('quickActions.openDetails')}
        </button>
        <button onClick={onOpenPatient} className={`${btn} ${idle}`}>
          <User className="w-4 h-4 text-gray-400" /> {t('quickActions.openPatient')}
        </button>
        {isBooked && (
          <>
            <button onClick={doComplete} disabled={!!busy} className={`${btn} ${idle} disabled:opacity-50`}>
              <Check className="w-4 h-4 text-green-600 dark:text-green-400" />
              {busy === 'complete' ? t('common.loading') : t('quickActions.markCompleted')}
            </button>
            <button
              onClick={() => { onClose(); toast(t('quickActions.dragHint'), { duration: 3500 }); }}
              className={`${btn} ${idle}`}
            >
              <Move className="w-4 h-4 text-gray-400" /> {t('quickActions.reschedule')}
            </button>
            <button onClick={doCancel} disabled={!!busy} className={`${btn} text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50`}>
              <X className="w-4 h-4" />
              {busy === 'cancel' ? t('common.loading') : t('quickActions.cancelAppointment')}
            </button>
          </>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
