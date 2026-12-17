import { useEffect, useMemo, useState } from 'react';
import { ListChecks, MapPinOff, ShieldOff, TriangleAlert } from 'lucide-react';
import { detectPlatform, deviceDetails, loadDeviceDetails, locationHelp } from '../../lib/locationHelp';

const TONES = {
  approximate: { box: 'bg-rose-50 ring-rose-200/80', title: 'text-rose-900', body: 'text-rose-900/80', step: 'text-rose-950', label: 'text-rose-700', icon: MapPinOff, iconTone: 'text-rose-600' },
  denied: { box: 'bg-rose-50 ring-rose-200/80', title: 'text-rose-900', body: 'text-rose-900/80', step: 'text-rose-950', label: 'text-rose-700', icon: ShieldOff, iconTone: 'text-rose-600' },
  default: { box: 'bg-amber-50 ring-amber-200/80', title: 'text-amber-900', body: 'text-amber-900/80', step: 'text-amber-950', label: 'text-amber-700', icon: TriangleAlert, iconTone: 'text-amber-600' },
};

/** Explains a location problem and lists the exact steps for this phone and browser. */
export function LocationHelp({ issue, className = '' }) {
  // Real Android version (when the browser offers it) decides whether "Use precise location" exists.
  const [device, setDevice] = useState(deviceDetails);
  useEffect(() => {
    if (!device) loadDeviceDetails().then((d) => { if (d) setDevice(d); });
  }, [device]);
  const help = useMemo(() => locationHelp(issue, detectPlatform(undefined, device)), [issue, device]);
  if (!help) return null;
  const t = TONES[issue] ?? TONES.default;
  const Icon = t.icon;
  return (
    <div className={`rounded-2xl p-4 ring-1 ${t.box} ${className}`} role="note">
      <p className={`flex items-start gap-2 text-sm font-semibold ${t.title}`}>
        <Icon className={`mt-0.5 size-4 shrink-0 ${t.iconTone}`} /> {help.title}
      </p>
      <p className={`mt-1 text-[13px] leading-relaxed ${t.body}`}>{help.why}</p>
      <p className={`mt-3 flex items-center gap-1.5 text-[11px] font-bold tracking-wider uppercase ${t.label}`}>
        <ListChecks className="size-3.5" /> How to fix · {help.platform.label}
      </p>
      <ol className={`mt-1.5 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed ${t.step}`}>
        {help.steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
    </div>
  );
}
