-- The NoMac session DAEX itself last asked to stop (`stopMac` in
-- src/cloud/macProvider.ts). When that session ends before it was ever ready,
-- its end is DAEX's own stop, never a failed start (`macObservedStatements`).
-- Additive only: a nullable column, null on every row before this and on
-- every Linux computer.
alter table cloud_computers add column mac_stopped_session_id text;
