import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import {
  AlarmClock, BarChart3, CalendarDays, Camera, ClipboardList, Home, LayoutDashboard, ListChecks, ListTodo, MapPinned, Radar, ScrollText, Settings, UserRound, Users,
} from 'lucide-react';
import { AuthProvider } from './context/AuthContext';
import { OfficeProvider, useOffice } from './context/OfficeContext';
import { ToastProvider } from './context/ToastContext';
import { RequireRole } from './components/RequireRole';
import { AppShell } from './components/layout/AppShell';
import { usePendingTaskAlerts } from './hooks/useTaskAlerts';
import { usePendingPhotoRequests } from './hooks/usePhotoRequestAlerts';
import { usePendingLateRequests } from './hooks/useLateRequestAlerts';
import { ErrorState, FullScreenLoader, PageLoader } from './components/ui/Feedback';
import EmployeeLogin from './pages/auth/EmployeeLogin';
import AdminLogin from './pages/auth/AdminLogin';
import EmployeeDashboard from './pages/employee/EmployeeDashboard';
import EmployeeHistory from './pages/employee/EmployeeHistory';
import EmployeeProfile from './pages/employee/EmployeeProfile';
import EmployeeTasks from './pages/employee/EmployeeTasks';
import NotFound from './pages/NotFound';

// Admin screens are split into a separate bundle.
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const EmployeesPage = lazy(() => import('./pages/admin/EmployeesPage'));
const EmployeeDetailPage = lazy(() => import('./pages/admin/EmployeeDetailPage'));
const AttendancePage = lazy(() => import('./pages/admin/AttendancePage'));
const ReportsPage = lazy(() => import('./pages/admin/ReportsPage'));
const LocationLogsPage = lazy(() => import('./pages/admin/LocationLogsPage'));
const GpsDiagnosticsPage = lazy(() => import('./pages/admin/GpsDiagnosticsPage')); // temporary
const AuditLogsPage = lazy(() => import('./pages/admin/AuditLogsPage'));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage'));
const TaskManagementPage = lazy(() => import('./pages/admin/TaskManagementPage'));
const AttendanceRequestsPage = lazy(() => import('./pages/admin/AttendanceRequestsPage'));
const LateApprovalsPage = lazy(() => import('./pages/admin/LateApprovalsPage'));

const EMPLOYEE_NAV = [
  { to: '/', label: 'Dashboard', mobileLabel: 'Home', icon: Home, end: true, group: 'Attendance', mobile: true },
  { to: '/history', label: 'Attendance History', mobileLabel: 'History', icon: CalendarDays, group: 'Attendance', mobile: true },
  { to: '/tasks', label: 'My Tasks', mobileLabel: 'Tasks', icon: ListTodo, group: 'Work', mobile: true },
  { to: '/profile', label: 'My Profile', mobileLabel: 'Profile', icon: UserRound, group: 'Account', mobile: true },
];

const ADMIN_NAV = [
  { to: '/admin', label: 'Dashboard', mobileLabel: 'Home', icon: LayoutDashboard, end: true, group: 'Overview', mobile: true },
  { to: '/admin/employees', label: 'Employees', mobileLabel: 'Staff', icon: Users, group: 'Management', mobile: true },
  { to: '/admin/attendance', label: 'Attendance', icon: ClipboardList, group: 'Management', mobile: true },
  { to: '/admin/attendance-requests', label: 'GPS Failed Requests', icon: Camera, group: 'Management', badgeLabel: 'photo attendance requests waiting for approval' },
  { to: '/admin/late-approvals', label: 'Late Punch-in Approvals', icon: AlarmClock, group: 'Management', badgeLabel: 'late punch-ins waiting for approval' },
  { to: '/admin/tasks', label: 'Task Management', icon: ListChecks, group: 'Management', badgeLabel: 'tasks waiting for approval' },
  { to: '/admin/reports', label: 'Reports', icon: BarChart3, group: 'Insights', mobile: true },
  { to: '/admin/location-logs', label: 'Location Logs', icon: MapPinned, group: 'Insights' },
  { to: '/admin/gps-diagnostics', label: 'GPS Diagnostics', icon: Radar, group: 'Insights' }, // temporary
  { to: '/admin/audit-logs', label: 'Audit Log', icon: ScrollText, group: 'Insights' },
  { to: '/admin/settings', label: 'Settings', icon: Settings, group: 'System' },
];

/** Waits for office settings + server clock before rendering the portal. */
function OfficeGate({ children }) {
  const { status, error } = useOffice();
  if (status === 'loading') return <FullScreenLoader />;
  if (status === 'error') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
        <ErrorState error={error} onRetry={() => window.location.reload()} />
      </div>
    );
  }
  return children;
}

/** Shell + live navigation badges (admin: tasks, photo attendance requests and late punch-ins waiting for approval). */
function PortalShell({ role, items, title }) {
  const { pending } = usePendingTaskAlerts({ enabled: role === 'admin' });
  const { pending: photoPending } = usePendingPhotoRequests({ enabled: role === 'admin' });
  const { pending: latePending } = usePendingLateRequests({ enabled: role === 'admin' });
  const badges = role === 'admin' ? { '/admin/tasks': pending, '/admin/attendance-requests': photoPending, '/admin/late-approvals': latePending } : undefined;
  return <AppShell items={items} portal={role} title={title} badges={badges} />;
}

function Portal({ role, items, title }) {
  return (
    <RequireRole role={role}>
      <OfficeProvider>
        <OfficeGate>
          <PortalShell role={role} items={items} title={title} />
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
              <Route path="tasks" element={<EmployeeTasks />} />
              <Route path="profile" element={<EmployeeProfile />} />
            </Route>

            <Route path="/admin" element={<Portal role="admin" items={ADMIN_NAV} title="Admin Console" />}>
              <Route index element={lazyPage(AdminDashboard)} />
              <Route path="employees" element={lazyPage(EmployeesPage)} />
              <Route path="employees/:employeeId" element={lazyPage(EmployeeDetailPage)} />
              <Route path="attendance" element={lazyPage(AttendancePage)} />
              <Route path="attendance-requests" element={lazyPage(AttendanceRequestsPage)} />
              <Route path="late-approvals" element={lazyPage(LateApprovalsPage)} />
              <Route path="tasks" element={lazyPage(TaskManagementPage)} />
              <Route path="reports" element={lazyPage(ReportsPage)} />
              <Route path="location-logs" element={lazyPage(LocationLogsPage)} />
              <Route path="gps-diagnostics" element={lazyPage(GpsDiagnosticsPage)} />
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
