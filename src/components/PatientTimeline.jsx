// PatientTimeline — unified chronological patient history (read-only feed).
// Events are DERIVED server-side from appointments, plans, payments, notes
// and files (no separate event store). Detailed sections stay where they are;
// clicking an event jumps to its original record via the parent callbacks.
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Calendar, CheckCircle2, XCircle, ClipboardList, BadgeCheck, Flag,
  Wallet, StickyNote, FileUp,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { fetchPatientTimeline } from '../api';
import { clinicCurrency } from '../lib/planning';
import { formatCurrency } from '../utils/formatCurrency';
import { todayLocal } from '../utils/dates';

const PAGE = 10;

const KIND_ICON = {
  appointment_created: Calendar,
  appointment_completed: CheckCircle2,
  appointment_canceled: XCircle,
  plan_created: ClipboardList,
  plan_approved: BadgeCheck,
  plan_status: Flag,
  payment: Wallet,
  note: StickyNote,
  file: FileUp,
};

const KIND_TAB = { note: 'notes', file: 'files', payment: 'payments' };
const KIND_FILTER = {
  appointment: ['appointment_created', 'appointment_completed', 'appointment_canceled'],
  plan: ['plan_created', 'plan_approved', 'plan_status'],
  payment: ['payment'],
  note: ['note'],
  file: ['file'],
};

function dayKey(iso) {
  return String(iso || '').slice(0, 10);
}

export default function PatientTimeline({ groupIds, onOpenAppointment, onOpenPlan, onGoTab }) {
  const { t, i18n } = useTranslation();
  const { clinic } = useAuth();
  const currency = clinicCurrency(clinic);
  const [events, setEvents] = useState([]);
  const [visible, setVisible] = useState(PAGE);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState(['appointment', 'plan', 'payment', 'note', 'file']);
  const groupKey = useMemo(() => JSON.stringify(groupIds || []), [groupIds]);

  const load = useCallback(async () => {
    const ids = (groupIds || []).filter(Boolean);
    if (!ids.length) { setEvents([]); setLoading(false); return; }
    setLoading(true);
    try {
      const lists = await Promise.all(ids.map((id) => fetchPatientTimeline(id, { limit: 50 })));
      const merged = [];
      const seen = new Set();
      for (const { events: evts } of lists) {
        for (const e of evts || []) {
          const key = `${e.kind}:${e.ref_id}:${e.occurred_at}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(e);
        }
      }
      merged.sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
      setEvents(merged);
    } catch {
      setEvents([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupKey]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setVisible(PAGE); }, [groupKey]);

  const shown = useMemo(() => {
    const allowed = new Set();
    for (const f of filters) for (const k of KIND_FILTER[f] || []) allowed.add(k);
    return events.filter((e) => allowed.has(e.kind)).slice(0, visible);
  }, [events, filters, visible]);

  const totalFiltered = useMemo(() => {
    const allowed = new Set();
    for (const f of filters) for (const k of KIND_FILTER[f] || []) allowed.add(k);
    return events.filter((e) => allowed.has(e.kind)).length;
  }, [events, filters]);

  const toggleFilter = (f) => {
    setFilters((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]));
    setVisible(PAGE);
  };

  const headerFor = (iso) => {
    const key = dayKey(iso);
    const today = todayLocal();
    const y = new Date(`${today}T12:00:00`);
    y.setDate(y.getDate() - 1);
    const yy = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    if (key === today) return t('timeline.today');
    if (key === yy) return t('timeline.yesterday');
    return new Date(`${key}T12:00:00`).toLocaleDateString(i18n.language, {
      weekday: 'long', month: 'short', day: 'numeric',
    });
  };

  const stamp = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const handleClick = (e) => {
    const extra = e.extra || {};
    if (e.kind.startsWith('appointment') && extra.appointment_id) {
      onOpenAppointment?.(extra.appointment_id);
    } else if (e.kind.startsWith('plan') && extra.plan_id) {
      onOpenPlan?.(extra.plan_id);
    } else if (KIND_TAB[e.kind]) {
      onGoTab?.(KIND_TAB[e.kind]);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-14 bg-gray-100 dark:bg-[#0F1420] rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  if (!events.length) {
    return (
      <div className="py-6 text-center text-sm text-gray-400 dark:text-gray-500">
        <p>{t('timeline.empty')}</p>
      </div>
    );
  }

  let lastHeader = null;
  return (
    <div>
      <div className="flex items-center gap-1.5 flex-wrap mb-4">
        {['appointment', 'plan', 'payment', 'note', 'file'].map((f) => {
          const on = filters.includes(f);
          return (
            <button
              key={f}
              onClick={() => toggleFilter(f)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                on
                  ? 'border-[#4CD964] dark:border-[#6BD879] text-[#16a34a] dark:text-[#6BD879] bg-[#4CD964]/10'
                  : 'border-gray-200 dark:border-gray-700 text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-[#0F1420]'
              }`}
            >
              {t(`timeline.filter_${f}`)}
            </button>
          );
        })}
      </div>

      <div className="relative">
        <div className="absolute top-0 bottom-0 w-px bg-gray-200 dark:bg-gray-700/60 start-[13px]" aria-hidden />
        <div className="space-y-1">
          {shown.map((e, idx) => {
            const header = headerFor(e.occurred_at);
            const showHeader = header !== lastHeader;
            lastHeader = header;
            const Icon = KIND_ICON[e.kind] || Calendar;
            return (
              <div key={`${e.kind}-${e.ref_id}-${e.occurred_at}-${idx}`}>
                {showHeader && (
                  <p className="ps-9 pt-3 pb-1 text-[11px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">
                    {header}
                  </p>
                )}
                <button
                  onClick={() => handleClick(e)}
                  className="relative w-full flex items-start gap-3 ps-0 pe-2 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-[#0F1420]/70 transition-colors cursor-pointer text-start"
                >
                  <span className="relative z-10 w-7 h-7 rounded-full bg-white dark:bg-[#1A2235] border border-gray-200 dark:border-gray-700 flex items-center justify-center shrink-0">
                    <Icon className="w-3.5 h-3.5 text-gray-500 dark:text-gray-400" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-gray-800 dark:text-gray-100 truncate">
                      {e.title || '—'}
                      {e.kind === 'payment' && e.amount != null && (
                        <span className="text-green-600 dark:text-green-400 font-semibold"> · {formatCurrency(e.amount, 2, currency)}</span>
                      )}
                    </span>
                    {(e.subtitle || e.occurred_at) && (
                      <span className="block text-xs text-gray-400 dark:text-gray-500 truncate">
                        {[e.subtitle, stamp(e.occurred_at)].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {totalFiltered > visible && (
        <button
          onClick={() => setVisible((v) => v + PAGE)}
          className="mt-3 w-full py-2 rounded-xl border border-gray-200 dark:border-gray-700 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#0F1420] transition-colors cursor-pointer"
        >
          {t('timeline.showMore', { count: totalFiltered - visible })}
        </button>
      )}
    </div>
  );
}
