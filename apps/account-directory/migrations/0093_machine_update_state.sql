-- A machine that stops to install an update announces it in its last
-- heartbeat, so other devices show "Updating <machine>…" instead of
-- "Disconnected" while it restarts. `update_state` is 'installing' or null;
-- `update_state_at` is the directory's own clock at that heartbeat. The next
-- heartbeat from a running brain clears all three, and reads drop them after
-- the platform's limit (`machineUpdateRecord` in src/directory.ts).
-- Additive only: apply before the Worker that reads it.
ALTER TABLE machines ADD COLUMN update_state TEXT;
ALTER TABLE machines ADD COLUMN update_target_version TEXT;
ALTER TABLE machines ADD COLUMN update_state_at INTEGER;
