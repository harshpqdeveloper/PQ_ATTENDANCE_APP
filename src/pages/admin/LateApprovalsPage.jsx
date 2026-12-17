import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, CheckCircle2, ExternalLink, Megaphone, ShieldAlert, XCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { SearchInput, Select, Textarea } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, Meta, MobileList, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { errorMessage } from '../../lib/errors';
import { formatDistance, mapsUrl } from '../../lib/geo';
import { formatLateBy, ordinal } from '../../lib/latePunch';
import { deliveryCounts, noticeDelivery } from '../../lib/notices';
import { requestStatus } from '../../lib/photoAttendance';
import { formatDateKey, formatDateTime, formatTime, monthLabel, shiftMonth } from '../../lib/time';

const TABS = ['pending', 'approved', 'rejected', 'all'];

/** "3 / 3 used · this is the 4th" (pending) or "4 late days" (decided). */
function LateDaysCell({ r }) {
  const allowance = r.late_allowance ?? 3;
  if (r.status === 'pending') {
    return (
      <div>
        <p className="font-semibold text-rose-600 tabular-nums">{Math.min(r.late_days_used, allowance)} / {allowance} used</p>
        <p className="text-[11px] text-slate-500">This is the {ordinal(r.late_days_used + 1)} late day</p>
      </div>
    );
  }
  return (
    <div>
      <p className="font-semibold text-navy-950 tabular-nums">{r.late_days_used} late {r.late_days_used === 1 ? 'day' : 'days'}</p>
      <p className="text-[11px] text-slate-500">Allowance {allowance} / month</p>
    </div>
  );
}

function StatusCell({ r }) {
  const st = requestStatus(r.status);
  return (
    <div>
      <Badge tone={st.tone} dot pulse={r.status === 'pending'}>{st.label}</Badge>
      {r.status !== 'pending' && (
        <p className="mt-1 text-[11px] text-slate-500">
          {r.decided_by_name ? `by ${r.decided_by_name} · ` : ''}{formatDateTime(r.decided_at)}
        </p>
      )}
    </div>
  );
}

// ── Approve / reject ────────────────────────────────────────────────────────
function DecisionModal({ request: r, approve, onClose, onDecided }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: err } = await supabase.rpc('admin_decide_late_request', {
        p_request_id: r.id,
        p_approve: approve,
        p_reason: reason.trim() || null,
      });
      if (err) throw err;
      toast.success(
        approve
          ? `Punch In recorded for ${r.employee_name} at ${formatTime(r.requested_at)} on ${formatDateKey(r.attendance_date)}.`
          : `No attendance recorded. ${r.employee_name} can see the rejection${reason.trim() ? ' and your reason' : ''}.`,
        { title: approve ? 'Late punch-in approved' : 'Late punch-in rejected' },
      );
      onDecided(data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? undefined : onClose}
      dismissible={!busy}
      title={approve ? 'Approve late punch-in?' : 'Reject late punch-in?'}
      description={`${r.employee_name} (${r.employee_code}) · ${formatDateKey(r.attendance_date)}`}
      icon={approve ? CheckCircle2 : XCircle}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={approve ? 'success' : 'danger'} icon={approve ? CheckCircle2 : XCircle} onClick={submit} loading={busy}>
            {approve ? 'Approve' : 'Reject'}
          </Button>
        </>
      )}
    >
      <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
        <Meta label="Requested Punch In">{formatTime(r.requested_at)}</Meta>
        <Meta label="Late by">{formatLateBy(r.minutes_late)}</Meta>
        <Meta label="Late days this month">{Math.min(r.late_days_used, r.late_allowance)} / {r.late_allowance} used</Meta>
        <Meta label="Punch Out">{r.punch_out_at ? formatTime(r.punch_out_at) : 'Not yet'}</Meta>
      </div>
      {approve ? (
        <Alert tone="info" icon={ShieldAlert} className="mt-4">
          Attendance will be recorded with Punch In at <b>{formatTime(r.requested_at)}</b> (the original time, verified by GPS)
          {r.punch_out_at ? <> and Punch Out at <b>{formatTime(r.punch_out_at)}</b></> : null}. It counts as the {ordinal(r.late_days_used + 1)} late day of {monthLabel(String(r.late_month).slice(0, 7))}.
        </Alert>
      ) : (
        <Alert tone="warning" icon={ShieldAlert} className="mt-4">
          No attendance will be recorded for {formatDateKey(r.attendance_date)}. The employee cannot send another late request for this date.
        </Alert>
      )}
      <Textarea
        label={approve ? 'Note (optional)' : 'Reason (optional)'}
        hint="Shown to the employee."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={500}
        fieldClassName="mt-4"
        placeholder={approve ? 'e.g. Informed in advance' : 'e.g. Repeated late arrival without reason'}
      />
      {error && <Alert tone="error" className="mt-4">{error}</Alert>}
    </Modal>
  );
}

function Actions({ r, own, onDecide, stacked = false }) {
  if (r.status !== 'pending') return <span className="text-xs text-slate-400">Decided</span>;
  if (own) return <span className="text-xs font-semibold whitespace-normal text-slate-500">Your own request — another administrator must decide</span>;
  return (
    <div className={stacked ? 'flex flex-col items-stretch gap-1.5' : 'flex gap-2'}>
      <Button size="sm" variant="success" icon={CheckCircle2} onClick={() => onDecide(r, true)}>Approve</Button>
      <Button size="sm" variant="danger" icon={XCircle} onClick={() => onDecide(r, false)}>Reject</Button>
    </div>
  );
}

// ── Notices sent to employees who used all late days of a month ─────────────
// Shows who got the notice and whether it was seen / acknowledged on the
// employee's dashboard. Hidden when there are none (or without the database update).
function NoticesCard({ month }) {
  const [rows, setRows] = useState(null);

  useEffect(() => {
    let active = true;
    const run = () => {
      supabase.rpc('admin_employee_notices', { p_month: month ? `${month}-01` : null }).then(({ data, error }) => {
        if (active) setRows(error || !Array.isArray(data) ? null : data);
      });
    };
    run();
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [month]);

  if (!rows?.length) return null;
  const c = deliveryCounts(rows);
  return (
    <Card className="mt-5 sm:mt-6">
      <CardHeader
        title="Late allowance notices"
        subtitle="Sent once to employees who used all 3 late days"
        icon={Megaphone}
        tone="amber"
        actions={(
          <>
            <Badge tone="slate">{c.sent} sent</Badge>
            <Badge tone="blue">{c.seen} seen</Badge>
            <Badge tone="green">{c.acknowledged} acknowledged</Badge>
          </>
        )}
      />
      <ul className="divide-y divide-slate-100">
        {rows.map((n) => {
          const d = noticeDelivery(n);
          return (
            <li key={n.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar name={n.employee_name} size="sm" />
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-semibold text-slate-900">
                    <span className="truncate">{n.employee_name}</span>
                    {!n.employee_active && <Badge tone="slate">Inactive</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">
                    <span className="font-mono">{n.employee_code}</span> · {monthLabel(String(n.notice_month).slice(0, 7))} · {n.late_days_at_send} late days when sent
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 sm:justify-end">
                <Badge tone={d.tone} dot>{d.label}</Badge>
                <span>Sent {formatDateTime(n.created_at)}</span>
                {n.seen_at && <span>Seen {formatDateTime(n.seen_at)}</span>}
                {n.acknowledged_at && <span>Acknowledged {formatDateTime(n.acknowledged_at)}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────
export default function LateApprovalsPage() {
  const { user } = useAuth();
  const { todayKey } = useOffice();
  const thisMonth = todayKey().slice(0, 7);
  const [tab, setTab] = useState('pending');
  const [month, setMonth] = useState(''); // '' = all months
  const [search, setSearch] = useState('');
  const [data, setData] = useState({ rows: [], counts: {} });
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [deciding, setDeciding] = useState(null); // { request, approve }

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setStatus('loading');
    const { data: res, error: err } = await supabase.rpc('admin_late_punch_requests', {
      p_status: tab,
      p_month: month ? `${month}-01` : null,
    });
    if (err) {
      setError(err);
      setStatus('error');
      return;
    }
    setData({ rows: res?.rows ?? [], counts: res?.counts ?? {} });
    setStatus('ready');
  }, [tab, month]);

  useEffect(() => {
    load();
  }, [load]);

  // New requests and decisions (also by other administrators) appear without a reload.
  useEffect(() => {
    let timer;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => load({ quiet: true }), 500);
    };
    const channel = supabase
      .channel(`late-requests-admin-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'late_punch_requests' }, soon)
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return data.rows;
    return data.rows.filter((r) => `${r.employee_name} ${r.employee_code}`.toLowerCase().includes(s));
  }, [data.rows, search]);

  const options = TABS.map((t) => ({
    value: t,
    label: t === 'all' ? 'All' : requestStatus(t).label.replace(' Approval', ''),
    count: t === 'all' ? undefined : data.counts[t],
  }));
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth, -i));
  const onDecide = (request, approve) => setDeciding({ request, approve });
  const own = (r) => Boolean(user?.id) && r.user_id === user.id;

  return (
    <div>
      <PageHeader
        eyebrow="Attendance"
        title="Late Punch-in Approvals"
        subtitle="From the 4th late day of a month, a late punch-in is recorded only after you approve it. Days 1–3 are recorded automatically with a warning."
      />

      <Card className="mb-5 sm:mb-6">
        <div className="flex flex-col gap-3 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <SegmentedControl value={tab} onChange={setTab} options={options} />
          <div className="flex flex-col gap-3 sm:flex-row">
            <Select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" fieldClassName="sm:w-48">
              <option value="">All months</option>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </Select>
            <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or ID" className="sm:w-60" />
          </div>
        </div>
      </Card>

      <Card>
        {status === 'error' ? (
          <ErrorState error={error} onRetry={() => load()} />
        ) : status === 'loading' ? (
          <InlineLoader />
        ) : !shown.length ? (
          <EmptyState
            icon={AlarmClock}
            title={tab === 'pending' ? 'No late punch-ins waiting' : 'No requests found'}
            description={tab === 'pending' ? 'When an employee is late for the 4th time in a month, the request appears here.' : 'Try another status, month or search.'}
          />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              {/* Compact cells; the action column stays pinned on the right when the table scrolls. */}
              <table className="table-modern [&_td]:px-3 [&_th]:px-3">
                <thead>
                  <tr>
                    <th>Employee Name</th>
                    <th>Employee ID</th>
                    <th className="whitespace-normal">Office Location</th>
                    <th>Date</th>
                    <th className="min-w-[120px] whitespace-normal">Requested Punch-in Time</th>
                    <th className="min-w-[130px] whitespace-normal">Total Late Days Used This Month</th>
                    <th className="whitespace-normal">Request Status</th>
                    <th className="sticky right-0 z-[2] bg-slate-50 whitespace-normal shadow-[-10px_0_12px_-12px_rgb(15_23_42/0.35)]">Admin Action</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <Link to={`/admin/employees/${r.employee_id}`} className="flex items-center gap-2.5 font-semibold text-slate-900 hover:underline">
                          <Avatar name={r.employee_name} size="xs" />
                          <span className="max-w-[160px] truncate">{r.employee_name}</span>
                        </Link>
                      </td>
                      <td className="font-mono text-xs">{r.employee_code}</td>
                      <td className="text-[13px]">
                        <p className="font-medium text-slate-800">{r.office_name ?? '—'}</p>
                        {r.latitude != null && (
                          <a href={mapsUrl(r.latitude, r.longitude)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline">
                            {formatDistance(r.distance_m)} from office <ExternalLink className="size-3" />
                          </a>
                        )}
                      </td>
                      <td className="whitespace-nowrap">{formatDateKey(r.attendance_date)}</td>
                      <td>
                        <p className="font-semibold text-navy-950 tabular-nums">{formatTime(r.requested_at)}</p>
                        <p className="text-[11px] font-semibold text-amber-600">{formatLateBy(r.minutes_late)} late</p>
                        {r.punch_out_at && <p className="text-[11px] text-slate-500">Punch Out {formatTime(r.punch_out_at)}</p>}
                      </td>
                      <td><LateDaysCell r={r} /></td>
                      <td className="max-w-[200px] min-w-[150px] whitespace-normal">
                        <StatusCell r={r} />
                        {r.decision_reason && <p className="mt-1 text-[11px] break-words text-slate-500">“{r.decision_reason}”</p>}
                      </td>
                      <td className="sticky right-0 z-[1] w-[1%] bg-white shadow-[-10px_0_12px_-12px_rgb(15_23_42/0.35)]">
                        <Actions r={r} own={own(r)} onDecide={onDecide} stacked />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <MobileList>
              {shown.map((r) => (
                <li key={r.id} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <EmployeeCell employee={{ full_name: r.employee_name, employee_code: r.employee_code }} />
                    <Badge tone={requestStatus(r.status).tone} dot pulse={r.status === 'pending'} className="shrink-0">{requestStatus(r.status).label}</Badge>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60">
                    <Meta label="Date">{formatDateKey(r.attendance_date)}</Meta>
                    <Meta label="Punch-in time">{formatTime(r.requested_at)} <span className="text-amber-600">· {formatLateBy(r.minutes_late)} late</span></Meta>
                    <Meta label="Late days this month">
                      {r.status === 'pending' ? `${Math.min(r.late_days_used, r.late_allowance)} / ${r.late_allowance} used` : `${r.late_days_used} late`}
                    </Meta>
                    <Meta label="Office">{r.office_name ?? '—'}</Meta>
                  </div>
                  {r.status !== 'pending' && (
                    <p className="mt-2 text-xs text-slate-500">
                      {requestStatus(r.status).label}{r.decided_by_name ? ` by ${r.decided_by_name}` : ''} · {formatDateTime(r.decided_at)}
                      {r.decision_reason ? ` · “${r.decision_reason}”` : ''}
                    </p>
                  )}
                  {r.status === 'pending' && <div className="mt-3"><Actions r={r} own={own(r)} onDecide={onDecide} /></div>}
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      <NoticesCard month={month} />

      {deciding && (
        <DecisionModal
          key={`${deciding.request.id}-${deciding.approve}`}
          request={deciding.request}
          approve={deciding.approve}
          onClose={() => setDeciding(null)}
          onDecided={() => {
            setDeciding(null);
            load({ quiet: true });
          }}
        />
      )}
    </div>
  );
}
