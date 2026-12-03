-- DAEX Scouts (`bot` in code): a bot's own cloud computer (src/cloud/botComputers.ts,
-- src/cloud/launches.ts `kind: "bot"`).
--
-- `cloud_bot_computers`: the bot a computer is home to, one row per computer
-- (`instance_id`, the `cloud_computers` key). Its own table because
-- `cloud_computers` is at 99 columns and D1 refuses a table's 101st
-- (test/verifyDeploymentConfig.test.ts keeps it that way). D1 also refuses a
-- result past 100 columns, so the link is never selected beside `c.*`:
-- `withBotLinks` (src/cloud/store.ts) reads it and puts it on the rows as
-- `bot_id` / `bot_project_origin`.
--
-- `bot_id`: written by the reservation's own batch from a `bot` launch's
-- metadata (`ade_bot_id`), or from a CTO home computer's (`ade_cto_home` + its
-- project origin, the bot `ctoBotIdFor(ctoBotScopeFor({ origin }))`). An older
-- computer gets it the first time the server reads its metadata, only while no
-- other live computer of the account holds that bot. One live computer per bot
-- and account: the reservation refuses a second in the same insert
-- (`LIVE_BOT_COMPUTER_SQL`). The row follows its computer: the adoption moves
-- it from the reservation's `pending:` id to the real id, and a reservation's
-- delete deletes it. A deleted computer keeps its row (as it keeps its own).
-- `bot_project_origin`: the bot's project note when the computer was made (the
-- computer's own workspace for event topics when its metadata names no
-- project origin); cleared when the computer is deleted.
--
-- `cloud_launches.bot_id`: the bot a `bot` launch is for, so a second start
-- for the same bot answers the first launch while it is live.
-- Additive only: apply before the Worker that reads it.
create table if not exists cloud_bot_computers (
  instance_id text primary key,
  user_id text not null,
  bot_id text not null,
  bot_project_origin text,
  created_at integer not null
);
alter table cloud_launches add column bot_id text;

-- The per-bot guard (the reservation, the backfill) and a bot's computer read.
create index if not exists cloud_bot_computers_bot on cloud_bot_computers (user_id, bot_id);
create index if not exists cloud_launches_bot on cloud_launches (user_id, bot_id) where bot_id is not null;
