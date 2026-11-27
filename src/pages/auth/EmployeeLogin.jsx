import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, IdCard, ShieldCheck } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { PasswordInput } from './PasswordInput';
import { Button } from '../../components/ui/Button';
import { Alert } from '../../components/ui/Feedback';
import { useAuth } from '../../context/AuthContext';
import { errorMessage } from '../../lib/errors';

const safeFrom = (from) => (typeof from === 'string' && from.startsWith('/') && !from.startsWith('/admin') && !from.startsWith('//') ? from : '/');

export default function EmployeeLogin() {
  const { status, session, employee, signInEmployee, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = safeFrom(location.state?.from);

  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Employee Login · PQ ATTENDANCE';
  }, []);

  useEffect(() => {
    if (location.state?.deactivated) {
      signOut();
      setError('Your account has been deactivated. Please contact the administrator.');
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate, signOut]);

  if (!submitting && status === 'ready' && session && employee?.is_active) {
    return <Navigate to={from} replace />;
  }

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!employeeId.trim() || !password) {
      setError('Enter your Employee ID and password.');
      return;
    }
    setSubmitting(true);
    try {
      const profile = await signInEmployee(employeeId, password);
      if (!profile.employee) {
        if (profile.admin) {
          navigate('/admin', { replace: true });
          return;
        }
        await signOut();
        setError('No employee profile is linked to this login. Please contact the administrator.');
        return;
      }
      if (!profile.employee.is_active) {
        await signOut();
        setError('Your account has been deactivated. Please contact the administrator.');
        return;
      }
      navigate(from, { replace: true });
    } catch (err) {
      setError(/incorrect id or password/i.test(errorMessage(err)) ? 'Incorrect Employee ID or password.' : errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Employee sign in"
      subtitle="Use the Employee ID and password provided by your administrator."
      badge={
        <span className="mb-5 inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700 ring-1 ring-brand-200">
          <IdCard className="size-3.5" /> Employee Portal
        </span>
      }
      footer={
        <div className="space-y-3 text-sm">
          <p className="text-slate-500">Forgot your password? Ask your administrator to reset it.</p>
          <Link to="/admin/login" className="inline-flex items-center gap-1.5 font-semibold text-navy-700 hover:text-brand-600">
            <ShieldCheck className="size-4" /> Administrator login <ArrowRight className="size-3.5" />
          </Link>
        </div>
      }
    >
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        {error && (
          <Alert tone="error" icon={AlertCircle}>
            {error}
          </Alert>
        )}
        <div>
          <label htmlFor="employee-id" className="mb-1.5 block text-sm font-medium text-slate-700">Employee ID</label>
          <input
            id="employee-id"
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value.toUpperCase())}
            autoComplete="username"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="e.g. PQ001"
            className="input h-12 font-mono tracking-wider uppercase placeholder:font-sans placeholder:tracking-normal placeholder:normal-case"
            maxLength={64}
            autoFocus
          />
        </div>
        <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" maxLength={72} />
        <Button type="submit" size="lg" className="w-full" loading={submitting} iconRight={ArrowRight}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  );
}
