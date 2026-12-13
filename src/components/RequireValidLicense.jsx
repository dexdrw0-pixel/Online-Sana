import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

// Wraps all dashboard routes.
//
// The database is the real gate: every tenant table and Storage policy requires
// an active, unexpired account. This guard only decides which screen to show so
// a signed-out/pending/suspended/expired user never lands on a dashboard that
// would return empty data.
function FullScreen({ children }) {
  return (
    <div className="min-h-screen bg-[#0F1420] flex items-center justify-center">
      {children}
    </div>
  );
}

export default function RequireValidLicense({ children }) {
  const { initializing, accountStatus } = useAuth();

  if (initializing || accountStatus === 'loading') {
    return (
      <FullScreen>
        <p className="text-sm text-gray-400">Starting Sana Clinic Management…</p>
      </FullScreen>
    );
  }
  if (accountStatus === 'signedOut') return <Navigate to="/login" replace />;
  if (accountStatus === 'pending') return <Navigate to="/pending" replace />;
  if (accountStatus === 'suspended') return <Navigate to="/suspended" replace />;
  if (accountStatus === 'expired') return <Navigate to="/expired" replace />;
  return children;
}
