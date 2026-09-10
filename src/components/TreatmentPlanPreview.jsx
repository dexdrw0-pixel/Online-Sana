// TreatmentPlanPreview — WYSIWYG preview of the printable treatment plan
// document, with Generate PDF (offline printToPDF via main process) and Print.
import { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { fetchPlan, fetchPayments, fetchPlanHistory } from '../api';
import { apiFetch } from '../lib/apiClient';
import { clinicCurrency } from '../lib/planning';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { buildPlanPdfHtml } from '../lib/buildPlanPdfHtml';
import toast from 'react-hot-toast';

const desktop = (typeof window !== 'undefined' && window.sanaDesktop) || null;

export default function TreatmentPlanPreview({ planId, onClose }) {
  const { t, i18n } = useTranslation();
  const { clinic, clinicId } = useAuth();
  const reduced = useReducedMotion();
  const [data, setData] = useState(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [plan, payments, history, clinicRow] = await Promise.all([
          fetchPlan(planId),
          fetchPayments({ owner_type: 'treatment_plan', owner_id: planId }),
          fetchPlanHistory(planId),
          clinicId ? apiFetch(`/clinics/${clinicId}`).catch(() => null) : Promise.resolve(null),
        ]);
        if (live) setData({ plan, payments, history, clinicRow });
      } catch {
        if (live) toast.error(t('common.error'));
      }
    })();
    return () => { live = false; };
  }, [planId, clinicId, t]);

  const html = useMemo(() => {
    if (!data) return '';
    return buildPlanPdfHtml({
      plan: data.plan,
      items: data.plan.items || [],
      payments: data.payments || [],
      history: data.history || [],
      clinic: data.clinicRow || { name: clinic?.name },
      currency: clinicCurrency(clinic),
      locale: i18n.language,
      t,
    });
  }, [data, clinic, i18n.language, t]);

  const fileName = () => {
    const who = (data?.plan?.patient_name || 'plan').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');
    return `treatment-plan-${who || 'patient'}-${new Date().toISOString().slice(0, 10)}.pdf`;
  };

  const handlePdf = async () => {
    if (!html) return;
    setWorking(true);
    try {
      if (desktop?.printPdf) {
        const res = await desktop.printPdf({ html, filename: fileName() });
        if (res?.ok) toast.success(t('treatmentPlan.pdfSaved', { path: res.path }));
        else if (!res?.canceled) toast.error(t('common.error'));
      } else {
        // Dev-browser fallback: open the document and use the system print dialog.
        const w = window.open('', '_blank');
        if (!w) { toast.error(t('common.error')); return; }
        w.document.write(html);
        w.document.close();
        w.focus();
        w.print();
      }
    } catch {
      toast.error(t('common.error'));
    } finally {
      setWorking(false);
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4"
        onClick={onClose}
        variants={!reduced ? modalBackdrop : undefined}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        <motion.div
          className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
          variants={!reduced ? modalContent : undefined}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700/30">
            <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">{t('treatmentPlan.previewPdf')}</h3>
            <div className="flex items-center gap-2">
              <button
                onClick={handlePdf}
                disabled={working || !html}
                className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
              >
                {working ? t('common.loading') : t('treatmentPlan.generatePdf')}
              </button>
              <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
            </div>
          </div>
          <div className="flex-1 min-h-[60vh] bg-gray-100 dark:bg-[#0F1420]">
            {html ? (
              <iframe title="preview" srcDoc={html} className="w-full h-full min-h-[60vh] bg-white" />
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-gray-400">{t('common.loading')}</div>
            )}
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
