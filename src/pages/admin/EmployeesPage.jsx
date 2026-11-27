import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Eye, KeyRound, Mail, Pencil, Phone, Power, UserPlus, Users } from 'lucide-react';
import { useEmployees, matchesEmployee } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { SearchInput } from '../../components/ui/Field';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, MobileList, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { CredentialsModal, EmployeeFormModal, EmployeeStatusModal, ResetPasswordModal } from '../../components/admin/EmployeeModals';
import { formatDateKey } from '../../lib/time';

export default function EmployeesPage() {
  const { employees, status, error, reload, setEmployees } = useEmployees();
  const navigate = useNavigate();
  const openDetail = (e) => navigate(`/admin/employees/${e.id}`);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('active');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [resetting, setResetting] = useState(null);
  const [statusTarget, setStatusTarget] = useState(null);
  const [credentials, setCredentials] = useState(null);

  const counts = useMemo(() => ({
    all: employees.length,
    active: employees.filter((e) => e.is_active).length,
    inactive: employees.filter((e) => !e.is_active).length,
  }), [employees]);

  const list = useMemo(
    () => employees.filter((e) => (filter === 'all' || (filter === 'active') === e.is_active) && matchesEmployee(e, query)),
    [employees, filter, query],
  );

  const upsertLocal = (emp) =>
    setEmployees((prev) => {
      const exists = prev.some((p) => p.id === emp.id);
      const next = exists ? prev.map((p) => (p.id === emp.id ? emp : p)) : [...prev, emp];
      return next.sort((a, b) => a.employee_code.localeCompare(b.employee_code));
    });

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (e) => {
    setEditing(e);
    setFormOpen(true);
  };

  if (status === 'loading') return <PageLoader label="Loading employees…" />;

  return (
    <div>
      <PageHeader
        eyebrow="Management"
        title="Employees"
        subtitle="Select an employee to see their full attendance and export it to Excel."
        actions={<Button icon={UserPlus} onClick={openCreate}>Add employee</Button>}
      />

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:p-5 md:flex-row md:items-center md:justify-between">
          <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by ID or name" className="w-full md:max-w-xs" aria-label="Search employees" />
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'active', label: 'Active', count: counts.active },
              { value: 'inactive', label: 'Inactive', count: counts.inactive },
              { value: 'all', label: 'All', count: counts.all },
            ]}
          />
        </div>

        {status === 'error' ? (
          <ErrorState error={error} onRetry={() => reload().catch(() => {})} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Users}
            title={employees.length === 0 ? 'No employees yet' : 'No matching employees'}
            description={employees.length === 0 ? 'Create the first employee to start tracking attendance.' : 'Try a different search or filter.'}
            action={employees.length === 0 ? <Button icon={UserPlus} onClick={openCreate}>Add employee</Button> : undefined}
          />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Department / Role</th>
                    <th>Contact</th>
                    <th>Joined</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((e) => (
                    <tr key={e.id} onClick={() => openDetail(e)} className={`cursor-pointer ${e.is_active ? '' : 'opacity-60'}`}>
                      <td>
                        <Link to={`/admin/employees/${e.id}`} onClick={(ev) => ev.stopPropagation()} className="block rounded-lg">
                          <EmployeeCell employee={e} />
                        </Link>
                      </td>
                      <td>
                        <p className="font-medium text-slate-800">{e.department || '—'}</p>
                        <p className="text-xs text-slate-500">{e.designation || ''}</p>
                      </td>
                      <td className="text-xs text-slate-600">
                        {e.phone && <p className="flex items-center gap-1.5"><Phone className="size-3 text-slate-400" />{e.phone}</p>}
                        {e.email && <p className="mt-0.5 flex items-center gap-1.5"><Mail className="size-3 text-slate-400" />{e.email}</p>}
                        {!e.phone && !e.email && '—'}
                      </td>
                      <td className="text-slate-600">{e.date_of_joining ? formatDateKey(e.date_of_joining) : '—'}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          <Badge tone={e.is_active ? 'green' : 'slate'} dot>{e.is_active ? 'Active' : 'Inactive'}</Badge>
                          {!e.user_id && <Badge tone="amber">No login</Badge>}
                        </div>
                      </td>
                      <td>
                        <div className="flex justify-end gap-0.5" onClick={(ev) => ev.stopPropagation()}>
                          <IconButton icon={Eye} label="View attendance & export" tone="brand" onClick={() => openDetail(e)} />
                          <IconButton icon={Pencil} label="Edit details" onClick={() => openEdit(e)} />
                          <IconButton icon={KeyRound} label="Reset password" tone="brand" onClick={() => setResetting(e)} />
                          <IconButton icon={Power} label={e.is_active ? 'Deactivate' : 'Activate'} tone={e.is_active ? 'danger' : 'success'} onClick={() => setStatusTarget(e)} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <MobileList>
              {list.map((e) => (
                <li key={e.id} className={`px-4 py-4 ${e.is_active ? '' : 'opacity-70'}`}>
                  <Link to={`/admin/employees/${e.id}`} className="flex items-center gap-3">
                    <Avatar name={e.full_name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-navy-950">{e.full_name}</p>
                      <p className="truncate text-xs text-slate-500">
                        <span className="font-mono font-semibold tracking-wide text-slate-600">{e.employee_code}</span>
                        {(e.designation || e.department) && ` · ${[e.designation, e.department].filter(Boolean).join(' · ')}`}
                      </p>
                    </div>
                    <Badge tone={e.is_active ? 'green' : 'slate'} dot>{e.is_active ? 'Active' : 'Inactive'}</Badge>
                    <ChevronRight className="size-4 shrink-0 text-slate-300" />
                  </Link>
                  {(e.phone || !e.user_id) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 pl-[52px] text-xs text-slate-500">
                      {e.phone && <span className="flex items-center gap-1"><Phone className="size-3" />{e.phone}</span>}
                      {!e.user_id && <Badge tone="amber">No login</Badge>}
                    </div>
                  )}
                  <div className="mt-3 grid grid-cols-3 gap-2 pl-[52px]">
                    <Button variant="secondary" size="xs" icon={Pencil} onClick={() => openEdit(e)}>Edit</Button>
                    <Button variant="secondary" size="xs" icon={KeyRound} onClick={() => setResetting(e)}>Password</Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      icon={Power}
                      className={e.is_active ? 'text-rose-600' : 'text-emerald-600'}
                      onClick={() => setStatusTarget(e)}
                    >
                      {e.is_active ? 'Disable' : 'Enable'}
                    </Button>
                  </div>
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      <EmployeeFormModal
        open={formOpen}
        employee={editing}
        onClose={() => setFormOpen(false)}
        onSaved={(emp, creds) => {
          upsertLocal(emp);
          setFormOpen(false);
          if (creds) setCredentials(creds);
        }}
      />
      <ResetPasswordModal
        employee={resetting}
        onClose={() => setResetting(null)}
        onDone={(creds) => {
          setResetting(null);
          setCredentials(creds);
          reload().catch(() => {});
        }}
      />
      <EmployeeStatusModal
        employee={statusTarget}
        onClose={() => setStatusTarget(null)}
        onDone={(emp) => {
          upsertLocal(emp);
          setStatusTarget(null);
        }}
      />
      <CredentialsModal credentials={credentials} onClose={() => setCredentials(null)} />
    </div>
  );
}
