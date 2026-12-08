-- =============================================================================
-- ROLLBACK of 20261210000000_task_approval_workflow.sql
-- Returns Task Management to the previous version (20261208000000_task_management.sql:
-- Lineup → Start → Ongoing → Completed, one ongoing task per employee).
--
-- Before anything changes, a full copy of every task and every history entry is
-- saved in public.employee_tasks_backup_20261210 and
-- public.employee_task_events_backup_20261210 (admin / SQL access only).
-- Then:
--   * Pending approval and Line Up tasks become Lineup tasks again
--     (approval, deadline, priority and admin notes are removed);
--   * Rejected tasks are removed from the task list (they stay in the backup);
--   * if an employee has more than one Ongoing task, the one started first stays
--     Ongoing and the others go back to Lineup (their start time is in the backup);
--   * the previous functions, trigger, constraints and one-ongoing index return.
-- Completed tasks are not changed. Attendance is not affected.
-- =============================================================================

-- 1. Backup (kept from the first run if this script is run again)
do $$
begin
  if to_regclass('public.employee_tasks_backup_20261210') is null then
    execute 'create table public.employee_tasks_backup_20261210 as select * from public.employee_tasks';
  end if;
  if to_regclass('public.employee_task_events') is not null
     and to_regclass('public.employee_task_events_backup_20261210') is null then
    execute 'create table public.employee_task_events_backup_20261210 as select * from public.employee_task_events';
  end if;
  if to_regclass('public.employee_tasks_backup_20261210') is not null then
    execute 'revoke all on table public.employee_tasks_backup_20261210 from anon, authenticated';
    execute 'alter table public.employee_tasks_backup_20261210 enable row level security';
  end if;
  if to_regclass('public.employee_task_events_backup_20261210') is not null then
    execute 'revoke all on table public.employee_task_events_backup_20261210 from anon, authenticated';
    execute 'alter table public.employee_task_events_backup_20261210 enable row level security';
  end if;
end;
$$;

-- 2. Data back to the old model (the history-protection trigger is off while doing this)
alter table public.employee_tasks disable trigger employee_tasks_guard;

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'employee_tasks' and column_name = 'approved_at') then
    alter table public.employee_tasks drop constraint if exists employee_tasks_state;
    alter table public.employee_tasks drop constraint if exists employee_tasks_status;
    delete from public.employee_tasks where status = 'rejected';
    update public.employee_tasks set status = 'lineup' where status = 'pending';
    -- Keep only the earliest started ongoing task per employee.
    update public.employee_tasks t
       set status = 'lineup', started_at = null
     where t.status = 'ongoing'
       and exists (
         select 1 from public.employee_tasks o
          where o.employee_id = t.employee_id and o.status = 'ongoing'
            and (o.started_at, o.id) < (t.started_at, t.id));
  end if;
end;
$$;

-- 3. Remove the approval workflow
drop table if exists public.employee_task_events;
drop function if exists public.task_admin_approve(uuid, date, text, text);
drop function if exists public.task_admin_reject(uuid, text);
drop function if exists public.task_admin_update(uuid, date, text, text);
drop function if exists public.task_admin_comment(uuid, text);
drop function if exists public.task_employee_stats();
drop function if exists public.task_fill_slots(uuid);
drop function if exists public.task_log(public.employee_tasks, text, text, text, text, date, date, text);
drop function if exists public.task_admin_error();
drop function if exists public.task_priority_error(text);
drop function if exists public.task_deadline_error(date);
drop function if exists public.task_note_error(text, boolean);
drop function if exists public.task_create(text, text, boolean, text);
drop function if exists public.task_update(uuid, text, text, text);
drop function if exists public.task_daily_summary(uuid, integer);
drop index if exists public.employee_tasks_employee_status_idx;
drop index if exists public.employee_tasks_pending_idx;
alter table public.employee_tasks drop constraint if exists employee_tasks_priority;
alter table public.employee_tasks drop constraint if exists employee_tasks_note_len;
alter table public.employee_tasks drop column if exists priority;
alter table public.employee_tasks drop column if exists deadline;
alter table public.employee_tasks drop column if exists admin_note;
alter table public.employee_tasks drop column if exists approved_at;
alter table public.employee_tasks drop column if exists approved_by;
alter table public.employee_tasks drop column if exists rejected_at;
alter table public.employee_tasks drop column if exists rejected_by;

-- 4. Previous constraints and the one-ongoing index
alter table public.employee_tasks drop constraint if exists employee_tasks_status;
alter table public.employee_tasks add constraint employee_tasks_status check (status in ('lineup', 'ongoing', 'completed'));
alter table public.employee_tasks drop constraint if exists employee_tasks_state;
alter table public.employee_tasks add constraint employee_tasks_state check (
     (status = 'lineup'    and started_at is null     and completed_at is null     and duration_seconds is null)
  or (status = 'ongoing'   and started_at is not null and completed_at is null     and duration_seconds is null)
  or (status = 'completed' and started_at is not null and completed_at is not null
      and completed_at >= started_at and duration_seconds is not null and duration_seconds >= 0)
);
create unique index if not exists employee_tasks_one_ongoing
  on public.employee_tasks (employee_id) where status = 'ongoing';

-- 5. Previous history protection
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

drop function if exists public.task_lock_employee(uuid);
drop function if exists public.task_today();
drop function if exists public.task_priority_rank(text);

-- 6. Previous functions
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

create or replace function public.task_start(p_task_id uuid)
returns jsonb
language plpgsql
volatile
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

-- 7. Previous privileges
revoke all on function public.tg_employee_tasks_guard() from public, anon, authenticated;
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
