import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { LanguageProvider } from './context/LanguageContext';
import { ConnectionProvider } from './context/ConnectionContext';
import { StatsProvider } from './context/StatsContext';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import RequireValidLicense from './components/RequireValidLicense';
import ServerSetup from './pages/Setup';
import Login from './pages/Login';
import Signup from './pages/Signup';
import AccountStatus from './pages/AccountStatus';
import Calendar from './pages/Calendar';
import Patients from './pages/Patients';
import Analytics from './pages/Analytics';
import Dashboard from './pages/Dashboard';
import Settings from './pages/Settings';
import Doctors from './pages/Doctors';
import Services from './pages/Services';
import Appointments from './pages/Appointments';
import Inventory from './pages/Inventory';

function LicensedRoute({ children }) {
  return (
    <RequireValidLicense>
      <Layout>{children}</Layout>
    </RequireValidLicense>
  );
}

// The signed-in account state is the only thing that decides the landing
// route. The database enforces the same rule, so an unapproved account that
// lands on a dashboard would still read nothing.
function RootRedirect() {
  const { initializing, accountStatus } = useAuth();

  if (initializing || accountStatus === 'loading') {
    return (
      <div className="min-h-screen bg-[#0F1420] flex items-center justify-center">
        <p className="text-sm text-gray-400">Starting Sana…</p>
      </div>
    );
  }
  if (accountStatus === 'signedOut') return <Navigate to="/login" replace />;
  if (accountStatus === 'pending') return <Navigate to="/pending" replace />;
  if (accountStatus === 'suspended') return <Navigate to="/suspended" replace />;
  if (accountStatus === 'expired') return <Navigate to="/expired" replace />;
  return <Navigate to="/calendar" replace />;
}

// First-run gate: the very first launch (before a mode is chosen) shows the
// desktop server/client-mode setup screen instead of the app. This is the
// unrelated Electron Setup.jsx — NOT an auth route.
function SetupGate() {
  const needsSetup =
    (typeof window !== 'undefined' && window.sanaDesktop?.config?.needsSetup) || false;
  if (!needsSetup) return null;
  return <ServerSetup />;
}

export default function App() {
  return (
    <HashRouter>
      {/* Outer boundary: a provider render error above the route boundary
          would otherwise leave the window completely blank. */}
      <ErrorBoundary>
      <ThemeProvider>
        <LanguageProvider>
          <ConnectionProvider>
          <AuthProvider>
          {/* Single source of truth for the appointments dataset every stat is
              derived from. Inside AuthProvider so it can wait for a clinic
              session, and above the routes so Dashboard, Analytics, Calendar and
              TopBar all read the same cached copy. */}
          <StatsProvider>
            <ErrorBoundary>
          <SetupGate />
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/pending" element={<AccountStatus />} />
            <Route path="/suspended" element={<AccountStatus />} />
            <Route path="/expired" element={<AccountStatus />} />
            <Route path="/dashboard" element={<LicensedRoute><Dashboard /></LicensedRoute>} />
            <Route path="/calendar" element={<LicensedRoute><Calendar /></LicensedRoute>} />
            <Route path="/appointments" element={<LicensedRoute><Appointments /></LicensedRoute>} />
            <Route path="/patients" element={<LicensedRoute><Patients /></LicensedRoute>} />
            <Route path="/plans" element={<Navigate to="/patients" replace />} />
            <Route path="/analytics" element={<LicensedRoute><Analytics /></LicensedRoute>} />
            <Route path="/doctors" element={<LicensedRoute><Doctors /></LicensedRoute>} />
            <Route path="/services" element={<LicensedRoute><Services /></LicensedRoute>} />
            <Route path="/inventory" element={<LicensedRoute><Inventory /></LicensedRoute>} />
            <Route path="/settings" element={<LicensedRoute><Settings /></LicensedRoute>} />
            <Route path="/" element={<RootRedirect />} />
            <Route path="*" element={<RootRedirect />} />
          </Routes>
          </ErrorBoundary>
          </StatsProvider>
          </AuthProvider>
          </ConnectionProvider>
          </LanguageProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </HashRouter>
    );
}
