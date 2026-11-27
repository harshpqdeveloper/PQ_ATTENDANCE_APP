import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowRight, CalendarCheck2, CalendarDays, CalendarX2, CheckCircle2, Clock3, Crosshair,
  Fingerprint, Hourglass, LocateFixed, LogIn, LogOut, MapPin, MapPinOff, Navigation, PartyPopper,
  RefreshCw, ShieldAlert, Timer, TriangleAlert,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { useGeolocation } from '../../hooks/useGeolocation';
import { useNow } from '../../hooks/useNow';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Alert, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { StatCard, TableWrap } from '../../components/ui/Layout';
import { GeofenceRadar } from '../../components/attendance/GeofenceRadar';
import { DayStatusBadges } from '../../components/attendance/StatusBadges';
import { buildMonthDays, dayStatus, holidayMapOf, joinDateKey, liveWorkMinutes, summarizeDays } from '../../lib/attendance';
import { distanceMeters, formatDistance, mapsUrl } from '../../lib/geo';
import { errorMessage } from '../../lib/errors';
import {
  addDays, formatClockTime, formatDateKey, formatDuration, formatLongDate, formatTime, greetingFor, monthLabel,
  monthRange, weekdayShort,
} from '../../lib/time';

// ── Live pieces (re-render every second without re-rendering the page) ─────
function LiveClock() {
  const now = useNow(1000);
  return (
    <div>
      <p className="text-sm font-medium text-navy-200">{formatLongDate(now)}</p>
      <p className="mt-1 text-4xl font-bold tracking-tight text-white tabular-nums sm:text-5xl">
        {formatTime(now, { seconds: true })}
      </p>
      <p className="mt-1 text-xs font-medium tracking-wide text-brand-300">INDIA STANDARD TIME (IST)</p>
    </div>
  );
}

function LiveWorked({ record }) {
  const now = useNow(1000);
  const mins = liveWorkMinutes(record, now);
  if (mins == null) return <span>—</span>;
  if (record.work_minutes != null) return <span>{formatDuration(mins)}</span>;
  const totalSec = Math.floor(mins * 60);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return <span className="tabular-nums">{`${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`}</span>;
}

function ReadingAge({ timestamp }) {
  const now = useNow(1000);
  if (!timestamp) return null;
  const sec = Math.max(0, Math.round((now.getTime() - timestamp) / 1000));
  return <span>{sec < 5 ? 'just now' : sec < 60 ? `${sec}s ago` : `${Math.floor(sec / 60)}m ago`}</span>;
}

// ── Location status ───────────────────────────────────────────────────────
function useLocationState(geo, settings) {
  return useMemo(() => {
    if (geo.support) return { key: 'unsupported' };
    if (geo.permission === 'denied') return { key: 'denied' };
    const pos = geo.position;
    if (!pos) {
      if (geo.error && geo.error.code !== 'TIMEOUT') return { key: 'error' };
      if (geo.watching) return { key: 'locating' };
      return { key: 'idle' };
    }
    if (!settings) return { key: 'locating' };
    const distance = distanceMeters(settings.latitude, settings.longitude, pos.coords.latitude, pos.coords.longitude);
    const accuracy = pos.coords.accuracy;
    const inside = distance <= settings.radius_m;
    const accurate = accuracy <= settings.max_accuracy_m;
    return { key: inside ? (accurate ? 'ready' : 'low-accuracy') : 'outside', distance, accuracy, inside, accurate };
  }, [geo.support, geo.permission, geo.position, geo.error, geo.watching, settings]);
}

const LOCATION_UI = {
  ready: { tone: 'green', label: 'Inside office zone', icon: CheckCircle2 },
  'low-accuracy': { tone: 'amber', label: 'Weak GPS signal', icon: TriangleAlert },
  outside: { tone: 'red', label: 'Outside office zone', icon: MapPinOff },
  locating: { tone: 'blue', label: 'Locating…', icon: Crosshair },
  idle: { tone: 'slate', label: 'Location not enabled', icon: MapPin },
  denied: { tone: 'red', label: 'Permission denied', icon: ShieldAlert },
  unsupported: { tone: 'red', label: 'Location unavailable', icon: MapPinOff },
  error: { tone: 'red', label: 'Location error', icon: TriangleAlert },
};

function LocationCard({ geo, settings, loc }) {
  const ui = LOCATION_UI[loc.key];
  const Icon = ui.icon;
  const pos = geo.position;

  return (
    <Card className="flex flex-col">
      <CardHeader
        title="GPS Location"
        subtitle={settings?.office_name ? `${settings.office_name} · ${settings.radius_m} m zone` : 'Office geofence'}
        icon={Navigation}
        actions={
          <Badge tone={ui.tone} dot pulse={loc.key === 'ready' || loc.key === 'locating'}>
            {ui.label}
          </Badge>
        }
      />
      <div className="flex flex-1 flex-col items-center gap-5 p-5 sm:flex-row lg:flex-col xl:flex-row">
        <GeofenceRadar
          office={settings}
          position={pos}
          radius={settings?.radius_m ?? 100}
          maxAccuracy={settings?.max_accuracy_m ?? 50}
          size={164}
        />
        <div className="w-full min-w-0 flex-1 space-y-3">
          {loc.distance != null ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[11px] font-medium tracking-wide text-slate-500 uppercase">Distance</p>
                  <p className={`mt-0.5 text-xl font-bold tabular-nums ${loc.inside ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {formatDistance(loc.distance)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[11px] font-medium tracking-wide text-slate-500 uppercase">Accuracy</p>
                  <p className={`mt-0.5 text-xl font-bold tabular-nums ${loc.accurate ? 'text-navy-900' : 'text-amber-600'}`}>
                    ±{Math.round(loc.accuracy)} m
                  </p>
                </div>
              </div>
              <p className="text-xs text-slate-500">
                {loc.key === 'ready' && 'You can punch now. Your location will be verified again by the server.'}
                {loc.key === 'outside' && `Move within ${settings.radius_m} m of the office to punch.`}
                {loc.key === 'low-accuracy' && `Accuracy must be ±${settings.max_accuracy_m} m or better. Go near a window or step outside briefly.`}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>
                  Updated <ReadingAge timestamp={pos?.timestamp} />
                </span>
                <a
                  href={mapsUrl(pos.coords.latitude, pos.coords.longitude)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-brand-600 hover:underline"
                >
                  View on map
                </a>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              {loc.key === 'idle' && (
                <>
                  <p className="text-sm text-slate-600">
                    PQ ATTENDANCE needs your location to confirm you are at the office. Your location is only checked when you open this page and when you punch.
                  </p>
                  <Button icon={LocateFixed} onClick={geo.start} className="w-full sm:w-auto">Allow location access</Button>
                </>
              )}
              {loc.key === 'locating' && (
                <p className="text-sm text-slate-600">Getting a GPS fix… This can take a few seconds indoors.</p>
              )}
              {(loc.key === 'denied' || loc.key === 'unsupported' || loc.key === 'error') && (
                <>
                  <Alert tone="error" icon={ShieldAlert}>
                    {geo.error?.message ||
                      'Location permission is blocked. Open your browser’s site settings for this website, allow Location, then reload.'}
                  </Alert>
                  {loc.key === 'denied' && (
                    <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
                      <li><b>Android / Chrome:</b> tap the icon left of the address bar → Permissions → Location → Allow.</li>
                      <li><b>iPhone / Safari:</b> Settings → Privacy → Location Services → Safari Websites → While Using.</li>
                    </ul>
                  )}
                  {loc.key !== 'unsupported' && (
                    <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => window.location.reload()}>
                      Reload page
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {geo.watching && loc.distance != null && (
            <button type="button" onClick={geo.start} className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-600 hover:text-brand-600">
              <RefreshCw className="size-3.5" /> Refresh location
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}

// ── Punch card ────────────────────────────────────────────────────────────
function PunchCard({ record, settings, loc, punching, onPunch, lastResult, todayInfo }) {
  const punchedIn = Boolean(record?.punch_in_at);
  const punchedOut = Boolean(record?.punch_out_at);
  const gpsBlocked = loc.key === 'denied' || loc.key === 'unsupported';

  let state;
  if (!punchedIn) state = { label: 'Not punched in', tone: 'slate' };
  else if (!punchedOut) state = { label: 'Working', tone: 'blue' };
  else state = { label: 'Day complete', tone: 'green' };

  return (
    <Card className="overflow-hidden">
      <div className="relative overflow-hidden bg-linear-to-br from-navy-800 via-navy-900 to-navy-950 px-5 py-6 sm:px-7">
        <div className="pointer-events-none absolute -top-16 -right-10 size-56 rounded-full bg-brand-400/20 blur-2xl" />
        <div className="pointer-events-none absolute right-6 bottom-4 hidden size-24 rounded-full border border-brand-300/20 sm:block" />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <LiveClock />
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <Badge tone={state.tone} dot pulse={state.tone === 'blue'}>{state.label}</Badge>
            {settings && (
              <p className="text-xs text-navy-200">
                Office hours {formatClockTime(settings.work_start_time)} – {formatClockTime(settings.work_end_time)}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="p-5 sm:p-7">
        {todayInfo && (
          <Alert tone="info" icon={PartyPopper} className="mb-5">
            {todayInfo}
          </Alert>
        )}

        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-2xl bg-emerald-50/70 p-3 ring-1 ring-emerald-100 sm:p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-emerald-700 uppercase">
              <LogIn className="size-3.5" /> Punch In
            </p>
            <p className="mt-1 text-lg font-bold text-navy-950 tabular-nums sm:text-xl">{formatTime(record?.punch_in_at)}</p>
            {record?.is_late && <p className="mt-0.5 text-xs font-medium text-amber-600">Late arrival</p>}
          </div>
          <div className="rounded-2xl bg-rose-50/60 p-3 ring-1 ring-rose-100 sm:p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-rose-700 uppercase">
              <LogOut className="size-3.5" /> Punch Out
            </p>
            <p className="mt-1 text-lg font-bold text-navy-950 tabular-nums sm:text-xl">{formatTime(record?.punch_out_at)}</p>
          </div>
          <div className="rounded-2xl bg-brand-50 p-3 ring-1 ring-brand-100 sm:p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-brand-700 uppercase">
              <Timer className="size-3.5" /> Worked
            </p>
            <p className="mt-1 text-lg font-bold text-navy-950 sm:text-xl">
              <LiveWorked record={record} />
            </p>
          </div>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <Button
            size="lg"
            variant="success"
            icon={Fingerprint}
            className="h-14 w-full text-base"
            loading={punching === 'in'}
            disabled={punchedIn || Boolean(punching) || gpsBlocked}
            onClick={() => onPunch('in')}
          >
            {punching === 'in' ? 'Verifying location…' : punchedIn ? 'Punched In' : 'Punch In'}
          </Button>
          <Button
            size="lg"
            variant="danger"
            icon={Fingerprint}
            className="h-14 w-full text-base"
            loading={punching === 'out'}
            disabled={!punchedIn || punchedOut || Boolean(punching) || gpsBlocked}
            onClick={() => onPunch('out')}
          >
            {punching === 'out' ? 'Verifying location…' : punchedOut ? 'Punched Out' : 'Punch Out'}
          </Button>
        </div>

        {lastResult && !lastResult.ok && (
          <Alert tone="error" icon={MapPinOff} title="Attendance not recorded" className="mt-4">
            {lastResult.message}
          </Alert>
        )}
        {punchedOut && (
          <Alert tone="success" icon={CheckCircle2} className="mt-4">
            Attendance for today is complete. Total working time: <b>{formatDuration(record.work_minutes)}</b>.
          </Alert>
        )}
        {!punchedIn && !gpsBlocked && loc.key === 'outside' && (
          <p className="mt-3 text-center text-xs text-slate-500">You appear to be outside the office zone. Punch In will be rejected until you are within {settings?.radius_m} m.</p>
        )}
        <p className="mt-4 flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-400">
          <ShieldAlert className="size-3" /> Location, accuracy and time are verified on the server. Every attempt is logged.
        </p>
      </div>
    </Card>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
export default function EmployeeDashboard() {
  const { employee } = useAuth();
  const { settings, holidays, todayKey, offsetMs } = useOffice();
  const toast = useToast();
  const geo = useGeolocation();
  const loc = useLocationState(geo, settings);

  const today = todayKey();
  const monthKey = today.slice(0, 7);

  const [records, setRecords] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [punching, setPunching] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [confirmOut, setConfirmOut] = useState(false);

  const load = useCallback(async () => {
    const { start, end } = monthRange(monthKey);
    const weekAgo = addDays(today, -6);
    const from = weekAgo < start ? weekAgo : start;
    const { data, error: err } = await supabase
      .from('attendance')
      .select('*')
      .eq('employee_id', employee.id)
      .gte('attendance_date', from)
      .lte('attendance_date', end)
      .order('attendance_date', { ascending: false });
    if (err) throw err;
    setRecords(data ?? []);
  }, [employee.id, monthKey, today]);

  useEffect(() => {
    let alive = true;
    setStatus('loading');
    load()
      .then(() => alive && setStatus('ready'))
      .catch((e) => {
        if (!alive) return;
        setError(e);
        setStatus('error');
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const todayRecord = records.find((r) => r.attendance_date === today) ?? null;

  const doPunch = async (action) => {
    setConfirmOut(false);
    setPunching(action);
    setLastResult(null);
    try {
      const target = Math.max(10, Math.min(25, (settings?.max_accuracy_m ?? 50) / 2));
      const pos = await geo.acquire({ targetAccuracy: target, maxWaitMs: 12000 });
      const { data, error: err } = await supabase.rpc('record_punch', {
        p_action: action,
        p_latitude: pos.coords.latitude,
        p_longitude: pos.coords.longitude,
        p_accuracy: pos.coords.accuracy,
        // Device reading time, corrected to the server clock (handles wrong phone clocks).
        p_captured_at: new Date(pos.timestamp + offsetMs).toISOString(),
      });
      if (err) throw err;
      setLastResult(data);
      if (data?.ok) {
        const row = data.attendance;
        setRecords((list) => [row, ...list.filter((r) => r.id !== row.id && r.attendance_date !== row.attendance_date)]);
        toast.success(
          action === 'in'
            ? `Punched in at ${formatTime(row.punch_in_at)} · ${formatDistance(data.distance_m)} from office`
            : `Punched out at ${formatTime(row.punch_out_at)} · Worked ${formatDuration(row.work_minutes)}`,
          { title: data.message },
        );
      } else {
        toast.error(data?.message || 'Attendance could not be recorded.', { title: 'Punch rejected' });
        if (['ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN'].includes(data?.code)) load().catch(() => {});
      }
    } catch (err) {
      const message = errorMessage(err);
      setLastResult({ ok: false, message });
      toast.error(message, { title: 'Could not punch' });
    } finally {
      setPunching(null);
    }
  };

  const onPunch = (action) => (action === 'out' ? setConfirmOut(true) : doPunch('in'));

  // Monthly summary & recent days
  const monthDays = useMemo(
    () => buildMonthDays({ monthKey, todayKey: today, records: records.filter((r) => r.attendance_date.startsWith(monthKey)), settings, holidays, employee }),
    [monthKey, today, records, settings, holidays, employee],
  );
  const summary = useMemo(() => summarizeDays(monthDays), [monthDays]);
  const recent = useMemo(() => {
    const byDate = new Map(records.map((r) => [r.attendance_date, r]));
    const holidayMap = holidayMapOf(holidays);
    const joinKey = joinDateKey(employee);
    return Array.from({ length: 7 }, (_, i) => addDays(today, -i)).map((dateKey) => ({
      dateKey,
      ...dayStatus({ dateKey, todayKey: today, record: byDate.get(dateKey), settings, holidayMap, joinKey }),
    })).filter((d) => d.status !== 'not_joined');
  }, [records, holidays, employee, today, settings]);

  const todayStatus = monthDays.find((d) => d.dateKey === today);
  const todayInfo = todayStatus?.holidayName
    ? `Today is a holiday — ${todayStatus.holidayName}. You can still punch if you are working.`
    : todayStatus?.isWeeklyOff
      ? 'Today is your weekly off. You can still punch if you are working.'
      : null;

  const now = useNow(60000);

  if (status === 'loading' || !settings) return <PageLoader label="Loading your dashboard…" />;
  if (status === 'error') return <ErrorState error={error} onRetry={() => { setStatus('loading'); load().then(() => setStatus('ready')).catch((e) => { setError(e); setStatus('error'); }); }} />;

  return (
    <div className="space-y-6">
      {/* Greeting */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-brand-600">{greetingFor(now)},</p>
          <h1 className="text-2xl font-bold tracking-tight text-navy-950 sm:text-[28px]">{employee.full_name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <span className="rounded-lg bg-navy-900 px-2 py-0.5 font-mono text-xs font-semibold tracking-wider text-white">{employee.employee_code}</span>
            {employee.designation && <span>{employee.designation}</span>}
            {employee.department && <span className="text-slate-300">•</span>}
            {employee.department && <span>{employee.department}</span>}
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <PunchCard
            record={todayRecord}
            settings={settings}
            loc={loc}
            punching={punching}
            onPunch={onPunch}
            lastResult={lastResult}
            todayInfo={todayInfo}
          />
        </div>
        <div className="lg:col-span-2">
          <LocationCard geo={geo} settings={settings} loc={loc} />
        </div>
      </div>

      {/* Monthly summary */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-navy-950">{monthLabel(monthKey)} summary</h2>
          <Link to="/history" className="inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:text-brand-700">
            Full history <ArrowRight className="size-4" />
          </Link>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <StatCard label="Present days" value={summary.present} hint={`of ${summary.workingDays} working days so far`} icon={CalendarCheck2} tone="green" />
          <StatCard label="Absent days" value={summary.absent} hint="Working days without punch in" icon={CalendarX2} tone="red" />
          <StatCard label="Late days" value={summary.late} hint={`After ${formatClockTime(settings.work_start_time)} + ${settings.late_grace_minutes} min`} icon={AlarmClock} tone="amber" />
          <StatCard label="Total hours" value={formatDuration(summary.totalMinutes)} hint={summary.avgMinutes != null ? `Avg ${formatDuration(summary.avgMinutes)} / day` : 'No completed days yet'} icon={Hourglass} tone="blue" />
        </div>
      </div>

      {/* Recent attendance */}
      <Card>
        <CardHeader title="Recent attendance" subtitle="Last 7 days" icon={CalendarDays} />
        <TableWrap>
          <table className="table-modern">
            <thead>
              <tr>
                <th>Date</th>
                <th>Punch In</th>
                <th>Punch Out</th>
                <th>Hours</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((d) => (
                <tr key={d.dateKey}>
                  <td>
                    <p className="font-medium text-slate-900">{formatDateKey(d.dateKey)}</p>
                    <p className="text-xs text-slate-500">{d.dateKey === today ? 'Today' : weekdayShort(d.dateKey)}</p>
                  </td>
                  <td className="tabular-nums">{formatTime(d.record?.punch_in_at)}</td>
                  <td className="tabular-nums">{formatTime(d.record?.punch_out_at)}</td>
                  <td className="tabular-nums">
                    {d.record?.punch_in_at ? <LiveWorked record={d.record} /> : '—'}
                  </td>
                  <td><DayStatusBadges day={d} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>

      <Modal
        open={confirmOut}
        onClose={() => setConfirmOut(false)}
        title="Punch out now?"
        description="You can punch out only once per day."
        icon={Clock3}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOut(false)}>Cancel</Button>
            <Button variant="danger" icon={LogOut} onClick={() => doPunch('out')}>Yes, punch out</Button>
          </>
        }
      >
        <div className="rounded-2xl bg-slate-50 p-4 text-sm ring-1 ring-slate-100">
          <div className="flex justify-between">
            <span className="text-slate-500">Punched in at</span>
            <span className="font-semibold text-navy-950">{formatTime(todayRecord?.punch_in_at)}</span>
          </div>
          <div className="mt-2 flex justify-between">
            <span className="text-slate-500">Worked so far</span>
            <span className="font-semibold text-navy-950"><LiveWorked record={todayRecord} /></span>
          </div>
        </div>
      </Modal>
    </div>
  );
}
