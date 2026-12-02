-- DAEX Free Models' paid fallback (`src/cloud/freeModelsFallback.ts`): a call
-- Gravity's capacity refused goes to a second upstream DAEX pays for, under
-- two dollar limits a UTC day. Additive only: apply this migration first, then
-- deploy the Worker. An older Worker never reads these.

-- The day's fallback money, in integer micros (millionths of a dollar), one
-- row per account and one for every account together (`user_id` '*').
-- `micros` is reserved plus spent: a call reserves its worst case against
-- both rows in one statement before it goes, and is corrected to its real
-- cost when it ends. `calls`: calls that went to the fallback. Pruned after
-- 35 days; an account's rows go with the account.
create table if not exists cloud_free_model_spend (
  day text not null,
  user_id text not null,
  micros integer not null default 0,
  calls integer not null default 0,
  primary key (day, user_id)
);

-- A chat's calls the fallback served, and the start of its present stretch
-- there: a chat stays on the fallback for a short while from that start (one
-- upstream keeps the prompt cache), then tries Gravity first again.
alter table cloud_free_model_chats add column fallback_requests integer not null default 0;
alter table cloud_free_model_chats add column fallback_since integer;
