import { Compass } from 'lucide-react';
import { LinkButton } from '../components/ui/Button';
import { Logo } from '../components/Logo';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-[#f6f8fc] p-6 text-center">
      <Logo />
      <span className="mt-10 flex size-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
        <Compass className="size-7" />
      </span>
      <h1 className="mt-4 text-2xl font-bold text-navy-950">Page not found</h1>
      <p className="mt-1 text-sm text-slate-500">The page you are looking for does not exist.</p>
      <LinkButton to="/" className="mt-6">Go to dashboard</LinkButton>
    </div>
  );
}
