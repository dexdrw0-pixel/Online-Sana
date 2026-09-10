import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Stethoscope, Phone } from 'lucide-react';
import { fetchDoctors, addDoctor, updateDoctor, deleteDoctor } from '../data/doctorsData';
import { DOCTOR_PALETTE } from '../lib/planning';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion, staggerContainer, cardItem } from '../lib/motion';
import StatusBadge from '../components/StatusBadge';
import toast from 'react-hot-toast';

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function hoursOf(doc) {
  return doc?.working_hours || {};
}

export default function Doctors() {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const [doctors, setDoctors] = useState([]);
  const reduced = useReducedMotion();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', specialty: '', phone: '', is_active: true, color: DOCTOR_PALETTE[0], workOpen: '', workClose: '', daysOff: [] });

  useEffect(() => {
    fetchDoctors().then(setDoctors);
  }, []);

  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', specialty: '', phone: '', is_active: true, color: DOCTOR_PALETTE[doctors.length % DOCTOR_PALETTE.length], workOpen: '', workClose: '', daysOff: [] });
    setShowForm(true);
  };

  const openEdit = (doc) => {
    const wh = hoursOf(doc);
    setEditing(doc.id);
    setForm({
      name: doc.name, specialty: doc.specialty, phone: doc.phone || '', is_active: doc.is_active !== false,
      color: doc.color || DOCTOR_PALETTE[0],
      workOpen: wh.open || '', workClose: wh.close || '',
      daysOff: Array.isArray(wh.daysOff) ? wh.daysOff : [],
    });
    setShowForm(true);
  };

  const toggleDayOff = (day) => {
    setForm((prev) => ({
      ...prev,
      daysOff: prev.daysOff.includes(day) ? prev.daysOff.filter((d) => d !== day) : [...prev.daysOff, day],
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error(t('doctors.nameRequired')); return; }
    if (!form.specialty.trim()) { toast.error(t('doctors.specialtyRequired')); return; }
    const working_hours = (form.workOpen || form.workClose || form.daysOff.length)
      ? { open: form.workOpen || null, close: form.workClose || null, daysOff: form.daysOff }
      : null;
    const payload = {
      name: form.name.trim(), specialty: form.specialty.trim(), phone: form.phone,
      is_active: form.is_active, color: form.color, working_hours,
    };
    try {
      if (editing) {
        await updateDoctor(editing, payload);
        toast.success(t('doctors.doctorUpdated'));
      } else {
        await addDoctor(payload, clinicId);
        toast.success(t('doctors.doctorAdded'));
      }
      setShowForm(false);
      setEditing(null);
      const updated = await fetchDoctors();
      setDoctors(updated);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const handleDelete = async (id, name) => {
    if (!confirm(t('doctors.deleteConfirm'))) return;
    try {
      await deleteDoctor(id);
      toast.success(t('doctors.doctorRemoved'));
      const updated = await fetchDoctors();
      setDoctors(updated);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const animProps = reduced ? {} : { initial: 'hidden', animate: 'visible' };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.doctors')}</h1>
        <motion.button
          onClick={openAdd}
          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
        >
          + {t('doctors.addDoctor')}
        </motion.button>
      </div>

      <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
        {doctors.length === 0 ? (
          <div className="p-10 text-center text-gray-400 dark:text-gray-500">
            <p className="text-lg mb-1">{t('doctors.noDoctors')}</p>
            <p className="text-sm">{t('doctors.noDoctorsSubtext')}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                  <th className="text-start px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('doctors.name')}</th>
                  <th className="text-start px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('doctors.specialty')}</th>
                  <th className="text-start px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('doctors.phone')}</th>
                  <th className="text-start px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('doctors.status')}</th>
                  <th className="text-end px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('doctors.actions')}</th>
                </tr>
              </thead>
              <motion.tbody variants={!reduced ? staggerContainer : undefined} {...animProps} className="divide-y divide-gray-50 dark:divide-gray-700/20">
                {doctors.map(doc => (
                  <motion.tr key={doc.id} variants={cardItem} onClick={() => openEdit(doc)} className="hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center text-xs font-semibold text-[#4CD964] dark:text-[#6BD879] shrink-0">
                          {doc.name.split(' ').map(s => s[0]).join('').slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <span className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100 flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: doc.color || '#4f8cff' }} />
                            {doc.name}
                          </span>
                          <span className="text-[11px] text-gray-400 dark:text-gray-500">
                            {hoursOf(doc).open || hoursOf(doc).close
                              ? `${hoursOf(doc).open || '…'} – ${hoursOf(doc).close || '…'}`
                              : t('doctors.clinicHours')}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        <Stethoscope className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                        <span className="text-sm text-gray-500 dark:text-gray-400">{doc.specialty}</span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        <Phone className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                        <span className="text-sm text-gray-500 dark:text-gray-400">{doc.phone || '—'}</span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={doc.is_active !== false ? 'active' : 'inactive'}>
                        {doc.is_active !== false ? t('common.active') : t('common.inactive')}
                      </StatusBadge>
                    </td>
                    <td className="px-5 py-3.5 text-end">
                      <button onClick={(e) => { e.stopPropagation(); openEdit(doc); }}
                        className="text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline me-3 cursor-pointer">{t('common.edit')}</button>
                      <button onClick={(e) => { e.stopPropagation(); handleDelete(doc.id, doc.name); }}
                        className="text-xs text-red-500 hover:underline cursor-pointer">{t('common.delete')}</button>
                    </td>
                  </motion.tr>
                ))}
              </motion.tbody>
            </table>
          </div>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setShowForm(false)}>
          <motion.div
            className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-md"
            onClick={e => e.stopPropagation()}
            initial={reduced ? undefined : { opacity: 0, scale: 0.95 }}
            animate={reduced ? undefined : { opacity: 1, scale: 1 }}
          >
            <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
              <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{editing ? t('doctors.editDoctor') : t('doctors.addDoctor')}</h2>
              <button onClick={() => setShowForm(false)}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('doctors.name')}</label>
                <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('doctors.specialty')}</label>
                <input type="text" value={form.specialty} onChange={e => setForm({...form, specialty: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('doctors.phone')}</label>
                <input type="text" value={form.phone} onChange={e => setForm({...form, phone: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.is_active} onChange={e => setForm({...form, is_active: e.target.checked})}
                  className="rounded border-gray-300 dark:border-gray-600 text-green-600 focus:ring-green-500" />
                <span className="text-sm text-gray-700 dark:text-gray-300">{t('common.active')}</span>
              </label>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('doctors.color')}</label>
                <div className="flex items-center gap-2">
                  {DOCTOR_PALETTE.map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setForm({ ...form, color: c })}
                      className={`w-7 h-7 rounded-full cursor-pointer transition-transform ${form.color === c ? 'ring-2 ring-offset-2 ring-gray-400 dark:ring-offset-[#1A2235]' : 'hover:scale-110'}`}
                      style={{ backgroundColor: c }}
                      aria-label={c}
                    />
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('doctors.workingHours')}</label>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="time" value={form.workOpen} onChange={e => setForm({ ...form, workOpen: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none"
                  />
                  <input
                    type="time" value={form.workClose} onChange={e => setForm({ ...form, workClose: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none"
                  />
                </div>
                <p className="mt-1 text-[11px] text-gray-400 dark:text-gray-500">{t('doctors.workingHoursHint')}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {WEEKDAYS.map(d => {
                    const off = form.daysOff.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => toggleDayOff(d)}
                        title={t(`calendar.${DAY_KEYS[d]}`)}
                        className={`w-9 h-9 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          off
                            ? 'bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 line-through'
                            : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420]'
                        }`}
                      >
                        {t(`calendar.${DAY_KEYS[d]}`).slice(0, 2)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="submit"
                  className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium transition-colors cursor-pointer">
                  {editing ? t('common.saveChanges') : t('doctors.addDoctor')}
                </button>
                <button type="button" onClick={() => setShowForm(false)}
                  className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </div>
  );
}
