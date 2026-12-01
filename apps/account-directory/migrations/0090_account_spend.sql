-- The spend cap's counted dollars (src/spendCap/routes.ts, ADE-233). Each
-- machine reports its finished pay-per-use chat turns; the account's totals
-- per project and per day or week are sums over these rows, so every
-- computer, the web and the phone read one answer.
--
-- One row per turn (`turn_key` is the machine's `<sessionId>:<turnId>`): a
-- re-sent turn changes nothing and a correction replaces `cost_usd`.
-- `finished_at` is the machine's time, clamped to the server's now. Rows go
-- after ACCOUNT_SPEND_RETENTION_MS (the minute cron) and with the account
-- (`accountDeletion.ts`). Additive only: apply before the Worker that reads
-- it; an older Worker never reads it.
create table if not exists account_spend_turns (
  user_id text not null,
  turn_key text not null,
  repo_key text not null,
  provider text not null,
  cost_usd real not null,
  estimated integer not null default 0,
  finished_at integer not null,
  machine_key text,
  updated_at integer not null,
  primary key (user_id, turn_key)
);

create index if not exists account_spend_turns_by_repo on account_spend_turns (user_id, repo_key, finished_at);
create index if not exists account_spend_turns_by_time on account_spend_turns (user_id, finished_at);
create index if not exists account_spend_turns_expiry on account_spend_turns (finished_at);

-- Turn rows each account added or changed in a UTC day (the daily bound,
-- ACCOUNT_SPEND_MAX_WRITES_PER_DAY). Claimed with one conditional upsert
-- before the writes; rows older than a week go with the minute cron.
create table if not exists account_spend_days (
  user_id text not null,
  day text not null,
  count integer not null,
  primary key (user_id, day)
);
