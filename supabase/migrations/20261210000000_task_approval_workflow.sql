-- =============================================================================
-- PQ ATTENDANCE — Task approval workflow (upgrade of Task Management)
-- Requires: 20261208000000_task_management.sql
--
-- Task life cycle:
--
--   employee adds ──▶ PENDING ──admin approves + sets deadline──▶ ONGOING  (fewer than 3 ongoing)
--                       │                                     └─▶ LINEUP   (3 already ongoing)
--                       └──admin rejects──▶ REJECTED
--   ONGOING ──employee completes──▶ COMPLETED, and the next LINEUP task moves to
--   ONGOING automatically.
--
--   * At most 3 ONGOING tasks per employee. A trigger enforces it in the
--     database and takes a per-employee transaction lock first, so parallel
--     approvals / completions can never create a 4th ongoing task (this also
--     applies to direct SQL).
--   * Only admins set or change deadlines (a calendar date in IST). Employees
--     have no function that accepts a deadline. Every change is recorded in
--     employee_task_events with the old and the new date.
--   * OVERDUE is not a stored status: a task is overdue while it is ONGOING or
--     LINEUP and its deadline (IST date) has passed. It stays where it is until
--     it is completed or the admin changes the deadline. Nothing is completed
--     automatically.
--   * Next task out of Line Up: highest priority, then nearest deadline, then
--     the one approved first.
--   * employee_task_events keeps the history: submitted, edited, approved,
--     rejected, deadline / priority changes, admin comments, started, completed.
--
-- Existing data (changed on the first run only, nothing is deleted):
--   * completed tasks stay completed (no deadline, shown as "No deadline");
--   * ongoing tasks stay ongoing and count towards the 3 (admin can add a deadline);
--   * lineup tasks were never approved by an admin, so they move to PENDING.
--
-- Safe to run more than once.
-- Rollback: ../rollback/20261210000000_task_approval_workflow_rollback.sql
-- Does not change any attendance / GPS / device / office table or function.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. HISTORY TABLE
-- -----------------------------------------------------------------------------
create table if not exists public.employee_task_events (
  id             bigint generated always as identity primary key,
  task_id        uuid not null references public.employee_tasks (id) on delete cascade,
  employee_id    uuid not null,
  event          text not null,
  actor_role     text not null,
  actor_user_id  uuid,
  actor_name     text,
  from_status    text,
  to_status      text,
  old_deadline   date,
  new_deadline   date,
  note           text,
  created_at     timestamptz not null default now(),
  constraint employee_task_events_event check (event in (
    'submitted', 'edited', 'approved', 'rejected', 'deadline_changed', 'priority_changed',
    'comment', 'started', 'completed', 'migrated')),
  constraint employee_task_events_actor check (actor_role in ('employee', 'admin', 'system')),
  constraint employee_task_events_note_len check (note is null or char_length(note) <= 1000)
);
create index if not exists employee_task_events_task_idx on public.employee_task_events (task_id, created_at);
create index if not exists employee_task_events_employee_idx on public.employee_task_events (employee_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 2. NEW COLUMNS + EXISTING DATA (data is converted on the first run only)
-- -----------------------------------------------------------------------------
do $$
declare
  v_first boolean := not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'employee_tasks' and column_name = 'approved_at');
begin
  alter table public.employee_tasks drop constraint if exists employee_tasks_status;
  alter table public.employee_tasks drop constraint if exists employee_tasks_state;

  alter table public.employee_tasks add column if not exists priority    text not null default 'medium';
  alter table public.employee_tasks add column if not exists deadline    date;
  alter table public.employee_tasks add column if not exists admin_note  text;
  alter table public.employee_tasks add column if not exists approved_at timestamptz;
  alter table public.employee_tasks add column if not exists approved_by uuid;
  alter table public.employee_tasks add column if not exists rejected_at timestamptz;
  alter table public.employee_tasks add column if not exists rejected_by uuid;

  if v_first then
    insert into public.employee_task_events (task_id, employee_id, event, actor_role, actor_name, from_status, to_status, note)
    select id, employee_id, 'migrated', 'system', 'System', status,
           case when status = 'lineup' then 'pending' else status end,
           case status
             when 'lineup'    then 'Added before admin approval was introduced. Moved to Pending approval for review.'
             when 'ongoing'   then 'Started before admin approval was introduced. Kept as Ongoing.'
             else                  'Completed before admin approval was introduced.'
           end
      from public.employee_tasks;

    -- Lineup used to be the employee's own plan, never approved by an admin.
    update public.employee_tasks set status = 'pending' where status = 'lineup';
  end if;
end;
$$;

alter table public.employee_tasks drop constraint if exists employee_tasks_priority;
alter table public.employee_tasks add constraint employee_tasks_priority check (priority in ('low', 'medium', 'high'));
alter table public.employee_tasks drop constraint if exists employee_tasks_note_len;
alter table public.employee_tasks add constraint employee_tasks_note_len check (admin_note is null or char_length(admin_note) <= 1000);
alter table public.employee_tasks drop constraint if exists employee_tasks_status;
alter table public.employee_tasks add constraint employee_tasks_status
  check (status in ('pending', 'lineup', 'ongoing', 'completed', 'rejected'));
alter table public.employee_tasks drop constraint if exists employee_tasks_state;
alter table public.employee_tasks add constraint employee_tasks_state check (
     (status = 'pending'   and approved_at is null and rejected_at is null and deadline is null
                           and started_at is null and completed_at is null and duration_seconds is null)
  or (status = 'rejected'  and rejected_at is not null and approved_at is null and deadline is null
                           and started_at is null and completed_at is null and duration_seconds is null)
  or (status = 'lineup'    and approved_at is not null and rejected_at is null and deadline is not null
                           and started_at is null and completed_at is null and duration_seconds is null)
  -- ongoing / completed tasks from before this upgrade have no approval or deadline
  or (status = 'ongoing'   and rejected_at is null and started_at is not null
                           and completed_at is null and duration_seconds is null)
  or (status = 'completed' and rejected_at is null and started_at is not null and completed_at is not null
                           and completed_at >= started_at and duration_seconds is not null and duration_seconds >= 0)
);

-- The old "one ongoing task" index is replaced by the 3-task rule below.
drop index if exists public.employee_tasks_one_ongoing;
create index if not exists employee_tasks_employee_status_idx on public.employee_tasks (employee_id, status);
create index if not exists employee_tasks_pending_idx on public.employee_tasks (created_at) where status = 'pending';

-- -----------------------------------------------------------------------------
-- 3. HELPERS
-- -----------------------------------------------------------------------------

-- Serialises every change to one employee's ongoing tasks (held until commit).
create or replace function public.task_lock_employee(p_employee_id uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('pq.employee_tasks.slots:' || p_employee_id::text, 0));
end;
$$;

-- Today's date in IST (deadlines are IST calendar dates).
create or replace function public.task_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

create or replace function public.task_priority_rank(p_priority text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_priority when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end;
$$;

-- -----------------------------------------------------------------------------
-- 4. RULES FOR EVERY ROLE (trigger)
-- -----------------------------------------------------------------------------
create or replace function public.tg_employee_tasks_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_running integer;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'pending' then
      raise exception 'Only tasks waiting for approval can be deleted. Other tasks are permanent history.' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('completed', 'rejected')
       and (new.title, new.description, new.status, new.priority, new.deadline, new.started_at, new.completed_at,
            new.duration_seconds, new.approved_at, new.approved_by, new.rejected_at, new.rejected_by)
           is distinct from
           (old.title, old.description, old.status, old.priority, old.deadline, old.started_at, old.completed_at,
            old.duration_seconds, old.approved_at, old.approved_by, old.rejected_at, old.rejected_by) then
      raise exception 'Completed and rejected tasks cannot be changed' using errcode = '42501';
    end if;
    if new.employee_id is distinct from old.employee_id or new.created_at is distinct from old.created_at then
      raise exception 'Task owner and creation time cannot be changed' using errcode = '42501';
    end if;
    if old.started_at is not null and new.started_at is distinct from old.started_at then
      raise exception 'A started task keeps its start time' using errcode = '42501';
    end if;
    if new.status <> old.status and not (
         (old.status = 'pending' and new.status in ('lineup', 'ongoing', 'rejected'))
      or (old.status = 'lineup'  and new.status = 'ongoing')
      or (old.status = 'ongoing' and new.status = 'completed')) then
      raise exception 'A task cannot move from % to %', old.status, new.status using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;

  -- At most 3 ongoing tasks per employee. The lock makes parallel requests
  -- wait for each other, so the count below always includes their result.
  if new.status = 'ongoing' and (tg_op = 'INSERT' or old.status <> 'ongoing') then
    perform public.task_lock_employee(new.employee_id);
    select count(*) into v_running
      from public.employee_tasks
     where employee_id = new.employee_id and status = 'ongoing' and id <> new.id;
    if v_running >= 3 then
      raise exception 'An employee can have at most 3 ongoing tasks' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists employee_tasks_guard on public.employee_tasks;
create trigger employee_tasks_guard
  before insert or update or delete on public.employee_tasks
  for each row execute function public.tg_employee_tasks_guard();

-- -----------------------------------------------------------------------------
-- 5. INTERNAL FUNCTIONS (not callable from the browser)
-- -----------------------------------------------------------------------------

-- Writes one history entry. The actor is taken from the session.
create or replace function public.task_log(
  p_task         public.employee_tasks,
  p_event        text,
  p_actor_role   text,
  p_from         text default null,
  p_to           text default null,
  p_old_deadline date default null,
  p_new_deadline date default null,
  p_note         text default null
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_name text;
begin
  if p_actor_role = 'admin' then
    select a.full_name into v_name from public.admin_users a where a.user_id = auth.uid();
  elsif p_actor_role = 'employee' then
    select e.full_name into v_name from public.employees e where e.id = p_task.employee_id;
  else
    v_name := 'System';
  end if;
  insert into public.employee_task_events (
    task_id, employee_id, event, actor_role, actor_user_id, actor_name,
    from_status, to_status, old_deadline, new_deadline, note
  ) values (
    p_task.id, p_task.employee_id, p_event, p_actor_role,
    case when p_actor_role = 'system' then null else auth.uid() end, v_name,
    p_from, p_to, p_old_deadline, p_new_deadline, nullif(btrim(coalesce(p_note, '')), '')
  );
end;
$$;

-- Moves Line Up tasks to Ongoing while the employee has fewer than 3 ongoing.
-- Order: highest priority, nearest deadline, approved first.
-- Returns the promoted tasks as a JSON array.
create or replace function public.task_fill_slots(p_employee_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_running  integer;
  v_next     public.employee_tasks;
  v_promoted jsonb := '[]'::jsonb;
begin
  perform public.task_lock_employee(p_employee_id);
  select count(*) into v_running from public.employee_tasks where employee_id = p_employee_id and status = 'ongoing';
  while v_running < 3 loop
    select * into v_next
      from public.employee_tasks
     where employee_id = p_employee_id and status = 'lineup'
     order by public.task_priority_rank(priority) desc, deadline asc nulls last, approved_at asc, created_at asc
     limit 1
     for update;
    exit when v_next.id is null;
    update public.employee_tasks set status = 'ongoing', started_at = now() where id = v_next.id returning * into v_next;
    perform public.task_log(v_next, 'started', 'system', 'lineup', 'ongoing', null, null,
      'A slot became free, so this task moved from Line Up to Ongoing automatically.');
    v_promoted := v_promoted || jsonb_build_array(to_jsonb(v_next));
    v_running := v_running + 1;
  end loop;
  return v_promoted;
end;
$$;

-- Error objects (null = OK).
create or replace function public.task_admin_error()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when auth.uid() is null then
      jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED', 'message', 'Your session has expired. Please log in again.')
    when not public.is_admin() then
      jsonb_build_object('ok', false, 'code', 'NOT_ADMIN', 'message', 'Only administrators can review tasks.')
  end;
$$;

create or replace function public.task_priority_error(p_priority text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_priority is not null and p_priority not in ('low', 'medium', 'high') then
      jsonb_build_object('ok', false, 'code', 'INVALID_PRIORITY', 'message', 'Choose Low, Medium or High priority.')
  end;
$$;

create or replace function public.task_deadline_error(p_deadline date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when p_deadline is null then
      jsonb_build_object('ok', false, 'code', 'DEADLINE_REQUIRED', 'message', 'Choose a deadline.')
    when p_deadline < public.task_today() then
      jsonb_build_object('ok', false, 'code', 'DEADLINE_IN_PAST', 'message', 'The deadline cannot be in the past.')
    when p_deadline > public.task_today() + 730 then
      jsonb_build_object('ok', false, 'code', 'DEADLINE_TOO_FAR', 'message', 'Choose a deadline within the next 2 years.')
  end;
$$;

create or replace function public.task_note_error(p_note text, p_required boolean default false)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_required and char_length(btrim(coalesce(p_note, ''))) = 0 then
      jsonb_build_object('ok', false, 'code', 'NOTE_REQUIRED', 'message', 'Write a comment first.')
    when char_length(btrim(coalesce(p_note, ''))) > 1000 then
      jsonb_build_object('ok', false, 'code', 'NOTE_TOO_LONG', 'message', 'Comments can be at most 1000 characters.')
  end;
$$;

-- -----------------------------------------------------------------------------
-- 6. EMPLOYEE FUNCTIONS (all return {ok, code, message, task})
--    The employee is always taken from the session, never from the request.
-- -----------------------------------------------------------------------------
drop function if exists public.task_create(text, text, boolean);
drop function if exists public.task_update(uuid, text, text);
drop function if exists public.task_ongoing_error(public.employee_tasks);

-- Submit a task for approval. p_start is ignored (kept so pages opened before
-- this upgrade keep working); tasks start only after admin approval.
create or replace function public.task_create(
  p_title       text,
  p_description text default null,
  p_start       boolean default false,
  p_priority    text default 'medium'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp    public.employees;
  v_err    jsonb;
  v_task   public.employee_tasks;
  v_recent integer;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := coalesce(public.task_caller_error(v_emp), public.task_input_error(p_title, p_description),
                    public.task_priority_error(p_priority));
  if v_err is not null then
    return v_err;
  end if;

  select count(*) into v_recent from public.employee_tasks
   where employee_id = v_emp.id and created_at > now() - interval '10 minutes';
  if v_recent >= 30 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED',
      'message', 'Too many tasks added in a short time. Please wait a few minutes.');
  end if;

  insert into public.employee_tasks (employee_id, title, description, priority, status)
  values (v_emp.id, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), coalesce(p_priority, 'medium'), 'pending')
  returning * into v_task;
  perform public.task_log(v_task, 'submitted', 'employee', null, 'pending');

  return jsonb_build_object('ok', true, 'code', 'SUBMITTED', 'task', to_jsonb(v_task));
end;
$$;

-- Edit title / description / priority of an own task that is still waiting for approval.
create or replace function public.task_update(
  p_task_id     uuid,
  p_title       text,
  p_description text default null,
  p_priority    text default null
)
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

  select * into v_task from public.employee_tasks where id = p_task_id and employee_id = v_emp.id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'TASK_LOCKED',
      'message', 'Only tasks waiting for approval can be edited.', 'task', to_jsonb(v_task));
  end if;
  v_err := coalesce(public.task_input_error(p_title, p_description), public.task_priority_error(p_priority));
  if v_err is not null then
    return v_err;
  end if;

  update public.employee_tasks
     set title = btrim(p_title),
         description = nullif(btrim(coalesce(p_description, '')), ''),
         priority = coalesce(p_priority, priority)
   where id = v_task.id
  returning * into v_task;
  perform public.task_log(v_task, 'edited', 'employee');

  return jsonb_build_object('ok', true, 'code', 'UPDATED', 'task', to_jsonb(v_task));
end;
$$;

-- Withdraw (delete) an own task that is still waiting for approval.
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

  select * into v_task from public.employee_tasks where id = p_task_id and employee_id = v_emp.id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'TASK_LOCKED',
      'message', 'Only tasks waiting for approval can be deleted. Approved, completed and rejected tasks are kept as history.',
      'task', to_jsonb(v_task));
  end if;

  delete from public.employee_tasks where id = v_task.id;
  return jsonb_build_object('ok', true, 'code', 'DELETED', 'task', to_jsonb(v_task));
end;
$$;

-- Tasks start automatically now. Kept so pages opened before this upgrade get
-- a clear message instead of an error.
create or replace function public.task_start(p_task_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('ok', false, 'code', 'AUTO_START',
    'message', 'Tasks now start automatically after admin approval. Please reload the page.');
$$;

-- ONGOING → COMPLETED, then the next Line Up task moves to Ongoing.
create or replace function public.task_complete(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp      public.employees;
  v_err      jsonb;
  v_task     public.employee_tasks;
  v_end      timestamptz;
  v_promoted jsonb;
begin
  select * into v_emp from public.employees where user_id = auth.uid();
  v_err := public.task_caller_error(v_emp);
  if v_err is not null then
    return v_err;
  end if;

  perform public.task_lock_employee(v_emp.id);
  select * into v_task from public.employee_tasks where id = p_task_id and employee_id = v_emp.id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status = 'completed' then
    return jsonb_build_object('ok', true, 'code', 'ALREADY_COMPLETED', 'task', to_jsonb(v_task), 'promoted', '[]'::jsonb);
  end if;
  if v_task.status <> 'ongoing' then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_ONGOING',
      'message', case v_task.status
        when 'pending' then 'This task is still waiting for admin approval.'
        when 'lineup'  then 'This task is in Line Up. It starts automatically when one of your ongoing tasks is completed.'
        else 'This task was rejected by the admin.'
      end,
      'task', to_jsonb(v_task));
  end if;

  v_end := greatest(now(), v_task.started_at);
  update public.employee_tasks
     set status = 'completed',
         completed_at = v_end,
         duration_seconds = floor(extract(epoch from (v_end - v_task.started_at)))::integer
   where id = v_task.id
  returning * into v_task;
  perform public.task_log(v_task, 'completed', 'employee', 'ongoing', 'completed', null, null,
    case
      when v_task.deadline is null then null
      when (v_end at time zone 'Asia/Kolkata')::date <= v_task.deadline then 'Completed on time.'
      else format('Completed %s day(s) after the deadline.', (v_end at time zone 'Asia/Kolkata')::date - v_task.deadline)
    end);

  v_promoted := public.task_fill_slots(v_emp.id);
  return jsonb_build_object('ok', true, 'code', 'COMPLETED', 'task', to_jsonb(v_task), 'promoted', v_promoted);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. ADMIN FUNCTIONS (caller must be an active admin)
-- -----------------------------------------------------------------------------

-- Approve a pending task with a deadline. It goes to ONGOING when the employee
-- has fewer than 3 ongoing tasks, otherwise to LINEUP.
create or replace function public.task_admin_approve(
  p_task_id  uuid,
  p_deadline date,
  p_note     text default null,
  p_priority text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err     jsonb;
  v_owner   uuid;
  v_task    public.employee_tasks;
  v_running integer;
  v_to      text;
begin
  v_err := coalesce(public.task_admin_error(), public.task_deadline_error(p_deadline),
                    public.task_priority_error(p_priority), public.task_note_error(p_note));
  if v_err is not null then
    return v_err;
  end if;

  select employee_id into v_owner from public.employee_tasks where id = p_task_id;
  if v_owner is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  perform public.task_lock_employee(v_owner);
  select * into v_task from public.employee_tasks where id = p_task_id for update;
  if v_task.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'NOT_PENDING',
      'message', case when v_task.status = 'rejected' then 'This task was already rejected.' else 'This task was already approved.' end,
      'task', to_jsonb(v_task));
  end if;
  if not exists (select 1 from public.employees where id = v_owner and is_active) then
    return jsonb_build_object('ok', false, 'code', 'EMPLOYEE_INACTIVE',
      'message', 'This employee account is inactive. Reject the task or reactivate the employee first.', 'task', to_jsonb(v_task));
  end if;

  -- Tasks already waiting in Line Up get a free slot before this new one.
  perform public.task_fill_slots(v_owner);
  select count(*) into v_running from public.employee_tasks where employee_id = v_owner and status = 'ongoing';
  v_to := case when v_running < 3 then 'ongoing' else 'lineup' end;

  update public.employee_tasks
     set status      = v_to,
         deadline    = p_deadline,
         priority    = coalesce(p_priority, priority),
         admin_note  = coalesce(nullif(btrim(coalesce(p_note, '')), ''), admin_note),
         approved_at = now(),
         approved_by = auth.uid(),
         started_at  = case when v_to = 'ongoing' then now() end
   where id = v_task.id
  returning * into v_task;
  perform public.task_log(v_task, 'approved', 'admin', 'pending', v_to, null, p_deadline, p_note);

  return jsonb_build_object(
    'ok', true,
    'code', case when v_to = 'ongoing' then 'APPROVED_ONGOING' else 'APPROVED_LINEUP' end,
    'task', to_jsonb(v_task),
    'ongoing_count', v_running + case when v_to = 'ongoing' then 1 else 0 end
  );
end;
$$;

-- Reject a pending task (the reason is shown to the employee).
create or replace function public.task_admin_reject(p_task_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err  jsonb;
  v_task public.employee_tasks;
begin
  v_err := coalesce(public.task_admin_error(), public.task_note_error(p_reason));
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks where id = p_task_id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'NOT_PENDING',
      'message', case when v_task.status = 'rejected' then 'This task was already rejected.' else 'This task was already approved.' end,
      'task', to_jsonb(v_task));
  end if;

  update public.employee_tasks
     set status = 'rejected',
         rejected_at = now(),
         rejected_by = auth.uid(),
         admin_note = coalesce(nullif(btrim(coalesce(p_reason, '')), ''), admin_note)
   where id = v_task.id
  returning * into v_task;
  perform public.task_log(v_task, 'rejected', 'admin', 'pending', 'rejected', null, null, p_reason);

  return jsonb_build_object('ok', true, 'code', 'REJECTED', 'task', to_jsonb(v_task));
end;
$$;

-- Change the deadline and / or priority of an ONGOING or LINEUP task.
-- Every change is recorded with the old and new value and the reason.
create or replace function public.task_admin_update(
  p_task_id  uuid,
  p_deadline date default null,
  p_priority text default null,
  p_reason   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err      jsonb;
  v_task     public.employee_tasks;
  v_old      public.employee_tasks;
  v_deadline boolean;
  v_priority boolean;
begin
  v_err := coalesce(public.task_admin_error(), public.task_priority_error(p_priority), public.task_note_error(p_reason));
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks where id = p_task_id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;
  if v_task.status not in ('ongoing', 'lineup') then
    return jsonb_build_object('ok', false, 'code', 'NOT_EDITABLE',
      'message', case v_task.status
        when 'pending' then 'Set the deadline while approving this task.'
        else 'The deadline can only be changed for Ongoing and Line Up tasks.'
      end,
      'task', to_jsonb(v_task));
  end if;

  v_deadline := p_deadline is not null and p_deadline is distinct from v_task.deadline;
  v_priority := p_priority is not null and p_priority is distinct from v_task.priority;
  if v_deadline then
    v_err := public.task_deadline_error(p_deadline);
    if v_err is not null then
      return v_err;
    end if;
  end if;
  if not v_deadline and not v_priority then
    return jsonb_build_object('ok', true, 'code', 'UNCHANGED', 'task', to_jsonb(v_task));
  end if;

  v_old := v_task;
  update public.employee_tasks
     set deadline = case when v_deadline then p_deadline else deadline end,
         priority = case when v_priority then p_priority else priority end
   where id = v_task.id
  returning * into v_task;
  if v_deadline then
    perform public.task_log(v_task, 'deadline_changed', 'admin', v_task.status, v_task.status, v_old.deadline, p_deadline, p_reason);
  end if;
  if v_priority then
    perform public.task_log(v_task, 'priority_changed', 'admin', v_task.status, v_task.status, null, null,
      format('Priority %s → %s.%s', initcap(v_old.priority), initcap(p_priority),
             coalesce(' ' || nullif(btrim(coalesce(p_reason, '')), ''), '')));
  end if;

  return jsonb_build_object('ok', true, 'code', 'UPDATED', 'task', to_jsonb(v_task));
end;
$$;

-- Add a comment / instruction for the employee (any status). The latest one
-- is also stored on the task so it shows on the employee's task card.
create or replace function public.task_admin_comment(p_task_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err  jsonb;
  v_task public.employee_tasks;
begin
  v_err := coalesce(public.task_admin_error(), public.task_note_error(p_note, true));
  if v_err is not null then
    return v_err;
  end if;

  select * into v_task from public.employee_tasks where id = p_task_id for update;
  if v_task.id is null then
    return jsonb_build_object('ok', false, 'code', 'TASK_NOT_FOUND', 'message', 'Task not found.');
  end if;

  update public.employee_tasks set admin_note = btrim(p_note) where id = v_task.id returning * into v_task;
  perform public.task_log(v_task, 'comment', 'admin', null, null, null, null, p_note);

  return jsonb_build_object('ok', true, 'code', 'COMMENTED', 'task', to_jsonb(v_task));
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. REPORTING (SECURITY INVOKER: row level security decides what is counted —
--    employees get their own tasks, admins get everyone's)
-- -----------------------------------------------------------------------------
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
    'pending',           count(*) filter (where status = 'pending'),
    'lineup',            count(*) filter (where status = 'lineup'),
    'ongoing',           count(*) filter (where status = 'ongoing'),
    'completed',         count(*) filter (where status = 'completed'),
    'rejected',          count(*) filter (where status = 'rejected'),
    'overdue',           count(*) filter (where status in ('ongoing', 'lineup') and deadline < public.task_today()),
    'completed_on_time', count(*) filter (where status = 'completed' and deadline is not null
                                            and (completed_at at time zone 'Asia/Kolkata')::date <= deadline),
    'completed_late',    count(*) filter (where status = 'completed' and deadline is not null
                                            and (completed_at at time zone 'Asia/Kolkata')::date > deadline),
    'completed_seconds', coalesce(sum(duration_seconds) filter (where status = 'completed'), 0),
    'ongoing_seconds',   coalesce(sum(floor(extract(epoch from (now() - started_at)))) filter (where status = 'ongoing'), 0),
    'server_time',       now()
  )
  from t;
$$;

-- Per-employee task numbers (workload panel: ongoing x/3, completed, overdue).
create or replace function public.task_employee_stats()
returns table (
  employee_id       uuid,
  pending           integer,
  lineup            integer,
  ongoing           integer,
  completed         integer,
  rejected          integer,
  overdue           integer,
  completed_on_time integer,
  completed_late    integer
)
language sql
stable
set search_path = ''
as $$
  select k.employee_id,
         (count(*) filter (where k.status = 'pending'))::integer,
         (count(*) filter (where k.status = 'lineup'))::integer,
         (count(*) filter (where k.status = 'ongoing'))::integer,
         (count(*) filter (where k.status = 'completed'))::integer,
         (count(*) filter (where k.status = 'rejected'))::integer,
         (count(*) filter (where k.status in ('ongoing', 'lineup') and k.deadline < public.task_today()))::integer,
         (count(*) filter (where k.status = 'completed' and k.deadline is not null
                             and (k.completed_at at time zone 'Asia/Kolkata')::date <= k.deadline))::integer,
         (count(*) filter (where k.status = 'completed' and k.deadline is not null
                             and (k.completed_at at time zone 'Asia/Kolkata')::date > k.deadline))::integer
    from public.employee_tasks k
   group by k.employee_id;
$$;

-- Day-by-day history of one employee for the last p_days days (IST).
-- A task belongs to the day its work started (other tasks: the day they were added).
drop function if exists public.task_daily_summary(uuid, integer);
create or replace function public.task_daily_summary(p_employee_id uuid, p_days integer default 30)
returns table (
  task_date         date,
  total             integer,
  pending           integer,
  lineup            integer,
  ongoing           integer,
  completed         integer,
  rejected          integer,
  completed_seconds bigint,
  ongoing_seconds   bigint
)
language sql
stable
set search_path = ''
as $$
  select (coalesce(k.started_at, k.created_at) at time zone 'Asia/Kolkata')::date,
         count(*)::integer,
         (count(*) filter (where k.status = 'pending'))::integer,
         (count(*) filter (where k.status = 'lineup'))::integer,
         (count(*) filter (where k.status = 'ongoing'))::integer,
         (count(*) filter (where k.status = 'completed'))::integer,
         (count(*) filter (where k.status = 'rejected'))::integer,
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
-- 9. PRIVILEGES + ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
revoke all on table public.employee_task_events from anon, authenticated;
grant select on table public.employee_task_events to authenticated;
grant all on table public.employee_task_events to service_role;
alter table public.employee_task_events enable row level security;

-- History of own tasks, or of every task for active admins. Written only by the functions above.
drop policy if exists employee_task_events_select on public.employee_task_events;
create policy employee_task_events_select on public.employee_task_events
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

-- Internal helpers: not callable from the browser.
revoke all on function public.task_lock_employee(uuid) from public, anon, authenticated;
revoke all on function public.task_log(public.employee_tasks, text, text, text, text, date, date, text) from public, anon, authenticated;
revoke all on function public.task_fill_slots(uuid) from public, anon, authenticated;
revoke all on function public.task_admin_error() from public, anon, authenticated;
revoke all on function public.task_priority_error(text) from public, anon, authenticated;
revoke all on function public.task_deadline_error(date) from public, anon, authenticated;
revoke all on function public.task_note_error(text, boolean) from public, anon, authenticated;
-- The trigger takes the lock when service_role writes directly.
grant execute on function public.task_lock_employee(uuid) to service_role;

revoke all on function public.task_today() from public, anon;
revoke all on function public.task_priority_rank(text) from public, anon;
revoke all on function public.task_create(text, text, boolean, text) from public, anon;
revoke all on function public.task_update(uuid, text, text, text) from public, anon;
revoke all on function public.task_delete(uuid) from public, anon;
revoke all on function public.task_start(uuid) from public, anon;
revoke all on function public.task_complete(uuid) from public, anon;
revoke all on function public.task_admin_approve(uuid, date, text, text) from public, anon;
revoke all on function public.task_admin_reject(uuid, text) from public, anon;
revoke all on function public.task_admin_update(uuid, date, text, text) from public, anon;
revoke all on function public.task_admin_comment(uuid, text) from public, anon;
revoke all on function public.task_overview(uuid, date, text) from public, anon;
revoke all on function public.task_employee_stats() from public, anon;
revoke all on function public.task_daily_summary(uuid, integer) from public, anon;

grant execute on function public.task_today() to authenticated, service_role;
grant execute on function public.task_priority_rank(text) to authenticated, service_role;
grant execute on function public.task_create(text, text, boolean, text) to authenticated;
grant execute on function public.task_update(uuid, text, text, text) to authenticated;
grant execute on function public.task_delete(uuid) to authenticated;
grant execute on function public.task_start(uuid) to authenticated;
grant execute on function public.task_complete(uuid) to authenticated;
grant execute on function public.task_admin_approve(uuid, date, text, text) to authenticated;
grant execute on function public.task_admin_reject(uuid, text) to authenticated;
grant execute on function public.task_admin_update(uuid, date, text, text) to authenticated;
grant execute on function public.task_admin_comment(uuid, text) to authenticated;
grant execute on function public.task_overview(uuid, date, text) to authenticated, service_role;
grant execute on function public.task_employee_stats() to authenticated, service_role;
grant execute on function public.task_daily_summary(uuid, integer) to authenticated, service_role;
