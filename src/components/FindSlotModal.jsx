// FindSlotModal — "Find available slot" (pure local search, no AI).
// The receptionist picks patient (optional), service, doctor preference and a
// date range; the server searches the local database and returns free slots.
// Choosing a slot hands a prefilled booking to the parent (BookAppointmentFlow).
import { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { fetchAvailability, searchPatients } from '../api';
import { getDoctors } from '../data/doctorsData';
import { getServices } from '../data/servicesData';
import { serviceDuration, doctorColor } from '../lib/planning';
import { modalBackdrop, modalContent, useReducedMotion } from '../lib/motion';
import DatePicker from './DatePicker';
import { todayLocal } from '../utils/dates';
import toast from 'react-hot-toast';

const MANUAL_DURATIONS = [15, 30, 45, 60, 90, 120];

function addDaysStr(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function slotEnd(time, duration) {
  const [h, m] = time.split(':').map(Number);
  const total = h * 60 + m + duration;
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export default function FindSlotModal({ onClose, onSelectSlot, initialDoctorId, initialServiceId, initialDate }) {
  const { t, i18n } = useTranslation();
  const { clinicId } = useAuth();
  const reduced = useReducedMotion();

  const doctors = getDoctors().filter((d) => d.is_active !== false);
  const services = getServices();

  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState([]);
  const [patient, setPatient] = useState(null);
  const [serviceId, setServiceId] = useState(initialServiceId || '');
  const [manualDuration, setManualDuration] = useState(null);
  const [doctorId, setDoctorId] = useState(initialDoctorId || 'all');
  const [from, setFrom] = useState(initialDate || todayLocal());
  const [to, setTo] = useState(addDaysStr(initialDate || todayLocal(), 6));
  const [slots, setSlots] = useState(null);
  const [searching, setSearching] = useState(false);

  const duration = manualDuration || serviceDuration(
    services.find((s) => s.id === serviceId)?.name || services.find((s) => s.id === serviceId)?.id,
    30
  );
  const selectedService = services.find((s) => s.id === serviceId);

  const runPatientSearch = async (q) => {
    setPatientQuery(q);
    if (!q.trim() || !clinicId) { setPatientResults([]); return; }
    try {
      setPatientResults(await searchPatients({ clinic_id: clinicId, query: q.trim() }));
    } catch { setPatientResults([]); }
  };

  const runSearch = async () => {
    setSearching(true);
    setSlots(null);
    try {
      const res = await fetchAvailability({
        doctor_ids: doctorId === 'all' ? [] : [doctorId],
        from, to, duration,
      });
      setSlots(res.slots || []);
      if ((res.slots || []).length === 0) toast(t('findSlot.noSlots'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setSearching(false);
    }
  };

  const grouped = useMemo(() => {
    const map = {};
    for (const s of slots || []) {
      if (!map[s.date]) map[s.date] = [];
      map[s.date].push(s);
    }
    return Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1));
  }, [slots]);

  const dayLabel = (dateStr) => {
    const d = new Date(`${dateStr}T12:00:00`);
    return d.toLocaleDateString(i18n.language, { weekday: 'short', month: 'short', day: 'numeric' });
  };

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
          className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-xl max-h-[90vh] overflow-y-auto"
          onClick={(e) => e.stopPropagation()}
          variants={!reduced ? modalContent : undefined}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
            <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{t('findSlot.title')}</h2>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
          </div>

          <div className="p-6 space-y-4">
            {/* Patient (optional) */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.patient')}</label>
              {patient ? (
                <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
                  <span className="text-sm font-medium text-gray-800 dark:text-gray-100">{patient.name} <span className="text-gray-400 font-normal">{patient.phone_number}</span></span>
                  <button onClick={() => setPatient(null)} className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 cursor-pointer">{t('common.clearFilters')}</button>
                </div>
              ) : (
                <>
                  <input
                    type="text"
                    value={patientQuery}
                    onChange={(e) => runPatientSearch(e.target.value)}
                    placeholder={t('findSlot.patientPlaceholder')}
                    className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
                  />
                  {patientResults.length > 0 && (
                    <div className="mt-1 max-h-32 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/50">
                      {patientResults.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => { setPatient(p); setPatientResults([]); setPatientQuery(''); }}
                          className="w-full text-start px-3 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-[#0F1420] cursor-pointer"
                        >
                          {p.name} <span className="text-gray-400">{p.phone_number}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.service')}</label>
                <select
                  value={serviceId}
                  onChange={(e) => { setServiceId(e.target.value); setManualDuration(null); }}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none cursor-pointer"
                >
                  <option value="">{t('findSlot.anyService')}</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} · {s.duration || 30} {t('calendar.min')}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.duration')}</label>
                <select
                  value={manualDuration || ''}
                  onChange={(e) => setManualDuration(e.target.value ? Number(e.target.value) : null)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none cursor-pointer"
                >
                  <option value="">{selectedService ? `${selectedService.duration || 30} ${t('calendar.min')} (${t('findSlot.fromService')})` : `30 ${t('calendar.min')}`}</option>
                  {MANUAL_DURATIONS.map((d) => (
                    <option key={d} value={d}>{d} {t('calendar.min')}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.doctor')}</label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none cursor-pointer"
              >
                <option value="all">{t('findSlot.anyDoctor')}</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.from')}</label>
                <DatePicker value={from} onChange={setFrom} className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('findSlot.to')}</label>
                <DatePicker value={to} onChange={setTo} className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none" />
              </div>
            </div>

            <button
              onClick={runSearch}
              disabled={searching}
              className="w-full py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
            >
              {searching ? t('common.loading') : t('findSlot.search', { duration })}
            </button>

            {slots !== null && (
              <div className="space-y-3 max-h-72 overflow-y-auto">
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {t('findSlot.results', { count: slots.length, duration })}
                </p>
                {grouped.map(([date, list]) => (
                  <div key={date}>
                    <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">{dayLabel(date)}</p>
                    <div className="space-y-1.5">
                      {list.map((s, i) => {
                        const doc = doctors.find((d) => d.id === s.doctor_id);
                        return (
                          <div
                            key={`${s.date}-${s.time}-${s.doctor_id}-${i}`}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: doctorColor(doc, doctors.indexOf(doc)) }} />
                              <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{s.time} – {slotEnd(s.time, duration)}</span>
                              <span className="text-xs text-gray-500 dark:text-gray-400 truncate">{s.doctor_name}</span>
                            </div>
                            <button
                              onClick={() => onSelectSlot(s, { patient, serviceId: serviceId || null, duration })}
                              className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0"
                            >
                              {t('findSlot.book')}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
