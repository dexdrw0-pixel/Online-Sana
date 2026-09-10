import { useState, useMemo } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
  AreaChart, Area, PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { PieChart as PieChartIcon, TrendingUp, LineChart as LineChartIcon, Sparkles } from 'lucide-react';
import { useAppointments } from '../hooks/useAppointments';
import AppointmentsChart from '../components/AppointmentsChart';
import KpiCard from '../components/KpiCard';
import EmptyState from '../components/EmptyState';
import { formatCurrency } from '../utils/formatCurrency';
import { parseAppointmentDate } from '../utils/dates';
import { staggerContainer, cardItem, useReducedMotion } from '../lib/motion';
import { getServiceName } from '../data/servicesData';

const STATUS_COLORS = { Booked: '#F5B942', Completed: '#4CD964', Cancelled: '#E8604C' };

function serviceColor(i) {
  if (i === 0) return '#4CD964';
  if (i === 1) return '#F5B942';
  if (i === 2) return '#E8604C';
  return ['#D1D5DB', '#9CA3AF', '#8A8A8A'][(i - 3) % 3];
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white dark:bg-[#1A2235] rounded-xl shadow-lg border border-gray-100 dark:border-gray-700/50 px-3 py-2 text-xs">
      <p className="font-semibold text-gray-800 dark:text-gray-100 mb-1">{label}</p>
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color }} />
          <span className="text-gray-500 dark:text-gray-400">{p.name}:</span>
          <span className="font-semibold text-gray-800 dark:text-gray-100">{typeof p.value === 'number' ? p.value.toLocaleString() : p.value}</span>
        </div>
      ))}
    </div>
  );
}

function DoughnutChart({ data, totalLabel }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div className="relative w-44 h-44 shrink-0">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            innerRadius={52}
            outerRadius={74}
            paddingAngle={3}
            cornerRadius={4}
            dataKey="value"
            isAnimationActive
            animationDuration={800}
            animationEasing="ease-out"
          >
            {data.map((entry, i) => (
              <Cell key={i} fill={entry.color || STATUS_COLORS[entry.name]} />
            ))}
          </Pie>
          <Tooltip content={<ChartTooltip />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
        <span className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100 leading-none">{total}</span>
        <span className="text-[10px] text-gray-400 dark:text-gray-500 mt-1 uppercase tracking-wide">{totalLabel}</span>
      </div>
    </div>
  );
}

function LegendList({ data }) {
  const { t } = useTranslation();
  const total = data.reduce((s, d) => s + d.value, 0);
  const labelKey = { Booked: 'booked', Completed: 'completed', Cancelled: 'cancelled' };
  return (
    <div className="flex-1 w-full grid gap-2.5">
      {data.map(d => {
        const pct = total > 0 ? Math.round((d.value / total) * 100) : 0;
        const label = labelKey[d.name] ? t(`status.${labelKey[d.name]}`) : d.name;
        const color = d.color || STATUS_COLORS[d.name];
        return (
          <div key={d.name} className="p-3 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-100 dark:border-gray-700/30">
            <div className="flex items-center justify-between mb-2 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
                <span className="text-sm text-gray-600 dark:text-gray-400 truncate">{label}</span>
              </div>
              <span className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100 shrink-0">{d.value} <span className="text-xs font-medium text-gray-400 dark:text-gray-500">({pct}%)</span></span>
            </div>
            <div className="w-full h-1.5 bg-white dark:bg-[#1A2235] rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, backgroundColor: color }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Analytics() {
  const { t } = useTranslation();
  const { appointments, loading } = useAppointments();
  const [period, setPeriod] = useState('month');
  const [showAllServices, setShowAllServices] = useState(false);
  const reduced = useReducedMotion();

  const computed = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const total = appointments.length;
    const booked = appointments.filter(a => a.status === 'Booked').length;
    const cancelled = appointments.filter(a => a.status === 'Cancelled').length;
    const completed = appointments.filter(a => a.status === 'Completed').length;
    const revenueApps = appointments.filter(a => a.status !== 'Cancelled');
    const totalRevenue = revenueApps.reduce((s, a) => s + (a.amount_paid || 0), 0);
    const outstandingBalance = revenueApps.reduce((s, a) => s + ((a.price || 0) - (a.amount_paid || 0)), 0);

    const periodDays = period === 'week' ? 7 : 30;
    const periodMs = periodDays * 24 * 60 * 60 * 1000;
    const periodStart = new Date(todayStart.getTime() - periodMs);
    const prevPeriodStart = new Date(periodStart.getTime() - periodMs);

    function inPeriod(appt, start, end) {
      const d = parseAppointmentDate(appt.appointment_date);
      if (!d) return false;
      return d >= start && d < end;
    }

    const currentApps = appointments.filter(a => inPeriod(a, periodStart, todayStart));
    const prevApps = appointments.filter(a => inPeriod(a, prevPeriodStart, periodStart));

    function calcTrend(current, previous) {
      if (previous === 0) return { direction: current > 0 ? 'up' : current < 0 ? 'down' : 'flat', value: current > 0 ? 100 : 0 };
      const pct = ((current - previous) / previous) * 100;
      return { direction: pct >= 0 ? 'up' : 'down', value: Math.abs(Math.round(pct * 10) / 10) };
    }

    const trends = {
      total: calcTrend(currentApps.length, prevApps.length),
      completed: calcTrend(currentApps.filter(a => a.status === 'Completed').length, prevApps.filter(a => a.status === 'Completed').length),
      totalRevenue: calcTrend(currentApps.filter(a => a.status !== 'Cancelled').reduce((s, a) => s + (a.amount_paid || 0), 0), prevApps.filter(a => a.status !== 'Cancelled').reduce((s, a) => s + (a.amount_paid || 0), 0)),
      outstandingBalance: calcTrend(currentApps.filter(a => a.status !== 'Cancelled').reduce((s, a) => s + ((a.price || 0) - (a.amount_paid || 0)), 0), prevApps.filter(a => a.status !== 'Cancelled').reduce((s, a) => s + ((a.price || 0) - (a.amount_paid || 0)), 0)),
      cancelled: calcTrend(currentApps.filter(a => a.status === 'Cancelled').length, prevApps.filter(a => a.status === 'Cancelled').length),
    };

    const dayMap = {};
    appointments.forEach(a => {
      if (a.status === 'Cancelled') return;
      if (!dayMap[a.appointment_date]) dayMap[a.appointment_date] = { date: a.appointment_date, count: 0, revenue: 0, outstanding: 0 };
      dayMap[a.appointment_date].count += 1;
      dayMap[a.appointment_date].revenue += a.amount_paid || 0;
      dayMap[a.appointment_date].outstanding += (a.price || 0) - (a.amount_paid || 0);
    });
    const appointmentsPerDay = Object.entries(dayMap)
      .map(([date, d]) => ({ date, ...d }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const svcMap = {};
    appointments.forEach(a => {
      svcMap[a.service_requested] = (svcMap[a.service_requested] || 0) + 1;
    });
    const topServices = Object.entries(svcMap)
      .map(([service, count]) => ({ service: getServiceName(service) || service, count }))
      .sort((a, b) => b.count - a.count);

    return {
      stats: { total, booked, cancelled, completed, totalRevenue, outstandingBalance },
      trends,
      appointmentsPerDay,
      topServices,
    };
  }, [appointments, period]);

  const statusPie = (() => {
    const booked = appointments.filter(a => a.status === 'Booked').length;
    const completed = appointments.filter(a => a.status === 'Completed').length;
    const cancelled = appointments.filter(a => a.status === 'Cancelled').length;
    return [
      { name: 'Booked', value: booked },
      { name: 'Completed', value: completed },
      { name: 'Cancelled', value: cancelled },
    ];
  })();

  const patientGrowth = (() => {
    const seen = new Set();
    const daily = {};
    appointments
      .sort((a, b) => a.appointment_date.localeCompare(b.appointment_date))
      .forEach(a => {
        if (!daily[a.appointment_date]) daily[a.appointment_date] = { date: a.appointment_date, unique: 0, cumulative: 0 };
        if (!seen.has(a.name)) {
          seen.add(a.name);
          daily[a.appointment_date].unique += 1;
        }
      });
    let cum = 0;
    return Object.values(daily).map(d => {
      cum += d.unique;
      return { ...d, cumulative: cum };
    });
  })();

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 bg-gray-200 dark:bg-[#1A2235] rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-28 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="h-80 bg-gray-100 dark:bg-[#1A2235] rounded-2xl animate-pulse" />
      </div>
    );
  }

  const { stats, trends, topServices, appointmentsPerDay } = computed;

  const animProps = reduced ? {} : { initial: 'hidden', animate: 'visible' };

  const topServicesChartData = topServices
    .slice(0, showAllServices ? topServices.length : 5)
    .map((svc, i) => ({
      name: svc.service || svc.name,
      value: svc.count,
      color: serviceColor(i),
    }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('analytics.title')}</h1>
        <div className="flex bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5">
          {['week', 'month'].map(opt => (
            <motion.button
              key={opt}
              onClick={() => setPeriod(opt)}
              whileTap={reduced ? undefined : { scale: 0.97 }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer capitalize ${
                period === opt ? 'bg-white dark:bg-[#1A2235] shadow-sm text-[#1C1C1E] dark:text-gray-100' : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
              }`}
            >
              {opt}
            </motion.button>
          ))}
        </div>
      </div>

      <motion.div variants={!reduced ? staggerContainer : undefined} {...animProps} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <motion.div variants={cardItem}>
          <KpiCard
            icon="calendar"
            label={t('analytics.totalAppointments')}
            value={stats.total || 0}
            valueClass="stat-value stat-value--success"
            change={trends.total ? { direction: trends.total.direction, value: trends.total.value } : undefined}
          />
        </motion.div>
        <motion.div variants={cardItem}>
          <KpiCard
            icon="xcircle"
            label={t('analytics.cancelled')}
            value={stats.cancelled || 0}
            valueClass="stat-value stat-value--danger"
            color="#E8604C"
            change={trends.cancelled ? { direction: trends.cancelled.direction, value: trends.cancelled.value } : undefined}
          />
        </motion.div>
        <motion.div variants={cardItem}>
          <KpiCard
            icon="checkcircle"
            label={t('analytics.completed')}
            value={stats.completed || 0}
            valueClass="stat-value stat-value--success"
            color="#4CD964"
            change={trends.completed ? { direction: trends.completed.direction, value: trends.completed.value } : undefined}
          />
        </motion.div>
        <motion.div variants={cardItem}>
          <KpiCard
            icon="dollar"
            label={t('analytics.totalRevenue')}
            value={formatCurrency(stats.totalRevenue || 0)}
            valueClass="stat-value stat-value--success"
            color="#4CD964"
            change={trends.totalRevenue ? { direction: trends.totalRevenue.direction, value: trends.totalRevenue.value } : undefined}
          />
        </motion.div>
        <motion.div variants={cardItem}>
          <KpiCard
            icon="wallet"
            label={t('analytics.outstanding')}
            value={formatCurrency(stats.outstandingBalance || 0)}
            valueClass="stat-value stat-value--warning"
            color="#E8604C"
            change={trends.outstandingBalance ? { direction: trends.outstandingBalance.direction, value: trends.outstandingBalance.value } : undefined}
          />
        </motion.div>
      </motion.div>

      <AppointmentsChart appointments={appointments} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <PieChartIcon className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('analytics.appointmentStatus')}</h3>
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-6">
            <DoughnutChart data={statusPie} totalLabel={t('analytics.appointmentsTotal')} />
            <LegendList data={statusPie} />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('analytics.patientGrowth')}</h3>
          </div>
          {patientGrowth.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={patientGrowth} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="growth-gradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4CD964" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="#4CD964" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" className="dark:opacity-20" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} tickFormatter={v => v?.slice(5) || ''} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={20} />
                <Tooltip content={<ChartTooltip />} />
                <Area type="monotone" dataKey="cumulative" stroke="#4CD964" strokeWidth={2} fill="url(#growth-gradient)" isAnimationActive animationDuration={800} animationEasing="ease-out" />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState icon="users" heading={t('analytics.noPatientGrowth')} />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <LineChartIcon className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">{t('analytics.revenueTrend')}</h3>
          </div>
          {appointmentsPerDay.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={appointmentsPerDay} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="revenue-gradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4CD964" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="#4CD964" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" className="dark:opacity-20" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} tickFormatter={v => v?.slice(5) || ''} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={55} tickFormatter={v => `${Number(v).toLocaleString()} DZD`} />
                <Tooltip content={<ChartTooltip />} />
                <Area type="monotone" dataKey="revenue" stroke="#4CD964" strokeWidth={2} fill="url(#revenue-gradient)" name="Revenue" isAnimationActive animationDuration={800} animationEasing="ease-out" />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState icon="chart" heading={t('analytics.noRevenueData')} />
          )}
        </div>

        <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider flex items-center justify-between flex-1">
            {t('analytics.topServices')}
            {topServices.length > 5 && (
              <button
                onClick={() => setShowAllServices(s => !s)}
                className="text-xs font-medium normal-case text-gray-500 dark:text-gray-400 hover:text-[#4CD964] dark:hover:text-[#6BD879] transition-colors cursor-pointer tracking-normal"
              >
                {showAllServices ? t('analytics.showLess') : t('analytics.seeAll')}
              </button>
            )}
          </h3>
          </div>
          {topServices.length > 0 ? (
            <div className="flex flex-col sm:flex-row items-center gap-6">
              <DoughnutChart data={topServicesChartData} totalLabel={t('analytics.topServices')} />
              <LegendList data={topServicesChartData} />
            </div>
          ) : (
            <EmptyState icon="chart" heading={t('analytics.noServiceData')} />
          )}
        </div>
      </div>
    </div>
  );
}
