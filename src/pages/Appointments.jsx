import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { Phone, Calendar, Clock, Activity, Stethoscope, Wallet } from 'lucide-react';
import { fetchAppointments, onPaymentsChanged } from '../api';
import { sortByNearestAppointment } from '../utils/sort';
import { getAppointmentFetchRange } from '../utils/dates';
import { getPatientAvatar } from '../utils/patientAvatars';
import { formatCurrency } from '../utils/formatCurrency';
import { getDoctorForAppointment } from '../data/doctorsData';
import { getServiceName } from '../data/servicesData';
import AppointmentModal from '../components/AppointmentModal';
import DatePicker from '../components/DatePicker';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import { staggerContainer, cardItem, useReducedMotion } from '../lib/motion';
import { balanceTextClass } from '../lib/balanceColor';

export default function Appointments() {
  const { t } = useTranslation();
  const location = useLocation();
  const navState = location.state || {};
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState(navState.date || '');
  const [statusFilter, setStatusFilter] = useState(navState.status || '');
  const [sortOrder, setSortOrder] = useState(navState.sort || 'nearest');
  const [selectedAppt, setSelectedAppt] = useState(null);
  const reduced = useReducedMotion();
  const [fetchRange, setFetchRange] = useState(() => getAppointmentFetchRange());
  const fetchRangeRef = useRef(fetchRange);

  const reload = useCallback(() => {
    setLoading(true);
    const { start, end } = fetchRangeRef.current;
    fetchAppointments(start, end)
      .then(data => setAppointments(Array.isArray(data) ? data : []))
      .catch(() => setAppointments([]))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchRangeRef.current = fetchRange;
    reload();
  }, [fetchRange, reload]);

  // A manually picked date outside the rolling window widens the fetch instead
  // of silently showing an empty list.
  useEffect(() => {
    const key = dateFilter;
    if (!key) return;
    const current = fetchRangeRef.current;
    if (key >= current.start && key <= current.end) return;
    const next = {
      start: key < current.start ? key : current.start,
      end: key > current.end ? key : current.end,
    };
    fetchRangeRef.current = next;
    setFetchRange(next);
  }, [dateFilter]);

  useEffect(() => {
    const off = onPaymentsChanged(() => { reload(); });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    let list = appointments.filter(appt => {
      const matchesSearch = !search || appt.name?.toLowerCase().includes(search.toLowerCase());
      const matchesStatus = !statusFilter || appt.status === statusFilter;
      const matchesDate = !dateFilter || appt.appointment_date === dateFilter;
      return matchesSearch && matchesStatus && matchesDate;
    });

    if (sortOrder === 'nearest') {
      list = sortByNearestAppointment(list);
    } else {
      list = [...list].sort((a, b) => {
        const dateCmp = b.appointment_date.localeCompare(a.appointment_date);
        if (dateCmp !== 0) return dateCmp;
        return b.appointment_time.localeCompare(a.appointment_time);
      });
    }

    return list;
  }, [appointments, search, statusFilter, dateFilter, sortOrder]);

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
  const hasFilters = search || statusFilter || dateFilter;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.appointments')}</h1>
        <span className="text-xs text-gray-400 dark:text-gray-500">{filtered.length} {t('patients.appointments')}</span>
      </div>

      <div className="flex flex-wrap gap-3 items-start">
        <div className="relative flex-1 min-w-[200px]">
          <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="text"
            placeholder={t('patients.searchPlaceholder')}
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500"
          />
        </div>
        <div className="relative">
          <DatePicker
            value={dateFilter}
            onChange={setDateFilter}
            placeholder={t('common.allDates')}
            className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100 cursor-pointer"
          />
          {dateFilter && (
            <button
              type="button"
              onClick={() => setDateFilter('')}
              onMouseDown={(e) => e.preventDefault()}
              aria-label={t('common.clearDate')}
              className="absolute end-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-full text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-[#0F1420] hover:text-gray-600 dark:hover:text-gray-300 transition-colors cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          )}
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
        <select
          value={sortOrder}
          onChange={e => setSortOrder(e.target.value)}
          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] focus:ring-2 focus:ring-[#4CD964]/30 outline-none text-sm text-gray-800 dark:text-gray-100"
        >
          <option value="nearest">{t('common.nearestAppt')}</option>
          <option value="farthest">{t('common.farthestAppt')}</option>
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50">
          <EmptyState
            icon="calendar"
            heading={hasFilters ? t('patients.noPatientsFiltered') : t('calendar.noAppointments')}
            subtext={hasFilters ? t('patients.noPatientsFilteredSubtext') : undefined}
          />
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#0F1420]/50 border-b border-gray-100 dark:border-gray-700/30">
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.patient')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.phone')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.date')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.time')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('calendar.service')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('calendar.doctor')}</th>
                  <th className="text-left px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.status')}</th>
                  <th className="text-right px-5 py-3 text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('patients.balance')}</th>
                </tr>
              </thead>
              <motion.tbody variants={!reduced ? staggerContainer : undefined} {...animProps} className="divide-y divide-gray-50 dark:divide-gray-700/20">
                {filtered.map(appt => {
                  const avatar = getPatientAvatar(appt.name);
                  const balance = (appt.price || 0) - (appt.amount_paid || 0);
                  const doctor = getDoctorForAppointment(appt);
                  const service = getServiceName(appt.service_requested) || appt.service_requested || '—';
                  return (
                    <motion.tr
                      key={appt.appointment_id}
                      variants={cardItem}
                      onClick={() => setSelectedAppt(appt)}
                      className="group hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div
                            className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                            style={{ backgroundColor: avatar.bg, color: avatar.text }}
                          >
                            {avatar.initials}
                          </div>
                          <span className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100 group-hover:underline decoration-gray-300 dark:decoration-gray-600 underline-offset-4">{appt.name}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Phone className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">{appt.phone_number}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">{appt.appointment_date}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Clock className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">{appt.appointment_time}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Activity className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{service}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <Stethoscope className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span className="text-sm text-gray-500 dark:text-gray-400">{doctor?.name || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={appt.status}>{appt.status}</StatusBadge>
                      </td>
                      <td className={`px-5 py-3.5 text-right`}>
                        <div className="flex items-center justify-end gap-2">
                          <Wallet className={`w-4 h-4 shrink-0 ${balanceTextClass(appt.price || 0, balance)}`} />
                          <span className={`text-sm font-medium ${balanceTextClass(appt.price || 0, balance)}`}>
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
        <AppointmentModal
          appointment={selectedAppt}
          onClose={() => setSelectedAppt(null)}
          onUpdate={() => { reload(); setSelectedAppt(null); }}
        />
      )}
    </div>
  );
}