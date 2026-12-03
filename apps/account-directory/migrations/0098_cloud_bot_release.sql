-- DAEX Scouts: a deleted scout frees its own DAEX Cloud computer
-- (src/cloud/botComputerRelease.ts).
--
-- `cloud_bot_computers.launched`: 1 when the link came from a scout launch
-- (`kind: "bot"`, the server-written `ade_bot_id`), or from a move of such a
-- computer; 0 for a CTO home computer made before scouts (`ade_cto_home`), a
-- person's general computer the server never frees for a scout's delete.
-- Rows written before this column: a `bot_…` id only ever comes from a scout
-- launch (a legacy CTO home's id is `cto_…`), and a CTO launched as a scout
-- still has its launch record (launches are kept a week, and scout launches
-- began on 2026-12-03).
--
-- `cloud_bot_computers.release_checked_at`: when the minute cron last asked
-- the push relay whether this computer's scout is deleted (paces the check
-- of each resting scout computer).
-- Additive only: apply before the Worker that reads it.
alter table cloud_bot_computers add column launched integer not null default 0;
alter table cloud_bot_computers add column release_checked_at integer;

update cloud_bot_computers set launched = 1
where bot_id like 'bot\_%' escape '\'
  or exists (
    select 1 from cloud_launches l
    where l.user_id = cloud_bot_computers.user_id and l.instance_id = cloud_bot_computers.instance_id
      and l.kind = 'bot' and l.bot_id = cloud_bot_computers.bot_id
  );
