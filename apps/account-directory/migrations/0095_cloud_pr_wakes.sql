-- Pull request wakes (src/cloud/prWakes.ts): the open pull requests a
-- resting cloud computer (Linux or Mac) waits on. The minute cron reads each
-- one at GitHub with the account's GitHub App sign-in and an ETag, so an
-- unchanged pull request costs a 304 and no wake. The computer is woken only
-- when its pull request changes: a new head, a newer update, a close or a
-- merge, all checks done, or a new failed check.
--
-- The computer sends its whole list at each rest
-- (`PUT /cloud/instances/:id/pr-wakes`). `head_sha`, `pr_updated_at`,
-- `pr_state`, `check_digest`, `checks_done`, `checks_failed` and
-- `failed_checks` (the failed checks' names, sorted, as JSON: `run:<name>`,
-- `status:<context>`) are the baseline a change is read against; `etag`,
-- `checks_etag` (one per page of check runs, a line each) and `status_etag`
-- (the head's commit statuses) are GitHub's answers to send back. `checks_pending` is the computer's own word that the
-- head's checks still ran at rest (null: it didn't say). `next_check_at` is
-- when the cron reads it next (a minute on, later after a refusal or a rate
-- limit). `unreadable` is 1 once the account's GitHub App sign-in couldn't
-- read it (gone, moved, refused, or no usable sign-in): the computer is woken
-- once to read it with its own `gh`, and its next send answers
-- `serverWatched: false` so it keeps its own timed wake. `updated_at` is the
-- computer's last send.
--
-- `cloud_pr_wake_state` holds one wake per computer per
-- `CLOUD_PR_WAKE_COOLDOWN_MS` (`last_woken_at`), apart from the list, so a new
-- list never resets it; the claim is one upsert, as `cloud_event_wake_state`.
--
-- `cloud_pr_wake_limits` holds an account's GitHub rate limit
-- (`retry_after`, when the account's sign-in may read again), apart from the
-- rows, so a pull request or head the computer sends during the wait doesn't
-- read before it. The cron skips the account's rows until then, and drops a
-- limit that passed.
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
  failed_checks text,
  etag text,
  checks_etag text,
  status_etag text,
  comments_count integer,
  reviews_count integer,
  last_checked_at integer,
  next_check_at integer not null default 0,
  unreadable integer not null default 0,
  updated_at integer not null,
  primary key (instance_id, repo_owner, repo_name, pr_number)
);

-- The cron's due read, oldest first.
create index if not exists cloud_pr_wakes_due on cloud_pr_wakes (next_check_at);
-- A computer's rows (the idle cleanup's guard, a delete) and an account's (its deletion).
create index if not exists cloud_pr_wakes_owner on cloud_pr_wakes (user_id, instance_id);

create table if not exists cloud_pr_wake_state (
  instance_id text primary key,
  user_id text not null,
  last_woken_at integer not null
);
-- An account's deletion.
create index if not exists cloud_pr_wake_state_user on cloud_pr_wake_state (user_id);

create table if not exists cloud_pr_wake_limits (
  user_id text primary key,
  retry_after integer not null
);
