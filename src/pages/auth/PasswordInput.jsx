import { useId, useState } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';

export function PasswordInput({ label = 'Password', value, onChange, autoComplete = 'current-password', ...props }) {
  const [show, setShow] = useState(false);
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-slate-700">{label}</label>
      <div className="relative">
        <KeyRound className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-slate-400" />
        <input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
          className="input h-12 rounded-2xl pr-12 pl-11 text-[15px]"
          {...props}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-slate-400 transition hover:text-slate-600"
          aria-label={show ? 'Hide password' : 'Show password'}
        >
          {show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
        </button>
      </div>
    </div>
  );
}

/** Large input with a leading icon, used on the login screens. */
export function AuthInput({ id, label, icon: Icon, className = '', ...props }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-slate-700">{label}</label>
      <div className="relative">
        <Icon className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-slate-400" />
        <input id={id} className={`input h-12 rounded-2xl pl-11 text-[15px] ${className}`} {...props} />
      </div>
    </div>
  );
}
