import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cancelAppointment, updateAppointment, fetchPatientAppointments, updatePatientNotes, findOrCreatePatient, updatePatient, fetchPatientGroup, findPatientByAppointment } from '../api';
import { apiFetch } from '../lib/apiClient';
import { getPatientAvatar } from '../utils/patientAvatars';
import { formatCurrency } from '../utils/formatCurrency';
import { useReducedMotion } from '../lib/motion';
import { balanceTextClass } from '../lib/balanceColor';
import { getServiceName } from '../data/servicesData';
import { getDoctorForAppointment } from '../data/doctorsData';
import DatePicker from './DatePicker';
import TimePicker from './TimePicker';
import RecordPaymentModal from './RecordPaymentModal';
import toast from 'react-hot-toast';

const statusBadgeColors = {
  Booked: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  Completed: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  Cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
};

export default function PatientDrawer({ appointment, onClose, onUpdate }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState('overview');
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const reduced = useReducedMotion();

  const [patientData, setPatientData] = useState(null);
  const [appointmentsHistory, setAppointmentsHistory] = useState([]);
  const [notesText, setNotesText] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [payModal, setPayModal] = useState(false);
  const [paidAmount, setPaidAmount] = useState(appointment?.amount_paid || 0);

  const avatar = getPatientAvatar(appointment?.name);
  const balance = (appointment?.price || 0) - (paidAmount || 0);
  const editBalance = (editForm.price || 0) - (editForm.amount_paid || 0);

  useEffect(() => {
    setEditing(false);
    setPaidAmount(appointment?.amount_paid || 0);
  }, [appointment?.appointment_id, appointment?.amount_paid]);

  useEffect(() => {
    if (!appointment) return;
    let cancelled = false;

    const loadData = async () => {
      setLoadingHistory(true);
      try {
        let patientId = appointment.patient_id;
        let patient = null;

        if (!patientId) {
          patient = await findPatientByAppointment({
            clinic_id: appointment.clinic_id,
            phone: appointment.phone_number,
            name: appointment.name,
          });
        } else {
          patient = await apiFetch(`/patients/${patientId}`);
        }

        if (cancelled) return;

        if (patient) {
          setPatientData(patient);
          setNotesText(patient.notes || '');
          const groupIds = await fetchPatientGroup({ clinic_id: appointment.clinic_id, patientId: patient.id, phone: patient.phone_number });
          const history = await fetchPatientAppointments(groupIds);
          if (!cancelled) setAppointmentsHistory(history);
        } else {
          setPatientData(null);
          setNotesText('');
          if (!cancelled) setAppointmentsHistory([]);
        }
      } catch (e) {
        console.error('[PatientDrawer] load error:', e);
        if (!cancelled) setAppointmentsHistory([]);
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    };

    loadData();
    return () => { cancelled = true; };
  }, [appointment?.appointment_id]);

  const handleStartEdit = () => {
    setEditForm({
      name: appointment?.name || '',
      phone_number: appointment?.phone_number || '',
      service_requested: getServiceName(appointment?.service_requested) || appointment?.service_requested || '',
      status: appointment?.status || 'Booked',
      price: appointment?.price || 0,
      amount_paid: paidAmount || 0,
      appointment_date: appointment?.appointment_date || '',
      appointment_time: appointment?.appointment_time || '',
    });
    setEditing(true);
  };

  const handleEditFormChange = (field, value) => {
    setEditForm(prev => ({ ...prev, [field]: value }));
  };

  const handleSaveEdit = async () => {
    setSubmitting(true);
    try {
      await updateAppointment({
        p_appointment_id: appointment.appointment_id,
        p_service: editForm.service_requested,
        p_status: editForm.status,
        p_price: +editForm.price,
        p_date: editForm.appointment_date,
        p_time: editForm.appointment_time,
      });

      let targetPatientId = patientData?.id;
      if (!targetPatientId) {
        try {
          const patient = await findOrCreatePatient({
            clinic_id: appointment.clinic_id,
            name: editForm.name,
            phone: editForm.phone_number,
          });
          targetPatientId = patient?.id;
          if (patient?.id && !appointment.patient_id) {
            await apiFetch(`/appointments/${appointment.appointment_id}`, {
              method: 'PATCH',
              body: { patient_id: patient.id },
            });
          }
        } catch (e) {
          console.error('[handleSaveEdit] findOrCreatePatient failed:', e);
        }
      }

      if (targetPatientId) {
        await updatePatient(targetPatientId, { name: editForm.name, phone_number: editForm.phone_number });
      }

      setPatientData(prev => prev ? { ...prev, name: editForm.name, phone_number: editForm.phone_number } : prev);
      toast.success(t('common.saveChanges'));
      setEditing(false);
      onUpdate();
    } catch (err) {
      const msg = err?.message || '';
      if (err.details?.conflict) {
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

  const handleCancel = async () => {
    if (!confirm(t('patientDrawer.cancelConfirm'))) return;
    try {
      await cancelAppointment(appointment.appointment_id);
      toast.success(t('patientDrawer.cancelledToast'));
      onUpdate();
    } catch {
      toast.error(t('patientDrawer.cancelFailed'));
    }
  };

  const handleSaveNotes = async () => {
    if (!patientData?.id) return;
    setSavingNotes(true);
    try {
      await updatePatientNotes(patientData.id, notesText);
      toast.success(t('common.saveChanges'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setSavingNotes(false);
    }
  };

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  const totalOutstanding = appointmentsHistory.reduce(
    (sum, a) => sum + (a.price || 0) - (a.amount_paid || 0), 0
  );

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-50 flex justify-end"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
      >
        <div className="absolute inset-0 bg-black/30" />
        <motion.div
          className="relative w-full max-w-lg bg-white dark:bg-[#1A2235] h-full overflow-y-auto shadow-xl"
          onClick={e => e.stopPropagation()}
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ duration: 0.25, ease: 'easeOut' }}
        >
          <div className="p-6 border-b border-gray-100 dark:border-gray-700/30">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('patientDrawer.patientProfile')}</h2>
              <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
            </div>
            <div className="flex items-center gap-4">
              <div
                className="w-14 h-14 rounded-full flex items-center justify-center text-base font-bold shrink-0"
                style={{ backgroundColor: avatar.bg, color: avatar.text }}
              >
                {avatar.initials}
              </div>
              <div>
                <p className="text-base font-semibold text-gray-800 dark:text-gray-100">{patientData?.name || appointment?.name}</p>
                <p className="text-sm text-gray-500 dark:text-gray-400">{patientData?.phone_number || appointment?.phone_number}</p>
              </div>
            </div>
          </div>

          <div className="flex border-b border-gray-100 dark:border-gray-700/30">
            {[t('patientDrawer.overview'), t('patientDrawer.history'), t('patientDrawer.payments'), t('patientDrawer.notes')].map(tabLabel => {
              const tabKey = tabLabel.toLowerCase();
              return (
                <button
                  key={tabKey}
                  onClick={() => setTab(tabKey)}
                  className={`flex-1 py-3 text-xs font-medium text-center transition-colors cursor-pointer ${
                    tab === tabKey
                      ? 'text-[#4CD964] dark:text-[#6BD879] border-b-2 border-[#4CD964] dark:border-[#6BD879]'
                      : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
                  }`}
                >
                  {tabLabel}
                </button>
              );
            })}
          </div>

          <div className="p-6 space-y-5">
            {tab === 'overview' && !editing && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('calendar.service')}</p>
                    <p className="font-medium text-gray-800 dark:text-gray-100">{getServiceName(appointment?.service_requested) || appointment?.service_requested || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.status')}</p>
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium ${
                      appointment?.status === 'Booked' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' :
                      appointment?.status === 'Completed' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300' :
                      'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                    }`}>{appointment?.status}</span>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.date')}</p>
                    <p className="font-medium text-gray-800 dark:text-gray-100">{appointment?.appointment_date || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.time')}</p>
                    <p className="font-medium text-gray-800 dark:text-gray-100">{appointment?.appointment_time || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.price')}</p>
                    <p className="font-medium text-gray-800 dark:text-gray-100">{formatCurrency(appointment?.price || 0, 2)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.amountPaid')}</p>
                    <p className="font-medium text-gray-800 dark:text-gray-100">{formatCurrency(paidAmount, 2)}</p>
                    <p className="mt-0.5 text-[11px] text-gray-400">{t('payments.ledgerOnly')}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-500 uppercase tracking-wide">{t('patients.balance')}</p>
                    <p className={`font-semibold ${balanceTextClass(appointment?.price || 0, balance)}`}>
                      {formatCurrency(balance, 2)}
                    </p>
                  </div>
                </div>

                <div className="pt-4 border-t border-gray-100 dark:border-gray-700/30 space-y-2">
                  <motion.button onClick={() => setPayModal(true)} {...tapProps}
                    className="w-full py-2.5 border border-green-500 text-green-600 dark:text-green-400 rounded-xl font-medium text-sm hover:bg-green-50 dark:hover:bg-green-500/10 transition-colors cursor-pointer">
                    {t('payments.record')}
                  </motion.button>
                  <motion.button onClick={handleStartEdit} {...tapProps}
                    className="w-full py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer">
                    {t('common.edit')}
                  </motion.button>
                  <div className="flex gap-2">
                    <motion.button {...tapProps}
                      className="flex-1 py-2 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                      {t('patientDrawer.sendMessage')}
                    </motion.button>
                    <motion.button
                      onClick={handleCancel}
                      {...tapProps}
                      className="flex-1 py-2 bg-red-500 hover:bg-red-600 text-white rounded-xl text-sm transition-colors cursor-pointer">
                      {t('common.delete')}
                    </motion.button>
                  </div>
                </div>
              </>
            )}

            {tab === 'overview' && editing && (
              <form onSubmit={e => { e.preventDefault(); handleSaveEdit(); }} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.name')}</label>
                  <input type="text" value={editForm.name} onChange={e => handleEditFormChange('name', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.phone')}</label>
                  <input type="text" value={editForm.phone_number} onChange={e => handleEditFormChange('phone_number', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('calendar.service')}</label>
                  <input type="text" value={editForm.service_requested} onChange={e => handleEditFormChange('service_requested', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.status')}</label>
                  <select value={editForm.status} onChange={e => handleEditFormChange('status', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none">
                    <option value="Booked">{t('status.booked')}</option>
                    <option value="Completed">{t('status.completed')}</option>
                    <option value="Cancelled">{t('status.cancelled')}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.date')}</label>
                    <DatePicker value={editForm.appointment_date} onChange={v => handleEditFormChange('appointment_date', v)}
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.time')}</label>
                    <TimePicker value={editForm.appointment_time} onChange={v => handleEditFormChange('appointment_time', v)}
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.price')}</label>
                    <input type="number" value={editForm.price} onChange={e => handleEditFormChange('price', +e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('appointmentModal.amountPaid')}</label>
                    <p className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420]/50 text-gray-600 dark:text-gray-300">
                      {formatCurrency(editForm.amount_paid || 0, 2)}
                    </p>
                    <button type="button" onClick={() => setPayModal(true)}
                      className="mt-1 text-[11px] text-green-600 dark:text-green-400 hover:underline cursor-pointer">
                      {t('payments.record')}
                    </button>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('patients.balance')}</label>
                    <p className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420]/50 text-gray-600 dark:text-gray-300">
                      {formatCurrency(editBalance, 2)}
                    </p>
                  </div>
                </div>
                <p className="text-[11px] text-gray-400">{t('payments.ledgerOnly')}</p>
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
            )}

            {tab === 'history' && (
              <div className="space-y-3">
                {loadingHistory ? (
                  <div className="py-8 text-center text-sm text-gray-400">{t('common.loading')}</div>
                ) : appointmentsHistory.length === 0 ? (
                  <div className="py-8 text-center text-sm text-gray-400 dark:text-gray-500">
                    <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-[#0F1420] flex items-center justify-center mx-auto mb-3">
                      <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    </div>
                    <p>{t('patientDrawer.historyEmpty')}</p>
                  </div>
                ) : (
                  <div className="divide-y divide-gray-50 dark:divide-gray-700/20">
                    {appointmentsHistory.map(appt => (
                      <div key={appt.appointment_id} className="py-3 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-sm font-medium text-gray-800 dark:text-gray-100">
                            {appt.appointment_date}
                          </span>
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            statusBadgeColors[appt.status] || 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                          }`}>
                            {appt.status}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                          <span>{getServiceName(appt.service_requested) || appt.service_requested || '—'}</span>
                          <span>&middot;</span>
                          <span>{appt.appointment_time}</span>
                          {getDoctorForAppointment && (
                            <>
                              <span>&middot;</span>
                              <span>{getDoctorForAppointment(appt)?.name || '—'}</span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'payments' && (
              <div className="space-y-4">
                {loadingHistory ? (
                  <div className="py-8 text-center text-sm text-gray-400">{t('common.loading')}</div>
                ) : appointmentsHistory.length === 0 ? (
                  <div className="py-8 text-center text-sm text-gray-400 dark:text-gray-500">
                    <p>{t('patientDrawer.paymentsEmpty')}</p>
                  </div>
                ) : (
                  <>
                    <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
                      <p className="text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">{t('patientDrawer.totalOutstanding')}</p>
                      <p className={`text-2xl font-bold ${totalOutstanding > 0 ? 'text-orange-500' : 'text-green-600 dark:text-green-400'}`}>
                        {formatCurrency(totalOutstanding, 2)}
                      </p>
                    </div>
                    <div className="divide-y divide-gray-50 dark:divide-gray-700/20">
                      {appointmentsHistory.map(appt => {
                        const apptBalance = (appt.price || 0) - (appt.amount_paid || 0);
                        return (
                          <div key={appt.appointment_id} className="py-3 first:pt-0 last:pb-0">
                            <p className="text-sm font-medium text-gray-800 dark:text-gray-100 mb-1">
                              {appt.appointment_date} <span className="text-xs text-gray-400">{appt.appointment_time}</span>
                            </p>
                            <div className="grid grid-cols-3 gap-2 text-xs">
                              <div>
                                <span className="text-gray-400">{t('patients.price')}</span>
                                <p className="font-medium text-gray-700 dark:text-gray-200">{formatCurrency(appt.price || 0, 2)}</p>
                              </div>
                              <div>
                                <span className="text-gray-400">{t('appointmentModal.amountPaid')}</span>
                                <p className="font-medium text-gray-700 dark:text-gray-200">{formatCurrency(appt.amount_paid || 0, 2)}</p>
                              </div>
                              <div>
                                <span className="text-gray-400">{t('patients.balance')}</span>
                                <p className={`font-medium ${balanceTextClass(appt.price || 0, apptBalance)}`}>
                                  {formatCurrency(apptBalance, 2)}
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === 'notes' && (
              <div className="space-y-4">
                {loadingHistory ? (
                  <div className="py-8 text-center text-sm text-gray-400">{t('common.loading')}</div>
                ) : !patientData ? (
                  <div className="py-8 text-center text-sm text-gray-400 dark:text-gray-500">
                    <p>{t('patientDrawer.notesEmpty')}</p>
                  </div>
                ) : (
                  <>
                    <textarea
                      value={notesText}
                      onChange={e => setNotesText(e.target.value)}
                      rows={8}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-sm text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none resize-none"
                      placeholder={t('patientDrawer.notesPlaceholder')}
                    />
                    <motion.button
                      onClick={handleSaveNotes}
                      disabled={savingNotes}
                      {...tapProps}
                      className="w-full py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
                    >
                      {savingNotes ? t('common.saving') : t('common.saveNote')}
                    </motion.button>
                  </>
                )}
              </div>
            )}
          </div>
        </motion.div>
      </motion.div>

      {payModal && (
        <RecordPaymentModal
          ownerType="appointment"
          ownerId={appointment?.appointment_id || appointment?.id}
          appointmentId={appointment?.appointment_id || appointment?.id}
          patientName={patientData?.name || appointment?.name}
          remaining={Math.max(0, (Number(appointment?.price) || 0) - (paidAmount || 0))}
          onClose={() => setPayModal(false)}
          onSaved={(payment) => {
            const added = Number(payment?.amount) || 0;
            setPayModal(false);
            setPaidAmount(prev => (Number(prev) || 0) + added);
            setEditForm(prev => ({
              ...prev,
              amount_paid: (Number(prev.amount_paid) || 0) + added,
            }));
            onUpdate();
          }}
        />
      )}
    </AnimatePresence>
  );
}
