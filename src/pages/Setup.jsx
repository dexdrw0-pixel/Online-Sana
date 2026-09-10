import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../lib/motion';
import {
  Server, MonitorSmartphone, Laptop, Search, RefreshCw, Check, Loader2,
  ArrowLeft, ShieldCheck, Wifi, Network
} from 'lucide-react';

const desktop = (typeof window !== 'undefined' && window.sanaDesktop) || null;

function Card({ icon: Icon, title, desc, onClick, selected, badge }) {
  const reduced = useReducedMotion();
  return (
    <motion.button
      onClick={onClick}
      whileHover={reduced ? undefined : { y: -3 }}
      whileTap={reduced ? undefined : { scale: 0.98 }}
      className={`relative flex flex-col items-start text-left gap-3 p-6 rounded-2xl border transition-colors cursor-pointer ${
        selected
          ? 'border-[#4CD964] bg-[#4CD964]/5 dark:bg-[#6BD879]/10 shadow-[0_0_0_2px_rgba(76,217,100,0.25)]'
          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] hover:border-[#4CD964]/50'
      }`}
    >
      {badge && (
        <span className="absolute top-4 right-4 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide text-[#16a34a] dark:text-[#6BD879] bg-[#4CD964]/10">
          {badge}
        </span>
      )}
      <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center">
        <Icon className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
      </div>
      <div>
        <h3 className="text-base font-semibold text-[#1C1C1E] dark:text-gray-100">{title}</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 leading-relaxed">{desc}</p>
      </div>
      {selected && (
        <span className="absolute bottom-4 right-4 w-6 h-6 rounded-full bg-[#4CD964] text-white flex items-center justify-center">
          <Check className="w-4 h-4" />
        </span>
      )}
    </motion.button>
  );
}

function StepIndicator({ step }) {
  const labels = [1, 2, 3];
  return (
    <div className="flex items-center justify-center gap-2 mb-8">
      {labels.map((n) => (
        <div key={n} className={`flex items-center gap-2 ${n > 1 ? '' : ''}`}>
          {n > 1 && <div className={`w-10 h-px ${step >= n ? 'bg-[#4CD964]' : 'bg-gray-300 dark:bg-gray-600'}`} />}
          <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold ${
            step >= n
              ? 'bg-[#4CD964] text-white'
              : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300'
          }`}>
            {n}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Setup() {
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const reduced = useReducedMotion();

  const [step, setStep] = useState(1);
  const [role, setRole] = useState(null); // 'server' | 'client' | 'single'
  const [autostart, setAutostart] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [servers, setServers] = useState([]);
  const [selectedServer, setSelectedServer] = useState(null);
  const [pairingCode, setPairingCode] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [manualHost, setManualHost] = useState('');
  const [manualPort, setManualPort] = useState('4100');
  const [manualError, setManualError] = useState('');
  const [manualOpen, setManualOpen] = useState(false);

  const roleMeta = {
    single: { title: t('setup.singleTitle', 'Use Sana on this computer only'), desc: t('setup.singleDesc', 'All data stays on this PC. Choose this for a one-computer clinic.') },
    server: { title: t('setup.serverTitle', 'This computer is the clinic server'), desc: t('setup.serverDesc', 'Sana hosts the database here and other computers on your clinic network can connect to it.') },
    client: { title: t('setup.clientTitle', 'Connect to an existing Sana clinic'), desc: t('setup.clientDesc', 'This computer uses the clinic data stored on the server computer over your local network.') },
  };

  const acceptRole = () => {
    if (role === 'single') {
      setBusy(true);
      desktop.applyMode({ mode: 'single', autostart }).catch(() => setBusy(false));
      return;
    }
    setStep(2);
  };

  const startScan = async () => {
    setScanning(true);
    setServers([]);
    const found = await desktop.scanServers().catch(() => []);
    setServers(found);
    setScanning(false);
  };

  const startServer = async () => {
    setBusy(true);
    await desktop.applyMode({ mode: 'server', autostart });
  };

  // Parse the manual "address[:port]" input into the same shape a discovered
  // server has, so the pairing flow is identical for both paths.
  const parseManualTarget = () => {
    let host = (manualHost || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    let port = manualPort.trim();
    const lastColon = host.lastIndexOf(':');
    if (lastColon > -1) {
      const tail = host.slice(lastColon + 1);
      if (/^\d+$/.test(tail)) {
        if (port === '4100') port = tail;
        host = host.slice(0, lastColon);
      }
    }
    if (!host) return { error: t('setup.manualHostError', 'Enter the server address') };
    const num = Number(port);
    if (!Number.isInteger(num) || num < 1 || num > 65535) {
      return { error: t('setup.manualPortError', 'Port must be a number between 1 and 65535') };
    }
    return { target: { id: `${host}:${num}`, name: `${host}:${num}`, address: host, port: num } };
  };

  const pairManual = () => {
    const parsed = parseManualTarget();
    if (parsed.error) {
      setManualError(parsed.error);
      return;
    }
    setManualError('');
    setSelectedServer(parsed.target);
    doPair(parsed.target);
  };

  const doPair = async (target) => {
    const srv = target || selectedServer;
    if (!srv || !pairingCode.trim()) return;
    setPairingBusy(true);
    setPairingError('');
    try {
      const res = await fetch(`http://${srv.address}:${srv.port}/api/pairing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pairingCode.trim().toUpperCase() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPairingError(data?.error || 'Invalid pairing code');
        return;
      }
      await desktop.applyMode({
        mode: 'client',
        serverAddress: `http://${srv.address}:${srv.port}`,
        deviceToken: data.deviceToken,
        serverId: data.serverId,
        autostart,
      });
    } catch {
      setPairingError(t('setup.connectionFailed', 'Could not reach that server. Check the connection and try again.'));
    } finally {
      setPairingBusy(false);
    }
  };

  const page = (
    <div className={`min-h-screen flex ${isDark ? 'bg-[#0F1420]' : 'bg-gray-50'}`}>
      <div className="flex-1 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-3xl">
          <div className="flex items-center gap-3 mb-10 justify-center">
            <div className="w-10 h-10 rounded-xl bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center">
              <Network className="w-5 h-5 text-[#16a34a] dark:text-[#6BD879]" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#1C1C1E] dark:text-gray-100">
                {t('setup.title', 'Welcome to Sana')}
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('setup.subtitle', 'Tell us how this computer will use Sana.')}
              </p>
            </div>
          </div>

          <StepIndicator step={step} />

          <AnimatePresence mode="wait">
            {step === 1 && (
              <motion.div
                key="role"
                initial={reduced ? undefined : { opacity: 0, y: 12 }}
                animate={reduced ? undefined : { opacity: 1, y: 0 }}
                exit={reduced ? undefined : { opacity: 0, y: -8 }}
                className="grid md:grid-cols-3 gap-4"
              >
                <div className="flex flex-col gap-4">
                  <Card
                    icon={Laptop}
                    title={roleMeta.single.title}
                    desc={roleMeta.single.desc}
                    selected={role === 'single'}
                    onClick={() => setRole('single')}
                  />
                </div>
                <Card
                  icon={Server}
                  title={roleMeta.server.title}
                  desc={roleMeta.server.desc}
                  badge={t('setup.recommended', 'Recommended for the main clinic PC')}
                  selected={role === 'server'}
                  onClick={() => setRole('server')}
                />
                <Card
                  icon={MonitorSmartphone}
                  title={roleMeta.client.title}
                  desc={roleMeta.client.desc}
                  selected={role === 'client'}
                  onClick={() => setRole('client')}
                />
              </motion.div>
            )}

            {step === 2 && role === 'server' && (
              <motion.div
                key="server"
                initial={reduced ? undefined : { opacity: 0, y: 12 }}
                animate={reduced ? undefined : { opacity: 1, y: 0 }}
                exit={reduced ? undefined : { opacity: 0, y: -8 }}
                className="bg-white dark:bg-[#1A2235] rounded-2xl border border-gray-200 dark:border-gray-700 p-6 space-y-5 max-w-md mx-auto"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center">
                    <ShieldCheck className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">
                      {t('setup.serverConfirmTitle', 'Set up this PC as the clinic server')}
                    </h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      {t('setup.serverConfirmDesc', 'Other computers on your network will connect to this one. A private pairing code will be created for them.')}
                    </p>
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autostart}
                    onChange={(e) => setAutostart(e.target.checked)}
                    className="w-4 h-4 accent-[#4CD964]"
                  />
                  {t('setup.autostart', 'Start the Sana server automatically when Windows starts')}
                </label>

                <motion.button
                  onClick={startServer}
                  disabled={busy}
                  whileTap={reduced ? undefined : { scale: 0.97 }}
                  className="w-full py-3 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium text-sm transition-colors cursor-pointer flex items-center justify-center gap-2"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {busy ? t('setup.settingUp', 'Setting up…') : t('setup.iAmTheServer', 'I am the clinic server')}
                </motion.button>

                <button
                  onClick={() => setStep(1)}
                  className="w-full flex items-center justify-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> {t('setup.back', 'Back')}
                </button>
              </motion.div>
            )}

            {step === 2 && role === 'client' && (
              <motion.div
                key="client"
                initial={reduced ? undefined : { opacity: 0, y: 12 }}
                animate={reduced ? undefined : { opacity: 1, y: 0 }}
                exit={reduced ? undefined : { opacity: 0, y: -8 }}
                className="bg-white dark:bg-[#1A2235] rounded-2xl border border-gray-200 dark:border-gray-700 p-6 space-y-5 max-w-md mx-auto"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#4CD964]/10 dark:bg-[#6BD879]/20 flex items-center justify-center">
                    <Wifi className="w-4 h-4 text-[#16a34a] dark:text-[#6BD879]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#1C1C1E] dark:text-gray-100">
                      {t('setup.findServer', 'Find your clinic server')}
                    </h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      {t('setup.findServerDesc', 'Sana looks for the server on your local network. You will need the pairing code shown on the server screen.')}
                    </p>
                  </div>
                </div>

                <motion.button
                  onClick={startScan}
                  disabled={scanning}
                  whileTap={reduced ? undefined : { scale: 0.97 }}
                  className="w-full py-3 rounded-xl bg-[#1C1C1E] dark:bg-[#0F1420] hover:opacity-90 disabled:opacity-50 text-white font-medium text-sm transition-colors cursor-pointer flex items-center justify-center gap-2 border border-gray-200 dark:border-gray-700"
                >
                  {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  {scanning ? t('setup.scanning', 'Searching your network…') : t('setup.scan', 'Search for the clinic server')}
                </motion.button>

                {servers.length > 0 && (
                  <div className="space-y-2">
                    {servers.map((s) => (
                      <button
                        key={`${s.id}-${s.address}`}
                        onClick={() => setSelectedServer(s)}
                        className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-colors cursor-pointer ${
                          selectedServer?.address === s.address && selectedServer?.id === s.id
                            ? 'border-[#4CD964] bg-[#4CD964]/5 dark:bg-[#6BD879]/10'
                            : 'border-gray-200 dark:border-gray-700 hover:border-[#4CD964]/40'
                        }`}
                      >
                        <Server className="w-4 h-4 shrink-0 text-[#16a34a] dark:text-[#6BD879]" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#1C1C1E] dark:text-gray-100 truncate">{s.name}</p>
                          <p className="text-xs text-gray-400 dark:text-gray-500">{s.address}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                <div className="pt-1">
                  <button
                    onClick={() => { setManualOpen(!manualOpen); setManualError(''); }}
                    className="w-full text-xs text-gray-400 dark:text-gray-500 hover:text-[#16a34a] dark:hover:text-[#6BD879] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Network className="w-3.5 h-3.5 shrink-0" />
                    {t('setup.manualToggle', "Can't find your server? Enter its address manually.")}
                  </button>
                  {manualOpen && (
                    <div className="mt-3 space-y-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] p-4">
                      <div className="grid grid-cols-[1fr_90px] gap-2">
                        <input
                          value={manualHost}
                          onChange={(e) => { setManualHost(e.target.value); setManualError(''); }}
                          placeholder="192.168.1.50"
                          className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20 text-sm"
                        />
                        <input
                          value={manualPort}
                          onChange={(e) => { setManualPort(e.target.value); setManualError(''); }}
                          placeholder="4100"
                          className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1A2235] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20 text-sm text-center"
                        />
                      </div>
                      {manualError && <p className="text-red-500 text-xs">{manualError}</p>}
                      <button
                        onClick={pairManual}
                        className="w-full py-2 rounded-lg bg-[#1C1C1E] dark:bg-white/5 text-white dark:text-gray-100 border border-gray-200 dark:border-gray-700 text-sm font-medium transition-colors cursor-pointer hover:opacity-90"
                      >
                        {t('setup.manualUse', 'Use this address')}
                      </button>
                    </div>
                  )}
                </div>

                {selectedServer && (
                  <div className="space-y-3">
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {t('setup.pairingHint', 'Enter the pairing code shown on')} {selectedServer.name} ({selectedServer.address})
                    </div>
                    <input
                      value={pairingCode}
                      onChange={(e) => { setPairingCode(e.target.value.toUpperCase()); setPairingError(''); }}
                      placeholder="ABC 123"
                      maxLength={8}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0F1420] text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:border-[#4CD964] focus:ring-2 focus:ring-[#4CD964]/20 text-center tracking-[0.35em] font-mono text-lg"
                    />
                    {pairingError && (
                      <p className="text-red-500 text-xs bg-red-50 dark:bg-red-900/20 px-3 py-2 rounded-lg">{pairingError}</p>
                    )}
                    <motion.button
                      onClick={doPair}
                      disabled={pairingBusy || !pairingCode.trim()}
                      whileTap={reduced ? undefined : { scale: 0.97 }}
                      className="w-full py-3 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium text-sm transition-colors cursor-pointer flex items-center justify-center gap-2"
                    >
                      {pairingBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                      {pairingBusy ? t('setup.pairing', 'Pairing…') : t('setup.connect', 'Connect to clinic')}
                    </motion.button>
                  </div>
                )}

                <button
                  onClick={() => { setStep(1); setRole(null); }}
                  className="w-full flex items-center justify-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> {t('setup.back', 'Back')}
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {step === 1 && (
            <div className="flex justify-center mt-8">
              <motion.button
                onClick={acceptRole}
                disabled={!role || busy}
                whileTap={reduced ? undefined : { scale: 0.97 }}
                className="px-10 py-3 rounded-full bg-green-600 hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                {t('setup.continue', 'Continue')}
              </motion.button>
            </div>
          )}

          <div className="flex items-center justify-center gap-2 mt-10 text-xs text-gray-400 dark:text-gray-500">
            <RefreshCw className="w-3.5 h-3.5" />
            {t('setup.changeLater', 'You can change this choice later in Settings → Server.')}
          </div>
        </div>
      </div>
    </div>
  );

  return page;
}