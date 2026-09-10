import { useTranslation } from 'react-i18next';
import { useConnection } from '../context/ConnectionContext';
import {
  CloudOff, Loader2, TriangleAlert, PlugZap, Server
} from 'lucide-react';

const CONFIG = (typeof window !== 'undefined' && window.sanaDesktop?.config) || null;

const VISIBLE = new Set(['connecting', 'unavailable', 'wrong-server', 'pairing']);

export default function ConnectionBanner() {
  const { t } = useTranslation();
  const { status } = useConnection();

  const mode = CONFIG?.mode || 'single';
  // Standalone/single-user machines have no network scope to worry about.
  if (mode === 'single' || !VISIBLE.has(status) || mode === 'server') return null;

  const styles = {
    connecting: { bg: 'bg-amber-50 dark:bg-amber-900/30', text: 'text-amber-700 dark:text-amber-300', border: 'border-amber-200 dark:border-amber-700/40' },
    unavailable: { bg: 'bg-red-50 dark:bg-red-900/30', text: 'text-red-700 dark:text-red-300', border: 'border-red-200 dark:border-red-700/40' },
    'wrong-server': { bg: 'bg-red-50 dark:bg-red-900/30', text: 'text-red-700 dark:text-red-300', border: 'border-red-200 dark:border-red-700/40' },
    pairing: { bg: 'bg-orange-50 dark:bg-orange-900/30', text: 'text-orange-700 dark:text-orange-300', border: 'border-orange-200 dark:border-orange-700/40' },
  };
  const s = styles[status] || styles.unavailable;

  const messages = {
    connecting: t('connection.connecting', 'Connecting to the clinic server…'),
    unavailable: t('connection.unavailable', 'Clinic server unavailable. Make sure the Sana server computer is running and connected to the clinic network.'),
    'wrong-server': t('connection.wrongServer', 'Connected to the wrong clinic server. This computer is paired to a different clinic.'),
    pairing: t('connection.pairing', 'This computer is not paired with the clinic server. Open Settings → Server to pair it.'),
  };

  const icons = {
    connecting: Loader2,
    unavailable: CloudOff,
    'wrong-server': TriangleAlert,
    pairing: PlugZap,
  };
  const Icon = icons[status] || CloudOff;

  return (
    <div className={`flex items-center gap-2.5 px-4 py-2 border-b ${s.border} ${s.bg} ${s.text} text-sm`}>
      {status === 'connecting' ? (
        <Icon className="w-4 h-4 animate-spin shrink-0" />
      ) : (
        <Icon className="w-4 h-4 shrink-0" />
      )}
      <span className="leading-snug">{messages[status]}</span>
      {mode === 'client' && CONFIG?.lanAddress && (
        <span className="ml-auto hidden md:flex items-center gap-1.5 text-xs opacity-80">
          <Server className="w-3.5 h-3.5" />
          {CONFIG.lanAddress}
        </span>
      )}
    </div>
  );
}