import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { PasswordInput } from './PasswordInput';
import { Button } from '../../components/ui/Button';
import { Alert } from '../../components/ui/Feedback';
import { useAuth } from '../../context/AuthContext';
import { errorMessage } from '../../lib/errors';

export default function AdminLogin() {
  const { status, session, admin, signInAdmin, signOut } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Admin Login · PQ ATTENDANCE';
  }, []);

  if (!submitting && status === 'ready' && session && admin) return <Navigate to="/admin" replace />;

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    setSubmitting(true);
    try {
      const profile = await signInAdmin(email, password);
      if (!profile.admin) {
        await signOut();
        setError('This account does not have administrator access.');
        return;
      }
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(/incorrect id or password/i.test(errorMessage(err)) ? 'Incorrect email or password.' : errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Administrator sign in"
      subtitle="Restricted area. All administrative actions are audited."
      badge={
        <span className="mb-5 inline-flex items-center gap-1.5 rounded-full bg-navy-900 px-3 py-1 text-xs font-semibold text-white">
          <ShieldCheck className="size-3.5 text-brand-300" /> Admin Console
        </span>
      }
      footer={
        <Link to="/login" className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy-700 hover:text-brand-600">
          <ArrowLeft className="size-3.5" /> Back to employee login
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        {error && (
          <Alert tone="error" icon={AlertCircle}>
            {error}
          </Alert>
        )}
        <div>
          <label htmlFor="admin-email" className="mb-1.5 block text-sm font-medium text-slate-700">Email address</label>
          <input
            id="admin-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            placeholder="admin@company.com"
            className="input h-12"
            maxLength={254}
            autoFocus
          />
        </div>
        <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" maxLength={72} />
        <Button type="submit" size="lg" className="w-full" loading={submitting} iconRight={ArrowRight}>
          {submitting ? 'Signing in…' : 'Sign in to Admin Console'}
        </Button>
      </form>
    </AuthLayout>
  );
}
