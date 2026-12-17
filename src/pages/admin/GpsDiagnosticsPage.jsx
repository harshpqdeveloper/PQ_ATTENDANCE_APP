// TEMPORARY admin panel: what each employee's browser actually reported on
// every punch attempt. Remove together with the gps_diagnostics migration
// once the GPS issue is resolved (rollback script in supabase/rollback/).
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ExternalLink, Radar, Satellite, ShieldAlert, TriangleAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { matchesEmployee } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Input, SearchInput } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader } from '../../components/ui/Feedback';
import { EmployeeCell, Meta, MobileList, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { RESULT_LABELS } from '../../lib/attendance';
import { accuracyBand, distanceMeters, formatDistance, mapsUrl } from '../../lib/geo';
import { formatDateTime, formatTime } from '../../lib/time';

const GEOFENCE = {
  INSIDE: { label: 'Inside zone', tone: 'green' },
  OUTSIDE: { label: 'Outside zone', tone: 'red' },
  APPROXIMATE: { label: 'Approximate location', tone: 'red' },
  LOW_ACCURACY: { label: 'Low accuracy', tone: 'amber' },
  STALE: { label: 'Stale reading', tone: 'amber' },
  NO_READING: { label: 'No reading', tone: 'slate' },
  NO_SETTINGS: { label: 'No office set', tone: 'slate' },
};

// Heuristic spoofing indicators (never proof on their own).
const FLAG_LABELS = {
  unrealistic_accuracy: 'Accuracy under 1 m',
  exact_office_coordinates: 'Exactly the office coordinates',
  future_timestamp: 'Reading time in the future',
  identical_readings: 'Identical repeated readings',
  impossible_jump: 'Impossible jump between readings',
  low_precision_coordinates: 'Rounded (non-GPS) coordinates',
};

const isProblem = (d) => d.geofence_check !== 'INSIDE' || d.approximate || d.cached || d.unstable || (d.flags ?? []).length > 0;

function FlagBadges({ flags }) {
  if (!(flags ?? []).length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <Badge key={f} tone="amber"><ShieldAlert className="size-3" />{FLAG_LABELS[f] ?? f.replace(/_/g, ' ')}</Badge>
      ))}
    </div>
  );
}

const resultLabel = (code) => {
  if (!code) return '—';
  if (code.startsWith('CLIENT_')) return `Phone error: ${code.slice(7).replace(/_/g, ' ').toLowerCase()}`;
  return RESULT_LABELS[code] ?? code;
};

const fmtAge = (sec) => {
  if (sec == null) return '—';
  const s = Math.round(sec);
  if (Math.abs(s) < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${Math.abs(s % 60)} s`;
};

const BROWSERS = { chrome: 'Chrome', samsung: 'Samsung Internet', safari: 'Safari', firefox: 'Firefox', edge: 'Edge' };

const coords = (lat, lng) => (lat != null && lng != null ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '—');

function likelyCause(d) {
  if (d.error?.code === 'PERMISSION_DENIED' || d.permission === 'denied') return 'Location permission is blocked for this website in the browser.';
  if (d.geofence_check === 'NO_READING') return d.error ? `The phone returned no location (${d.error.code}${d.error.message ? `: ${d.error.message}` : ''}).` : 'No location reading was submitted.';
  if (d.approximate || d.geofence_check === 'APPROXIMATE') {
    const acc = Math.round(d.accuracy_m ?? 0);
    if (d.os === 'android' && acc > 0 && acc < 2000) {
      return `The phone was not using GPS: a Wi-Fi / mobile-tower estimate (±${acc} m). Ask the employee to turn on Location and "Google Location Accuracy", then try near a window.`;
    }
    if (d.os === 'desktop') return `A computer's Wi-Fi / IP based location (±${acc} m). Attendance needs a phone with GPS.`;
    return `The browser has only "approximate location" permission (±${acc} m${d.os === 'android' ? ': exactly how Android reports Approximate location' : ''}). Google Maps can still be correct because it has its own precise permission. Ask the employee to turn on "Use precise location" (Android) / "Precise Location" (iPhone) for ${BROWSERS[d.browser] ?? 'the browser'}.`;
  }
  if (d.cached || d.geofence_check === 'STALE') return 'The phone returned an old (cached) position instead of a fresh GPS fix — precise location off or GPS asleep.';
  if (d.geofence_check === 'LOW_ACCURACY') return 'The GPS fix was not precise enough (indoors / weak signal).';
  if (d.unstable) return 'Readings jumped around during the attempt — weak or inconsistent GPS.';
  if (d.geofence_check === 'OUTSIDE') return 'A precise, fresh reading outside the zone — the employee was most likely outside the radius at that moment (also verify the office pin in Settings).';
  return 'Reading looks good.';
}

function AccuracyText({ value }) {
  if (value == null) return <span className="text-slate-400">—</span>;
  const band = accuracyBand(value);
  const tone = { green: 'text-emerald-600', amber: 'text-amber-600', red: 'text-rose-600', slate: 'text-slate-500' }[band.tone];
  return <span className={`font-semibold tabular-nums ${tone}`}>±{Math.round(value)} m · {band.label}</span>;
}

function Freshness({ d }) {
  if (d.cached == null && d.reading_age_s == null) return <span className="text-slate-400">—</span>;
  return d.cached || d.geofence_check === 'STALE'
    ? <Badge tone="amber">Cached · {fmtAge(d.reading_age_s)} old</Badge>
    : <Badge tone="green">Fresh · {fmtAge(d.reading_age_s)} old</Badge>;
}

function MapLink({ lat, lng }) {
  if (lat == null || lng == null) return <span>—</span>;
  return (
    <a href={mapsUrl(lat, lng)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-brand-600 hover:underline">
      {coords(lat, lng)} <ExternalLink className="size-3" />
    </a>
  );
}

function Details({ d }) {
  const geo = GEOFENCE[d.geofence_check] ?? { label: d.geofence_check ?? '—', tone: 'slate' };
  const distanceMismatch = d.distance_m != null && d.client_distance_m != null && Math.abs(d.distance_m - d.client_distance_m) > 5;
  const rows = [
    ['Detected latitude, longitude', <MapLink key="d" lat={d.latitude} lng={d.longitude} />],
    ['Office latitude, longitude', <MapLink key="o" lat={d.office_latitude} lng={d.office_longitude} />],
    ['Distance (server-calculated)', <span key="dist" className="tabular-nums">{d.distance_m != null ? formatDistance(d.distance_m) : '—'}{distanceMismatch && <span className="ml-1.5 text-amber-600">(phone said {formatDistance(d.client_distance_m)})</span>}</span>],
    ['GPS accuracy', <AccuracyText key="a" value={d.accuracy_m} />],
    ['Location acquired at', <span key="t" className="tabular-nums">{d.captured_at ? formatDateTime(d.captured_at) : '—'}</span>],
    ['Fresh or cached', <Freshness key="f" d={d} />],
    ['Readings captured', <span key="r" className="tabular-nums">{d.reading_count ?? '—'} total · {d.fresh_count ?? '—'} fresh · {d.good_count ?? '—'} within ±{d.max_accuracy_m ?? '?'} m{d.spread_m ? ` · spread ${d.spread_m} m` : ''}{d.unstable ? ' · unstable' : ''}</span>],
    ['Time spent locating', d.elapsed_ms != null ? `${(d.elapsed_ms / 1000).toFixed(1)} s` : '—'],
    ['Location permission', d.permission ?? '—'],
    ['Browser / device', <span key="b">{d.platform ?? '—'}{d.client?.model ? ` · ${d.client.model}` : ''}{d.client?.os_version && d.os !== 'desktop' ? ` · ${d.os === 'ios' ? 'iOS' : 'Android'} ${String(d.client.os_version).replace(/(\.0)+$/, '')}` : ''}{d.client?.screen ? ` · ${d.client.screen}` : ''}</span>],
    ['Geofence verification (server)', <Badge key="g" tone={geo.tone} dot>{geo.label}</Badge>],
    ['Punch result', resultLabel(d.result_code)],
    ['Zone used', d.radius_m != null ? `${d.radius_m} m radius · max accuracy ±${d.max_accuracy_m} m` : '—'],
    ['IP address', <span key="ip" className="font-mono">{d.ip_address || '—'}</span>],
    ['Suspicious signs', (d.flags ?? []).length ? <FlagBadges key="fl" flags={d.flags} /> : 'None detected'],
  ];
  return (
    <div className="space-y-4">
      <Alert tone={isProblem(d) ? 'warning' : 'success'} icon={isProblem(d) ? TriangleAlert : Satellite} title="Likely cause">
        {likelyCause(d)}
      </Alert>
      <dl className="grid gap-x-6 gap-y-2.5 text-[13px] sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[10.5px] font-bold tracking-wider text-slate-400 uppercase">{label}</dt>
            <dd className="mt-0.5 break-words text-slate-700">{value}</dd>
          </div>
        ))}
      </dl>
      {d.user_agent && <p className="text-[11px] break-all text-slate-400">{d.user_agent}</p>}
      {Array.isArray(d.readings) && d.readings.length > 0 && (
        <div>
          <p className="mb-1.5 text-[10.5px] font-bold tracking-wider text-slate-400 uppercase">Every reading received ({d.readings.length})</p>
          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200/70">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10.5px] tracking-wider text-slate-500 uppercase">
                <tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Time</th><th className="px-3 py-2">Accuracy</th><th className="px-3 py-2">Age on arrival</th><th className="px-3 py-2">Distance</th><th className="px-3 py-2">Source</th><th className="px-3 py-2">Coordinates</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.readings.map((r, i) => (
                  <tr key={`${r.at}-${i}`}>
                    <td className="px-3 py-1.5 text-slate-400">{i + 1}</td>
                    <td className="px-3 py-1.5 tabular-nums">{r.at ? formatTime(r.at, { seconds: true }) : '—'}</td>
                    <td className="px-3 py-1.5"><AccuracyText value={r.acc} /></td>
                    <td className="px-3 py-1.5 tabular-nums">{Number.isFinite(r.age_ms) ? fmtAge(r.age_ms / 1000) : '—'}</td>
                    <td className="px-3 py-1.5 tabular-nums">
                      {Number.isFinite(r.lat) && Number.isFinite(r.lng) && d.office_latitude != null
                        ? formatDistance(distanceMeters(d.office_latitude, d.office_longitude, r.lat, r.lng)) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-slate-500">{r.src ?? '—'}</td>
                    <td className="px-3 py-1.5 text-[11px]">{Number.isFinite(r.lat) ? <MapLink lat={r.lat} lng={r.lng} /> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default function GpsDiagnosticsPage() {
  const { todayKey } = useOffice();
  const today = todayKey();
  const [day, setDay] = useState(today);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    setStatus('loading');
    const { data, error: err } = await supabase
      .from('gps_diagnostics')
      .select('*, employee:employees(id, employee_code, full_name)')
      .gte('server_time', `${day}T00:00:00+05:30`)
      .lte('server_time', `${day}T23:59:59.999+05:30`)
      .order('server_time', { ascending: false })
      .limit(500);
    if (err) {
      const missing = err.code === '42P01' || err.code === 'PGRST205' || /gps_diagnostics/i.test(err.message ?? '');
      setError(err);
      setStatus(missing ? 'missing' : 'error');
      return;
    }
    setRows(data ?? []);
    setStatus('ready');
  }, [day]);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => ({
    all: rows.length,
    problems: rows.filter(isProblem).length,
    approximate: rows.filter((d) => d.approximate || d.geofence_check === 'APPROXIMATE').length,
    inside: rows.filter((d) => d.geofence_check === 'INSIDE').length,
  }), [rows]);

  const filtered = useMemo(() => rows.filter((d) => {
    if (!matchesEmployee(d.employee, query)) return false;
    if (filter === 'problems') return isProblem(d);
    if (filter === 'approximate') return d.approximate || d.geofence_check === 'APPROXIMATE';
    if (filter === 'inside') return d.geofence_check === 'INSIDE';
    return true;
  }), [rows, query, filter]);

  const toggle = (id) => setOpen((cur) => (cur === id ? null : id));

  return (
    <div>
      <PageHeader
        eyebrow="Insights · Temporary"
        title="GPS diagnostics"
        subtitle="What each phone's browser actually reported on every punch attempt. Distance and the geofence result are recalculated on the server — nothing the phone says is trusted."
      />

      {status === 'missing' ? (
        <Alert tone="warning" icon={TriangleAlert} title="GPS diagnostics are not installed yet">
          Run <span className="font-mono">supabase/migrations/20261204000000_gps_diagnostics.sql</span> once in Supabase → SQL Editor, then reload this page. Punching works without it.
        </Alert>
      ) : (
        <Card>
          <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Date" fieldClassName="sm:w-48" />
              <SegmentedControl
                size="sm"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: 'All', count: counts.all },
                  { value: 'problems', label: 'Problems', count: counts.problems },
                  { value: 'approximate', label: 'Approximate', count: counts.approximate },
                  { value: 'inside', label: 'Inside', count: counts.inside },
                ]}
              />
            </div>
            <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee ID or name" className="lg:w-64" aria-label="Search by employee" />
          </div>

          {status === 'error' ? (
            <ErrorState error={error} onRetry={load} />
          ) : status === 'loading' ? (
            <InlineLoader />
          ) : filtered.length === 0 ? (
            <EmptyState icon={Radar} title="No GPS diagnostics" description="Diagnostics appear here after employees punch (or try to) with the updated app." />
          ) : (
            <>
              <TableWrap className="hidden md:block">
                <table className="table-modern">
                  <thead>
                    <tr>
                      <th>Server time</th>
                      <th>Employee</th>
                      <th>Geofence (server)</th>
                      <th>Accuracy / reading</th>
                      <th>Device</th>
                      <th aria-label="Details" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((d) => {
                      const geo = GEOFENCE[d.geofence_check] ?? { label: d.geofence_check ?? '—', tone: 'slate' };
                      return (
                        <Fragment key={d.id}>
                          <tr className="cursor-pointer" onClick={() => toggle(d.id)}>
                            <td className="font-medium tabular-nums">
                              {formatTime(d.server_time, { seconds: true })}
                              <p className="text-[11px] font-normal text-slate-400">{d.action === 'in' ? 'Punch In' : d.action === 'out' ? 'Punch Out' : '—'} · {resultLabel(d.result_code)}</p>
                            </td>
                            <td><EmployeeCell employee={d.employee} /></td>
                            <td>
                              <Badge tone={geo.tone} dot>{geo.label}</Badge>
                              <p className="mt-1 text-xs text-slate-500 tabular-nums">{d.distance_m != null ? `${formatDistance(d.distance_m)} from office` : 'No distance'}</p>
                              {(d.flags ?? []).length > 0 && <div className="mt-1"><FlagBadges flags={d.flags} /></div>}
                            </td>
                            <td className="text-xs">
                              <AccuracyText value={d.accuracy_m} />
                              <div className="mt-1"><Freshness d={d} /></div>
                            </td>
                            <td className="text-xs text-slate-500">
                              {d.platform ?? '—'}
                              <p>{d.reading_count ?? 0} readings{d.permission ? ` · permission ${d.permission}` : ''}</p>
                            </td>
                            <td>
                              <ChevronDown className={`size-4 text-slate-400 transition ${open === d.id ? 'rotate-180' : ''}`} />
                            </td>
                          </tr>
                          {open === d.id && (
                            <tr>
                              <td colSpan={6} className="bg-slate-50/60 py-4 whitespace-normal"><Details d={d} /></td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>

              <MobileList>
                {filtered.map((d) => {
                  const geo = GEOFENCE[d.geofence_check] ?? { label: d.geofence_check ?? '—', tone: 'slate' };
                  return (
                    <li key={d.id} className="px-4 py-4">
                      <button type="button" className="flex w-full items-center gap-3 text-left" onClick={() => toggle(d.id)} aria-expanded={open === d.id}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-navy-950">{d.employee?.full_name ?? 'Unknown'}</p>
                          <p className="text-xs text-slate-500 tabular-nums">
                            {d.action === 'in' ? 'Punch In' : d.action === 'out' ? 'Punch Out' : '—'} · {formatTime(d.server_time, { seconds: true })}
                          </p>
                        </div>
                        <Badge tone={geo.tone} dot>{geo.label}</Badge>
                        <ChevronDown className={`size-4 shrink-0 text-slate-400 transition ${open === d.id ? 'rotate-180' : ''}`} />
                      </button>
                      <div className="mt-3 grid grid-cols-3 gap-3 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60">
                        <Meta label="Distance">{d.distance_m != null ? formatDistance(d.distance_m) : '—'}</Meta>
                        <Meta label="Accuracy">{d.accuracy_m != null ? `±${Math.round(d.accuracy_m)} m` : '—'}</Meta>
                        <Meta label="Readings">{d.reading_count ?? '—'}</Meta>
                      </div>
                      {open === d.id && <div className="mt-3"><Details d={d} /></div>}
                    </li>
                  );
                })}
              </MobileList>
            </>
          )}
        </Card>
      )}
      <p className="mt-3 text-xs leading-relaxed text-slate-400">
        Temporary troubleshooting view. Entries are kept for 30 days. Suspicious signs are heuristics — a browser cannot detect every fake-GPS method, so review them before taking action. Punches are still accepted or rejected only by the server rules (office location, radius and accuracy limit in Settings).
      </p>
    </div>
  );
}
