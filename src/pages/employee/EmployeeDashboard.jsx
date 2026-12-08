import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowRight, CalendarCheck2, CalendarX2, CheckCircle2, Clock3, ExternalLink, Fingerprint, Hourglass,
  Loader2, LocateFixed, LogIn, LogOut, MapPinOff, Monitor, Navigation, PartyPopper, RefreshCw, ShieldAlert, ShieldCheck,
  Timer, TriangleAlert,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { useGeolocation } from '../../hooks/useGeolocation';
import { useNow } from '../../hooks/useNow';
import { useDeviceStatus } from '../../hooks/useDeviceStatus';
import { useDesktopStatus } from '../../hooks/useDesktopStatus';
import { DeviceStatusCard, RegisterDeviceModal } from '../../components/device/DeviceCards';
import { DesktopVerificationCard } from '../../components/desktop/DesktopVerificationCard';
import { deviceErrorMessage, fetchPunchOptions, PREPARED_MAX_AGE_MS, verifyPunch } from '../../lib/device';
import { NETWORK_CODES, submitDesktopPunch } from '../../lib/desktop';
import { DEVICE_MESSAGES } from '../../../shared/device.js';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Alert, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Avatar, StatCard } from '../../components/ui/Layout';
import { GeofenceRadar } from '../../components/attendance/GeofenceRadar';
import { LocationHelp } from '../../components/attendance/LocationHelp';
import { DayRow } from '../../components/attendance/StatusBadges';
import { buildMonthDays, dayStatus, holidayMapOf, joinDateKey, liveWorkMinutes, summarizeDays } from '../../lib/attendance';
import { accuracyBand, distanceMeters, formatDistance, isApproximate, mapsUrl, readingVerdict } from '../../lib/geo';
import { buildGpsDiagnostics, logGpsDiagnostics } from '../../lib/gpsDiagnostics';
import { detectPlatform } from '../../lib/locationHelp';
import { errorMessage } from '../../lib/errors';
import {
  addDays, formatClockTime, formatDuration, formatLongDate, formatTime, greetingFor, monthLabel, monthRange,
} from '../../lib/time';

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return h * 60 + m;
};

// ── Live pieces (re-render every second without re-rendering the page) ─────
function LiveClock() {
  const now = useNow(1000);
  const [time, meridiem] = formatTime(now, { seconds: true }).split(' ');
  return (
    <div>
      <p className="text-[13px] font-medium text-navy-200">{formatLongDate(now)}</p>
      <p className="mt-1 font-display text-[42px] leading-none font-extrabold tracking-tight text-white tabular-nums sm:text-[56px]">
        {time}
        <span className="ml-2 align-top text-base font-bold text-brand-300 sm:text-lg">{meridiem}</span>
      </p>
    </div>
  );
}

function LiveWorked({ record, precise = false }) {
  const now = useNow(1000);
  const mins = liveWorkMinutes(record, now);
  if (mins == null) return <span>—</span>;
  if (record.work_minutes != null || !precise) return <span className="tabular-nums">{formatDuration(mins)}</span>;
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
  return <span>{sec < 5 ? 'Updated just now' : sec < 60 ? `Updated ${sec}s ago` : `Updated ${Math.floor(sec / 60)}m ago`}</span>;
}

// ── Location state ────────────────────────────────────────────────────────
const STALE_READING_MS = 60000;
/** A real GPS fix; Wi-Fi / cell estimates are usually worse than this. */
const PRECISE_M = 20;
const PLATFORM = detectPlatform();

function useLocationState(geo, settings, verifiedPos) {
  return useMemo(() => {
    if (geo.support) return { key: 'unsupported' };
    if (geo.permission === 'denied' || geo.error?.code === 'PERMISSION_DENIED') return { key: 'denied' };
    const pos = geo.position;
    if (!pos) {
      if (geo.error?.code === 'POSITION_UNAVAILABLE') return { key: 'unavailable' };
      if (geo.error?.code === 'TIMEOUT') return { key: 'slow' };
      if (geo.error) return { key: 'error' };
      if (geo.watching) return { key: geo.permission === 'prompt' ? 'requesting' : 'locating' };
      return { key: 'idle' };
    }
    if (!settings) return { key: 'locating' };
    // Haversine distance between this reading and the saved office location.
    // Accuracy is shown separately and never added to / subtracted from it.
    const distance = distanceMeters(settings.latitude, settings.longitude, pos.coords.latitude, pos.coords.longitude);
    const accuracy = pos.coords.accuracy;
    const inside = distance <= settings.radius_m;
    const accurate = accuracy <= settings.max_accuracy_m;
    const approximate = isApproximate(accuracy);
    // Age of the fix when the phone delivered it: approximate / sleeping GPS returns minutes-old positions.
    const stale = (pos.receivedAt ?? pos.timestamp) - pos.timestamp > STALE_READING_MS;
    let key;
    if (pos === verifiedPos) key = 'verified'; // the reading the server accepted for the last punch
    else if (approximate) key = 'approximate'; // ±1 km or worse: the distance means nothing
    else if (!accurate) key = geo.watching && geo.warmingUp ? 'improving' : 'low-accuracy';
    else if (accuracy > PRECISE_M && geo.watching && geo.warmingUp) key = 'improving'; // waiting for a GPS fix
    else if (stale) key = 'stale';
    else key = inside ? 'ready' : 'outside';
    return { key, distance, accuracy, inside, accurate, approximate, stale, band: accuracyBand(accuracy) };
  }, [geo.support, geo.permission, geo.position, geo.error, geo.watching, geo.warmingUp, settings, verifiedPos]);
}

/** Which "how to fix" card applies to the current location state. */
function helpIssueFor(loc) {
  const problem = ['denied', 'unavailable', 'unsupported', 'error', 'slow', 'approximate', 'low-accuracy'].includes(loc.key);
  if (problem && PLATFORM.inApp) return 'inapp';
  return { approximate: 'approximate', stale: 'cached', 'low-accuracy': 'weak', slow: 'weak', denied: 'denied', unavailable: 'off' }[loc.key] ?? null;
}

/**
 * Checked before submitting, so a reading that cannot pass is never sent and
 * the employee is asked for a fresh one instead. The server enforces the same
 * rules (and the geofence) independently.
 */
function readingProblem(verified, settings) {
  const code = readingVerdict(verified, { maxAccuracy: settings.max_accuracy_m, maxAgeS: settings.max_location_age_s });
  if (!code) return null;
  const acc = Math.round(verified.chosen?.accuracy ?? 0);
  if (code === 'APPROXIMATE') {
    return {
      code, title: 'Precise location needed',
      message: `Your phone shared only an approximate location (±${acc} m), so attendance cannot be verified. Turn on precise location for ${PLATFORM.browserName} — see “How to fix” under Live location — then try again.`,
    };
  }
  if (code === 'WEAK_GPS') {
    return {
      code, title: 'GPS signal weak',
      message: `GPS signal weak — best accuracy was ±${acc} m, but ±${settings.max_accuracy_m} m or better is needed. Move to an open area or near a window, wait a few seconds and tap Punch again.`,
    };
  }
  return {
    code, title: 'Location not fresh',
    message: 'Your phone returned an old location instead of a fresh one. Turn on precise location, wait a few seconds and try again.',
  };
}

/** Clearer reason for a rejected punch when we know what the phone actually sent. */
function punchFailureMessage(data, verified) {
  const code = data?.code;
  const acc = verified?.chosen?.accuracy;
  if (verified?.approximate && ['LOW_ACCURACY', 'OUTSIDE_RADIUS', 'STALE_LOCATION'].includes(code)) {
    return `Your phone shared only an approximate location (±${Math.round(acc)} m), so your attendance cannot be verified. Turn on precise location for ${PLATFORM.browserName} — see “How to fix” under Live location — then try again.`;
  }
  if (verified?.cached && code === 'STALE_LOCATION') {
    return 'Your phone returned an old location instead of a fresh one. Turn on precise location, wait a few seconds and try again.';
  }
  return data?.message || 'Attendance could not be recorded.';
}

const LOCATION_UI = {
  requesting: { tone: 'blue', label: 'Requesting location permission…', busy: true },
  locating: { tone: 'blue', label: 'Detecting GPS…', busy: true },
  improving: { tone: 'blue', label: 'Improving GPS accuracy…', busy: true },
  ready: { tone: 'green', label: 'Inside office radius' },
  verified: { tone: 'green', label: 'Location verified' },
  outside: { tone: 'red', label: 'Outside office radius' },
  'low-accuracy': { tone: 'amber', label: 'GPS signal weak' },
  slow: { tone: 'amber', label: 'GPS signal weak' },
  approximate: { tone: 'red', label: 'Approximate location only' },
  stale: { tone: 'amber', label: 'Old location reading' },
  idle: { tone: 'slate', label: 'Location off' },
  denied: { tone: 'red', label: 'Location permission denied' },
  unavailable: { tone: 'red', label: 'Location unavailable' },
  unsupported: { tone: 'red', label: 'Location unavailable' },
  error: { tone: 'red', label: 'Location error' },
};

// Real steps of a punch's location check (driven by acquisition progress).
const CHECK_LABELS = {
  requesting: 'Requesting location permission…',
  detecting: 'Detecting GPS…',
  improving: 'Improving GPS accuracy…',
  verifying: 'Verifying distance from office…',
};

function checkStep(check, permission) {
  if (check.phase === 'verifying') return 'verifying';
  if (!check.readingCount) return permission === 'prompt' ? 'requesting' : 'detecting';
  return 'improving';
}

function CheckStatus({ check, settings, permission }) {
  const best = check.best;
  const band = best ? accuracyBand(best.accuracy) : null;
  const distance = best && settings ? distanceMeters(settings.latitude, settings.longitude, best.latitude, best.longitude) : null;
  const weak = best && best.accuracy > (settings?.max_accuracy_m ?? 50);
  return (
    <span role="status" aria-live="polite">
      <b className="text-white">{CHECK_LABELS[checkStep(check, permission)]}</b>
      {best && (
        <span className="block tabular-nums">
          GPS accuracy ±{Math.round(best.accuracy)} m ({band.label})
          {!isApproximate(best.accuracy) && <> · {formatDistance(distance)} from office</>}
          {' · '}{check.readingCount} {check.readingCount === 1 ? 'reading' : 'readings'}
        </span>
      )}
      {weak && check.phase !== 'verifying' && <span className="block text-amber-200">Weak signal — move to an open area or near a window.</span>}
    </span>
  );
}

/**
 * Office-desktop mode: whether the punch button is enabled and what the hero
 * card says, from the server's latest verification. The server re-checks
 * everything at the moment of the punch; network problems stay clickable
 * because the network may have changed since the last check.
 */
function desktopGateOf(net) {
  const d = net.data;
  if (!d) {
    if (net.status === 'error') return { blocked: false, helper: 'Could not check your office network right now. You can still try — the server verifies every punch.' };
    return { blocked: true, helper: 'Checking your registered desktop and office network…' };
  }
  if (d.ok) return { blocked: false, helper: <>Registered desktop verified · connected to the <b className="text-white">{d.network?.office_name}</b> office network</> };
  if (d.code === 'DEVICE_NOT_REGISTERED' && d.device?.can_register) return { blocked: true, helper: 'Register this office desktop to punch in and out.' };
  return { blocked: !NETWORK_CODES.includes(d.code), helper: d.message };
}

// ── Punch button ──────────────────────────────────────────────────────────
const PUNCH_STYLES = {
  in: { label: 'Punch In', sub: 'Tap to verify & punch', grad: 'from-emerald-400 via-emerald-500 to-emerald-600', ring: '#34d399', glow: 'shadow-[0_20px_50px_-12px_rgb(16_185_129/0.75)]', icon: Fingerprint },
  out: { label: 'Punch Out', sub: 'Tap to end your day', grad: 'from-rose-400 via-rose-500 to-rose-600', ring: '#fb7185', glow: 'shadow-[0_20px_50px_-12px_rgb(244_63_94/0.7)]', icon: Fingerprint },
  done: { label: 'Day complete', sub: 'See you tomorrow', grad: 'from-brand-400 via-brand-500 to-brand-600', ring: '#3fc3bf', glow: 'shadow-[0_20px_50px_-12px_rgb(43_176_174/0.7)]', icon: CheckCircle2 },
};

function PunchButton({ mode, loading, disabled, progress, onClick, statusText }) {
  const s = PUNCH_STYLES[mode];
  const Icon = s.icon;
  const r = 94;
  const circumference = 2 * Math.PI * r;
  const active = !disabled && !loading && mode !== 'done';
  return (
    <div className="relative mx-auto flex size-[216px] items-center justify-center sm:size-[236px]">
      <svg className="absolute inset-0 size-full -rotate-90" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r={r} fill="none" stroke="rgb(255 255 255 / 0.10)" strokeWidth="5" />
        <circle
          cx="100"
          cy="100"
          r={r}
          fill="none"
          stroke={s.ring}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${circumference * Math.min(1, Math.max(0, progress))} ${circumference}`}
          style={{ transition: 'stroke-dasharray 800ms ease' }}
        />
      </svg>
      {active && <span className="absolute size-[168px] animate-pulse-ring rounded-full sm:size-[184px]" style={{ background: s.ring }} />}
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || loading || mode === 'done'}
        className={`relative flex size-[168px] flex-col items-center justify-center rounded-full bg-linear-to-br ${s.grad} text-white ring-8 ring-white/10 transition duration-200 sm:size-[184px] ${s.glow} ${
          active ? 'hover:scale-[1.03] active:scale-95' : ''
        } disabled:cursor-not-allowed ${disabled && mode !== 'done' ? 'opacity-50 saturate-50' : ''}`}
      >
        {loading ? <Loader2 className="size-10 animate-spin" /> : <Icon className="size-11" strokeWidth={1.75} />}
        <span className="mt-2 font-display text-xl font-extrabold tracking-tight">{loading ? 'Verifying…' : s.label}</span>
        <span className="mt-0.5 text-[11px] font-medium text-white/85">{loading ? statusText || 'Checking your location' : s.sub}</span>
      </button>
    </div>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────
function HeroCard({ record, settings, loc, punching, check, permission, onPunch, lastResult, todayInfo, deviceGate, deviceVerified, desktop }) {
  const now = useNow(30000);
  const punchedIn = Boolean(record?.punch_in_at);
  const punchedOut = Boolean(record?.punch_out_at);
  const gpsBlocked = desktop ? desktop.blocked : loc.key === 'denied' || loc.key === 'unsupported' || Boolean(deviceGate);
  const mode = !punchedIn ? 'in' : !punchedOut ? 'out' : 'done';
  const shiftMinutes = Math.max(60, toMinutes(settings?.work_end_time) - toMinutes(settings?.work_start_time));
  const worked = liveWorkMinutes(record, now) ?? 0;

  const status = !punchedIn ? { label: 'Not punched in', tone: 'glass' } : !punchedOut ? { label: 'Working', tone: 'glass' } : { label: 'Completed', tone: 'glass' };

  let helper;
  if (punching && check) helper = <CheckStatus check={check} settings={settings} permission={permission} />;
  else if (mode === 'done') helper = <>Attendance for today is complete. Total working time: <b className="text-white">{formatDuration(record.work_minutes)}</b>.</>;
  else if (desktop) helper = punching ? 'Confirm with Windows Hello. The server then verifies your desktop and office network.' : desktop.helper;
  else if (deviceGate) helper = deviceGate;
  else if (gpsBlocked) helper = 'Turn on location access to punch.';
  else if (loc.key === 'ready') helper = <>You’re inside the office radius · <b className="text-white">{formatDistance(loc.distance)}</b> from office · ±{Math.round(loc.accuracy)} m</>;
  else if (loc.key === 'verified') helper = <>Location verified · <b className="text-white">{formatDistance(loc.distance)}</b> from office · ±{Math.round(loc.accuracy)} m</>;
  else if (loc.key === 'outside') helper = <>You’re <b className="text-white">{formatDistance(loc.distance)}</b> from the office. Attendance is allowed only within {settings?.radius_m} m.</>;
  else if (loc.key === 'low-accuracy') helper = <>GPS signal weak (±{Math.round(loc.accuracy)} m). Move to an open area or near a window.</>;
  else if (loc.key === 'improving') helper = <>Improving GPS accuracy… now ±{Math.round(loc.accuracy)} m. Hold on a few seconds.</>;
  else if (loc.key === 'requesting') helper = 'Requesting location permission… Tap “Allow” when your browser asks.';
  else if (loc.key === 'slow') helper = 'GPS signal weak — still searching. Move to an open area or near a window.';
  else if (loc.key === 'unavailable') helper = 'Location unavailable. Turn on Location / GPS on your phone, then try again.';
  else if (loc.key === 'approximate') helper = <>Your phone is sharing only an <b className="text-white">approximate location</b> (±{Math.round(loc.accuracy)} m). Turn on precise location — see steps below.</>;
  else if (loc.key === 'stale') helper = 'Your phone returned an old location. Tap Refresh to get a fresh one.';
  else if (loc.key === 'locating') helper = 'Detecting GPS…';
  else helper = 'Allow location access to punch.';

  return (
    <div className="bg-hero relative overflow-hidden rounded-[28px] p-5 text-white shadow-elevated sm:p-7">
      <div className="bg-grid pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)]" />
      <div className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-brand-500/25 blur-3xl" />

      <div className="relative flex items-start justify-between gap-3">
        <LiveClock />
        <Badge tone={status.tone} dot pulse={mode === 'out'} className="mt-0.5 shrink-0">{status.label}</Badge>
      </div>

      <div className="relative my-6 sm:my-8">
        <PunchButton
          mode={mode}
          loading={Boolean(punching)}
          disabled={gpsBlocked}
          progress={punchedIn ? worked / shiftMinutes : 0}
          onClick={() => onPunch(mode)}
          statusText={desktop ? 'Device & office network' : check ? CHECK_LABELS[checkStep(check, permission)] : null}
        />
      </div>

      <p className="relative mx-auto max-w-sm text-center text-[13px] leading-relaxed text-navy-200">{helper}</p>
      {deviceVerified && mode !== 'done' && (
        <p className="relative mt-2 flex items-center justify-center gap-1.5 text-[11px] font-medium text-brand-300">
          {desktop ? (
            <><Monitor className="size-3.5" /> Registered office desktop · Windows Hello confirmation required</>
          ) : (
            <><Fingerprint className="size-3.5" /> Registered device · fingerprint, face or PIN confirmation required</>
          )}
        </p>
      )}

      {todayInfo && (
        <div className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-white/[0.07] px-4 py-3 text-[13px] text-navy-100 ring-1 ring-white/10">
          <PartyPopper className="mt-0.5 size-4 shrink-0 text-brand-300" /> {todayInfo}
        </div>
      )}

      {lastResult && !lastResult.ok && (
        <div role="alert" className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-rose-500/15 px-4 py-3 text-[13px] text-rose-100 ring-1 ring-rose-300/30">
          {desktop ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-rose-300" /> : <MapPinOff className="mt-0.5 size-4 shrink-0 text-rose-300" />}
          <div>
            <p className="font-semibold text-white">Attendance not recorded</p>
            <p className="mt-0.5">{lastResult.message}</p>
          </div>
        </div>
      )}

      <div className="relative mt-6 grid grid-cols-3 gap-2 sm:gap-3">
        {[
          { label: 'Punch In', icon: LogIn, value: formatTime(record?.punch_in_at), note: record?.is_late ? 'Late' : null },
          { label: 'Punch Out', icon: LogOut, value: formatTime(record?.punch_out_at) },
          { label: 'Worked', icon: Timer, value: <LiveWorked record={record} /> },
        ].map((t) => (
          <div key={t.label} className="rounded-2xl bg-white/[0.07] px-3 py-3 ring-1 ring-white/10 sm:px-4">
            <p className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider whitespace-nowrap text-navy-200 uppercase">
              <t.icon className="hidden size-3.5 text-brand-300 sm:block" /> {t.label}
            </p>
            <p className="mt-1 truncate font-display text-[15px] font-bold text-white tabular-nums sm:text-lg">{t.value}</p>
            {t.note && <p className="text-[10px] font-semibold text-amber-300">{t.note}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

const BAND_TEXT = { green: 'text-emerald-600', amber: 'text-amber-600', red: 'text-rose-600', slate: 'text-slate-500' };

function LocationCard({ geo, settings, loc }) {
  const ui = LOCATION_UI[loc.key];
  const pos = geo.position;
  const blocked = ['denied', 'unsupported', 'unavailable', 'error'].includes(loc.key);
  const helpIssue = helpIssueFor(loc);
  const radius = settings?.radius_m ?? 300;

  return (
    <Card>
      <CardHeader
        title="Live location"
        subtitle={`${settings?.office_name ?? 'Office'} · ${radius} m radius`}
        icon={Navigation}
        actions={<Badge tone={ui.tone} dot pulse={ui.busy || loc.key === 'ready'}>{ui.label}</Badge>}
      />
      <div className="flex items-center gap-4 p-4 sm:gap-5 sm:p-5">
        <GeofenceRadar office={settings} position={pos} radius={settings?.radius_m ?? 100} maxAccuracy={settings?.max_accuracy_m ?? 50} size={112} compact />
        <div className="min-w-0 flex-1">
          {loc.distance != null ? (
            <>
              <p className="text-[10.5px] font-bold tracking-[0.08em] text-slate-400 uppercase">Distance from office</p>
              {loc.approximate ? (
                // A ±2 km reading cannot say whether someone is inside a 300 m zone: don't show a fake distance.
                <p className="mt-1 font-display text-[22px] leading-tight font-extrabold text-rose-600">Can’t measure</p>
              ) : (
                <p className={`mt-0.5 font-display text-[30px] leading-none font-extrabold tabular-nums ${loc.inside ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {formatDistance(loc.distance)}
                </p>
              )}
              <p className="mt-2 text-xs text-slate-500">
                <span className={`font-semibold ${BAND_TEXT[loc.band.tone] ?? 'text-slate-700'}`}>±{Math.round(loc.accuracy)} m · {loc.band.label}</span> accuracy
                <span className="mx-1.5 text-slate-300">•</span>
                <ReadingAge timestamp={pos?.timestamp} />
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Office radius <b className="font-semibold text-slate-700">{radius} m</b>
                {!geo.watching && (
                  <span className="text-slate-400"> · {loc.key === 'verified' ? 'verified at punch, tracking stopped' : 'tracking stopped'}</span>
                )}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="soft" size="xs" icon={RefreshCw} onClick={geo.start}>{geo.watching ? 'Refresh' : 'Check again'}</Button>
                <a
                  href={mapsUrl(pos.coords.latitude, pos.coords.longitude)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-navy-900"
                >
                  Map <ExternalLink className="size-3" />
                </a>
              </div>
            </>
          ) : loc.key === 'idle' ? (
            <>
              <p className="text-sm text-slate-600">We need your location to confirm you are within {radius} m of the office.</p>
              <Button size="sm" icon={LocateFixed} onClick={geo.start} className="mt-3">Turn on location</Button>
            </>
          ) : loc.key === 'requesting' || loc.key === 'locating' ? (
            <div role="status">
              <p className="flex items-center gap-2 text-sm font-medium text-slate-700">
                <Loader2 className="size-4 animate-spin text-brand-500" /> {ui.label}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {loc.key === 'requesting' ? 'Tap “Allow” when your browser asks for your location.' : 'Waiting for the first GPS fix from your phone.'}
              </p>
            </div>
          ) : loc.key === 'slow' ? (
            <div role="status">
              <p className="flex items-center gap-2 text-sm font-medium text-amber-700">
                <Loader2 className="size-4 animate-spin text-amber-500" /> Still searching for GPS…
              </p>
              <p className="mt-1 text-xs text-slate-500">This is taking longer than usual. Move to an open area or near a window.</p>
              <Button variant="soft" size="xs" icon={RefreshCw} onClick={geo.start} className="mt-3">Try again</Button>
            </div>
          ) : (
            <p className="text-sm font-medium text-rose-600">Location is not available.</p>
          )}
        </div>
      </div>
      {!blocked && helpIssue && (
        <div className="border-t border-slate-100 p-4 sm:p-5">
          <LocationHelp issue={helpIssue} />
        </div>
      )}
      {blocked && (
        <div className="space-y-3 border-t border-slate-100 p-4 sm:p-5">
          <Alert tone="error" icon={ShieldAlert}>
            {geo.error?.message || 'Location permission is blocked. Allow location for this site in your browser settings, then reload.'}
          </Alert>
          {helpIssue && <LocationHelp issue={helpIssue} />}
          {loc.key === 'denied' && (
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => window.location.reload()}>Reload page</Button>
          )}
          {(loc.key === 'unavailable' || loc.key === 'error') && (
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={geo.start}>Try again</Button>
          )}
        </div>
      )}
    </Card>
  );
}

function ShiftCard({ record, settings }) {
  const now = useNow(30000);
  const shiftMinutes = Math.max(60, toMinutes(settings.work_end_time) - toMinutes(settings.work_start_time));
  const worked = liveWorkMinutes(record, now) ?? 0;
  const pct = Math.min(100, Math.round((worked / shiftMinutes) * 100));
  const steps = [
    { label: 'Shift starts', value: formatClockTime(settings.work_start_time), note: `${settings.late_grace_minutes} min grace`, done: true, tone: 'slate' },
    { label: 'Punched in', value: record?.punch_in_at ? formatTime(record.punch_in_at) : 'Pending', note: record?.is_late ? 'Late' : record?.punch_in_at ? 'On time' : null, done: Boolean(record?.punch_in_at), tone: record?.is_late ? 'amber' : 'green' },
    { label: 'Punched out', value: record?.punch_out_at ? formatTime(record.punch_out_at) : 'Pending', done: Boolean(record?.punch_out_at), tone: 'green' },
    { label: 'Shift ends', value: formatClockTime(settings.work_end_time), done: false, tone: 'slate' },
  ];
  const dot = { green: 'bg-emerald-500 ring-emerald-100', amber: 'bg-amber-500 ring-amber-100', slate: 'bg-navy-900 ring-navy-100' };

  return (
    <Card>
      <CardHeader title="Today’s shift" subtitle={`${formatClockTime(settings.work_start_time)} – ${formatClockTime(settings.work_end_time)}`} icon={Clock3} tone="violet" />
      <div className="p-4 sm:p-5">
        <div className="mb-5">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-500">Shift progress</span>
            <span className="font-bold text-navy-950 tabular-nums">{pct}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-linear-to-r from-brand-400 to-brand-600 transition-all duration-700" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[5px] before:w-px before:bg-slate-200">
          {steps.map((s) => (
            <li key={s.label} className="relative flex items-center gap-3.5 pl-0">
              <span className={`relative z-[1] size-[11px] shrink-0 rounded-full ring-4 ${s.done ? dot[s.tone] : 'bg-white ring-slate-100 outline-2 outline-slate-300'}`} />
              <span className="flex-1 text-sm text-slate-600">{s.label}</span>
              {s.note && <span className={`text-[11px] font-semibold ${s.note === 'Late' ? 'text-amber-600' : 'text-slate-400'}`}>{s.note}</span>}
              <span className={`text-sm font-bold tabular-nums ${s.value === 'Pending' ? 'text-slate-400' : 'text-navy-950'}`}>{s.value}</span>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
export default function EmployeeDashboard() {
  const { employee } = useAuth();
  const { settings, holidays, todayKey, offsetMs } = useOffice();
  const toast = useToast();

  const today = todayKey();
  const monthKey = today.slice(0, 7);

  const [records, setRecords] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [punching, setPunching] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [confirmOut, setConfirmOut] = useState(false);
  const [check, setCheck] = useState(null); // live progress of a punch's location check
  const [verifiedPos, setVerifiedPos] = useState(null); // reading accepted by the server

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

  const reload = useCallback(() => {
    setStatus('loading');
    load()
      .then(() => setStatus('ready'))
      .catch((e) => {
        setError(e);
        setStatus('error');
      });
  }, [load]);

  useEffect(() => {
    reload();
  }, [reload]);

  const todayRecord = records.find((r) => r.attendance_date === today) ?? null;

  // Office-desktop employees punch with their registered desktop + the office
  // network (verified on the server). GPS is not used for them at all.
  const desktop = employee.attendance_mode === 'desktop';
  const net = useDesktopStatus({ enabled: desktop });

  // Live tracking runs while a punch is still due today and ends once the day is complete.
  const geo = useGeolocation({ autoStart: !desktop && status !== 'error' && !todayRecord?.punch_out_at });
  const loc = useLocationState(geo, settings, verifiedPos);

  // ── Registered-device verification ───────────────────────────────────
  const device = useDeviceStatus();
  const [registerOpen, setRegisterOpen] = useState(false);
  const preparedRef = useRef(null);
  const nextAction = !todayRecord?.punch_in_at ? 'in' : !todayRecord?.punch_out_at ? 'out' : null;
  const deviceActive = Boolean(device.active);

  // Fetch the device challenge in advance so a tap opens Face ID / fingerprint
  // straight away (iPhone Safari only allows it directly from a tap).
  useEffect(() => {
    preparedRef.current = null;
    if (!deviceActive || !nextAction) return undefined;
    let alive = true;
    const prepare = () => {
      if (document.visibilityState !== 'visible') return;
      fetchPunchOptions(nextAction)
        .then((p) => { if (alive) preparedRef.current = p; })
        .catch(() => { /* fetched again on tap */ });
    };
    prepare();
    const id = setInterval(prepare, 100000);
    document.addEventListener('visibilitychange', prepare);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', prepare);
    };
  }, [deviceActive, nextAction]);

  const deviceGate = device.enforced && !device.active
    ? device.blocked
      ? 'Your registered device is blocked. Contact your administrator.'
      : device.canRegister
        ? 'Register this device to punch in and out.'
        : 'Your device access was revoked. Ask your administrator to approve a replacement.'
    : null;

  const desktopGate = desktop ? desktopGateOf(net) : null;

  /** Office desktop: Windows Hello signature + server-side office-network check. No GPS. */
  const doDesktopPunch = async (action) => {
    setConfirmOut(false);
    setPunching(action);
    setLastResult(null);
    let refreshDevice = false;
    try {
      let prepared = preparedRef.current;
      preparedRef.current = null;
      if (!prepared || prepared.action !== action || Date.now() - prepared.fetchedAt > PREPARED_MAX_AGE_MS) {
        prepared = await fetchPunchOptions(action);
      }
      const data = await submitDesktopPunch(prepared);
      setLastResult(data);
      if (data?.ok) {
        const row = data.attendance;
        setRecords((list) => [row, ...list.filter((r) => r.id !== row.id && r.attendance_date !== row.attendance_date)]);
        const where = data.verified_office?.name ? ` · ${data.verified_office.name}` : '';
        toast.success(
          action === 'in'
            ? `Punched in at ${formatTime(row.punch_in_at)}${where}`
            : `Punched out at ${formatTime(row.punch_out_at)} · Worked ${formatDuration(row.work_minutes)}`,
          { title: data.message },
        );
      } else {
        toast.error(data?.message || 'Attendance could not be recorded.', { title: 'Punch rejected' });
        if (['ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN'].includes(data?.code)) load().catch(() => {});
        if (String(data?.code).startsWith('DEVICE_')) refreshDevice = true;
      }
    } catch (err) {
      const message = deviceErrorMessage(err);
      setLastResult({ ok: false, message });
      toast.error(message, { title: 'Could not punch' });
      if (err?.status === 403 || err?.status === 409) refreshDevice = true;
    } finally {
      setPunching(null);
      net.reload();
      if (refreshDevice) device.reload();
    }
  };

  const doPunch = async (action) => {
    if (desktop) return doDesktopPunch(action);
    setConfirmOut(false);
    setPunching(action);
    setLastResult(null);

    // 1) Device: fingerprint / face / PIN on the registered device → single-use token
    let deviceToken = null;
    if (device.available && (device.active || device.enforced)) {
      if (!device.active) {
        const message = device.blocked ? DEVICE_MESSAGES.DEVICE_NOT_ACTIVE : device.canRegister ? DEVICE_MESSAGES.DEVICE_NOT_REGISTERED : DEVICE_MESSAGES.APPROVAL_REQUIRED;
        setLastResult({ ok: false, message });
        toast.error(message, { title: 'Device verification required' });
        if (device.canRegister) setRegisterOpen(true);
        setPunching(null);
        return;
      }
      try {
        let prepared = preparedRef.current;
        preparedRef.current = null;
        if (!prepared || prepared.action !== action || Date.now() - prepared.fetchedAt > PREPARED_MAX_AGE_MS) {
          prepared = await fetchPunchOptions(action);
        }
        deviceToken = await verifyPunch(prepared);
      } catch (err) {
        const message = deviceErrorMessage(err);
        setLastResult({ ok: false, message });
        toast.error(message, { title: 'Device not verified' });
        fetchPunchOptions(action).then((p) => { preparedRef.current = p; }).catch(() => {});
        setPunching(null);
        if (err?.status === 403 || err?.status === 409) device.reload();
        return;
      }
    }

    // 2) Location: a brand-new set of high-accuracy readings for this punch (the
    //    live reading is not reused); the most reliable one is submitted. The
    //    server (record_punch) re-checks accuracy, age and the geofence itself.
    let verified = null;
    let clientError = null;
    let resultCode = null;
    let recorded = false;
    geo.stop(); // the punch's own acquisition takes over from live tracking
    setCheck({ phase: 'detecting', readingCount: 0, best: null });
    try {
      const maxAccuracy = settings?.max_accuracy_m ?? 50;
      const target = Math.min(PRECISE_M, maxAccuracy); // wait for a real GPS fix, not a Wi-Fi estimate
      verified = await geo.acquire({
        targetAccuracy: target,
        maxAccuracy,
        maxWaitMs: 30000,
        office: settings ? { latitude: settings.latitude, longitude: settings.longitude } : null,
        onProgress: setCheck,
      });
      const problem = readingProblem(verified, settings);
      if (problem) {
        resultCode = `CLIENT_${problem.code}`;
        setLastResult({ ok: false, code: problem.code, message: problem.message });
        toast.error(problem.message, { title: problem.title });
        return;
      }
      setCheck((c) => ({ ...c, phase: 'verifying' }));
      const pos = verified.position;
      const args = {
        p_action: action,
        p_latitude: pos.coords.latitude,
        p_longitude: pos.coords.longitude,
        p_accuracy: pos.coords.accuracy,
        // Device reading time, corrected to the server clock (handles wrong phone clocks).
        p_captured_at: new Date(pos.timestamp + offsetMs).toISOString(),
      };
      // Only send the token parameter once the device migration is installed.
      if (device.available) args.p_device_token = deviceToken;
      const { data, error: err } = await supabase.rpc('record_punch', args);
      if (err) throw err;
      resultCode = data?.code ?? null;
      setLastResult(data?.ok ? data : { ...data, message: punchFailureMessage(data, verified) });
      if (data?.ok) {
        recorded = true;
        setVerifiedPos(pos);
        const row = data.attendance;
        setRecords((list) => [row, ...list.filter((r) => r.id !== row.id && r.attendance_date !== row.attendance_date)]);
        toast.success(
          action === 'in'
            ? `Punched in at ${formatTime(row.punch_in_at)} · ${formatDistance(data.distance_m)} from office`
            : `Punched out at ${formatTime(row.punch_out_at)} · Worked ${formatDuration(row.work_minutes)}`,
          { title: data.message },
        );
      } else {
        toast.error(punchFailureMessage(data, verified), { title: 'Punch rejected' });
        if (['ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN'].includes(data?.code)) load().catch(() => {});
        if (String(data?.code).startsWith('DEVICE_')) device.reload();
      }
    } catch (err) {
      clientError = err;
      resultCode = `CLIENT_${String(err?.code ?? 'ERROR').toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`.slice(0, 40);
      const message = errorMessage(err);
      setLastResult({ ok: false, message });
      toast.error(message, { title: 'Could not punch' });
    } finally {
      setPunching(null);
      setCheck(null);
      // Live tracking resumes while a punch is still due (after Punch In, so the
      // location is ready for Punch Out; after a failed attempt, to watch the
      // signal improve). It stops for the day once Punch Out is recorded.
      if (clientError?.code !== 'PERMISSION_DENIED' && !(recorded && action === 'out')) geo.start();
      // Temporary admin GPS diagnostics (never affects the punch result).
      try {
        const permission = verified ? 'granted' : clientError?.code === 'PERMISSION_DENIED' ? 'denied' : geo.permission;
        logGpsDiagnostics(buildGpsDiagnostics({ action, verified, error: clientError, settings, permission, resultCode, offsetMs }));
      } catch {
        /* diagnostics must never affect punching */
      }
    }
  };

  const onPunch = (mode) => {
    if (mode === 'out') setConfirmOut(true);
    else if (mode === 'in') doPunch('in');
  };

  const monthDays = useMemo(
    () => buildMonthDays({ monthKey, todayKey: today, records: records.filter((r) => r.attendance_date.startsWith(monthKey)), settings, holidays, employee }),
    [monthKey, today, records, settings, holidays, employee],
  );
  const summary = useMemo(() => summarizeDays(monthDays), [monthDays]);
  const recent = useMemo(() => {
    const byDate = new Map(records.map((r) => [r.attendance_date, r]));
    const holidayMap = holidayMapOf(holidays);
    const joinKey = joinDateKey(employee);
    return Array.from({ length: 7 }, (_, i) => addDays(today, -i))
      .map((dateKey) => ({ dateKey, ...dayStatus({ dateKey, todayKey: today, record: byDate.get(dateKey), settings, holidayMap, joinKey }) }))
      .filter((d) => d.status !== 'not_joined');
  }, [records, holidays, employee, today, settings]);

  const todayStatus = monthDays.find((d) => d.dateKey === today);
  const todayInfo = todayStatus?.holidayName
    ? `Today is a holiday — ${todayStatus.holidayName}. You can still punch if you are working.`
    : todayStatus?.isWeeklyOff
      ? 'Today is your weekly off. You can still punch if you are working.'
      : null;

  const now = useNow(60000);

  if (status === 'loading' || !settings) return <PageLoader label="Loading your dashboard…" />;
  if (status === 'error') return <Card><ErrorState error={error} onRetry={reload} /></Card>;

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Greeting */}
      <div className="flex items-center gap-4">
        <Avatar name={employee.full_name} size="lg" className="hidden sm:flex" />
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-brand-600">{greetingFor(now)},</p>
          <h1 className="truncate text-[26px] leading-tight font-extrabold tracking-tight text-navy-950 sm:text-[30px]">{employee.full_name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-slate-500">
            <span className="rounded-lg bg-navy-900 px-2 py-0.5 font-mono text-[11px] font-bold tracking-wider text-white">{employee.employee_code}</span>
            {[employee.designation, employee.department].filter(Boolean).map((t, i) => (
              <span key={t} className="flex items-center gap-2">
                {i > 0 && <span className="size-1 rounded-full bg-slate-300" />}
                {t}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <HeroCard
            record={todayRecord}
            settings={settings}
            loc={loc}
            punching={punching}
            check={check}
            permission={geo.permission}
            onPunch={onPunch}
            lastResult={lastResult}
            todayInfo={todayInfo}
            deviceGate={deviceGate}
            deviceVerified={deviceActive}
            desktop={desktopGate}
          />
        </div>
        <div className="space-y-5 sm:space-y-6 lg:col-span-5">
          {desktop ? (
            <>
              <DesktopVerificationCard net={net} device={device} onRegister={() => setRegisterOpen(true)} />
              <ShiftCard record={todayRecord} settings={settings} />
            </>
          ) : (
            <>
              {!deviceActive && <DeviceStatusCard device={device} onRegister={() => setRegisterOpen(true)} />}
              <LocationCard geo={geo} settings={settings} loc={loc} />
              <ShiftCard record={todayRecord} settings={settings} />
              {deviceActive && <DeviceStatusCard device={device} onRegister={() => setRegisterOpen(true)} />}
            </>
          )}
        </div>
      </div>

      {/* Monthly summary */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-navy-950">This month</h2>
            <p className="text-xs text-slate-500">{monthLabel(monthKey)}</p>
          </div>
          <Link to="/history" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-600 hover:text-brand-700">
            Full history <ArrowRight className="size-4" />
          </Link>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <StatCard label="Present days" value={summary.present} hint={`of ${summary.workingDays} working days`} icon={CalendarCheck2} tone="green" />
          <StatCard label="Absent days" value={summary.absent} hint="Working days missed" icon={CalendarX2} tone="red" />
          <StatCard label="Late days" value={summary.late} hint={`After ${formatClockTime(settings.work_start_time)} + ${settings.late_grace_minutes}m`} icon={AlarmClock} tone="amber" />
          <StatCard label="Total hours" value={formatDuration(summary.totalMinutes)} hint={summary.avgMinutes != null ? `Avg ${formatDuration(summary.avgMinutes)} / day` : 'No completed days yet'} icon={Hourglass} tone="blue" />
        </div>
      </section>

      {/* Recent activity */}
      <Card>
        <CardHeader
          title="Recent activity"
          subtitle="Last 7 days"
          icon={CalendarCheck2}
          tone="emerald"
          actions={<Link to="/history" className="text-sm font-semibold text-brand-600 hover:text-brand-700">View all</Link>}
        />
        <div className="divide-y divide-slate-100">
          {recent.map((d) => (
            <DayRow key={d.dateKey} day={d} todayKey={today} live={d.status === 'working' ? <>Working · <LiveWorked record={d.record} /></> : undefined} />
          ))}
        </div>
      </Card>

      <p className="flex items-center justify-center gap-1.5 pb-2 text-center text-[11px] text-slate-400">
        <ShieldCheck className="size-3.5" />
        {desktop
          ? 'Your registered desktop, office network and time are verified on the server. Every attempt is logged.'
          : 'Location, accuracy and time are verified on the server. Every attempt is logged.'}
      </p>

      <RegisterDeviceModal
        open={registerOpen}
        replacement={Boolean(device.pendingGrant)}
        desktop={desktop}
        onClose={() => setRegisterOpen(false)}
        onRegistered={() => {
          setRegisterOpen(false);
          device.reload();
          net.reload();
        }}
      />

      <Modal
        open={confirmOut}
        onClose={() => setConfirmOut(false)}
        title="Punch out now?"
        description="You can punch out only once per day."
        icon={LogOut}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOut(false)}>Cancel</Button>
            <Button variant="danger" icon={LogOut} onClick={() => doPunch('out')}>Yes, punch out</Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
            <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Punched in</p>
            <p className="mt-1 font-display text-xl font-extrabold text-navy-950 tabular-nums">{formatTime(todayRecord?.punch_in_at)}</p>
          </div>
          <div className="rounded-2xl bg-brand-50 p-4 ring-1 ring-brand-100">
            <p className="text-[11px] font-semibold tracking-wide text-brand-700 uppercase">Worked so far</p>
            <p className="mt-1 font-display text-xl font-extrabold text-navy-950"><LiveWorked record={todayRecord} /></p>
          </div>
        </div>
        {!desktop && loc.key !== 'ready' && loc.key !== 'locating' && (
          <Alert tone="warning" icon={TriangleAlert} className="mt-4">
            Your location will be checked again. Make sure you are within {settings.radius_m} m of the office.
          </Alert>
        )}
      </Modal>
    </div>
  );
}
