import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowRight, Ban, CalendarCheck2, CalendarX2, Camera, CheckCircle2, ChevronDown, Clock3, ExternalLink, Fingerprint, Hourglass,
  Loader2, LocateFixed, LogIn, LogOut, MapPinOff, Navigation, PartyPopper, RefreshCw, ShieldAlert, ShieldCheck,
  Timer, TriangleAlert,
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
import { Avatar, StatCard } from '../../components/ui/Layout';
import { GeofenceRadar } from '../../components/attendance/GeofenceRadar';
import { LocationHelp } from '../../components/attendance/LocationHelp';
import { PhotoAttendanceModal } from '../../components/attendance/PhotoAttendanceModal';
import { PhotoRequestsCard } from '../../components/attendance/PhotoRequestsCard';
import { LateAllowanceCard } from '../../components/attendance/LateAllowanceCard';
import { NoticeCard } from '../../components/attendance/NoticeCard';
import { LateLimitBanner } from '../../components/attendance/LateLimitBanner';
import { DayRow } from '../../components/attendance/StatusBadges';
import { buildMonthDays, dayStatus, holidayMapOf, joinDateKey, liveWorkMinutes, summarizeDays } from '../../lib/attendance';
import {
  accuracyBand, approximateCause, approximateSeenRecently, classifyReading, distanceMeters, formatDistance, GeoError, isApproximate,
  mapsUrl, PRECISE_M, readingVerdict,
} from '../../lib/geo';
import { buildGpsDiagnostics, logGpsDiagnostics } from '../../lib/gpsDiagnostics';
import { detectPlatform, deviceDetails, loadDeviceDetails } from '../../lib/locationHelp';
import { errorMessage } from '../../lib/errors';
import {
  fallbackReasonForGeoError, fallbackReasonForReading, fallbackReasonForServer, GPS_FAILURE_MESSAGE, gpsEvidence, photoRequestState,
} from '../../lib/photoAttendance';
import {
  APPROVAL_REQUIRED_TITLE, decisionText, isLateCode, lateRequestState, takeUnseenDecisions,
} from '../../lib/latePunch';
import { lateLimitBanner, noticeList, noticeToast } from '../../lib/notices';
import {
  addDays, formatClockTime, formatDateKey, formatDuration, formatLongDate, formatTime, greetingFor, monthLabel, monthRange,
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
    return classifyReading({
      position: pos,
      settings,
      os: PLATFORM.os,
      watching: geo.watching,
      warmingUp: geo.warmingUp,
      verified: pos === verifiedPos,
      // A timeout / unavailable error after a reading: tracking is on but nothing new arrives.
      signalLost: Boolean(geo.error),
    });
  }, [geo.support, geo.permission, geo.position, geo.error, geo.watching, geo.warmingUp, settings, verifiedPos]);
}

/** Which "how to fix" card applies to the current location state. */
function helpIssueFor(loc) {
  const problem = ['denied', 'unavailable', 'unsupported', 'error', 'slow', 'approximate', 'low-accuracy'].includes(loc.key);
  if (problem && PLATFORM.inApp) return 'inapp';
  if (loc.key === 'approximate') return loc.approximateCause === 'network' ? 'network' : 'approximate';
  // No reading at all, but this phone recently sent only an approximate (±2000 m)
  // location: that is almost certainly the reason, not a weak signal.
  if (loc.key === 'slow' && loc.distance == null && approximateSeenRecently()) return 'approximate';
  return { stale: 'cached', 'low-accuracy': 'weak', slow: 'weak', denied: 'denied', unavailable: 'off' }[loc.key] ?? null;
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
    if (approximateCause(verified.chosen?.accuracy, PLATFORM.os) === 'network') {
      return {
        code, title: 'GPS not in use',
        message: `Your phone estimated its location from mobile towers / Wi-Fi only (±${acc} m), so attendance cannot be verified. Turn on Location and "Google Location Accuracy", move near a window — see “How to fix” under Live location — then try again.`,
      };
    }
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

// ── Punch button ──────────────────────────────────────────────────────────
const PUNCH_STYLES = {
  in: { label: 'Punch In', sub: 'Tap to verify & punch', grad: 'from-emerald-400 via-emerald-500 to-emerald-600', ring: '#34d399', glow: 'shadow-[0_20px_50px_-12px_rgb(16_185_129/0.75)]', icon: Fingerprint },
  out: { label: 'Punch Out', sub: 'Tap to end your day', grad: 'from-rose-400 via-rose-500 to-rose-600', ring: '#fb7185', glow: 'shadow-[0_20px_50px_-12px_rgb(244_63_94/0.7)]', icon: Fingerprint },
  done: { label: 'Day complete', sub: 'See you tomorrow', grad: 'from-brand-400 via-brand-500 to-brand-600', ring: '#3fc3bf', glow: 'shadow-[0_20px_50px_-12px_rgb(43_176_174/0.7)]', icon: CheckCircle2 },
  pending: { label: 'Awaiting approval', sub: 'Photo request sent', grad: 'from-amber-400 via-amber-500 to-amber-600', ring: '#fbbf24', glow: 'shadow-[0_20px_50px_-12px_rgb(245_158_11/0.7)]', icon: Hourglass },
  lateWait: { label: 'Awaiting approval', sub: 'Late punch-in request sent', grad: 'from-amber-400 via-amber-500 to-amber-600', ring: '#fbbf24', glow: 'shadow-[0_20px_50px_-12px_rgb(245_158_11/0.7)]', icon: Hourglass },
  blocked: { label: 'Not recorded', sub: 'Late request rejected', grad: 'from-slate-400 via-slate-500 to-slate-600', ring: '#94a3b8', glow: 'shadow-[0_20px_50px_-12px_rgb(100_116_139/0.6)]', icon: Ban },
};

function PunchButton({ mode, loading, disabled, progress, onClick, statusText }) {
  const s = PUNCH_STYLES[mode];
  const Icon = s.icon;
  const r = 94;
  const circumference = 2 * Math.PI * r;
  const finished = mode === 'done' || mode === 'pending' || mode === 'lateWait' || mode === 'blocked';
  const active = !disabled && !loading && !finished;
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
        disabled={disabled || loading || finished}
        className={`relative flex size-[168px] flex-col items-center justify-center rounded-full bg-linear-to-br ${s.grad} text-white ring-8 ring-white/10 transition duration-200 sm:size-[184px] ${s.glow} ${
          active ? 'hover:scale-[1.03] active:scale-95' : ''
        } disabled:cursor-not-allowed ${disabled && !finished ? 'opacity-50 saturate-50' : ''}`}
      >
        {loading ? <Loader2 className="size-10 animate-spin" /> : <Icon className="size-11" strokeWidth={1.75} />}
        <span className="mt-2 font-display text-xl font-extrabold tracking-tight">{loading ? 'Verifying…' : s.label}</span>
        <span className="mt-0.5 text-[11px] font-medium text-white/85">{loading ? statusText || 'Checking your location' : s.sub}</span>
      </button>
    </div>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────
function HeroCard({ record, settings, loc, punching, check, permission, onPunch, lastResult, todayInfo, photo, onPhoto, late }) {
  const now = useNow(30000);
  const punchedIn = Boolean(record?.punch_in_at);
  const punchedOut = Boolean(record?.punch_out_at);
  const gpsBlocked = loc.key === 'denied' || loc.key === 'unsupported';
  // A pending photo request counts as "sent": the next step waits for the administrator.
  // A late punch-in beyond the monthly allowance waits for the administrator the same way.
  const mode = photo.awaitingOut ? 'pending'
    : late.punchOutSaved ? 'lateWait'
      : late.rejectedToday ? 'blocked'
        : !punchedIn && !photo.awaitingIn && !late.awaitingIn ? 'in' : !punchedOut ? 'out' : 'done';
  const shiftMinutes = Math.max(60, toMinutes(settings?.work_end_time) - toMinutes(settings?.work_start_time));
  const worked = liveWorkMinutes(record, now) ?? 0;

  const status = photo.awaitingOut || photo.awaitingIn || late.awaitingIn
    ? { label: 'Approval pending', tone: 'glass' }
    : late.rejectedToday ? { label: 'Not recorded', tone: 'glass' }
    : !punchedIn ? { label: 'Not punched in', tone: 'glass' } : !punchedOut ? { label: 'Working', tone: 'glass' } : { label: 'Completed', tone: 'glass' };

  let helper;
  if (punching && check) helper = <CheckStatus check={check} settings={settings} permission={permission} />;
  else if (mode === 'done') helper = <>Attendance for today is complete. Total working time: <b className="text-white">{formatDuration(record.work_minutes)}</b>.</>;
  else if (mode === 'pending') helper = 'Your Punch Out photo request was sent. The administrator will review it.';
  else if (mode === 'lateWait') helper = 'Your late punch-in and your Punch Out are waiting for administrator approval. Attendance is recorded only after approval.';
  else if (mode === 'blocked') helper = <>Your late punch-in request for today was <b className="text-white">rejected</b>{late.rejectedToday.decided_by_name ? ` by ${late.rejectedToday.decided_by_name}` : ''}. No attendance is recorded for today.{late.rejectedToday.decision_reason ? ` Reason: ${late.rejectedToday.decision_reason}` : ''}</>;
  else if (late.awaitingIn) helper = <>Your late punch-in request is <b className="text-white">waiting for administrator approval</b>. Attendance is recorded only after approval. When you leave, tap Punch Out — it is saved with the request.</>;
  else if (photo.awaitingIn) helper = <>Your Punch In photo request is <b className="text-white">waiting for administrator approval</b>. When you leave, tap Punch Out — it is sent as a photo request too.</>;
  else if (gpsBlocked) helper = 'Location access is off. Turn it on to punch with GPS — or tap the button to send a live photo for administrator approval.';
  else if (loc.key === 'ready') helper = <>You’re inside the office radius · <b className="text-white">{formatDistance(loc.distance)}</b> from office · ±{Math.round(loc.accuracy)} m</>;
  else if (loc.key === 'verified') helper = <>Location verified · <b className="text-white">{formatDistance(loc.distance)}</b> from office · ±{Math.round(loc.accuracy)} m</>;
  else if (loc.key === 'outside') helper = <>You’re <b className="text-white">{formatDistance(loc.distance)}</b> from the office. Attendance is allowed only within {settings?.radius_m} m.</>;
  else if (loc.key === 'low-accuracy') helper = <>GPS signal weak (±{Math.round(loc.accuracy)} m). Move to an open area or near a window.</>;
  else if (loc.key === 'improving') helper = <>Improving GPS accuracy… now ±{Math.round(loc.accuracy)} m. Hold on a few seconds.</>;
  else if (loc.key === 'requesting') helper = 'Requesting location permission… Tap “Allow” when your browser asks.';
  else if (loc.key === 'slow') helper = 'GPS signal weak — still searching. Move to an open area or near a window.';
  else if (loc.key === 'unavailable') helper = 'Location unavailable. Turn on Location / GPS on your phone, then try again.';
  else if (loc.key === 'approximate' && loc.approximateCause === 'network') helper = <>Your phone is <b className="text-white">not using GPS</b> right now (±{Math.round(loc.accuracy)} m). See the steps under Live location.</>;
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
          disabled={false}
          progress={punchedIn ? worked / shiftMinutes : 0}
          onClick={() => onPunch(mode)}
          statusText={check ? CHECK_LABELS[checkStep(check, permission)] : null}
        />
      </div>

      <p className="relative mx-auto max-w-sm text-center text-[13px] leading-relaxed text-navy-200">{helper}</p>

      {todayInfo && (
        <div className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-white/[0.07] px-4 py-3 text-[13px] text-navy-100 ring-1 ring-white/10">
          <PartyPopper className="mt-0.5 size-4 shrink-0 text-brand-300" /> {todayInfo}
        </div>
      )}

      {lastResult && !lastResult.ok && lastResult.photo && (
        <div role="alert" className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-amber-400/15 px-4 py-3 text-[13px] text-amber-50 ring-1 ring-amber-300/30">
          <Camera className="mt-0.5 size-4 shrink-0 text-amber-300" />
          <div>
            <p className="font-semibold text-white">{GPS_FAILURE_MESSAGE}</p>
            <p className="mt-0.5">{lastResult.message}</p>
            <Button size="sm" variant="accent" icon={Camera} className="mt-3" onClick={onPhoto}>Take live photo</Button>
          </div>
        </div>
      )}

      {lastResult?.ok && lastResult.late?.warning && (
        <div role="status" className={`relative mt-4 flex items-start gap-2.5 rounded-2xl px-4 py-3 text-[13px] ring-1 ${lastResult.late.used >= lastResult.late.allowance ? 'bg-rose-500/15 text-rose-50 ring-rose-300/30' : 'bg-amber-400/15 text-amber-50 ring-amber-300/30'}`}>
          <AlarmClock className={`mt-0.5 size-4 shrink-0 ${lastResult.late.used >= lastResult.late.allowance ? 'text-rose-300' : 'text-amber-300'}`} />
          <div>
            <p className="font-semibold text-white">Late punch-in · {Math.min(lastResult.late.used, lastResult.late.allowance)} of {lastResult.late.allowance} late days used this month</p>
            <p className="mt-0.5">{lastResult.late.warning}</p>
          </div>
        </div>
      )}

      {lastResult && ['LATE_APPROVAL_REQUIRED', 'LATE_APPROVAL_PENDING', 'LATE_PUNCH_OUT_SAVED'].includes(lastResult.code) && (
        <div role="alert" className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-amber-400/15 px-4 py-3 text-[13px] text-amber-50 ring-1 ring-amber-300/30">
          <Hourglass className="mt-0.5 size-4 shrink-0 text-amber-300" />
          <div>
            <p className="font-semibold text-white">
              {lastResult.code === 'LATE_APPROVAL_REQUIRED' ? APPROVAL_REQUIRED_TITLE : lastResult.code === 'LATE_PUNCH_OUT_SAVED' ? 'Punch Out saved' : 'Waiting for approval'}
            </p>
            {String(lastResult.message ?? '').split(/\n\n+/).filter((p) => p && p !== APPROVAL_REQUIRED_TITLE).map((p) => (
              <p key={p} className="mt-1">{p}</p>
            ))}
          </div>
        </div>
      )}

      {lastResult && !lastResult.ok && !lastResult.photo && !['LATE_APPROVAL_REQUIRED', 'LATE_APPROVAL_PENDING', 'LATE_PUNCH_OUT_SAVED'].includes(lastResult.code) && (
        <div role="alert" className="relative mt-4 flex items-start gap-2.5 rounded-2xl bg-rose-500/15 px-4 py-3 text-[13px] text-rose-100 ring-1 ring-rose-300/30">
          <MapPinOff className="mt-0.5 size-4 shrink-0 text-rose-300" />
          <div>
            <p className="font-semibold text-white">Attendance not recorded</p>
            <p className="mt-0.5">{lastResult.message}</p>
          </div>
        </div>
      )}

      <div className="relative mt-6 grid grid-cols-3 gap-2 sm:gap-3">
        {[
          { label: 'Punch In', icon: LogIn, value: formatTime(record?.punch_in_at ?? photo.pendingIn?.requested_at ?? late.pending?.requested_at), note: photo.awaitingIn || late.awaitingIn ? 'Awaiting approval' : late.rejectedToday ? 'Rejected' : record?.is_late ? 'Late' : null },
          { label: 'Punch Out', icon: LogOut, value: formatTime(record?.punch_out_at ?? (photo.awaitingOut ? photo.pendingOut.requested_at : late.pending?.punch_out_at ?? null)), note: photo.awaitingOut || late.punchOutSaved ? 'Awaiting approval' : null },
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
                <Button variant="soft" size="xs" icon={RefreshCw} onClick={() => geo.start()}>{geo.watching ? 'Refresh' : 'Check again'}</Button>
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
              <Button size="sm" icon={LocateFixed} onClick={() => geo.start()} className="mt-3">Turn on location</Button>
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
              <Button variant="soft" size="xs" icon={RefreshCw} onClick={() => geo.start()} className="mt-3">Try again</Button>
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
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => geo.start()}>Try again</Button>
          )}
        </div>
      )}
      <LocationDetails geo={geo} settings={settings} loc={loc} />
    </Card>
  );
}

// ── Location details (diagnostics) ────────────────────────────────────────
const STATUS_TEXT = {
  ready: 'Reliable', outside: 'Reliable', verified: 'Verified at your last punch',
  improving: 'Improving — waiting for a GPS fix', 'low-accuracy': 'Weak GPS signal', slow: 'No new reading — GPS signal lost',
  approximate: 'Approximate only — not precise', stale: 'Old (cached) reading',
  locating: 'Detecting…', requesting: 'Waiting for permission', idle: 'Location off', denied: 'Permission denied',
  unavailable: 'Location unavailable', unsupported: 'Not supported in this browser', error: 'Location error',
};
const PERMISSION_TEXT = {
  granted: 'Allowed', prompt: 'Not decided yet (the browser will ask)', denied: 'Blocked',
  unknown: 'Unknown (this browser does not report it)',
};
const APPROX_TEXT = {
  permission: (acc, app) => `${app} received only an approximate position (±${acc} m) from the phone. The real location can be anywhere in an area about ${Math.max(1, Math.round((acc * 2) / 1000))} km wide, so the distance to the office cannot be measured and attendance cannot be verified. A website cannot switch the phone to precise location: it has to be turned on in the phone settings (steps above).`,
  network: (acc) => `This position (±${acc} m) was estimated from mobile towers / Wi-Fi without GPS, so the distance to the office cannot be measured.`,
  computer: (acc) => `Computers usually know only a Wi-Fi / IP based position (±${acc} m). Punch from your phone with Location on.`,
};
const clockIST = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function attendanceVerdict(loc, settings, hasReading) {
  if (loc.key === 'verified') return 'Yes — accepted at your last punch';
  if (loc.acceptable) return 'Yes — the server checks again when you punch';
  if (!hasReading) return 'No — no location reading yet';
  if (loc.approximate || !loc.accurate) return `No — accuracy ±${Math.round(loc.accuracy)} m; ±${settings.max_accuracy_m} m or better is needed`;
  if (loc.key === 'outside') return `No — outside the ${settings.radius_m} m office zone`;
  if (loc.key === 'stale') return 'No — the reading is old';
  if (loc.key === 'slow') return 'No — no new reading from the phone';
  return 'Not yet — waiting for a precise GPS fix';
}

/** Raw values of the live reading, so the employee (or whoever helps them) sees exactly what the phone reports. */
function LocationDetails({ geo, settings, loc }) {
  const [device, setDevice] = useState(deviceDetails);
  useEffect(() => {
    if (!device) loadDeviceDetails().then((d) => { if (d) setDevice(d); });
  }, [device]);
  const platform = detectPlatform(undefined, device);
  const pos = geo.position;
  const hasReading = Boolean(pos && loc.distance != null);
  const reliable = hasReading && loc.accurate && !loc.approximate;
  const ageS = hasReading ? Math.max(0, Math.round(((pos.receivedAt ?? pos.timestamp) - pos.timestamp) / 1000)) : null;
  const rows = [
    ['Location status', STATUS_TEXT[loc.key] ?? '—'],
    ['Geofence status', !hasReading ? '—' : reliable ? (loc.inside ? 'Inside office zone' : 'Outside office zone') : 'Unknown — accuracy too low'],
    ['OK for attendance', attendanceVerdict(loc, settings, hasReading)],
    ['GPS accuracy', hasReading ? `±${Math.round(loc.accuracy)} m (${loc.band.label})` : '—'],
    ['Distance from office', !hasReading ? '—' : loc.approximate ? 'Can’t measure — accuracy too low' : formatDistance(loc.distance)],
    ['Latitude', hasReading ? pos.coords.latitude.toFixed(6) : '—'],
    ['Longitude', hasReading ? pos.coords.longitude.toFixed(6) : '—'],
    ['Location time', hasReading ? <>{clockIST(pos.timestamp)} · <ReadingAge timestamp={pos.timestamp} /></> : '—'],
    ['Age when received', hasReading ? `${ageS} s${loc.stale ? ' (cached, not a fresh fix)' : ''}` : '—'],
    ['Location permission', PERMISSION_TEXT[geo.permission] ?? geo.permission],
    ['Browser', platform.label],
    ['Device', [platform.osLabel, platform.model].filter(Boolean).join(' · ')],
    ['Internet', typeof navigator !== 'undefined' && navigator.onLine === false ? 'Offline — punching needs internet' : 'Online'],
  ];
  const approxText = hasReading && loc.approximate ? APPROX_TEXT[loc.approximateCause]?.(Math.round(loc.accuracy), platform.browserName) : null;

  return (
    <details className="group border-t border-slate-100">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-500 transition hover:text-navy-900 sm:px-5 [&::-webkit-details-marker]:hidden">
        Location details
        <ChevronDown className="size-4 transition group-open:rotate-180" />
      </summary>
      <div className="px-4 pb-4 sm:px-5">
        <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
          {rows.flatMap(([k, v]) => [
            <dt key={`${k}-k`} className="text-slate-400">{k}</dt>,
            <dd key={`${k}-v`} className="font-medium break-words text-slate-700 tabular-nums">{v}</dd>,
          ])}
        </dl>
        {approxText && (
          <p className="mt-3 rounded-xl bg-rose-50 p-3 text-xs leading-relaxed text-rose-900 ring-1 ring-rose-200/80">{approxText}</p>
        )}
        <p className="mt-3 text-[11px] text-slate-400">The server checks location, accuracy and time again on every punch.</p>
      </div>
    </details>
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
  const [requests, setRequests] = useState([]); // photo attendance requests (GPS-failed fallback)
  const [photoFlow, setPhotoFlow] = useState(null); // open camera: { action, reason, detail, evidence, key }
  const [lateSummary, setLateSummary] = useState(null); // monthly late punch-in allowance (server)
  const [notices, setNotices] = useState([]); // important notices (server), shown until acknowledged
  const [ackNotice, setAckNotice] = useState(null); // id of the notice being acknowledged
  const deliveredNotices = useRef(new Set()); // notices already announced in this session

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

  // Photo attendance requests of the last 30 days. Optional: the dashboard
  // keeps working without them (e.g. if the database update is not installed).
  const loadRequests = useCallback(async () => {
    const { data, error: err } = await supabase
      .from('attendance_requests')
      .select('id, action, attendance_date, requested_at, status, failure_reason, decided_by_name, decided_at, decision_reason')
      .eq('employee_id', employee.id)
      .gte('attendance_date', addDays(today, -30))
      .order('requested_at', { ascending: false })
      .limit(20);
    if (!err) setRequests(data ?? []);
  }, [employee.id, today]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  // Live: the administrator's decision (and the punch an approval adds) shows up without a reload.
  useEffect(() => {
    const channel = supabase
      .channel(`photo-requests-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_requests', filter: `employee_id=eq.${employee.id}` }, (payload) => {
        loadRequests();
        if (payload.new?.status === 'approved') load().catch(() => {});
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [employee.id, loadRequests, load]);

  // Monthly late punch-in allowance + late punch-in requests (server-side rule).
  // Optional like the photo requests: the dashboard works without it. A decision
  // (approved / rejected) is shown once per device, also when it was made offline.
  const loadLate = useCallback(async () => {
    const { data, error: err } = await supabase.rpc('my_late_punch_summary');
    if (err || !data) return;
    setLateSummary(data);
    for (const r of takeUnseenDecisions(employee.id, data.requests).slice(0, 3)) {
      const n = decisionText(r, formatDateKey, formatTime);
      toast[n.tone](n.message, { title: n.title, duration: 12000 });
    }
  }, [employee.id, toast]);

  useEffect(() => {
    loadLate();
  }, [loadLate]);

  useEffect(() => {
    const channel = supabase
      .channel(`late-requests-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'late_punch_requests', filter: `employee_id=eq.${employee.id}` }, (payload) => {
        loadLate();
        if (payload.new?.status === 'approved') load().catch(() => {});
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [employee.id, loadLate, load]);

  // Fallback while a request is pending: check again every minute and when the app comes back.
  const hasPending = requests.some((r) => r.status === 'pending') || (lateSummary?.pending ?? 0) > 0;
  useEffect(() => {
    if (!hasPending) return undefined;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      loadRequests();
      loadLate();
      load().catch(() => {});
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [hasPending, loadRequests, loadLate, load]);

  // Important notices (e.g. all late punch-in allowances of the month used),
  // shown at the top until the employee taps "I understand". The first time a
  // notice appears, a toast is shown and the server records the delivery.
  // Optional like the late summary: nothing is shown without the database update.
  const loadNotices = useCallback(async () => {
    const { data, error: err } = await supabase.rpc('my_notices');
    if (!err) setNotices(noticeList(data));
  }, []);

  useEffect(() => {
    loadNotices();
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadNotices();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadNotices]);

  const onNoticeSeen = useCallback((notice) => {
    if (deliveredNotices.current.has(notice.id)) return;
    deliveredNotices.current.add(notice.id);
    const t = noticeToast(notice);
    toast.warning(t.message, { title: t.title, duration: 12000 });
    // If this fails, the delivery is recorded the next time the app opens.
    supabase.rpc('mark_my_notice_seen', { p_notice_id: notice.id }).then(({ data, error: err }) => {
      if (err || !data?.seen_at) return;
      setNotices((list) => list.map((n) => (n.id === notice.id ? { ...n, seen_at: data.seen_at } : n)));
    });
  }, [toast]);

  const acknowledgeNotice = useCallback(async (notice) => {
    setAckNotice(notice.id);
    const { error: err } = await supabase.rpc('acknowledge_my_notice', { p_notice_id: notice.id });
    setAckNotice(null);
    if (err) {
      toast.error(errorMessage(err), { title: 'Could not save' });
      return;
    }
    setNotices((list) => list.filter((n) => n.id !== notice.id));
  }, [toast]);

  const todayRecord = records.find((r) => r.attendance_date === today) ?? null;
  const photo = photoRequestState(todayRecord, requests, today);
  const late = lateRequestState(todayRecord, lateSummary, today);
  const lateBanner = lateLimitBanner(lateSummary, notices); // after the notice card: stays all month at 3/3

  // Live tracking runs while a punch is still due today and ends once the day is complete.
  const geo = useGeolocation({
    autoStart: status !== 'error' && !todayRecord?.punch_out_at && !photo.awaitingOut && !late.punchOutSaved && !late.rejectedToday,
  });
  const loc = useLocationState(geo, settings, verifiedPos);

  /**
   * GPS verification failed: open the front camera for a photo attendance
   * request (sent as PENDING; recorded only if an administrator approves).
   * Not used when the location was verified but is outside the office.
   */
  const openPhotoFallback = (action, reason, detail, evidence) => {
    const flow = { action, reason, detail, evidence, key: Date.now() };
    setPhotoFlow(flow);
    if (reason !== 'PUNCH_IN_PENDING') setLastResult({ ok: false, photo: flow, message: detail });
  };

  const onPhotoSubmitted = (request, message) => {
    setPhotoFlow(null);
    setLastResult(null);
    if (request) setRequests((list) => [request, ...list.filter((r) => r.id !== request.id)]);
    loadRequests();
    toast.success(message || 'Your request was sent for approval.', { title: 'Sent for approval' });
  };

  const doPunch = async (action) => {
    setConfirmOut(false);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const message = 'No internet connection. Turn on mobile data or Wi-Fi and try again — attendance is verified on the server.';
      setLastResult({ ok: false, message });
      toast.error(message, { title: 'You are offline' });
      return;
    }
    if (action === 'out' && !todayRecord?.punch_in_at && photo.awaitingIn) {
      // Punch In is still waiting for approval, so record_punch has nothing to close:
      // Punch Out goes to the administrator as a photo request as well.
      openPhotoFallback('out', 'PUNCH_IN_PENDING', 'Punch In photo request still waiting for approval.', gpsEvidence({ position: geo.position }));
      return;
    }
    setPunching(action);
    setLastResult(null);

    // Location: a brand-new set of high-accuracy readings for this punch (the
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
        // Accuracy / freshness not good enough: no GPS retry loop, the live photo is offered instead.
        resultCode = `CLIENT_${problem.code}`;
        openPhotoFallback(action, fallbackReasonForReading(problem.code) ?? 'NO_LOCATION', problem.message, gpsEvidence({ verified }));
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
          { title: action === 'in' && data.late ? 'Punch In recorded (late)' : data.message },
        );
        if (data.late?.warning) {
          const final = data.late.used >= data.late.allowance;
          toast[final ? 'error' : 'warning'](data.late.warning, {
            title: `Late punch-in · ${Math.min(data.late.used, data.late.allowance)}/${data.late.allowance} used this month`,
            duration: 15000,
          });
        }
        if (action === 'in') loadLate();
      } else if (isLateCode(data?.code)) {
        // Late control (server): the 4th+ late date of the month waits for the administrator.
        recorded = data.code === 'LATE_PUNCH_OUT_SAVED';
        if (recorded) setVerifiedPos(pos);
        loadLate();
        if (data.code === 'LATE_APPROVAL_REQUIRED') {
          toast.warning(String(data.message).split(/\n\n+/).slice(1).join(' '), { title: APPROVAL_REQUIRED_TITLE, duration: 15000 });
        } else if (data.code === 'LATE_APPROVAL_PENDING') {
          toast.warning(data.message, { title: 'Waiting for approval' });
        } else if (data.code === 'LATE_PUNCH_OUT_SAVED') {
          toast.success(data.message, { title: 'Punch Out saved' });
        } else {
          toast.error(data.message, { title: 'Attendance not recorded' });
        }
      } else {
        // The server could not complete the geofence check (accuracy / age / invalid reading):
        // photo fallback. OUTSIDE_RADIUS and the other refusals stay as they are.
        const fallback = fallbackReasonForServer(data?.code);
        if (fallback) openPhotoFallback(action, fallback, punchFailureMessage(data, verified), gpsEvidence({ verified }));
        else toast.error(punchFailureMessage(data, verified), { title: 'Punch rejected' });
        if (['ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN'].includes(data?.code)) load().catch(() => {});
      }
    } catch (err) {
      clientError = err;
      resultCode = `CLIENT_${String(err?.code ?? 'ERROR').toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`.slice(0, 40);
      // No location at all (denied, off, no signal, unsupported): photo fallback.
      // Network / server errors are not GPS failures and are shown as before.
      const fallback = err instanceof GeoError ? fallbackReasonForGeoError(err.code) : null;
      if (fallback) {
        openPhotoFallback(action, fallback, errorMessage(err), gpsEvidence({ error: err, position: geo.position }));
      } else {
        const message = errorMessage(err);
        setLastResult({ ok: false, message });
        toast.error(message, { title: 'Could not punch' });
      }
    } finally {
      setPunching(null);
      setCheck(null);
      // Live tracking resumes while a punch is still due (after Punch In, so the
      // location is ready for Punch Out; after a failed attempt, to watch the
      // signal improve). It stops for the day once Punch Out is recorded.
      if (clientError?.code !== 'PERMISSION_DENIED' && !(recorded && action === 'out')) geo.start({ keepPosition: true });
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

      {notices.map((n) => (
        <NoticeCard key={n.id} notice={n} onSeen={onNoticeSeen} onAcknowledge={acknowledgeNotice} busy={ackNotice === n.id} />
      ))}
      {lateBanner && <LateLimitBanner banner={lateBanner} />}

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
            photo={photo}
            onPhoto={() => lastResult?.photo && setPhotoFlow({ ...lastResult.photo, key: Date.now() })}
            late={late}
          />
        </div>
        <div className="space-y-5 sm:space-y-6 lg:col-span-5">
          <LocationCard geo={geo} settings={settings} loc={loc} />
          <ShiftCard record={todayRecord} settings={settings} />
          <LateAllowanceCard current={lateSummary} />
          <PhotoRequestsCard requests={requests} />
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
        <ShieldCheck className="size-3.5" /> Location, accuracy and time are verified on the server. Every attempt is logged.
      </p>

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
            <p className="mt-1 font-display text-xl font-extrabold text-navy-950 tabular-nums">{formatTime(todayRecord?.punch_in_at ?? photo.pendingIn?.requested_at ?? late.pending?.requested_at)}</p>
            {(photo.awaitingIn || late.awaitingIn) && <p className="text-[11px] font-semibold text-amber-600">Awaiting approval</p>}
          </div>
          <div className="rounded-2xl bg-brand-50 p-4 ring-1 ring-brand-100">
            <p className="text-[11px] font-semibold tracking-wide text-brand-700 uppercase">Worked so far</p>
            <p className="mt-1 font-display text-xl font-extrabold text-navy-950"><LiveWorked record={todayRecord} /></p>
          </div>
        </div>
        {photo.awaitingIn ? (
          <Alert tone="warning" icon={Camera} className="mt-4">
            Your Punch In is still waiting for administrator approval, so Punch Out is sent as a live photo request too.
          </Alert>
        ) : late.awaitingIn ? (
          <Alert tone="warning" icon={Hourglass} className="mt-4">
            Your late punch-in is still waiting for administrator approval. Your Punch Out is checked by GPS as usual and saved with the request.
          </Alert>
        ) : loc.key !== 'ready' && loc.key !== 'locating' && (
          <Alert tone="warning" icon={TriangleAlert} className="mt-4">
            Your location will be checked again. Make sure you are within {settings.radius_m} m of the office.
          </Alert>
        )}
      </Modal>

      {photoFlow && (
        <PhotoAttendanceModal
          key={photoFlow.key}
          flow={photoFlow}
          offsetMs={offsetMs}
          onClose={() => setPhotoFlow(null)}
          onSubmitted={onPhotoSubmitted}
          onStale={() => {
            loadRequests();
            load().catch(() => {});
          }}
        />
      )}
    </div>
  );
}
