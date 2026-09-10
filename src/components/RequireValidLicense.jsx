import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  getDeviceFingerprint,
  readLicense,
  clearLicense,
  isExpiredLocal,
  rpcCheckLicenseStatus,
} from '../lib/license';

// Ensures the background server check runs once per app load, even though the
// guard remounts on every dashboard navigation.
let backgroundCheckDone = false;

function statusReason(error) {
  switch (error) {
    case 'expired':
      return 'expired';
    case 'revoked':
      return 'revoked';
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
        if (result && result.valid === false) {
          clearLicense();
          setRevoked(statusReason(result.error));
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
  if (initializing) return <div className="min-h-screen bg-[#0F1420]" />;
  // No local session (fresh install hand-off, expired token, DB reinstall…):
  // /activate heals it automatically from the cached license.
  if (!isAuthenticated) {
    return <Navigate to="/activate" replace />;
  }
  return children;
}
