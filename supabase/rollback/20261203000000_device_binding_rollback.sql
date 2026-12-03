-- =============================================================================
--  ROLLBACK: One Employee = One Registered Device
--  Restores the original record_punch() (no device check). Device tables, device
--  history and audit entries are KEPT so nothing is lost; attendance is untouched.
--  Run in the Supabase SQL Editor, then redeploy the previous app version.
-- =============================================================================

-- 1. Stop enforcement immediately (safe even if you stop here)
update public.office_settings set require_registered_device = false where id = 1;

-- 2. Restore the original 5-argument record_punch
drop function if exists public.record_punch(text, double precision, double precision, double precision, timestamptz, text);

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

revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz) from public, anon;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz) to authenticated;

-- 3. OPTIONAL — remove the device feature completely (deletes device history!).
--    Leave commented unless you are sure.
-- drop table if exists public.device_punch_tokens;
-- drop table if exists public.webauthn_challenges;
-- drop table if exists public.device_registration_grants;
-- drop table if exists public.employee_device_bindings;
-- alter table public.attendance_location_logs drop column if exists device_binding_id;
-- alter table public.office_settings drop column if exists require_registered_device;