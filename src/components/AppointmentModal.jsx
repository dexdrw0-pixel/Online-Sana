import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../lib/apiClient';
import { cancelAppointment, updateAppointment, updatePatient, findOrCreatePatient } from '../api';
import { pushNotification } from '../hooks/useNotifications';
import DatePicker from './DatePicker';
import TimePicker from './TimePicker';
import toast from 'react-hot-toast';
import { formatCurrency } from '../utils/formatCurrency';
import { getDoctors } from '../data/doctorsData';
import { getServiceName } from '../data/servicesData';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { balanceTextClass } from '../lib/balanceColor';
import RecordPaymentModal from './RecordPaymentModal';

export default function AppointmentModal({ appointment, onClose, onUpdate }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => ({
    ...appointment,
    service_requested: getServiceName(appointment?.service_requested) || appointment?.service_requested || '',
  }));
  const [submitting, setSubmitting] = useState(false);
  const [payModal, setPayModal] = useState(false);
  const reduced = useReducedMotion();

  const balance = (form.price || 0) - (form.amount_paid || 0);

  const handleCancel = async () => {
    if (!confirm(t('appointmentModal.cancelConfirm'))) return;
    setSubmitting(true);
    try {
      await cancelAppointment(appointment.appointment_id);
      pushNotification(
        t('appointmentModal.cancelledNotif'),
        `${appointment.name}, ${appointment.appointment_date} at ${appointment.appointment_time}`
      );
      toast.success(t('appointmentModal.cancelledToast'));
      onUpdate();
    } catch {
      toast.error(t('appointmentModal.cancelFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdate = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await updateAppointment({
        p_appointment_id: appointment.appointment_id,
        p_service: form.service_requested,
        p_price: form.price,
        p_date: form.appointment_date,
        p_time: form.appointment_time,
      });

      const patientId = appointment.patient_id;
      if (patientId) {
        await updatePatient(patientId, { name: form.name, phone_number: form.phone_number });
      } else {
        const patient = await findOrCreatePatient({
          clinic_id: appointment.clinic_id,
          name: form.name,
          phone: form.phone_number,
        });
        if (patient?.id) {
          await updatePatient(patient.id, { name: form.name, phone_number: form.phone_number });
          await apiFetch(`/appointments/${appointment.appointment_id}`, {
            method: 'PATCH',
            body: { patient_id: patient.id },
          });
        }
      }

      setForm(prev => ({ ...prev, name: form.name, phone_number: form.phone_number }));
      pushNotification(
        t('appointmentModal.rescheduledNotif'),
        `${form.name}, new time ${form.appointment_date} at ${form.appointment_time}`
      );
      toast.success(t('appointmentModal.updatedToast'));
      setEditing(false);
      onUpdate();
    } catch (err) {
      if (err.details?.conflict) {
        toast.error(t('calendar.slotUnavailable'));
      } else {
        toast.error(t('appointmentModal.updateFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        onClick={onClose}
        variants={!reduced ? modalBackdrop : undefined}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        <motion.div
          className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
          onClick={e => e.stopPropagation()}
          variants={!reduced ? modalContent : undefined}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
            <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">
              {editing ? t('appointmentModal.editTitle') : t('appointmentModal.detailsTitle')}
            </h2>
            <motion.button
              onClick={onClose}
              {...tapProps}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer"
            >
              &times;
            </motion.button>
          </div>

          {editing ? (
            <form onSubmit={handleUpdate} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.name')}</label>
                <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.phone')}</label>
                <input type="text" value={form.phone_number} onChange={e => setForm({...form, phone_number: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.service')}</label>
                <input type="text" value={form.service_requested} onChange={e => setForm({...form, service_requested: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.date')}</label>
                  <DatePicker
                    value={form.appointment_date}
                    onChange={(v) => setForm({...form, appointment_date: v})}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.time')}</label>
                  <TimePicker
                    value={form.appointment_time}
                    onChange={(v) => setForm({...form, appointment_time: v})}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('appointmentModal.price')}</label>
                  <input type="number" value={form.price} onChange={e => setForm({...form, price: +e.target.value})}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('appointmentModal.amountPaid')}</label>
                  <p className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420]/50 text-gray-600 dark:text-gray-300">
                    {formatCurrency(form.amount_paid || 0, 2)}
                  </p>
                  <p className="mt-1 text-[11px] text-gray-400">{t('payments.ledgerOnly')}</p>
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <motion.button type="submit" disabled={submitting} {...tapProps}
                  className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer">
                  {submitting ? t('common.saving') : t('common.saveChanges')}
                </motion.button>
                <motion.button type="button" onClick={() => setEditing(false)} {...tapProps}
                  className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                  {t('common.cancel')}
                </motion.button>
              </div>
            </form>
          ) : (
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.name')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{form.name}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.phone')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{form.phone_number}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('calendar.service')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{getServiceName(form.service_requested) || form.service_requested || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.status')}</p>
                  <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    form.status === 'Booked' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' :
                    form.status === 'Completed' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300' :
                    'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                  }`}>
                    {form.status}
                  </span>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('calendar.doctor')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">
                    {(() => {
                      const doc = getDoctors().find(d => d.id === appointment.doctor);
                      return doc ? doc.name : (appointment.doctor || '—');
                    })()}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.date')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{form.appointment_date}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.time')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{form.appointment_time}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.price')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{formatCurrency(form.price || 0, 2)}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.amountPaid')}</p>
                  <p className="font-medium text-gray-800 dark:text-gray-100">{formatCurrency(form.amount_paid || 0, 2)}</p>
                  <p className="mt-0.5 text-[11px] text-gray-400">{t('payments.ledgerOnly')}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.balance')}</p>
                  <p className={`font-semibold ${balanceTextClass(form.price || 0, balance)}`}>
                    {formatCurrency(balance, 2)}
                  </p>
                </div>
              </div>

              <div className="flex gap-3 pt-4 border-t border-gray-100 dark:border-gray-700/30">
                <motion.button onClick={() => setPayModal(true)} {...tapProps}
                  className="flex-1 py-2.5 border border-green-500 text-green-600 dark:text-green-400 rounded-xl font-medium hover:bg-green-50 dark:hover:bg-green-500/10 transition-colors cursor-pointer">
                  {t('payments.record')}
                </motion.button>
                <motion.button onClick={() => setEditing(true)} {...tapProps}
                  className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium transition-colors cursor-pointer">
                  {t('common.update')}
                </motion.button>
                <motion.button onClick={handleCancel} disabled={submitting} {...tapProps}
                  className="flex-1 py-2.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer">
                  {submitting ? t('common.processing') : t('appointmentModal.cancelAppointment')}
                </motion.button>
              </div>
            </div>
          )}
        </motion.div>
      </motion.div>

      {payModal && (
        <RecordPaymentModal
          ownerType="appointment"
          ownerId={appointment.appointment_id || appointment.id}
          appointmentId={appointment.appointment_id || appointment.id}
          patientName={form.name}
          remaining={Math.max(0, (Number(form.price) || 0) - (Number(form.amount_paid) || 0))}
          onClose={() => setPayModal(false)}
          onSaved={(payment) => {
            setPayModal(false);
            setForm(prev => ({
              ...prev,
              amount_paid: (Number(prev.amount_paid) || 0) + (Number(payment?.amount) || 0),
            }));
            onUpdate();
          }}
        />
      )}
    </AnimatePresence>
  );
}