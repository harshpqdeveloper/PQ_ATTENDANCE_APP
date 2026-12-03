import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, IdCard, LifeBuoy } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { AuthInput, PasswordInput } from './PasswordInput';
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
    document.title = 'Employee Login · Positive Quadrant Technologies';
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

  const isEmail = employeeId.includes('@');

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
      portal="employee"
      title="Welcome back"
      subtitle="Sign in with the Employee ID and password provided by your administrator."
      footer={
        <p className="flex items-start gap-2.5 text-sm text-slate-400">
          <LifeBuoy className="mt-0.5 size-4 shrink-0 text-brand-500" />
          Forgot your password? Ask your administrator to reset it for you.
        </p>
      }
    >
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        {error && (
          <Alert tone="error" icon={AlertCircle}>
            {error}
          </Alert>
        )}
        <AuthInput
          id="employee-id"
          label="Employee ID"
          icon={IdCard}
          value={employeeId}
          // Employee IDs are upper-case; leave e-mail addresses as typed.
          onChange={(e) => setEmployeeId(e.target.value.includes('@') ? e.target.value : e.target.value.toUpperCase())}
          autoComplete="username"
          autoCapitalize={isEmail ? 'none' : 'characters'}
          spellCheck={false}
          placeholder="e.g. PQ001"
          className={isEmail ? '' : 'font-semibold tracking-wider placeholder:font-normal placeholder:tracking-normal'}
          maxLength={64}
          autoFocus
        />
        <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" maxLength={72} />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting} iconRight={ArrowRight}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  );
}
