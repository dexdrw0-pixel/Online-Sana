import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  getDeviceFingerprint,
  readLicense,
  clearLicense,
  isExpiredLocal,
  isTerminalLicenseError,
  rpcCheckLicenseStatus,
} from '../lib/license';
import { getToken } from '../lib/apiClient';

// Ensures the background server check runs once per app load, even though the
// guard remounts on every dashboard navigation.
let backgroundCheckDone = false;

function statusReason(error) {
  switch (error) {
    case 'expired':
      return 'expired';
    case 'revoked':
      return 'revoked';
    case 'disabled':
      return 'disabled';
    default:
      return 'invalid';
  }
}

// Wraps all dashboard routes.
//
// Besides the license checks, this guard requires an authenticated LOCAL
// session (AuthContext): the dashboard reads/writes the local database behind
// a bearer token, which is established during clinic setup and healed on
// /activate. Without this gate a missing token meant every data request 401'd
// while the router bounced between /activate and /dashboard — a blank screen.
export default function RequireValidLicense({ children }) {
  const navigate = useNavigate();
  const { isAuthenticated, initializing } = useAuth();
  const [revoked, setRevoked] = useState(null);

  const license = readLicense();

  useEffect(() => {
    if (backgroundCheckDone) return;
    if (!license?.license_id || isExpiredLocal(license)) return;
    backgroundCheckDone = true;

    (async () => {
      try {
        const result = await rpcCheckLicenseStatus({
          licenseId: license.license_id,
          deviceFingerprint: getDeviceFingerprint(),
        });
        // Only a definitive server answer may delete the cached license.
        // A transient/ambiguous "invalid" response must not log the clinic out.
        if (result?.valid === false && isTerminalLicenseError(result.error)) {
          clearLicense();
          setRevoked(statusReason(result.error));
        } else if (result?.valid === false) {
          // not_activated / not_found / unknown server verdict: keep the
          // cached license. A backend migration or transient server problem
          // must never wipe a working local license.
          console.warn('[license] status check did not clear cached license:', result.error);
        }
      } catch {
        // Offline / transient failure: keep the cached license so the app
        // stays usable, and re-check on the next app load.
        backgroundCheckDone = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (revoked) navigate(`/activate?reason=${revoked}`, { replace: true });
  }, [revoked, navigate]);

  if (revoked) return null;
  if (!license || !license.license_id || isExpiredLocal(license)) {
    return <Navigate to="/activate" replace />;
  }
  if (license.clinic_setup_complete !== true) {
    return <Navigate to="/setup" replace />;
  }
  if (initializing) {
    return (
      <div className="min-h-screen bg-[#0F1420] flex items-center justify-center">
        <p className="text-sm text-gray-400">Starting Sana…</p>
      </div>
    );
  }
  // No local session (fresh install hand-off, expired token, DB reinstall…):
  // /activate heals it automatically from the cached license.
  if (!isAuthenticated) {
    // A token is still present, so the auth check failed transiently (timeout,
    // LAN/server unavailable). Do not bounce to /activate: ensureLocalSession()
    // returns null when a token exists, which would create a redirect loop.
    if (getToken()) {
      return (
        <div className="min-h-screen bg-[#0F1420] flex items-center justify-center">
          <div className="text-center space-y-3 px-6">
            <p className="text-sm text-gray-400">
              Reconnecting to the local Sana service…
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-full text-sm font-semibold border border-gray-600 text-gray-200 hover:bg-white/5"
            >
              Retry
            </button>
          </div>
        </div>
      );
    }
    return <Navigate to="/activate" replace />;
  }
  return children;
}
