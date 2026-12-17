import { Camera, ExternalLink, MapPinCheck, Monitor, PenLine, ShieldCheck } from 'lucide-react';
import { accuracyBand, formatDistance, mapsUrl } from '../../lib/geo';

const BAND_TEXT = { green: 'text-emerald-600', amber: 'text-amber-600', red: 'text-rose-600', slate: 'text-slate-400' };

/**
 * Where one punch was made, as stored by the server: distance from the office,
 * GPS accuracy and a map link to the exact coordinates. Admin-entered times
 * have no GPS reading and are shown as manual entries. Office-desktop punches
 * have no GPS either: they show the verified office network IP instead.
 */
export function PunchLocation({ label, record, side }) {
  if (!record?.[`punch_${side}_at`]) return null;
  const source = record[`punch_${side}_source`];
  const lat = record[`punch_${side}_latitude`];
  const lng = record[`punch_${side}_longitude`];
  const distance = record[`punch_${side}_distance_m`];
  const accuracy = record[`punch_${side}_accuracy_m`];

  if (source === 'desktop') {
    const ip = record[`punch_${side}_ip`];
    return (
      <p className="flex items-center gap-1.5 text-xs whitespace-nowrap text-slate-500" title="Registered office desktop + office network verified by the server">
        <span className="w-7 font-semibold text-slate-400">{label}</span>
        <Monitor className="size-3 text-brand-600" /> Office desktop{ip ? <span className="font-mono text-[11px] text-slate-600">· {ip}</span> : null}
      </p>
    );
  }
  if (source === 'photo') {
    return (
      <p className="flex items-center gap-1.5 text-xs whitespace-nowrap text-slate-500" title="GPS verification failed: live photo request approved by an administrator">
        <span className="w-7 font-semibold text-slate-400">{label}</span>
        <Camera className="size-3 text-amber-600" /> Photo · approved by admin
      </p>
    );
  }
  if (source === 'admin' || lat == null) {
    return (
      <p className="flex items-center gap-1.5 text-xs whitespace-nowrap text-slate-500">
        <span className="w-7 font-semibold text-slate-400">{label}</span>
        <PenLine className="size-3 text-violet-500" /> Manual entry · no GPS
      </p>
    );
  }
  const band = accuracyBand(accuracy);
  return (
    <p className="flex items-center gap-1.5 text-xs whitespace-nowrap tabular-nums">
      <span className="w-7 font-semibold text-slate-400">{label}</span>
      <span className="font-semibold text-slate-700">{formatDistance(distance)}</span>
      {accuracy != null && <span className={BAND_TEXT[band.tone]} title={`GPS accuracy: ${band.label}`}>±{Math.round(accuracy)} m</span>}
      <a
        href={mapsUrl(lat, lng)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-0.5 font-semibold text-brand-600 hover:underline"
        title={`${lat.toFixed(6)}, ${lng.toFixed(6)}`}
      >
        Map <ExternalLink className="size-3" />
      </a>
    </p>
  );
}

/** Verification status of a day's punches: GPS-verified by the server, or entered manually by an admin. */
export function LocationVerification({ record }) {
  if (!record?.punch_in_at) return null;
  const manual = record.punch_in_source === 'admin' || (record.punch_out_at && record.punch_out_source === 'admin');
  const desktop = record.punch_in_source === 'desktop' || record.punch_out_source === 'desktop';
  const photo = record.punch_in_source === 'photo' || (record.punch_out_at && record.punch_out_source === 'photo');
  if (!manual && photo) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600" title="GPS verification failed: a live photo request was approved by an administrator">
        <Camera className="size-3" /> Photo · admin approved
      </span>
    );
  }
  if (!manual && desktop) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600" title="Registered office desktop (Windows Hello) and office network were verified by the server at punch time">
        <ShieldCheck className="size-3" /> Device + network verified
      </span>
    );
  }
  return manual ? (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-600">
      <PenLine className="size-3" /> Manual entry
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600" title="Location, accuracy and distance were verified by the server at punch time">
      <MapPinCheck className="size-3" /> GPS verified
    </span>
  );
}

/** In + out locations with the verification status (admin tables). */
export function PunchLocations({ record }) {
  if (!record?.punch_in_at) return <span className="text-slate-300">—</span>;
  return (
    <div className="space-y-1">
      <PunchLocation label="In" record={record} side="in" />
      <PunchLocation label="Out" record={record} side="out" />
      <LocationVerification record={record} />
    </div>
  );
}
