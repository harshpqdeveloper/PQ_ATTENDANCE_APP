import { ArrowLeft, Compass } from 'lucide-react';
import { LinkButton } from '../components/ui/Button';
import { Logo } from '../components/Logo';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas p-6 text-center">
      <Logo />
      <div className="mt-12 font-display text-[88px] leading-none font-extrabold tracking-tighter text-navy-950/10 sm:text-[120px]">404</div>
      <span className="-mt-10 flex size-16 items-center justify-center rounded-2xl bg-white text-brand-600 shadow-lift ring-1 ring-slate-200/70 sm:-mt-14">
        <Compass className="size-8" />
      </span>
      <h1 className="mt-6 text-2xl font-extrabold tracking-tight text-navy-950">Page not found</h1>
      <p className="mt-1.5 max-w-sm text-sm text-slate-500">The page you are looking for does not exist or has been moved.</p>
      <LinkButton to="/" icon={ArrowLeft} className="mt-7">Back to dashboard</LinkButton>
    </div>
  );
}
