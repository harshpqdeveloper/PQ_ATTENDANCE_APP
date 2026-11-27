import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileSpreadsheet, MapPinned, Search, ShieldAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Input } from '../../components/ui/Field';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { RESULT_LABELS } from '../../lib/attendance';
import { formatDistance, mapsUrl } from '../../lib/geo';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatTime } from '../../lib/time';

function shortUA(ua) {
  if (!ua) return '—';
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Other';
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${browser} · ${os}`;
}

export default function LocationLogsPage() {
  const { todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();
  const [day, setDay] = useState(today);
  const [result, setResult] = useState('all');
  const [query, setQuery] = useState('');
  const [logs, setLogs] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setStatus('loading');
    const { data, error: err } = await supabase
      .from('attendance_location_logs')
      .select('*, employee:employees(id, employee_code, full_name)')
      .gte('server_time', `${day}T00:00:00+05:30`)
      .lte('server_time', `${day}T23:59:59.999+05:30`)
      .order('server_time', { ascending: false })
      .limit(1000);
    if (err) {
      setError(err);
      setStatus('error');
      return;
    }
    setLogs(data ?? []);
    setStatus('ready');
  }, [day]);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => ({
    all: logs.length,
    accepted: logs.filter((l) => l.accepted).length,
    rejected: logs.filter((l) => !l.accepted).length,
    flagged: logs.filter((l) => (l.flags ?? []).length > 0).length,
  }), [logs]);

  const filtered = useMemo(() => logs.filter((l) => {
    if (!matchesEmployee(l.employee, query)) return false;
    if (result === 'accepted') return l.accepted;
    if (result === 'rejected') return !l.accepted;
    if (result === 'flagged') return (l.flags ?? []).length > 0;
    return true;
  }), [logs, query, result]);

  const exportExcel = async () => {
    if (!filtered.length) {
      toast.warning('Nothing to export.');
      return;
    }
    setExporting(true);
    try {
      const { exportLocationLogs } = await import('../../lib/excel');
      await exportLocationLogs({ title: `Punch attempts · ${formatDateKey(day)}`, rows: filtered, filename: `PQ-Punch-Attempts-${day}.xlsx` });
    } catch (err) {
      toast.error(errorMessage(err, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Location logs"
        subtitle="Every Punch In / Punch Out attempt with GPS coordinates, accuracy, server time, IP and device."
        actions={<Button variant="secondary" icon={FileSpreadsheet} loading={exporting} onClick={exportExcel}>Export Excel</Button>}
      />

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Date" className="w-44" />
            <SegmentedControl
              size="sm"
              value={result}
              onChange={setResult}
              options={[
                { value: 'all', label: 'All', count: counts.all },
                { value: 'accepted', label: 'Accepted', count: counts.accepted },
                { value: 'rejected', label: 'Rejected', count: counts.rejected },
                { value: 'flagged', label: 'Flagged', count: counts.flagged },
              ]}
            />
          </div>
          <div className="relative w-full sm:w-60">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee ID or name" className="input pl-9" aria-label="Search by employee" />
          </div>
        </div>

        {status === 'error' ? (
          <ErrorState error={error} onRetry={load} />
        ) : status === 'loading' ? (
          <PageLoader />
        ) : filtered.length === 0 ? (
          <EmptyState icon={MapPinned} title="No punch attempts" description="No attempts match this date and filter." />
        ) : (
          <TableWrap>
            <table className="table-modern">
              <thead>
                <tr>
                  <th>Server time</th>
                  <th>Employee</th>
                  <th>Action</th>
                  <th>Result</th>
                  <th>Distance</th>
                  <th>Accuracy</th>
                  <th>Coordinates</th>
                  <th>Flags</th>
                  <th>IP / Device</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((l) => (
                  <tr key={l.id}>
                    <td className="tabular-nums">{formatTime(l.server_time, { seconds: true })}</td>
                    <td><EmployeeCell employee={l.employee} /></td>
                    <td>{l.action === 'in' ? 'Punch In' : 'Punch Out'}</td>
                    <td><Badge tone={l.accepted ? 'green' : 'red'} dot>{RESULT_LABELS[l.result_code] ?? l.result_code}</Badge></td>
                    <td className="tabular-nums">{formatDistance(l.distance_m)}</td>
                    <td className="tabular-nums">{l.accuracy_m != null ? `±${Math.round(l.accuracy_m)} m` : '—'}</td>
                    <td className="font-mono text-xs">
                      {l.latitude != null ? (
                        <a href={mapsUrl(l.latitude, l.longitude)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-600 hover:underline">
                          {l.latitude.toFixed(6)}, {l.longitude.toFixed(6)} <ExternalLink className="size-3" />
                        </a>
                      ) : '—'}
                    </td>
                    <td>
                      {(l.flags ?? []).length ? (
                        <div className="flex flex-wrap gap-1">
                          {l.flags.map((f) => (
                            <Badge key={f} tone="amber"><ShieldAlert className="size-3" />{f.replace(/_/g, ' ').toLowerCase()}</Badge>
                          ))}
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="text-xs text-slate-500">
                      <p className="font-mono">{l.ip_address || '—'}</p>
                      <p title={l.user_agent || ''}>{shortUA(l.user_agent)}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
      <p className="mt-3 text-xs text-slate-400">
        Flags are heuristic indicators of possible GPS spoofing (e.g. exact office coordinates, unrealistic accuracy, impossible travel). Review them before taking action — browser GPS cannot prove location with certainty.
      </p>
    </div>
  );
}
