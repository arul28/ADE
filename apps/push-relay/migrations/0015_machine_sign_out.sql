-- "Remove from account" signs the computer out. The account directory's
-- removal purge (`DELETE /attention/account/machines/<key>?signOut=1`, with
-- directory provenance) marks the key `sign_out = 1`, and the vault, settings
-- and passwords routes refuse a request whose `X-ADE-Machine-Key` names it
-- (`machine_signed_out`). The directory's deliberate re-pair deletes the row.
-- Rows written before this stay 0, so this migration signs nobody out.
-- Additive only: apply before the Worker that reads it.
alter table attention_revoked_machines add column sign_out integer not null default 0;
