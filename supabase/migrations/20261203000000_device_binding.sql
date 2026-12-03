-- =============================================================================
--  PQ ATTENDANCE — One Employee = One Registered Device (WebAuthn)
--
--  Run once in the Supabase SQL Editor AFTER 20261127000000_pq_attendance.sql.
--  Idempotent and non-destructive: no existing rows are changed or deleted.
--  Device verification stays OFF until an admin enables
--  office_settings.require_registered_device (Admin → Devices).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. SETTINGS + TABLES
-- -----------------------------------------------------------------------------
alter table public.office_settings
  add column if not exists require_registered_device boolean not null default false;

-- One row per registered WebAuthn credential (history is kept: revoked rows stay)
create table if not exists public.employee_device_bindings (
  id                uuid primary key default gen_random_uuid(),
  employee_id       uuid not null references public.employees (id) on delete restrict,
  credential_id     text not null,                    -- base64url credential ID
  public_key        text not null,                    -- base64url COSE public key (never a private key)
  sign_count        bigint not null default 0,
  transports        text[] not null default '{}',
  device_name       text,
  device_type       text,
  authenticator_attachment text,
  backup_eligible   boolean not null default false,   -- true = synced passkey possible
  backed_up         boolean not null default false,
  aaguid            text,
  user_agent        text,
  status            text not null default 'active',
  is_active         boolean generated always as (status = 'active') stored,
  registered_at     timestamptz not null default now(),
  last_verified_at  timestamptz,
  revoked_at        timestamptz,
  revoked_by        uuid,
  revoke_reason     text,
  approved_by       uuid,                             -- admin who approved a replacement registration
  constraint device_bindings_status check (status in ('active', 'blocked', 'revoked', 'replaced')),
  constraint device_bindings_credential_unique unique (credential_id),
  constraint device_bindings_name_len check (device_name is null or char_length(device_name) <= 80)
);
-- An employee can never have two active devices (also protects against races).
create unique index if not exists device_bindings_one_active
  on public.employee_device_bindings (employee_id) where status = 'active';
create index if not exists device_bindings_employee_idx on public.employee_device_bindings (employee_id, registered_at desc);

-- Admin-approved permission to register a new device (replacement / recovery)
create table if not exists public.device_registration_grants (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete restrict,
  granted_by   uuid,
  reason       text not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '72 hours',
  used_at      timestamptz,
  used_binding_id uuid references public.employee_device_bindings (id) on delete set null,
  cancelled_at timestamptz,
  constraint device_grants_reason check (char_length(btrim(reason)) >= 5)
);
create index if not exists device_grants_employee_idx on public.device_registration_grants (employee_id, created_at desc);

-- Single-use WebAuthn challenges (server only)
create table if not exists public.webauthn_challenges (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  employee_id  uuid not null,
  purpose      text not null,
  challenge    text not null unique,
  binding_id   uuid,
  action       text,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  constraint webauthn_challenges_purpose check (purpose in ('register', 'punch')),
  constraint webauthn_challenges_action check (action is null or action in ('in', 'out'))
);
create index if not exists webauthn_challenges_user_idx on public.webauthn_challenges (user_id, created_at desc);

-- Short-lived, single-use proof that a punch was verified by the registered device
create table if not exists public.device_punch_tokens (
  token_hash   text primary key,                      -- sha256 hex of the token; the token itself is never stored
  employee_id  uuid not null,
  binding_id   uuid not null references public.employee_device_bindings (id) on delete cascade,
  action       text not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  constraint device_punch_tokens_action check (action in ('in', 'out'))
);

alter table public.attendance_location_logs
  add column if not exists device_binding_id uuid;

-- Audit log: allow device events
alter table public.attendance_audit_logs drop constraint if exists audit_entity;
alter table public.attendance_audit_logs add constraint audit_entity
  check (entity_type in ('attendance', 'employee', 'office_settings', 'holiday', 'device'));
alter table public.attendance_audit_logs drop constraint if exists audit_action;
alter table public.attendance_audit_logs add constraint audit_action
  check (action in ('create', 'update', 'delete', 'activate', 'deactivate', 'password_reset',
                    'register', 'block', 'unblock', 'revoke', 'approve_replacement', 'cancel_grant'));

-- -----------------------------------------------------------------------------
-- 2. SERVER-ONLY FUNCTIONS (called by the Vercel API with the service role)
-- -----------------------------------------------------------------------------

-- Can this employee register a device right now?
create or replace function public.device_registration_status(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emp   public.employees;
  v_grant public.device_registration_grants;
begin
  select * into v_emp from public.employees where id = p_employee_id;
  if not found then return jsonb_build_object('allowed', false, 'code', 'NO_EMPLOYEE'); end if;
  if not v_emp.is_active then return jsonb_build_object('allowed', false, 'code', 'EMPLOYEE_INACTIVE'); end if;

  if exists (select 1 from public.employee_device_bindings where employee_id = p_employee_id and status = 'active') then
    return jsonb_build_object('allowed', false, 'code', 'ALREADY_REGISTERED');
  end if;
  if exists (select 1 from public.employee_device_bindings where employee_id = p_employee_id and status = 'blocked') then
    return jsonb_build_object('allowed', false, 'code', 'DEVICE_BLOCKED');
  end if;
  if not exists (select 1 from public.employee_device_bindings where employee_id = p_employee_id) then
    return jsonb_build_object('allowed', true, 'code', 'FIRST_REGISTRATION');
  end if;

  select * into v_grant from public.device_registration_grants
   where employee_id = p_employee_id and used_at is null and cancelled_at is null and expires_at > now()
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('allowed', true, 'code', 'APPROVED_REPLACEMENT', 'grant_id', v_grant.id);
  end if;
  return jsonb_build_object('allowed', false, 'code', 'APPROVAL_REQUIRED');
end;
$$;

-- Issue a single-use challenge (rate limited: 10 per 5 minutes per user)
create or replace function public.device_create_challenge(
  p_user_id uuid, p_employee_id uuid, p_purpose text, p_challenge text,
  p_binding_id uuid default null, p_action text default null, p_ttl_seconds integer default 300
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.webauthn_challenges where user_id = p_user_id and expires_at < now() - interval '1 day';
  delete from public.device_punch_tokens where employee_id = p_employee_id and expires_at < now() - interval '1 day';
  if (select count(*) from public.webauthn_challenges
       where user_id = p_user_id and created_at > now() - interval '5 minutes') >= 10 then
    return false;
  end if;
  insert into public.webauthn_challenges (user_id, employee_id, purpose, challenge, binding_id, action, expires_at)
  values (p_user_id, p_employee_id, p_purpose, p_challenge, p_binding_id, p_action,
          now() + make_interval(secs => least(greatest(p_ttl_seconds, 30), 600)));
  return true;
end;
$$;

-- Atomically consume a challenge. Returns it once; expired/used/foreign → null.
create or replace function public.device_consume_challenge(p_challenge text, p_user_id uuid, p_purpose text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.webauthn_challenges;
begin
  update public.webauthn_challenges
     set used_at = now()
   where challenge = p_challenge and user_id = p_user_id and purpose = p_purpose
     and used_at is null and expires_at > now()
  returning * into v_row;
  if not found then return null; end if;
  return to_jsonb(v_row);
end;
$$;

-- Save a verified credential (transactional; enforces all binding rules)
create or replace function public.device_register_binding(
  p_employee_id uuid, p_credential_id text, p_public_key text, p_sign_count bigint,
  p_transports text[], p_device_name text, p_device_type text, p_authenticator_attachment text,
  p_backup_eligible boolean, p_backed_up boolean, p_aaguid text, p_user_agent text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status jsonb;
  v_grant_id uuid;
  v_grant public.device_registration_grants;
  v_row public.employee_device_bindings;
begin
  -- Serialise registrations of the same employee
  perform pg_advisory_xact_lock(hashtext('pq_device:' || p_employee_id::text));

  v_status := public.device_registration_status(p_employee_id);
  if not (v_status ->> 'allowed')::boolean then
    return jsonb_build_object('ok', false, 'code', v_status ->> 'code');
  end if;

  if exists (select 1 from public.employee_device_bindings where credential_id = p_credential_id) then
    return jsonb_build_object('ok', false, 'code', 'CREDENTIAL_IN_USE');
  end if;

  v_grant_id := nullif(v_status ->> 'grant_id', '')::uuid;
  if v_grant_id is not null then
    select * into v_grant from public.device_registration_grants where id = v_grant_id for update;
  end if;

  begin
    insert into public.employee_device_bindings (
      employee_id, credential_id, public_key, sign_count, transports, device_name, device_type,
      authenticator_attachment, backup_eligible, backed_up, aaguid, user_agent, approved_by
    ) values (
      p_employee_id, p_credential_id, p_public_key, coalesce(p_sign_count, 0), coalesce(p_transports, '{}'),
      left(nullif(btrim(p_device_name), ''), 80), left(p_device_type, 40), left(p_authenticator_attachment, 20),
      coalesce(p_backup_eligible, false), coalesce(p_backed_up, false), left(p_aaguid, 64), left(p_user_agent, 400),
      v_grant.granted_by
    )
    returning * into v_row;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_REGISTERED');
  end;

  if v_grant_id is not null then
    update public.device_registration_grants set used_at = now(), used_binding_id = v_row.id where id = v_grant_id;
  end if;

  insert into public.attendance_audit_logs (entity_type, entity_id, employee_id, action, reason, new_data, source)
  values ('device', v_row.id::text, p_employee_id, 'register',
          case when v_grant_id is null then 'First device registration' else 'Registered replacement device (admin approved)' end,
          jsonb_build_object('device_name', v_row.device_name, 'device_type', v_row.device_type,
                             'backup_eligible', v_row.backup_eligible, 'status', v_row.status),
          'employee');

  return jsonb_build_object('ok', true, 'code', 'REGISTERED', 'binding',
    jsonb_build_object('id', v_row.id, 'device_name', v_row.device_name, 'device_type', v_row.device_type,
                       'registered_at', v_row.registered_at, 'backup_eligible', v_row.backup_eligible));
end;
$$;

-- After a verified assertion: update the counter and issue a 2-minute punch token
create or replace function public.device_issue_punch_token(
  p_employee_id uuid, p_binding_id uuid, p_action text, p_token_hash text, p_new_sign_count bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_binding public.employee_device_bindings;
begin
  select * into v_binding from public.employee_device_bindings where id = p_binding_id for update;
  if not found or v_binding.employee_id <> p_employee_id then
    return jsonb_build_object('ok', false, 'code', 'DEVICE_NOT_REGISTERED');
  end if;
  if v_binding.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'DEVICE_NOT_ACTIVE');
  end if;
  if p_action not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTION');
  end if;
  update public.employee_device_bindings
     set sign_count = greatest(sign_count, coalesce(p_new_sign_count, 0)), last_verified_at = now()
   where id = p_binding_id;
  insert into public.device_punch_tokens (token_hash, employee_id, binding_id, action, expires_at)
  values (p_token_hash, p_employee_id, p_binding_id, p_action, now() + interval '2 minutes');
  return jsonb_build_object('ok', true, 'expires_in', 120);
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. ADMIN FUNCTIONS (admin JWT; every action audited with a reason)
-- -----------------------------------------------------------------------------
create or replace function public.admin_device_set_status(p_binding_id uuid, p_status text, p_reason text)
returns public.employee_device_bindings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old public.employee_device_bindings;
  v_row public.employee_device_bindings;
  v_action text;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage devices.' using errcode = '42501';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'A reason of at least 5 characters is required.' using errcode = '22023';
  end if;
  if p_status not in ('active', 'blocked', 'revoked') then
    raise exception 'Invalid device status.' using errcode = '22023';
  end if;

  select * into v_old from public.employee_device_bindings where id = p_binding_id for update;
  if not found then raise exception 'Device not found.' using errcode = '22023'; end if;
  if v_old.status in ('revoked', 'replaced') then
    raise exception 'This device was revoked and cannot be changed. Approve a replacement instead.' using errcode = '22023';
  end if;
  if v_old.status = p_status then return v_old; end if;

  v_action := case p_status when 'active' then 'unblock' when 'blocked' then 'block' else 'revoke' end;

  begin
    update public.employee_device_bindings
       set status = p_status,
           revoked_at = case when p_status = 'revoked' then now() else null end,
           revoked_by = case when p_status = 'active' then null else auth.uid() end,
           revoke_reason = case when p_status = 'active' then null else v_reason end
     where id = p_binding_id
    returning * into v_row;
  exception when unique_violation then
    raise exception 'This employee already has another active device.' using errcode = '22023';
  end;

  -- Outstanding punch tokens of a blocked/revoked device stop working at once
  if p_status <> 'active' then
    update public.device_punch_tokens set used_at = now() where binding_id = p_binding_id and used_at is null;
  end if;

  insert into public.attendance_audit_logs (entity_type, entity_id, employee_id, action, reason, old_data, new_data, changed_by, changed_by_name, source)
  values ('device', p_binding_id::text, v_row.employee_id, v_action, v_reason,
          jsonb_build_object('status', v_old.status, 'device_name', v_old.device_name),
          jsonb_build_object('status', v_row.status, 'device_name', v_row.device_name),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_row;
end;
$$;

-- Approve a replacement: the current device stops working immediately and the
-- employee may register one new device within 72 hours.
create or replace function public.admin_device_approve_replacement(p_employee_id uuid, p_reason text)
returns public.device_registration_grants
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_grant public.device_registration_grants;
  v_old jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage devices.' using errcode = '42501';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'A reason of at least 5 characters is required.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.employees where id = p_employee_id) then
    raise exception 'Employee not found.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('pq_device:' || p_employee_id::text));

  select jsonb_agg(jsonb_build_object('id', id, 'device_name', device_name, 'status', status)) into v_old
    from public.employee_device_bindings where employee_id = p_employee_id and status in ('active', 'blocked');

  update public.device_punch_tokens t set used_at = now()
    from public.employee_device_bindings b
   where t.binding_id = b.id and b.employee_id = p_employee_id and b.status in ('active', 'blocked') and t.used_at is null;
  update public.employee_device_bindings
     set status = 'replaced', revoked_at = now(), revoked_by = auth.uid(), revoke_reason = v_reason
   where employee_id = p_employee_id and status in ('active', 'blocked');

  update public.device_registration_grants set cancelled_at = now()
   where employee_id = p_employee_id and used_at is null and cancelled_at is null;
  insert into public.device_registration_grants (employee_id, granted_by, reason)
  values (p_employee_id, auth.uid(), v_reason)
  returning * into v_grant;

  insert into public.attendance_audit_logs (entity_type, entity_id, employee_id, action, reason, old_data, new_data, changed_by, changed_by_name, source)
  values ('device', v_grant.id::text, p_employee_id, 'approve_replacement', v_reason,
          jsonb_build_object('replaced_devices', coalesce(v_old, '[]'::jsonb)),
          jsonb_build_object('registration_allowed_until', v_grant.expires_at),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_grant;
end;
$$;

create or replace function public.admin_device_cancel_grant(p_grant_id uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_grant public.device_registration_grants;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage devices.' using errcode = '42501';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'A reason of at least 5 characters is required.' using errcode = '22023';
  end if;
  update public.device_registration_grants set cancelled_at = now()
   where id = p_grant_id and used_at is null and cancelled_at is null
  returning * into v_grant;
  if not found then raise exception 'No pending approval found.' using errcode = '22023'; end if;
  insert into public.attendance_audit_logs (entity_type, entity_id, employee_id, action, reason, changed_by, changed_by_name, source)
  values ('device', p_grant_id::text, v_grant.employee_id, 'cancel_grant', v_reason,
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return true;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. RECORD_PUNCH WITH DEVICE VERIFICATION
-- -----------------------------------------------------------------------------
-- The old 5-argument signature is dropped so it cannot be used to bypass the
-- device check. Geofence, accuracy, freshness, rate limit and attendance rules
-- are unchanged; the device check is added after the rate limit.
drop function if exists public.record_punch(text, double precision, double precision, double precision, timestamptz);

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
  v_token     public.device_punch_tokens;
  v_binding   public.employee_device_bindings;
  v_binding_id uuid;
  v_device_code text;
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

  -- (a2) registered-device verification (single-use, 2-minute token from the API)
  if p_device_token is not null and char_length(p_device_token) between 20 and 200 then
    update public.device_punch_tokens
       set used_at = v_now
     where token_hash = encode(sha256(convert_to(p_device_token, 'UTF8')), 'hex')
       and employee_id = v_emp.id and action = p_action
       and used_at is null and expires_at > v_now
    returning * into v_token;
    if found then
      select * into v_binding from public.employee_device_bindings where id = v_token.binding_id;
      if found and v_binding.status = 'active' and v_binding.employee_id = v_emp.id then
        v_binding_id := v_binding.id;
      else
        v_device_code := 'DEVICE_NOT_ACTIVE';
      end if;
    else
      v_device_code := 'DEVICE_TOKEN_INVALID';
    end if;
  elsif p_device_token is not null then
    v_device_code := 'DEVICE_TOKEN_INVALID';
  end if;

  if v_set.require_registered_device and v_binding_id is null then
    if v_code is null then
      v_code := coalesce(v_device_code, 'DEVICE_VERIFICATION_REQUIRED');
    end if;
  elsif v_device_code is not null then
    v_flags := v_flags || v_device_code;   -- not enforced yet: record, do not block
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
    device_captured_at, server_time, accepted, result_code, flags, ip_address, user_agent, attendance_id, device_binding_id
  ) values (
    v_emp.id, v_uid, p_action,
    case when coalesce(v_coords_ok, false) then p_latitude end,
    case when coalesce(v_coords_ok, false) then p_longitude end,
    case when p_accuracy between 0 and 1000000 then p_accuracy end,
    round(v_distance::numeric, 1),
    p_captured_at, v_now, v_code = 'SUCCESS', v_code, v_flags, v_ip, v_ua,
    case when v_code = 'SUCCESS' then v_att.id end,
    v_binding_id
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
    when 'DEVICE_VERIFICATION_REQUIRED' then 'Punching requires your registered device. Verify with your fingerprint, face or device PIN and try again.'
    when 'DEVICE_TOKEN_INVALID' then 'Device verification expired or was already used. Please try again.'
    when 'DEVICE_NOT_ACTIVE' then 'Your registered device is blocked or revoked. Contact the administrator.'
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
    'device_verified', v_binding_id is not null,
    'attendance',      case when v_code = 'SUCCESS' then to_jsonb(v_att) end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. PRIVILEGES + ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
revoke all on table public.employee_device_bindings, public.device_registration_grants,
                    public.webauthn_challenges, public.device_punch_tokens from anon, authenticated;
grant select on table public.employee_device_bindings, public.device_registration_grants to authenticated;
grant all on table public.employee_device_bindings, public.device_registration_grants,
                   public.webauthn_challenges, public.device_punch_tokens to service_role;

alter table public.employee_device_bindings enable row level security;
alter table public.device_registration_grants enable row level security;
alter table public.webauthn_challenges enable row level security;
alter table public.device_punch_tokens enable row level security;

drop policy if exists device_bindings_select on public.employee_device_bindings;
create policy device_bindings_select on public.employee_device_bindings
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

drop policy if exists device_grants_select on public.device_registration_grants;
create policy device_grants_select on public.device_registration_grants
  for select to authenticated
  using (employee_id = (select public.my_employee_id()) or (select public.is_admin()));

revoke all on function public.device_registration_status(uuid) from public, anon, authenticated;
revoke all on function public.device_create_challenge(uuid, uuid, text, text, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.device_consume_challenge(text, uuid, text) from public, anon, authenticated;
revoke all on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text) from public, anon, authenticated;
revoke all on function public.device_issue_punch_token(uuid, uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.device_registration_status(uuid) to service_role;
grant execute on function public.device_create_challenge(uuid, uuid, text, text, uuid, text, integer) to service_role;
grant execute on function public.device_consume_challenge(text, uuid, text) to service_role;
grant execute on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text) to service_role;
grant execute on function public.device_issue_punch_token(uuid, uuid, text, text, bigint) to service_role;

revoke all on function public.admin_device_set_status(uuid, text, text) from public, anon;
revoke all on function public.admin_device_approve_replacement(uuid, text) from public, anon;
revoke all on function public.admin_device_cancel_grant(uuid, text) from public, anon;
grant execute on function public.admin_device_set_status(uuid, text, text) to authenticated;
grant execute on function public.admin_device_approve_replacement(uuid, text) to authenticated;
grant execute on function public.admin_device_cancel_grant(uuid, text) to authenticated;

revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) from public, anon;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) to authenticated;
