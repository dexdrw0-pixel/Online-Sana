// Plans — clinic-wide treatment plan list: search, status/doctor filters,
// totals + balance per plan, create (patient picker) and full editor.
import { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Stethoscope, Wallet, Trash2 } from 'lucide-react';
import { fetchClinicPlans, deleteTreatmentPlan } from '../api';
import { getDoctors, fetchDoctors } from '../data/doctorsData';
import { clinicCurrency, planMoney } from '../lib/planning';
import { formatCurrency } from '../utils/formatCurrency';
import { getPatientAvatar } from '../utils/patientAvatars';
import { staggerContainer, cardItem, useReducedMotion } from '../lib/motion';
import { useAuth } from '../context/AuthContext';
import TreatmentPlanEditor from '../components/TreatmentPlanEditor';
import PatientPicker from '../components/PatientPicker';
import StatusBadge from '../components/StatusBadge';
import EmptyState from '../components/EmptyState';
import toast from 'react-hot-toast';

export default function Plans() {
  const { t } = useTranslation();
  const { clinic } = useAuth();
  const reduced = useReducedMotion();
  const currency = clinicCurrency(clinic);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [doctors, setDoctors] = useState(() => getDoctors());
  const [showPicker, setShowPicker] = useState(false);
  const [editor, setEditor] = useState(null); // { planId } | { patientId, patientName } | null

  const load = async () => {
    setLoading(true);
    try {
      setPlans(await fetchClinicPlans({
        status: status || undefined,
        doctor_id: doctorId || undefined,
        q: q.trim() || undefined,
      }));
    } catch {
      setPlans([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDoctors().then((list) => setDoctors(list || [])).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, status, doctorId]);

  const handleDelete = async (id) => {
    if (!confirm(t('patientDrawer.deletePlanConfirm'))) return;
    try {
      await deleteTreatmentPlan(id);
      setPlans((prev) => prev.filter((p) => p.id !== id));
      toast.success(t('patientDrawer.planDeleted'));
    } catch {
      toast.error(t('common.error'));
    }
  };

  const summary = useMemo(() => {
    const total = plans.reduce((s, p) => s + (Number(p.total) || 0), 0);
    const paid = plans.reduce((s, p) => s + (Number(p.paid) || 0), 0);
    return { count: plans.length, total, paid, remaining: total - paid };
  }, [plans]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-800 dark:text-gray-100">{t('plans.title')}</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t('plans.summary', { count: summary.count })} · {t('patientDrawer.remainingBalance')}: {formatCurrency(summary.remaining, 2, currency)}
          </p>
        </div>
        <button
          onClick={() => setShowPicker(true)}
          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium text-sm transition-colors cursor-pointer"
        >
          + {t('plans.newPlan')}
        </button>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('plans.searchPlaceholder')}
          className="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none w-56"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-600 dark:text-gray-300 outline-none cursor-pointer"
        >
          <option value="">{t('plans.allStatuses')}</option>
          {['In Progress', 'Completed', 'Cancelled'].map((s) => (
            <option key={s} value={s}>{t(`treatmentPlan.status_${s.toLowerCase().replace(/\s+/g, '')}`, s)}</option>
          ))}
        </select>
        <select
          value={doctorId}
          onChange={(e) => setDoctorId(e.target.value)}
          className="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-600 dark:text-gray-300 outline-none cursor-pointer"
        >
          <option value="">{t('calendar.allDoctors')}</option>
          {doctors.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-20 bg-gray-100 dark:bg-[#1A2235] rounded-xl animate-pulse" />
          ))}
        </div>
      ) : plans.length === 0 ? (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50">
          <EmptyState icon="inbox" heading={t('plans.empty')} />
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.patient')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('calendar.doctor')}</th>
                  <th className="text-right px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.balance')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.status')}</th>
                  <th className="w-12 px-5 py-3" />
                </tr>
              </thead>
              <motion.tbody variants={!reduced ? staggerContainer : undefined} className="divide-y divide-gray-50 dark:divide-gray-700/20">
                {plans.map((p) => {
                  const money = planMoney(p);
                  const avatar = getPatientAvatar(p.patient_name || '?');
                  return (
                    <motion.tr
                      key={p.id}
                      variants={!reduced ? cardItem : undefined}
                      onClick={() => setEditor({ planId: p.id })}
                      className="group hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div
                            className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                            style={{ backgroundColor: avatar.bg, color: avatar.text }}
                          >
                            {avatar.initials}
                          </div>
                          <div className="min-w-0">
                            <span className="block text-sm font-medium text-[#1C1C1E] dark:text-gray-100 truncate group-hover:underline decoration-gray-300 dark:decoration-gray-600 underline-offset-4">
                              {p.patient_name || '—'}
                            </span>
                            <span className="block text-xs text-gray-400 dark:text-gray-500 truncate">
                              {p.diagnosis || t('patientDrawer.planTitle')}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Stethoscope className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">{p.doctor_name || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Wallet className={`w-4 h-4 shrink-0 ${money.remaining > 0 ? 'text-[#E8604C]' : 'text-green-600 dark:text-green-400'}`} />
                          <span>
                            <span className={`block text-sm font-medium ${money.remaining > 0 ? 'text-[#E8604C]' : money.remaining < 0 ? 'text-amber-600 dark:text-amber-400' : 'text-green-700 dark:text-green-400'}`}>
                              {money.remaining < 0
                                ? `${t('treatmentPlan.overpaid')}: ${formatCurrency(-money.remaining, 2, currency)}`
                                : formatCurrency(money.remaining, 2, currency)}
                            </span>
                            <span className="block text-[11px] text-gray-400 dark:text-gray-500">
                              {t('treatmentPlan.total')}: {formatCurrency(money.total, 2, currency)}
                            </span>
                          </span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={p.status}>
                          {t(`treatmentPlan.status_${String(p.status).toLowerCase().replace(/\s+/g, '')}`, p.status)}
                        </StatusBadge>
                      </td>
                      <td className="px-5 py-3.5">
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDelete(p.id); }}
                          title={t('common.delete')}
                          className="p-1.5 rounded-lg text-gray-300 dark:text-gray-600 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </motion.tr>
                  );
                })}
              </motion.tbody>
            </table>
          </div>
        </div>
      )}

      <AnimatePresence>
        {showPicker && (
          <PatientPicker
            onClose={() => setShowPicker(false)}
            onSelect={({ patient }) => {
              setShowPicker(false);
              if (patient) setEditor({ patientId: patient.id, patientName: patient.name });
            }}
          />
        )}
        {editor && (
          <TreatmentPlanEditor
            planId={editor.planId}
            patientId={editor.patientId}
            patientName={editor.patientName}
            onClose={() => { setEditor(null); load(); }}
            onSaved={(created) => {
              if (created?.id) setEditor({ planId: created.id });
              else load();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
