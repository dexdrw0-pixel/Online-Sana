// TreatmentPlanEditor — structured plan workflow in one screen:
// header (patient + doctor) → diagnosis → line items → notes → live financial
// rail → status actions → payments → history → PDF preview/print.
// Used for both new plans and editing (from Plans page, profile, timeline).
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
  fetchPlan, createPlanFull, updatePlanFull, fetchPlanHistory,
  addPlanItem, updatePlanItem, deletePlanItem,
} from '../api';
import { getDoctors, fetchDoctors } from '../data/doctorsData';
import { useAuth } from '../context/AuthContext';
import { PLAN_TRANSITIONS, clinicCurrency, normalizeItemPrice } from '../lib/planning';
import { formatCurrency } from '../utils/formatCurrency';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { balanceTextClass } from '../lib/balanceColor';
import TreatmentPlanPreview from './TreatmentPlanPreview';
import toast from 'react-hot-toast';

function emptyItem() {
  return { id: null, description: '', unit_price: '', _deleted: false };
}

export default function TreatmentPlanEditor({ planId, patientId, patientName, doctorId, onClose, onSaved }) {
  const { t } = useTranslation();
  const { clinic } = useAuth();
  const currency = clinicCurrency(clinic);
  const reduced = useReducedMotion();
  const isNew = !planId;

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [plan, setPlan] = useState(null);
  const [doctors, setDoctors] = useState(() => getDoctors());

  const [selDoctor, setSelDoctor] = useState(doctorId || '');
  const [diagnosis, setDiagnosis] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState([emptyItem()]);
  const [history, setHistory] = useState([]);
  const [showPreview, setShowPreview] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    fetchDoctors().then((list) => setDoctors(list || [])).catch(() => {});
  }, []);

  const load = async (id) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [full, hist] = await Promise.all([
        fetchPlan(id),
        fetchPlanHistory(id),
      ]);
      setPlan(full);
      setSelDoctor(full.doctor_id || '');
      setDiagnosis(full.diagnosis || '');
      setNotes(full.notes || '');
      setItems((full.items || []).map((it) => ({ ...it, _deleted: false })));
      setHistory(hist);
    } catch (err) {
      setLoadError(t('treatmentPlan.loadError'));
      toast.error(err?.message || t('common.error'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isNew) load(planId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId]);

  const setItem = (idx, patch) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };
  const removeItem = (idx) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, _deleted: true } : it)));
  };

  const saveAll = async (statusOverride) => {
    if (!diagnosis.trim()) {
      toast.error(t('treatmentPlan.diagnosisRequired'));
      return null;
    }
    setSaving(true);
    try {
      if (isNew) {
        const created = await createPlanFull({
          patient_id: patientId,
          doctor_id: selDoctor || null,
          diagnosis: diagnosis.trim(),
          status: 'In Progress',
          notes: notes.trim(),
          items: items
            .filter((it) => !it._deleted && String(it.description || '').trim())
            .map((it) => ({
              description: String(it.description).trim(),
              unit_price: normalizeItemPrice(it.unit_price),
            })),
        });
        toast.success(t('treatmentPlan.created'));
        onSaved?.(created);
        return created;
      }
      // Persist item diff: deletes, updates, creates.
      for (const it of items.filter((it) => it._deleted && it.id)) {
        await deletePlanItem(it.id);
      }
      for (const it of items.filter((it) => !it._deleted && it.id)) {
        await updatePlanItem(it.id, {
          description: String(it.description || '').trim(),
          unit_price: normalizeItemPrice(it.unit_price),
        });
      }
      for (const it of items.filter((it) => !it._deleted && !it.id && String(it.description || '').trim())) {
        await addPlanItem(plan.id, {
          description: String(it.description).trim(),
          unit_price: normalizeItemPrice(it.unit_price),
        });
      }
      const patch = {
        diagnosis: diagnosis.trim(),
        notes: notes.trim(),
        doctor_id: selDoctor || null,
      };
      if (statusOverride) patch.status = statusOverride;
      const updated = await updatePlanFull(plan.id, patch);
      toast.success(t('treatmentPlan.saved'));
      await load(plan.id);
      onSaved?.(updated);
      return updated;
    } catch (err) {
      toast.error(err?.message || t('common.error'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (next) => {
    if (next === 'Cancelled' && !confirm(t('treatmentPlan.cancelConfirm'))) return;
    await saveAll(next);
  };

  const status = plan?.status || 'In Progress';
  const allowedNext = PLAN_TRANSITIONS[status] || [];
  const statusOptions = allowedNext;

  const activeItems = items.filter((it) => !it._deleted && String(it.description || '').trim());
  const planTotal = activeItems.reduce((sum, it) => sum + normalizeItemPrice(it.unit_price), 0);
  const paidTotal = Number(plan?.paid) || 0;
  const remainingBalance = Math.round((planTotal - paidTotal) * 100) / 100;

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none';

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
        className="relative w-full max-w-4xl bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl max-h-[92vh] overflow-y-auto"
        variants={reduced ? undefined : modalContent}
        initial="hidden"
        animate="visible"
        exit="exit"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30 sticky top-0 bg-white dark:bg-[#1A2235] z-10 rounded-t-2xl">
          <div>
            <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">
              {isNew ? t('treatmentPlan.newTitle') : t('treatmentPlan.editTitle')}
            </h2>
            {patientName && <p className="text-sm text-gray-500 dark:text-gray-400">{patientName}</p>}
          </div>
          <div className="flex items-center gap-2">
            {!isNew && (
              <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700/50 text-gray-600 dark:text-gray-300">
                {t(`treatmentPlan.status_${statusKey(status)}`)}
              </span>
            )}
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
          </div>
        </div>

        {loadError ? (
          <div className="p-6">
            <div className="flex flex-col items-center text-center gap-3 py-8">
              <div className="w-12 h-12 rounded-xl bg-red-50 dark:bg-red-500/10 flex items-center justify-center">
                <svg className="w-6 h-6 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                </svg>
              </div>
              <p className="text-sm text-gray-600 dark:text-gray-300 max-w-sm">{loadError}</p>
              <div className="flex items-center gap-2 mt-1">
                <button
                  onClick={() => load(planId)}
                  className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
                >
                  {t('common.retry')}
                </button>
                <button
                  onClick={onClose}
                  className="px-4 py-2 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 rounded-xl text-sm font-medium hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                >
                  {t('common.close')}
                </button>
              </div>
            </div>
          </div>
        ) : loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-12 bg-gray-100 dark:bg-[#0F1420] rounded-xl animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="p-6">
            <div className="min-w-0 divide-y divide-gray-100 dark:divide-gray-700/40">
              {/* Doctor + Diagnosis header row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-5">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('treatmentPlan.doctor')}</label>
                  <select value={selDoctor} onChange={(e) => setSelDoctor(e.target.value)} className={`${inputCls} cursor-pointer`}>
                    <option value="">{t('treatmentPlan.noDoctor')}</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('treatmentPlan.diagnosis')}</label>
                  <input type="text" value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} className={inputCls} />
                </div>
              </div>

              {/* Procedures card */}
              <div className="py-5">
                <div className="rounded-xl border border-gray-200 dark:border-gray-700/60 bg-gray-50/60 dark:bg-[#0F1420]/60 p-3 sm:p-4">
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{t('treatmentPlan.procedures')}</label>
                    <button
                      type="button"
                      onClick={() => setItems((prev) => [...prev, emptyItem()])}
                      className="text-xs font-medium text-green-600 dark:text-green-400 hover:underline cursor-pointer"
                    >
                      + {t('treatmentPlan.addItem')}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {items.map((it, idx) => {
                      if (it._deleted) return null;
                      return (
                        <div key={it.id || `new-${idx}`} className="p-3 rounded-xl bg-white dark:bg-[#1A2235] border border-gray-200 dark:border-gray-700/60">
                           <div className="flex gap-2">
                            <input
                              type="text"
                              value={it.description}
                              onChange={(e) => setItem(idx, { description: e.target.value })}
                              placeholder={t('treatmentPlan.itemName')}
                              aria-label={t('treatmentPlan.itemName')}
                              className={`${inputCls} flex-1 min-w-0`}
                            />
                            <div className="w-28 shrink-0">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                inputMode="decimal"
                                value={it.unit_price ?? ''}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  const parsed = Number(raw.replace(',', '.'));
                                  if (raw !== '' && (!Number.isFinite(parsed) || parsed < 0)) return;
                                  setItem(idx, { unit_price: raw });
                                }}
                                placeholder="0.00"
                                aria-label={`${t('treatmentPlan.price')} (${currency})`}
                                className={`${inputCls} text-end`}
                              />
                              <p className="mt-1 text-[11px] text-gray-400 text-end">{currency}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeItem(idx)}
                            className="px-2 self-start text-red-500 hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                            aria-label={t('common.delete')}
                          >
                            &times;
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                  </div>
                </div>

              {/* Live financial rail — totals follow the prices being edited. */}
              <div className="py-5">
                <div className="grid grid-cols-3 gap-3">
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#0F1420]/60 border border-gray-100 dark:border-gray-700/40">
                    <p className="text-[11px] uppercase tracking-wide text-gray-400">{t('treatmentPlan.total')}</p>
                    <p className="font-semibold text-gray-800 dark:text-gray-100">{formatCurrency(planTotal, 2, currency)}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#0F1420]/60 border border-gray-100 dark:border-gray-700/40">
                    <p className="text-[11px] uppercase tracking-wide text-gray-400">{t('patientDrawer.totalPaid')}</p>
                    <p className="font-semibold text-green-600 dark:text-green-400">{formatCurrency(paidTotal, 2, currency)}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#0F1420]/60 border border-gray-100 dark:border-gray-700/40">
                    <p className="text-[11px] uppercase tracking-wide text-gray-400">{t('patientDrawer.remainingBalance')}</p>
                    <p className={`font-semibold ${balanceTextClass(planTotal, remainingBalance)}`}>
                      {formatCurrency(remainingBalance, 2, currency)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Notes */}
              <div className="py-5">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('treatmentPlan.notes')}</label>
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} className={`${inputCls} resize-none`} />
              </div>

              {/* History — collapsed by default, latest event as preview */}
              {!isNew && history.length > 0 && (
                <div className="pt-5">
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    className="flex items-center gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 cursor-pointer"
                  >
                    <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform ${showHistory ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                    {t('treatmentPlan.historyToggle', { count: history.length })}
                  </button>
                  {!showHistory && history[0] && (
                    <div className="mt-1.5 text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2 ps-5">
                      <span className="w-1.5 h-1.5 rounded-full bg-gray-300 dark:bg-gray-600 shrink-0" />
                      <span className="truncate">
                        {history[0].from_status ? `${statusLabel(history[0].from_status, t)} → ` : ''}{statusLabel(history[0].to_status, t)}
                        {history[0].changed_at ? ` · ${new Date(history[0].changed_at).toLocaleDateString()}` : ''}
                      </span>
                    </div>
                  )}
                  {showHistory && (
                    <div className="mt-2 space-y-1.5">
                      {history.map((h) => (
                        <div key={h.id} className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-gray-300 dark:bg-gray-600 shrink-0" />
                          <span>
                            {h.from_status ? `${statusLabel(h.from_status, t)} → ` : ''}{statusLabel(h.to_status, t)}
                            {h.changed_by_name ? ` · ${h.changed_by_name}` : ''}
                            {h.changed_at ? ` · ${new Date(h.changed_at).toLocaleDateString()}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

              {/* Actions: one contextual primary, status menu, preview */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => saveAll()}
                  disabled={saving}
                  className="w-full py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
                >
                  {saving ? t('common.saving') : isNew ? t('treatmentPlan.createPlan') : t('common.saveChanges')}
                </button>
                {!isNew && statusOptions.length > 0 && (
                  <label className="block">
                    <span className="sr-only">{t('treatmentPlan.changeStatus')}</span>
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) {
                          const next = e.target.value;
                          e.target.value = '';
                          changeStatus(next);
                        }
                      }}
                      disabled={saving}
                      className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-sm text-gray-600 dark:text-gray-300 outline-none cursor-pointer disabled:opacity-50"
                    >
                      <option value="">{t('treatmentPlan.changeStatus')}…</option>
                      {statusOptions.map((s) => (
                        <option key={s} value={s}>{t(`treatmentPlan.move_${statusKey(s)}`)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {!isNew && (
                  <button
                    type="button"
                    onClick={() => setShowPreview(true)}
                    className="w-full py-2 rounded-xl text-sm font-medium border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                  >
                    {t('treatmentPlan.previewPdf')}
                  </button>
                )}
              </div>
          </div>
        )}
      </motion.div>

      {showPreview && plan && (
        <TreatmentPlanPreview
          planId={plan.id}
          onClose={() => setShowPreview(false)}
        />
      )}
    </motion.div>
  );
}

function statusKey(status) {
  return String(status || 'In Progress').toLowerCase().replace(/\s+/g, '');
}

function statusLabel(status, t) {
  return t(`treatmentPlan.status_${statusKey(status)}`, status);
}
