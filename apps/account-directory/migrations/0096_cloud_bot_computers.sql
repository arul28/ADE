-- DAEX Scouts (`bot` in code): a bot's own cloud computer (src/cloud/botComputers.ts,
-- src/cloud/launches.ts `kind: "bot"`).
--
-- `cloud_computers.bot_id` is the bot the computer is home to: set by the
-- reservation's own insert from a `bot` launch's metadata (`ade_bot_id`), or
-- from a CTO home computer's (`ade_cto_home` + its project origin, the bot
-- `ctoBotIdFor(ctoBotScopeFor({ origin }))`). An older computer's row gets it
-- the first time the server reads its metadata, only while no other live
-- computer of the account holds that bot. One live computer per bot and
-- account: the reservation refuses a second in the same insert.
-- `bot_project_origin` is the bot's project note when the computer was made
-- (the computer's own workspace for event topics when its metadata names
-- no project origin).
--
-- `cloud_launches.bot_id`: the bot a `bot` launch is for, so a second start
-- for the same bot answers the first launch while it is live.
-- Additive only: apply before the Worker that reads it.
alter table cloud_computers add column bot_id text;
alter table cloud_computers add column bot_project_origin text;
alter table cloud_launches add column bot_id text;

-- The per-bot guard (the reservation, the backfill) and a bot's computer read.
create index if not exists cloud_computers_bot on cloud_computers (user_id, bot_id) where bot_id is not null;
create index if not exists cloud_launches_bot on cloud_launches (user_id, bot_id) where bot_id is not null;
