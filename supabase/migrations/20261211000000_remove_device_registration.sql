-- =============================================================================
-- PQ ATTENDANCE — remove device registration
-- =============================================================================
-- Removes "One Employee = One Registered Device" (WebAuthn passkeys) and the
-- office-desktop attendance mode that was built on it (Windows Hello + office
-- IP). After this migration every employee punches with GPS geofencing only.
--
-- Run in the Supabase SQL Editor (all at once). Safe to re-run.
-- Needs 20261203000000_device_binding.sql (and normally
-- 20261209000000_multi_office_desktop.sql) to be installed already.
--
-- GPS / geofencing is NOT changed: record_punch keeps exactly the same
-- location, accuracy, freshness, radius and attendance checks. Only the
-- device-token check and the "desktop mode" refusal are taken out.
--
-- Data:
--   * attendance, location logs, employees, admins, holidays, office settings
--     (location / radius / accuracy), tasks and the audit log are not touched:
--     no rows, columns or constraints of those tables change.
--   * employee_device_bindings, device_registration_grants, offices and
--     office_networks are KEPT as history. The app can no longer read them.
--   * Removed: the single-use challenge and punch-token tables, every device and
--     desktop function and trigger, and the "Require registered device" switch.
--
-- Undo: run 20261203000000_device_binding.sql, then
--       20261209000000_multi_office_desktop.sql again, and redeploy the
--       previous version of the app. The kept history makes devices and offices
--       come back as they were.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. RECORD_PUNCH: GPS geofencing only
-- -----------------------------------------------------------------------------
-- Same as the 20261209000000 version minus the device-token check (a2) and the
-- desktop-mode refusal (a1). p_device_token stays in the signature only so that
-- pages opened before this update keep working; it is ignored.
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
             / greatest(extract(epoch from (v_now - v_last.server_time)), 1) > 70 then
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
-- 2. DEVICE + DESKTOP TRIGGERS AND FUNCTIONS
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.employees') is not null then
    drop trigger if exists employees_office_guard on public.employees;
  end if;
  if to_regclass('public.offices') is not null then
    drop trigger if exists offices_stamp on public.offices;
  end if;
  if to_regclass('public.office_networks') is not null then
    drop trigger if exists office_networks_stamp on public.office_networks;
  end if;
end;
$$;

-- Every overload of these functions, whatever its arguments.
do $$
declare
  r record;
begin
  for r in
    select p.proname, pg_get_function_identity_arguments(p.oid) as args
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = any (array[
         -- registered device (20261203000000)
         'device_registration_status', 'device_create_challenge', 'device_consume_challenge',
         'device_register_binding', 'device_issue_punch_token',
         'admin_device_set_status', 'admin_device_approve_replacement', 'admin_device_cancel_grant',
         -- office desktop + office networks (20261209000000)
         'record_desktop_punch', 'desktop_message', 'desktop_network_state', 'desktop_check',
         'desktop_status', 'desktop_ip_lookup', 'desktop_registration_check',
         'parse_client_ip', 'is_non_public_network', 'is_security_rejection',
         'admin_save_office', 'admin_add_office_network', 'admin_set_office_network_active',
         'admin_delete_office_network', 'admin_set_employee_office', 'admin_device_network_overview',
         'tg_employees_office_guard', 'tg_offices_stamp'
       ])
  loop
    execute format('drop function public.%I(%s)', r.proname, r.args);
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. TABLES
-- -----------------------------------------------------------------------------
-- Single-use WebAuthn challenges and punch tokens: short-lived, nothing to keep.
drop table if exists public.device_punch_tokens;
drop table if exists public.webauthn_challenges;

-- Device and office history: kept, but closed to the app (RLS on, no policies,
-- no privileges for app users). Only the database owner / service role can read.
do $$
declare
  t text;
begin
  foreach t in array array['employee_device_bindings', 'device_registration_grants', 'offices', 'office_networks'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on table public.%I from anon, authenticated', t);
      execute format('comment on table public.%I is %L', t,
        'History only. Device registration and office-desktop attendance were removed by 20261211000000_remove_device_registration.sql; the app does not use this table.');
    end if;
  end loop;
  if to_regclass('public.employee_device_bindings') is not null then
    drop policy if exists device_bindings_select on public.employee_device_bindings;
  end if;
  if to_regclass('public.device_registration_grants') is not null then
    drop policy if exists device_grants_select on public.device_registration_grants;
  end if;
  if to_regclass('public.offices') is not null then
    drop policy if exists offices_select on public.offices;
  end if;
  if to_regclass('public.office_networks') is not null then
    drop policy if exists office_networks_select_admin on public.office_networks;
  end if;
end;
$$;

-- The "Require registered device for punching" switch (GPS settings are untouched).
alter table public.office_settings drop column if exists require_registered_device;

-- -----------------------------------------------------------------------------
-- 4. PRIVILEGES
-- -----------------------------------------------------------------------------
revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) from public, anon;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) to authenticated;
