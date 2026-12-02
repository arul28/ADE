-- "Sign out and wipe" for one computer, asked from another computer of the
-- same account. The removal itself is a `revoked_machines` row (the machine is
-- refused at once, online or not); this row is the wipe that rides on it.
--
-- The machine learns of it on its next register call (the 403 carries `nonce`),
-- wipes its DAEX data, and posts a receipt signed with its machine identity key
-- (`pubkey`, copied from its roster row here because the row is gone by then).
-- The owner's other computers read the status from the machine list, and drop
-- their pairings with `device_id`.
create table if not exists machine_wipes (
  user_id text not null,
  machine_key text not null,
  device_id text,
  -- The name the person knew it by, for the status line after the row is gone.
  name text,
  -- Ed25519 raw public key, base64. Null for a machine that never published one;
  -- its receipt is then held to the nonce alone.
  pubkey text,
  nonce text not null,
  requested_at integer not null,
  -- The machine key of the computer that asked, for the audit trail only.
  requested_by text,
  -- First register call that received the wipe.
  delivered_at integer,
  -- The machine's signed receipt.
  confirmed_at integer,
  -- What the computer reported it could not remove (a JSON array of codes,
  -- `MACHINE_WIPE_GAPS`): a held file, a linked data folder, shared keychain
  -- items. Never paths. Sent with the receipt.
  gaps text,
  primary key(user_id, machine_key)
);

-- The receipt (no bearer) finds its row by nonce.
create unique index if not exists idx_machine_wipes_nonce on machine_wipes(nonce);
create index if not exists idx_machine_wipes_user_requested
  on machine_wipes(user_id, requested_at);
