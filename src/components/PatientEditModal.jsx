import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { updatePatient, updateAppointment } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { formatCurrency } from '../utils/formatCurrency';
import { getDoctors } from '../data/doctorsData';
import { getServices } from '../data/servicesData';
import DatePicker from './DatePicker';
import TimePicker from './TimePicker';
import RecordPaymentModal from './RecordPaymentModal';
import toast from 'react-hot-toast';

export default function PatientEditModal({ appointment, patientData, onClose, onSaved }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();

  const doctors = getDoctors().filter(d => d.is_active !== false);
  const services = getServices();

  const [name, setName] = useState(patientData?.name || appointment?.name || '');
  const [phoneNumber, setPhoneNumber] = useState(patientData?.phone_number || appointment?.phone_number || '');
  const [appointmentDate, setAppointmentDate] = useState(appointment?.appointment_date || '');
  const [appointmentTime, setAppointmentTime] = useState(appointment?.appointment_time || '');
  const [doctorId, setDoctorId] = useState(appointment?.doctor || appointment?.doctor_id || '');
  const [serviceId, setServiceId] = useState(appointment?.service_requested || '');
  const [price, setPrice] = useState(appointment?.price || 0);
  const [amountPaid, setAmountPaid] = useState(appointment?.amount_paid || 0);
  const [status, setStatus] = useState(appointment?.status || 'Booked');
  const [submitting, setSubmitting] = useState(false);
  const [payModal, setPayModal] = useState(false);

  const balance = Math.max(0, (+price || 0) - (+amountPaid || 0));

  const handlePriceChange = (val) => {
    setPrice(+val);
  };

  const handleSave = async () => {
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      if (patientData?.id) {
        await updatePatient(patientData.id, { name: name.trim(), phone_number: phoneNumber.trim() });
      }
      if (appointment?.appointment_id) {
        await updateAppointment({
          p_appointment_id: appointment.appointment_id,
          p_date: appointmentDate,
          p_time: appointmentTime,
          p_doctor_id: doctorId || null,
          p_service: serviceId,
          p_price: +price,
          p_status: status,
        });
      }
      toast.success(t('common.saveChanges'));
      onSaved();
    } catch (err) {
      const msg = err?.message || '';
      if (err?.details?.conflict) {
        toast.error(t('calendar.slotUnavailable'));
      } else if (msg.includes('policy') || msg.includes('permission')) {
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
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('common.edit')}</h3>
        </div>

        <div className="p-6 space-y-4">
          {/* Patient info */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.name')}</label>
            <input type="text" value={name} onChange={e => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.phone')}</label>
            <input type="text" value={phoneNumber} onChange={e => setPhoneNumber(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
          </div>

          {/* Appointment info */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.date')}</label>
              <DatePicker value={appointmentDate} onChange={setAppointmentDate}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.time')}</label>
              <TimePicker value={appointmentTime} onChange={setAppointmentTime}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.doctor')}</label>
            <select value={doctorId} onChange={e => setDoctorId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none">
              <option value="">{t('calendar.allDoctors')}</option>
              {doctors.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.service')}</label>
            <select value={serviceId} onChange={e => setServiceId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none">
              <option value="">{t('calendar.selectService')}</option>
              {services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.price')}</label>
              <input type="number" value={price} onChange={e => handlePriceChange(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('appointmentModal.amountPaid')}</label>
              <p className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420]/50 text-gray-600 dark:text-gray-300">
                {formatCurrency(amountPaid || 0, 2)}
              </p>
              <p className="mt-1 text-[11px] text-gray-400">{t('payments.ledgerOnly')}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.balance')}</label>
              <input type="number" value={balance} readOnly
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420]/50 text-gray-500 dark:text-gray-400 outline-none cursor-not-allowed" />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.status')}</label>
            <select value={status} onChange={e => setStatus(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none">
              <option value="Booked">{t('status.booked')}</option>
              <option value="Completed">{t('status.completed')}</option>
              <option value="Cancelled">{t('status.cancelled')}</option>
            </select>
          </div>
        </div>

        <div className="p-6 border-t border-gray-100 dark:border-gray-700/30 flex gap-3">
          <motion.button
            type="button"
            onClick={() => setPayModal(true)}
            {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
            className="flex-1 py-2.5 border border-green-500 text-green-600 dark:text-green-400 rounded-xl font-medium text-sm hover:bg-green-50 dark:hover:bg-green-500/10 transition-colors cursor-pointer"
          >
            {t('payments.record')}
          </motion.button>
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

      {payModal && (
        <RecordPaymentModal
          ownerType="appointment"
          ownerId={appointment?.appointment_id || appointment?.id}
          appointmentId={appointment?.appointment_id || appointment?.id}
          patientName={name}
          remaining={Math.max(0, (+price || 0) - (+amountPaid || 0))}
          onClose={() => setPayModal(false)}
          onSaved={(payment) => {
            setPayModal(false);
            setAmountPaid(prev => (+prev || 0) + (Number(payment?.amount) || 0));
          }}
        />
      )}
    </motion.div>
  );
}
