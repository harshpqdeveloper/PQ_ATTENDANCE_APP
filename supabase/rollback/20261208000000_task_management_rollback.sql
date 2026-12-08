-- Removes Task Management (20261208000000_task_management.sql).
-- WARNING: this permanently deletes every employee task and its time history.
-- Attendance, punches, devices and location logs are not touched.
do $$
begin
  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'employee_tasks'
  ) then
    alter publication supabase_realtime drop table public.employee_tasks;
  end if;
end;
$$;
drop function if exists public.task_daily_summary(uuid, integer);
drop function if exists public.task_overview(uuid, date, text);
drop function if exists public.task_delete(uuid);
drop function if exists public.task_update(uuid, text, text);
drop function if exists public.task_complete(uuid);
drop function if exists public.task_start(uuid);
drop function if exists public.task_create(text, text, boolean);
drop function if exists public.task_ongoing_error(public.employee_tasks);
drop table if exists public.employee_tasks;
drop function if exists public.task_caller_error(public.employees);
drop function if exists public.task_input_error(text, text);
drop function if exists public.tg_employee_tasks_guard();
