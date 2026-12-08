-- =============================================================================
--  ROLLBACK for 20261209000000_multi_office_desktop.sql
--
--  Emergency use only. Run in the Supabase SQL Editor, then redeploy the
--  previous app version. After this every employee punches with GPS again.
--
--  Deliberately KEPT (so no history is lost):
--   * attendance.punch_in/out_office_id, _ip, _device_id and the log columns
--     method / assigned_office_id / verified_office_id (evidence of past
--     desktop punches; plain nullable columns, ignored by the old app);
--   * the extended attendance source and audit-log constraints (existing rows
--     with source 'desktop' / office audit entries must stay valid).
--  record_punch() needs no change: it reads the attendance mode defensively
--  and treats everyone as 'mobile' once the column is gone.
-- =============================================================================

drop function if exists public.admin_device_network_overview(date);
drop function if exists public.admin_set_employee_office(uuid, uuid, text, text);
drop function if exists public.admin_delete_office_network(uuid);
drop function if exists public.admin_set_office_network_active(uuid, boolean);
drop function if exists public.admin_add_office_network(uuid, text, text);
drop function if exists public.admin_save_office(uuid, text, text, boolean);
drop function if exists public.record_desktop_punch(uuid, text, text, uuid, bigint, text, text);
drop function if exists public.desktop_registration_check(uuid, text);
drop function if exists public.desktop_ip_lookup(text);
drop function if exists public.desktop_status(uuid, text);
drop function if exists public.desktop_check(public.employees, inet, uuid);
drop function if exists public.desktop_network_state(uuid, inet);
drop function if exists public.desktop_message(text, text, text);
drop function if exists public.is_security_rejection(text);
drop function if exists public.is_non_public_network(inet);

-- Restore the original 12-argument device registration function
drop function if exists public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text, text);
drop function if exists public.parse_client_ip(text);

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

revoke all on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text) from public, anon, authenticated;
grant execute on function public.device_register_binding(uuid, text, text, bigint, text[], text, text, text, boolean, boolean, text, text) to service_role;

-- Office assignment guard + office tables
drop trigger if exists employees_office_guard on public.employees;
drop function if exists public.tg_employees_office_guard();
drop table if exists public.office_networks;
drop table if exists public.offices cascade;   -- also removes the foreign keys pointing at it
drop function if exists public.tg_offices_stamp();

alter table public.employees
  drop column if exists office_id,
  drop column if exists attendance_mode;
alter table public.employee_device_bindings
  drop column if exists device_class,
  drop column if exists registered_ip,
  drop column if exists registered_office_id;

drop index if exists public.location_logs_rejected_idx;
drop index if exists public.location_logs_desktop_ok_idx;
