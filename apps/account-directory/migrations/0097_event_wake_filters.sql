-- Event routines filtered on the account server (src/cloud/eventWakes.ts):
-- a resting computer is woken for a delivery only when one of its routines'
-- filters matches the delivery's facts (`routineEventFiltersMatch`).
--
-- `cloud_event_wakes.filter_json`: the topic's filters as the computer sent
-- them (`CloudEventWakesRequest.filters`), normalized; null means no filter
-- (every event wakes). A stored value the server can't read counts as none:
-- the server is never stricter than the computer.
--
-- `cloud_github_repo_checks`: whether the account's GitHub App reaches a
-- repository, as GitHub answered (`githubAppRepoAccess`), for the
-- `github-repo:<owner>/<name>` topic. A computer may listen to a repository
-- only when the account reaches it. A row counts for a day, then GitHub is
-- asked again at the computer's next rest. `repo` is `owner/name`, lower case.
-- Additive only: apply before the Worker that reads it.
alter table cloud_event_wakes add column filter_json text;

create table if not exists cloud_github_repo_checks (
  user_id text not null,
  repo text not null,
  reachable integer not null,
  checked_at integer not null,
  primary key (user_id, repo)
);
