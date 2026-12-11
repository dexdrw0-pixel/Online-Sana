import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { User, Phone, Calendar, Clock, Activity, Stethoscope, Banknote } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { bookAppointment } from '../api';
import { pushNotification } from '../hooks/useNotifications';
import { getDoctors } from '../data/doctorsData';
import { getServices } from '../data/servicesData';
import DatePicker from './DatePicker';
import TimePicker from './TimePicker';
import { todayLocal } from '../utils/dates';
import toast from 'react-hot-toast';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';

export default function AddAppointmentForm({ onClose, onSuccess, prefill, defaultDuration, existingPatient, onBackToPicker }) {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const doctors = getDoctors().filter(d => d.is_active !== false);
  const services = getServices();

  const [formErrors, setFormErrors] = useState({});
  const patientId = existingPatient?.id || null;

  const [form, setForm] = useState(() => ({
    name: existingPatient?.name || '',
    phone_number: existingPatient?.phone_number || '',
    appointment_date: prefill?.date || todayLocal(),
    appointment_time: prefill?.time || '',
    service_requested: prefill?.serviceId || '',
    price: '',
    doctor: prefill?.doctorId || (doctors.length > 0 ? doctors[0].id : ''),
  }));

  const handleServiceChange = (e) => {
    const id = e.target.value;
    const svc = services.find(s => s.id === id);
    setForm({
      ...form,
      service_requested: id,
      price: svc ? String(svc.price) : '',
    });
  };

  const selectedService = services.find(s => s.id === form.service_requested);
  const [submitting, setSubmitting] = useState(false);
  const [conflictSlots, setConflictSlots] = useState(null);
  const reduced = useReducedMotion();

  const handleSubmit = async (e) => {
    e.preventDefault();
    const errors = {};
    if (!form.name.trim()) errors.name = t('common.required');
    if (!form.appointment_date) errors.appointment_date = t('common.required');
    if (!form.appointment_time) errors.appointment_time = t('common.required');
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    setConflictSlots(null);
    try {
      const result = await bookAppointment({
        p_clinic_id: clinicId,
        p_doctor_id: form.doctor,
        p_name: form.name,
        p_phone: form.phone_number,
        p_date: form.appointment_date,
        p_time: form.appointment_time,
        p_service: services.find(s => s.id === form.service_requested)?.name || form.service_requested,
        p_price: +form.price,
        p_patient_id: patientId || undefined,
        p_duration: selectedService?.duration || defaultDuration || 30,
      });
      pushNotification(
        t('calendar.newAppointmentNotif'),
        `${form.name}, ${form.appointment_date} at ${form.appointment_time}`
      );
      const apptTime = new Date(`${form.appointment_date}T${form.appointment_time}`);
      if (apptTime > new Date() && apptTime.getTime() - Date.now() <= 60 * 60 * 1000) {
        pushNotification(t('calendar.reminderBody', { name: form.name }), '');
      }
      if (result?.warned_duplicate) {
        toast(t('booking.duplicatePhone', { name: result.matched_patient_name || form.name }), {
          icon: '\u26a0\ufe0f',
          duration: 6000,
        });
      }
      toast.success(t('calendar.appointmentBooked'));
      onSuccess();
    } catch (err) {
      if (err.details?.suggestedSlots?.length > 0) {
        if (err.details.conflictName) {
          toast.error(`${t('calendar.slotUnavailable')}: ${err.details.conflictName} (${err.details.conflictTime}–${err.details.conflictEnd})`);
        }
        setConflictSlots(err.details.suggestedSlots);
      } else if (err.details?.conflictName) {
        toast.error(`${t('calendar.slotUnavailable')}: ${err.details.conflictName} (${err.details.conflictTime}–${err.details.conflictEnd})`);
      } else {
        toast.error(err.message || t('calendar.bookFailed'));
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
            <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('calendar.addAppointment')}</h2>
            <motion.button onClick={onClose} {...tapProps}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</motion.button>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            {existingPatient && (
              <div className="flex items-center justify-between p-3 rounded-xl border border-green-500/40 bg-green-50 dark:bg-green-900/20">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-green-600 dark:text-green-400 font-medium">{t('booking.existing')}</p>
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{existingPatient.name}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{existingPatient.phone_number}</p>
                </div>
                {onBackToPicker && (
                  <motion.button type="button" onClick={onBackToPicker} {...tapProps}
                    className="shrink-0 px-3 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-white dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                    {t('booking.changePatient')}
                  </motion.button>
                )}
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.name')}</label>
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                <input type="text" value={form.name} onChange={e => { setForm({...form, name: e.target.value}); setFormErrors({...formErrors, name: undefined}); }}
                  className={`w-full pl-9 pr-3 py-2 rounded-lg border ${formErrors.name ? 'border-red-400 dark:border-red-500' : 'border-gray-200 dark:border-gray-700'} bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none`} />
              </div>
              {formErrors.name && <p className="mt-1 text-xs text-red-500">{formErrors.name}</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.phone')}</label>
              <div className="relative">
                <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                <input type="text" value={form.phone_number} onChange={e => setForm({...form, phone_number: e.target.value})}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.date')}</label>
                <div className="relative">
                  <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                  <DatePicker
                    value={form.appointment_date}
                    onChange={(v) => { setForm({...form, appointment_date: v}); setFormErrors({...formErrors, appointment_date: undefined}); }}
                    className={`w-full pl-9 pr-3 py-2 rounded-lg border ${formErrors.appointment_date ? 'border-red-400 dark:border-red-500' : 'border-gray-200 dark:border-gray-700'} bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none`}
                  />
                </div>
                {formErrors.appointment_date && <p className="mt-1 text-xs text-red-500">{formErrors.appointment_date}</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.time')}</label>
                <div className="relative">
                  <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                  <TimePicker
                    value={form.appointment_time}
                    onChange={(v) => { setForm({...form, appointment_time: v}); setFormErrors({...formErrors, appointment_time: undefined}); }}
                    className={`w-full pl-9 pr-3 py-2 rounded-lg border ${formErrors.appointment_time ? 'border-red-400 dark:border-red-500' : 'border-gray-200 dark:border-gray-700'} bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none`}
                  />
                </div>
                {formErrors.appointment_time && <p className="mt-1 text-xs text-red-500">{formErrors.appointment_time}</p>}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.service')}</label>
              <div className="relative">
                <Activity className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                <select value={form.service_requested} onChange={handleServiceChange}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required>
                  <option value="">{t('calendar.selectService')}</option>
                  {services.map(s => (
                    <option key={s.id} value={s.id}>{s.name} &mdash; {s.duration}min</option>
                  ))}
                </select>
              </div>
              {selectedService && (
                <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">
                  Duration: {selectedService.duration} min &middot; Price: {new Intl.NumberFormat('en-DZ', { style: 'currency', currency: 'DZD', maximumFractionDigits: 0 }).format(selectedService.price)}
                </p>
              )}
            </div>
            {doctors.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.doctor')}</label>
                <div className="relative">
                  <Stethoscope className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                  <select value={form.doctor} onChange={e => setForm({...form, doctor: e.target.value})}
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required>
                    {doctors.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.price')}</label>
              <div className="relative">
                <Banknote className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500 pointer-events-none" />
                <input type="number" min="0" step="0.01" value={form.price} onChange={e => setForm({...form, price: e.target.value})}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
            </div>

            {conflictSlots && (
              <motion.div
                initial={reduced ? undefined : { opacity: 0, y: -4 }}
                animate={reduced ? undefined : { opacity: 1, y: 0 }}
                className="p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/30 rounded-xl"
              >
                <p className="text-sm font-medium text-amber-800 dark:text-amber-300 mb-2">{t('calendar.slotUnavailableHeading')}</p>
                <ul className="space-y-1">
                  {conflictSlots.map((slot, i) => (
                    <li key={i} className="text-sm text-amber-700 dark:text-amber-400">
                      {slot.date || slot.appointment_date} at {slot.time || slot.appointment_time}
                    </li>
                  ))}
                </ul>
              </motion.div>
            )}

            <div className="flex gap-3 pt-2">
              <motion.button type="submit" disabled={submitting} {...tapProps}
                className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium transition-colors cursor-pointer">
                {submitting ? t('calendar.booking') : t('calendar.bookAppointment')}
              </motion.button>
              <motion.button type="button" onClick={onClose} {...tapProps}
                className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                {t('common.cancel')}
              </motion.button>
            </div>
          </form>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
