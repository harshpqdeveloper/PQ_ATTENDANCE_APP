import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2, CalendarCheck2, Globe, Monitor, Pencil, RefreshCw, ShieldAlert, ShieldX, Smartphone, Users,
} from 'lucide-react';
import { useDeviceNetwork } from '../../hooks/useDeviceNetwork';
import { Card, CardHeader } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button, LinkButton } from '../../components/ui/Button';
import { SearchInput, Select } from '../../components/ui/Field';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, Meta, MobileList, PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import { WhenText } from '../../components/tasks/TaskUI';
import { AssignOfficeModal, DesktopModuleMissing, ModeBadge } from '../../components/desktop/AdminDesktopUI';
import { matchesEmployee } from '../../hooks/useEmployees';
import { accessState, deviceState, formatNetwork, officeNetworkState } from '../../lib/desktop';
import { RESULT_LABELS } from '../../lib/attendance';
import { formatDateKey, formatTime, istDateKey } from '../../lib/time';

function LiveDot({ updatedAt }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-slate-500">
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
      </span>
      Live{updatedAt && <> · updated {formatTime(updatedAt, { seconds: true })}</>}
    </p>
  );
}

const STATUS_TEXT = { green: 'text-emerald-700', red: 'text-rose-600', amber: 'text-amber-700', blue: 'text-brand-700', slate: 'text-slate-500' };
const STATUS_DOT = { green: 'bg-emerald-500', red: 'bg-rose-500', amber: 'bg-amber-500', blue: 'bg-brand-500', slate: 'bg-slate-400' };

/** Coloured dot + label: a lighter-weight status than a Badge, for use inside a cell. */
function StatusText({ tone, children }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${STATUS_TEXT[tone] ?? STATUS_TEXT.slate}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[tone] ?? STATUS_DOT.slate}`} />
      {children}
    </span>
  );
}

const verifiedAt = (emp) => `${formatDateKey(istDateKey(emp.last_verified_at))} · ${formatTime(emp.last_verified_at)}`;

/** Registered device and its status in one cell. */
function DeviceCell({ emp }) {
  const d = emp.device;
  const status = emp.deviceStatus;
  if (!d) return <span className="text-xs"><StatusText tone={status.tone}>{status.label}</StatusText></span>;
  const desktop = d.device_class === 'desktop';
  const name = d.device_name || d.device_type || 'Device';
  const kind = desktop ? 'Office desktop' : d.backup_eligible ? 'Phone · synced passkey' : 'Phone';
  return (
    <div className="flex min-w-0 items-center gap-2.5" title={`${name}\n${kind}\nRegistered ${formatDateKey(istDateKey(d.registered_at))}`}>
      <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ${desktop ? 'bg-violet-50 text-violet-600 ring-violet-100' : 'bg-slate-50 text-slate-500 ring-slate-200'}`}>
        {desktop ? <Monitor className="size-4" /> : <Smartphone className="size-4" />}
      </span>
      <div className="min-w-0">
        <p className="max-w-[150px] truncate font-medium text-slate-800">{name}</p>
        <p className="mt-0.5 text-xs text-slate-500">
          <StatusText tone={status.tone}>{status.label}</StatusText> · {desktop ? 'Desktop' : 'Phone'}
        </p>
      </div>
    </div>
  );
}

/** Assigned office and attendance mode; the whole cell opens the assignment dialog. */
function OfficeCell({ emp, officesById, onAssign }) {
  const office = emp.office_id ? officesById.get(emp.office_id) : null;
  return (
    <button
      type="button"
      onClick={onAssign}
      title="Change office or attendance mode"
      aria-label={`Change office or attendance mode for ${emp.full_name}`}
      className="group -mx-2 -my-1.5 block rounded-lg px-2 py-1.5 text-left transition hover:bg-brand-50/70 focus-visible:outline-2 focus-visible:outline-brand-500"
    >
      <span className={`flex items-center gap-1.5 font-medium ${office ? 'text-slate-800' : 'text-slate-400'}`}>
        <span className="max-w-[150px] truncate">{office?.name ?? 'Unassigned'}</span>
        <Pencil className="size-3.5 shrink-0 text-slate-400 transition group-hover:text-brand-600" />
      </span>
      <span className="mt-1 block"><ModeBadge mode={emp.attendance_mode} /></span>
    </button>
  );
}

/** Last punch time. Below 1440px the last verified IP is shown here instead of in its own column. */
function LastPunchCell({ emp }) {
  return (
    <div className="tabular-nums">
      <span className="block font-medium text-slate-800"><WhenText value={emp.last_punch_at} /></span>
      {emp.last_verified_ip && (
        <p
          className="mt-0.5 flex max-w-[160px] items-center gap-1 font-mono text-[11.5px] text-slate-600 min-[90rem]:hidden"
          title={`Last verified IP ${emp.last_verified_ip} · ${verifiedAt(emp)}`}
        >
          <Globe className="size-3 shrink-0 text-slate-400" />
          <span className="truncate">{emp.last_verified_ip}</span>
        </p>
      )}
    </div>
  );
}

function IpCell({ emp }) {
  if (!emp.last_verified_ip) return <span className="text-slate-400">—</span>;
  return (
    <div title={emp.last_verified_ip}>
      <p className="max-w-[170px] truncate font-mono text-[12.5px] font-semibold text-slate-800">{emp.last_verified_ip}</p>
      <p className="text-xs text-slate-500 tabular-nums">{verifiedAt(emp)}</p>
    </div>
  );
}

export default function DeviceNetworkPage() {
  const { status, data, error, reload, updatedAt } = useDeviceNetwork();
  const [query, setQuery] = useState('');
  const [officeFilter, setOfficeFilter] = useState('all');
  const [modeFilter, setModeFilter] = useState('all');
  const [accessFilter, setAccessFilter] = useState('active');
  const [editing, setEditing] = useState(null);

  const offices = useMemo(() => data?.offices ?? [], [data]);
  const officesById = useMemo(() => new Map(offices.map((o) => [o.id, o])), [offices]);
  const employees = useMemo(
    () => (data?.employees ?? []).map((e) => ({ ...e, access: accessState(e, officesById), deviceStatus: deviceState(e) })),
    [data, officesById],
  );

  const rows = useMemo(() => employees.filter((e) => {
    if (accessFilter === 'inactive' ? e.is_active : !e.is_active) return false;
    if (accessFilter === 'ready' && !e.access.ok) return false;
    if (accessFilter === 'attention' && e.access.ok) return false;
    if (modeFilter !== 'all' && e.attendance_mode !== modeFilter) return false;
    if (officeFilter === 'none' && e.office_id) return false;
    if (officeFilter !== 'all' && officeFilter !== 'none' && e.office_id !== officeFilter) return false;
    return matchesEmployee(e, query);
  }), [employees, accessFilter, modeFilter, officeFilter, query]);

  const filtersActive = query || officeFilter !== 'all' || modeFilter !== 'all' || accessFilter !== 'active';
  const attention = employees.filter((e) => e.is_active && !e.access.ok).length;

  if (status === 'loading') return <PageLoader label="Loading device & network data…" />;

  const header = (
    <PageHeader
      eyebrow="Device & Network"
      title="Device & Network Management"
      subtitle="Office networks, registered devices and today’s attendance across all office locations."
      actions={
        <>
          <Button variant="secondary" icon={RefreshCw} onClick={reload}>Refresh</Button>
          <LinkButton to="/admin/offices" icon={Building2}>Manage offices</LinkButton>
        </>
      }
    />
  );
  if (status === 'missing') return <div>{header}<DesktopModuleMissing /></div>;
  if (status === 'error') return <div>{header}<Card><ErrorState error={error} onRetry={reload} /></Card></div>;

  const s = data.summary;
  const attempts = data.attempts ?? [];

  return (
    <div className="space-y-5 sm:space-y-6">
      <div>
        {header}
        {/* 2+2+1 on phones, 3+2 beside the sidebar, one row of 5 from 1440px. */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-6 min-[90rem]:grid-cols-5">
          <div className="md:col-span-2 min-[90rem]:col-span-1 [&>*]:h-full">
            <StatCard wrapLabel label="Total employees" value={s.total_employees} hint={`${s.desktop_employees} on office desktops`} icon={Users} tone="navy" />
          </div>
          <div className="md:col-span-2 min-[90rem]:col-span-1 [&>*]:h-full">
            <StatCard wrapLabel label="Registered devices" value={s.registered_devices} hint={`${s.desktop_devices} office desktops`} icon={Monitor} tone="violet" />
          </div>
          <div className="md:col-span-2 min-[90rem]:col-span-1 [&>*]:h-full">
            <StatCard wrapLabel label="Active office locations" value={s.active_offices} hint={`${s.total_offices} office${s.total_offices === 1 ? '' : 's'} in total`} icon={Building2} tone="blue" />
          </div>
          <div className="md:col-span-3 min-[90rem]:col-span-1 [&>*]:h-full">
            <StatCard wrapLabel label="Employees present" value={s.employees_present} hint={`Today · ${formatDateKey(data.date)}`} icon={CalendarCheck2} tone="green" />
          </div>
          <div className="col-span-2 md:col-span-3 min-[90rem]:col-span-1 [&>*]:h-full">
            <StatCard wrapLabel label="Unauthorized punch attempts" value={s.unauthorized_attempts} hint="Blocked today" icon={ShieldX} tone="red" />
          </div>
        </div>
      </div>

      {/* Office-wise */}
      <Card>
        <CardHeader title="Offices" subtitle="Network configuration and today’s attendance by office" icon={Building2} actions={<LiveDot updatedAt={updatedAt} />} />
        {offices.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No offices configured"
            description="Add your office locations and their static public IPs first."
            action={<LinkButton to="/admin/offices" icon={Building2}>Add offices</LinkButton>}
          />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Office</th>
                    <th>Static IP configuration</th>
                    <th>Network status</th>
                    <th className="text-right">Assigned</th>
                    <th className="text-right">Present</th>
                    <th className="text-right">Absent</th>
                  </tr>
                </thead>
                <tbody>
                  {offices.map((o) => {
                    const ns = officeNetworkState(o);
                    const active = o.networks.filter((n) => n.is_active);
                    return (
                      <tr key={o.id}>
                        <td className="max-w-[260px] min-w-[180px] whitespace-normal">
                          <p className="font-semibold text-slate-900">{o.name}</p>
                          {o.address && <p className="line-clamp-1 text-xs text-slate-500" title={o.address}>{o.address}</p>}
                        </td>
                        <td>
                          {active.length ? (
                            <>
                              <p className="font-mono text-[12.5px] font-semibold text-slate-800">{formatNetwork(active[0].network)}</p>
                              <p className="text-xs text-slate-500">
                                {active.length} active IP{active.length === 1 ? '' : 's'}
                                {o.networks.length > active.length && ` · ${o.networks.length - active.length} disabled`}
                              </p>
                            </>
                          ) : (
                            <span className="font-medium text-amber-700">No IP configured</span>
                          )}
                        </td>
                        <td>
                          <Badge tone={ns.tone} dot>{ns.label}</Badge>
                          {o.last_verified_at && <p className="mt-1 text-xs text-slate-500">Last punch {formatDateKey(istDateKey(o.last_verified_at))} · {formatTime(o.last_verified_at)}</p>}
                        </td>
                        <td className="text-right font-semibold tabular-nums">{o.assigned}</td>
                        <td className="text-right font-semibold text-emerald-700 tabular-nums">{o.present}</td>
                        <td className={`text-right font-semibold tabular-nums ${o.absent ? 'text-rose-600' : 'text-slate-400'}`}>{o.absent}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
            <MobileList>
              {offices.map((o) => {
                const ns = officeNetworkState(o);
                return (
                  <li key={o.id} className="px-4 py-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-navy-950">{o.name}</p>
                        <p className="text-xs text-slate-500">{o.networks_active} active IP{o.networks_active === 1 ? '' : 's'}</p>
                      </div>
                      <Badge tone={ns.tone} dot>{ns.label}</Badge>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-3 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60">
                      <Meta label="Assigned">{o.assigned}</Meta>
                      <Meta label="Present"><span className="text-emerald-700">{o.present}</span></Meta>
                      <Meta label="Absent"><span className={o.absent ? 'text-rose-600' : ''}>{o.absent}</span></Meta>
                    </div>
                  </li>
                );
              })}
            </MobileList>
          </>
        )}
      </Card>

      {/* Employees & devices */}
      <Card>
        <CardHeader
          title="Employees & devices"
          subtitle={attention ? `${attention} active employee${attention === 1 ? '' : 's'} cannot punch yet — see Access` : 'Office assignment, registered device and last verified network'}
          icon={Monitor}
          tone="violet"
        />
        <div className="space-y-3 border-b border-slate-100 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or employee ID" aria-label="Search employees" />
            <Select value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)} aria-label="Filter by office">
              <option value="all">All offices</option>
              {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              <option value="none">Unassigned</option>
            </Select>
            <Select value={modeFilter} onChange={(e) => setModeFilter(e.target.value)} aria-label="Filter by attendance mode">
              <option value="all">All modes</option>
              <option value="desktop">Office desktop</option>
              <option value="mobile">Mobile GPS</option>
            </Select>
            <Select value={accessFilter} onChange={(e) => setAccessFilter(e.target.value)} aria-label="Filter by access">
              <option value="active">All active employees</option>
              <option value="ready">Ready to punch</option>
              <option value="attention">Needs attention</option>
              <option value="inactive">Inactive accounts</option>
            </Select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-slate-500">
            <p>
              {rows.length} {rows.length === 1 ? 'employee' : 'employees'}
              {filtersActive && (
                <button
                  type="button"
                  className="ml-2 font-semibold text-brand-700 hover:underline"
                  onClick={() => { setQuery(''); setOfficeFilter('all'); setModeFilter('all'); setAccessFilter('active'); }}
                >
                  Clear filters
                </button>
              )}
            </p>
            <p className="hidden items-center gap-1 md:flex">
              <Pencil className="size-3" /> Click an assigned office to move the employee or change their attendance mode.
            </p>
          </div>
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={Users} title="No employees found" description={filtersActive ? 'Try another search or filter.' : 'Employees appear here once they are added.'} />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Assigned office</th>
                    <th>Device &amp; status</th>
                    <th>Access</th>
                    <th>Last punch</th>
                    <th className="hidden min-[90rem]:table-cell">Last verified IP</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => (
                    <tr key={e.id}>
                      <td className="max-w-[220px]"><EmployeeCell employee={e} /></td>
                      <td><OfficeCell emp={e} officesById={officesById} onAssign={() => setEditing(e)} /></td>
                      <td><DeviceCell emp={e} /></td>
                      <td>
                        <span title={e.access.hint}><Badge tone={e.access.tone} dot>{e.access.label}</Badge></span>
                        {e.present_today && <p className="mt-1 text-xs font-medium text-emerald-700">Present today</p>}
                      </td>
                      <td><LastPunchCell emp={e} /></td>
                      <td className="hidden min-[90rem]:table-cell"><IpCell emp={e} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <MobileList>
              {rows.map((e) => (
                <li key={e.id} className="px-4 py-4">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1"><EmployeeCell employee={e} /></div>
                    <Button variant="ghost" size="xs" icon={Pencil} onClick={() => setEditing(e)}>Assign</Button>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <ModeBadge mode={e.attendance_mode} />
                    <Badge tone={e.access.tone} dot>{e.access.label}</Badge>
                    {e.present_today && <Badge tone="green">Present today</Badge>}
                  </div>
                  {e.is_active && !e.access.ok && <p className="mt-2 text-xs leading-relaxed text-slate-500">{e.access.hint}</p>}
                  <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60">
                    <Meta label="Office">{officesById.get(e.office_id)?.name ?? 'Unassigned'}</Meta>
                    <Meta label="Last punch"><WhenText value={e.last_punch_at} /></Meta>
                    <Meta label="Registered device · status" className="col-span-2">
                      <span className="flex min-w-0 items-center gap-2">
                        {e.device && <span className="truncate">{e.device.device_name || e.device.device_type || 'Device'}</span>}
                        <span className="text-xs"><StatusText tone={e.deviceStatus.tone}>{e.deviceStatus.label}</StatusText></span>
                      </span>
                    </Meta>
                    <Meta label="Last verified IP" className="col-span-2"><span className="font-mono text-xs">{e.last_verified_ip ?? '—'}</span></Meta>
                  </div>
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      {/* Unauthorized attempts */}
      <Card>
        <CardHeader
          title="Unauthorized punch attempts"
          subtitle="Last 7 days · wrong network, wrong office or unverified device"
          icon={ShieldAlert}
          tone="rose"
          actions={<Link to="/admin/location-logs" className="text-sm font-semibold text-brand-600 hover:text-brand-700">All attempts</Link>}
        />
        {attempts.length === 0 ? (
          <EmptyState icon={ShieldAlert} title="No unauthorized attempts" description="Rejected desktop or device-verification attempts appear here." />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Employee</th>
                    <th>Reason</th>
                    <th>Network IP</th>
                    <th>Assigned office</th>
                    <th>Detected office</th>
                  </tr>
                </thead>
                <tbody>
                  {attempts.map((a) => (
                    <tr key={a.id}>
                      <td className="tabular-nums"><span className="block font-medium text-slate-800"><WhenText value={a.server_time} /></span></td>
                      <td>
                        <p className="font-semibold text-slate-900">{a.full_name ?? 'Unknown'}</p>
                        <p className="font-mono text-[11px] text-slate-500">{a.employee_code} · {a.action === 'in' ? 'Punch In' : 'Punch Out'} · {a.method === 'desktop' ? 'Desktop' : 'GPS'}</p>
                      </td>
                      <td><Badge tone="red" dot>{RESULT_LABELS[a.result_code] ?? a.result_code}</Badge></td>
                      <td className="font-mono text-[12.5px]">{a.ip_address ?? '—'}</td>
                      <td className="min-w-[110px] whitespace-normal">{officesById.get(a.assigned_office_id)?.name ?? <span className="text-slate-400">—</span>}</td>
                      <td className="min-w-[110px] whitespace-normal">{officesById.get(a.verified_office_id)?.name ?? <span className="text-slate-400">{a.method === 'desktop' ? 'Not an office network' : '—'}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <MobileList>
              {attempts.map((a) => (
                <li key={a.id} className="px-4 py-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="truncate font-semibold text-navy-950">{a.full_name ?? 'Unknown'}</p>
                    <Badge tone="red" dot>{RESULT_LABELS[a.result_code] ?? a.result_code}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 tabular-nums">
                    {formatDateKey(istDateKey(a.server_time))} · {formatTime(a.server_time)} · <span className="font-mono">{a.ip_address ?? '—'}</span>
                  </p>
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      <p className="flex items-start gap-1.5 text-xs leading-relaxed text-slate-400">
        <Globe className="mt-0.5 size-3.5 shrink-0" />
        Desktop punches are accepted only when the server sees the employee’s registered Windows Hello desktop on their own office’s static IP. Office IPs are never sent to employees.
      </p>

      <AssignOfficeModal
        employee={editing}
        offices={offices}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </div>
  );
}
