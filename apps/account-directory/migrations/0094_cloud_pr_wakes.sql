-- Pull request wakes (src/cloud/prWakes.ts): the open pull requests a
-- resting cloud computer (Linux or Mac) waits on. The minute cron reads each
-- one at GitHub with the account's GitHub App sign-in and an ETag, so an
-- unchanged pull request costs a 304 and no wake. The computer is woken only
-- when its pull request changes: a new head, a newer update, a close or a
-- merge, all checks done, or a new failed check.
--
-- The computer sends its whole list at each rest
-- (`PUT /cloud/instances/:id/pr-wakes`). `head_sha`, `pr_updated_at`,
-- `pr_state`, `check_digest`, `checks_done` and `checks_failed` are the
-- baseline a change is read against; `etag` and `checks_etag` are GitHub's
-- answers to send back. `checks_pending` is the computer's own word that the
-- head's checks still ran at rest (null: it didn't say). `next_check_at` is
-- when the cron reads it next (a minute on, later after a refusal or a rate
-- limit). `last_woken_at` (0: never) holds one wake per computer per
-- `CLOUD_PR_WAKE_COOLDOWN_MS`. `updated_at` is the computer's last send.
-- Additive only: apply before the Worker that reads it.
create table if not exists cloud_pr_wakes (
  instance_id text not null,
  user_id text not null,
  repo_owner text not null,
  repo_name text not null,
  pr_number integer not null,
  head_sha text,
  pr_updated_at text,
  pr_state text not null default 'open',
  check_digest text,
  checks_done integer,
  checks_failed integer,
  checks_pending integer,
  etag text,
  checks_etag text,
  comments_count integer,
  reviews_count integer,
  last_checked_at integer,
  next_check_at integer not null default 0,
  last_woken_at integer not null default 0,
  updated_at integer not null,
  primary key (instance_id, repo_owner, repo_name, pr_number)
);

-- The cron's due read, oldest first.
create index if not exists cloud_pr_wakes_due on cloud_pr_wakes (next_check_at);
-- A computer's rows (the idle cleanup's guard, a delete) and an account's (its deletion).
create index if not exists cloud_pr_wakes_owner on cloud_pr_wakes (user_id, instance_id);
