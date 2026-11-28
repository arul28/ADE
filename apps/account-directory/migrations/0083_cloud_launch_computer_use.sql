-- Someone used a launch's computer before its chat started: a terminal, a
-- chat or CLI session, an outside agent's turn (`src/cloud/launches.ts`,
-- `launchComputerInUse`). The brain's `/use` and an activity report that
-- names work set it; a sign-in timeout, a Retry or a cleanup sweep that finds
-- other use sets it too, so the decision to keep the computer is made once.
-- The server never deletes such a computer for the person; a cancel says so
-- first (`computerInUse` on the launch record).
-- The index finds a computer's launches for those reports.
-- Only adds: the live Worker and older apps read nothing here.
alter table cloud_launches add column computer_used_at integer;
create index if not exists idx_cloud_launches_instance on cloud_launches (instance_id) where instance_id is not null;
