import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { createPatientNote, updatePatientNote } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

export default function PatientNoteModal({ note, patientId, clinicId, onClose, onSaved }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const isEdit = !!note;

  const [noteText, setNoteText] = useState(note?.note_text || '');
  const [submitting, setSubmitting] = useState(false);

  const handleSave = async () => {
    if (!noteText.trim()) return;
    setSubmitting(true);
    try {
      if (isEdit) {
        await updatePatientNote(note.id, { note_text: noteText });
      } else {
        await createPatientNote({ patient_id: patientId, clinic_id: clinicId, note_text: noteText });
      }
      toast.success(t('patientDrawer.noteSaved'));
      onSaved();
    } catch {
      toast.error(t('common.error'));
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
        className="relative w-full max-w-md bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl p-6 space-y-4"
        variants={reduced ? undefined : modalContent}
        initial="hidden"
        animate="visible"
        exit="exit"
        onClick={e => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">
          {isEdit ? t('patientDrawer.editNote') : t('patientDrawer.addNote')}
        </h3>

        <textarea
          value={noteText}
          onChange={e => setNoteText(e.target.value)}
          rows={6}
          className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-sm text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none resize-none"
          placeholder={t('patientDrawer.notesPlaceholder')}
        />

        <div className="flex gap-3 pt-2">
          <motion.button
            type="button"
            onClick={handleSave}
            disabled={submitting || !noteText.trim()}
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
    </motion.div>
  );
}
