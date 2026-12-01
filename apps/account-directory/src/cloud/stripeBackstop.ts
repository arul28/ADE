import {
  STRIPE_BACKSTOP_FIRST_LOOK_MS,
  StripeRequestError,
  LEFT_SUBSCRIPTION_RETRY_MS,
  applyCheckout,
  cancelLeftSubscription,
  objectOf,
  readSubscription,
  stripeRequest,
  subscriptionFactsOf,
  syncSubscription,
  textOf,
  type StripeObject,
  type SubscriptionFacts,
} from "./billing";
import type { CloudWaitUntil } from "./analytics";
import { hasAccountTest, logCloud, reportCloudFailure, type AccountRow, type CloudEnv } from "./store";

/**
 * The Stripe backstop: once an hour, an account whose Stripe event never
 * arrived is matched to Stripe with the webhook's own code (`applyCheckout`,
 * `syncSubscription` in `billing.ts`), so there is one copy of the rules.
 * Stripe retries a failed delivery for about three days; past that, nothing
 * else would ever look again.
 *
 * Three kinds of account, nothing else:
 * - `checkout`: its plan's Checkout opened in the last three days
 *   (`checkout_at`) and it has a Stripe customer, whatever its plan now. A
 *   `checkout.session.completed` that never came (the person paid and the
 *   plan never started), or a second Checkout that made a duplicate. Read:
 *   the customer's subscriptions. Every live one that names the account and
 *   has its current period paid (the `pending` rule below) is applied, oldest
 *   first: the first starts the plan, a later one meets the webhook's
 *   duplicate rule (cancelled, the owner told once). A live one whose period
 *   isn't paid (an old subscription the account still records, its renewal
 *   unpaid) starts nothing; once the plan runs on another subscription, it is
 *   cancelled, as is a past-due one (`cancelLeftSubscription`: the plan's
 *   start cancels it, and a cancel that failed then is tried again here for
 *   three days from its first failure, then reported as given up). With none paid, the newest
 *   waiting for its payment is kept as pending. A look that fails
 *   (a duplicate whose cancel failed) keeps the Checkout watched from then,
 *   so it is looked at until one succeeds.
 * - `period`: a paid plan with a Stripe subscription whose period ended more
 *   than an hour ago, that is set to end in the next two hours, or that is
 *   past due (every six hours: its free period ends weeks away). A renewal
 *   (`invoice.paid`), a cancel, a cancel undone, or a failed or recovered
 *   payment that never came. Read: the subscription with its latest invoice,
 *   plus the period's paid invoices when the latest isn't its renewal. A
 *   cancel undone in Stripe is undone first, so the apply's load doesn't
 *   carry it out (`rollPeriodIfDue`).
 * - `pending`: not on a paid plan but with a subscription (a Checkout whose
 *   payment was pending; a cancel carried out here), an hour after the later
 *   of its Checkout and its period start. Live in Stripe with its current
 *   period's invoice paid (the first one, or the renewal): its plan starts, as
 *   a finished Checkout's does. That invoice is found by its line items'
 *   periods, which Stripe documents as the service period: an invoice's own
 *   `period_end` is only when items could be added to it (a first invoice's
 *   need not be the period's start, with a billing anchor or a trial), so it
 *   counts only for the webhook's renewal rule. Live with that invoice unpaid: nothing yet. Otherwise the
 *   webhook's rules (a cancelled one leaves it).
 *
 * Not repaired: a change in the middle of a period whose event never came (an
 * upgrade, a payment failure, a cancel set) waits for the period's end; a
 * Checkout over three days old with no subscription recorded; the free plan's
 * card Checkout (`FREE_UNLOCK_PURPOSE`).
 *
 * Never touched: an account the test tool has acting as a plan (`test_plan`,
 * `test_computers`, `test_hours_milli`: `hasAccountTest`), a paid plan with no
 * Stripe subscription (one the owner gave), a deleted account (checked when
 * picked, claimed and applied; its claim never puts its row back).
 *
 * A failure anywhere (a read that fails, times out or is refused, a 429 too,
 * or a failed apply) backs the account off, the wait doubling per failure; a
 * failed read changed nothing. Before it applies, the backstop checks that
 * the stored account's Stripe fields (plan, period, status, cancel flag,
 * subscription) are as they were just before its read, with no local roll:
 * when something changed them in between (the webhook, most likely), it
 * leaves the account for the next run. Usage written meanwhile is no reason.
 * The apply then reads the subscription again itself, just before it
 * writes, as the webhook does, so a change made in Stripe since the
 * first read is what it applies. What remains is the webhook's own window
 * between that read and its write. Each claim moves the account's next look
 * first, so two runs at once never take the same account.
 *
 * Bounded by count and by time: at most 20 accounts a run, and the run ends
 * 30 seconds in (`RUN_BUDGET_MS`), also in the middle of a look: a look still
 * running then (each Stripe call may take 15 seconds) finishes on its own
 * (`waitUntil`), never cut halfway through its apply, and no other account is
 * taken. A run killed meanwhile leaves only its claimed account, which waits
 * out its claim. Stripe calls per account: its read, the period's paid
 * invoices (one list per live subscription for a Checkout), the apply's own
 * read, and the webhook's own calls in the apply (a missing threshold, a
 * renewal's item move, a duplicate's cancel); most looks make one or two.
 */

/** The minute of each hour it runs (the minute cron calls it every minute). */
const BACKSTOP_MINUTE = 41;
/** Accounts one run looks at, oldest first. */
const BACKSTOP_PER_RUN = 20;
/** How long a Checkout is looked after: Stripe's own retries last about three days. */
const CHECKOUT_WATCH_MS = 3 * 24 * 60 * 60_000;
/** A claimed account waits this long before another run may take it, if this one dies. */
const CLAIM_LEASE_MS = 30 * 60_000;
/**
 * A plan set to end with its period is looked at this long before that end, so a cancel undone in Stripe whose event
 * never came is undone here before anything carries the cancel out (`rollPeriodIfDue`).
 */
const CANCEL_LOOK_AHEAD_MS = 2 * 60 * 60_000;
/**
 * A past-due account is on a free period (`planTransition`) whose end is weeks away, so it is looked at this often
 * instead: a payment that brought it back, whose event never came, gives its plan back within hours.
 */
const PAST_DUE_LOOK_MS = 6 * 60 * 60_000;
/**
 * A run ends once it has run this long, so it never outlasts the minute cron's tick: a look still running finishes on
 * its own, and the accounts left wait for the next run (an account a killed run had claimed waits out its claim,
 * `CLAIM_LEASE_MS`).
 */
const RUN_BUDGET_MS = 30_000;
/** After a failed read: an hour, doubled for each failure in a row, at most a day. */
const RETRY_MS = 60 * 60_000;
const RETRY_MAX_MS = 24 * 60 * 60_000;

type Kind = "checkout" | "period" | "pending";

/** Its plan changes, in the analytics, apart from the person's own. */
const ORIGIN = "stripe_backstop";

type Candidate = { user_id: string; kind: Kind; next_check_at: number | null; failures: number; since: number; customer: string | null; subscription: string | null; period_start: number };

/** The minute cron's share: at minute `BACKSTOP_MINUTE` of each hour, one run. Nothing on other ticks. */
export async function runStripeBackstopCron(env: CloudEnv, scheduledTime: number, waitUntil: CloudWaitUntil): Promise<void> {
  if (new Date(scheduledTime).getUTCMinutes() !== BACKSTOP_MINUTE) return;
  await runStripeBackstop(env, Date.now(), waitUntil);
}

/** One run: up to `BACKSTOP_PER_RUN` accounts, each read once from Stripe. */
export async function runStripeBackstop(env: CloudEnv, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  if (!env.STRIPE_SECRET_KEY?.trim()) return;
  const notTesting = "a.test_plan is null and a.test_computers is null and a.test_hours_milli is null";
  const checkouts = (await env.DB.prepare(`
    select a.user_id, 'checkout' as kind, b.next_check_at, b.failures, b.checkout_at as since, a.stripe_customer_id as customer, null as subscription, a.period_start
      from cloud_stripe_backstop b join cloud_accounts a on a.user_id = b.user_id
     where b.checkout_at >= ? and coalesce(b.next_check_at, 0) <= ?
       and a.deleted_at is null and a.stripe_customer_id is not null and ${notTesting}
     order by b.checkout_at limit ?
  `).bind(now - CHECKOUT_WATCH_MS, now, BACKSTOP_PER_RUN).all<Candidate>()).results ?? [];
  const periods = (await env.DB.prepare(`
    select a.user_id, 'period' as kind, b.next_check_at, coalesce(b.failures, 0) as failures, a.period_end as since, a.stripe_customer_id as customer, a.stripe_subscription_id as subscription, a.period_start
      from cloud_accounts a left join cloud_stripe_backstop b on b.user_id = a.user_id
     where a.plan = 'paid' and a.stripe_subscription_id is not null and a.deleted_at is null and ${notTesting}
       and (a.period_end <= ? or (a.cancel_at_period_end = 1 and a.period_end <= ?) or a.stripe_status = 'past_due') and coalesce(b.next_check_at, 0) <= ?
     order by a.period_end limit ?
  `).bind(now - STRIPE_BACKSTOP_FIRST_LOOK_MS, now + CANCEL_LOOK_AHEAD_MS, now, BACKSTOP_PER_RUN).all<Candidate>()).results ?? [];
  const pending = (await env.DB.prepare(`
    select a.user_id, 'pending' as kind, b.next_check_at, coalesce(b.failures, 0) as failures, max(coalesce(b.checkout_at, 0), a.period_start) as since, a.stripe_customer_id as customer, a.stripe_subscription_id as subscription, a.period_start
      from cloud_accounts a left join cloud_stripe_backstop b on b.user_id = a.user_id
     where a.plan <> 'paid' and a.stripe_subscription_id is not null and a.deleted_at is null and ${notTesting}
       and max(coalesce(b.checkout_at, 0), a.period_start) <= ? and coalesce(b.next_check_at, 0) <= ?
     order by since limit ?
  `).bind(now - STRIPE_BACKSTOP_FIRST_LOOK_MS, now, BACKSTOP_PER_RUN).all<Candidate>()).results ?? [];
  // Oldest first across the kinds, one look per account a run.
  const seen = new Set<string>();
  const due = [...checkouts, ...periods, ...pending].sort((a, b) => a.since - b.since).filter((row) => !seen.has(row.user_id) && seen.add(row.user_id)).slice(0, BACKSTOP_PER_RUN);
  const deadline = Date.now() + RUN_BUDGET_MS;
  for (const [index, row] of due.entries()) {
    const left = deadline - Date.now();
    if (left <= 0) {
      reportCloudFailure("cloud.stripe_backstop_out_of_time", { looked: index, left: due.length - index });
      break;
    }
    const look = lookAt(env, row, now, waitUntil).catch((error: unknown) => {
      reportCloudFailure("cloud.stripe_backstop_failed", { userId: row.user_id, look: row.kind, message: error instanceof Error ? error.message : "unknown" });
    });
    if (!await settlesWithin(look, left)) {
      // Its Stripe calls are slow: it finishes on its own, never cut halfway through its apply, and the run ends here.
      waitUntil?.(look);
      reportCloudFailure("cloud.stripe_backstop_out_of_time", { looked: index + 1, left: due.length - index - 1, slow: row.kind });
      break;
    }
  }
}

/** Whether `promise` settles within `ms`; it keeps running either way. */
async function settlesWithin(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([promise.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function lookAt(env: CloudEnv, row: Candidate, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  if (!await claim(env, row, now)) return;
  const stage = { now: "read" as "read" | "apply" };
  try {
    await inspect(env, row, now, waitUntil, stage);
  } catch (error) {
    // A failure anywhere, its read or its apply: the account waits, longer for each failure in a row. A failed read
    // changed nothing; a failed apply is retried whole later, as Stripe retries a failed webhook.
    // A Checkout look that failed (a duplicate whose cancel failed, most often: the plan already started) keeps the
    // Checkout watched from now, so it is looked at until one succeeds.
    const wait = Math.min(RETRY_MS * 2 ** Math.min(row.failures, 10), RETRY_MAX_MS);
    await env.DB.prepare("update cloud_stripe_backstop set failures = failures + 1, next_check_at = ?, checkout_at = case when ? then ? else checkout_at end where user_id = ?")
      .bind(now + wait, row.kind === "checkout" ? 1 : 0, now, row.user_id).run();
    reportCloudFailure(`cloud.stripe_backstop_${stage.now}_failed`, { userId: row.user_id, look: row.kind, status: error instanceof StripeRequestError ? error.status : 0, message: error instanceof Error ? error.message : "unknown" });
  }
}

async function inspect(env: CloudEnv, row: Candidate, now: number, waitUntil: CloudWaitUntil, stage: { now: "read" | "apply" }): Promise<void> {
  // The account as stored, before any local roll: a load would carry out a stale cancel or turn a past-due account's
  // period (`rollPeriodIfDue`).
  const found = await storedAccount(env, row.user_id);
  if (!found || found.deleted_at != null) return;
  const read = row.kind === "checkout"
    ? await stripeRequest(env, "GET", `/subscriptions?customer=${encodeURIComponent(row.customer!)}&status=all&limit=10&expand[]=data.latest_invoice`)
    : await stripeRequest(env, "GET", `/subscriptions/${encodeURIComponent(row.subscription!)}?expand[]=latest_invoice`);
  const checkouts = row.kind === "checkout" ? await checkoutSubscriptionsOf(env, read, row.user_id) : { apply: [], unpaid: [] };
  // The paid invoice of Stripe's current period, which fresh hours need: a renewal's, or a pending Checkout's first.
  const facts = row.kind === "checkout" ? null : subscriptionFactsOf(env, row.subscription!, read);
  const paidInvoice = facts == null ? undefined
    : row.kind === "period" ? await paidPeriodInvoiceOf(env, facts, read, isRenewalOf, facts.periodStart != null && facts.periodStart * 1000 > row.period_start)
    : isLive(facts) ? await paidPeriodInvoiceOf(env, facts, read, paysPeriodOf, true)
    : undefined;
  stage.now = "apply";
  const before = await storedAccount(env, row.user_id);
  // Deleted during the read: its row is gone or going (`accountDeletion.ts`), and nothing is applied to it.
  if (!before || before.deleted_at != null) return;
  // Its plan's Stripe state changed during the read (the webhook, most likely): the next run looks again. Usage
  // written meanwhile (`used_milli`, every minute for an account in use) is no reason to wait.
  if (stripeStateOf(before) !== stripeStateOf(found) || hasAccountTest(before)) return release(env, row.user_id, now + RETRY_MS);

  // The apply reads the subscription again just before it writes, as the webhook does: a change made in Stripe since
  // the read above (an upgrade whose event lands now) is what it applies, never the older read.
  if (row.kind === "checkout") {
    if (checkouts.apply.length > 1) reportCloudFailure("cloud.stripe_backstop_several_subscriptions", { userId: row.user_id, count: checkouts.apply.length });
    // The first starts the plan; each later one meets the webhook's duplicate rule (cancelled, the owner told to refund).
    for (const id of checkouts.apply) await applyCheckout(env, row.user_id, await readSubscription(env, id), row.customer, now, waitUntil, ORIGIN);
    // A live or past-due one whose period isn't paid, beside the plan now running on another: an old one whose renewal
    // (or a dunning retry) would bill twice. Never the plan's own (its renewal invoice is a draft for an hour).
    const current = checkouts.unpaid.length ? await storedAccount(env, row.user_id) : null;
    if (current?.plan === "paid" && current.deleted_at == null) {
      for (const id of checkouts.unpaid) {
        if (id === current.stripe_subscription_id) continue;
        const failedSince = await cancelLeftSubscription(env, current, id, now, true);
        // No look comes before its three days end (the next is as `release` below sets it): the retries stop here.
        if (failedSince != null && now + Math.max(RETRY_MS, now - row.since) >= failedSince + LEFT_SUBSCRIPTION_RETRY_MS) {
          reportCloudFailure("cloud.replaced_subscription_gave_up", { userId: row.user_id, subscriptionId: id });
        }
      }
    }
  } else if (row.kind === "pending") {
    // Live in Stripe with its current period paid: its plan starts, as a finished Checkout's does. Live but that
    // invoice not paid yet: nothing, until a later look. Otherwise the webhook's rules (a cancelled one leaves it).
    if (isLive(facts!)) {
      if (paidInvoice) await applyCheckout(env, row.user_id, await readSubscription(env, facts!.id), row.customer, now, waitUntil, ORIGIN);
    } else {
      await syncSubscription(env, row.subscription, now, waitUntil, undefined, ORIGIN);
    }
  } else {
    // A cancel undone in Stripe whose event never came: undone here first, so the apply's load doesn't carry it out.
    if (before.cancel_at_period_end === 1 && !facts!.cancelAtPeriodEnd && isLive(facts!)) {
      await env.DB.prepare("update cloud_accounts set cancel_at_period_end = 0, updated_at = ? where user_id = ? and plan = 'paid' and cancel_at_period_end = 1 and period_end = ?")
        .bind(now, row.user_id, before.period_end).run();
    }
    // The webhook's renewal rule reads the paid invoice it came with; here, the renewal found above.
    await syncSubscription(env, row.subscription, now, waitUntil, paidInvoice, ORIGIN);
  }

  const after = await storedAccount(env, row.user_id);
  const changed = after && changesOf(before, after);
  if (changed) {
    logCloud("cloud.stripe_backstop_applied", { userId: row.user_id, look: row.kind, changed });
    // A lost Stripe event, counted where the owner sees how often it happens.
    reportCloudFailure("cloud.stripe_event_missed", { userId: row.user_id, look: row.kind, fields: Object.keys(changed).join(",") });
  }
  // Looked at again later, less often the longer ago it started; out of scope once it holds.
  await release(env, row.user_id, now + (after?.stripe_status === "past_due" ? PAST_DUE_LOOK_MS : Math.max(RETRY_MS, now - row.since)));
}

const storedAccount = (env: CloudEnv, userId: string): Promise<AccountRow | null> =>
  env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId).first<AccountRow>();

/** The account's fields a Stripe event writes (`applyCloudPlanChange`), as one comparable value. */
const STRIPE_FIELDS = ["plan", "paid_plan", "paid_plan_next", "stripe_customer_id", "stripe_subscription_id", "stripe_status", "cancel_at_period_end", "period_start", "period_end"] as const;
const stripeStateOf = (account: AccountRow): string => JSON.stringify(STRIPE_FIELDS.map((field) => account[field]));

/**
 * Takes the account for this run: its next look moves first, so another run at once finds it taken. Never for an
 * account deleted since it was picked: its deletion removed its row, and no row comes back for it.
 */
async function claim(env: CloudEnv, row: Candidate, now: number): Promise<boolean> {
  const live = "exists (select 1 from cloud_accounts where user_id = ? and deleted_at is null)";
  await env.DB.prepare(`insert into cloud_stripe_backstop (user_id, next_check_at, failures) select ?, null, 0 where ${live} on conflict (user_id) do nothing`)
    .bind(row.user_id, row.user_id).run();
  const taken = await env.DB.prepare(`update cloud_stripe_backstop set next_check_at = ? where user_id = ? and coalesce(next_check_at, 0) = ? and ${live}`)
    .bind(now + CLAIM_LEASE_MS, row.user_id, row.next_check_at ?? 0, row.user_id).run();
  return (taken.meta?.changes ?? 0) > 0;
}

async function release(env: CloudEnv, userId: string, next: number): Promise<void> {
  await env.DB.prepare("update cloud_stripe_backstop set failures = 0, next_check_at = ? where user_id = ?").bind(next, userId).run();
}

const isLive = (facts: SubscriptionFacts): boolean => facts.status === "active" || facts.status === "trialing";

/**
 * The subscriptions lost Checkouts made, among the customer's that name this account (`ade_user_id`, set on every
 * plan Checkout), to apply: every live one whose current period is paid, oldest first (Stripe lists newest first), or
 * else the newest still waiting for its payment. A live one whose period isn't paid (a subscription the account still
 * records, its renewal unpaid) starts nothing, as in the `pending` kind: it is `unpaid`, as is a past-due one (a
 * dunning retry can still collect it). A cancelled or expired one is never a Checkout to finish.
 */
async function checkoutSubscriptionsOf(env: CloudEnv, list: StripeObject, userId: string): Promise<{ apply: string[]; unpaid: string[] }> {
  const named = ((Array.isArray(list.data) ? list.data : []) as StripeObject[]).flatMap((item) => {
    const id = textOf(item.id);
    const facts = id ? subscriptionFactsOf(env, id, item) : null;
    return facts?.userId === userId ? [{ facts, item }] : [];
  });
  const paid: string[] = [];
  const unpaid = named.filter(({ facts }) => facts.status === "past_due" || facts.status === "unpaid").map(({ facts }) => facts.id);
  for (const { facts, item } of named.filter(({ facts }) => isLive(facts)).reverse()) {
    (await paidPeriodInvoiceOf(env, facts, item, paysPeriodOf, true) ? paid : unpaid).push(facts.id);
  }
  const waiting = named.find(({ facts }) => facts.status === "incomplete");
  return { apply: paid.length ? paid : waiting ? [waiting.facts.id] : [], unpaid };
}

type PeriodInvoiceRule = (invoice: StripeObject, periodStart: number) => boolean;

/** The webhook's renewal rule (`syncSubscription`): the cycle's invoice, its items' window ending where the period starts. */
const isRenewalOf: PeriodInvoiceRule = (invoice, periodStart) =>
  textOf(invoice.billing_reason) === "subscription_cycle" && invoice.period_end === periodStart;

/**
 * The invoice that pays the current period, the first one or a renewal: a line item whose period (Stripe's service
 * period for it) holds the period's start. A first invoice's own `period_end` is only the last moment items could be
 * added to it, so it is not the test (a billing anchor or a trial moves it), but the renewal rule's still counts.
 */
const paysPeriodOf: PeriodInvoiceRule = (invoice, periodStart) => {
  if (!["subscription_create", "subscription_cycle"].includes(textOf(invoice.billing_reason) ?? "")) return false;
  if (invoice.period_end === periodStart) return true;
  const lines = (objectOf(invoice.lines)?.data as StripeObject[] | undefined) ?? [];
  return lines.some((line) => {
    const period = objectOf(line.period);
    return typeof period?.start === "number" && typeof period.end === "number" && period.start <= periodStart && periodStart < period.end;
  });
};

/**
 * The paid invoice of the subscription's current period (`rule`): its latest invoice when that is it, else, when
 * `list`, the paid invoices made since the period started (an extra-hours or a proration invoice can come after it).
 * Undefined when it isn't paid yet.
 */
async function paidPeriodInvoiceOf(env: CloudEnv, facts: SubscriptionFacts, read: StripeObject, rule: PeriodInvoiceRule, list: boolean): Promise<StripeObject | undefined> {
  const periodStart = facts.periodStart;
  if (periodStart == null) return undefined;
  const isIt = (invoice: StripeObject | null): invoice is StripeObject => invoice != null && textOf(invoice.status) === "paid" && rule(invoice, periodStart);
  const latest = objectOf(read.latest_invoice);
  if (isIt(latest)) return latest;
  if (!list) return undefined;
  // Made from an hour before the period's start on: one period's invoices, never a page of old ones.
  const paid = await stripeRequest(env, "GET", `/invoices?subscription=${encodeURIComponent(facts.id)}&status=paid&created[gte]=${periodStart - 3600}&limit=100`);
  const found = ((Array.isArray(paid.data) ? paid.data : []) as StripeObject[]).find(isIt);
  if (!found && paid.has_more === true) reportCloudFailure("cloud.stripe_backstop_invoices_unread", { subscriptionId: facts.id });
  return found;
}

/** What the run changed on the account, for its log line: the plan's own fields, never a card or an email. */
function changesOf(before: AccountRow, after: AccountRow): Record<string, [unknown, unknown]> | null {
  const fields = ["plan", "paid_plan", "stripe_status", "stripe_subscription_id", "cancel_at_period_end", "period_start", "period_end"] as const;
  const changed = Object.fromEntries(fields.filter((field) => before[field] !== after[field]).map((field) => [field, [before[field], after[field]] as [unknown, unknown]]));
  return Object.keys(changed).length ? changed : null;
}
