-- =============================================================================
-- PQ ATTENDANCE — allow an attendance radius of up to 3 km
-- =============================================================================
-- The office radius (office_settings.radius_m) could be 10–2000 m. This allows
-- 10–3000 m so an admin can set up to 3 km on the Settings page.
--
-- Only the allowed range changes. The current radius value and all other
-- settings stay as they are, and nothing else is touched (attendance,
-- employees, logs, tasks). Change the radius from Admin → Settings afterwards
-- so the change is written to the audit log.
--
-- Run in the Supabase SQL Editor (all at once). Safe to re-run.
-- Undo: run the same two statements with 2000 instead of 3000 (first lower the
-- radius to 2000 m or less in Settings).
-- =============================================================================

alter table public.office_settings drop constraint if exists office_settings_radius;
alter table public.office_settings add constraint office_settings_radius check (radius_m between 10 and 3000);
