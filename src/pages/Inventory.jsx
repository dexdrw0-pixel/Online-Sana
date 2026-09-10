import { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Search, Plus, ArrowLeftRight, Package, Pencil, Tag, Ruler, AlertTriangle, Truck, CalendarClock } from 'lucide-react';
import { fetchInventoryItems } from '../api';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion, staggerContainer, cardItem } from '../lib/motion';
import KpiCard from '../components/KpiCard';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import AddInventoryItemModal from '../components/AddInventoryItemModal';
import StockChangeModal from '../components/StockChangeModal';
import { formatCurrency } from '../utils/formatCurrency';
import toast from 'react-hot-toast';

export default function Inventory() {
  const { t } = useTranslation();
  const { clinicId } = useAuth();
  const reduced = useReducedMotion();

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [txItem, setTxItem] = useState(null);
  const [editingItem, setEditingItem] = useState(null);

  const reload = useCallback(() => {
    setLoading(true);
    fetchInventoryItems(clinicId)
      .then(data => setItems(Array.isArray(data) ? data : []))
      .catch(() => toast.error(t('common.error')))
      .finally(() => setLoading(false));
  }, [clinicId, t]);

  useEffect(() => {
    if (clinicId) reload();
  }, [clinicId, reload]);

  const lowStockCount = useMemo(() => items.filter(i => i.quantity_on_hand > 0 && i.quantity_on_hand <= i.reorder_threshold).length, [items]);
  const outOfStockCount = useMemo(() => items.filter(i => i.quantity_on_hand <= 0).length, [items]);

  const categories = useMemo(
    () => [...new Set(items.map(i => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [items],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(i => {
      const matchesQ = !q || (i.name || '').toLowerCase().includes(q) || (i.supplier || '').toLowerCase().includes(q);
      const matchesCat = !categoryFilter || i.category === categoryFilter;
      return matchesQ && matchesCat;
    });
  }, [items, search, categoryFilter]);

  const formatExpiry = (date) => {
    if (!date) return '—';
    const d = new Date(`${date}T00:00:00`);
    return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString();
  };

  const animProps = reduced ? {} : { initial: 'hidden', animate: 'visible' };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 bg-gray-200 dark:bg-[#1A2235] rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="h-24 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
          <div className="h-24 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
          <div className="h-24 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
        </div>
        <div className="h-64 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.inventory')}</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">{t('inventory.subtitle')}</p>
        </div>
        <motion.button
          onClick={() => setShowAdd(true)}
          {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> {t('inventory.addItem')}
          </span>
        </motion.button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <KpiCard
          icon="box"
          label={t('inventory.totalItems')}
          value={items.length}
          valueClass="stat-value stat-value--success"
        />
        <KpiCard
          icon="alert"
          label={t('inventory.lowStock')}
          value={lowStockCount}
          valueClass="stat-value stat-value--warning"
          color="#f97316"
        />
        <KpiCard
          icon="packagex"
          label={t('inventory.outOfStock')}
          value={outOfStockCount}
          valueClass="stat-value stat-value--danger"
          color="#E8604C"
        />
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('inventory.searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
          />
        </div>
        {categories.length > 0 && (
          <select
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-sm text-gray-800 dark:text-gray-100 focus:ring-2 focus:ring-green-500 outline-none"
          >
            <option value="">{t('inventory.allCategories')}</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
      </div>

      <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState
            icon="inbox"
            heading={items.length === 0 ? t('inventory.noItems') : t('inventory.noItemsFiltered')}
            subtext={items.length === 0 ? t('inventory.noItemsSubtext') : t('inventory.noItemsFilteredSubtext')}
            action={
              items.length === 0 ? (
                <motion.button
                  onClick={() => setShowAdd(true)}
                  {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
                  className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Plus className="w-4 h-4" /> {t('inventory.addItem')}
                  </span>
                </motion.button>
              ) : null
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.name')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.category')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.quantityOnHand')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.unit')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.reorderThreshold')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.supplier')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.expiryDate')}</th>
                  <th className="text-right px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('inventory.actions')}</th>
                </tr>
              </thead>
              <motion.tbody
                variants={!reduced ? staggerContainer : undefined}
                {...animProps}
                className="divide-y divide-gray-50 dark:divide-gray-700/20"
              >
                {filtered.map(item => {
                  const qty = item.quantity_on_hand ?? 0;
                  const isOut = qty <= 0;
                  const isLow = !isOut && qty <= (item.reorder_threshold ?? 0);
                  const expiryDate = item.expiry_date ? new Date(`${item.expiry_date}T00:00:00`) : null;
                  const isExpired = expiryDate && !Number.isNaN(expiryDate.getTime()) && expiryDate < new Date();
                  return (
                    <motion.tr
                      key={item.id}
                      variants={cardItem}
                      onClick={() => setEditingItem(item)}
                      className="group hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                            <Package className="w-4 h-4 text-[#4CD964] dark:text-[#6BD879]" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100 truncate">{item.name}</p>
                            {item.unit_cost != null && (
                              <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{formatCurrency(item.unit_cost)} {t('inventory.perUnit')}</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Tag className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{item.category || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Package className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className={`text-sm font-semibold ${isOut ? 'text-red-500' : isLow ? 'text-orange-500' : 'text-[#1C1C1E] dark:text-gray-100'}`}>
                            {qty}
                          </span>
                          {isOut ? (
                            <StatusBadge status="out of stock">{t('inventory.outOfStock')}</StatusBadge>
                          ) : isLow ? (
                            <StatusBadge status="low stock">{t('inventory.lowStock')}</StatusBadge>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Ruler className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{item.unit || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{item.reorder_threshold ?? 0}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Truck className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{item.supplier || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <CalendarClock className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className={`text-sm ${isExpired ? 'text-red-500' : 'text-gray-500 dark:text-gray-400'}`}>{formatExpiry(item.expiry_date)}</span>
                          {isExpired && <span className="text-xs text-red-500">({t('inventory.expired')})</span>}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-3">
                          <button
                            onClick={(e) => { e.stopPropagation(); setEditingItem(item); }}
                            className="inline-flex items-center gap-1.5 text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity duration-150"
                          >
                            <Pencil className="w-3.5 h-3.5" /> {t('common.edit')}
                          </button>
                          <button
                            onClick={(e) => { e.stopPropagation(); setTxItem(item); }}
                            className="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-[#4CD964] dark:hover:text-[#6BD879] hover:underline cursor-pointer"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" /> {t('inventory.logStock')}
                          </button>
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </motion.tbody>
            </table>
          </div>
        )}
      </div>

      <AnimatePresence>
        {showAdd && (
          <AddInventoryItemModal
            clinicId={clinicId}
            onClose={() => setShowAdd(false)}
            onSaved={() => { setShowAdd(false); reload(); }}
          />
        )}
        {txItem && (
          <StockChangeModal
            item={txItem}
            clinicId={clinicId}
            onClose={() => setTxItem(null)}
            onSaved={() => { setTxItem(null); reload(); }}
          />
        )}
        {editingItem && (
          <AddInventoryItemModal
            item={editingItem}
            clinicId={clinicId}
            onClose={() => setEditingItem(null)}
            onSaved={() => { setEditingItem(null); reload(); }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}