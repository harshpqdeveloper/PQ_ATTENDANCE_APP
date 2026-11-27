import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { FullScreenLoader } from './ui/Feedback';

/** Guards a route tree for 'employee' or 'admin'. */
export function RequireRole({ role, children }) {
  const { status, session, employee, admin } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <FullScreenLoader />;

  const loginPath = role === 'admin' ? '/admin/login' : '/login';
  if (!session) return <Navigate to={loginPath} replace state={{ from: location.pathname }} />;

  if (role === 'admin' && !admin) return <Navigate to={employee ? '/' : loginPath} replace />;
  if (role === 'employee' && !employee) return <Navigate to={admin ? '/admin' : loginPath} replace />;
  // Deactivated while signed in: the login page signs them out and explains why.
  if (role === 'employee' && !employee.is_active) return <Navigate to={loginPath} replace state={{ deactivated: true }} />;

  return children;
}
