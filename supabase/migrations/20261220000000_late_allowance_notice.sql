-- =============================================================================
-- PQ ATTENDANCE — one-time notice: all late punch-in allowances used (December)
-- =============================================================================
-- What it does:
--   * New table employee_notices: important in-app notices. A notice is shown
--     on the employee's dashboard until the employee taps "I understand".
--     One notice per employee, per kind, per month (unique), so the same
--     notice can never be sent twice — also not when this file is run again.
--   * Sends "Important Attendance Notice!" ONCE to every employee who already
--     has 3 or more late dates in December 2026. The count is exactly the one
--     the late punch-in control uses (late_days_used: different dates with a
--     late Punch In in attendance). Employees with fewer late dates get nothing.
--     It is sent only while December 2026 is the current month (IST).
--   * Delivery is recorded: seen_at = first shown on the employee's dashboard,
--     acknowledged_at = the employee tapped "I understand".
--   * Functions: my_notices, mark_my_notice_seen, acknowledge_my_notice
--     (employee) and admin_employee_notices (administrator: who got it, seen,
--     acknowledged).
--
-- Data: no attendance, employee, settings, request or audit rows are changed.
--
-- Run in the Supabase SQL Editor (all at once). Safe to re-run.
-- Needs 20261219000000_late_punch_control.sql to be installed already.
-- The result shows every employee, the late days in December and the notice.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. NOTICES
-- -----------------------------------------------------------------------------
create table if not exists public.employee_notices (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references public.employees (id) on delete restrict,
  kind             text not null,
  notice_month     date not null,                   -- first day of the month the notice is about
  title            text not null,
  message          text not null,                   -- paragraphs separated by a blank line
  late_days_used   integer,                         -- late dates in that month when it was sent
  created_at       timestamptz not null default now(), -- sent
  seen_at          timestamptz,                     -- first shown on the employee's dashboard
  acknowledged_at  timestamptz,                     -- the employee tapped "I understand"
  constraint employee_notices_once    unique (employee_id, kind, notice_month),
  constraint employee_notices_kind    check (kind in ('late_allowance_used')),
  constraint employee_notices_month   check (notice_month = date_trunc('month', notice_month::timestamp)::date),
  constraint employee_notices_title   check (char_length(title) between 1 and 200),
  constraint employee_notices_message check (char_length(message) between 1 and 2000),
  constraint employee_notices_ack     check (acknowledged_at is null or seen_at is not null)
);
create index if not exists employee_notices_month_idx on public.employee_notices (notice_month, kind);

-- A sent notice keeps its text; the delivery times are set once and then kept.
create or replace function public.tg_employee_notices_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.employee_id is distinct from old.employee_id or new.kind is distinct from old.kind
     or new.notice_month is distinct from old.notice_month or new.title is distinct from old.title
     or new.message is distinct from old.message or new.late_days_used is distinct from old.late_days_used
     or new.created_at is distinct from old.created_at then
    raise exception 'A notice cannot be changed after it is sent.' using errcode = '42501';
  end if;
  if (old.seen_at is not null and new.seen_at is distinct from old.seen_at)
     or (old.acknowledged_at is not null and new.acknowledged_at is distinct from old.acknowledged_at) then
    raise exception 'The delivery times of a notice cannot be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists employee_notices_guard on public.employee_notices;
create trigger employee_notices_guard
  before update on public.employee_notices
  for each row execute function public.tg_employee_notices_guard();

-- -----------------------------------------------------------------------------
-- 2. THE "ALL LATE ALLOWANCES USED" NOTICE
-- -----------------------------------------------------------------------------
-- Text of the notice for a month. With 10:00 + 15 min grace and December:
--   Important Attendance Notice!
--   You have already used all 3 permitted late punch-in allowances for December.
--   Please ensure that you report to the office on time (before 10:15 AM).
--   From your next late punch-in onwards, admin approval will be mandatory. …
--   Please maintain punctuality to avoid attendance approval issues.
create or replace function public.late_allowance_notice_text(p_month date)
returns table (title text, message text)
language sql
stable
set search_path = ''
as $$
  select 'Important Attendance Notice!'::text,
         concat_ws(E'\n\n',
           format('You have already used all %s permitted late punch-in allowances for %s.',
                  public.late_allowance_per_month(), to_char(p_month::timestamp, 'FMMonth')),
           format('Please ensure that you report to the office on time (before %s).',
                  (select to_char(date '2000-01-01' + s.work_start_time + make_interval(mins => s.late_grace_minutes), 'FMHH12:MI AM')
                     from public.office_settings s
                    where s.id = 1)),
           'From your next late punch-in onwards, admin approval will be mandatory. Your attendance will not be recorded until the administrator approves your request.',
           'Please maintain punctuality to avoid attendance approval issues.');
$$;

-- Sends the notice to every employee who has used all late allowances of
-- p_month (late dates >= 3). Only during that month (IST): afterwards the
-- notice would be wrong, because a new month starts again at 0/3. Employees
-- who already have it are skipped. Returns the number of notices sent now.
-- Run from the SQL Editor only (not callable by app users).
create or replace function public.send_late_allowance_notices(p_month date, p_today date default null)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_month   date := date_trunc('month', p_month::timestamp)::date;
  v_today   date := coalesce(p_today, (now() at time zone 'Asia/Kolkata')::date);
  v_title   text;
  v_message text;
  v_count   integer;
begin
  if v_month is null or v_month <> date_trunc('month', v_today::timestamp)::date then
    raise notice 'Late allowance notice for % not sent: it can only be sent during that month.',
      coalesce(to_char(v_month::timestamp, 'FMMonth YYYY'), 'an unknown month');
    return 0;
  end if;

  select t.title, t.message into v_title, v_message from public.late_allowance_notice_text(v_month) t;

  insert into public.employee_notices (employee_id, kind, notice_month, title, message, late_days_used)
  select e.id, 'late_allowance_used', v_month, v_title, v_message, u.used
    from public.employees e
    cross join lateral (select public.late_days_used(e.id, v_month) as used) u
   where u.used >= public.late_allowance_per_month()
  on conflict (employee_id, kind, notice_month) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. EMPLOYEE: READ, SEEN, ACKNOWLEDGED
-- -----------------------------------------------------------------------------
-- The caller's notices to show: this month (IST), not yet acknowledged.
create or replace function public.my_notices()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',           n.id,
           'kind',         n.kind,
           'notice_month', n.notice_month,
           'title',        n.title,
           'message',      n.message,
           'created_at',   n.created_at,
           'seen_at',      n.seen_at)
         order by n.created_at), '[]'::jsonb)
    from public.employee_notices n
   where n.employee_id = public.my_employee_id()
     and n.acknowledged_at is null
     and n.notice_month = date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
$$;

-- The notice was shown on the employee's dashboard (the first time is kept).
create or replace function public.mark_my_notice_seen(p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.employee_notices;
begin
  update public.employee_notices n
     set seen_at = coalesce(n.seen_at, now())
   where n.id = p_notice_id
     and n.employee_id = public.my_employee_id()
  returning n.* into v_row;
  if v_row.id is null then
    raise exception 'Notice not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'seen_at', v_row.seen_at, 'acknowledged_at', v_row.acknowledged_at);
end;
$$;

-- The employee tapped "I understand": the notice is no longer shown.
create or replace function public.acknowledge_my_notice(p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.employee_notices;
begin
  update public.employee_notices n
     set seen_at         = coalesce(n.seen_at, now()),
         acknowledged_at = coalesce(n.acknowledged_at, now())
   where n.id = p_notice_id
     and n.employee_id = public.my_employee_id()
  returning n.* into v_row;
  if v_row.id is null then
    raise exception 'Notice not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'seen_at', v_row.seen_at, 'acknowledged_at', v_row.acknowledged_at);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. ADMINISTRATOR: WHO GOT A NOTICE, SEEN, ACKNOWLEDGED
-- -----------------------------------------------------------------------------
create or replace function public.admin_employee_notices(p_month date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_month::timestamp)::date;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can view employee notices.' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id',                n.id,
             'employee_id',       n.employee_id,
             'employee_code',     e.employee_code,
             'employee_name',     e.full_name,
             'employee_active',   e.is_active,
             'kind',              n.kind,
             'notice_month',      n.notice_month,
             'title',             n.title,
             'message',           n.message,
             'late_days_at_send', n.late_days_used,
             'late_days_now',     public.late_days_used(n.employee_id, n.notice_month),
             'created_at',        n.created_at,
             'seen_at',           n.seen_at,
             'acknowledged_at',   n.acknowledged_at)
           order by n.notice_month desc, e.full_name)
      from public.employee_notices n
      join public.employees e on e.id = n.employee_id
     where v_month is null or n.notice_month = v_month), '[]'::jsonb);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. ROW-LEVEL SECURITY AND PRIVILEGES
-- -----------------------------------------------------------------------------
alter table public.employee_notices enable row level security;

-- Employees read their own notices, administrators all. No one writes
-- directly: notices are sent from the SQL Editor and marked seen /
-- acknowledged through the functions above only.
drop policy if exists employee_notices_select on public.employee_notices;
create policy employee_notices_select on public.employee_notices
  for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_admin());

revoke all on table public.employee_notices from anon;
revoke insert, update, delete, truncate on table public.employee_notices from authenticated;
grant select on table public.employee_notices to authenticated;
-- Read-only for the server key, to check delivery from outside the app.
grant select on table public.employee_notices to service_role;

-- Internal: not callable by app users.
revoke all on function public.tg_employee_notices_guard() from public, anon, authenticated;
revoke all on function public.late_allowance_notice_text(date) from public, anon, authenticated;
revoke all on function public.send_late_allowance_notices(date, date) from public, anon, authenticated, service_role;

revoke all on function public.my_notices() from public, anon;
grant execute on function public.my_notices() to authenticated;
revoke all on function public.mark_my_notice_seen(uuid) from public, anon;
grant execute on function public.mark_my_notice_seen(uuid) to authenticated;
revoke all on function public.acknowledge_my_notice(uuid) from public, anon;
grant execute on function public.acknowledge_my_notice(uuid) to authenticated;
revoke all on function public.admin_employee_notices(date) from public, anon;
grant execute on function public.admin_employee_notices(date) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. SEND THE DECEMBER 2026 NOTICE (once; nothing new when run again)
-- -----------------------------------------------------------------------------
do $$
declare
  v_sent integer := public.send_late_allowance_notices(date '2026-12-01');
begin
  raise notice 'Late allowance notice (December 2026): % sent now.', v_sent;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RESULT: every employee, late days in December and the notice
-- -----------------------------------------------------------------------------
select e.employee_code                                 as employee_id,
       e.full_name                                     as employee_name,
       public.late_days_used(e.id, date '2026-12-01')  as late_days_december,
       case
         when n.id is not null then
           'Notice sent ' || to_char(n.created_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM')
           || case when n.acknowledged_at is not null then ' · acknowledged'
                   when n.seen_at is not null then ' · seen'
                   else '' end
         when public.late_days_used(e.id, date '2026-12-01') >= public.late_allowance_per_month() then
           'NOT SENT — run this file during December 2026'
         else 'No notice (fewer than 3 late days)'
       end                                             as notice
  from public.employees e
  left join public.employee_notices n
         on n.employee_id = e.id and n.kind = 'late_allowance_used' and n.notice_month = date '2026-12-01'
 order by n.id is null, e.employee_code;

-- -----------------------------------------------------------------------------
-- Undo (only if ever needed; deletes the notices and their delivery record):
--   drop function public.my_notices();
--   drop function public.mark_my_notice_seen(uuid);
--   drop function public.acknowledge_my_notice(uuid);
--   drop function public.admin_employee_notices(date);
--   drop function public.send_late_allowance_notices(date, date);
--   drop function public.late_allowance_notice_text(date);
--   drop table public.employee_notices;
--   drop function public.tg_employee_notices_guard();
-- -----------------------------------------------------------------------------
