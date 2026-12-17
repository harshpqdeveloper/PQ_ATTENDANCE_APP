import { Camera } from 'lucide-react';
import { Card, CardHeader } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { actionLabel, failureReasonLabel, requestStatus } from '../../lib/photoAttendance';
import { formatDateKey, formatTime } from '../../lib/time';

/** Employee: recent photo attendance requests (sent when GPS verification failed) and their decision. */
export function PhotoRequestsCard({ requests }) {
  if (!requests?.length) return null;
  return (
    <Card>
      <CardHeader title="Photo attendance requests" subtitle="Sent when GPS verification failed" icon={Camera} tone="amber" />
      <ul className="divide-y divide-slate-100">
        {requests.slice(0, 6).map((r) => {
          const st = requestStatus(r.status);
          return (
            <li key={r.id} className="px-4 py-3.5 sm:px-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-navy-950">
                    {actionLabel(r.action)} · {formatDateKey(r.attendance_date)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Sent at <span className="tabular-nums">{formatTime(r.requested_at)}</span> · {failureReasonLabel(r.failure_reason)}
                  </p>
                </div>
                <Badge tone={st.tone} dot pulse={r.status === 'pending'} className="shrink-0">{st.label}</Badge>
              </div>
              {r.status === 'pending' && (
                <p className="mt-2 text-xs text-slate-500">Waiting for the administrator. Attendance is recorded only if it is approved.</p>
              )}
              {r.status === 'approved' && (
                <p className="mt-2 text-xs text-emerald-700">
                  Approved{r.decided_by_name ? ` by ${r.decided_by_name}` : ''} — {actionLabel(r.action)} recorded at {formatTime(r.requested_at)}.
                  {r.decision_reason ? ` Note: ${r.decision_reason}` : ''}
                </p>
              )}
              {r.status === 'rejected' && (
                <p className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800 ring-1 ring-rose-100">
                  <b>Rejected{r.decided_by_name ? ` by ${r.decided_by_name}` : ''}.</b>{' '}
                  {r.decision_reason ? <>Reason: {r.decision_reason}</> : 'No reason was given.'}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
