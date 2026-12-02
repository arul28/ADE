-- "Remove from account" signs the computer out; "Forget" only hides it.
--
-- `revoked_machines.reason` says why a key was revoked ('removed' by a person,
-- 'cloud_deleted' with its DAEX Cloud computer; null on rows written before
-- this). `sign_out = 1` marks a removal that also ends the computer's sign-in:
-- the register refusal carries `signOut: true` and any account route called
-- with that key in `X-ADE-Machine-Key` answers `machine_signed_out`. Rows
-- written before this stay `sign_out = 0`, so this migration signs nobody out.
--
-- `forgotten_machines`: a computer the person hid from the account's machine
-- list. It stays signed in; its heartbeat writes nothing until a deliberate
-- reconnect from that computer (`pairing: true`) or "Show again" deletes the
-- marker. A Remove deletes it too.
--
-- `machine_grants`: what the server keeps to end a removed computer's sign-in.
-- The first refresh token of each Clerk OAuth grant a computer holds, sealed
-- with MACHINE_GRANT_SEAL_KEY. It is never used to refresh, only handed to
-- Clerk's revoke endpoint, and the row goes once Clerk confirms. A row with
-- `revoke_next_at` set is waiting for that call; the minute cron retries it.
--
-- Additive only: apply before the Worker that reads it; an older Worker never
-- reads the new columns or tables.
alter table revoked_machines add column reason text;
alter table revoked_machines add column sign_out integer not null default 0;

create table if not exists forgotten_machines (
  user_id text not null,
  machine_key text not null,
  device_id text,
  -- The name the list showed (the person's own name, else the reported one).
  name text,
  forgotten_at integer not null,
  primary key (user_id, machine_key)
);
create index if not exists idx_forgotten_machines_user_recent on forgotten_machines (user_id, forgotten_at);

create table if not exists machine_grants (
  user_id text not null,
  machine_key text not null,
  -- sha256 hex of the refresh token: the same token stored twice is one row.
  grant_id text not null,
  sealed_refresh_token text not null,
  oauth_client_id text not null,
  created_at integer not null,
  revoke_requested_at integer,
  revoke_attempts integer not null default 0,
  revoke_next_at integer,
  primary key (user_id, machine_key, grant_id)
);
create index if not exists idx_machine_grants_revoke_due on machine_grants (revoke_next_at) where revoke_next_at is not null;
