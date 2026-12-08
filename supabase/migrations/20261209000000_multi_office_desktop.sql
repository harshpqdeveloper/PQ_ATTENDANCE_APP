-- =============================================================================
--  PQ ATTENDANCE — Multi-location offices + Windows desktop attendance
--
--  Run once in the Supabase SQL Editor AFTER all earlier migrations
--  (20261127 base, 20261203 device binding, 20261204 GPS diagnostics,
--  20261208 task management). Idempotent: safe to run again.
--
--  Non-destructive: no existing attendance, log or device rows are changed.
--  Every employee starts in 'mobile' mode (GPS + geofence exactly as before);
--  nothing changes for anyone until an admin assigns them to 'desktop' mode.
--
--  Desktop attendance = ALL of these, verified on the server:
--    1. the signed-in employee is active and in 'desktop' mode,
--    2. they are assigned to an active office that has its static IP(s) set,
--    3. the punch is signed by their registered, non-synced Windows Hello
--       passkey (verified by the Vercel API before calling this database),
--    4. the request's public IP (read by the API from the hosting platform,
--       never from frontend JavaScript) belongs to THEIR office's network.
--  GPS is not used for desktop punches, and coordinates are never invented.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABLES + COLUMNS
-- -----------------------------------------------------------------------------
create table if not exists public.offices (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  address     text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  constraint offices_name_len    check (char_length(btrim(name)) between 2 and 80),
  constraint offices_address_len check (address is null or char_length(address) <= 300)
);
create unique index if not exists offices_name_unique on public.offices (lower(btrim(name)));

-- Static public IPs / networks of each office (admin-only; never sent to employees).
-- A single IP is stored as /32 (IPv4) or /128 (IPv6). Two ACTIVE networks can
-- never overlap, so every public IP maps to at most one office.
create table if not exists public.office_networks (
  id          uuid primary key default gen_random_uuid(),
  office_id   uuid not null references public.offices (id) on delete cascade,
  network     cidr not null,
  label       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  constraint office_networks_label_len check (label is null or char_length(label) <= 60),
  constraint office_networks_prefix check (
    (family(network) = 4 and masklen(network) >= 24) or (family(network) = 6 and masklen(network) >= 48)),
  constraint office_networks_no_overlap exclude using gist (network inet_ops with &&) where (is_active)
);
create index if not exists office_networks_office_idx on public.office_networks (office_id);

-- Employee → office assignment + attendance mode (changed only by admins)
alter table public.employees
  add column if not exists office_id uuid references public.offices (id) on delete set null,
  add column if not exists attendance_mode text not null default 'mobile';
alter table public.employees drop constraint if exists employees_attendance_mode;
alter table public.employees add constraint employees_attendance_mode check (attendance_mode in ('mobile', 'desktop'));
create index if not exists employees_office_idx on public.employees (office_id);

-- Registered devices: what the device was registered as, and from where
alter table public.employee_device_bindings
  add column if not exists device_class text not null default 'mobile',
  add column if not exists registered_ip inet,
  add column if not exists registered_office_id uuid references public.offices (id) on delete set null;
alter table public.employee_device_bindings drop constraint if exists device_bindings_class;
alter table public.employee_device_bindings add constraint device_bindings_class check (device_class in ('mobile', 'desktop'));

-- Attendance: office, verified public IP and device of desktop punches
alter table public.attendance
  add column if not exists punch_in_office_id  uuid references public.offices (id) on delete set null,
  add column if not exists punch_out_office_id uuid references public.offices (id) on delete set null,
  add column if not exists punch_in_ip  inet,
  add column if not exists punch_out_ip inet,
  add column if not exists punch_in_device_id  uuid references public.employee_device_bindings (id) on delete set null,
  add column if not exists punch_out_device_id uuid references public.employee_device_bindings (id) on delete set null;
alter table public.attendance drop constraint if exists attendance_in_source;
alter table public.attendance add constraint attendance_in_source
  check (punch_in_source is null or punch_in_source in ('gps', 'admin', 'desktop'));
alter table public.attendance drop constraint if exists attendance_out_source;
alter table public.attendance add constraint attendance_out_source
  check (punch_out_source is null or punch_out_source in ('gps', 'admin', 'desktop'));

-- Punch-attempt log: method + assigned / verified office of every attempt
alter table public.attendance_location_logs
  add column if not exists method text not null default 'gps',
  add column if not exists assigned_office_id uuid references public.offices (id) on delete set null,
  add column if not exists verified_office_id uuid references public.offices (id) on delete set null;
alter table public.attendance_location_logs drop constraint if exists location_logs_method;
alter table public.attendance_location_logs add constraint location_logs_method check (method in ('gps', 'desktop'));
create index if not exists location_logs_rejected_idx on public.attendance_location_logs (server_time desc) where not accepted;
create index if not exists location_logs_desktop_ok_idx on public.attendance_location_logs (verified_office_id, server_time desc)
  where accepted and method = 'desktop';

-- Audit log: office + network events
alter table public.attendance_audit_logs drop constraint if exists audit_entity;
alter table public.attendance_audit_logs add constraint audit_entity
  check (entity_type in ('attendance', 'employee', 'office_settings', 'holiday', 'device', 'office', 'office_network'));
alter table public.attendance_audit_logs drop constraint if exists audit_action;
alter table public.attendance_audit_logs add constraint audit_action
  check (action in ('create', 'update', 'delete', 'activate', 'deactivate', 'password_reset',
                    'register', 'block', 'unblock', 'revoke', 'approve_replacement', 'cancel_grant',
                    'assign_office'));

-- -----------------------------------------------------------------------------
-- 2. GUARDS
-- -----------------------------------------------------------------------------
-- Office assignment / attendance mode change only through admin_set_employee_office
-- (which checks is_admin() and writes an audit entry). Blocks direct changes by
-- the app roles, including the service-role API.
create or replace function public.tg_employees_office_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.office_id is distinct from old.office_id or new.attendance_mode is distinct from old.attendance_mode)
     and coalesce(current_setting('app.office_assignment', true), '') <> 'admin'
     and current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'Office assignment can only be changed by an administrator (Admin → Device & Network).' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists employees_office_guard on public.employees;
create trigger employees_office_guard
  before update on public.employees
  for each row execute function public.tg_employees_office_guard();

create or replace function public.tg_offices_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists offices_stamp on public.offices;
create trigger offices_stamp before update on public.offices
  for each row execute function public.tg_offices_stamp();
drop trigger if exists office_networks_stamp on public.office_networks;
create trigger office_networks_stamp before update on public.office_networks
  for each row execute function public.tg_offices_stamp();

-- -----------------------------------------------------------------------------
-- 3. HELPERS
-- -----------------------------------------------------------------------------
-- One host address from text (what the API read from the hosting platform).
-- IPv4-mapped IPv6 (::ffff:a.b.c.d) becomes plain IPv4. Invalid → null.
create or replace function public.parse_client_ip(p_ip text)
returns inet
language plpgsql
immutable
set search_path = ''
as $$
declare
  v inet;
begin
  if p_ip is null or char_length(p_ip) > 64 then return null; end if;
  begin
    v := btrim(p_ip)::inet;
  exception when others then
    return null;
  end;
  if family(v) = 6 and v <<= '::ffff:0.0.0.0/96'::inet then
    v := regexp_replace(host(v), '^::ffff:', '', 'i')::inet;
  end if;
  if masklen(v) <> (case family(v) when 4 then 32 else 128 end) then return null; end if;
  return v;
end;
$$;

-- Private, loopback, link-local, CGNAT, multicast and other non-public ranges:
-- a request reaching the server can never come from these, so they are refused
-- as office IPs (prevents configuration mistakes like 192.168.1.10).
create or replace function public.is_non_public_network(p_net inet)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1
      from unnest(array[
        '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
        '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3',
        '::/127', '::ffff:0:0/96', '64:ff9b::/96', '100::/64', 'fc00::/7', 'fe80::/10', 'ff00::/8'
      ]::cidr[]) r
     where p_net && r
  );
$$;

-- Result codes that count as unauthorized punch attempts on the admin dashboard
create or replace function public.is_security_rejection(p_code text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_code in (
    'UNAUTHORIZED_NETWORK', 'WRONG_OFFICE', 'NETWORK_INACTIVE', 'NETWORK_UNVERIFIED',
    'DEVICE_NOT_REGISTERED', 'DEVICE_NOT_ACTIVE', 'DEVICE_NOT_DESKTOP', 'DEVICE_MISMATCH',
    'DEVICE_VERIFICATION_FAILED', 'DEVICE_VERIFICATION_REQUIRED', 'DESKTOP_MODE_REQUIRED'
  ), false);
$$;

-- Employee-facing message for a desktop verification code
create or replace function public.desktop_message(p_code text, p_assigned text default null, p_detected text default null)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_code
    when 'READY' then 'Registered desktop and office network verified.'
    when 'NO_EMPLOYEE' then 'No employee profile is linked to this account. Please contact your administrator.'
    when 'EMPLOYEE_INACTIVE' then 'Your account is deactivated. Please contact your administrator.'
    when 'NOT_DESKTOP_MODE' then 'Your account uses mobile GPS attendance. Punch from your registered phone.'
    when 'NO_OFFICE_ASSIGNED' then 'You are not assigned to an office yet. Please contact your administrator.'
    when 'OFFICE_INACTIVE' then format('Your assigned office (%s) is inactive. Please contact your administrator.', coalesce(p_assigned, 'office'))
    when 'OFFICE_NETWORK_NOT_CONFIGURED' then format('The office network for %s is not configured yet. Please contact your administrator.', coalesce(p_assigned, 'your office'))
    when 'DEVICE_NOT_REGISTERED' then 'Your device is not registered. Register this office desktop with Windows Hello while connected to the office network, or contact your administrator.'
    when 'DEVICE_NOT_ACTIVE' then 'Your registered device is blocked or revoked. Please contact your administrator.'
    when 'DEVICE_NOT_DESKTOP' then 'Your registered device is not an office desktop. Please contact your administrator to approve registering this desktop.'
    when 'DEVICE_MISMATCH' then 'This is not the desktop registered for your account. Please contact your administrator.'
    when 'DEVICE_VERIFICATION_FAILED' then 'This device could not be verified as your registered office desktop. Please try again or contact your administrator.'
    when 'NETWORK_UNVERIFIED' then 'Your network could not be verified. Please try again or contact your administrator.'
    when 'UNAUTHORIZED_NETWORK' then 'You are connected to an unauthorized office network. Connect to your office network and try again, or contact your administrator.'
    when 'NETWORK_INACTIVE' then 'This office network is disabled. Please contact your administrator.'
    when 'WRONG_OFFICE' then format('You are assigned to %s but your current network belongs to %s.', coalesce(p_assigned, 'another office'), coalesce(p_detected, 'another office'))
    else 'Desktop attendance could not be verified. Please contact your administrator.'
  end;
$$;

-- Which office network (if any) an IP belongs to, judged against the employee's office
create or replace function public.desktop_network_state(p_office_id uuid, p_ip inet)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m record;
begin
  if p_ip is null then
    return jsonb_build_object('state', 'unverified');
  end if;
  select n.id as network_id, n.is_active as network_active, o.id as office_id, o.name as office_name, o.is_active as office_active
    into m
    from public.office_networks n
    join public.offices o on o.id = n.office_id
   where p_ip <<= n.network
   order by (n.is_active and o.is_active) desc, (o.id = p_office_id) desc, masklen(n.network) desc
   limit 1;
  if not found then
    return jsonb_build_object('state', 'unauthorized');
  end if;
  if not m.network_active or not m.office_active then
    return jsonb_build_object('state', 'inactive', 'office_id', m.office_id, 'office_name', m.office_name);
  end if;
  if p_office_id is null or m.office_id <> p_office_id then
    return jsonb_build_object('state', 'wrong_office', 'office_id', m.office_id, 'office_name', m.office_name);
  end if;
  return jsonb_build_object('state', 'ok', 'office_id', m.office_id, 'office_name', m.office_name, 'network_id', m.network_id);
end;
$$;

-- Full desktop verification of one employee (validation order = result order).
-- p_binding_id: the credential that signed this punch (null for status checks).
create or replace function public.desktop_check(p_emp public.employees, p_ip inet, p_binding_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_office  public.offices;
  v_nets    integer := 0;
  v_bind    public.employee_device_bindings;
  v_device  jsonb;
  v_network jsonb;
  v_code    text;
begin
  if p_emp.office_id is not null then
    select * into v_office from public.offices where id = p_emp.office_id;
    select count(*) into v_nets from public.office_networks where office_id = p_emp.office_id and is_active;
  end if;

  select * into v_bind from public.employee_device_bindings where employee_id = p_emp.id and status = 'active';
  if found then
    v_device := jsonb_build_object(
      'state', case when v_bind.device_class <> 'desktop' then 'not_desktop'
                    when p_binding_id is not null and p_binding_id <> v_bind.id then 'mismatch'
                    else 'ok' end,
      'id', v_bind.id, 'name', v_bind.device_name, 'device_type', v_bind.device_type,
      'device_class', v_bind.device_class, 'registered_at', v_bind.registered_at,
      'last_verified_at', v_bind.last_verified_at);
  elsif exists (select 1 from public.employee_device_bindings where employee_id = p_emp.id and status = 'blocked') then
    v_device := jsonb_build_object('state', 'blocked');
  else
    v_device := jsonb_build_object('state', 'none',
      'can_register', coalesce((public.device_registration_status(p_emp.id) ->> 'allowed')::boolean, false));
  end if;

  v_network := public.desktop_network_state(p_emp.office_id, p_ip);

  v_code := case
    when not p_emp.is_active then 'EMPLOYEE_INACTIVE'
    when p_emp.attendance_mode <> 'desktop' then 'NOT_DESKTOP_MODE'
    when v_office.id is null then 'NO_OFFICE_ASSIGNED'
    when not v_office.is_active then 'OFFICE_INACTIVE'
    when v_nets = 0 then 'OFFICE_NETWORK_NOT_CONFIGURED'
    when v_device ->> 'state' = 'none' then 'DEVICE_NOT_REGISTERED'
    when v_device ->> 'state' = 'blocked' then 'DEVICE_NOT_ACTIVE'
    when v_device ->> 'state' = 'not_desktop' then 'DEVICE_NOT_DESKTOP'
    when v_device ->> 'state' = 'mismatch' then 'DEVICE_MISMATCH'
    when v_network ->> 'state' = 'unverified' then 'NETWORK_UNVERIFIED'
    when v_network ->> 'state' = 'unauthorized' then 'UNAUTHORIZED_NETWORK'
    when v_network ->> 'state' = 'inactive' then 'NETWORK_INACTIVE'
    when v_network ->> 'state' = 'wrong_office' then 'WRONG_OFFICE'
    else 'READY'
  end;

  return jsonb_build_object(
    'ok', v_code = 'READY',
    'code', v_code,
    'message', public.desktop_message(v_code, v_office.name, v_network ->> 'office_name'),
    'mode', p_emp.attendance_mode,
    'office', case when v_office.id is not null then jsonb_build_object(
                'id', v_office.id, 'name', v_office.name, 'is_active', v_office.is_active, 'networks_configured', v_nets > 0) end,
    'device', v_device,
    'network', v_network);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. SERVER-ONLY FUNCTIONS (called by the Vercel API with the service role)
-- -----------------------------------------------------------------------------

-- Employee desktop status for the dashboard (no punch is made)
create or replace function public.desktop_status(p_user_id uuid, p_ip text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emp public.employees;
  v_ip  inet := public.parse_client_ip(p_ip);
begin
  select * into v_emp from public.employees where user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE', 'message', public.desktop_message('NO_EMPLOYEE'));
  end if;
  return public.desktop_check(v_emp, v_ip, null) || jsonb_build_object('ip', host(v_ip));
end;
$$;

-- Admin "detect my current IP": which office (if any) an IP maps to
create or replace function public.desktop_ip_lookup(p_ip text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ip     inet := public.parse_client_ip(p_ip);
  v_office jsonb;
  m        record;
begin
  if v_ip is null then
    return jsonb_build_object('ip', null, 'office', null);
  end if;
  select n.id as network_id, n.network, n.is_active as network_active, o.id as office_id, o.name as office_name, o.is_active as office_active
    into m
    from public.office_networks n join public.offices o on o.id = n.office_id
   where v_ip <<= n.network
   order by (n.is_active and o.is_active) desc, masklen(n.network) desc
   limit 1;
  if found then
    v_office := jsonb_build_object('id', m.office_id, 'name', m.office_name, 'is_active', m.office_active,
                                   'network', m.network::text, 'network_active', m.network_active);
  end if;
  return jsonb_build_object('ip', host(v_ip), 'family', family(v_ip),
                            'private', public.is_non_public_network(v_ip), 'office', v_office);
end;
$$;

-- May this employee register a device from this IP? (desktop mode: only from
-- the assigned office's network; mobile mode: unchanged rules)
create or replace function public.desktop_registration_check(p_employee_id uuid, p_ip text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emp    public.employees;
  v_office public.offices;
  v_net    jsonb;
  v_code   text;
begin
  select * into v_emp from public.employees where id = p_employee_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE', 'message', public.desktop_message('NO_EMPLOYEE'));
  end if;
  if v_emp.attendance_mode <> 'desktop' then
    return jsonb_build_object('ok', true, 'desktop', false);
  end if;

  if v_emp.office_id is not null then
    select * into v_office from public.offices where id = v_emp.office_id;
  end if;
  v_net := public.desktop_network_state(v_emp.office_id, public.parse_client_ip(p_ip));
  v_code := case
    when v_office.id is null then 'NO_OFFICE_ASSIGNED'
    when not v_office.is_active then 'OFFICE_INACTIVE'
    when not exists (select 1 from public.office_networks where office_id = v_office.id and is_active) then 'OFFICE_NETWORK_NOT_CONFIGURED'
    when v_net ->> 'state' = 'unverified' then 'NETWORK_UNVERIFIED'
    when v_net ->> 'state' = 'unauthorized' then 'UNAUTHORIZED_NETWORK'
    when v_net ->> 'state' = 'inactive' then 'NETWORK_INACTIVE'
    when v_net ->> 'state' = 'wrong_office' then 'WRONG_OFFICE'
    else null
  end;
  if v_code is not null then
    return jsonb_build_object('ok', false, 'desktop', true, 'code', v_code,
      'message', case when v_code in ('UNAUTHORIZED_NETWORK', 'WRONG_OFFICE', 'NETWORK_INACTIVE', 'NETWORK_UNVERIFIED')
                      then format('Register your office desktop while connected to the %s office network. ', v_office.name)
                      else '' end
                 || public.desktop_message(v_code, v_office.name, v_net ->> 'office_name'));
  end if;
  return jsonb_build_object('ok', true, 'desktop', true, 'office_id', v_office.id, 'office_name', v_office.name);
end;
$$;

-- Device registration (replaces the 12-argument version): same rules as before,
-- plus desktop-mode rules. Called by /api/device/register-verify AFTER the
-- WebAuthn registration response was verified.
drop function if exists public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text);

create or replace function public.device_register_binding(
  p_employee_id uuid, p_credential_id text, p_public_key text, p_sign_count bigint,
  p_transports text[], p_device_name text, p_device_type text, p_authenticator_attachment text,
  p_backup_eligible boolean, p_backed_up boolean, p_aaguid text, p_user_agent text,
  p_client_ip text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status   jsonb;
  v_grant_id uuid;
  v_grant    public.device_registration_grants;
  v_row      public.employee_device_bindings;
  v_emp      public.employees;
  v_check    jsonb;
  v_class    text := 'mobile';
  v_office   uuid;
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

  -- Desktop mode: register only from the assigned office network, only a
  -- device-bound (non-synced) platform passkey, never a phone or tablet.
  select * into v_emp from public.employees where id = p_employee_id;
  if v_emp.attendance_mode = 'desktop' then
    v_check := public.desktop_registration_check(p_employee_id, p_client_ip);
    if not (v_check ->> 'ok')::boolean then
      return jsonb_build_object('ok', false, 'code', v_check ->> 'code', 'message', v_check ->> 'message');
    end if;
    if coalesce(p_backup_eligible, false) then
      return jsonb_build_object('ok', false, 'code', 'SYNCED_PASSKEY_NOT_ALLOWED');
    end if;
    if p_authenticator_attachment = 'cross-platform' then
      return jsonb_build_object('ok', false, 'code', 'DESKTOP_AUTHENTICATOR_REQUIRED');
    end if;
    -- From the user agent: display-level check only (stops honest mistakes, not
    -- an identity proof — the office network + passkey rules above are the controls).
    if p_device_type in ('iPhone', 'iPad', 'Android phone', 'Android tablet') then
      return jsonb_build_object('ok', false, 'code', 'DESKTOP_DEVICE_REQUIRED');
    end if;
    v_class := 'desktop';
    v_office := v_emp.office_id;
  end if;

  v_grant_id := nullif(v_status ->> 'grant_id', '')::uuid;
  if v_grant_id is not null then
    select * into v_grant from public.device_registration_grants where id = v_grant_id for update;
  end if;

  begin
    insert into public.employee_device_bindings (
      employee_id, credential_id, public_key, sign_count, transports, device_name, device_type,
      authenticator_attachment, backup_eligible, backed_up, aaguid, user_agent, approved_by,
      device_class, registered_ip, registered_office_id
    ) values (
      p_employee_id, p_credential_id, p_public_key, coalesce(p_sign_count, 0), coalesce(p_transports, '{}'),
      left(nullif(btrim(p_device_name), ''), 80), left(p_device_type, 40), left(p_authenticator_attachment, 20),
      coalesce(p_backup_eligible, false), coalesce(p_backed_up, false), left(p_aaguid, 64), left(p_user_agent, 400),
      v_grant.granted_by, v_class, public.parse_client_ip(p_client_ip), v_office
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
                             'backup_eligible', v_row.backup_eligible, 'status', v_row.status,
                             'device_class', v_row.device_class, 'registered_ip', host(v_row.registered_ip),
                             'registered_office_id', v_row.registered_office_id),
          'employee');

  return jsonb_build_object('ok', true, 'code', 'REGISTERED', 'binding',
    jsonb_build_object('id', v_row.id, 'device_name', v_row.device_name, 'device_type', v_row.device_type,
                       'registered_at', v_row.registered_at, 'backup_eligible', v_row.backup_eligible,
                       'device_class', v_row.device_class));
end;
$$;

-- Desktop punch. Called by /api/desktop/punch AFTER it verified the WebAuthn
-- assertion of p_binding_id (or with p_device_failure when that failed).
-- p_ip is the public IP the API read from the hosting platform.
-- Every attempt (accepted or rejected) is written to attendance_location_logs.
create or replace function public.record_desktop_punch(
  p_user_id        uuid,
  p_action         text,
  p_ip             text,
  p_binding_id     uuid default null,
  p_new_sign_count bigint default null,
  p_user_agent     text default null,
  p_device_failure text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz := now();
  v_today    date := (now() at time zone 'Asia/Kolkata')::date;
  v_emp      public.employees;
  v_ip       inet := public.parse_client_ip(p_ip);
  v_check    jsonb;
  v_code     text;
  v_att      public.attendance;
  v_has_row  boolean := false;
  v_recent   integer;
  v_failure  text := p_device_failure;
  v_verified uuid;
  v_message  text;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_AUTHENTICATED', 'message', 'Your session has expired. Please log in again.');
  end if;
  if p_action is null or p_action not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTION', 'message', 'Invalid punch action.');
  end if;

  select * into v_emp from public.employees where user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NO_EMPLOYEE_PROFILE',
      'message', 'No employee profile is linked to this account. Contact the administrator.');
  end if;

  -- Same lock as GPS punches: one punch per employee at a time.
  perform pg_advisory_xact_lock(hashtext('pq_punch:' || v_emp.id::text));

  -- A punch needs a credential whose signature the API verified.
  if v_failure is null and p_binding_id is null then
    v_failure := 'DEVICE_VERIFICATION_FAILED';
  end if;
  if v_failure is not null and v_failure not in ('DEVICE_VERIFICATION_FAILED', 'DEVICE_MISMATCH', 'DEVICE_NOT_REGISTERED') then
    v_failure := 'DEVICE_VERIFICATION_FAILED';
  end if;

  -- (a) rate limit (all punch attempts, GPS + desktop)
  select count(*) into v_recent
    from public.attendance_location_logs
   where employee_id = v_emp.id and server_time > v_now - interval '5 minutes';
  if v_recent >= 15 then
    v_code := 'TOO_MANY_ATTEMPTS';
  end if;

  -- (b) employee → office → device → public IP → office match
  v_check := public.desktop_check(v_emp, v_ip, p_binding_id);
  if v_check -> 'network' ->> 'state' in ('ok', 'wrong_office') then
    v_verified := (v_check -> 'network' ->> 'office_id')::uuid;
  end if;
  if v_code is null and v_check ->> 'code' in ('EMPLOYEE_INACTIVE', 'NOT_DESKTOP_MODE', 'NO_OFFICE_ASSIGNED', 'OFFICE_INACTIVE', 'OFFICE_NETWORK_NOT_CONFIGURED') then
    v_code := v_check ->> 'code';
  end if;
  if v_code is null and v_failure is not null then
    v_code := v_failure;
  end if;
  if v_code is null and not (v_check ->> 'ok')::boolean then
    v_code := v_check ->> 'code';
  end if;

  -- Verified signature from the registered device: advance its counter
  if v_failure is null and v_check -> 'device' ->> 'state' = 'ok' then
    update public.employee_device_bindings
       set sign_count = greatest(sign_count, coalesce(p_new_sign_count, 0)), last_verified_at = v_now
     where id = p_binding_id;
  end if;

  -- (c) attendance state rules (identical to GPS punches)
  if v_code is null then
    select * into v_att from public.attendance
     where employee_id = v_emp.id and attendance_date = v_today
     for update;
    v_has_row := found;
    if p_action = 'in' then
      if v_has_row then v_code := 'ALREADY_PUNCHED_IN'; end if;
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

  -- (d) record attendance (no GPS coordinates: none are measured or invented)
  if v_code is null then
    perform set_config('app.change_source', 'punch', true);
    if p_action = 'in' then
      begin
        insert into public.attendance (
          employee_id, attendance_date, punch_in_at, punch_in_source,
          punch_in_office_id, punch_in_ip, punch_in_device_id
        ) values (
          v_emp.id, v_today, v_now, 'desktop', v_verified, v_ip, p_binding_id
        )
        returning * into v_att;
        v_code := 'SUCCESS';
      exception when unique_violation then
        v_code := 'ALREADY_PUNCHED_IN';
      end;
    else
      update public.attendance
         set punch_out_at        = v_now,
             punch_out_source    = 'desktop',
             punch_out_office_id = v_verified,
             punch_out_ip        = v_ip,
             punch_out_device_id = p_binding_id
       where id = v_att.id
      returning * into v_att;
      v_code := 'SUCCESS';
    end if;
  end if;

  insert into public.attendance_location_logs (
    employee_id, user_id, action, server_time, accepted, result_code, flags, ip_address, user_agent,
    attendance_id, device_binding_id, method, assigned_office_id, verified_office_id
  ) values (
    v_emp.id, p_user_id, p_action, v_now, v_code = 'SUCCESS', v_code, '{}', host(v_ip), left(p_user_agent, 400),
    case when v_code = 'SUCCESS' then v_att.id end,
    case when v_failure is null then p_binding_id end,
    'desktop', v_emp.office_id, v_verified
  );

  v_message := case v_code
    when 'SUCCESS' then case p_action when 'in' then 'Punch In recorded successfully.' else 'Punch Out recorded successfully.' end
    when 'ALREADY_PUNCHED_IN' then 'You have already punched in today.'
    when 'ALREADY_PUNCHED_OUT' then 'You have already punched out today.'
    when 'NOT_PUNCHED_IN' then 'You must punch in before you can punch out.'
    when 'PUNCH_OUT_TOO_SOON' then 'Punch Out is allowed only after at least 1 minute from Punch In.'
    when 'TOO_MANY_ATTEMPTS' then 'Too many attempts. Please wait a few minutes and try again.'
    when 'NOT_DESKTOP_MODE' then 'Your account uses mobile GPS attendance. Punch from your registered phone.'
    else public.desktop_message(v_code, v_check -> 'office' ->> 'name', v_check -> 'network' ->> 'office_name')
  end;

  return jsonb_build_object(
    'ok',              v_code = 'SUCCESS',
    'code',            v_code,
    'message',         v_message,
    'action',          p_action,
    'method',          'desktop',
    'server_time',     v_now,
    'attendance_date', v_today,
    'ip',              host(v_ip),
    'office',          v_check -> 'office',
    'verified_office', case when v_verified is not null then jsonb_build_object('id', v_verified, 'name', v_check -> 'network' ->> 'office_name') end,
    'device_verified', v_failure is null and v_check -> 'device' ->> 'state' = 'ok',
    'attendance',      case when v_code = 'SUCCESS' then to_jsonb(v_att) end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. RECORD_PUNCH (GPS): desktop-mode employees are refused
-- -----------------------------------------------------------------------------
-- Identical to the device-binding version except check (a1). The mode is read
-- through to_jsonb() so this function keeps working after a rollback that
-- removes employees.attendance_mode.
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

  -- (a1) office-desktop employees punch only through record_desktop_punch
  --      (registered desktop + office network); GPS cannot bypass that.
  if v_code is null and coalesce(to_jsonb(v_emp) ->> 'attendance_mode', 'mobile') = 'desktop' then
    v_code := 'DESKTOP_MODE_REQUIRED';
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
    when 'DESKTOP_MODE_REQUIRED' then 'Your account uses office desktop attendance. Punch from your registered office desktop while connected to the office network.'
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
-- 6. ADMIN FUNCTIONS (admin JWT; every change audited)
-- -----------------------------------------------------------------------------
create or replace function public.admin_save_office(
  p_office_id uuid, p_name text, p_address text default null, p_is_active boolean default true
)
returns public.offices
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_old     public.offices;
  v_row     public.offices;
  v_action  text;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage offices.' using errcode = '42501';
  end if;
  if char_length(v_name) not between 2 and 80 then
    raise exception 'Office name must be 2–80 characters.' using errcode = '22023';
  end if;
  if v_address is not null and char_length(v_address) > 300 then
    raise exception 'Address can be at most 300 characters.' using errcode = '22023';
  end if;

  begin
    if p_office_id is null then
      insert into public.offices (name, address, is_active, created_by)
      values (v_name, v_address, coalesce(p_is_active, true), auth.uid())
      returning * into v_row;
      v_action := 'create';
    else
      select * into v_old from public.offices where id = p_office_id for update;
      if not found then raise exception 'Office not found.' using errcode = '22023'; end if;
      update public.offices
         set name = v_name, address = v_address, is_active = coalesce(p_is_active, v_old.is_active)
       where id = p_office_id
      returning * into v_row;
      v_action := case when v_row.is_active is distinct from v_old.is_active
                       then case when v_row.is_active then 'activate' else 'deactivate' end
                       else 'update' end;
      if v_row.name = v_old.name and v_row.address is not distinct from v_old.address and v_action = 'update' then
        return v_row;
      end if;
    end if;
  exception when unique_violation then
    raise exception 'An office named "%" already exists.', v_name using errcode = '22023';
  end;

  insert into public.attendance_audit_logs (entity_type, entity_id, action, reason, old_data, new_data, changed_by, changed_by_name, source)
  values ('office', v_row.id::text, v_action,
          case v_action when 'create' then 'Office created' when 'activate' then 'Office activated'
                        when 'deactivate' then 'Office deactivated' else 'Office details updated' end,
          case when v_old.id is not null then jsonb_build_object('name', v_old.name, 'address', v_old.address, 'is_active', v_old.is_active) end,
          jsonb_build_object('name', v_row.name, 'address', v_row.address, 'is_active', v_row.is_active),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_row;
end;
$$;

create or replace function public.admin_add_office_network(p_office_id uuid, p_network text, p_label text default null)
returns public.office_networks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_office   public.offices;
  v_inet     inet;
  v_net      cidr;
  v_label    text := nullif(btrim(coalesce(p_label, '')), '');
  v_conflict text;
  v_row      public.office_networks;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage office networks.' using errcode = '42501';
  end if;
  select * into v_office from public.offices where id = p_office_id;
  if not found then raise exception 'Office not found.' using errcode = '22023'; end if;
  if v_label is not null and char_length(v_label) > 60 then
    raise exception 'Label can be at most 60 characters.' using errcode = '22023';
  end if;

  begin
    v_inet := btrim(coalesce(p_network, ''))::inet;
  exception when others then
    raise exception 'Enter a valid public IP address (e.g. 203.0.113.10) or network (e.g. 203.0.113.8/29).' using errcode = '22023';
  end;
  if family(v_inet) = 6 and v_inet <<= '::ffff:0.0.0.0/96'::inet then
    v_inet := set_masklen(regexp_replace(host(v_inet), '^::ffff:', '', 'i')::inet,
                          greatest(masklen(v_inet) - 96, 0));
  end if;
  v_net := network(v_inet);

  if family(v_net) = 4 and masklen(v_net) < 24 then
    raise exception 'That IPv4 network is too large. Use a single static IP (/32) or a small block up to /24.' using errcode = '22023';
  end if;
  if family(v_net) = 6 and masklen(v_net) < 48 then
    raise exception 'That IPv6 network is too large. Use the office prefix (/48 to /64) or a single address.' using errcode = '22023';
  end if;
  if public.is_non_public_network(v_net) then
    raise exception 'This is a private, local or reserved address. Enter the office''s PUBLIC static IP — use "Detect my current IP" while connected to the office network.' using errcode = '22023';
  end if;
  if (select count(*) from public.office_networks where office_id = p_office_id) >= 20 then
    raise exception 'An office can have at most 20 IP addresses / networks.' using errcode = '22023';
  end if;

  select o.name into v_conflict
    from public.office_networks n join public.offices o on o.id = n.office_id
   where n.is_active and n.network && v_net
   limit 1;
  if found then
    raise exception 'This address overlaps a network already configured for %.', v_conflict using errcode = '22023';
  end if;

  begin
    insert into public.office_networks (office_id, network, label, created_by)
    values (p_office_id, v_net, v_label, auth.uid())
    returning * into v_row;
  exception when exclusion_violation then
    raise exception 'This address overlaps a network already configured for another office.' using errcode = '22023';
  end;

  insert into public.attendance_audit_logs (entity_type, entity_id, action, reason, new_data, changed_by, changed_by_name, source)
  values ('office_network', v_row.id::text, 'create', format('Network %s added to %s', v_row.network, v_office.name),
          jsonb_build_object('office_id', v_office.id, 'office', v_office.name, 'network', v_row.network::text, 'label', v_row.label),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_row;
end;
$$;

create or replace function public.admin_set_office_network_active(p_network_id uuid, p_is_active boolean)
returns public.office_networks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old    public.office_networks;
  v_row    public.office_networks;
  v_office text;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage office networks.' using errcode = '42501';
  end if;
  select * into v_old from public.office_networks where id = p_network_id for update;
  if not found then raise exception 'Network not found.' using errcode = '22023'; end if;
  if v_old.is_active = coalesce(p_is_active, v_old.is_active) then return v_old; end if;
  select name into v_office from public.offices where id = v_old.office_id;

  begin
    update public.office_networks set is_active = p_is_active where id = p_network_id returning * into v_row;
  exception when exclusion_violation then
    raise exception 'Cannot activate: this address overlaps an active network of another office.' using errcode = '22023';
  end;

  insert into public.attendance_audit_logs (entity_type, entity_id, action, reason, old_data, new_data, changed_by, changed_by_name, source)
  values ('office_network', v_row.id::text, case when p_is_active then 'activate' else 'deactivate' end,
          format('Network %s %s for %s', v_row.network, case when p_is_active then 'enabled' else 'disabled' end, v_office),
          jsonb_build_object('network', v_old.network::text, 'is_active', v_old.is_active),
          jsonb_build_object('network', v_row.network::text, 'is_active', v_row.is_active, 'office', v_office),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_row;
end;
$$;

create or replace function public.admin_delete_office_network(p_network_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old    public.office_networks;
  v_office text;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can manage office networks.' using errcode = '42501';
  end if;
  delete from public.office_networks where id = p_network_id returning * into v_old;
  if not found then raise exception 'Network not found.' using errcode = '22023'; end if;
  select name into v_office from public.offices where id = v_old.office_id;
  insert into public.attendance_audit_logs (entity_type, entity_id, action, reason, old_data, changed_by, changed_by_name, source)
  values ('office_network', v_old.id::text, 'delete', format('Network %s removed from %s', v_old.network, v_office),
          jsonb_build_object('office_id', v_old.office_id, 'office', v_office, 'network', v_old.network::text,
                             'label', v_old.label, 'is_active', v_old.is_active),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return true;
end;
$$;

create or replace function public.admin_set_employee_office(
  p_employee_id uuid, p_office_id uuid, p_attendance_mode text, p_reason text default null
)
returns public.employees
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old       public.employees;
  v_row       public.employees;
  v_office    public.offices;
  v_old_name  text;
  v_reason    text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Only administrators can assign offices.' using errcode = '42501';
  end if;
  if p_attendance_mode is null or p_attendance_mode not in ('mobile', 'desktop') then
    raise exception 'Attendance mode must be mobile or desktop.' using errcode = '22023';
  end if;
  select * into v_old from public.employees where id = p_employee_id for update;
  if not found then raise exception 'Employee not found.' using errcode = '22023'; end if;

  if p_office_id is not null then
    select * into v_office from public.offices where id = p_office_id;
    if not found then raise exception 'Office not found.' using errcode = '22023'; end if;
    if not v_office.is_active and p_office_id is distinct from v_old.office_id then
      raise exception 'This office is inactive. Activate it before assigning employees.' using errcode = '22023';
    end if;
  end if;
  if p_attendance_mode = 'desktop' and p_office_id is null then
    raise exception 'Desktop attendance needs an assigned office.' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 300 then
    raise exception 'Reason can be at most 300 characters.' using errcode = '22023';
  end if;

  if v_old.office_id is not distinct from p_office_id and v_old.attendance_mode = p_attendance_mode then
    return v_old;
  end if;
  select name into v_old_name from public.offices where id = v_old.office_id;

  perform set_config('app.office_assignment', 'admin', true);
  update public.employees
     set office_id = p_office_id, attendance_mode = p_attendance_mode
   where id = p_employee_id
  returning * into v_row;
  perform set_config('app.office_assignment', '', true);

  insert into public.attendance_audit_logs (entity_type, entity_id, employee_id, action, reason, old_data, new_data, changed_by, changed_by_name, source)
  values ('employee', v_row.id::text, v_row.id, 'assign_office', coalesce(v_reason, 'Office assignment updated'),
          jsonb_build_object('office_id', v_old.office_id, 'office', v_old_name, 'attendance_mode', v_old.attendance_mode),
          jsonb_build_object('office_id', v_row.office_id, 'office', v_office.name, 'attendance_mode', v_row.attendance_mode),
          auth.uid(), (select a.full_name from public.admin_users a where a.user_id = auth.uid()), 'admin');
  return v_row;
end;
$$;

-- Everything the Device & Network and Offices pages show, in one call
create or replace function public.admin_device_network_overview(p_date date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_date      date := coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date);
  v_from      timestamptz;
  v_to        timestamptz;
  v_summary   jsonb;
  v_offices   jsonb;
  v_employees jsonb;
  v_attempts  jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can view device and network data.' using errcode = '42501';
  end if;
  v_from := v_date::timestamp at time zone 'Asia/Kolkata';
  v_to := v_from + interval '1 day';

  select jsonb_build_object(
    'total_employees',    (select count(*) from public.employees where is_active),
    'desktop_employees',  (select count(*) from public.employees where is_active and attendance_mode = 'desktop'),
    'registered_devices', (select count(*) from public.employee_device_bindings b join public.employees e on e.id = b.employee_id
                            where b.status = 'active' and e.is_active),
    'desktop_devices',    (select count(*) from public.employee_device_bindings b join public.employees e on e.id = b.employee_id
                            where b.status = 'active' and e.is_active and b.device_class = 'desktop'),
    'total_offices',      (select count(*) from public.offices),
    'active_offices',     (select count(*) from public.offices where is_active),
    'employees_present',  (select count(*) from public.attendance a join public.employees e on e.id = a.employee_id
                            where a.attendance_date = v_date and a.punch_in_at is not null and e.is_active),
    'unauthorized_attempts', (select count(*) from public.attendance_location_logs l
                               where not l.accepted and l.server_time >= v_from and l.server_time < v_to
                                 and public.is_security_rejection(l.result_code))
  ) into v_summary;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'name', o.name, 'address', o.address, 'is_active', o.is_active, 'created_at', o.created_at,
           'networks', coalesce(n.list, '[]'::jsonb), 'networks_active', coalesce(n.active, 0),
           'last_verified_at', lv.at,
           'assigned', coalesce(c.assigned, 0), 'desktop_assigned', coalesce(c.desktop, 0),
           'present', coalesce(c.present, 0), 'absent', greatest(coalesce(c.assigned, 0) - coalesce(c.present, 0), 0)
         ) order by o.is_active desc, o.name), '[]'::jsonb)
    into v_offices
    from public.offices o
    left join lateral (
      select jsonb_agg(jsonb_build_object('id', x.id, 'network', x.network::text, 'label', x.label,
                                          'is_active', x.is_active, 'created_at', x.created_at) order by x.created_at) as list,
             count(*) filter (where x.is_active) as active
        from public.office_networks x where x.office_id = o.id) n on true
    left join lateral (
      select max(l.server_time) as at from public.attendance_location_logs l
       where l.verified_office_id = o.id and l.accepted and l.method = 'desktop') lv on true
    left join lateral (
      select count(*) as assigned,
             count(*) filter (where e.attendance_mode = 'desktop') as desktop,
             count(t.id) filter (where t.punch_in_at is not null) as present
        from public.employees e
        left join public.attendance t on t.employee_id = e.id and t.attendance_date = v_date
       where e.office_id = o.id and e.is_active) c on true;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'employee_code', e.employee_code, 'full_name', e.full_name, 'department', e.department,
           'is_active', e.is_active, 'attendance_mode', e.attendance_mode, 'office_id', e.office_id,
           'device', d.device, 'pending_grant', coalesce(g.pending, false),
           'present_today', t.punch_in_at is not null, 'today_in', t.punch_in_at, 'today_out', t.punch_out_at,
           'last_punch_at', lp.at,
           'last_verified_ip', lv.ip_address, 'last_verified_at', lv.server_time, 'last_verified_office_id', lv.verified_office_id
         ) order by e.is_active desc, e.full_name), '[]'::jsonb)
    into v_employees
    from public.employees e
    left join lateral (
      select jsonb_build_object('id', b.id, 'device_name', b.device_name, 'device_type', b.device_type,
                                'device_class', b.device_class, 'status', b.status, 'registered_at', b.registered_at,
                                'last_verified_at', b.last_verified_at, 'backup_eligible', b.backup_eligible) as device
        from public.employee_device_bindings b
       where b.employee_id = e.id and b.status in ('active', 'blocked')
       order by (b.status = 'active') desc, b.registered_at desc
       limit 1) d on true
    left join lateral (
      select true as pending from public.device_registration_grants x
       where x.employee_id = e.id and x.used_at is null and x.cancelled_at is null and x.expires_at > now()
       limit 1) g on true
    left join public.attendance t on t.employee_id = e.id and t.attendance_date = v_date
    left join lateral (
      select greatest(a.punch_in_at, a.punch_out_at) as at from public.attendance a
       where a.employee_id = e.id and a.punch_in_at is not null
       order by a.attendance_date desc limit 1) lp on true
    left join lateral (
      select l.ip_address, l.server_time, l.verified_office_id from public.attendance_location_logs l
       where l.employee_id = e.id and l.accepted and l.method = 'desktop'
       order by l.server_time desc limit 1) lv on true;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.server_time desc), '[]'::jsonb)
    into v_attempts
    from (
      select l.id, l.server_time, l.employee_id, e.employee_code, e.full_name, l.action, l.method,
             l.result_code, l.ip_address, l.assigned_office_id, l.verified_office_id
        from public.attendance_location_logs l
        left join public.employees e on e.id = l.employee_id
       where not l.accepted and l.server_time >= v_to - interval '7 days' and l.server_time < v_to
         and public.is_security_rejection(l.result_code)
       order by l.server_time desc
       limit 30) x;

  return jsonb_build_object('date', v_date, 'generated_at', now(), 'summary', v_summary,
                            'offices', v_offices, 'employees', v_employees, 'attempts', v_attempts);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. PRIVILEGES + ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
revoke all on table public.offices, public.office_networks from anon, authenticated;
grant select on table public.offices, public.office_networks to authenticated;
grant all on table public.offices, public.office_networks to service_role;

alter table public.offices enable row level security;
alter table public.office_networks enable row level security;

-- Offices: admins see all; an employee sees only their own office (name/address)
drop policy if exists offices_select on public.offices;
create policy offices_select on public.offices
  for select to authenticated
  using ((select public.is_admin())
         or id = (select e.office_id from public.employees e where e.user_id = (select auth.uid())));

-- Office IPs: administrators only
drop policy if exists office_networks_select_admin on public.office_networks;
create policy office_networks_select_admin on public.office_networks
  for select to authenticated
  using ((select public.is_admin()));

-- Internal helpers + server-only functions: never callable by app users
revoke all on function public.tg_employees_office_guard() from public, anon, authenticated;
revoke all on function public.tg_offices_stamp() from public, anon, authenticated;
revoke all on function public.parse_client_ip(text) from public, anon, authenticated;
revoke all on function public.is_non_public_network(inet) from public, anon, authenticated;
revoke all on function public.is_security_rejection(text) from public, anon, authenticated;
revoke all on function public.desktop_message(text, text, text) from public, anon, authenticated;
revoke all on function public.desktop_network_state(uuid, inet) from public, anon, authenticated;
revoke all on function public.desktop_check(public.employees, inet, uuid) from public, anon, authenticated;
revoke all on function public.desktop_status(uuid, text) from public, anon, authenticated;
revoke all on function public.desktop_ip_lookup(text) from public, anon, authenticated;
revoke all on function public.desktop_registration_check(uuid, text) from public, anon, authenticated;
revoke all on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text, text) from public, anon, authenticated;
revoke all on function public.record_desktop_punch(uuid, text, text, uuid, bigint, text, text) from public, anon, authenticated;

grant execute on function public.parse_client_ip(text) to service_role;
grant execute on function public.is_non_public_network(inet) to service_role;
grant execute on function public.is_security_rejection(text) to service_role;
grant execute on function public.desktop_message(text, text, text) to service_role;
grant execute on function public.desktop_network_state(uuid, inet) to service_role;
grant execute on function public.desktop_check(public.employees, inet, uuid) to service_role;
grant execute on function public.desktop_status(uuid, text) to service_role;
grant execute on function public.desktop_ip_lookup(text) to service_role;
grant execute on function public.desktop_registration_check(uuid, text) to service_role;
grant execute on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text, text) to service_role;
grant execute on function public.record_desktop_punch(uuid, text, text, uuid, bigint, text, text) to service_role;

revoke all on function public.admin_save_office(uuid, text, text, boolean) from public, anon;
revoke all on function public.admin_add_office_network(uuid, text, text) from public, anon;
revoke all on function public.admin_set_office_network_active(uuid, boolean) from public, anon;
revoke all on function public.admin_delete_office_network(uuid) from public, anon;
revoke all on function public.admin_set_employee_office(uuid, uuid, text, text) from public, anon;
revoke all on function public.admin_device_network_overview(date) from public, anon;
grant execute on function public.admin_save_office(uuid, text, text, boolean) to authenticated;
grant execute on function public.admin_add_office_network(uuid, text, text) to authenticated;
grant execute on function public.admin_set_office_network_active(uuid, boolean) to authenticated;
grant execute on function public.admin_delete_office_network(uuid) to authenticated;
grant execute on function public.admin_set_employee_office(uuid, uuid, text, text) to authenticated;
grant execute on function public.admin_device_network_overview(date) to authenticated;

revoke all on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) from public, anon;
grant execute on function public.record_punch(text, double precision, double precision, double precision, timestamptz, text) to authenticated;

-- =============================================================================
-- After running: Admin → Offices → add your offices and their static public
-- IP(s), then Admin → Device & Network → set employees to Desktop mode.
-- =============================================================================
