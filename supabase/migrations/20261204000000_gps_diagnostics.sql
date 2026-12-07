-- =============================================================================
-- PQ ATTENDANCE — GPS diagnostics (temporary, admin-only)
--
-- After each punch attempt the employee's browser reports what it actually
-- received: every location reading, permission state, browser/device. Admins
-- see it on Admin → GPS Diagnostics to find out why a particular phone shows a
-- wrong distance (e.g. Android "Approximate location" = ±2000 m readings).
--
-- * Informational only. It does NOT change record_punch or the geofence: the
--   punch decision, distance and accuracy checks stay exactly as before.
-- * Distance and the geofence verdict stored here are recomputed on the server
--   from the submitted reading; client-sent distances are kept only for
--   comparison and never trusted.
-- * Rows older than 30 days are pruned automatically.
-- * Also adds a server-side spoofing indicator to every punch attempt
--   (LOW_PRECISION_COORDINATES: coordinates rounded to <= 5 decimals, which a
--   phone GPS never produces — typical of hand-typed / manipulated requests or
--   IP / Wi-Fi based computer locations). Flag only; it never blocks a punch.
-- * Safe to run more than once. Rollback: ../rollback/20261204000000_gps_diagnostics_rollback.sql
-- =============================================================================

create table if not exists public.gps_diagnostics (
  id                 bigint generated always as identity primary key,
  employee_id        uuid references public.employees (id) on delete set null,
  user_id            uuid,
  server_time        timestamptz not null default now(),
  action             text,
  result_code        text,               -- punch result (or CLIENT_* error) as reported by the app
  -- chosen reading (as submitted)
  latitude           double precision,
  longitude          double precision,
  accuracy_m         double precision,
  captured_at        timestamptz,        -- reading time, corrected to the server clock by the app
  reading_age_s      double precision,   -- server: server_time - captured_at
  -- server-side verification against office_settings at this moment
  office_latitude    double precision,
  office_longitude   double precision,
  radius_m           integer,
  max_accuracy_m     integer,
  distance_m         double precision,   -- server: public.distance_m()
  geofence_check     text,               -- server: INSIDE / OUTSIDE / LOW_ACCURACY / APPROXIMATE / STALE / NO_READING
  -- what the browser reported
  client_distance_m  double precision,
  reading_count      integer,
  fresh_count        integer,
  good_count         integer,
  approximate        boolean,
  cached             boolean,
  unstable           boolean,
  spread_m           double precision,
  quality            text,
  flags              text[] not null default '{}', -- heuristic spoofing indicators (client + server)
  elapsed_ms         integer,
  permission         text,
  platform           text,
  os                 text,
  browser            text,
  error              jsonb,
  readings           jsonb,
  client             jsonb,
  user_agent         text,               -- server: request header
  ip_address         text                -- server: request header
);
alter table public.gps_diagnostics add column if not exists flags text[] not null default '{}';
create index if not exists gps_diagnostics_time_idx on public.gps_diagnostics (server_time desc);
create index if not exists gps_diagnostics_employee_time_idx on public.gps_diagnostics (employee_id, server_time desc);

-- Safe JSON readers (never raise on malformed input)
create or replace function public.gps_diag_num(p jsonb, k text)
returns double precision
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p -> k) = 'number' then (p ->> k)::double precision end;
$$;

create or replace function public.gps_diag_bool(p jsonb, k text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p -> k) = 'boolean' then (p ->> k)::boolean end;
$$;

create or replace function public.gps_diag_text(p jsonb, k text, n integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p -> k) = 'string' then left(nullif(btrim(p ->> k), ''), n) end;
$$;

-- True when both coordinates have at most 5 decimal places (~1 m). Browser GPS
-- readings carry many more digits; rounded values come from typed / scripted
-- requests or coarse IP / Wi-Fi positioning.
create or replace function public.coords_low_precision(p_lat double precision, p_lng double precision)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_lat is not null and p_lng is not null
     and round(p_lat::numeric, 5) = p_lat::numeric
     and round(p_lng::numeric, 5) = p_lng::numeric;
$$;

create or replace function public.log_gps_diagnostics(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_emp_id   uuid;
  v_set      public.office_settings;
  v_lat      double precision;
  v_lng      double precision;
  v_acc      double precision;
  v_captured timestamptz;
  v_age      double precision;
  v_distance double precision;
  v_check    text;
  v_code     text;
  v_headers  jsonb;
  v_id       bigint;
  v_recent   integer;
  v_flags    text[] := '{}';
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED');
  end if;
  select id into v_emp_id from public.employees where user_id = v_uid;
  if v_emp_id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE_PROFILE');
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 32768 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PAYLOAD');
  end if;

  select count(*) into v_recent from public.gps_diagnostics
   where user_id = v_uid and server_time > now() - interval '10 minutes';
  if v_recent >= 60 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED');
  end if;

  select * into v_set from public.office_settings where id = 1;

  v_lat := public.gps_diag_num(p_payload, 'latitude');
  v_lng := public.gps_diag_num(p_payload, 'longitude');
  v_acc := public.gps_diag_num(p_payload, 'accuracy_m');
  if v_lat is null or v_lng is null
     or not (v_lat between -90 and 90 and v_lng between -180 and 180)
     or (v_lat = 0 and v_lng = 0) then
    v_lat := null;
    v_lng := null;
  end if;
  if v_acc is not null and (v_acc <= 0 or v_acc > 1e7) then
    v_acc := null;
  end if;

  begin
    v_captured := (p_payload ->> 'captured_at')::timestamptz;
  exception when others then
    v_captured := null;
  end;
  if v_captured is not null then
    v_age := extract(epoch from (now() - v_captured));
  end if;

  if v_lat is not null and v_set.id is not null then
    v_distance := public.distance_m(v_lat, v_lng, v_set.latitude, v_set.longitude);
  end if;

  v_check := case
    when v_lat is null or v_acc is null then 'NO_READING'
    when v_set.id is null then 'NO_SETTINGS'
    when v_acc >= 1000 then 'APPROXIMATE'
    when v_acc > v_set.max_accuracy_m then 'LOW_ACCURACY'
    when v_set.max_location_age_s > 0 and (v_age is null or abs(v_age) > v_set.max_location_age_s) then 'STALE'
    when v_distance > v_set.radius_m then 'OUTSIDE'
    else 'INSIDE'
  end;

  -- Client-side heuristics (whitelisted format, at most 10) + server-side check.
  if jsonb_typeof(p_payload -> 'flags') = 'array' and jsonb_array_length(p_payload -> 'flags') <= 10 then
    select coalesce(array_agg(distinct f order by f), '{}') into v_flags
      from jsonb_array_elements_text(p_payload -> 'flags') as t(f)
     where f ~ '^[a-z_]{1,40}$';
  end if;
  if v_lat is not null and public.coords_low_precision(v_lat, v_lng) then
    v_flags := array(select distinct unnest(v_flags || 'low_precision_coordinates'::text) order by 1);
  end if;

  v_code := p_payload ->> 'result_code';
  if v_code is null or v_code !~ '^[A-Z0-9_]{1,40}$' then
    v_code := null;
  end if;

  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := null;
  end;

  insert into public.gps_diagnostics (
    employee_id, user_id, action, result_code,
    latitude, longitude, accuracy_m, captured_at, reading_age_s,
    office_latitude, office_longitude, radius_m, max_accuracy_m, distance_m, geofence_check,
    client_distance_m, reading_count, fresh_count, good_count, approximate, cached, unstable, spread_m,
    quality, flags, elapsed_ms, permission, platform, os, browser, error, readings, client, user_agent, ip_address
  ) values (
    v_emp_id, v_uid,
    case when p_payload ->> 'action' in ('in', 'out') then p_payload ->> 'action' end,
    v_code,
    v_lat, v_lng, v_acc, v_captured, v_age,
    v_set.latitude, v_set.longitude, v_set.radius_m, v_set.max_accuracy_m, v_distance, v_check,
    public.gps_diag_num(p_payload, 'client_distance_m'),
    greatest(least(public.gps_diag_num(p_payload, 'reading_count'), 1000), 0)::integer,
    greatest(least(public.gps_diag_num(p_payload, 'fresh_count'), 1000), 0)::integer,
    greatest(least(public.gps_diag_num(p_payload, 'good_count'), 1000), 0)::integer,
    public.gps_diag_bool(p_payload, 'approximate'),
    public.gps_diag_bool(p_payload, 'cached'),
    public.gps_diag_bool(p_payload, 'unstable'),
    public.gps_diag_num(p_payload, 'spread_m'),
    public.gps_diag_text(p_payload, 'quality', 20),
    v_flags,
    greatest(least(public.gps_diag_num(p_payload, 'elapsed_ms'), 600000), 0)::integer,
    public.gps_diag_text(p_payload, 'permission', 20),
    public.gps_diag_text(p_payload, 'platform', 80),
    public.gps_diag_text(p_payload, 'os', 20),
    public.gps_diag_text(p_payload, 'browser', 20),
    case when jsonb_typeof(p_payload -> 'error') = 'object' then p_payload -> 'error' end,
    case when jsonb_typeof(p_payload -> 'readings') = 'array' and jsonb_array_length(p_payload -> 'readings') <= 40
         then p_payload -> 'readings' end,
    case when jsonb_typeof(p_payload -> 'client') = 'object' then p_payload -> 'client' end,
    left(v_headers ->> 'user-agent', 400),
    left(nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', v_headers ->> 'x-real-ip', ''), ',', 1)), ''), 64)
  )
  returning id into v_id;

  -- Temporary diagnostics: keep 30 days.
  delete from public.gps_diagnostics where server_time < now() - interval '30 days';

  return jsonb_build_object('ok', true, 'id', v_id, 'distance_m', v_distance, 'geofence_check', v_check);
end;
$$;

-- -----------------------------------------------------------------------------
-- Extra spoofing indicator on every punch attempt (record_punch is unchanged:
-- this trigger only appends a flag to the attempt log row it writes).
-- -----------------------------------------------------------------------------
create or replace function public.tg_location_logs_precision_flag()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.coords_low_precision(new.latitude, new.longitude)
     and not ('LOW_PRECISION_COORDINATES' = any (coalesce(new.flags, '{}'))) then
    new.flags := coalesce(new.flags, '{}') || 'LOW_PRECISION_COORDINATES'::text;
  end if;
  return new;
end;
$$;

drop trigger if exists location_logs_precision_flag on public.attendance_location_logs;
create trigger location_logs_precision_flag
  before insert on public.attendance_location_logs
  for each row execute function public.tg_location_logs_precision_flag();

-- -----------------------------------------------------------------------------
-- Privileges + RLS: only the function writes; only active admins read.
-- -----------------------------------------------------------------------------
revoke all on table public.gps_diagnostics from public, anon, authenticated;
grant select on table public.gps_diagnostics to authenticated;
grant all on table public.gps_diagnostics to service_role;
grant usage, select on all sequences in schema public to service_role;

alter table public.gps_diagnostics enable row level security;
drop policy if exists gps_diagnostics_select_admin on public.gps_diagnostics;
create policy gps_diagnostics_select_admin on public.gps_diagnostics
  for select to authenticated
  using ((select public.is_admin()));

revoke all on function public.gps_diag_num(jsonb, text) from public, anon, authenticated;
revoke all on function public.gps_diag_bool(jsonb, text) from public, anon, authenticated;
revoke all on function public.gps_diag_text(jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.coords_low_precision(double precision, double precision) from public, anon, authenticated;
revoke all on function public.tg_location_logs_precision_flag() from public, anon, authenticated;
revoke all on function public.log_gps_diagnostics(jsonb) from public, anon;
grant execute on function public.log_gps_diagnostics(jsonb) to authenticated;
