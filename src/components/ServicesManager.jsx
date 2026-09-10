import { useState } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Activity, Banknote, Clock, Stethoscope } from 'lucide-react';
import { getServices, addService, updateService, deleteService } from '../data/servicesData';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion, staggerContainer, cardItem } from '../lib/motion';
import toast from 'react-hot-toast';

function formatCurrency(amount) {
  return new Intl.NumberFormat('en-DZ', { style: 'currency', currency: 'DZD', maximumFractionDigits: 0 }).format(amount);
}

export default function ServicesManager() {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const services = getServices();
  const reduced = useReducedMotion();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', price: '', duration: '30' });

  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', price: '', duration: '30' });
    setShowForm(true);
  };

  const openEdit = (svc) => {
    setEditing(svc.id);
    setForm({ name: svc.name, price: String(svc.price), duration: String(svc.duration) });
    setShowForm(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Service name is required'); return; }
    if (!form.price || +form.price <= 0) { toast.error('Price must be greater than 0'); return; }
    try {
      if (editing) {
        await updateService(editing, { name: form.name.trim(), price: +form.price, duration: +form.duration });
        toast.success('Service updated');
      } else {
        await addService({ name: form.name.trim(), price: +form.price, duration: +form.duration }, clinicId);
        toast.success('Service added');
      }
      setShowForm(false);
      setEditing(null);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const handleDelete = async (id, name) => {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    try {
      await deleteService(id);
      toast.success('Service removed');
    } catch (err) {
      toast.error(err.message);
    }
  };

  const animProps = reduced ? {} : { initial: 'hidden', animate: 'visible' };

  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
      <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <Stethoscope className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.clinicServices')}</h3>
        </div>
        <motion.button
          onClick={openAdd}
          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
        >
          + Add Service
        </motion.button>
      </div>

      {services.length === 0 ? (
        <div className="p-10 text-center text-gray-400 dark:text-gray-500">
          <p className="text-lg mb-1">No services yet</p>
          <p className="text-sm">Add your first clinic service to get started.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Service</th>
                <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Price</th>
                <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Duration</th>
                <th className="text-right px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <motion.tbody variants={!reduced ? staggerContainer : undefined} {...animProps} className="divide-y divide-gray-50 dark:divide-gray-700/20">
              {services.map(svc => (
                <motion.tr key={svc.id} variants={cardItem} onClick={() => openEdit(svc)} className="hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                      <span className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100">{svc.name}</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <Banknote className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                      <span className="text-sm text-gray-500 dark:text-gray-400">{formatCurrency(svc.price)}</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                      <span className="text-sm text-gray-500 dark:text-gray-400">{svc.duration} min</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <button onClick={(e) => { e.stopPropagation(); openEdit(svc); }}
                      className="text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline mr-3 cursor-pointer">Edit</button>
                    <button onClick={(e) => { e.stopPropagation(); handleDelete(svc.id, svc.name); }}
                      className="text-xs text-red-500 hover:underline cursor-pointer">Delete</button>
                  </td>
                </motion.tr>
              ))}
            </motion.tbody>
          </table>
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setShowForm(false)}>
          <motion.div
            className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-xl w-full max-w-md"
            onClick={e => e.stopPropagation()}
            initial={reduced ? undefined : { opacity: 0, scale: 0.95 }}
            animate={reduced ? undefined : { opacity: 1, scale: 1 }}
          >
            <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700/30">
              <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">{editing ? 'Edit Service' : 'Add Service'}</h2>
              <button onClick={() => setShowForm(false)}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none cursor-pointer">&times;</button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Service Name</label>
                <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Price (DZD)</label>
                <input type="number" min="0" step="100" value={form.price} onChange={e => setForm({...form, price: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Duration</label>
                <select value={form.duration} onChange={e => setForm({...form, duration: e.target.value})}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none">
                  {[15, 20, 30, 45, 60, 90, 120].map(min => (
                    <option key={min} value={min}>{min} min</option>
                  ))}
                </select>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="submit"
                  className="flex-1 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium transition-colors cursor-pointer">
                  {editing ? 'Save Changes' : 'Add Service'}
                </button>
                <button type="button" onClick={() => setShowForm(false)}
                  className="px-5 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer">
                  Cancel
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </div>
  );
}
