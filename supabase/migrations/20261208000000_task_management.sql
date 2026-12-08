-- =============================================================================
-- PQ ATTENDANCE — Employee Task Management & Time Tracking
--
-- Employees keep a personal task list (My Tasks); admins monitor every task
-- (Admin → Task Management).
--
-- Task life cycle:   LINEUP ──Start──▶ ONGOING ──Complete──▶ COMPLETED
--   * LINEUP     added, not started. No working time is counted.
--   * ONGOING    started_at = server now(). The timer is derived from that
--                timestamp, so it keeps running across refreshes, closed tabs
--                and logouts until the task is completed.
--   * COMPLETED  completed_at = server now(); duration_seconds is calculated
--                from the two server timestamps and stored permanently.
--
-- Security model (same as attendance):
--   * The browser can only READ tasks (RLS: own tasks, or all for admins).
--   * Every write goes through a SECURITY DEFINER function below. The employee
--     is identified from the JWT (auth.uid()), never from the request body.
--   * One ONGOING task per employee is enforced by a unique index, so two
--     timers can never run at the same time, even with parallel requests.
--   * Started / completed tasks are permanent history: a trigger blocks deleting
--     them and editing completed tasks (for every role, including SQL access).
--   * Timestamps come from the database clock, never from the device.
--
-- Safe to run more than once. Rollback: ../rollback/20261208000000_task_management_rollback.sql
-- Does not change any attendance / GPS table or function.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABLE
-- -----------------------------------------------------------------------------
create table if not exists public.employee_tasks (
  id                uuid primary key default gen_random_uuid(),
  employee_id       uuid not null references public.employees (id) on delete restrict,
  title             text not null,
  description       text,
  status            text not null default 'lineup',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  duration_seconds  integer,
  constraint employee_tasks_title_len check (char_length(btrim(title)) between 1 and 150),
  constraint employee_tasks_desc_len  check (description is null or char_length(description) <= 2000),
  constraint employee_tasks_status    check (status in ('lineup', 'ongoing', 'completed')),
  constraint employee_tasks_state     check (
       (status = 'lineup'    and started_at is null     and completed_at is null     and duration_seconds is null)
    or (status = 'ongoing'   and started_at is not null and completed_at is null     and duration_seconds is null)
    or (status = 'completed' and started_at is not null and completed_at is not null
        and completed_at >= started_at and duration_seconds is not null and duration_seconds >= 0)
  )
);

-- At most ONE ongoing task per employee (prevents duplicate timers).
create unique index if not exists employee_tasks_one_ongoing
  on public.employee_tasks (employee_id) where status = 'ongoing';
create index if not exists employee_tasks_employee_created_idx on public.employee_tasks (employee_id, created_at desc);
create index if not exists employee_tasks_created_idx on public.employee_tasks (created_at desc);
create index if not exists employee_tasks_status_idx on public.employee_tasks (status);

-- -----------------------------------------------------------------------------
-- 2. HISTORY PROTECTION
-- -----------------------------------------------------------------------------
create or replace function public.tg_employee_tasks_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'lineup' then
      raise exception 'Started or completed tasks are permanent history and cannot be deleted' using errcode = '42501';
    end if;
    return old;
  end if;

  if old.status = 'completed' then
    raise exception 'Completed tasks cannot be changed' using errcode = '42501';
  end if;
  if new.employee_id is distinct from old.employee_id or new.created_at is distinct from old.created_at then
    raise exception 'Task owner and creation time cannot be changed' using errcode = '42501';
  end if;
  if old.status = 'ongoing' and (new.status = 'lineup' or new.started_at is distinct from old.started_at) then
    raise exception 'A started task keeps its start time' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists employee_tasks_guard on public.employee_tasks;
create trigger employee_tasks_guard
  before update or delete on public.employee_tasks
  for each row execute function public.tg_employee_tasks_guard();

-- -----------------------------------------------------------------------------
-- 3. EMPLOYEE FUNCTIONS (all return {ok, code, message, task})
-- -----------------------------------------------------------------------------

-- Shared checks: the caller must be an active employee. Returns an error
-- object, or null when the caller may proceed.
create or replace function public.task_caller_error(p_emp public.employees)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when auth.uid() is null then
      jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED', 'message', 'Your session has expired. Please log in again.')
    when p_emp.id is null then
      jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE_PROFILE', 'message', 'Only employees can manage tasks.')
    when not p_emp.is_active then
      jsonb_build_object('ok', false, 'code', 'EMPLOYEE_INACTIVE', 'message', 'Your account is inactive. Please contact the administrator.')
  end;
$$;

-- Title / description validation. Returns an error object or null.
create or replace function public.task_input_error(p_title text, p_description text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when char_length(btrim(coalesce(p_title, ''))) = 0 then
      jsonb_build_object('ok', false, 'code', 'TITLE_REQUIRED', 'message', 'Enter a task title.')
    when char_length(btrim(p_title)) > 150 then
      jsonb_build_object('ok', false, 'code', 'TITLE_TOO_LONG', 'message', 'Task title can be at most 150 characters.')
    when char_length(btrim(coalesce(p_description, ''))) > 2000 then
      jsonb_build_object('ok', false, 'code', 'DESCRIPTION_TOO_LONG', 'message', 'Description can be at most 2000 characters.')
  end;
$$;

create or replace function public.task_ongoing_error(p_task public.employee_tasks)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'ok', false,
    'code', 'ONGOING_EXISTS',
    'message', format('Complete your current task "%s" before starting another one.', coalesce(p_task.title, 'in progress')),
    'task', to_jsonb(p_task)
  );
$$;

-- Add a task: LINEUP (default) or ONGOING right away (p_start = true).
create or replace function public.task_create(
  p_title       text,
  p_description text default null,
  p_start       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp     public.employees;
  v_err     jsonb;
  v_start   boolean := coalesce(p_start, false);
  v_task    public.employee_tasks;
  v_ongoing public.employee_tasks;
  v_recent  integer;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := coalesce(public.task_caller_error(v_emp), public.task_input_error(p_title, p_description));
  if v_err is not null then
    return v_err;
  end if;

  select count(*) into v_recent from public.employee_tasks
   where employee_id = v_emp.id and created_at > now() - interval '10 minutes';
  if v_recent >= 30 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED',
      'message', 'Too many tasks added in a short time. Please wait a few minutes.');
  end if;

  if v_start then
    select * into v_ongoing from public.employee_tasks where employee_id = v_emp.id and status = 'ongoing';
    if v_ongoing.id is not null then
      return public.task_ongoing_error(v_ongoing);
    end if;
  end if;

  begin
    insert into public.employee_tasks (employee_id, title, description, status, started_at)
    values (
      v_emp.id,
      btrim(p_title),
      nullif(btrim(coalesce(p_description, '')), ''),
      case when v_start then 'ongoing' else 'lineup' end,
      case when v_start then now() end
    )
    returning * into v_task;
  exception when unique_violation then
    select * into v_ongoing from public.employee_tasks where employee_id = v_emp.id and status = 'ongoing';
    return public.task_ongoing_error(v_ongoing);
  end;

  return jsonb_build_object('ok', true, 'code', case when v_start then 'STARTED' else 'CREATED' end, 'task', to_jsonb(v_task));
end;
$$;

-- LINEUP → ONGOING. Starting an already running task changes nothing.
create or replace function public.task_start(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp     public.employees;
  v_err     jsonb;
  v_task    public.employee_tasks;
  v_ongoing public.employee_tasks;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := public.task_caller_error(v_emp);
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks
   where id = p_task_id and employee_id = v_emp.id
   for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status = 'ongoing' then
    return jsonb_build_object('ok', true, 'code', 'ALREADY_STARTED', 'task', to_jsonb(v_task));
  end if;
  if v_task.status = 'completed' then
    return jsonb_build_object('ok', false, 'code', 'TASK_COMPLETED', 'message', 'This task is already completed.', 'task', to_jsonb(v_task));
  end if;

  select * into v_ongoing from public.employee_tasks where employee_id = v_emp.id and status = 'ongoing';
  if v_ongoing.id is not null then
    return public.task_ongoing_error(v_ongoing);
  end if;

  begin
    update public.employee_tasks
       set status = 'ongoing', started_at = now()
     where id = v_task.id
    returning * into v_task;
  exception when unique_violation then
    select * into v_ongoing from public.employee_tasks where employee_id = v_emp.id and status = 'ongoing';
    return public.task_ongoing_error(v_ongoing);
  end;

  return jsonb_build_object('ok', true, 'code', 'STARTED', 'task', to_jsonb(v_task));
end;
$$;

-- ONGOING → COMPLETED. Time spent = server completion time − server start time.
create or replace function public.task_complete(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp  public.employees;
  v_err  jsonb;
  v_task public.employee_tasks;
  v_end  timestamptz;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := public.task_caller_error(v_emp);
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks
   where id = p_task_id and employee_id = v_emp.id
   for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status = 'completed' then
    return jsonb_build_object('ok', true, 'code', 'ALREADY_COMPLETED', 'task', to_jsonb(v_task));
  end if;
  if v_task.status = 'lineup' then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_STARTED', 'message', 'Start this task before completing it.', 'task', to_jsonb(v_task));
  end if;

  v_end := greatest(now(), v_task.started_at);
  update public.employee_tasks
     set status = 'completed',
         completed_at = v_end,
         duration_seconds = floor(extract(epoch from (v_end - v_task.started_at)))::integer
   where id = v_task.id
  returning * into v_task;

  return jsonb_build_object('ok', true, 'code', 'COMPLETED', 'task', to_jsonb(v_task));
end;
$$;

-- Edit title / description of an own LINEUP task.
create or replace function public.task_update(p_task_id uuid, p_title text, p_description text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp  public.employees;
  v_err  jsonb;
  v_task public.employee_tasks;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := public.task_caller_error(v_emp);
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks
   where id = p_task_id and employee_id = v_emp.id
   for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status <> 'lineup' then
    return jsonb_build_object('ok', false, 'code', 'TASK_LOCKED', 'message', 'Only Lineup tasks can be edited.', 'task', to_jsonb(v_task));
  end if;
  v_err := public.task_input_error(p_title, p_description);
  if v_err is not null then
    return v_err;
  end if;

  update public.employee_tasks
     set title = btrim(p_title),
         description = nullif(btrim(coalesce(p_description, '')), '')
   where id = v_task.id
  returning * into v_task;

  return jsonb_build_object('ok', true, 'code', 'UPDATED', 'task', to_jsonb(v_task));
end;
$$;

-- Delete an own LINEUP task (started / completed tasks are kept as history).
create or replace function public.task_delete(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp  public.employees;
  v_err  jsonb;
  v_task public.employee_tasks;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := public.task_caller_error(v_emp);
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks
   where id = p_task_id and employee_id = v_emp.id
   for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status <> 'lineup' then
    return jsonb_build_object('ok', false, 'code', 'TASK_LOCKED',
      'message', 'Only Lineup tasks can be deleted. Started and completed tasks are kept as history.', 'task', to_jsonb(v_task));
  end if;

  delete from public.employee_tasks where id = v_task.id;
  return jsonb_build_object('ok', true, 'code', 'DELETED', 'task', to_jsonb(v_task));
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. REPORTING (SECURITY INVOKER: row level security decides what is counted —
--    employees get their own tasks, admins get everyone's)
-- -----------------------------------------------------------------------------

-- Counts + time for the summary cards. Filters mirror the admin table:
-- employee, date (task created, started or completed on that IST day), title.
create or replace function public.task_overview(
  p_employee_id uuid default null,
  p_date        date default null,
  p_search      text default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with t as (
    select k.*
      from public.employee_tasks k
     where (p_employee_id is null or k.employee_id = p_employee_id)
       and (nullif(btrim(coalesce(p_search, '')), '') is null
            or k.title ilike '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
       and (p_date is null
            or (k.created_at at time zone 'Asia/Kolkata')::date = p_date
            or (k.started_at at time zone 'Asia/Kolkata')::date = p_date
            or (k.completed_at at time zone 'Asia/Kolkata')::date = p_date)
  )
  select jsonb_build_object(
    'total',             count(*),
    'lineup',            count(*) filter (where status = 'lineup'),
    'ongoing',           count(*) filter (where status = 'ongoing'),
    'completed',         count(*) filter (where status = 'completed'),
    'completed_seconds', coalesce(sum(duration_seconds) filter (where status = 'completed'), 0),
    'ongoing_seconds',   coalesce(sum(floor(extract(epoch from (now() - started_at)))) filter (where status = 'ongoing'), 0),
    'server_time',       now()
  )
  from t;
$$;

-- Day-by-day history of one employee for the last p_days days (IST).
-- A task belongs to the day its work started (Lineup tasks: the day they were added).
create or replace function public.task_daily_summary(p_employee_id uuid, p_days integer default 30)
returns table (
  task_date         date,
  total             integer,
  lineup            integer,
  ongoing           integer,
  completed         integer,
  completed_seconds bigint,
  ongoing_seconds   bigint
)
language sql
stable
set search_path = ''
as $$
  select (coalesce(k.started_at, k.created_at) at time zone 'Asia/Kolkata')::date,
         count(*)::integer,
         (count(*) filter (where k.status = 'lineup'))::integer,
         (count(*) filter (where k.status = 'ongoing'))::integer,
         (count(*) filter (where k.status = 'completed'))::integer,
         coalesce(sum(k.duration_seconds) filter (where k.status = 'completed'), 0)::bigint,
         coalesce(sum(floor(extract(epoch from (now() - k.started_at)))) filter (where k.status = 'ongoing'), 0)::bigint
    from public.employee_tasks k
   where k.employee_id = p_employee_id
     and coalesce(k.started_at, k.created_at) >=
         ((((now() at time zone 'Asia/Kolkata')::date - (least(greatest(coalesce(p_days, 30), 1), 366) - 1))::timestamp) at time zone 'Asia/Kolkata')
   group by 1
   order by 1 desc;
$$;

-- -----------------------------------------------------------------------------
-- 5. PRIVILEGES + ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
revoke all on table public.employee_tasks from anon, authenticated;
grant select on table public.employee_tasks to authenticated;
grant all on table public.employee_tasks to service_role;

alter table public.employee_tasks enable row level security;

-- Own tasks, or every task for active admins. No insert/update/delete policies:
-- writes happen only through the functions above.
drop policy if exists employee_tasks_select on public.employee_tasks;
create policy employee_tasks_select on public.employee_tasks
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

revoke all on function public.tg_employee_tasks_guard() from public, anon, authenticated;
revoke all on function public.task_caller_error(public.employees) from public, anon, authenticated;
revoke all on function public.task_input_error(text, text) from public, anon, authenticated;
revoke all on function public.task_ongoing_error(public.employee_tasks) from public, anon, authenticated;
revoke all on function public.task_create(text, text, boolean) from public, anon;
revoke all on function public.task_start(uuid) from public, anon;
revoke all on function public.task_complete(uuid) from public, anon;
revoke all on function public.task_update(uuid, text, text) from public, anon;
revoke all on function public.task_delete(uuid) from public, anon;
revoke all on function public.task_overview(uuid, date, text) from public, anon;
revoke all on function public.task_daily_summary(uuid, integer) from public, anon;

grant execute on function public.task_create(text, text, boolean) to authenticated;
grant execute on function public.task_start(uuid) to authenticated;
grant execute on function public.task_complete(uuid) to authenticated;
grant execute on function public.task_update(uuid, text, text) to authenticated;
grant execute on function public.task_delete(uuid) to authenticated;
grant execute on function public.task_overview(uuid, date, text) to authenticated, service_role;
grant execute on function public.task_daily_summary(uuid, integer) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. REALTIME (live admin monitoring; RLS still applies to every subscriber)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'employee_tasks'
     ) then
    alter publication supabase_realtime add table public.employee_tasks;
  end if;
end;
$$;
