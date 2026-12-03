-- =============================================================================
--  PQ ATTENDANCE — Supabase / PostgreSQL schema
--  M. Suresh Jewellery Pvt. Ltd. · SEEPZ, Andheri East, Mumbai 400096
--
--  Run this whole file once in the Supabase SQL Editor (or `supabase db push`).
--  It is idempotent: re-running it updates functions/policies without data loss.
--
--  Security model
--  ─────────────
--  • Every table has Row Level Security enabled.
--  • Employees can only READ their own profile, attendance and location logs.
--  • Nobody (not even admins) can INSERT/UPDATE/DELETE attendance directly
--    through the API. Attendance is written only by SECURITY DEFINER functions:
--      - record_punch()            → employee Punch In / Punch Out (server-side
--                                    geofence + accuracy + freshness checks,
--                                    server timestamps, Asia/Kolkata date)
--      - admin_save_attendance()   → admin correction (mandatory reason)
--      - admin_delete_attendance() → admin removal   (mandatory reason)
--  • Every admin change is written to attendance_audit_logs by a trigger.
--    Audit rows are immutable.
--  • Employee accounts are created / reset / (de)activated only by the
--    server-side API (Vercel functions) using the service-role key.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABLES
-- -----------------------------------------------------------------------------

-- Office / geofence configuration (exactly one row, id = 1)
create table if not exists public.office_settings (
  id                  smallint primary key default 1,
  company_name        text not null default 'M. Suresh Jewellery Pvt. Ltd.',
  office_name         text not null default 'SEEPZ Office',
  address             text not null default 'SEEPZ, Andheri East, Mumbai, Maharashtra 400096, India',
  latitude            double precision not null,
  longitude           double precision not null,
  radius_m            integer not null default 100,
  max_accuracy_m      integer not null default 50,
  max_location_age_s  integer not null default 120,
  work_start_time     time not null default '10:00',
  work_end_time       time not null default '19:00',
  late_grace_minutes  integer not null default 15,
  weekly_off_days     smallint[] not null default '{0}',   -- 0 = Sunday … 6 = Saturday
  updated_at          timestamptz not null default now(),
  updated_by          uuid references auth.users (id) on delete set null,
  constraint office_settings_singleton    check (id = 1),
  constraint office_settings_latitude     check (latitude between -90 and 90),
  constraint office_settings_longitude    check (longitude between -180 and 180),
  constraint office_settings_radius       check (radius_m between 10 and 2000),
  constraint office_settings_accuracy     check (max_accuracy_m between 5 and 500),
  constraint office_settings_location_age check (max_location_age_s between 0 and 3600),
  constraint office_settings_grace        check (late_grace_minutes between 0 and 240),
  constraint office_settings_work_hours   check (work_end_time > work_start_time),
  constraint office_settings_weekly_off   check (weekly_off_days <@ array[0,1,2,3,4,5,6]::smallint[]),
  constraint office_settings_text_len     check (char_length(company_name) <= 120
                                                 and char_length(office_name) <= 120
                                                 and char_length(address) <= 300)
);

-- Employees (linked 1:1 to a Supabase Auth user)
create table if not exists public.employees (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid unique references auth.users (id) on delete set null,
  employee_code    text not null unique,
  full_name        text not null,
  email            text,
  phone            text,
  department       text,
  designation      text,
  date_of_joining  date,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint employees_code_format  check (employee_code ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
  constraint employees_name_len     check (char_length(btrim(full_name)) between 2 and 100),
  constraint employees_email_format check (email is null or email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  constraint employees_phone_format check (phone is null or phone ~ '^[0-9+() -]{7,20}$'),
  constraint employees_dept_len     check (department is null or char_length(department) <= 60),
  constraint employees_desig_len    check (designation is null or char_length(designation) <= 60)
);

-- Administrators (linked 1:1 to a Supabase Auth user)
create table if not exists public.admin_users (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null,
  email       text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Daily attendance: one row per employee per day (Asia/Kolkata date)
create table if not exists public.attendance (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete restrict,
  attendance_date       date not null,
  punch_in_at           timestamptz,
  punch_in_latitude     double precision,
  punch_in_longitude    double precision,
  punch_in_accuracy_m   double precision,
  punch_in_distance_m   double precision,
  punch_in_source       text,
  punch_out_at          timestamptz,
  punch_out_latitude    double precision,
  punch_out_longitude   double precision,
  punch_out_accuracy_m  double precision,
  punch_out_distance_m  double precision,
  punch_out_source      text,
  work_minutes          integer,
  is_late               boolean not null default false,
  is_corrected          boolean not null default false,
  correction_reason     text,
  corrected_by          uuid references auth.users (id) on delete set null,
  corrected_at          timestamptz,
  remarks               text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint attendance_one_per_day  unique (employee_id, attendance_date),
  constraint attendance_in_required  check (punch_out_at is null or punch_in_at is not null),
  constraint attendance_out_after_in check (punch_out_at is null or punch_out_at > punch_in_at),
  constraint attendance_in_source    check (punch_in_source is null or punch_in_source in ('gps', 'admin')),
  constraint attendance_out_source   check (punch_out_source is null or punch_out_source in ('gps', 'admin')),
  constraint attendance_remarks_len  check (remarks is null or char_length(remarks) <= 500)
);
create index if not exists attendance_date_idx on public.attendance (attendance_date);

-- Every Punch In / Punch Out attempt (accepted or rejected) with GPS evidence
create table if not exists public.attendance_location_logs (
  id                  bigint generated always as identity primary key,
  employee_id         uuid references public.employees (id) on delete set null,
  user_id             uuid,
  action              text not null,
  latitude            double precision,
  longitude           double precision,
  accuracy_m          double precision,
  distance_m          double precision,
  device_captured_at  timestamptz,
  server_time         timestamptz not null default now(),
  accepted            boolean not null,
  result_code         text not null,
  flags               text[] not null default '{}',
  ip_address          text,
  user_agent          text,
  attendance_id       uuid references public.attendance (id) on delete set null,
  constraint location_logs_action check (action in ('in', 'out'))
);
create index if not exists location_logs_employee_time_idx on public.attendance_location_logs (employee_id, server_time desc);
create index if not exists location_logs_time_idx on public.attendance_location_logs (server_time desc);

-- Company holidays (excluded from absent-day calculations)
create table if not exists public.holidays (
  id            uuid primary key default gen_random_uuid(),
  holiday_date  date not null unique,
  name          text not null,
  created_at    timestamptz not null default now(),
  created_by    uuid default auth.uid() references auth.users (id) on delete set null,
  constraint holidays_name_len check (char_length(btrim(name)) between 2 and 80)
);

-- Immutable audit trail of every admin change
-- (no foreign keys on purpose: audit rows must survive deletions untouched)
create table if not exists public.attendance_audit_logs (
  id               bigint generated always as identity primary key,
  entity_type      text not null,
  entity_id        text,
  employee_id      uuid,
  attendance_date  date,
  action           text not null,
  reason           text not null,
  old_data         jsonb,
  new_data         jsonb,
  changed_by       uuid,
  changed_by_name  text,
  source           text not null default 'admin',
  created_at       timestamptz not null default now(),
  constraint audit_entity check (entity_type in ('attendance', 'employee', 'office_settings', 'holiday')),
  constraint audit_action check (action in ('create', 'update', 'delete', 'activate', 'deactivate', 'password_reset')),
  constraint audit_reason check (char_length(btrim(reason)) >= 3)
);
create index if not exists audit_logs_time_idx on public.attendance_audit_logs (created_at desc);
create index if not exists audit_logs_employee_idx on public.attendance_audit_logs (employee_id, created_at desc);

-- Default office settings (M. Suresh Jewellery, SEEPZ)
insert into public.office_settings (id, latitude, longitude, radius_m)
values (1, 19.1232245, 72.8764886, 100)
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- 2. HELPER FUNCTIONS
-- -----------------------------------------------------------------------------

-- Is the current user an active administrator?
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users a
    where a.user_id = auth.uid() and a.is_active
  );
$$;

-- Employee id of the current user (null when not an employee)
create or replace function public.my_employee_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.id from public.employees e where e.user_id = auth.uid();
$$;

-- Great-circle distance in metres (haversine, mean Earth radius)
create or replace function public.distance_m(
  lat1 double precision, lon1 double precision,
  lat2 double precision, lon2 double precision
)
returns double precision
language sql
immutable
strict
set search_path = ''
as $$
  select 2 * 6371008.8 * asin(least(1.0, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)
  )));
$$;

-- Authoritative server clock + today's date in Asia/Kolkata
create or replace function public.get_server_context()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'server_time', now(),
    'today', (now() at time zone 'Asia/Kolkata')::date,
    'timezone', 'Asia/Kolkata'
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. TRIGGERS
-- -----------------------------------------------------------------------------

create or replace function public.tg_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists employees_set_updated_at on public.employees;
create trigger employees_set_updated_at
  before update on public.employees
  for each row execute function public.tg_set_updated_at();

-- Office settings: stamp who/when
create or replace function public.tg_office_settings_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.id := 1;
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

drop trigger if exists office_settings_stamp on public.office_settings;
create trigger office_settings_stamp
  before update on public.office_settings
  for each row execute function public.tg_office_settings_stamp();

-- Attendance: derive working minutes and late flag
create or replace function public.tg_attendance_compute()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.office_settings;
begin
  if new.punch_in_at is not null and new.punch_out_at is not null then
    new.work_minutes := floor(extract(epoch from (new.punch_out_at - new.punch_in_at)) / 60)::integer;
  else
    new.work_minutes := null;
  end if;

  if tg_op = 'INSERT' or new.punch_in_at is distinct from old.punch_in_at then
    select * into s from public.office_settings where id = 1;
    new.is_late := coalesce(
      new.punch_in_at is not null
      and (new.punch_in_at at time zone 'Asia/Kolkata')::time
          > s.work_start_time + make_interval(mins => s.late_grace_minutes),
      false
    );
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists attendance_compute on public.attendance;
create trigger attendance_compute
  before insert or update on public.attendance
  for each row execute function public.tg_attendance_compute();

-- Generic audit trigger (attendance, office settings, holidays).
-- Employee punches (app.change_source = 'punch') are logged separately in
-- attendance_location_logs and are not admin changes.
create or replace function public.tg_audit_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text := coalesce(nullif(current_setting('app.change_source', true), ''), 'direct');
  v_reason text := nullif(btrim(current_setting('app.audit_reason', true)), '');
  v_actor  uuid := auth.uid();
  v_row    jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_entity text := case tg_table_name
                     when 'attendance' then 'attendance'
                     when 'office_settings' then 'office_settings'
                     else 'holiday'
                   end;
begin
  if tg_table_name = 'attendance' and v_source = 'punch' then
    return null;
  end if;

  insert into public.attendance_audit_logs (
    entity_type, entity_id, employee_id, attendance_date, action, reason,
    old_data, new_data, changed_by, changed_by_name, source
  ) values (
    v_entity,
    v_row ->> 'id',
    case when v_entity = 'attendance' then (v_row ->> 'employee_id')::uuid end,
    case when v_entity = 'attendance' then (v_row ->> 'attendance_date')::date
         when v_entity = 'holiday' then (v_row ->> 'holiday_date')::date end,
    case tg_op when 'INSERT' then 'create' when 'UPDATE' then 'update' else 'delete' end,
    coalesce(v_reason, case v_entity
                         when 'office_settings' then 'Office settings updated'
                         when 'holiday' then 'Holiday list updated'
                         else 'Direct database change'
                       end),
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end,
    v_actor,
    (select a.full_name from public.admin_users a where a.user_id = v_actor),
    v_source
  );
  return null;
end;
$$;

drop trigger if exists attendance_audit on public.attendance;
create trigger attendance_audit
  after insert or update or delete on public.attendance
  for each row execute function public.tg_audit_change();

drop trigger if exists office_settings_audit on public.office_settings;
create trigger office_settings_audit
  after update on public.office_settings
  for each row execute function public.tg_audit_change();

drop trigger if exists holidays_audit on public.holidays;
create trigger holidays_audit
  after insert or update or delete on public.holidays
  for each row execute function public.tg_audit_change();

-- Audit rows can never be edited or removed through normal SQL
create or replace function public.tg_audit_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Audit log entries are immutable' using errcode = '42501';
end;
$$;

drop trigger if exists audit_logs_immutable on public.attendance_audit_logs;
create trigger audit_logs_immutable
  before update or delete on public.attendance_audit_logs
  for each row execute function public.tg_audit_immutable();

-- -----------------------------------------------------------------------------
-- 4. EMPLOYEE PUNCH (server-side GPS verification)
-- -----------------------------------------------------------------------------
-- The browser only supplies raw readings (lat, lng, accuracy, capture time).
-- Everything that decides acceptance happens here, on the database server:
--   • identity from the JWT (auth.uid()), never from the request body
--   • active-employee check
--   • rate limiting (15 attempts / 5 min)
--   • duplicate / ordering rules (one IN, one OUT, OUT only after IN)
--   • coordinate sanity, accuracy threshold, reading freshness
--   • haversine distance against the configured office location
--   • timestamps from now() and date from Asia/Kolkata
--   • every attempt is logged with coordinates, accuracy, IP and user agent
-- Rejections return {ok:false, code, message} instead of raising, so the
-- rejected attempt is still committed to attendance_location_logs.
create or replace function public.record_punch(
  p_action      text,
  p_latitude    double precision,
  p_longitude   double precision,
  p_accuracy    double precision,
  p_captured_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_now       timestamptz := now();
  v_today     date := (now() at time zone 'Asia/Kolkata')::date;
  v_emp       public.employees;
  v_set       public.office_settings;
  v_att       public.attendance;
  v_has_row   boolean := false;
  v_distance  double precision;
  v_code      text;
  v_flags     text[] := '{}';
  v_headers   jsonb;
  v_ip        text;
  v_ua        text;
  v_recent    integer;
  v_last      record;
  v_message   text;
  v_coords_ok boolean;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED',
      'message', 'Your session has expired. Please log in again.');
  end if;

  if p_action is null or p_action not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTION', 'message', 'Invalid punch action.');
  end if;

  select * into v_emp from public.employees where user_id = v_uid;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE_PROFILE',
      'message', 'No employee profile is linked to this account. Contact the administrator.');
  end if;
  if not v_emp.is_active then
    return jsonb_build_object('ok', false, 'code', 'EMPLOYEE_INACTIVE',
      'message', 'Your account is deactivated. Contact the administrator.');
  end if;

  select * into v_set from public.office_settings where id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'SETTINGS_MISSING',
      'message', 'Office location is not configured. Contact the administrator.');
  end if;

  -- Request metadata forwarded by the Supabase API gateway
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := null;
  end;
  v_ua := left(v_headers ->> 'user-agent', 400);
  v_ip := left(nullif(btrim(split_part(
            coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'x-real-ip', ''), ',', 1)), ''), 64);

  -- Serialise punches of the same employee (no race-condition duplicates)
  perform pg_advisory_xact_lock(hashtext('pq_punch:' || v_emp.id::text));

  v_coords_ok := p_latitude between -90 and 90
             and p_longitude between -180 and 180
             and not (p_latitude = 0 and p_longitude = 0);
  if coalesce(v_coords_ok, false) then
    v_distance := public.distance_m(p_latitude, p_longitude, v_set.latitude, v_set.longitude);
  end if;

  -- (a) rate limit
  select count(*) into v_recent
    from public.attendance_location_logs
   where employee_id = v_emp.id and server_time > v_now - interval '5 minutes';
  if v_recent >= 15 then
    v_code := 'TOO_MANY_ATTEMPTS';
  end if;

  -- (b) attendance state rules
  if v_code is null then
    select * into v_att from public.attendance
     where employee_id = v_emp.id and attendance_date = v_today
     for update;
    v_has_row := found;

    if p_action = 'in' then
      if v_has_row then
        v_code := 'ALREADY_PUNCHED_IN';
      end if;
    else
      if not v_has_row or v_att.punch_in_at is null then
        v_code := 'NOT_PUNCHED_IN';
      elsif v_att.punch_out_at is not null then
        v_code := 'ALREADY_PUNCHED_OUT';
      elsif v_now - v_att.punch_in_at < interval '1 minute' then
        v_code := 'PUNCH_OUT_TOO_SOON';
      end if;
    end if;
  end if;

  -- (c) GPS reading quality
  if v_code is null and not coalesce(v_coords_ok, false) then
    v_code := 'INVALID_COORDINATES';
  end if;
  if v_code is null and (p_accuracy is null or p_accuracy <= 0) then
    v_code := 'INVALID_ACCURACY';
  end if;
  if v_code is null and p_accuracy > v_set.max_accuracy_m then
    v_code := 'LOW_ACCURACY';
  end if;
  if v_code is null and v_set.max_location_age_s > 0 and (
       p_captured_at is null
       or abs(extract(epoch from (v_now - p_captured_at))) > v_set.max_location_age_s) then
    v_code := 'STALE_LOCATION';
  end if;

  -- (d) geofence
  if v_code is null and v_distance > v_set.radius_m then
    v_code := 'OUTSIDE_RADIUS';
  end if;

  -- Heuristic spoofing indicators (flag only; reviewed by admins)
  if p_latitude = v_set.latitude and p_longitude = v_set.longitude then
    v_flags := v_flags || 'EXACT_OFFICE_COORDINATES'::text;
  end if;
  if p_accuracy > 0 and p_accuracy < 1 then
    v_flags := v_flags || 'UNREALISTIC_ACCURACY'::text;
  end if;
  if coalesce(v_coords_ok, false) then
    select l.latitude, l.longitude, l.server_time into v_last
      from public.attendance_location_logs l
     where l.employee_id = v_emp.id and l.latitude is not null
       and l.server_time > v_now - interval '30 minutes'
     order by l.server_time desc
     limit 1;
    if found then
      if public.distance_m(p_latitude, p_longitude, v_last.latitude, v_last.longitude) > 2000
         and public.distance_m(p_latitude, p_longitude, v_last.latitude, v_last.longitude)
             / greatest(extract(epoch from (v_now - v_last.server_time)), 1) > 70 then  -- > 250 km/h
        v_flags := v_flags || 'IMPOSSIBLE_TRAVEL'::text;
      end if;
    end if;
  end if;

  -- (e) record attendance
  if v_code is null then
    perform set_config('app.change_source', 'punch', true);
    if p_action = 'in' then
      begin
        insert into public.attendance (
          employee_id, attendance_date, punch_in_at,
          punch_in_latitude, punch_in_longitude, punch_in_accuracy_m, punch_in_distance_m, punch_in_source
        ) values (
          v_emp.id, v_today, v_now,
          p_latitude, p_longitude, p_accuracy, round(v_distance::numeric, 1), 'gps'
        )
        returning * into v_att;
        v_code := 'SUCCESS';
      exception when unique_violation then
        v_code := 'ALREADY_PUNCHED_IN';
      end;
    else
      update public.attendance
         set punch_out_at         = v_now,
             punch_out_latitude   = p_latitude,
             punch_out_longitude  = p_longitude,
             punch_out_accuracy_m = p_accuracy,
             punch_out_distance_m = round(v_distance::numeric, 1),
             punch_out_source     = 'gps'
       where id = v_att.id
      returning * into v_att;
      v_code := 'SUCCESS';
    end if;
  end if;

  insert into public.attendance_location_logs (
    employee_id, user_id, action, latitude, longitude, accuracy_m, distance_m,
    device_captured_at, server_time, accepted, result_code, flags, ip_address, user_agent, attendance_id
  ) values (
    v_emp.id, v_uid, p_action,
    case when coalesce(v_coords_ok, false) then p_latitude end,
    case when coalesce(v_coords_ok, false) then p_longitude end,
    case when p_accuracy between 0 and 1000000 then p_accuracy end,
    round(v_distance::numeric, 1),
    p_captured_at, v_now, v_code = 'SUCCESS', v_code, v_flags, v_ip, v_ua,
    case when v_code = 'SUCCESS' then v_att.id end
  );

  v_message := case v_code
    when 'SUCCESS' then case p_action when 'in' then 'Punch In recorded successfully.'
                                      else 'Punch Out recorded successfully.' end
    when 'OUTSIDE_RADIUS' then format(
      'You are %s m away from the office. Attendance is allowed only within %s m.',
      round(v_distance)::bigint, v_set.radius_m)
    when 'LOW_ACCURACY' then format(
      'GPS accuracy is too low (±%s m). Required: ±%s m or better. Move to an open area or near a window and try again.',
      round(p_accuracy)::bigint, v_set.max_accuracy_m)
    when 'STALE_LOCATION' then
      'Your location reading is outdated or your device clock is wrong. Refresh your location and try again.'
    when 'INVALID_COORDINATES' then 'Invalid GPS coordinates were received. Please refresh your location.'
    when 'INVALID_ACCURACY' then 'GPS accuracy information is missing. Please refresh your location.'
    when 'ALREADY_PUNCHED_IN' then 'You have already punched in today.'
    when 'ALREADY_PUNCHED_OUT' then 'You have already punched out today.'
    when 'NOT_PUNCHED_IN' then 'You must punch in before you can punch out.'
    when 'PUNCH_OUT_TOO_SOON' then 'Punch Out is allowed only after at least 1 minute from Punch In.'
    when 'TOO_MANY_ATTEMPTS' then 'Too many attempts. Please wait a few minutes and try again.'
    else 'Attendance could not be recorded.'
  end;

  return jsonb_build_object(
    'ok',              v_code = 'SUCCESS',
    'code',            v_code,
    'message',         v_message,
    'action',          p_action,
    'distance_m',      round(v_distance::numeric, 1),
    'radius_m',        v_set.radius_m,
    'accuracy_m',      round(p_accuracy::numeric, 1),
    'max_accuracy_m',  v_set.max_accuracy_m,
    'server_time',     v_now,
    'attendance_date', v_today,
    'attendance',      case when v_code = 'SUCCESS' then to_jsonb(v_att) end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. ADMIN ATTENDANCE CORRECTIONS (mandatory reason, fully audited)
-- -----------------------------------------------------------------------------
create or replace function public.admin_save_attendance(
  p_employee_id     uuid,
  p_attendance_date date,
  p_punch_in_at     timestamptz,
  p_punch_out_at    timestamptz,
  p_reason          text,
  p_remarks         text default null
)
returns public.attendance
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old    public.attendance;
  v_row    public.attendance;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can modify attendance.' using errcode = '42501';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'A reason of at least 5 characters is required.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Reason must be 500 characters or fewer.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.employees where id = p_employee_id) then
    raise exception 'Employee not found.' using errcode = '22023';
  end if;
  if p_attendance_date is null or p_attendance_date > v_today then
    raise exception 'Attendance date cannot be in the future.' using errcode = '22023';
  end if;
  if p_punch_in_at is null then
    raise exception 'Punch In time is required.' using errcode = '22023';
  end if;
  if (p_punch_in_at at time zone 'Asia/Kolkata')::date <> p_attendance_date then
    raise exception 'Punch In must fall on the attendance date (IST).' using errcode = '22023';
  end if;
  if p_punch_in_at > now() then
    raise exception 'Punch In time cannot be in the future.' using errcode = '22023';
  end if;
  if p_punch_out_at is not null then
    if p_punch_out_at <= p_punch_in_at then
      raise exception 'Punch Out must be after Punch In.' using errcode = '22023';
    end if;
    if p_punch_out_at > now() then
      raise exception 'Punch Out time cannot be in the future.' using errcode = '22023';
    end if;
    if p_punch_out_at - p_punch_in_at > interval '20 hours' then
      raise exception 'A shift cannot be longer than 20 hours.' using errcode = '22023';
    end if;
  end if;

  perform set_config('app.change_source', 'admin', true);
  perform set_config('app.audit_reason', v_reason, true);

  select * into v_old from public.attendance
   where employee_id = p_employee_id and attendance_date = p_attendance_date
   for update;

  if found then
    update public.attendance a
       set punch_in_at          = p_punch_in_at,
           punch_in_source      = case when a.punch_in_at is distinct from p_punch_in_at then 'admin' else a.punch_in_source end,
           punch_out_at         = p_punch_out_at,
           punch_out_source     = case when p_punch_out_at is null then null
                                       when a.punch_out_at is distinct from p_punch_out_at then 'admin'
                                       else a.punch_out_source end,
           punch_out_latitude   = case when p_punch_out_at is null then null else a.punch_out_latitude end,
           punch_out_longitude  = case when p_punch_out_at is null then null else a.punch_out_longitude end,
           punch_out_accuracy_m = case when p_punch_out_at is null then null else a.punch_out_accuracy_m end,
           punch_out_distance_m = case when p_punch_out_at is null then null else a.punch_out_distance_m end,
           is_corrected         = true,
           correction_reason    = v_reason,
           corrected_by         = auth.uid(),
           corrected_at         = now(),
           remarks              = nullif(btrim(coalesce(p_remarks, '')), '')
     where a.id = v_old.id
    returning * into v_row;
  else
    insert into public.attendance (
      employee_id, attendance_date, punch_in_at, punch_in_source, punch_out_at, punch_out_source,
      is_corrected, correction_reason, corrected_by, corrected_at, remarks
    ) values (
      p_employee_id, p_attendance_date, p_punch_in_at, 'admin',
      p_punch_out_at, case when p_punch_out_at is not null then 'admin' end,
      true, v_reason, auth.uid(), now(), nullif(btrim(coalesce(p_remarks, '')), '')
    )
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

create or replace function public.admin_delete_attendance(
  p_attendance_id uuid,
  p_reason        text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.is_admin() then
    raise exception 'Only administrators can modify attendance.' using errcode = '42501';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'A reason of at least 5 characters is required.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Reason must be 500 characters or fewer.' using errcode = '22023';
  end if;

  perform set_config('app.change_source', 'admin', true);
  perform set_config('app.audit_reason', v_reason, true);

  delete from public.attendance where id = p_attendance_id;
  if not found then
    raise exception 'Attendance record not found.' using errcode = '22023';
  end if;
  return true;
end;
$$;

-- Revoke all sessions of a user (used by the server API after a password
-- reset or deactivation). Callable by the service role only.
create or replace function public.revoke_user_sessions(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean := true;
begin
  begin
    delete from auth.refresh_tokens where user_id = p_user_id::text;
  exception when others then
    v_ok := false;
  end;
  begin
    delete from auth.sessions where user_id = p_user_id;
  exception when others then
    v_ok := false;
  end;
  return v_ok;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. PRIVILEGES
-- -----------------------------------------------------------------------------
-- Anonymous visitors get nothing.
revoke all on table
  public.office_settings, public.employees, public.admin_users, public.attendance,
  public.attendance_location_logs, public.holidays, public.attendance_audit_logs
from anon;

-- Signed-in users: read-only, except settings/holidays (RLS limits to admins).
revoke all on table
  public.office_settings, public.employees, public.admin_users, public.attendance,
  public.attendance_location_logs, public.holidays, public.attendance_audit_logs
from authenticated;
grant select on table
  public.office_settings, public.employees, public.admin_users, public.attendance,
  public.attendance_location_logs, public.holidays, public.attendance_audit_logs
to authenticated;
grant update on table public.office_settings to authenticated;
grant insert, update, delete on table public.holidays to authenticated;

-- Server-side API (service role) manages employees and writes audit entries.
grant all on table
  public.office_settings, public.employees, public.admin_users, public.attendance,
  public.attendance_location_logs, public.holidays, public.attendance_audit_logs
to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Functions
revoke all on function public.is_admin() from public, anon;
revoke all on function public.my_employee_id() from public, anon;
revoke all on function public.distance_m(double precision, double precision, double precision, double precision) from public, anon;
revoke all on function public.get_server_context() from public, anon;
revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz) from public, anon;
revoke all on function public.admin_save_attendance(uuid, date, timestamptz, timestamptz, text, text) from public, anon;
revoke all on function public.admin_delete_attendance(uuid, text) from public, anon;
revoke all on function public.revoke_user_sessions(uuid) from public, anon, authenticated;
revoke all on function public.tg_set_updated_at() from public, anon, authenticated;
revoke all on function public.tg_office_settings_stamp() from public, anon, authenticated;
revoke all on function public.tg_attendance_compute() from public, anon, authenticated;
revoke all on function public.tg_audit_change() from public, anon, authenticated;
revoke all on function public.tg_audit_immutable() from public, anon, authenticated;

grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.my_employee_id() to authenticated, service_role;
grant execute on function public.distance_m(double precision, double precision, double precision, double precision) to authenticated, service_role;
grant execute on function public.get_server_context() to authenticated, service_role;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz) to authenticated;
grant execute on function public.admin_save_attendance(uuid, date, timestamptz, timestamptz, text, text) to authenticated;
grant execute on function public.admin_delete_attendance(uuid, text) to authenticated;
grant execute on function public.revoke_user_sessions(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
alter table public.office_settings          enable row level security;
alter table public.employees                enable row level security;
alter table public.admin_users              enable row level security;
alter table public.attendance               enable row level security;
alter table public.attendance_location_logs enable row level security;
alter table public.holidays                 enable row level security;
alter table public.attendance_audit_logs    enable row level security;

-- office_settings: everyone signed in may read (needed to show distance); admins update
drop policy if exists office_settings_select on public.office_settings;
create policy office_settings_select on public.office_settings
  for select to authenticated using (true);

drop policy if exists office_settings_update_admin on public.office_settings;
create policy office_settings_update_admin on public.office_settings
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- employees: own profile, or admin sees all (writes only via service-role API)
drop policy if exists employees_select on public.employees;
create policy employees_select on public.employees
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

-- admin_users: own row, or admins see all
drop policy if exists admin_users_select on public.admin_users;
create policy admin_users_select on public.admin_users
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

-- attendance: own rows, or admin sees all (writes only via functions)
drop policy if exists attendance_select on public.attendance;
create policy attendance_select on public.attendance
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

-- location logs: own rows, or admin sees all
drop policy if exists location_logs_select on public.attendance_location_logs;
create policy location_logs_select on public.attendance_location_logs
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

-- holidays: everyone signed in reads; admins manage
drop policy if exists holidays_select on public.holidays;
create policy holidays_select on public.holidays
  for select to authenticated using (true);

drop policy if exists holidays_insert_admin on public.holidays;
create policy holidays_insert_admin on public.holidays
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists holidays_update_admin on public.holidays;
create policy holidays_update_admin on public.holidays
  for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists holidays_delete_admin on public.holidays;
create policy holidays_delete_admin on public.holidays
  for delete to authenticated using ((select public.is_admin()));

-- audit logs: admins only, read-only
drop policy if exists audit_logs_select_admin on public.attendance_audit_logs;
create policy audit_logs_select_admin on public.attendance_audit_logs
  for select to authenticated using ((select public.is_admin()));

-- -----------------------------------------------------------------------------
-- 8. REALTIME (admin dashboard live updates; RLS still applies)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendance'
     ) then
    alter publication supabase_realtime add table public.attendance;
  end if;
end;
$$;

-- =============================================================================
-- FIRST ADMIN (run separately after creating the user in Authentication → Users,
-- or use `npm run create-admin`):
--
--   insert into public.admin_users (user_id, full_name, email)
--   select id, 'Administrator', email from auth.users where email = 'admin@yourcompany.com'
--   on conflict (user_id) do update set is_active = true;
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 9. GUARD FOR RE-RUNS AFTER THE DEVICE-BINDING MIGRATION
-- -----------------------------------------------------------------------------
-- If 20261203000000_device_binding.sql is installed, record_punch has a 6th
-- parameter (p_device_token). Re-running this file recreates the old 5-argument
-- version above; drop it again so it can never bypass device verification.
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'record_punch' and p.pronargs = 6
  ) then
    drop function if exists public.record_punch(text, double precision, double precision, double precision, timestamptz);
  end if;
end;
$$;