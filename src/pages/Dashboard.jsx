import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Gauge, CalendarCheck, Wallet, History, Zap } from 'lucide-react';
import { useAppointments } from '../hooks/useAppointments';
import AppointmentModal from '../components/AppointmentModal';
import BookAppointmentFlow from '../components/BookAppointmentFlow';
import AppointmentsChart from '../components/AppointmentsChart';
import KpiCard from '../components/KpiCard';
import EmptyState from '../components/EmptyState';
import { getPatientAvatar } from '../utils/patientAvatars';
import { formatCurrency } from '../utils/formatCurrency';
import { todayLocal } from '../utils/dates';
import { useReducedMotion } from '../lib/motion';
import toast from 'react-hot-toast';

const statusBadgeColors = {
  Booked: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  Completed: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  Cancelled: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
};

export default function Dashboard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { appointments, loading, reload } = useAppointments();
  const [showAddForm, setShowAddForm] = useState(false);
  const [selectedAppt, setSelectedAppt] = useState(null);
  const reduced = useReducedMotion();

  const today = new Date();
  const todayStr = todayLocal();

  const todayAppointments = appointments.filter(a => a.appointment_date === todayStr);

  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - today.getDay());
  weekStart.setHours(0, 0, 0, 0);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekStart.getDate() + 6);
  weekEnd.setHours(23, 59, 59, 999);

  const weekAppointments = appointments.filter(a => {
    const d = new Date(a.appointment_date + 'T00:00:00');
    return d >= weekStart && d <= weekEnd;
  });

  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(lastWeekStart.getDate() - 7);
  const lastWeekEnd = new Date(weekEnd);
  lastWeekEnd.setDate(lastWeekEnd.getDate() - 7);
  const lastWeekAppointments = appointments.filter(a => {
    const d = new Date(a.appointment_date + 'T00:00:00');
    return d >= lastWeekStart && d <= lastWeekEnd;
  });

  const weekRevenue = weekAppointments.reduce((s, a) => s + (a.amount_paid || 0), 0);
  const lastWeekRevenue = lastWeekAppointments.reduce((s, a) => s + (a.amount_paid || 0), 0);
  const weekCancelled = weekAppointments.filter(a => a.status === 'Cancelled').length;
  const lastWeekCancelled = lastWeekAppointments.filter(a => a.status === 'Cancelled').length;
  const revenueAppointments = appointments.filter(a => a.status !== 'Cancelled');
  const outstandingBalance = revenueAppointments.reduce((s, a) => s + ((a.price || 0) - (a.amount_paid || 0)), 0);
  const lastWeekTodayCount = lastWeekAppointments.filter(a => a.appointment_date.slice(5) === todayStr.slice(5)).length;

  const upcoming = appointments
    .filter(a => a.status === 'Booked' && a.appointment_date >= todayStr)
    .sort((a, b) => a.appointment_date.localeCompare(b.appointment_date) || a.appointment_time.localeCompare(b.appointment_time))
    .slice(0, 7);

  const recentActivity = [...appointments]
    .sort((a, b) => b.appointment_date.localeCompare(a.appointment_date) || b.appointment_time.localeCompare(a.appointment_time))
    .slice(0, 5);

  const totalCollected = revenueAppointments.reduce((s, a) => s + (a.amount_paid || 0), 0);

  const todayCapacity = Math.min(todayAppointments.length, 20);

  const todayLoadLevel = useMemo(() => {
    const count = todayAppointments.length;
    if (count <= 3) return { key: 'light', color: '#22c55e', icon: '\uD83D\uDFE2' };
    if (count <= 7) return { key: 'moderate', color: '#f97316', icon: '\uD83D\uDFE0' };
    return { key: 'busy', color: '#ef4444', icon: '\uD83D\uDD34' };
  }, [todayAppointments]);

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-10 w-48 bg-gray-200 dark:bg-[#1A2235] rounded-xl animate-pulse" />
        <div className="h-64 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
        <div className="grid grid-cols-4 gap-6">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('nav.dashboard')}</h1>
          <p className="text-sm text-gray-400 dark:text-gray-500 mt-0.5">
            {today.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
          </p>
        </div>
        <motion.button
          onClick={() => setShowAddForm(true)}
          {...tapProps}
          className="px-5 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer flex items-center gap-2"
        >
          <span className="text-lg leading-none">+</span>
          {t('common.addNew')}
        </motion.button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-6">
        <KpiCard
          icon="activity"
          label={t('dashboard.todayLoad')}
          value={`${todayAppointments.length} ${t('dashboard.todayLoadDesc')}`}
          color={todayLoadLevel.color}
          change={{
            direction: todayAppointments.length >= lastWeekTodayCount ? 'up' : 'down',
            display: todayLoadLevel.key === 'light' ? t('dashboard.light') : todayLoadLevel.key === 'moderate' ? t('dashboard.moderate') : t('dashboard.busy'),
          }}
        />
        <KpiCard
          icon="calendar"
          label={t('dashboard.todayAppointments')}
          value={todayAppointments?.length ?? 0}
          valueClass="stat-value stat-value--success"
          change={{
            direction: todayAppointments.length >= lastWeekTodayCount ? 'up' : 'down',
            display: `${Math.abs(todayAppointments.length - lastWeekTodayCount)} ${t('dashboard.vsLastWeek')}`,
          }}
        />
        <KpiCard
          icon="dollar"
          label={t('dashboard.weekRevenue')}
          value={formatCurrency(weekRevenue)}
          valueClass="stat-value stat-value--success"
          change={{
            direction: weekRevenue >= lastWeekRevenue ? 'up' : 'down',
            display: `${weekRevenue >= lastWeekRevenue ? '+' : '-'}${formatCurrency(Math.abs(weekRevenue - lastWeekRevenue))}`,
          }}
        />
        <KpiCard
          icon="wallet"
          label={t('dashboard.outstandingBalance')}
          value={formatCurrency(outstandingBalance)}
          valueClass="stat-value stat-value--warning"
          color="#f97316"
          change={{
            direction: outstandingBalance > 0 ? 'up' : 'down',
            display: formatCurrency(outstandingBalance),
          }}
        />
        <KpiCard
          icon="xcircle"
          label={t('dashboard.cancelledThisWeek')}
          value={weekCancelled}
          valueClass="stat-value stat-value--danger"
          color="#E8604C"
          change={{
            direction: weekCancelled <= lastWeekCancelled ? 'down' : 'up',
            display: `${weekCancelled <= lastWeekCancelled ? '-' : '+'}${Math.abs(weekCancelled - lastWeekCancelled)}`,
          }}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <AppointmentsChart appointments={appointments} compact />
        </div>
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <Gauge className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('dashboard.todayCapacity')}</h3>
          </div>
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-3xl font-bold text-[#1C1C1E] dark:text-gray-100">{todayAppointments.length}</span>
            <span className="text-sm text-gray-400 dark:text-gray-500">/ {20} {t('dashboard.slotsFilled')}</span>
          </div>
          <div className="w-full h-2.5 bg-gray-100 dark:bg-[#0F1420] rounded-full overflow-hidden">
            <motion.div
              initial={reduced ? undefined : { width: 0 }}
              animate={reduced ? undefined : { width: `${(todayCapacity / 20) * 100}%` }}
              transition={reduced ? undefined : { duration: 0.8, ease: 'easeOut' }}
              className="h-full rounded-full bg-[#4CD964] dark:bg-[#6BD879]"
              style={{ width: `${(todayCapacity / 20) * 100}%` }}
            />
          </div>
          <div className="mt-4 space-y-2">
            {todayAppointments.slice(0, 4).map(appt => {
              const avatar = getPatientAvatar(appt.name);
              return (
                <div key={appt.appointment_id} className="flex items-center gap-2.5">
                  <div
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[9px] font-semibold shrink-0"
                    style={{ backgroundColor: avatar.bg, color: avatar.text }}
                  >
                    {avatar.initials}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-gray-700 dark:text-gray-300 truncate">{appt.name}</p>
                    <p className="text-[10px] text-gray-400 dark:text-gray-500">{appt.appointment_time}</p>
                  </div>
                  <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${statusBadgeColors[appt.status] || ''}`}>
                    {appt.status}
                  </span>
                </div>
              );
            })}
            {todayAppointments.length === 0 && (
              <p className="text-xs text-gray-400 dark:text-gray-500 text-center py-3">{t('dashboard.noApptsToday')}</p>
            )}
            {todayAppointments.length > 4 && (
              <p className="text-[10px] text-gray-400 dark:text-gray-500 text-center">+{todayAppointments.length - 4} {t('common.more')}</p>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5">
        <div className="flex items-center gap-2.5 mb-4">
          <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
            <CalendarCheck className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
          </div>
          <h2 className="text-base font-semibold text-[#1C1C1E] dark:text-gray-100">{t('dashboard.upcomingAppointments')}</h2>
        </div>
        {upcoming.length === 0 ? (
          <EmptyState icon="calendar" heading={t('dashboard.noUpcoming')} subtext={t('dashboard.noUpcomingSubtext')} />
        ) : (
          <div className="divide-y divide-gray-50 dark:divide-gray-700/30">
            {upcoming.map((appt, i) => {
              const avatar = getPatientAvatar(appt.name);
              return (
                <motion.div
                  key={appt.appointment_id}
                  initial={reduced ? undefined : { opacity: 0, y: 8 }}
                  animate={reduced ? undefined : { opacity: 1, y: 0 }}
                  transition={reduced ? undefined : { delay: i * 0.04, duration: 0.25, ease: 'easeOut' }}
                  onClick={() => setSelectedAppt(appt)}
                  className="flex items-center justify-between py-3 px-2 rounded-lg hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-4">
                    <div
                      className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-semibold shrink-0"
                      style={{ backgroundColor: avatar.bg, color: avatar.text }}
                    >
                      {avatar.initials}
                    </div>
                    <div>
                      <p className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100">{appt.name}</p>
                      <p className="text-xs text-gray-400 dark:text-gray-500">{appt.appointment_date} at {appt.appointment_time}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-medium ${statusBadgeColors[appt.status] || 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'}`}>
                      {appt.status}
                    </span>
                    <svg className="w-4 h-4 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('dashboard.paymentSummary')}</h3>
          </div>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600 dark:text-gray-400">{t('dashboard.collected')}</span>
              <span className="text-sm font-semibold text-green-600 dark:text-green-400">{formatCurrency(totalCollected)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600 dark:text-gray-400">{t('dashboard.outstanding')}</span>
              <span className="text-sm font-semibold text-orange-500">{formatCurrency(outstandingBalance)}</span>
            </div>
            <div className="border-t border-gray-100 dark:border-gray-700/30 pt-3 flex items-center justify-between">
              <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{t('dashboard.totalRevenue')}</span>
              <span className="text-sm font-bold text-[#4CD964] dark:text-[#6BD879]">{formatCurrency(totalCollected + outstandingBalance)}</span>
            </div>
          </div>
          <div className="mt-4 w-full h-2 bg-gray-100 dark:bg-[#0F1420] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#4CD964] dark:bg-[#6BD879]"
              style={{ width: `${totalCollected + outstandingBalance > 0 ? (totalCollected / (totalCollected + outstandingBalance)) * 100 : 0}%` }}
            />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <History className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('dashboard.recentActivity')}</h3>
          </div>
          <div className="space-y-3">
            {recentActivity.map(appt => {
              const avatar = getPatientAvatar(appt.name);
              return (
                <div key={appt.appointment_id} className="flex items-center gap-3">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-semibold shrink-0"
                    style={{ backgroundColor: avatar.bg, color: avatar.text }}
                  >
                    {avatar.initials}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-gray-700 dark:text-gray-300 truncate">{appt.name}</p>
                    <p className="text-[10px] text-gray-400 dark:text-gray-500">{appt.status} &middot; {appt.appointment_date}</p>
                  </div>
                </div>
              );
            })}
            {recentActivity.length === 0 && (
              <p className="text-xs text-gray-400 dark:text-gray-500 text-center py-3">{t('dashboard.noActivity')}</p>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <Zap className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('dashboard.quickActions')}</h3>
          </div>
          <div className="space-y-2">
            <motion.button onClick={() => setShowAddForm(true)} {...tapProps}
              className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/10 text-[#4CD964] dark:text-[#6BD879] text-sm font-medium hover:bg-[#4CD964]/20 dark:hover:bg-[#6BD879]/20 transition-colors cursor-pointer">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              {t('common.addNew')}
            </motion.button>
            <motion.button onClick={() => navigate('/patients', { state: { focusSearch: true } })} {...tapProps}
              className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-[#0F1420] text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-100 dark:hover:bg-[#1A2235] transition-colors cursor-pointer">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              {t('dashboard.findPatient')}
            </motion.button>
            <motion.button onClick={() => navigate('/analytics')} {...tapProps}
              className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-[#0F1420] text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-100 dark:hover:bg-[#1A2235] transition-colors cursor-pointer">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              {t('dashboard.viewAnalytics')}
            </motion.button>
          </div>
        </div>
      </div>

      {selectedAppt && (
        <AppointmentModal
          appointment={selectedAppt}
          onClose={() => setSelectedAppt(null)}
          onUpdate={() => { reload(); setSelectedAppt(null); }}
        />
      )}

      {showAddForm && (
        <BookAppointmentFlow
          onClose={() => setShowAddForm(false)}
          onSuccess={() => { reload(); setShowAddForm(false); toast.success(t('calendar.appointmentBooked')); }}
        />
      )}
    </div>
  );
}
