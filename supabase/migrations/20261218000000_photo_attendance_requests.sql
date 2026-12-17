-- =============================================================================
-- PQ ATTENDANCE — photo attendance request when GPS verification fails
-- =============================================================================
-- When a punch cannot be verified by GPS (no location, location blocked,
-- approximate / weak / old reading), the employee takes a live photo with the
-- front camera. That creates an attendance REQUEST with status 'pending'.
-- Nothing is written to attendance until an administrator approves it; a
-- rejection can carry a reason the employee sees.
--
-- * GPS punching (record_punch) is NOT changed.
-- * Existing rows are not changed. The attendance source and audit-log checks
--   only gain new allowed values: source 'photo'; audit entity
--   'attendance_request'; audit actions 'approve' and 'reject'.
-- * Photos are stored in their own table with row-level security on and no
--   direct access. Only the employee who sent a photo and administrators can
--   view it, through get_attendance_request_photo().
-- * A photo does not prove that the employee was at the office. The GPS
--   evidence available at that moment is stored next to it, and an
--   administrator decides.
-- * Every decision is written to the audit log. An approval also creates /
--   updates the attendance row (audited by the existing attendance trigger).
--
-- Run in the Supabase SQL Editor (all at once). Safe to re-run.
-- Needs 20261127000000_pq_attendance.sql (and normally the later migrations).
-- Undo: redeploy the previous app. The tables can stay; to remove them see the
-- note at the end of this file.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ALLOWED VALUES (supersets of the current checks; no row changes)
-- -----------------------------------------------------------------------------
alter table public.attendance drop constraint if exists attendance_in_source;
alter table public.attendance add constraint attendance_in_source
  check (punch_in_source is null or punch_in_source in ('gps', 'admin', 'desktop', 'photo'));
alter table public.attendance drop constraint if exists attendance_out_source;
alter table public.attendance add constraint attendance_out_source
  check (punch_out_source is null or punch_out_source in ('gps', 'admin', 'desktop', 'photo'));

alter table public.attendance_audit_logs drop constraint if exists audit_entity;
alter table public.attendance_audit_logs add constraint audit_entity
  check (entity_type in ('attendance', 'employee', 'office_settings', 'holiday', 'device', 'office', 'office_network',
                         'attendance_request'));
alter table public.attendance_audit_logs drop constraint if exists audit_action;
alter table public.attendance_audit_logs add constraint audit_action
  check (action in ('create', 'update', 'delete', 'activate', 'deactivate', 'password_reset',
                    'register', 'block', 'unblock', 'revoke', 'approve_replacement', 'cancel_grant',
                    'assign_office', 'approve', 'reject'));

-- -----------------------------------------------------------------------------
-- 2. TABLES
-- -----------------------------------------------------------------------------
create table if not exists public.attendance_requests (
  id                uuid primary key default gen_random_uuid(),
  employee_id       uuid not null references public.employees (id) on delete restrict,
  user_id           uuid not null,
  employee_code     text not null,              -- snapshot at the time of the request
  employee_name     text not null,
  action            text not null,              -- 'in' / 'out'
  attendance_date   date not null,              -- IST date (server clock)
  requested_at      timestamptz not null default now(), -- server time; becomes the punch time on approval
  captured_at       timestamptz not null,       -- photo capture time (phone clock corrected to the server clock)
  status            text not null default 'pending',
  failure_reason    text not null,              -- why GPS verification failed (code)
  failure_detail    text,                       -- the message the employee saw
  -- GPS evidence available at that moment (may be missing or approximate)
  latitude          double precision,
  longitude         double precision,
  accuracy_m        double precision,
  gps_captured_at   timestamptz,
  distance_m        double precision,           -- server: distance from the office
  gps_check         text not null,              -- server: NONE / APPROXIMATE / LOW_ACCURACY / STALE / INSIDE / OUTSIDE
  -- office at that moment
  office_name       text,
  office_address    text,
  office_latitude   double precision,
  office_longitude  double precision,
  radius_m          integer,
  max_accuracy_m    integer,
  -- photo facts (the photo itself is in attendance_request_photos)
  photo_bytes       integer not null,
  photo_width       integer,
  photo_height      integer,
  face_check        jsonb not null default '{}', -- what the phone's face check saw (guidance only)
  user_agent        text,
  ip_address        text,
  -- administrator decision
  decided_by        uuid,
  decided_by_name   text,
  decided_at        timestamptz,
  decision_reason   text,
  attendance_id     uuid references public.attendance (id) on delete set null,
  constraint attendance_requests_action   check (action in ('in', 'out')),
  constraint attendance_requests_status   check (status in ('pending', 'approved', 'rejected')),
  constraint attendance_requests_reason   check (failure_reason ~ '^[A-Z_]{2,40}$'),
  constraint attendance_requests_detail   check (failure_detail is null or char_length(failure_detail) <= 300),
  constraint attendance_requests_decision check (decision_reason is null or char_length(decision_reason) <= 500),
  constraint attendance_requests_decided  check ((status = 'pending') = (decided_at is null))
);
-- One open (pending) or approved request per employee, day and punch.
create unique index if not exists attendance_requests_open_uidx
  on public.attendance_requests (employee_id, attendance_date, action) where status in ('pending', 'approved');
create index if not exists attendance_requests_status_idx on public.attendance_requests (status, requested_at desc);
create index if not exists attendance_requests_employee_idx on public.attendance_requests (employee_id, requested_at desc);

create table if not exists public.attendance_request_photos (
  request_id  uuid primary key references public.attendance_requests (id) on delete cascade,
  mime_type   text not null default 'image/jpeg',
  photo       bytea not null,
  constraint attendance_request_photos_size check (octet_length(photo) between 2000 and 1500000)
);

-- -----------------------------------------------------------------------------
-- 3. EMPLOYEE: SUBMIT A REQUEST
-- -----------------------------------------------------------------------------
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
  v_uid      uuid := auth.uid();
  v_now      timestamptz := now();
  v_today    date := (now() at time zone 'Asia/Kolkata')::date;
  v_emp      public.employees;
  v_set      public.office_settings;
  v_att      public.attendance;
  v_open     public.attendance_requests;
  v_req      public.attendance_requests;
  v_reason   text := upper(btrim(coalesce(p_failure_reason, '')));
  v_b64      text;
  v_photo    bytea;
  v_coords   boolean;
  v_distance double precision;
  v_check    text;
  v_headers  jsonb;
  v_recent   integer;
  v_label    text := case p_action when 'in' then 'Punch In' else 'Punch Out' end;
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

  -- One submission at a time per employee (duplicate taps, two open tabs).
  perform pg_advisory_xact_lock(hashtext('pq_attendance_request:' || v_emp.id::text));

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

  select * into v_att from public.attendance where employee_id = v_emp.id and attendance_date = v_today;
  if p_action = 'in' and found and v_att.punch_in_at is not null then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_PUNCHED_IN', 'message', 'You have already punched in today.');
  end if;
  if p_action = 'out' then
    if found and v_att.punch_out_at is not null then
      return jsonb_build_object('ok', false, 'code', 'ALREADY_PUNCHED_OUT', 'message', 'You have already punched out today.');
    end if;
    if (not found or v_att.punch_in_at is null) and not exists (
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
      photo_bytes, photo_width, photo_height, face_check, user_agent, ip_address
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
      left(nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'x-real-ip', ''), ',', 1)), ''), 64)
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
-- 4. PHOTO ACCESS (owner employee or administrator only)
-- -----------------------------------------------------------------------------
create or replace function public.get_attendance_request_photo(p_request_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select replace(encode(p.photo, 'base64'), E'\n', '')
    from public.attendance_request_photos p
    join public.attendance_requests r on r.id = p.request_id
   where p.request_id = p_request_id
     and (public.is_admin() or r.employee_id = public.my_employee_id());
$$;

-- -----------------------------------------------------------------------------
-- 5. ADMINISTRATOR: APPROVE / REJECT
-- -----------------------------------------------------------------------------
-- Approval writes the punch at the time the request was sent (server clock),
-- source 'photo'. Never automatic: only an active administrator can call this.
create or replace function public.admin_decide_attendance_request(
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
  v_req    public.attendance_requests;
  v_att    public.attendance;
  v_found  boolean;
  v_admin  text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_old    jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can approve or reject attendance requests.' using errcode = '42501';
  end if;
  if p_approve is null then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'Reason must be 500 characters or fewer.' using errcode = '22023';
  end if;

  select * into v_req from public.attendance_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found.' using errcode = '22023';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This request was already %.', v_req.status using errcode = '22023';
  end if;
  v_old := to_jsonb(v_req);
  select a.full_name into v_admin from public.admin_users a where a.user_id = auth.uid();

  if p_approve then
    -- The attendance change is audited by the attendance trigger with this reason.
    perform set_config('app.change_source', 'admin', true);
    perform set_config('app.audit_reason',
      left(format('Photo attendance request approved (GPS failed: %s)%s', v_req.failure_reason,
                  coalesce(' — ' || v_reason, '')), 500), true);

    select * into v_att from public.attendance
     where employee_id = v_req.employee_id and attendance_date = v_req.attendance_date
     for update;
    v_found := found;

    if v_req.action = 'in' then
      if v_found and v_att.punch_in_at is not null then
        raise exception 'This employee already has a Punch In on % — reject this request instead.',
          to_char(v_req.attendance_date, 'DD Mon YYYY') using errcode = '22023';
      end if;
      if v_found then
        update public.attendance
           set punch_in_at = v_req.requested_at, punch_in_source = 'photo',
               punch_in_latitude = null, punch_in_longitude = null, punch_in_accuracy_m = null, punch_in_distance_m = null
         where id = v_att.id
        returning * into v_att;
      else
        insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_in_source, remarks)
        values (v_req.employee_id, v_req.attendance_date, v_req.requested_at, 'photo',
                'Photo attendance (GPS verification failed), approved by an administrator')
        returning * into v_att;
      end if;
    else
      if not v_found or v_att.punch_in_at is null then
        raise exception 'There is no Punch In on % yet — approve the Punch In request first.',
          to_char(v_req.attendance_date, 'DD Mon YYYY') using errcode = '22023';
      end if;
      if v_att.punch_out_at is not null then
        raise exception 'This employee already has a Punch Out on % — reject this request instead.',
          to_char(v_req.attendance_date, 'DD Mon YYYY') using errcode = '22023';
      end if;
      if v_req.requested_at <= v_att.punch_in_at then
        raise exception 'The Punch Out request is not after the Punch In time — reject it instead.' using errcode = '22023';
      end if;
      update public.attendance
         set punch_out_at = v_req.requested_at, punch_out_source = 'photo',
             punch_out_latitude = null, punch_out_longitude = null, punch_out_accuracy_m = null, punch_out_distance_m = null
       where id = v_att.id
      returning * into v_att;
    end if;

    update public.attendance_requests
       set status = 'approved', decided_by = auth.uid(), decided_by_name = v_admin, decided_at = now(),
           decision_reason = v_reason, attendance_id = v_att.id
     where id = v_req.id
    returning * into v_req;
  else
    update public.attendance_requests
       set status = 'rejected', decided_by = auth.uid(), decided_by_name = v_admin, decided_at = now(),
           decision_reason = v_reason
     where id = v_req.id
    returning * into v_req;
  end if;

  insert into public.attendance_audit_logs (
    entity_type, entity_id, employee_id, attendance_date, action, reason,
    old_data, new_data, changed_by, changed_by_name, source
  ) values (
    'attendance_request', v_req.id::text, v_req.employee_id, v_req.attendance_date,
    case when p_approve then 'approve' else 'reject' end,
    coalesce(v_reason, case when p_approve then 'Photo attendance request approved'
                            else 'Photo attendance request rejected (no reason given)' end),
    v_old, to_jsonb(v_req), auth.uid(), v_admin, 'admin'
  );

  return to_jsonb(v_req);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. ROW-LEVEL SECURITY AND PRIVILEGES
-- -----------------------------------------------------------------------------
alter table public.attendance_requests enable row level security;
alter table public.attendance_request_photos enable row level security;

-- Employees read their own requests, administrators read all. No one writes
-- directly: requests are created and decided only through the functions above.
drop policy if exists attendance_requests_select on public.attendance_requests;
create policy attendance_requests_select on public.attendance_requests
  for select to authenticated
  using (employee_id = public.my_employee_id() or public.is_admin());

revoke all on table public.attendance_requests from anon;
revoke insert, update, delete, truncate on table public.attendance_requests from authenticated;
grant select on table public.attendance_requests to authenticated;
-- Photos: no direct access at all (only get_attendance_request_photo()).
revoke all on table public.attendance_request_photos from anon, authenticated;

revoke all on function public.submit_attendance_request(text, text, timestamptz, text, text, double precision, double precision, double precision, timestamptz, jsonb, integer, integer) from public, anon;
grant execute on function public.submit_attendance_request(text, text, timestamptz, text, text, double precision, double precision, double precision, timestamptz, jsonb, integer, integer) to authenticated;
revoke all on function public.get_attendance_request_photo(uuid) from public, anon;
grant execute on function public.get_attendance_request_photo(uuid) to authenticated;
revoke all on function public.admin_decide_attendance_request(uuid, boolean, text) from public, anon;
grant execute on function public.admin_decide_attendance_request(uuid, boolean, text) to authenticated;

-- Live updates (admin badge, employee status). Realtime respects the RLS above.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendance_requests'
     ) then
    alter publication supabase_realtime add table public.attendance_requests;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Removing the feature completely (only if ever needed; deletes all requests
-- and photos — attendance rows created by approvals stay):
--   drop function public.admin_decide_attendance_request(uuid, boolean, text);
--   drop function public.get_attendance_request_photo(uuid);
--   drop function public.submit_attendance_request(text, text, timestamptz, text, text, double precision,
--     double precision, double precision, timestamptz, jsonb, integer, integer);
--   drop table public.attendance_request_photos;
--   drop table public.attendance_requests;
-- -----------------------------------------------------------------------------
