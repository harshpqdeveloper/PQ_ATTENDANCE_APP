import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, CheckCircle2, ExternalLink, ImageOff, Loader2, ShieldAlert, XCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../context/ToastContext';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { SearchInput, Textarea } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader } from '../../components/ui/Feedback';
import { Avatar, PageHeader, SegmentedControl } from '../../components/ui/Layout';
import { errorMessage } from '../../lib/errors';
import { formatDistance, mapsUrl } from '../../lib/geo';
import { detectPlatform } from '../../lib/locationHelp';
import { actionLabel, failureReasonLabel, gpsCheck, requestStatus } from '../../lib/photoAttendance';
import { formatLateBy, LATE_ALLOWANCE } from '../../lib/latePunch';
import { formatDateKey, formatDateTime, formatTime } from '../../lib/time';

// ── Photos: fetched one by one through get_attendance_request_photo (admin or owner only) ──
const photoCache = new Map(); // request id → Promise<data URL | null>

function fetchPhoto(id) {
  if (!photoCache.has(id)) {
    const p = supabase.rpc('get_attendance_request_photo', { p_request_id: id }).then(({ data, error }) => {
      if (error) throw error;
      return data ? `data:image/jpeg;base64,${data}` : null;
    });
    p.catch(() => photoCache.delete(id)); // retry next time
    photoCache.set(id, p);
  }
  return photoCache.get(id);
}

/** The request photo, loaded when it scrolls into view (or at once when `eager`). */
function RequestPhoto({ id, eager = false, className = '' }) {
  const ref = useRef(null);
  const [visible, setVisible] = useState(eager);
  const [state, setState] = useState({ status: 'idle', src: null });

  useEffect(() => {
    if (visible || !ref.current) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setVisible(true);
        io.disconnect();
      }
    }, { rootMargin: '300px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return undefined;
    let active = true;
    setState({ status: 'loading', src: null });
    fetchPhoto(id)
      .then((src) => active && setState({ status: src ? 'ready' : 'missing', src }))
      .catch(() => active && setState({ status: 'error', src: null }));
    return () => {
      active = false;
    };
  }, [id, visible]);

  return (
    <div ref={ref} className={`relative overflow-hidden bg-navy-950 ${className}`}>
      {state.status === 'ready' ? (
        <img src={state.src} alt="Live photo sent with the request" className="size-full object-contain" />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1.5 p-2 text-center text-[11px] text-navy-200">
          {state.status === 'error' || state.status === 'missing' ? <><ImageOff className="size-5" /> Photo not available</> : <Loader2 className="size-5 animate-spin" />}
        </div>
      )}
    </div>
  );
}

function Row({ label, children }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-[13px]">
      <span className="shrink-0 text-slate-500">{label}</span>
      <span className="min-w-0 text-right font-medium break-words text-slate-800">{children}</span>
    </div>
  );
}

function Section({ title, children }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-bold tracking-wider text-slate-400 uppercase">{title}</p>
      <div className="divide-y divide-slate-100 rounded-2xl bg-slate-50/80 px-3.5 py-1 ring-1 ring-slate-200/60">{children}</div>
    </div>
  );
}

const faceSummary = (fc) => {
  if (!fc || fc.detector === 'unavailable' || fc.status === 'unavailable' || !fc.status) return 'Not checked on the phone';
  if (fc.status === 'none') return 'No face found by the phone';
  const n = fc.faces > 1 ? ` (${fc.faces} faces)` : '';
  return fc.status === 'too_close' ? `Face very close${n}` : `Face found${n}`;
};

function GpsBadge({ code }) {
  const g = gpsCheck(code);
  return <Badge tone={g.tone}>{g.label}</Badge>;
}

// ── Review / decision ───────────────────────────────────────────────────────
function ReviewModal({ request: r, onClose, onDecided }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(null); // 'approve' | 'reject'
  const [error, setError] = useState(null);
  const pending = r.status === 'pending';
  const st = requestStatus(r.status);
  const g = gpsCheck(r.gps_check);
  const device = r.user_agent ? detectPlatform(r.user_agent, null).label : '—';
  const sentAfterPhotoS = Math.round((new Date(r.requested_at) - new Date(r.captured_at)) / 1000);

  const decide = async (approve) => {
    setBusy(approve ? 'approve' : 'reject');
    setError(null);
    try {
      const { data, error: err } = await supabase.rpc('admin_decide_attendance_request', {
        p_request_id: r.id,
        p_approve: approve,
        p_reason: reason.trim() || null,
      });
      if (err) throw err;
      toast.success(
        approve
          ? `${actionLabel(r.action)} recorded for ${r.employee_name} at ${formatTime(r.requested_at)}.`
          : `${r.employee_name} can see that the request was rejected${reason.trim() ? ' and your reason' : ''}.`,
        { title: approve ? 'Request approved' : 'Request rejected' },
      );
      onDecided(data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? undefined : onClose}
      dismissible={!busy}
      title="GPS-failed attendance request"
      description={`${r.employee_name} · ${actionLabel(r.action)} · ${formatDateKey(r.attendance_date)}`}
      icon={Camera}
      size="xl"
      footer={pending ? (
        <>
          <Button variant="danger" icon={XCircle} onClick={() => decide(false)} loading={busy === 'reject'} disabled={Boolean(busy)}>Reject</Button>
          <Button variant="success" icon={CheckCircle2} onClick={() => decide(true)} loading={busy === 'approve'} disabled={Boolean(busy)}>Approve</Button>
        </>
      ) : (
        <Button variant="secondary" onClick={onClose}>Close</Button>
      )}
    >
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <RequestPhoto id={r.id} eager className="aspect-[3/4] max-h-[60dvh] w-full rounded-2xl" />
          <p className="mt-2 text-xs text-slate-500">
            Photo taken <b className="text-slate-700 tabular-nums">{formatDateTime(r.captured_at)}</b>
            {Number.isFinite(sentAfterPhotoS) && sentAfterPhotoS >= 0 ? ` · sent ${sentAfterPhotoS < 60 ? `${sentAfterPhotoS}s` : `${Math.round(sentAfterPhotoS / 60)} min`} later` : ''}
            {r.photo_width ? ` · ${r.photo_width}×${r.photo_height}` : ''}
          </p>
          <p className="mt-1 text-xs text-slate-500">Face check on the phone: <b className="text-slate-700">{faceSummary(r.face_check)}</b></p>
        </div>

        <div className="space-y-4">
          <Section title="Employee">
            <Row label="Name">
              <Link to={`/admin/employees/${r.employee_id}`} className="font-semibold text-brand-600 hover:underline">{r.employee_name}</Link>
            </Row>
            <Row label="Employee ID"><span className="font-mono">{r.employee_code}</span></Row>
            <Row label="Request">{actionLabel(r.action)} · {formatDateKey(r.attendance_date)}</Row>
            <Row label="Sent at">{formatDateTime(r.requested_at)}</Row>
            {r.late_minutes != null && (
              <Row label="Late punch-in">
                <span className={r.late_days_before >= LATE_ALLOWANCE ? 'text-rose-600' : 'text-amber-700'}>
                  {formatLateBy(r.late_minutes)} late · {Math.min(r.late_days_before, LATE_ALLOWANCE)}/{LATE_ALLOWANCE} late days already used
                  {r.late_days_before >= LATE_ALLOWANCE ? ' — beyond the monthly allowance' : ''}
                </span>
              </Row>
            )}
            <Row label="Status"><Badge tone={st.tone}>{st.label}</Badge></Row>
          </Section>

          <Section title="Why GPS failed">
            <Row label="Reason">{failureReasonLabel(r.failure_reason)}</Row>
            {r.failure_detail && <p className="py-2 text-[12px] leading-relaxed text-slate-600">{r.failure_detail}</p>}
          </Section>

          <Section title="Location reported by the phone">
            <Row label="Server check"><GpsBadge code={r.gps_check} /></Row>
            {g.hint && <p className="py-1.5 text-[12px] text-slate-500">{g.hint}</p>}
            <Row label="Accuracy">{r.accuracy_m != null ? `±${Math.round(r.accuracy_m)} m` : '—'}</Row>
            <Row label="Distance from office">{r.distance_m != null ? formatDistance(r.distance_m) : '—'}</Row>
            <Row label="Coordinates">
              {r.latitude != null ? (
                <a href={mapsUrl(r.latitude, r.longitude)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:underline">
                  {r.latitude.toFixed(6)}, {r.longitude.toFixed(6)} <ExternalLink className="size-3" />
                </a>
              ) : '—'}
            </Row>
            <Row label="Reading time">{r.gps_captured_at ? formatDateTime(r.gps_captured_at) : '—'}</Row>
          </Section>

          <Section title="Office at that time">
            <Row label="Office">{r.office_name ?? '—'}</Row>
            {r.office_address && <Row label="Address">{r.office_address}</Row>}
            <Row label="Radius">{r.radius_m != null ? `${r.radius_m} m` : '—'}</Row>
            <Row label="Max accuracy">{r.max_accuracy_m != null ? `±${r.max_accuracy_m} m` : '—'}</Row>
          </Section>

          <Section title="Device">
            <Row label="Browser">{device}</Row>
            <Row label="IP address"><span className="font-mono text-[12px]">{r.ip_address ?? '—'}</span></Row>
          </Section>
        </div>
      </div>

      <Alert tone="info" icon={ShieldAlert} className="mt-5">
        A photo alone does not prove that the employee was at the office. Compare the background with the office and check the location details before approving.
        {pending && <> Approving records <b>{actionLabel(r.action)}</b> at <b>{formatTime(r.requested_at)}</b> on {formatDateKey(r.attendance_date)} (the time the request was sent).</>}
      </Alert>

      {pending ? (
        <Textarea
          label="Reason (optional)"
          hint="Shown to the employee. Recommended when rejecting."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          fieldClassName="mt-4"
          placeholder="e.g. Background is not our office"
        />
      ) : (
        <div className="mt-4 rounded-2xl bg-slate-50 px-4 py-3 text-[13px] text-slate-700 ring-1 ring-slate-200/60">
          <b>{st.label}</b>{r.decided_by_name ? ` by ${r.decided_by_name}` : ''}{r.decided_at ? ` · ${formatDateTime(r.decided_at)}` : ''}
          {r.decision_reason ? <p className="mt-1 text-slate-600">Reason: {r.decision_reason}</p> : null}
        </div>
      )}
      {error && <Alert tone="error" className="mt-4">{error}</Alert>}
    </Modal>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────
const TABS = ['pending', 'approved', 'rejected', 'all'];

export default function AttendanceRequestsPage() {
  const [tab, setTab] = useState('pending');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({});
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setStatus('loading');
    let q = supabase.from('attendance_requests').select('*').order('requested_at', { ascending: false }).limit(200);
    if (tab !== 'all') q = q.eq('status', tab);
    const count = (s) => supabase.from('attendance_requests').select('id', { count: 'exact', head: true }).eq('status', s);
    const [list, p, a, r] = await Promise.all([q, count('pending'), count('approved'), count('rejected')]);
    if (list.error) {
      setError(list.error);
      setStatus('error');
      return;
    }
    setRows(list.data ?? []);
    setCounts({ pending: p.count ?? 0, approved: a.count ?? 0, rejected: r.count ?? 0 });
    setStatus('ready');
  }, [tab]);

  useEffect(() => {
    load();
  }, [load]);

  // New requests and decisions (also from other admins) appear without a reload.
  useEffect(() => {
    let timer;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => load({ quiet: true }), 500);
    };
    const channel = supabase
      .channel(`photo-requests-admin-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_requests' }, soon)
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return rows;
    return rows.filter((r) => `${r.employee_name} ${r.employee_code}`.toLowerCase().includes(s));
  }, [rows, search]);

  const open = rows.find((r) => r.id === openId) ?? null;
  const options = TABS.map((t) => ({
    value: t,
    label: t === 'all' ? 'All' : requestStatus(t).label.replace(' Approval', ''),
    count: t === 'all' ? undefined : counts[t],
  }));

  return (
    <div>
      <PageHeader
        eyebrow="Attendance"
        title="GPS Failed Attendance Requests"
        subtitle="Live photos sent when a punch could not be verified by GPS. Nothing is recorded until you approve."
      />

      <Card className="mb-5 sm:mb-6">
        <div className="flex flex-col gap-3 p-4 sm:p-5 md:flex-row md:items-center md:justify-between">
          <SegmentedControl value={tab} onChange={setTab} options={options} />
          <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or ID" className="md:w-64" />
        </div>
      </Card>

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={() => load()} /></Card>
      ) : status === 'loading' ? (
        <Card><InlineLoader /></Card>
      ) : !shown.length ? (
        <Card>
          <EmptyState
            icon={Camera}
            title={tab === 'pending' ? 'No requests waiting' : 'No requests found'}
            description={tab === 'pending' ? 'When an employee’s GPS verification fails, their live photo request appears here.' : 'Try another status or search.'}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((r) => {
            const st = requestStatus(r.status);
            return (
              <Card key={r.id} className="flex flex-col overflow-hidden">
                <button type="button" onClick={() => setOpenId(r.id)} className="text-left" aria-label={`Review ${r.employee_name} ${actionLabel(r.action)}`}>
                  <RequestPhoto id={r.id} className="aspect-[4/3] w-full" />
                </button>
                <div className="flex flex-1 flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar name={r.employee_name} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{r.employee_name}</p>
                        <p className="font-mono text-[11px] tracking-wide text-slate-500">{r.employee_code}</p>
                      </div>
                    </div>
                    <Badge tone={st.tone} dot pulse={r.status === 'pending'} className="shrink-0">{st.label}</Badge>
                  </div>
                  <div className="text-[13px] text-slate-600">
                    <p><b className="text-navy-950">{actionLabel(r.action)}</b> · {formatDateKey(r.attendance_date)} · sent <span className="tabular-nums">{formatTime(r.requested_at)}</span></p>
                    <p className="mt-1">{failureReasonLabel(r.failure_reason)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <GpsBadge code={r.gps_check} />
                    {r.late_minutes != null && (
                      <Badge tone={r.late_days_before >= LATE_ALLOWANCE ? 'red' : 'amber'}>
                        Late {formatLateBy(r.late_minutes)}{r.late_days_before >= LATE_ALLOWANCE ? ' · beyond allowance' : ''}
                      </Badge>
                    )}
                    {r.accuracy_m != null && <Badge tone="slate">±{Math.round(r.accuracy_m)} m</Badge>}
                    {r.distance_m != null && <Badge tone="slate">{formatDistance(r.distance_m)} away</Badge>}
                  </div>
                  {r.status === 'rejected' && r.decision_reason && <p className="text-xs text-rose-700">Reason: {r.decision_reason}</p>}
                  <Button variant={r.status === 'pending' ? 'primary' : 'secondary'} size="sm" className="mt-auto self-start" onClick={() => setOpenId(r.id)}>
                    {r.status === 'pending' ? 'Review' : 'View details'}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {open && (
        <ReviewModal
          key={open.id}
          request={open}
          onClose={() => setOpenId(null)}
          onDecided={(updated) => {
            setOpenId(null);
            if (updated?.id) setRows((list) => list.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
            load({ quiet: true });
          }}
        />
      )}
    </div>
  );
}
