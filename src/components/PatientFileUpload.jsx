import { useState, useRef } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { uploadPatientFile, createPatientFile, validateFile } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

export default function PatientFileUpload({ patientId, clinicId, onClose, onUploaded }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const fileRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const handleFile = (file) => {
    const err = validateFile(file);
    if (err) {
      toast.error(t('patientDrawer.fileTypeInvalid'));
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  const handleUpload = async () => {
    if (!selectedFile || !patientId) return;
    setUploading(true);
    try {
      const path = await uploadPatientFile(patientId, selectedFile);
      await createPatientFile({
        patient_id: patientId,
        clinic_id: clinicId,
        file_name: selectedFile.name,
        file_url: path,
        file_type: selectedFile.type,
        file_size: selectedFile.size,
        uploaded_by: null,
      });
      toast.success(t('patientDrawer.fileUploadSuccess'));
      onUploaded();
    } catch (e) {
      console.error('[FileUpload]', e);
      toast.error(t('patientDrawer.fileUploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const formatSize = (bytes) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
        <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('patientDrawer.addFile')}</h3>

        <div
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            dragOver
              ? 'border-[#4CD964] bg-[#4CD964]/5'
              : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600'
          }`}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.svg"
            className="hidden"
            onChange={e => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }}
          />
          <svg className="w-8 h-8 mx-auto mb-2 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {selectedFile ? selectedFile.name : 'Drop file or click to browse'}
          </p>
          <p className="text-xs text-gray-400 mt-1">PDF, PNG, JPG, JPEG, SVG &middot; Max 20 MB</p>
        </div>

        {selectedFile && (
          <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{selectedFile.name}</p>
              <p className="text-xs text-gray-400">{formatSize(selectedFile.size)}</p>
            </div>
            <button onClick={() => setSelectedFile(null)} className="text-xs text-red-500 hover:underline cursor-pointer ml-2 shrink-0">{t('common.cancel')}</button>
          </div>
        )}

        <div className="flex gap-3 pt-2">
          <motion.button
            type="button"
            onClick={handleUpload}
            disabled={!selectedFile || uploading}
            {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
            className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
          >
            {uploading ? t('common.processing') : t('common.saveChanges')}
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
