-- A DAEX Cloud Mac's drive as its brain reports it while it runs
-- (`POST /cloud/instances/:id/activity`, `macLiveDrive` in macProvider.ts).
-- Additive only: nullable columns, null on every row before this and on every
-- Linux computer. The session it came from makes it this run's number only:
-- a stopped Mac, or a new run before its brain reports, shows no live drive.
alter table cloud_computers add column mac_drive_live_used_bytes integer;
alter table cloud_computers add column mac_drive_live_total_bytes integer;
alter table cloud_computers add column mac_drive_live_at integer;
alter table cloud_computers add column mac_drive_live_session text;
