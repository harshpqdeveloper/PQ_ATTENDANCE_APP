import { useMemo, useState } from 'react';
import { KeyRound, Mail, Pencil, Phone, Power, Search, UserPlus, Users } from 'lucide-react';
import { useEmployees, matchesEmployee } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { CredentialsModal, EmployeeFormModal, EmployeeStatusModal, ResetPasswordModal } from '../../components/admin/EmployeeModals';
import { formatDateKey } from '../../lib/time';

export default function EmployeesPage() {
  const { employees, status, error, reload, setEmployees } = useEmployees();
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

  if (status === 'loading') return <PageLoader label="Loading employees…" />;

  return (
    <div>
      <PageHeader
        title="Employees"
        subtitle="Add team members, update details, reset passwords and control access."
        actions={<Button icon={UserPlus} onClick={() => { setEditing(null); setFormOpen(true); }}>Add employee</Button>}
      />

      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by ID or name"
              className="input pl-9"
              aria-label="Search employees"
            />
          </div>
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
            action={employees.length === 0 ? <Button icon={UserPlus} onClick={() => { setEditing(null); setFormOpen(true); }}>Add employee</Button> : undefined}
          />
        ) : (
          <TableWrap>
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
                  <tr key={e.id} className={e.is_active ? '' : 'opacity-70'}>
                    <td><EmployeeCell employee={e} /></td>
                    <td>
                      <p className="text-slate-800">{e.department || '—'}</p>
                      <p className="text-xs text-slate-500">{e.designation || ''}</p>
                    </td>
                    <td className="text-xs text-slate-600">
                      {e.phone && <p className="flex items-center gap-1.5"><Phone className="size-3 text-slate-400" />{e.phone}</p>}
                      {e.email && <p className="mt-0.5 flex items-center gap-1.5"><Mail className="size-3 text-slate-400" />{e.email}</p>}
                      {!e.phone && !e.email && '—'}
                    </td>
                    <td className="text-slate-600">{e.date_of_joining ? formatDateKey(e.date_of_joining) : '—'}</td>
                    <td>
                      <Badge tone={e.is_active ? 'green' : 'slate'} dot>{e.is_active ? 'Active' : 'Inactive'}</Badge>
                      {!e.user_id && <Badge tone="amber" className="ml-1">No login</Badge>}
                    </td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="xs" icon={Pencil} onClick={() => { setEditing(e); setFormOpen(true); }} title="Edit">Edit</Button>
                        <Button variant="ghost" size="xs" icon={KeyRound} onClick={() => setResetting(e)} title="Reset password">Password</Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          icon={Power}
                          onClick={() => setStatusTarget(e)}
                          className={e.is_active ? 'text-rose-600 hover:bg-rose-50 hover:text-rose-700' : 'text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700'}
                        >
                          {e.is_active ? 'Deactivate' : 'Activate'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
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
