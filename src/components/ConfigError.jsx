import { AlertOctagon } from 'lucide-react';
import { Logo } from './Logo';

const MESSAGES = {
  missing: {
    title: 'Supabase is not configured',
    body: 'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (copy .env.example to .env.local), then restart the dev server or redeploy on Vercel.',
  },
  'secret-key': {
    title: 'Unsafe key detected — app stopped',
    body: 'VITE_SUPABASE_ANON_KEY contains a service-role / secret key. That key must never be shipped to browsers. Replace it with the anon (publishable) key and rotate the exposed secret key in Supabase immediately.',
  },
  'insecure-url': {
    title: 'Insecure Supabase URL',
    body: 'VITE_SUPABASE_URL must use https://.',
  },
  'bad-url': {
    title: 'Invalid Supabase URL',
    body: 'VITE_SUPABASE_URL is not a valid URL.',
  },
};

export function ConfigError({ code }) {
  const m = MESSAGES[code] ?? MESSAGES.missing;
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
      <div className="w-full max-w-lg rounded-3xl border border-slate-200/70 bg-white p-6 shadow-lift sm:p-8">
        <Logo />
        <div className="mt-8 flex gap-4">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
            <AlertOctagon className="size-6" />
          </span>
          <div>
            <h1 className="text-lg font-semibold text-navy-950">{m.title}</h1>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">{m.body}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
