-- Which account each connection is.
-- `word_id`: the id the app search gives agents ("gmail_red-castle"). NULL: not
-- read yet; '' : the provider has none.
-- `hint_checked_at`: when the account's email or username was last asked for.

ALTER TABLE composio_connections ADD COLUMN word_id TEXT;

ALTER TABLE composio_connections ADD COLUMN hint_checked_at INTEGER;
