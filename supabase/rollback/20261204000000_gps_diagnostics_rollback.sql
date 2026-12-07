-- Removes the temporary GPS diagnostics (20261204000000_gps_diagnostics.sql).
-- Attendance, punches and location logs are not touched (flags already
-- written to location logs stay).
drop trigger if exists location_logs_precision_flag on public.attendance_location_logs;
drop function if exists public.tg_location_logs_precision_flag();
drop function if exists public.log_gps_diagnostics(jsonb);
drop function if exists public.coords_low_precision(double precision, double precision);
drop function if exists public.gps_diag_text(jsonb, text, integer);
drop function if exists public.gps_diag_bool(jsonb, text);
drop function if exists public.gps_diag_num(jsonb, text);
drop table if exists public.gps_diagnostics;
