import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useReducedMotion } from '../lib/motion';
import {
  CreditCard, Building2, Settings as SettingsIcon, Server, ShieldCheck,
  RefreshCw, HardDriveDownload, Loader2, KeyRound, Network
} from 'lucide-react';
import TimePicker from '../components/TimePicker';
import { apiFetch } from '../lib/apiClient';
import { isSubscriptionCurrent } from '../lib/account';
import { planLabelKey } from '../lib/plans';
import { isSupabaseConfigured } from '../lib/supabaseClient';
import PasswordChangeForm from '../components/PasswordChangeForm';
import toast from 'react-hot-toast';

const desktop = (typeof window !== 'undefined' && window.sanaDesktop) || null;

export default function Settings() {
  const { t, i18n } = useTranslation();
  const { clinicId, profile, refreshClinic } = useAuth();
  const reduced = useReducedMotion();
  const [activeTab, setActiveTab] = useState('general');
  const [loading, setLoading] = useState(true);
  const subscriptionActive = isSubscriptionCurrent(profile);
  const planId = profile?.plan || profile?.requested_plan || null;
  const expiryDate = profile?.subscription_expires_at
    ? new Date(profile.subscription_expires_at)
    : null;
  const expiryLabel =
    expiryDate && !Number.isNaN(expiryDate.getTime())
      ? new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'medium' }).format(expiryDate)
      : null;

  const mode = desktop?.config?.mode || 'single';
  const TABS = [
    { id: 'general', label: t('settings.general') },
    { id: 'clinic', label: t('settings.clinic') },
    ...(mode === 'server' ? [{ id: 'server', label: t('settings.server', 'Server') }] : []),
  ];

  const [form, setForm] = useState({
    clinicName: '',
    phone: '',
    address: '',
    businessHoursOpen: '09:00',
    businessHoursClose: '18:00',
    logoUrl: '',
    instagram: '',
    facebook: '',
    currency: 'DZD',
    slotBufferMinutes: 10,
  });

  useEffect(() => {
    if (!clinicId) return;
    setLoading(true);
    apiFetch(`/clinics/${clinicId}`)
      .then((data) => {
        if (data) {
          setForm({
            clinicName: data.name || '',
            phone: data.phone || '',
            address: data.address || '',
            businessHoursOpen: data.business_hours_open || '09:00',
            businessHoursClose: data.business_hours_close || '18:00',
            logoUrl: data.logo_url || '',
            instagram: data.instagram_handle || '',
            facebook: data.facebook_page || '',
            currency: data.currency || 'DZD',
            slotBufferMinutes: Number.isFinite(Number(data.slot_buffer_minutes)) ? Number(data.slot_buffer_minutes) : 10,
          });
        }
      })
      .catch((err) => {
        console.error('[Settings] Failed to load clinic:', err.message);
      })
      .finally(() => setLoading(false));
  }, [clinicId]);

  const handleChange = (field) => (e) => {
    setForm(prev => ({ ...prev, [field]: e.target.value }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      await apiFetch(`/clinics/${clinicId}`, {
        method: 'PATCH',
        body: {
          name: form.clinicName,
          phone: form.phone,
          address: form.address,
          business_hours_open: form.businessHoursOpen,
          business_hours_close: form.businessHoursClose,
          logo_url: form.logoUrl,
          instagram_handle: form.instagram,
          facebook_page: form.facebook,
          currency: (form.currency || 'DZD').toUpperCase().slice(0, 8),
          slot_buffer_minutes: Math.max(0, Math.min(120, Number(form.slotBufferMinutes) || 0)),
        },
      });
      await refreshClinic();
      toast.success(t('settings.saveSuccess'));
    } catch (err) {
      toast.error(t('settings.saveError') + ': ' + err.message);
    }
  };

  const tapProps = reduced ? {} : { whileTap: { scale: 0.97 } };

  // ── Server tab state ───────────────────────────────────────────────────────
  const [pairingCode, setPairingCode] = useState(null);
  const [lanAddress, setLanAddress] = useState(null);
  const [regenerating, setRegenerating] = useState(false);
  const [backups, setBackups] = useState([]);
  const [backingUp, setBackingUp] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);

  const loadServerState = useCallback(async () => {
    try {
      const [statusData, backupsData] = await Promise.all([
        apiFetch('/lan/status'),
        apiFetch('/lan/backups').catch(() => ({ backups: [] })),
      ]);
      setPairingCode(statusData.pairingCode);
      setLanAddress(desktop?.config?.lanAddress || null);
      setAutostart(!!statusData.autostart);
      setBackups(backupsData.backups || []);
    } catch (err) {
      console.warn('[Settings] server state:', err.message);
    }
  }, []);

  useEffect(() => {
    if (mode === 'server') loadServerState();
  }, [mode, loadServerState]);

  const regenerateCode = async () => {
    if (!window.confirm(t('settings.regenerateConfirm', 'Rotating the code will only affect new devices. Continue?'))) return;
    setRegenerating(true);
    try {
      const data = await apiFetch('/lan/regenerate', { method: 'POST' });
      setPairingCode(data.pairingCode);
      toast.success(t('settings.codeRotated', 'Pairing code rotated'));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRegenerating(false);
    }
  };

  const runBackup = async () => {
    setBackingUp(true);
    try {
      const data = await apiFetch('/lan/backup', { method: 'POST' });
      toast.success(t('settings.backupDone', 'Backup saved'));
      await loadServerState();
      void data;
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBackingUp(false);
    }
  };

  const toggleAutostart = async () => {
    setServerBusy(true);
    try {
      const next = !autostart;
      await desktop?.setAutostart(next);
      setAutostart(next);
      toast.success(next ? t('settings.autostartOn', 'Server will start with Windows') : t('settings.autostartOff', 'Auto-start disabled'));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setServerBusy(false);
    }
  };

  const formatSize = (bytes) => {
    if (!bytes && bytes !== 0) return '—';
    const mb = bytes / (1024 * 1024);
    return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
  };

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-[#1C1C1E] dark:text-gray-100">{t('settings.title')}</h1>

      <div className="flex bg-gray-100 dark:bg-[#0F1420] rounded-lg p-0.5 w-fit">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-all cursor-pointer ${
              activeTab === tab.id
                ? 'bg-white dark:bg-[#1A2235] shadow-sm text-[#1C1C1E] dark:text-gray-100'
                : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {activeTab === 'general' && (
            <div className="space-y-6">
              {/* Subscription card */}
              <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6">
                <div className="flex items-center gap-2.5 mb-4">
                  <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                    <CreditCard className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                  </div>
                  <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.subscription')}</h3>
                </div>
                <div className="space-y-2.5">
                  {planId && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">{t('settings.plan')}</span>
                      <span className="font-medium text-gray-700 dark:text-gray-200">{t(planLabelKey(planId))}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">{t('settings.status')}</span>
                    {subscriptionActive ? (
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-[#16a34a] dark:text-[#6BD879]">
                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#4CD964]" />
                        {t('settings.active')}
                      </span>
                    ) : (
                      <span className="text-xs font-semibold text-red-500 dark:text-red-400">{t('settings.inactive')}</span>
                    )}
                  </div>
                  {expiryLabel && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">{t('settings.activeUntil')}</span>
                      <span className="font-medium text-gray-700 dark:text-gray-200">{expiryLabel}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Clinic Information card */}
              <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                  <Building2 className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                </div>
                <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.generalInformation')}</h3>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.clinicName')}</label>
                <input
                  type="text"
                  value={form.clinicName}
                  onChange={handleChange('clinicName')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.phoneNumber')}</label>
                <input
                  type="text"
                  value={form.phone}
                  onChange={handleChange('phone')}
                  placeholder={t('settings.phonePlaceholder')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.address')}</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={handleChange('address')}
                  placeholder={t('settings.addressPlaceholder')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                />
              </div>

              <motion.button
                type="submit"
                disabled={loading}
                {...tapProps}
                className="px-6 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
              >
                {t('common.saveSettings')}
              </motion.button>
            </div>
            </div>
          )}

          {activeTab === 'clinic' && (
            <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                  <SettingsIcon className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                </div>
                <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.clinicOperations')}</h3>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.openingTime')}</label>
                  <TimePicker
                    value={form.businessHoursOpen}
                    onChange={(v) => setForm({...form, businessHoursOpen: v})}
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.closingTime')}</label>
                  <TimePicker
                    value={form.businessHoursClose}
                    onChange={(v) => setForm({...form, businessHoursClose: v})}
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.currency')}</label>
                  <input
                    type="text"
                    value={form.currency}
                    onChange={handleChange('currency')}
                    placeholder="DZD"
                    maxLength={8}
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm uppercase"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.slotBuffer')}</label>
                  <input
                    type="number" min="0" max="120" step="5"
                    value={form.slotBufferMinutes}
                    onChange={handleChange('slotBufferMinutes')}
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.logoUrl')}</label>
                <input
                  type="text"
                  value={form.logoUrl}
                  onChange={handleChange('logoUrl')}
                  placeholder={t('settings.logoUrlPlaceholder')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm"
                />
                {form.logoUrl && (
                  <div className="mt-2 flex items-center gap-3">
                    <img src={form.logoUrl} alt={t('settings.logoPreview')} className="w-10 h-10 rounded-lg object-cover border border-gray-200 dark:border-gray-700" onError={(e) => { e.target.style.display = 'none'; }} />
                    <span className="text-xs text-gray-400 dark:text-gray-500">{t('settings.logoPreview')}</span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.instagram')}</label>
                <input type="text" value={form.instagram} onChange={handleChange('instagram')} placeholder={t('settings.instagramPlaceholder')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.facebook')}</label>
                <input type="text" value={form.facebook} onChange={handleChange('facebook')} placeholder={t('settings.facebookPlaceholder')}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-[#4CD964]/30 text-sm" />
              </div>

              <motion.button
                type="submit"
                disabled={loading}
                {...tapProps}
                className="px-6 py-2.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-xl font-medium text-sm transition-colors cursor-pointer"
              >
                {t('common.saveSettings')}
              </motion.button>
            </div>
          )}

          {activeTab === 'server' && (
            <div className="space-y-6">
              {/* Server role + address */}
              <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                    <Server className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.serverRole', 'Clinic server')}</h3>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                      {t('settings.serverDesc2', 'This computer hosts the clinic database. Other computers on your network connect to it.')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl bg-gray-50 dark:bg-[#0F1420] border border-gray-200 dark:border-gray-700 px-4 py-3">
                  <div className="flex items-center gap-2.5 text-sm text-gray-600 dark:text-gray-300">
                    <Network className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                    {t('settings.serverAddress', 'Server address')}
                  </div>
                  <code className="text-sm font-mono text-[#16a34a] dark:text-[#6BD879]">
                    {lanAddress ? `${lanAddress}:${desktop?.config?.fileBase ? new URL(desktop.config.fileBase).port || 4100 : 4100}` : '—'}
                  </code>
                </div>
              </div>

              {/* Pairing code */}
              <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                    <KeyRound className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.pairingCode', 'Pairing code')}</h3>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                      {t('settings.pairingHint2', 'An operator types this on a clinic computer to authorize it to use this server.')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <code className="text-2xl font-mono font-bold tracking-[0.3em] text-[#16a34a] dark:text-[#6BD879]">
                    {pairingCode || '••••••'}
                  </code>
                  <motion.button
                    onClick={regenerateCode}
                    disabled={regenerating}
                    {...tapProps}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {regenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                    {t('settings.rotateCode', 'Rotate code')}
                  </motion.button>
                </div>

                <label className="flex items-center gap-2.5 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autostart}
                    onChange={toggleAutostart}
                    disabled={serverBusy}
                    className="w-4 h-4 accent-[#4CD964]"
                  />
                  {t('settings.autostart', 'Start the clinic server automatically when Windows starts')}
                </label>
              </div>

              {/* Backups */}
              <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">{t('settings.backups', 'Automatic backups')}</h3>
                      <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                        {t('settings.backupsDesc', 'The database is backed up automatically and the newest copies are kept.')}
                      </p>
                    </div>
                  </div>
                  <motion.button
                    onClick={runBackup}
                    disabled={backingUp}
                    {...tapProps}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white transition-colors cursor-pointer"
                  >
                    {backingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <HardDriveDownload className="w-4 h-4" />}
                    {t('settings.backupNow', 'Back up now')}
                  </motion.button>
                </div>

                {backups.length > 0 && (
                  <div className="rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-gray-50 dark:bg-[#0F1420] text-left text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                          <th className="px-4 py-2 font-medium">{t('settings.backupName', 'Backup')}</th>
                          <th className="px-4 py-2 font-medium">{t('settings.backupSize', 'Size')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {backups.slice(0, 8).map((b) => (
                          <tr key={b.name} className="border-t border-gray-100 dark:border-gray-700/50">
                            <td className="px-4 py-2 font-mono text-xs text-gray-600 dark:text-gray-300 truncate max-w-[260px]">{b.name}</td>
                            <td className="px-4 py-2 text-xs text-gray-500 dark:text-gray-400">{formatSize(b.size)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </form>

        {activeTab === 'general' && isSupabaseConfigured && (
          <div className="bg-white dark:bg-[#1A2235] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none dark:border dark:border-gray-700/50 p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">
                  {t('passwordChange.title', 'Change password')}
                </h3>
                <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                  {t('passwordChange.description', 'Verify your current password, then choose a new one.')}
                </p>
              </div>
            </div>
            <PasswordChangeForm
              variant="settings"
              onSuccess={() => toast.success(t('passwordChange.success', 'Password updated.'))}
            />
          </div>
        )}
    </div>
  );
}