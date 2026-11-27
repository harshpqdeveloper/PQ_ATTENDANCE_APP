import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import {
  BarChart3, ClipboardList, History, LayoutDashboard, MapPinned, ScrollText, Settings, Users,
} from 'lucide-react';
import { AuthProvider } from './context/AuthContext';
import { OfficeProvider, useOffice } from './context/OfficeContext';
import { ToastProvider } from './context/ToastContext';
import { RequireRole } from './components/RequireRole';
import { AppShell } from './components/layout/AppShell';
import { ErrorState, FullScreenLoader, PageLoader } from './components/ui/Feedback';
import EmployeeLogin from './pages/auth/EmployeeLogin';
import AdminLogin from './pages/auth/AdminLogin';
import EmployeeDashboard from './pages/employee/EmployeeDashboard';
import EmployeeHistory from './pages/employee/EmployeeHistory';
import NotFound from './pages/NotFound';

// Admin screens are split into a separate bundle.
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const EmployeesPage = lazy(() => import('./pages/admin/EmployeesPage'));
const AttendancePage = lazy(() => import('./pages/admin/AttendancePage'));
const ReportsPage = lazy(() => import('./pages/admin/ReportsPage'));
const LocationLogsPage = lazy(() => import('./pages/admin/LocationLogsPage'));
const AuditLogsPage = lazy(() => import('./pages/admin/AuditLogsPage'));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage'));

const EMPLOYEE_NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/history', label: 'Attendance History', icon: History },
];

const ADMIN_NAV = [
  { to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/admin/employees', label: 'Employees', icon: Users },
  { to: '/admin/attendance', label: 'Attendance', icon: ClipboardList },
  { to: '/admin/reports', label: 'Reports', icon: BarChart3 },
  { to: '/admin/location-logs', label: 'Location Logs', icon: MapPinned },
  { to: '/admin/audit-logs', label: 'Audit Log', icon: ScrollText },
  { to: '/admin/settings', label: 'Settings', icon: Settings },
];

/** Waits for office settings + server clock before rendering the portal. */
function OfficeGate({ children }) {
  const { status, error } = useOffice();
  if (status === 'loading') return <FullScreenLoader />;
  if (status === 'error') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#f6f8fc] p-6">
        <ErrorState error={error} onRetry={() => window.location.reload()} />
      </div>
    );
  }
  return children;
}

function Portal({ role, items, title }) {
  return (
    <RequireRole role={role}>
      <OfficeProvider>
        <OfficeGate>
          <AppShell items={items} portal={role} title={title} />
        </OfficeGate>
      </OfficeProvider>
    </RequireRole>
  );
}

const lazyPage = (Page) => (
  <Suspense fallback={<PageLoader />}>
    <Page />
  </Suspense>
);

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<EmployeeLogin />} />
            <Route path="/admin/login" element={<AdminLogin />} />

            <Route element={<Portal role="employee" items={EMPLOYEE_NAV} title="Employee Portal" />}>
              <Route index element={<EmployeeDashboard />} />
              <Route path="history" element={<EmployeeHistory />} />
            </Route>

            <Route path="/admin" element={<Portal role="admin" items={ADMIN_NAV} title="Admin Console" />}>
              <Route index element={lazyPage(AdminDashboard)} />
              <Route path="employees" element={lazyPage(EmployeesPage)} />
              <Route path="attendance" element={lazyPage(AttendancePage)} />
              <Route path="reports" element={lazyPage(ReportsPage)} />
              <Route path="location-logs" element={lazyPage(LocationLogsPage)} />
              <Route path="audit-logs" element={lazyPage(AuditLogsPage)} />
              <Route path="settings" element={lazyPage(SettingsPage)} />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  );
}
