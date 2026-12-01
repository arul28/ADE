-- Lifecycle emails (src/lifecycleEmail/): the campaign engine beside the day-2
-- welcome email. Additive only: apply this migration first, then deploy the
-- Worker. An older Worker never reads these tables.

-- One row per account, campaign and occurrence: the send log that keeps
-- anybody from getting a campaign twice. `occurrence` is '' for a campaign an
-- account gets once (winback, no_computer_day3, first_success_next_step), the
-- ISO week for weekly_digest, and the quiet stretch's first day for
-- winback_whats_new. `outcome`: sending (claimed), sent, held_out (the
-- holdout: logged, never emailed), failed (may be claimed again), or
-- skipped_<why>. Rows go with the account (`deleteWelcomeEmailRows`).
create table if not exists lifecycle_email_log (
  user_id text not null,
  campaign_id text not null,
  occurrence text not null default '',
  outcome text not null,
  claimed_at integer not null,
  sent_at integer,
  attempts integer not null default 1,
  primary key (user_id, campaign_id, occurrence)
);

-- The frequency cap reads one account's recent sends.
create index if not exists idx_lifecycle_email_log_user_sent
  on lifecycle_email_log(user_id, claimed_at) where outcome in ('sending', 'sent');

-- "Stop these" on the unsubscribe page: one category of lifecycle email.
-- `email_opt_outs` (migration 0053) stays the stop-all opt-out.
create table if not exists email_category_opt_outs (
  user_id text not null,
  category text not null,
  opted_out_at integer not null,
  primary key (user_id, category)
);

-- The owner's on/off per campaign. No row reads off: every campaign starts off.
create table if not exists lifecycle_email_switches (
  campaign_id text primary key,
  enabled integer not null default 0,
  updated_at integer not null
);
