import { useEffect } from 'react';
import { CheckCircle2, Megaphone } from 'lucide-react';
import { Button } from '../ui/Button';
import { noticeParagraphs } from '../../lib/notices';
import { formatDateTime } from '../../lib/time';

/**
 * Employee: an important notice from the server (e.g. all late punch-in
 * allowances of the month used). It stays at the top of the dashboard until
 * the employee taps "I understand". `onSeen` runs when a notice that was never
 * shown before appears, so the server can record the delivery (the caller
 * ignores repeats of the same notice).
 */
export function NoticeCard({ notice, onSeen, onAcknowledge, busy = false }) {
  useEffect(() => {
    if (!notice.seen_at) onSeen?.(notice);
  }, [notice, onSeen]);

  const [lead, ...rest] = noticeParagraphs(notice.message);
  const headingId = `notice-${notice.id}`;
  return (
    <section aria-labelledby={headingId} className="rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-300/80 ring-inset sm:p-5">
      <div className="flex gap-3 sm:gap-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 ring-1 ring-amber-200 ring-inset">
          <Megaphone className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="text-[17px] leading-snug font-extrabold tracking-tight text-amber-950">{notice.title}</h2>
          {lead && <p className="mt-1.5 text-sm font-semibold text-amber-950">{lead}</p>}
          {rest.map((p, i) => (
            <p key={i} className="mt-2 text-sm text-amber-900">{p}</p>
          ))}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-amber-800/80">Sent {formatDateTime(notice.created_at)}</p>
            <Button size="sm" icon={CheckCircle2} onClick={() => onAcknowledge(notice)} loading={busy}>
              I understand
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
