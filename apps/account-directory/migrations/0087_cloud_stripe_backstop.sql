-- The Stripe backstop (src/cloud/stripeBackstop.ts): an account whose Stripe
-- event never arrived (a lost checkout.session.completed, renewal or cancel)
-- is matched to Stripe by a read an hour later. One row per account it looks
-- at: when its plan's Checkout opened (`checkout_at`, written by
-- `createCheckoutUrl`), when it is looked at next (also its claim, so two
-- runs never take one account), and the failed reads in a row (the backoff).
-- An account with no row is looked at as if it had one. The rows go with the
-- account (`accountDeletion.ts`). Additive only: apply before the Worker that
-- reads it; an older Worker never reads it.
create table if not exists cloud_stripe_backstop (
  user_id text primary key,
  checkout_at integer,
  next_check_at integer,
  failures integer not null default 0
);

create index if not exists cloud_stripe_backstop_checkout on cloud_stripe_backstop (checkout_at);
