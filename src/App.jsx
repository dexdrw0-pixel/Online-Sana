import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { LanguageProvider } from './context/LanguageContext';
import { ConnectionProvider } from './context/ConnectionContext';
import { StatsProvider } from './context/StatsContext';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import RequireValidLicense from './components/RequireValidLicense';
import ServerSetup from './pages/Setup';
import Activate from './pages/Activate';
import ClinicSetup from './pages/ClinicSetup';
import Calendar from './pages/Calendar';
import Patients from './pages/Patients';
import Analytics from './pages/Analytics';
import Dashboard from './pages/Dashboard';
import Settings from './pages/Settings';
import Doctors from './pages/Doctors';
import Services from './pages/Services';
import Appointments from './pages/Appointments';
import Inventory from './pages/Inventory';
import { readLicense, isExpiredLocal } from './lib/license';

function LicensedRoute({ children }) {
  return (
    <RequireValidLicense>
      <Layout>{children}</Layout>
    </RequireValidLicense>
  );
}

// Decides the landing route from the cached license state:
// no (or expired) license -> /activate, license without clinic setup ->
// /setup, otherwise -> /dashboard.
function RootRedirect() {
  const license = readLicense();
  if (!license || !license.license_id || isExpiredLocal(license)) {
    return <Navigate to="/activate" replace />;
  }
  if (license.clinic_setup_complete !== true) {
    return <Navigate to="/setup" replace />;
  }
  return <Navigate to="/calendar" replace />;
}

// First-run gate: the very first launch (before a mode is chosen) shows the
// desktop server/client-mode setup screen instead of the app. This is the
// unrelated Electron Setup.jsx — NOT the /setup clinic-setup route.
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
            <Route path="/activate" element={<Activate />} />
            <Route path="/setup" element={<ClinicSetup />} />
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
