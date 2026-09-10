import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { searchPatients } from '../api';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import { UserPlus, UserSearch } from 'lucide-react';

export default function PatientPicker({ onClose, onSelect }) {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const reduced = useReducedMotion();

  const [view, setView] = useState('choose');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (view !== 'existing') return;
    const q = query.trim();
    if (!q) { setResults([]); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError('');
    const delay = setTimeout(async () => {
      try {
        const data = await searchPatients({ clinic_id: clinicId, query: q });
        if (!cancelled) setResults(data || []);
      } catch (e) {
        if (!cancelled) setError(e.message || t('common.error'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(delay); };
  }, [view, query, clinicId, t]);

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
            <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('booking.title')}</h2>
            <motion.button onClick={onClose} {...tapProps}
              className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</motion.button>
          </div>

          <div className="p-6 space-y-4">
            {view === 'choose' ? (
              <>
                <p className="text-sm text-gray-500 dark:text-gray-400">{t('booking.subtitle')}</p>
                <div className="grid grid-cols-1 gap-3">
                  <motion.button onClick={() => setView('existing')} {...tapProps}
                    className="text-left p-4 rounded-xl border border-gray-200 dark:border-gray-700 hover:border-green-500 hover:ring-2 hover:ring-green-500/30 transition-colors cursor-pointer">
                    <div className="flex items-center gap-2.5">
                      <UserSearch size={18} className="text-green-600 dark:text-green-400 shrink-0" />
                      <div>
                        <p className="font-medium text-gray-800 dark:text-gray-100">{t('booking.existing')}</p>
                        <p className="text-sm text-gray-500 dark:text-gray-400">{t('booking.existingDesc')}</p>
                      </div>
                    </div>
                  </motion.button>
                  <motion.button onClick={() => onSelect({ patient: null })} {...tapProps}
                    className="text-left p-4 rounded-xl border border-gray-200 dark:border-gray-700 hover:border-green-500 hover:ring-2 hover:ring-green-500/30 transition-colors cursor-pointer">
                    <div className="flex items-center gap-2.5">
                      <UserPlus size={18} className="text-green-600 dark:text-green-400 shrink-0" />
                      <div>
                        <p className="font-medium text-gray-800 dark:text-gray-100">{t('booking.new')}</p>
                        <p className="text-sm text-gray-500 dark:text-gray-400">{t('booking.newDesc')}</p>
                      </div>
                    </div>
                  </motion.button>
                </div>
              </>
            ) : (
              <>
                <button onClick={() => setView('choose')}
                  className="inline-flex items-center gap-1 text-sm text-green-600 dark:text-green-400 hover:underline cursor-pointer">
                  <span aria-hidden>&larr;</span> {t('booking.back')}
                </button>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('booking.existing')}</label>
                  <input autoFocus type="text" value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={t('booking.searchPlaceholder')}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
                </div>

                {loading && <p className="text-sm text-gray-400">{t('booking.searching')}</p>}
                {error && <p className="text-sm text-red-500">{error}</p>}

                {(results.length === 0 && !loading && query.trim()) && (
                  <div className="text-sm text-gray-500 dark:text-gray-400">{t('booking.noResults')}</div>
                )}

                <div className="space-y-2">
                  {results.map(p => (
                    <button key={p.id} onClick={() => setPicked(p)}
                      className={`w-full text-left p-3 rounded-xl border ${
                        picked?.id === p.id
                          ? 'border-green-500 bg-green-50 dark:bg-green-900/20 ring-2 ring-green-500/30'
                          : 'border-gray-200 dark:border-gray-700 hover:border-green-500'
                      } transition-colors cursor-pointer`}>
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-gray-800 dark:text-gray-100">{p.name}</span>
                        <span className="text-sm text-gray-500 dark:text-gray-400">{p.phone_number}</span>
                      </div>
                    </button>
                  ))}
                </div>

                <div className="flex flex-col gap-2 pt-2">
                  {picked && (
                    <motion.button onClick={() => onSelect({ patient: picked })} {...tapProps}
                      className="py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium transition-colors cursor-pointer">
                      {t('booking.selectExisting')}: {picked.name}
                    </motion.button>
                  )}
                  <motion.button onClick={() => onSelect({ patient: null })} {...tapProps}
                    className="py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                    {t('booking.continueNew')}
                  </motion.button>
                </div>
              </>
            )}
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
