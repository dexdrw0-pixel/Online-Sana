import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Phone, Wallet } from 'lucide-react';
import { fetchPatients, cancelAppointment, personKey, onPaymentsChanged } from '../api';
import { getPatientAvatar } from '../utils/patientAvatars';
import { formatCurrency } from '../utils/formatCurrency';
import { getDoctors } from '../data/doctorsData';
import { getServiceName } from '../data/servicesData';
import PatientProfile from '../components/PatientProfile';
import AddPatientModal from '../components/AddPatientModal';
import Checkbox from '../components/Checkbox';
import DatePicker from '../components/DatePicker';
import EmptyState from '../components/EmptyState';
import { useAuth } from '../context/AuthContext';
import { useClinicStats } from '../context/StatsContext';
import { todayLocal } from '../utils/dates';
import {
  expectedRevenueOf, outstandingTotal, outstandingOf,
  planCountsAsRevenue, planOutstandingOf, planTotalOf,
} from '../lib/statsRules';
import { balanceTextClass } from '../lib/balanceColor';
import toast from 'react-hot-toast';
import { staggerContainer, cardItem, useReducedMotion } from '../lib/motion';

function pickRepresentative(list) {
  const todayStr = todayLocal();
  const upcoming = list
    .filter(a => a.status === 'Booked' && a.appointment_date >= todayStr)
    .sort((a, b) => (a.appointment_date + a.appointment_time).localeCompare(b.appointment_date + b.appointment_time));
  if (upcoming.length > 0) return upcoming[0];
  return [...list].sort((a, b) =>
    (b.appointment_date + b.appointment_time).localeCompare(a.appointment_date + a.appointment_time)
  )[0];
}

export default function Patients() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { clinicId } = useAuth();
  // Appointments come from the shared provider, so balances here refresh on the
  // same 20s/focus/local-write cycle as every other screen — a payment taken
  // on another device shows up without a manual reload.
  const { appointments, plans, reload: reloadAppointments } = useClinicStats();
  const [patients, setPatients] = useState([]);
  const [loadingPatients, setLoadingPatients] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [serviceFilters, setServiceFilters] = useState([]);
  const [doctorFilter, setDoctorFilter] = useState('');
  const [sortOrder, setSortOrder] = useState('nearest');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [selectedAppt, setSelectedAppt] = useState(null);
  const [showAddPatient, setShowAddPatient] = useState(false);
  const searchRef = useRef(null);
  const reduced = useReducedMotion();

  const reload = useCallback(async () => {
    setLoadingPatients(true);
    // The provider owns the appointment fetch; only the patient roster is local.
    await Promise.all([
      reloadAppointments(),
      fetchPatients()
        .then((ppl) => setPatients(Array.isArray(ppl) ? ppl : []))
        .catch(() => toast.error('Failed to load patients')),
    ]);
    setLoadingPatients(false);
  }, [reloadAppointments]);

  useEffect(() => { reload(); }, [reload]);

  useEffect(() => {
    const off = onPaymentsChanged(() => { reload(); });
    return off;
  }, [reload]);

  const loading = loadingPatients;

  useEffect(() => {
    if (location.state?.focusSearch && searchRef.current) {
      searchRef.current.focus();
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  const uniqueServices = useMemo(() => {
    const s = new Set();
    appointments.forEach(a => { if (a.service_requested) s.add(a.service_requested); });
    return Array.from(s).sort();
  }, [appointments]);

  const filtered = useMemo(() => {
    return appointments.filter(appt => {
      const matchesSearch = !search || appt.name?.toLowerCase().includes(search.toLowerCase());
      const matchesStatus = !statusFilter || appt.status === statusFilter;
      const matchesDateFrom = !dateFrom || appt.appointment_date >= dateFrom;
      const matchesDateTo = !dateTo || appt.appointment_date <= dateTo;
      const matchesService = serviceFilters.length === 0 || serviceFilters.includes(appt.service_requested);
      const matchesDoctor = !doctorFilter || appt.doctor === doctorFilter;
      return matchesSearch && matchesStatus && matchesDateFrom && matchesDateTo && matchesService && matchesDoctor;
    });
  }, [appointments, search, statusFilter, dateFrom, dateTo, serviceFilters, doctorFilter]);

  const hasActiveFilters = Boolean(search || statusFilter || dateFrom || dateTo || serviceFilters.length > 0 || doctorFilter);

  // Plan balances live in the same shared provider as appointments, so a void
  // invalidates both with one reload and one money rule.
  const planMoneyByPerson = useMemo(() => {
    const map = new Map();
    for (const plan of plans || []) {
      // Cancelled work is never billable, so it must not create a green 0 or
      // inflate the patient's total either.
      if (!planCountsAsRevenue(plan?.status || 'In Progress')) continue;
      const patient = patients.find(p => p.id === plan.patient_id);
      if (!patient) continue;
      const key = personKey(patient);
      const current = map.get(key) || { total: 0, balance: 0 };
      current.total += planTotalOf(plan);
      current.balance += planOutstandingOf(plan);
      map.set(key, current);
    }
    return map;
  }, [plans, patients]);

  const groups = useMemo(() => {
    const byPerson = new Map();
    for (const appt of filtered) {
      const key = personKey(appt);
      if (!byPerson.has(key)) byPerson.set(key, []);
      byPerson.get(key).push(appt);
    }
    const list = [];
    for (const appts of byPerson.values()) {
      const key = personKey(appts[0]);
      const planMoney = planMoneyByPerson.get(key) || { total: 0, balance: 0 };
      list.push({
        name: appts[0].name || 'Unknown',
        phone_number: appts[0].phone_number || '',
        appointments: appts,
        representative: pickRepresentative(appts),
        total: (appts || []).reduce((sum, appt) => sum + expectedRevenueOf(appt), 0) + planMoney.total,
        balance: outstandingTotal(appts) + planMoney.balance,
      });
    }
    list.sort((a, b) => {
      const cmp = (a.representative.appointment_date + a.representative.appointment_time)
        .localeCompare(b.representative.appointment_date + b.representative.appointment_time);
      return sortOrder === 'farthest' ? -cmp : cmp;
    });
    if (!hasActiveFilters) {
      const coveredKeys = new Set(list.map(g => personKey({ name: g.name, phone_number: g.phone_number })));
      for (const p of patients) {
        const key = personKey(p);
        if (coveredKeys.has(key)) continue;
        coveredKeys.add(key);
        const planMoney = planMoneyByPerson.get(key) || { total: 0, balance: 0 };
        list.push({
          name: p.name || 'Unknown',
          phone_number: p.phone_number || '',
          appointments: [],
          representative: {
            appointment_id: `__new__${p.id}`,
            patient_id: p.id,
            clinic_id: clinicId,
            name: p.name || 'Unknown',
            phone_number: p.phone_number || '',
            appointment_date: '',
            appointment_time: '',
            status: '',
            service_requested: '',
          },
          total: planMoney.total,
          balance: planMoney.balance,
        });
      }
    }
    return list;
  }, [filtered, sortOrder, patients, hasActiveFilters, clinicId, planMoneyByPerson]);

  const clearFilters = useCallback(() => {
    setStatusFilter('');
    setDateFrom('');
    setDateTo('');
    setServiceFilters([]);
    setDoctorFilter('');
    setSearch('');
  }, []);

  const toggleSelect = (ids) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      const allSelected = ids.every(id => next.has(id));
      if (allSelected) ids.forEach(id => next.delete(id));
      else ids.forEach(id => next.add(id));
      return next;
    });
  };

  const toggleSelectAll = () => {
    const allIds = groups.flatMap(g => g.appointments.map(a => a.appointment_id));
    setSelectedIds(prev => prev.size === allIds.length ? new Set() : new Set(allIds));
  };

  const selectedGroupsCount = groups.filter(g => g.appointments.every(a => selectedIds.has(a.appointment_id))).length;

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (!confirm(t('common.confirmTitle'))) return;
    try {
      for (const id of ids) {
        await cancelAppointment(id);
      }
      toast.success(t('common.delete'));
      setSelectedIds(new Set());
      reload();
    } catch {
      toast.error(t('common.error'));
    }
  };

  const toggleService = (svc) => {
    setServiceFilters(prev =>
      prev.includes(svc) ? prev.filter(s => s !== svc) : [...prev, svc]
    );
  };

  const exportCSV = useCallback(() => {
    const headers = [t('patients.name'), t('patients.phone'), t('patients.date'), t('patients.time'), t('patients.status'), t('patients.service'), t('patients.price'), t('patients.amountPaid'), t('patients.balance')];
    const rows = filtered.map(a => [
      a.name, a.phone_number, a.appointment_date, a.appointment_time,
      a.status, getServiceName(a.service_requested) || a.service_requested, a.price || 0, a.amount_paid || 0,
      outstandingOf(a),
    ]);
    const csv = [headers, ...rows].map(r => r.map(c => {
      let s = String(c);
      if (/^[=+\-@\t\r\n]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    }).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'patients.csv';
    a.click();
    URL.revokeObjectURL(url);
  }, [filtered, t]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 bg-gray-200 dark:bg-[#1A2235] rounded animate-pulse" />
        <div className="h-12 w-full bg-gray-100 dark:bg-[#1A2235] rounded-xl animate-pulse" />
        <div className="h-64 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
      </div>
    );
  }

  const animProps = reduced ? {} : { initial: 'hidden', animate: 'visible' };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.patients')}</h1>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-400 dark:text-gray-500">{groups.length} {t('patients.count')}</span>
          <motion.button
            onClick={() => setShowAddPatient(true)}
            {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
            className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm font-medium rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
          >
            <span className="text-base leading-none">+</span>
            {t('patients.addPatient')}
          </motion.button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 items-start">
        <div className="relative flex-1 min-w-[200px]">
          <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            ref={searchRef}
            type="text"
            placeholder={t('patients.searchPlaceholder')}
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500"
          />
        </div>
        <select
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value)}
          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
        >
          <option value="">{t('common.allStatuses')}</option>
          <option value="Booked">{t('status.booked')}</option>
          <option value="Completed">{t('status.completed')}</option>
          <option value="Cancelled">{t('status.cancelled')}</option>
        </select>
        <DatePicker
          value={dateFrom}
          onChange={setDateFrom}
          className="px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
          placeholder={t('patients.dateFrom')}
        />
        <DatePicker
          value={dateTo}
          onChange={setDateTo}
          className="px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
          placeholder={t('patients.dateTo')}
        />
        <select
          value={sortOrder}
          onChange={e => setSortOrder(e.target.value)}
          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
        >
          <option value="nearest">{t('common.nearestAppt')}</option>
          <option value="farthest">{t('common.farthestAppt')}</option>
        </select>
        <select
          value={doctorFilter}
          onChange={e => setDoctorFilter(e.target.value)}
          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
        >
          <option value="">{t('calendar.allDoctors')}</option>
          {getDoctors().filter(d => d.is_active !== false).map(d => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        <motion.button
          onClick={exportCSV}
          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420] text-sm font-medium cursor-pointer transition-colors flex items-center gap-2"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          {t('common.export')}
        </motion.button>
      </div>

      {uniqueServices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-gray-500 dark:text-gray-400">{t('patients.service')}:</span>
          {uniqueServices.map(svc => {
            const checked = serviceFilters.length === 0 || serviceFilters.includes(svc);
            const svcName = getServiceName(svc) || svc;
            return (
              <button
                key={svc}
                onClick={() => toggleService(svc)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  checked
                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 border border-[#4CD964]/30 dark:border-[#6BD879]/30'
                    : 'bg-gray-50 dark:bg-[#0F1420] text-gray-400 dark:text-gray-500 border border-transparent hover:text-gray-600 dark:hover:text-gray-400'
                }`}
              >
                {svcName}
              </button>
            );
          })}
          {(statusFilter || dateFrom || dateTo || serviceFilters.length > 0) && (
            <button onClick={clearFilters} className="text-xs text-[#4CD964] dark:text-[#6BD879] hover:underline cursor-pointer ml-2">
              {t('common.clearFilters')}
            </button>
          )}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div className="flex items-center gap-3 px-5 py-3 bg-[#4CD964]/5 dark:bg-[#6BD879]/10 rounded-2xl border border-[#4CD964]/20 dark:border-[#6BD879]/20">
          <span className="text-sm text-gray-600 dark:text-gray-300">{selectedIds.size} {t('patients.selected')}</span>
          <motion.button onClick={handleBulkDelete} {...(!reduced ? { whileTap: { scale: 0.97 } } : {})}
            className="px-4 py-1.5 bg-red-500 hover:bg-red-600 text-white text-sm rounded-xl transition-colors cursor-pointer">
            {t('common.deleteSelected', { count: selectedIds.size })}
          </motion.button>
        </div>
      )}

      {groups.length === 0 ? (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50">
          <EmptyState icon="users" heading={search || statusFilter || dateFrom || dateTo || serviceFilters.length > 0 ? t('patients.noPatientsFiltered') : t('patients.noPatients')} subtext={search || statusFilter || dateFrom || dateTo || serviceFilters.length > 0 ? t('patients.noPatientsFilteredSubtext') : t('patients.noPatientsSubtext')} />
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                  <th className="w-10 px-3 py-3">
                    <Checkbox
                      checked={groups.length > 0 && selectedGroupsCount === groups.length}
                      indeterminate={selectedGroupsCount > 0 && selectedGroupsCount < groups.length}
                      onChange={() => toggleSelectAll()}
                    />
                  </th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.patient')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.phone')}</th>
                  <th className="text-right px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.balance')}</th>
                </tr>
              </thead>
              <motion.tbody variants={!reduced ? staggerContainer : undefined} {...animProps} className="divide-y divide-gray-50 dark:divide-gray-700/20">
                {groups.map(group => {
                  const appt = group.representative;
                  const avatar = getPatientAvatar(group.name);
                  const balance = group.balance;
                  const groupIds = group.appointments.map(a => a.appointment_id);
                  const allSelected = groupIds.every(id => selectedIds.has(id));
                  const someSelected = groupIds.some(id => selectedIds.has(id));
                  return (
                    <motion.tr
                      key={appt.appointment_id}
                      variants={cardItem}
                      onClick={() => setSelectedAppt(appt)}
                      className="group hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                    >
                      <td className="w-10 px-3 py-3.5" onClick={e => e.stopPropagation()}>
                        <Checkbox
                          checked={allSelected}
                          indeterminate={someSelected && !allSelected}
                          onChange={() => toggleSelect(groupIds)}
                        />
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div
                            className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                            style={{ backgroundColor: avatar.bg, color: avatar.text }}
                          >
                            {avatar.initials}
                          </div>
                          <span className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100 group-hover:underline decoration-gray-300 dark:decoration-gray-600 underline-offset-4">{group.name}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Phone className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">{group.phone_number}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Wallet className={`w-4 h-4 shrink-0 ${balanceTextClass(group.total, balance)}`} />
                          <span className={`text-sm font-medium ${balanceTextClass(group.total, balance)}`}>
                            {formatCurrency(balance, 2)}
                          </span>
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </motion.tbody>
            </table>
          </div>
        </div>
      )}

      {selectedAppt && (
        <PatientProfile
          appointment={selectedAppt}
          onClose={() => setSelectedAppt(null)}
          onUpdate={() => { reload(); setSelectedAppt(null); }}
        />
      )}

      {showAddPatient && (
        <AddPatientModal
          onClose={() => setShowAddPatient(false)}
          onSaved={(patient) => {
            setShowAddPatient(false);
            if (patient?.id) {
              setSelectedAppt({
                appointment_id: `__new__${patient.id}`,
                patient_id: patient.id,
                clinic_id: clinicId,
                name: patient.name || 'Unknown',
                phone_number: patient.phone_number || '',
                appointment_date: '',
                appointment_time: '',
                status: '',
                service_requested: '',
              });
            }
            reload();
          }}
        />
      )}
    </div>
  );
}
