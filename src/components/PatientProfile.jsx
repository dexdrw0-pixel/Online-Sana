import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
  Calendar, Clock, StickyNote, ClipboardList,
  Wallet, Banknote, CalendarDays, FileText,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  fetchPatientAppointments,
  fetchPatientDetail,
  fetchTreatmentPlans,
  deleteTreatmentPlan,
  fetchPatientNotes,
  deletePatientNote,
  fetchPatientFiles,
  deletePatientFile,
  getPatientFileUrl,
  fetchPatientGroup,
  findPatientByAppointment,
  fetchPayments,
  voidPayment,
  emitPaymentsChanged,
} from '../api';
import { apiFetch } from '../lib/apiClient';
import { getPatientAvatar } from '../utils/patientAvatars';
import { formatCurrency } from '../utils/formatCurrency';
import { useReducedMotion } from '../lib/motion';
import { getServiceName } from '../data/servicesData';
import toast from 'react-hot-toast';
import TreatmentPlanEditor from './TreatmentPlanEditor';
import RecordPaymentModal from './RecordPaymentModal';
import PatientNoteModal from './PatientNoteModal';
import PatientFileUpload from './PatientFileUpload';
import PatientEditModal from './PatientEditModal';
import PatientTimeline from './PatientTimeline';
import { planMoney, clinicCurrency } from '../lib/planning';
import StatusBadge from './StatusBadge';
import InfoRow from './InfoRow';
import CardActions from './CardActions';

function SkeletonPulse({ className }) {
  return <div className={`bg-gray-200 dark:bg-gray-700 rounded animate-pulse ${className}`} />;
}

function EditHintIcon() {
  return (
    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#4CD964]/15 text-[#16a34a] dark:bg-[#6BD879]/20 dark:text-[#6BD879]">
      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
      </svg>
    </span>
  );
}

export default function PatientProfile({ appointment, onClose, onUpdate }) {
  const { t } = useTranslation();
  const { clinic, clinicId } = useAuth();
  const currency = clinicCurrency(clinic);
  const reduced = useReducedMotion();

  const [tab, setTab] = useState('overview');
  const [patientData, setPatientData] = useState(null);
  const [appointmentsHistory, setAppointmentsHistory] = useState([]);
  const [treatmentPlans, setTreatmentPlans] = useState([]);
  const [patientNotes, setPatientNotes] = useState([]);
  const [patientFiles, setPatientFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);

  const [planEditor, setPlanEditor] = useState(null); // { planId } | { patientId, patientName } | null
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [editingNote, setEditingNote] = useState(null);
  const [showFileUpload, setShowFileUpload] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editAppointment, setEditAppointment] = useState(null);
  const [groupIds, setGroupIds] = useState([]);
  const [paymentEvents, setPaymentEvents] = useState([]);
  const [payModal, setPayModal] = useState(null); // { ownerType, ownerId, appointmentId, remaining }

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  const loadPatient = useCallback(async () => {
    if (!appointment) return;
    setLoading(true);
    try {
      let patient = null;
      if (appointment.patient_id) {
        patient = await apiFetch(`/patients/${appointment.patient_id}`);
      } else {
        patient = await findPatientByAppointment({
          clinic_id: appointment.clinic_id,
          phone: appointment.phone_number,
          name: appointment.name,
        });
      }
      if (patient) {
        setPatientData(patient);
        const groupIds = await fetchPatientGroup({ clinic_id: appointment.clinic_id, patientId: patient.id, phone: patient.phone_number });
        setGroupIds(groupIds);
        const [appts, plans, notes, files, pays] = await Promise.all([
          fetchPatientAppointments(groupIds),
          fetchTreatmentPlans(groupIds),
          fetchPatientNotes(groupIds),
          fetchPatientFiles(groupIds),
          Promise.all(groupIds.map((id) => fetchPayments({ patient_id: id }))).then((lists) => {
            const seen = new Set();
            return lists.flat().filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
          }),
        ]);
        setAppointmentsHistory(appts);
        setTreatmentPlans(plans);
        setPatientNotes(notes);
        setPatientFiles(files);
        setPaymentEvents(pays);
      } else {
        setGroupIds([]);
        setAppointmentsHistory([]);
        setTreatmentPlans([]);
        setPatientNotes([]);
        setPatientFiles([]);
        setPaymentEvents([]);
      }
    } catch (e) {
      console.error('[PatientProfile] load error:', e);
    } finally {
      setLoading(false);
    }
  }, [appointment?.appointment_id, appointment?.patient_id, appointment?.clinic_id, appointment?.phone_number]);

  useEffect(() => {
    loadPatient();
  }, [loadPatient]);

  const reloadPlans = async () => {
    if (!patientData?.id) return;
    const groupIds = await fetchPatientGroup({ clinic_id: patientData.clinic_id, patientId: patientData.id, phone: patientData.phone_number });
    const plans = await fetchTreatmentPlans(groupIds);
    setTreatmentPlans(plans);
  };

  const reloadPayments = async () => {
    if (!patientData?.id) return;
    const ids = await fetchPatientGroup({ clinic_id: patientData.clinic_id, patientId: patientData.id, phone: patientData.phone_number });
    const lists = await Promise.all(ids.map((id) => fetchPayments({ patient_id: id })));
    const seen = new Set();
    setPaymentEvents(lists.flat().filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true))));
    // Refresh appointment totals (server keeps them in sync with payments).
    const appts = await fetchPatientAppointments(ids);
    setAppointmentsHistory(appts);
  };

  const handleVoidPayment = async (paymentId) => {
    if (!confirm(t('payments.voidConfirm'))) return;
    try {
      await voidPayment(paymentId);
      await reloadPayments();
      emitPaymentsChanged();
      toast.success(t('payments.voided'));
    } catch {
      toast.error(t('common.error'));
    }
  };

  const reloadNotes = async () => {
    if (!patientData?.id) return;
    const groupIds = await fetchPatientGroup({ clinic_id: patientData.clinic_id, patientId: patientData.id, phone: patientData.phone_number });
    const notes = await fetchPatientNotes(groupIds);
    setPatientNotes(notes);
  };

  const reloadFiles = async () => {
    if (!patientData?.id) return;
    const groupIds = await fetchPatientGroup({ clinic_id: patientData.clinic_id, patientId: patientData.id, phone: patientData.phone_number });
    const files = await fetchPatientFiles(groupIds);
    setPatientFiles(files);
  };

  const handleDeletePlan = async (planId) => {
    if (!confirm(t('patientDrawer.deletePlanConfirm'))) return;
    try {
      await deleteTreatmentPlan(planId);
      setTreatmentPlans(prev => prev.filter(p => p.id !== planId));
      toast.success(t('patientDrawer.planDeleted'));
    } catch {
      toast.error(t('common.error'));
    }
  };

  const handleDeleteNote = async (noteId) => {
    if (!confirm(t('patientDrawer.deleteNoteConfirm'))) return;
    try {
      await deletePatientNote(noteId);
      setPatientNotes(prev => prev.filter(n => n.id !== noteId));
      toast.success(t('patientDrawer.noteDeleted'));
    } catch {
      toast.error(t('common.error'));
    }
  };

  const handleDeleteFile = async (file) => {
    if (!confirm(t('patientDrawer.deleteFileConfirm'))) return;
    try {
      await deletePatientFile(file.id);
      setPatientFiles(prev => prev.filter(f => f.id !== file.id));
      toast.success(t('patientDrawer.fileDeleted'));
    } catch {
      toast.error(t('common.error'));
    }
  };

  const openTimelineAppointment = async (appointmentId) => {
    try {
      const appt = await fetchPatientDetail(appointmentId);
      if (appt) { setEditAppointment(appt); setShowEditModal(true); }
    } catch {
      toast.error(t('common.error'));
    }
  };

  const paymentsSummary = appointmentsHistory.reduce((acc, a) => {
    const cost = a.price || 0;
    const paid = a.amount_paid || 0;
    acc.totalCost += cost;
    acc.totalPaid += paid;
    acc.remaining += cost - paid;
    return acc;
  }, { totalCost: 0, totalPaid: 0, remaining: 0 });

  const avatar = getPatientAvatar(patientData?.name || appointment?.name);

  const tabs = [
    { key: 'overview', label: t('patientDrawer.overview') },
    { key: 'treatmentPlans', label: t('patientDrawer.treatmentPlans') },
    { key: 'notes', label: t('patientDrawer.notes') },
    { key: 'files', label: t('patientDrawer.files') },
    { key: 'payments', label: t('patientDrawer.payments') },
  ];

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
          {loading ? (
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <SkeletonPulse className="h-6 w-40" />
                <SkeletonPulse className="h-6 w-6 rounded-full" />
              </div>
              <div className="flex gap-3">
                <SkeletonPulse className="h-14 w-14 rounded-full" />
                <div className="space-y-2 flex-1">
                  <SkeletonPulse className="h-4 w-32" />
                  <SkeletonPulse className="h-3 w-24" />
                </div>
              </div>
              <div className="flex gap-2">
                {[1, 2, 3, 4].map(i => <SkeletonPulse key={i} className="h-8 flex-1 rounded-lg" />)}
              </div>
              <div className="space-y-3">
                {[1, 2, 3].map(i => <SkeletonPulse key={i} className="h-16 rounded-xl" />)}
              </div>
            </div>
          ) : (
            <>
              {/* Header */}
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

              {/* Tabs */}
              <div className="flex border-b border-gray-100 dark:border-gray-700/30">
                {tabs.map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => setTab(key)}
                    className={`flex-1 py-3 text-xs font-medium text-center transition-colors cursor-pointer whitespace-nowrap px-1 ${
                      tab === key
                        ? 'text-[#4CD964] dark:text-[#6BD879] border-b-2 border-[#4CD964] dark:border-[#6BD879]'
                        : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Tab content */}
              <div className="p-6 space-y-5">
                {tab === 'overview' && (
                  <div className="space-y-5">
                    {/* Unified chronological history */}
                    <div>
                      <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">{t('timeline.title')}</p>
                      <PatientTimeline
                        groupIds={groupIds}
                        onOpenAppointment={openTimelineAppointment}
                        onOpenPlan={(planId) => setPlanEditor({ planId })}
                        onGoTab={(key) => setTab(key)}
                      />
                    </div>
                    {/* All appointments */}
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">{t('nav.appointments')}</p>
                        <span className="text-xs text-gray-400 dark:text-gray-500">{appointmentsHistory.length}</span>
                      </div>
                      {appointmentsHistory.length === 0 ? (
                        <EmptyTabState icon="document" text={t('calendar.noAppointments')} />
                      ) : (
                        <div className="space-y-3">
                          {appointmentsHistory.map(appt => (
                            <AppointmentCard
                              key={appt.appointment_id}
                              appt={appt}
                              t={t}
                              currency={currency}
                              onClick={() => { setEditAppointment(appt); setShowEditModal(true); }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {tab === 'treatmentPlans' && (
                  <div className="space-y-4">
                    <div className="flex justify-end">
                      <motion.button
                        {...tapProps}
                        onClick={() => setPlanEditor({ patientId: patientData?.id, patientName: patientData?.name || appointment?.name })}
                        className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
                      >
                        + {t('patientDrawer.addPlan')}
                      </motion.button>
                    </div>
                    {treatmentPlans.length === 0 ? (
                      <EmptyTabState icon="clipboard" text={t('patientDrawer.treatmentPlansEmpty')} />
                    ) : (
                      <div className="space-y-3">
                        {treatmentPlans.map(plan => (
                          <PlanCard
                            key={plan.id}
                            plan={plan}
                            t={t}
                            currency={currency}
                            onEdit={() => setPlanEditor({ planId: plan.id })}
                            onDelete={() => handleDeletePlan(plan.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {tab === 'notes' && (
                  <div className="space-y-4">
                    <div className="flex justify-end">
                      <motion.button
                        {...tapProps}
                        onClick={() => { setEditingNote(null); setShowNoteModal(true); }}
                        className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
                      >
                        + {t('patientDrawer.addNote')}
                      </motion.button>
                    </div>
                    {patientNotes.length === 0 ? (
                      <EmptyTabState icon="document" text={t('patientDrawer.notesEmpty')} />
                    ) : (
                      <div className="space-y-3">
                        {patientNotes.map(note => (
                          <NoteCard
                            key={note.id}
                            note={note}
                            t={t}
                            onEdit={() => { setEditingNote(note); setShowNoteModal(true); }}
                            onDelete={() => handleDeleteNote(note.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {tab === 'files' && (
                  <div className="space-y-4">
                    <div className="flex justify-end">
                      <motion.button
                        {...tapProps}
                        onClick={() => setShowFileUpload(true)}
                        className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
                      >
                        + {t('patientDrawer.addFile')}
                      </motion.button>
                    </div>
                    {patientFiles.length === 0 ? (
                      <EmptyTabState icon="upload" text={t('patientDrawer.filesEmpty')} />
                    ) : (
                      <div className="space-y-3">
                        {patientFiles.map(file => (
                          <FileCard key={file.id} file={file} onDelete={() => handleDeleteFile(file)} t={t} />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {tab === 'payments' && (
                  <div className="space-y-5">
                    {appointmentsHistory.length === 0 ? (
                      <EmptyTabState icon="document" text={t('patientDrawer.paymentsEmpty')} />
                    ) : (
                      <>
                        {/* Payment summary */}
                        <div>
                          <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">{t('patientDrawer.paymentSummary')}</p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <StatCard label={t('patientDrawer.totalCost')} value={formatCurrency(paymentsSummary.totalCost, 2, currency)} color="text-[#1C1C1E] dark:text-gray-100" />
                            <StatCard label={t('patientDrawer.totalPaid')} value={formatCurrency(paymentsSummary.totalPaid, 2, currency)} color="text-green-600 dark:text-green-400" />
                            <StatCard
                              label={paymentsSummary.remaining < 0 ? t('treatmentPlan.overpaid') : t('patientDrawer.remainingBalance')}
                              value={formatCurrency(Math.abs(paymentsSummary.remaining), 2, currency)}
                              color={paymentsSummary.remaining > 0 ? 'text-orange-500' : paymentsSummary.remaining < 0 ? 'text-amber-600 dark:text-amber-400' : 'text-green-600 dark:text-green-400'}
                            />
                          </div>
                        </div>

                        {/* Per-visit balances + record */}
                        <div>
                          <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">{t('patientDrawer.paymentHistory')}</p>
                          <div className="space-y-3">
                            {appointmentsHistory.map(appt => (
                              <PaymentCard
                                key={appt.appointment_id}
                                appt={appt}
                                t={t}
                                currency={currency}
                                onClick={() => { setEditAppointment(appt); setShowEditModal(true); }}
                                onRecord={() => setPayModal({
                                  ownerType: 'appointment',
                                  ownerId: appt.id,
                                  appointmentId: appt.id,
                                  remaining: Math.max(0, (appt.price || 0) - (appt.amount_paid || 0)),
                                })}
                              />
                            ))}
                          </div>
                        </div>

                        {/* Received payments (single source of truth) */}
                        {paymentEvents.length > 0 && (
                          <div>
                            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">{t('payments.receivedTitle')}</p>
                            <div className="space-y-2">
                              {paymentEvents.map(p => {
                                const voided = !!p.voided_at;
                                return (
                                  <div
                                    key={p.id}
                                    title={voided ? t('payments.excludedNote') : undefined}
                                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                                      voided
                                        ? 'bg-gray-100/70 dark:bg-gray-800/40 border-gray-200 dark:border-gray-700/40 opacity-70'
                                        : 'bg-gray-50 dark:bg-[#0F1420] border-gray-100 dark:border-gray-700/30'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <p className={`font-semibold ${voided ? 'line-through text-gray-400 dark:text-gray-500' : 'text-gray-700 dark:text-gray-200'}`}>
                                        {formatCurrency(p.amount, 2, currency)}
                                        <span className="font-normal text-gray-400 dark:text-gray-500"> · {p.method}</span>
                                        {voided && (
                                          <span className="ms-1.5 inline-block px-1.5 py-px rounded-full bg-gray-300 dark:bg-gray-600 text-gray-600 dark:text-gray-300 text-[10px] font-medium align-middle" style={{ textDecoration: 'none' }}>
                                            {t('payments.voidedBadge')}
                                          </span>
                                        )}
                                      </p>
                                      <p className="text-gray-400 dark:text-gray-500 truncate">
                                        {p.paid_at ? new Date(p.paid_at).toLocaleDateString() : ''}{p.note ? ` · ${p.note}` : ''}
                                        {voided ? ` · ${t('payments.excludedNote')}` : ''}
                                      </p>
                                    </div>
                                    {!voided && (
                                      <button
                                        onClick={() => handleVoidPayment(p.id)}
                                        className="px-2.5 py-1 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 text-[11px] font-medium hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors shrink-0 cursor-pointer"
                                      >
                                        {t('payments.void')}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Modals */}
          <AnimatePresence>
            {planEditor && (
              <TreatmentPlanEditor
                planId={planEditor.planId}
                patientId={planEditor.patientId || patientData?.id}
                patientName={planEditor.patientName || patientData?.name || appointment?.name}
                onClose={() => { setPlanEditor(null); reloadPlans(); }}
                onSaved={(created) => {
                  if (created?.id) setPlanEditor({ planId: created.id });
                  else { setPlanEditor(null); reloadPlans(); }
                }}
              />
            )}
            {showNoteModal && (
              <PatientNoteModal
                note={editingNote}
                patientId={patientData?.id}
                clinicId={clinicId}
                onClose={() => { setShowNoteModal(false); setEditingNote(null); }}
                onSaved={() => { setShowNoteModal(false); setEditingNote(null); reloadNotes(); }}
              />
            )}
            {showFileUpload && (
              <PatientFileUpload
                patientId={patientData?.id}
                clinicId={clinicId}
                onClose={() => setShowFileUpload(false)}
                onUploaded={() => { setShowFileUpload(false); reloadFiles(); }}
              />
            )}
            {showEditModal && editAppointment && (
              <PatientEditModal
                appointment={editAppointment}
                patientData={patientData}
                onClose={() => { setShowEditModal(false); setEditAppointment(null); }}
                onSaved={() => { setShowEditModal(false); setEditAppointment(null); loadPatient(); onUpdate(); }}
              />
            )}
            {payModal && (
              <RecordPaymentModal
                ownerType={payModal.ownerType}
                ownerId={payModal.ownerId}
                appointmentId={payModal.appointmentId}
                patientName={patientData?.name || appointment?.name}
                remaining={payModal.remaining}
                onClose={() => setPayModal(null)}
                onSaved={async () => { setPayModal(null); await reloadPayments(); }}
              />
            )}
          </AnimatePresence>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}

function AppointmentCard({ appt, t, currency, onClick }) {
  const remaining = (appt.price || 0) - (appt.amount_paid || 0);
  return (
    <div
      onClick={onClick}
      className="group p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30 cursor-pointer transition-colors hover:bg-gray-100 dark:hover:bg-[#1A2235]"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <Calendar className="w-[18px] h-[18px] text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 truncate">{getServiceName(appt.service_requested) || appt.service_requested || '—'}</p>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{appt.appointment_date} · {appt.appointment_time}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <StatusBadge status={appt.status}><span className="capitalize">{appt.status}</span></StatusBadge>
        </div>
      </div>
      <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700/30 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <InfoRow variant="inline" icon={Clock} value={appt.appointment_time || '—'} />
          <InfoRow variant="inline" icon={Banknote} value={formatCurrency(appt.price || 0, 2, currency)} />
        </div>
        <span className={`text-xs font-medium shrink-0 flex items-center gap-1 ${remaining > 0 ? 'text-orange-500' : 'text-green-600 dark:text-green-400'}`}>
          <Wallet className="w-3.5 h-3.5" />
          {t('patients.balance')}: {formatCurrency(remaining, 2, currency)}
        </span>
      </div>
    </div>
  );
}

function PaymentCard({ appt, t, currency, onClick, onRecord }) {
  const cost = appt.price || 0;
  const paid = appt.amount_paid || 0;
  const remaining = cost - paid;
  const payStatus = remaining <= 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid';
  const payLabel = payStatus === 'Paid'
    ? t('patientDrawer.paid')
    : payStatus === 'Partially Paid'
      ? t('patientDrawer.partiallyPaid')
      : t('patientDrawer.unpaid');
  return (
    <div
      onClick={onClick}
      className="group p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30 cursor-pointer transition-colors hover:bg-gray-100 dark:hover:bg-[#1A2235]"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <Wallet className="w-[18px] h-[18px] text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 truncate">{getServiceName(appt.service_requested) || appt.service_requested || '—'}</p>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5 flex items-center gap-1.5">
              <CalendarDays className="w-3.5 h-3.5" />
              {appt.appointment_date || '—'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-150"><EditHintIcon /></span>
          <StatusBadge status={payStatus}>{payLabel}</StatusBadge>
        </div>
      </div>
      <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700/30 grid grid-cols-2 gap-3">
        <InfoRow icon={Banknote} label={t('patientDrawer.totalCost')} value={formatCurrency(cost, 2, currency)} />
        <InfoRow icon={Wallet} label={t('patientDrawer.totalPaid')} value={formatCurrency(paid, 2, currency)} valueClass="text-green-600 dark:text-green-400" />
        <InfoRow icon={CalendarDays} label={t('patientDrawer.remainingBalance')} value={formatCurrency(remaining, 2, currency)} valueClass={remaining > 0 ? 'text-orange-500' : 'text-green-600 dark:text-green-400'} />
      </div>
      {onRecord && remaining > 0 && (
        <button
          onClick={(e) => { e.stopPropagation(); onRecord(); }}
          className="mt-3 w-full py-2 rounded-xl text-xs font-medium bg-green-600 hover:bg-green-700 text-white transition-colors cursor-pointer"
        >
          {t('payments.record')}
        </button>
      )}
    </div>
  );
}

function PlanCard({ plan, t, currency, onEdit, onDelete }) {
  const planLabel = t(`treatmentPlan.status_${String(plan.status || 'In Progress').toLowerCase().replace(/\s+/g, '')}`, plan.status);
  const money = planMoney(plan);
  return (
    <div
      onClick={onEdit}
      className="group p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30 cursor-pointer transition-colors hover:bg-gray-100 dark:hover:bg-[#1A2235]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <ClipboardList className="w-[18px] h-[18px] text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 truncate">{plan.diagnosis || t('patientDrawer.planTitle')}</p>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{t('patientDrawer.treatmentPlan')}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-150"><EditHintIcon /></span>
          <StatusBadge status={plan.status}>{planLabel}</StatusBadge>
        </div>
      </div>

      {plan.procedures && (
        <p className="mt-3 text-sm text-gray-600 dark:text-gray-300 leading-relaxed line-clamp-3">{plan.procedures}</p>
      )}

      {plan.notes && (
        <div className="mt-3 p-3 rounded-lg bg-white dark:bg-[#1A2235] border border-gray-100 dark:border-gray-700/30 flex gap-2.5">
          <StickyNote className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0 mt-0.5" />
          <p className="text-xs text-gray-500 dark:text-gray-400 whitespace-pre-wrap line-clamp-3">{plan.notes}</p>
        </div>
      )}

      {(money.total > 0 || money.paid > 0) && (
        <div className="mt-3 flex items-center gap-3 text-xs">
          <span className="text-gray-500 dark:text-gray-400">
            {t('treatmentPlan.total')}: <span className="font-semibold text-gray-700 dark:text-gray-200">{formatCurrency(money.total, 2, currency)}</span>
          </span>
          <span className={`font-semibold ${money.remaining > 0 ? 'text-orange-500' : 'text-green-600 dark:text-green-400'}`}>
            {t('patientDrawer.remainingBalance')}: {formatCurrency(money.remaining, 2, currency)}
          </span>
        </div>
      )}

      <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700/30 flex items-center justify-between gap-2">
        <InfoRow variant="inline" icon={CalendarDays} value={new Date(plan.created_at).toLocaleDateString()} />
        <CardActions
          onEdit={onEdit}
          onDelete={onDelete}
          editLabel={t('common.edit')}
          deleteLabel={t('common.delete')}
        />
      </div>
    </div>
  );
}

function NoteCard({ note, t, onEdit, onDelete }) {
  return (
    <div
      onClick={onEdit}
      className="group p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30 cursor-pointer transition-colors hover:bg-gray-100 dark:hover:bg-[#1A2235]"
    >
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
          <span className="text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">{t('patientDrawer.noteText')}</span>
        </div>
        <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-150"><EditHintIcon /></span>
      </div>
      <p className="text-sm text-[#1C1C1E] dark:text-gray-100 whitespace-pre-wrap line-clamp-5">{note.note_text}</p>
      <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700/30 flex items-center justify-between gap-2">
        <InfoRow variant="inline" icon={CalendarDays} value={new Date(note.created_at).toLocaleDateString()} />
        <CardActions
          onEdit={onEdit}
          onDelete={onDelete}
          editLabel={t('common.edit')}
          deleteLabel={t('common.delete')}
        />
      </div>
    </div>
  );
}

function StatCard({ label, value, color }) {
  return (
    <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{label}</p>
    </div>
  );
}

function EmptyTabState({ icon, text }) {
  const iconPaths = {
    clipboard: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />,
    document: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />,
    upload: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />,
  };

  return (
    <div className="py-8 text-center text-sm text-gray-400 dark:text-gray-500">
      <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-[#0F1420] flex items-center justify-center mx-auto mb-3">
        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          {iconPaths[icon] || iconPaths.document}
        </svg>
      </div>
      <p>{text}</p>
    </div>
  );
}

function FileCard({ file, onDelete, t }) {
  const [url, setUrl] = useState(null);
  const isImage = file.file_type?.startsWith('image/');
  const isPdf = file.file_type === 'application/pdf';

  useEffect(() => {
    if (file.file_url) {
      getPatientFileUrl(file.file_url).then(setUrl);
    }
  }, [file.file_url]);

  const formatSize = (bytes) => {
    if (!bytes) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-lg bg-gray-200 dark:bg-gray-700 flex items-center justify-center shrink-0 overflow-hidden">
          {isImage && url ? (
            <img src={url} alt={file.file_name} className="w-full h-full object-cover" />
          ) : isPdf ? (
            <svg className="w-5 h-5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
          ) : (
            <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{file.file_name}</p>
          <div className="flex items-center gap-2 text-[11px] text-gray-400 mt-0.5">
            <span>{formatSize(file.file_size)}</span>
            <span>&middot;</span>
            <span>{new Date(file.created_at).toLocaleDateString()}</span>
          </div>
        </div>
        <div className="flex gap-1 shrink-0">
          {url && isImage && (
            <a href={url} target="_blank" rel="noopener noreferrer" className="px-2 py-1 text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer">{t('patientDrawer.preview')}</a>
          )}
          {url && isPdf && (
            <a href={url} target="_blank" rel="noopener noreferrer" className="px-2 py-1 text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer">{t('patientDrawer.open')}</a>
          )}
          {url && (
            <a href={url} download={file.file_name} className="px-2 py-1 text-xs text-gray-500 hover:underline cursor-pointer">{t('patientDrawer.download')}</a>
          )}
          <button onClick={onDelete} className="px-2 py-1 text-xs text-red-500 hover:underline cursor-pointer">{t('common.delete')}</button>
        </div>
      </div>
    </div>
  );
}
