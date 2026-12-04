-- Keep each removed computer's Ed25519 identity key on its revocation row so
-- a computer whose Clerk grant was already revoked while offline can still
-- get a clear, authenticated answer that it was removed (`removal-status`)
-- and clear its cached account data, without letting an unauthenticated
-- caller probe or trigger clearing.
alter table revoked_machines add column pubkey text;
alter table forgotten_machines add column pubkey text;

create index if not exists idx_revoked_machines_user_signout
  on revoked_machines(user_id, sign_out, revoked_at desc);
