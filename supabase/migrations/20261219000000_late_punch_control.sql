-- =============================================================================
-- PQ ATTENDANCE — monthly late punch-in control
-- =============================================================================
-- Rule (server side, Asia/Kolkata):
--   * Reporting time = office_settings.work_start_time (10:00) + grace
--     late_grace_minutes (15). Punch In at or before 10:15 (10:15:59 included —
--     whole minutes, as shown in the app) is ON TIME; from 10:16 it is LATE.
--   * Every employee may be late on 3 different dates per calendar month.
--     Late days 1–3: the punch is recorded normally, with a warning.
--   * From the 4th late date of the month: NO attendance is recorded. A
--     pending "late punch-in request" is created instead; attendance is written
--     only if an administrator approves it (at the original punch time).
--   * The count is the number of DATES this month with a late Punch In in
--     attendance (attendance has one row per employee per day, so repeated
--     attempts on one date can never count twice). A new month starts at 0:
--     nothing is deleted, the count simply looks only at the current month.
--
-- What changes:
--   * New table late_punch_requests (+ RLS, realtime) and functions
--     admin_decide_late_request, my_late_punch_summary, admin_late_punch_requests.
--   * record_punch: same GPS / geofence / state checks as before; only a late
--     Punch In beyond the allowance is turned into a request.
--   * submit_attendance_request (GPS-failed photo): refuses a second Punch In
--     route while today's late request is pending / rejected; allows Punch Out
--     while it is pending; records lateness so the administrator sees it.
--   * tg_attendance_compute: the late flag uses whole minutes (10:15:30 = on
--     time). Existing rows are NOT recalculated.
--   * attendance_requests gains two nullable columns (late_minutes,
--     late_days_before). The audit-log entity check gains 'late_punch_request'.
--
-- Data: no attendance, employee, settings, log or audit rows are changed.
--
-- Run in the Supabase SQL Editor (all at once). Safe to re-run.
-- Needs 20261218000000_photo_attendance_requests.sql to be installed already.
-- Undo: see the note at the end of this file.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ALLOWED VALUES (supersets of the current checks; no row changes)
-- -----------------------------------------------------------------------------
alter table public.attendance_audit_logs drop constraint if exists audit_entity;
alter table public.attendance_audit_logs add constraint audit_entity
  check (entity_type in ('attendance', 'employee', 'office_settings', 'holiday', 'device', 'office', 'office_network',
                         'attendance_request', 'late_punch_request'));

-- Lateness of a GPS-failed photo Punch In request (shown to the administrator).
alter table public.attendance_requests add column if not exists late_minutes integer;
alter table public.attendance_requests add column if not exists late_days_before integer;

-- -----------------------------------------------------------------------------
-- 2. THE LATE RULE (one definition, used everywhere)
-- -----------------------------------------------------------------------------
-- Late days allowed per calendar month without administrator approval.
create or replace function public.late_allowance_per_month()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 3;
$$;

-- Late = the IST minute of the Punch In is after reporting time + grace.
-- 10:00 + 15: 10:15:59 → on time, 10:16:00 → late.
create or replace function public.is_late_punch_in(p_punch_in timestamptz, p_start time, p_grace integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_punch_in is not null and p_start is not null
    and floor(extract(epoch from (p_punch_in at time zone 'Asia/Kolkata')::time) / 60)
        > floor(extract(epoch from p_start) / 60) + coalesce(p_grace, 0),
    false);
$$;

-- Whole minutes after the reporting time (10:23 → 23). 0 when not after it.
create or replace function public.punch_in_minutes_late(p_punch_in timestamptz, p_start time)
returns integer
language sql
immutable
set search_path = ''
as $$
  select greatest(0, (floor(extract(epoch from (p_punch_in at time zone 'Asia/Kolkata')::time) / 60)
                      - floor(extract(epoch from p_start) / 60))::integer);
$$;

-- Late DATES of one employee in the calendar month that contains p_month.
-- Internal helper (not callable by app users).
create or replace function public.late_days_used(p_employee_id uuid, p_month date)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(distinct a.attendance_date)::integer
    from public.attendance a
   where a.employee_id = p_employee_id
     and a.is_late
     and a.punch_in_at is not null
     and a.attendance_date >= date_trunc('month', p_month::timestamp)::date
     and a.attendance_date < (date_trunc('month', p_month::timestamp) + interval '1 month')::date;
$$;

-- The attendance late flag now uses the rule above (whole minutes). It is set
-- only when a row is inserted or its Punch In changes, exactly as before.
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
    new.is_late := public.is_late_punch_in(new.punch_in_at, s.work_start_time, s.late_grace_minutes);
  end if;

  new.updated_at := now();
  return new;
end;
$$;

-- Month-wise late history (read-only view over attendance): employees see
-- their own rows, administrators all. security_invoker (PostgreSQL 15+) also
-- applies the attendance row-level security; the filter keeps it safe on any version.
do $$
begin
  execute format($v$
    create or replace view public.late_punch_days %s as
      select a.employee_id,
             a.attendance_date                               as late_date,
             extract(year from a.attendance_date)::integer  as late_year,
             extract(month from a.attendance_date)::integer as late_month,
             a.punch_in_at,
             a.punch_in_source,
             a.id                                           as attendance_id
        from public.attendance a
       where a.is_late and a.punch_in_at is not null
         and (a.employee_id = public.my_employee_id() or public.is_admin())
  $v$, case when current_setting('server_version_num')::integer >= 150000 then 'with (security_invoker = true)' else '' end);
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. LATE PUNCH-IN REQUESTS (4th and later late date of a month)
-- -----------------------------------------------------------------------------
create table if not exists public.late_punch_requests (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete restrict,
  user_id               uuid not null,
  employee_code         text not null,              -- snapshot at the time of the request
  employee_name         text not null,
  attendance_date       date not null,              -- IST date (server clock)
  late_month            date generated always as (date_trunc('month', attendance_date::timestamp)::date) stored, -- year + month
  requested_at          timestamptz not null default now(), -- original Punch In time (server clock); used on approval
  minutes_late          integer not null,           -- after the reporting time
  late_days_before      integer not null,           -- late dates already counted this month when sent
  late_allowance        integer not null,           -- allowance at that time (3)
  work_start_time       time not null,              -- rule at that time
  late_grace_minutes    integer not null,
  -- GPS evidence: verified inside the geofence by record_punch
  latitude              double precision,
  longitude             double precision,
  accuracy_m            double precision,
  distance_m            double precision,
  gps_captured_at       timestamptz,
  office_name           text,
  office_address        text,
  office_latitude       double precision,
  office_longitude      double precision,
  radius_m              integer,
  -- Punch Out given while the request was pending (GPS-verified; added on approval)
  punch_out_at          timestamptz,
  punch_out_latitude    double precision,
  punch_out_longitude   double precision,
  punch_out_accuracy_m  double precision,
  punch_out_distance_m  double precision,
  user_agent            text,
  ip_address            text,
  status                text not null default 'pending',
  -- administrator decision (decided_at = approval / rejection time)
  decided_by            uuid,
  decided_by_name       text,
  decided_at            timestamptz,
  decision_reason       text,
  attendance_id         uuid references public.attendance (id) on delete set null,
  created_at            timestamptz not null default now(),
  -- One late request per employee per date, whatever its status: no duplicates,
  -- and a rejected date cannot be requested again.
  constraint late_punch_requests_one_per_day unique (employee_id, attendance_date),
  constraint late_punch_requests_status   check (status in ('pending', 'approved', 'rejected')),
  constraint late_punch_requests_decided  check ((status = 'pending') = (decided_at is null)),
  constraint late_punch_requests_minutes  check (minutes_late >= 0),
  constraint late_punch_requests_counts   check (late_days_before >= 0 and late_allowance >= 0),
  constraint late_punch_requests_out      check (punch_out_at is null or punch_out_at > requested_at),
  constraint late_punch_requests_decision check (decision_reason is null or char_length(decision_reason) <= 500)
);
create index if not exists late_punch_requests_status_idx on public.late_punch_requests (status, requested_at desc);
create index if not exists late_punch_requests_month_idx on public.late_punch_requests (late_month, employee_id);

-- A request keeps its employee, date and time; a decision is final.
create or replace function public.tg_late_punch_requests_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.employee_id is distinct from old.employee_id or new.user_id is distinct from old.user_id
     or new.attendance_date is distinct from old.attendance_date or new.requested_at is distinct from old.requested_at
     or new.minutes_late is distinct from old.minutes_late or new.late_days_before is distinct from old.late_days_before then
    raise exception 'The employee, date and time of a late punch-in request cannot be changed.' using errcode = '42501';
  end if;
  if old.status <> 'pending' and (
       new.status is distinct from old.status or new.decided_at is distinct from old.decided_at
       or new.decided_by is distinct from old.decided_by or new.punch_out_at is distinct from old.punch_out_at) then
    raise exception 'This late punch-in request was already %.', old.status using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists late_punch_requests_guard on public.late_punch_requests;
create trigger late_punch_requests_guard
  before update on public.late_punch_requests
  for each row execute function public.tg_late_punch_requests_guard();

-- -----------------------------------------------------------------------------
-- 4. RECORD_PUNCH with the late control
-- -----------------------------------------------------------------------------
-- Same as the 20261211000000 version (GPS, accuracy, freshness, geofence,
-- attendance state, rate limit and logging unchanged) plus:
--   * Punch In: late beyond the monthly allowance → late_punch_requests
--     (LATE_APPROVAL_REQUIRED), no attendance. Again the same day →
--     LATE_APPROVAL_PENDING / LATE_REQUEST_REJECTED, never a second request.
--   * Punch In late within the allowance → recorded, with the warning.
--   * Punch Out while today's late request is pending → verified as usual and
--     kept on the request (LATE_PUNCH_OUT_SAVED); added if it is approved.
-- The per-employee lock makes simultaneous calls run one after the other.
create or replace function public.record_punch(
  p_action       text,
  p_latitude     double precision,
  p_longitude    double precision,
  p_accuracy     double precision,
  p_captured_at  timestamptz default null,
  p_device_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid         uuid := auth.uid();
  v_now         timestamptz := now();
  v_today       date := (now() at time zone 'Asia/Kolkata')::date;
  v_month       date := date_trunc('month', ((now() at time zone 'Asia/Kolkata')::date)::timestamp)::date;
  v_allowance   integer := public.late_allowance_per_month();
  v_emp         public.employees;
  v_set         public.office_settings;
  v_att         public.attendance;
  v_req         public.late_punch_requests;
  v_has_row     boolean := false;
  v_has_req     boolean := false;
  v_pending_out boolean := false;
  v_late        boolean := false;
  v_late_min    integer;
  v_late_used   integer;
  v_warning     text;
  v_distance    double precision;
  v_code        text;
  v_flags       text[] := '{}';
  v_headers     jsonb;
  v_ip          text;
  v_ua          text;
  v_recent      integer;
  v_last        record;
  v_message     text;
  v_coords_ok   boolean;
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

  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := null;
  end;
  v_ua := left(v_headers ->> 'user-agent', 400);
  v_ip := left(nullif(btrim(split_part(
            coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'x-real-ip', ''), ',', 1)), ''), 64);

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

  -- (b) attendance state rules (+ today's late punch-in request)
  if v_code is null then
    select * into v_att from public.attendance
     where employee_id = v_emp.id and attendance_date = v_today
     for update;
    v_has_row := found;

    select * into v_req from public.late_punch_requests
     where employee_id = v_emp.id and attendance_date = v_today
     for update;
    v_has_req := found;

    if p_action = 'in' then
      if v_has_row then
        v_code := 'ALREADY_PUNCHED_IN';
      elsif v_has_req then
        v_code := case v_req.status
                    when 'pending' then 'LATE_APPROVAL_PENDING'
                    when 'rejected' then 'LATE_REQUEST_REJECTED'
                    else 'LATE_REQUEST_DECIDED'   -- approved, but the attendance row was removed later
                  end;
      end if;
    else
      if (not v_has_row or v_att.punch_in_at is null) and v_has_req and v_req.status = 'pending' then
        v_pending_out := true;
        if v_req.punch_out_at is not null then
          v_code := 'ALREADY_PUNCHED_OUT';
        elsif v_now - v_req.requested_at < interval '1 minute' then
          v_code := 'PUNCH_OUT_TOO_SOON';
        end if;
      elsif (not v_has_row or v_att.punch_in_at is null) and v_has_req and v_req.status = 'rejected' then
        v_code := 'LATE_REQUEST_REJECTED';
      elsif not v_has_row or v_att.punch_in_at is null then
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
             / greatest(extract(epoch from (v_now - v_last.server_time)), 1) > 70 then
        v_flags := v_flags || 'IMPOSSIBLE_TRAVEL'::text;
      end if;
    end if;
  end if;

  -- (e) record attendance (or the late punch-in request)
  if v_code is null then
    perform set_config('app.change_source', 'punch', true);
    if p_action = 'in' then
      v_late := public.is_late_punch_in(v_now, v_set.work_start_time, v_set.late_grace_minutes);
      if v_late then
        v_late_min := public.punch_in_minutes_late(v_now, v_set.work_start_time);
        v_late_used := public.late_days_used(v_emp.id, v_today);  -- today has no row yet
      end if;

      if v_late and v_late_used >= v_allowance then
        -- Allowance used up: no attendance until an administrator approves.
        begin
          insert into public.late_punch_requests (
            employee_id, user_id, employee_code, employee_name, attendance_date, requested_at,
            minutes_late, late_days_before, late_allowance, work_start_time, late_grace_minutes,
            latitude, longitude, accuracy_m, distance_m, gps_captured_at,
            office_name, office_address, office_latitude, office_longitude, radius_m,
            user_agent, ip_address
          ) values (
            v_emp.id, v_uid, v_emp.employee_code, v_emp.full_name, v_today, v_now,
            v_late_min, v_late_used, v_allowance, v_set.work_start_time, v_set.late_grace_minutes,
            p_latitude, p_longitude, p_accuracy, round(v_distance::numeric, 1), p_captured_at,
            v_set.office_name, v_set.address, v_set.latitude, v_set.longitude, v_set.radius_m,
            v_ua, v_ip
          )
          returning * into v_req;
          v_code := 'LATE_APPROVAL_REQUIRED';
        exception when unique_violation then
          select * into v_req from public.late_punch_requests
           where employee_id = v_emp.id and attendance_date = v_today;
          v_code := 'LATE_APPROVAL_PENDING';
        end;
      else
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
      end if;
    elsif v_pending_out then
      update public.late_punch_requests
         set punch_out_at         = v_now,
             punch_out_latitude   = p_latitude,
             punch_out_longitude  = p_longitude,
             punch_out_accuracy_m = p_accuracy,
             punch_out_distance_m = round(v_distance::numeric, 1)
       where id = v_req.id
      returning * into v_req;
      v_code := 'LATE_PUNCH_OUT_SAVED';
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

  -- Late warning (1st, 2nd, final) for a late Punch In within the allowance.
  if v_code = 'SUCCESS' and p_action = 'in' and v_late then
    v_warning := case
      when v_late_used + 1 >= v_allowance then format(
        'Final Warning: You have used all %s permitted late allowances for this month. Any further late arrival will require admin approval before your attendance is recorded.',
        v_allowance)
      when v_late_used = 0 then format(
        'You are late today. Please ensure that you report to the office on time. You have %s late allowances available per month.',
        v_allowance)
      else format(
        'You have already used %s out of %s permitted late days this month. Only %s late allowance%s remain%s.',
        v_late_used + 1, v_allowance, v_allowance - v_late_used - 1,
        case when v_allowance - v_late_used - 1 = 1 then '' else 's' end,
        case when v_allowance - v_late_used - 1 = 1 then 's' else '' end)
    end;
  end if;

  v_message := case v_code
    when 'SUCCESS' then case
                          when p_action = 'in' and v_late then 'Punch In recorded (late). ' || v_warning
                          when p_action = 'in' then 'Punch In recorded successfully.'
                          else 'Punch Out recorded successfully.' end
    when 'LATE_APPROVAL_REQUIRED' then format(
      E'Late Punch-in Approval Required!\n\nYou have already used all %s permitted late allowances this month.\n\nYour late punch-in request has been sent to the administrator. Your attendance will only be recorded after approval.',
      v_allowance)
    when 'LATE_APPROVAL_PENDING' then
      'Your late punch-in request for today is waiting for administrator approval. Your attendance will only be recorded after approval.'
    when 'LATE_REQUEST_REJECTED' then
      'Your late punch-in request for today was rejected by the administrator, so attendance cannot be recorded today.'
      || coalesce(' Reason: ' || v_req.decision_reason, '') || ' Please contact the administrator.'
    when 'LATE_REQUEST_DECIDED' then
      'Your late punch-in for today was already reviewed by the administrator. Please contact the administrator.'
    when 'LATE_PUNCH_OUT_SAVED' then
      'Punch Out saved. It will be added to your attendance when the administrator approves your late punch-in.'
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
    'attendance',      case when v_code = 'SUCCESS' then to_jsonb(v_att) end,
    'late',            case when v_late or v_req.id is not null then jsonb_build_object(
                         'is_late',      true,
                         'minutes_late', coalesce(v_late_min, v_req.minutes_late),
                         'used',         public.late_days_used(v_emp.id, v_today),
                         'allowance',    v_allowance,
                         'month',        v_month,
                         'warning',      v_warning) end,
    'late_request',    case when v_req.id is not null then to_jsonb(v_req) end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. GPS-FAILED PHOTO REQUEST: same function plus the late control
-- -----------------------------------------------------------------------------
-- Same as the 20261218000000 version plus:
--   * Punch In is refused while today's late request is pending / rejected
--     (one route per day; a rejection cannot be bypassed with a photo).
--   * Punch Out is accepted while today's late request is pending.
--   * A late Punch In stores late_minutes / late_days_before for the reviewer.
--   * Takes the same per-employee lock as record_punch.
create or replace function public.submit_attendance_request(
  p_action          text,
  p_photo_base64    text,
  p_captured_at     timestamptz,
  p_failure_reason  text,
  p_failure_detail  text default null,
  p_latitude        double precision default null,
  p_longitude       double precision default null,
  p_accuracy        double precision default null,
  p_gps_captured_at timestamptz default null,
  p_face_check      jsonb default null,
  p_photo_width     integer default null,
  p_photo_height    integer default null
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
  v_open      public.attendance_requests;
  v_req       public.attendance_requests;
  v_late      public.late_punch_requests;
  v_has_late  boolean := false;
  v_late_min  integer;
  v_late_used integer;
  v_reason    text := upper(btrim(coalesce(p_failure_reason, '')));
  v_b64       text;
  v_photo     bytea;
  v_coords    boolean;
  v_distance  double precision;
  v_check     text;
  v_headers   jsonb;
  v_recent    integer;
  v_label     text := case p_action when 'in' then 'Punch In' else 'Punch Out' end;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED', 'message', 'Your session has expired. Please log in again.');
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
    return jsonb_build_object('ok', false, 'code', 'EMPLOYEE_INACTIVE', 'message', 'Your account is deactivated. Contact the administrator.');
  end if;
  select * into v_set from public.office_settings where id = 1;

  -- One submission at a time per employee (duplicate taps, two open tabs),
  -- and never at the same time as a GPS punch of the same employee.
  perform pg_advisory_xact_lock(hashtext('pq_attendance_request:' || v_emp.id::text));
  perform pg_advisory_xact_lock(hashtext('pq_punch:' || v_emp.id::text));

  select count(*) into v_recent from public.attendance_requests
   where employee_id = v_emp.id and requested_at > v_now - interval '24 hours';
  if v_recent >= 10 then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY_REQUESTS',
      'message', 'Too many photo requests today. Please contact the administrator.');
  end if;

  select * into v_open from public.attendance_requests
   where employee_id = v_emp.id and attendance_date = v_today and action = p_action and status in ('pending', 'approved');
  if found then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REQUEST', 'status', v_open.status,
      'message', case v_open.status
                   when 'pending' then format('You already sent a %s photo request today. It is waiting for administrator approval.', v_label)
                   else format('Your %s photo request for today was already approved.', v_label) end);
  end if;

  -- Today's late punch-in request (late control).
  select * into v_late from public.late_punch_requests where employee_id = v_emp.id and attendance_date = v_today;
  v_has_late := found;

  select * into v_att from public.attendance where employee_id = v_emp.id and attendance_date = v_today;
  if p_action = 'in' and found and v_att.punch_in_at is not null then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_PUNCHED_IN', 'message', 'You have already punched in today.');
  end if;
  if p_action = 'in' and v_has_late then
    return jsonb_build_object('ok', false,
      'code', case v_late.status when 'pending' then 'LATE_APPROVAL_PENDING'
                                 when 'rejected' then 'LATE_REQUEST_REJECTED' else 'LATE_REQUEST_DECIDED' end,
      'message', case v_late.status
                   when 'pending' then 'Your late punch-in request for today is waiting for administrator approval. Your attendance will only be recorded after approval.'
                   when 'rejected' then 'Your late punch-in request for today was rejected by the administrator, so attendance cannot be recorded today. Please contact the administrator.'
                   else 'Your late punch-in for today was already reviewed by the administrator. Please contact the administrator.' end);
  end if;
  if p_action = 'out' then
    if (found and v_att.punch_out_at is not null)
       or (v_has_late and v_late.status = 'pending' and v_late.punch_out_at is not null) then
      return jsonb_build_object('ok', false, 'code', 'ALREADY_PUNCHED_OUT', 'message', 'You have already punched out today.');
    end if;
    if (not found or v_att.punch_in_at is null)
       and not (v_has_late and v_late.status = 'pending')
       and not exists (
         select 1 from public.attendance_requests
          where employee_id = v_emp.id and attendance_date = v_today and action = 'in' and status in ('pending', 'approved')) then
      return jsonb_build_object('ok', false, 'code', 'NOT_PUNCHED_IN', 'message', 'You must punch in before you can punch out.');
    end if;
  end if;

  if v_reason !~ '^[A-Z_]{2,40}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_REASON', 'message', 'Invalid GPS failure reason.');
  end if;

  -- The photo must be taken just now (live camera capture), not an old picture.
  if p_captured_at is null or p_captured_at < v_now - interval '10 minutes' or p_captured_at > v_now + interval '2 minutes' then
    return jsonb_build_object('ok', false, 'code', 'PHOTO_NOT_LIVE',
      'message', 'The photo must be taken just now with the camera. Please take a new photo.');
  end if;

  v_b64 := regexp_replace(coalesce(p_photo_base64, ''), '^data:image/jpeg;base64,', '');
  if char_length(v_b64) > 2100000 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PHOTO', 'message', 'The photo is too large. Please take it again.');
  end if;
  begin
    v_photo := decode(v_b64, 'base64');
  exception when others then
    v_photo := null;
  end;
  if v_photo is null or octet_length(v_photo) < 2000 or octet_length(v_photo) > 1500000
     or substring(v_photo from 1 for 3) <> '\xffd8ff'::bytea then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PHOTO', 'message', 'The photo could not be read. Please take it again.');
  end if;
  -- The app captures a frame from the live camera (plain JPEG, no EXIF block).
  -- Files from a gallery or camera app normally start with an EXIF block: refused.
  if substring(v_photo from 4 for 1) = '\xe1'::bytea and substring(v_photo from 7 for 4) = '\x45786966'::bytea then
    return jsonb_build_object('ok', false, 'code', 'PHOTO_NOT_LIVE',
      'message', 'Only a photo taken just now with the in-app camera is accepted.');
  end if;

  -- GPS evidence, re-checked here against the office settings (never trusted from the phone).
  v_coords := coalesce(p_latitude between -90 and 90 and p_longitude between -180 and 180
                       and not (p_latitude = 0 and p_longitude = 0), false);
  if v_coords then
    v_distance := public.distance_m(p_latitude, p_longitude, v_set.latitude, v_set.longitude);
  end if;
  v_check := case
    when not v_coords then 'NONE'
    when p_accuracy is null or p_accuracy <= 0 or p_accuracy >= 1000 then 'APPROXIMATE'
    when p_accuracy > v_set.max_accuracy_m then 'LOW_ACCURACY'
    when v_set.max_location_age_s > 0 and (p_gps_captured_at is null
         or abs(extract(epoch from (v_now - p_gps_captured_at))) > v_set.max_location_age_s) then 'STALE'
    when v_distance <= v_set.radius_m then 'INSIDE'
    else 'OUTSIDE'
  end;

  -- Late Punch In: what the reviewer needs to know (beyond the allowance or not).
  if p_action = 'in' and public.is_late_punch_in(v_now, v_set.work_start_time, v_set.late_grace_minutes) then
    v_late_min := public.punch_in_minutes_late(v_now, v_set.work_start_time);
    v_late_used := public.late_days_used(v_emp.id, v_today);
  end if;

  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := null;
  end;

  begin
    insert into public.attendance_requests (
      employee_id, user_id, employee_code, employee_name, action, attendance_date, requested_at, captured_at,
      failure_reason, failure_detail,
      latitude, longitude, accuracy_m, gps_captured_at, distance_m, gps_check,
      office_name, office_address, office_latitude, office_longitude, radius_m, max_accuracy_m,
      photo_bytes, photo_width, photo_height, face_check, user_agent, ip_address,
      late_minutes, late_days_before
    ) values (
      v_emp.id, v_uid, v_emp.employee_code, v_emp.full_name, p_action, v_today, v_now, p_captured_at,
      v_reason, left(nullif(btrim(coalesce(p_failure_detail, '')), ''), 300),
      case when v_coords then p_latitude end, case when v_coords then p_longitude end,
      case when p_accuracy between 0 and 1000000 then p_accuracy end,
      case when v_coords then p_gps_captured_at end,
      round(v_distance::numeric, 1), v_check,
      v_set.office_name, v_set.address, v_set.latitude, v_set.longitude, v_set.radius_m, v_set.max_accuracy_m,
      octet_length(v_photo),
      case when p_photo_width between 1 and 10000 then p_photo_width end,
      case when p_photo_height between 1 and 10000 then p_photo_height end,
      case when jsonb_typeof(p_face_check) = 'object' and octet_length(p_face_check::text) <= 1000 then p_face_check else '{}'::jsonb end,
      left(v_headers ->> 'user-agent', 400),
      left(nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'x-real-ip', ''), ',', 1)), ''), 64),
      v_late_min, v_late_used
    )
    returning * into v_req;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REQUEST', 'status', 'pending',
      'message', format('You already sent a %s photo request today. It is waiting for administrator approval.', v_label));
  end;

  insert into public.attendance_request_photos (request_id, photo) values (v_req.id, v_photo);

  return jsonb_build_object(
    'ok', true, 'code', 'REQUEST_SENT',
    'message', format('Your %s photo request was sent. An administrator will review it.', v_label),
    'request', to_jsonb(v_req)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. ADMINISTRATOR: APPROVE / REJECT A LATE PUNCH-IN REQUEST
-- -----------------------------------------------------------------------------
-- Approve: writes the attendance Punch In at the ORIGINAL request time (and
-- the Punch Out given while pending), with the GPS evidence; decided_at is the
-- approval time. Reject: no attendance. Each request can be decided once; an
-- administrator cannot decide their own request. Both are audited.
create or replace function public.admin_decide_late_request(
  p_request_id uuid,
  p_approve    boolean,
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req    public.late_punch_requests;
  v_att    public.attendance;
  v_emp_id uuid;
  v_admin  text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_old    jsonb;
  v_used   integer;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can approve or reject late punch-in requests.' using errcode = '42501';
  end if;
  if p_approve is null then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'Reason must be 500 characters or fewer.' using errcode = '22023';
  end if;

  -- The employee's punch lock first (same order as record_punch: no deadlock).
  select employee_id into v_emp_id from public.late_punch_requests where id = p_request_id;
  if not found then
    raise exception 'Request not found.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('pq_punch:' || v_emp_id::text));

  select * into v_req from public.late_punch_requests where id = p_request_id for update;
  if v_req.status <> 'pending' then
    raise exception 'This request was already %.', v_req.status using errcode = '22023';
  end if;
  if v_req.user_id = auth.uid() or v_req.employee_id = public.my_employee_id() then
    raise exception 'You cannot approve or reject your own late punch-in request.' using errcode = '42501';
  end if;
  v_old := to_jsonb(v_req);
  select a.full_name into v_admin from public.admin_users a where a.user_id = auth.uid();

  if p_approve then
    select * into v_att from public.attendance
     where employee_id = v_req.employee_id and attendance_date = v_req.attendance_date
     for update;
    if found then
      raise exception 'This employee already has attendance on % — reject this request instead.',
        to_char(v_req.attendance_date, 'DD Mon YYYY') using errcode = '22023';
    end if;
    v_used := public.late_days_used(v_req.employee_id, v_req.attendance_date);

    -- The attendance row is audited by the attendance trigger with this reason.
    perform set_config('app.change_source', 'admin', true);
    perform set_config('app.audit_reason',
      left(format('Late punch-in approved (late day %s of %s, allowance %s)%s',
                  v_used + 1, to_char(v_req.attendance_date, 'Mon YYYY'), v_req.late_allowance,
                  coalesce(' — ' || v_reason, '')), 500), true);

    insert into public.attendance (
      employee_id, attendance_date,
      punch_in_at, punch_in_latitude, punch_in_longitude, punch_in_accuracy_m, punch_in_distance_m, punch_in_source,
      punch_out_at, punch_out_latitude, punch_out_longitude, punch_out_accuracy_m, punch_out_distance_m, punch_out_source,
      remarks
    ) values (
      v_req.employee_id, v_req.attendance_date,
      v_req.requested_at, v_req.latitude, v_req.longitude, v_req.accuracy_m, v_req.distance_m, 'gps',
      v_req.punch_out_at, v_req.punch_out_latitude, v_req.punch_out_longitude, v_req.punch_out_accuracy_m,
      v_req.punch_out_distance_m, case when v_req.punch_out_at is not null then 'gps' end,
      'Late punch-in beyond the monthly allowance, approved by an administrator'
    )
    returning * into v_att;

    update public.late_punch_requests
       set status = 'approved', decided_by = auth.uid(), decided_by_name = v_admin, decided_at = now(),
           decision_reason = v_reason, attendance_id = v_att.id
     where id = v_req.id
    returning * into v_req;
  else
    update public.late_punch_requests
       set status = 'rejected', decided_by = auth.uid(), decided_by_name = v_admin, decided_at = now(),
           decision_reason = v_reason
     where id = v_req.id
    returning * into v_req;
  end if;

  insert into public.attendance_audit_logs (
    entity_type, entity_id, employee_id, attendance_date, action, reason,
    old_data, new_data, changed_by, changed_by_name, source
  ) values (
    'late_punch_request', v_req.id::text, v_req.employee_id, v_req.attendance_date,
    case when p_approve then 'approve' else 'reject' end,
    coalesce(v_reason, case when p_approve then 'Late punch-in request approved'
                            else 'Late punch-in request rejected (no reason given)' end),
    v_old, to_jsonb(v_req), auth.uid(), v_admin, 'admin'
  );

  return to_jsonb(v_req) || jsonb_build_object(
    'late_days_used', public.late_days_used(v_req.employee_id, v_req.attendance_date),
    'late_allowance', public.late_allowance_per_month());
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. READ FUNCTIONS
-- -----------------------------------------------------------------------------
-- Employee: allowance of a month (default: the current IST month) — used,
-- remaining, the late dates and the late punch-in requests of that month.
create or replace function public.my_late_punch_summary(p_month date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emp   uuid := public.my_employee_id();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_month date := date_trunc('month', coalesce(p_month, (now() at time zone 'Asia/Kolkata')::date)::timestamp)::date;
  v_next  date;
  v_set   public.office_settings;
  v_allow integer := public.late_allowance_per_month();
  v_used  integer;
begin
  if v_emp is null then
    return null;
  end if;
  v_next := (v_month + interval '1 month')::date;
  select * into v_set from public.office_settings where id = 1;
  v_used := public.late_days_used(v_emp, v_month);

  return jsonb_build_object(
    'month',              v_month,
    'today',              v_today,
    'is_current_month',   v_month = date_trunc('month', v_today::timestamp)::date,
    'allowance',          v_allow,
    'used',               v_used,
    'remaining',          greatest(v_allow - v_used, 0),
    'approval_required',  v_used >= v_allow,
    'work_start_time',    v_set.work_start_time,
    'late_grace_minutes', v_set.late_grace_minutes,
    'pending',            (select count(*) from public.late_punch_requests r
                            where r.employee_id = v_emp and r.status = 'pending'),
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
               'date',         a.attendance_date,
               'punch_in_at',  a.punch_in_at,
               'minutes_late', public.punch_in_minutes_late(a.punch_in_at, v_set.work_start_time),
               'source',       a.punch_in_source,
               'approved',     exists (select 1 from public.late_punch_requests r
                                        where r.attendance_id = a.id and r.status = 'approved'))
             order by a.attendance_date desc)
        from public.attendance a
       where a.employee_id = v_emp and a.is_late and a.punch_in_at is not null
         and a.attendance_date >= v_month and a.attendance_date < v_next), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',               r.id,
               'attendance_date',  r.attendance_date,
               'requested_at',     r.requested_at,
               'minutes_late',     r.minutes_late,
               'late_days_before', r.late_days_before,
               'status',           r.status,
               'punch_out_at',     r.punch_out_at,
               'decided_at',       r.decided_at,
               'decided_by_name',  r.decided_by_name,
               'decision_reason',  r.decision_reason)
             order by r.attendance_date desc)
        from public.late_punch_requests r
       where r.employee_id = v_emp and r.attendance_date >= v_month and r.attendance_date < v_next), '[]'::jsonb)
  );
end;
$$;

-- Administrator: late punch-in requests (by status / month) with the employee's
-- late dates in that month as they are now, plus the counts per status.
create or replace function public.admin_late_punch_requests(p_status text default 'pending', p_month date default null)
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
    raise exception 'Only administrators can view late punch-in requests.' using errcode = '42501';
  end if;
  if coalesce(p_status, '') not in ('pending', 'approved', 'rejected', 'all') then
    raise exception 'Invalid status.' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'rows', coalesce((
      select jsonb_agg(to_jsonb(r) || jsonb_build_object(
               'late_days_used',  public.late_days_used(r.employee_id, r.attendance_date),
               'employee_active', e.is_active)
             order by r.requested_at desc)
        from (select x.* from public.late_punch_requests x
               where (p_status = 'all' or x.status = p_status)
                 and (v_month is null or x.late_month = v_month)
               order by x.requested_at desc
               limit 500) r
        join public.employees e on e.id = r.employee_id), '[]'::jsonb),
    'counts', (select jsonb_build_object(
                 'pending',  count(*) filter (where x.status = 'pending'),
                 'approved', count(*) filter (where x.status = 'approved'),
                 'rejected', count(*) filter (where x.status = 'rejected'))
                 from public.late_punch_requests x
                where v_month is null or x.late_month = v_month)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. ROW-LEVEL SECURITY AND PRIVILEGES
-- -----------------------------------------------------------------------------
alter table public.late_punch_requests enable row level security;

-- Employees read their own requests, administrators read all. No one writes
-- directly: requests are created by record_punch and decided by
-- admin_decide_late_request only.
drop policy if exists late_punch_requests_select on public.late_punch_requests;
create policy late_punch_requests_select on public.late_punch_requests
  for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_admin());

revoke all on table public.late_punch_requests from anon;
revoke insert, update, delete, truncate on table public.late_punch_requests from authenticated;
grant select on table public.late_punch_requests to authenticated;

revoke all on table public.late_punch_days from anon;
revoke insert, update, delete, truncate on table public.late_punch_days from authenticated;
grant select on table public.late_punch_days to authenticated;

-- Internal helpers: not callable by app users.
revoke all on function public.late_days_used(uuid, date) from public, anon, authenticated;
revoke all on function public.tg_late_punch_requests_guard() from public, anon, authenticated;
-- Pure rule functions (no data): signed-in users only.
revoke all on function public.late_allowance_per_month() from public, anon;
revoke all on function public.is_late_punch_in(timestamptz, time, integer) from public, anon;
revoke all on function public.punch_in_minutes_late(timestamptz, time) from public, anon;
grant execute on function public.late_allowance_per_month() to authenticated;
grant execute on function public.is_late_punch_in(timestamptz, time, integer) to authenticated;
grant execute on function public.punch_in_minutes_late(timestamptz, time) to authenticated;

revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) from public, anon;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) to authenticated;
revoke all on function public.submit_attendance_request(text, text, timestamptz, text, text, double precision, double precision, double precision, timestamptz, jsonb, integer, integer) from public, anon;
grant execute on function public.submit_attendance_request(text, text, timestamptz, text, text, double precision, double precision, double precision, timestamptz, jsonb, integer, integer) to authenticated;
revoke all on function public.admin_decide_late_request(uuid, boolean, text) from public, anon;
grant execute on function public.admin_decide_late_request(uuid, boolean, text) to authenticated;
revoke all on function public.my_late_punch_summary(date) from public, anon;
grant execute on function public.my_late_punch_summary(date) to authenticated;
revoke all on function public.admin_late_punch_requests(text, date) from public, anon;
grant execute on function public.admin_late_punch_requests(text, date) to authenticated;

-- Live updates (admin badge + toast, employee decision). Realtime respects RLS.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'late_punch_requests'
     ) then
    alter publication supabase_realtime add table public.late_punch_requests;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Undo (only if ever needed):
--   1. Run 20261211000000_remove_device_registration.sql section 1 (record_punch)
--      and 20261218000000_photo_attendance_requests.sql section 3
--      (submit_attendance_request) again, and redeploy the previous app.
--   2. Optional, deletes the request history (attendance rows created by
--      approvals stay):
--        drop function public.admin_decide_late_request(uuid, boolean, text);
--        drop function public.my_late_punch_summary(date);
--        drop function public.admin_late_punch_requests(text, date);
--        drop table public.late_punch_requests;
-- -----------------------------------------------------------------------------
