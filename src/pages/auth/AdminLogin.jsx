import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Mail, ShieldCheck } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { AuthInput, PasswordInput } from './PasswordInput';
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
    document.title = 'Admin Login · Positive Quadrant Technologies';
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
      portal="admin"
      title="Admin Console"
      subtitle="Restricted area. Every administrative action is recorded in the audit log."
      footer={
        <p className="flex items-start gap-2.5 text-sm text-slate-400">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-500" />
          Access is limited to authorised administrators of your organisation.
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
          id="admin-email"
          label="Email address"
          icon={Mail}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="admin@company.com"
          maxLength={254}
          autoFocus
        />
        <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" maxLength={72} />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting} iconRight={ArrowRight}>
          {submitting ? 'Signing in…' : 'Sign in to Admin Console'}
        </Button>
      </form>
    </AuthLayout>
  );
}
