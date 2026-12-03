import { readBoundedBody, sha256Hex } from "../sinkUtils";
import { unsettledPhoneMilli } from "./credits";
import { trustedHttpsOrigin } from "../trustedOrigin";
import { captureCloudAction, captureCloudFreePlan, type CloudActionOrigin, type CloudWaitUntil } from "./analytics";
import { CLOUD_WEB_BILLING_RETURN_PARAM, type CloudBillingReturnOutcome, type CloudCheckoutResult, type CloudFreeUnlockResult, type CloudPlanCleanupPick } from "./contract";
import { freeModelsHoldOf, unlockFreePlanWithCard } from "./freePlanGithub";
import { claimCardForFreeUnlock, isCloudBlocked, sendOwnerAlert } from "./blocks";
import { accountEmail, sendCloudEmail } from "./email";
import { json } from "./http";
import { cloudReturnPageHtml } from "./returnPage";
import { checkPlanCleanupPick, planCleanupFor, planCleanupTargetOf, recordPlanCleanupPick, waitingPlanOf, warnPlanCleanupAhead } from "./planCleanup";
import type { CloudPaidPlanId } from "./plans";
import {
  COMPUTER_ROW,
  accountRules,
  applyCloudPlanChange,
  boughtPlanIdOf,
  groupByUser,
  hasAccountTest,
  isPaidDowngrade,
  paidPlanOf,
  extraActive,
  extraOwedMilli,
  extraUsedMilli,
  listComputers,
  liveUsedMilli,
  loadAccount,
  isProduction,
  logCloud,
  reportCloudFailure,
  type AccountRow,
  type CloudEnv,
  type CloudPlanChange,
  type ComputerRow,
} from "./store";

/**
 * Payments for ADE Cloud (README, "ADE Cloud account"): Checkout and the
 * billing portal, the Stripe webhook, and reporting extra hours to the meter.
 *
 * Stripe's events can arrive late, twice or out of order, so a handler only
 * uses an event to learn which subscription to re-read, then acts on what
 * Stripe says now. Plans change only through `applyCloudPlanChange`.
 */

const STRIPE_API_URL = "https://api.stripe.com/v1";
const STRIPE_API_VERSION = "2026-10-28.endive";
const REQUEST_TIMEOUT_MS = 15_000;
/** The extra-hours tab is charged each time it reaches this many cents. */
const EXTRA_THRESHOLD_CENTS = "500";
const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Real Stripe events are far smaller; this keeps an anonymous body out of the isolate's 128 MB. */
const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
/** A claimed event with no finish after this long was lost mid-work, so Stripe's retry takes it. */
const EVENT_CLAIM_STALE_MS = 2 * 60_000;
const MILLI_PER_HOUR = 1000;
/** A long outage catches up over several ticks instead of one huge one. */
const MAX_REPORTS_PER_ACCOUNT_TICK = 60;

const RETURN_PATH = "/billing/return";
const WEBHOOK_PATH = "/webhooks/stripe";

/** The address Stripe sends the person back to, for each way its page can end; `plan` names what was bought. */
export type BillingReturnUrlFor = (outcome: CloudBillingReturnOutcome, plan?: CloudPaidPlanId) => string;

/**
 * This server's own page (`returnPage`), which says to go back to ADE. It is on
 * `BILLING_RETURN_ORIGIN` (a clean domain on this Worker, e.g.
 * https://account.ade-app.dev) when set, else the origin the request came in
 * on. Only an exact https origin is taken. The plan only picks the page's
 * words, never grants anything.
 */
export function accountReturnUrl(env: CloudEnv, origin: string): BillingReturnUrlFor {
  const base = trustedHttpsOrigin(env.BILLING_RETURN_ORIGIN, { requireExactOrigin: true }) ?? origin;
  return (outcome, plan) => `${base}${RETURN_PATH}?to=${outcome}${plan ? `&plan=${plan}` : ""}`;
}

/** The hosted web client, which opens Settings › ADE Cloud. `webOrigin` is this server's own `WEB_CLIENT_ORIGIN`, never a request's. */
export function webReturnUrl(webOrigin: string): BillingReturnUrlFor {
  return (outcome) => `${webOrigin}/?${CLOUD_WEB_BILLING_RETURN_PARAM}=${outcome}`;
}

/** A refusal the client shows as is. */
export class CloudBillingError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = "CloudBillingError";
  }
}

/** A plan switch retried inside this window reuses its Stripe idempotency key, so it switches once. */
const PLAN_CHANGE_RETRY_WINDOW_MS = 10 * 60_000;

export const unavailable = () => new CloudBillingError("billing_unavailable", "DAEX Cloud can't reach billing right now. Try again soon.", 503);

export class StripeRequestError extends Error {
  constructor(readonly status: number, readonly stripeMessage: string) {
    super(`stripe answered ${status}`);
    this.name = "StripeRequestError";
  }
}

export type StripeObject = Record<string, unknown>;

export async function stripeRequest(
  env: Pick<CloudEnv, "STRIPE_SECRET_KEY">,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params?: Record<string, string>,
  idempotencyKey?: string,
): Promise<StripeObject> {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw unavailable();
  const response = await fetch(`${STRIPE_API_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "stripe-version": STRIPE_API_VERSION,
      ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    ...(params ? { body: new URLSearchParams(params).toString() } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null) as StripeObject | null;
  if (!response.ok) {
    const error = body?.error as StripeObject | undefined;
    throw new StripeRequestError(response.status, typeof error?.message === "string" ? error.message : "");
  }
  return body ?? {};
}

export const textOf = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
export const objectOf = (value: unknown): StripeObject | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as StripeObject : null;
export const idOf = (value: unknown): string | null => textOf(value) ?? textOf(objectOf(value)?.id);

/* ---- Checkout, portal ---- */

/** Each paid plan's monthly price; Pro and Max are unset until `scripts/stripe-setup.mjs` made them. */
function planPriceIds(env: CloudEnv): Record<CloudPaidPlanId, string | null> {
  return { plus: env.STRIPE_PLAN_PRICE_ID?.trim() || null, pro: env.STRIPE_PRO_PRICE_ID?.trim() || null, max: env.STRIPE_MAX_PRICE_ID?.trim() || null };
}

/** Which paid plan a price is, or null when it is none of them. */
function paidPlanOfPrice(env: CloudEnv, priceId: string | null): CloudPaidPlanId | null {
  if (!priceId) return null;
  const prices = planPriceIds(env);
  return (["max", "pro", "plus"] as const).find((plan) => prices[plan] === priceId) ?? null;
}

/** The extra-hours price before Cloud 7 (1 cent, then 0.85). The var first: the older name is a Worker secret in production. */
const firstExtraHoursPrice = (env: CloudEnv): string | null => env.STRIPE_EXTRA_HOURS_PRICE_ID?.trim() || env.STRIPE_EXTRA_PRICE_ID?.trim() || null;

/**
 * `plan`'s own extra-hours price (4 cents an hour on every plan), all on the one
 * hours meter. A plan whose price isn't set yet falls back to the first price.
 */
function extraHoursPriceFor(env: CloudEnv, plan: CloudPaidPlanId): string | null {
  const own = { plus: env.STRIPE_EXTRA_HOURS_PLUS_PRICE_ID, pro: env.STRIPE_EXTRA_HOURS_PRO_PRICE_ID, max: env.STRIPE_EXTRA_HOURS_MAX_PRICE_ID }[plan]?.trim();
  return own || firstExtraHoursPrice(env);
}

/**
 * Every extra-hours price a subscription may hold: each plan's, the first one,
 * and the ones a plan no longer sells. Older subscriptions keep theirs until
 * a renewal moves it.
 */
function extraHoursPrices(env: CloudEnv): Set<string> {
  const retired = env.STRIPE_EXTRA_HOURS_RETIRED_PRICE_IDS?.split(",").map((price) => price.trim()) ?? [];
  const prices = [firstExtraHoursPrice(env), env.STRIPE_EXTRA_PRICE_ID?.trim(), ...(["plus", "pro", "max"] as const).map((plan) => extraHoursPriceFor(env, plan)), ...retired];
  return new Set(prices.filter((price): price is string => Boolean(price)));
}

/** The plan's price. Its extra-hours price must be set too: a plan is sold only once extra hours can be turned on. */
function billingConfig(env: CloudEnv, plan: CloudPaidPlanId): { planPrice: string } {
  const planPrice = planPriceIds(env)[plan];
  if (!planPrice || !extraHoursPriceFor(env, plan) || !env.STRIPE_SECRET_KEY?.trim()) {
    reportCloudFailure("cloud.billing_not_configured", { plan });
    throw unavailable();
  }
  return { planPrice };
}

/**
 * One Stripe customer per account, even when two checkouts start at once,
 * with the account's email so Checkout shows it filled in. The create's
 * params never change (Stripe refuses a retry under the same idempotency key
 * with other params), so the email is filled in after it, as for a customer
 * made before emails were sent. The address comes from Clerk, never from the
 * client, and is never logged; when it can't be read, Checkout just asks for it.
 */
async function ensureCustomer(env: CloudEnv, account: AccountRow, now: number): Promise<string> {
  const email = await accountEmail(env, account.user_id).catch((error: unknown) => {
    logCloud("cloud.customer_email_read_failed", { userId: account.user_id, message: error instanceof Error ? error.name : "unknown" });
    return null;
  });
  if (account.stripe_customer_id) {
    if (email) await fillCustomerEmail(env, account.stripe_customer_id, email);
    return account.stripe_customer_id;
  }
  const customer = await stripeRequest(env, "POST", "/customers", { "metadata[ade_user_id]": account.user_id }, `ade-cloud-customer-${account.user_id}`);
  const id = textOf(customer.id);
  if (!id) throw unavailable();
  await applyCloudPlanChange(env, account.user_id, { stripeCustomerId: id }, now);
  // A retry's create answers the first customer, which may have its email already: the fill reads before it writes.
  if (email) await fillCustomerEmail(env, id, email);
  return id;
}

/** Sets the customer's email when it has none; one the person changed in Stripe stays. A failure only leaves the field empty. */
async function fillCustomerEmail(env: CloudEnv, customerId: string, email: string): Promise<void> {
  try {
    const customer = await stripeRequest(env, "GET", `/customers/${encodeURIComponent(customerId)}`);
    if (textOf(customer.email)) return;
    await stripeRequest(env, "POST", `/customers/${encodeURIComponent(customerId)}`, { email });
  } catch (error) {
    reportCloudFailure("cloud.customer_email_fill_failed", { status: error instanceof StripeRequestError ? error.status : 0 });
  }
}

/** A person with two open Checkout tabs must not be able to buy twice. */
async function expireOpenCheckouts(env: CloudEnv, customer: string): Promise<void> {
  const open = await stripeRequest(env, "GET", `/checkout/sessions?customer=${encodeURIComponent(customer)}&status=open&limit=10`);
  for (const session of (open.data as StripeObject[] | undefined) ?? []) {
    const id = textOf(session.id);
    if (id) await stripeRequest(env, "POST", `/checkout/sessions/${id}/expire`, {});
  }
}

/**
 * Checkout for a plan. A paid account asking for its other plan changes it in
 * place (`changePaidPlan`); a downgrade carries the person's pick (`cleanup`).
 */
export async function createCheckoutUrl(
  env: CloudEnv,
  userId: string,
  back: BillingReturnUrlFor,
  now: number,
  requested?: CloudPaidPlanId,
  waitUntil?: CloudWaitUntil,
  cleanup?: CloudPlanCleanupPick,
): Promise<CloudCheckoutResult> {
  const plan = requested ?? "plus";
  const { planPrice } = billingConfig(env, plan);
  const account = await loadAccount(env, userId, now);
  // The apps show the test plan (`ownerAccounts.ts`), so a change picked from
  // them could charge something other than what it says: none while a test runs.
  if (hasAccountTest(account)) {
    throw new CloudBillingError("plan_test", "This account is acting as another plan for a test. Reset the test before changing plans.", 409);
  }
  if (account.plan === "paid") {
    // A build that knows one paid plan names none: it only ever buys, never switches.
    if (!requested) throw new CloudBillingError("already_paid", "You already have a paid plan.", 409);
    const current = paidPlanOf(account);
    const pending = account.paid_plan_next;
    if (current === plan && pending == null) throw new CloudBillingError("already_paid", "You're already on that plan.", 409);
    if (pending === plan) throw new CloudBillingError("already_paid", "Your plan already changes to that at the end of this period.", 409);
    return changePaidPlan(env, account, plan, planPrice, now, waitUntil, cleanup);
  }
  try {
    const customer = await ensureCustomer(env, account, now);
    await expireOpenCheckouts(env, customer);
    const session = await stripeRequest(env, "POST", "/checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: userId,
      "managed_payments[enabled]": "true",
      // Only the plan: extra hours join the subscription when the person turns
      // them on (`setExtraHours`), so Checkout and the portal show one price.
      "line_items[0][price]": planPrice,
      "line_items[0][quantity]": "1",
      "metadata[ade_user_id]": userId,
      "subscription_data[metadata][ade_user_id]": userId,
      success_url: back("done", plan),
      cancel_url: back("cancelled"),
    });
    const url = textOf(session.url);
    if (!url) throw unavailable();
    await noteCheckoutOpened(env, userId, now);
    return { url };
  } catch (error) {
    if (error instanceof StripeRequestError) {
      reportCloudFailure("cloud.checkout_failed", { status: error.status, message: error.stripeMessage });
      throw unavailable();
    }
    throw error;
  }
}

/**
 * When a plan's Checkout opened, so the backstop (`stripeBackstop.ts`) looks for its subscription for a few days in
 * case `checkout.session.completed` never arrives; first looked at an hour later. Never fails the Checkout.
 */
async function noteCheckoutOpened(env: CloudEnv, userId: string, now: number): Promise<void> {
  try {
    // Never for a deleted account: its deletion removed its row.
    await env.DB.prepare(`
      insert into cloud_stripe_backstop (user_id, checkout_at, next_check_at, failures)
        select ?, ?, ?, 0 where exists (select 1 from cloud_accounts where user_id = ? and deleted_at is null)
      on conflict (user_id) do update set checkout_at = excluded.checkout_at, next_check_at = excluded.next_check_at, failures = 0
    `).bind(userId, now, now + STRIPE_BACKSTOP_FIRST_LOOK_MS, userId).run();
  } catch (error) {
    reportCloudFailure("cloud.stripe_backstop_note_failed", { userId, message: error instanceof Error ? error.message : "unknown" });
  }
}

/** The webhook's time to arrive before the backstop looks: a Checkout an hour old, a period an hour past its end. */
export const STRIPE_BACKSTOP_FIRST_LOOK_MS = 60 * 60_000;

/* ---- A card with no charge for the free plan ---- */

/** `metadata[ade_purpose]` of the setup-mode Checkout that unlocks the free hours early. */
const FREE_UNLOCK_PURPOSE = "free_unlock";

/** The cards saved on a Stripe customer (at most 10), newest first: each one's id and fingerprint. */
async function savedCards(env: Pick<CloudEnv, "STRIPE_SECRET_KEY">, customerId: string): Promise<Array<{ id: string; fingerprint: string }>> {
  const cards = await stripeRequest(env, "GET", `/customers/${encodeURIComponent(customerId)}/payment_methods?type=card&limit=10`);
  const list = Array.isArray(cards.data) ? cards.data : [];
  return list.flatMap((entry) => {
    const card = objectOf(entry);
    const id = textOf(card?.id);
    const fingerprint = textOf(objectOf(card?.card)?.fingerprint);
    return id && fingerprint ? [{ id, fingerprint }] : [];
  });
}

/** The fingerprints of the cards saved on a Stripe customer (at most 10), for the block list. */
export async function savedCardFingerprints(env: Pick<CloudEnv, "STRIPE_SECRET_KEY">, customerId: string): Promise<string[]> {
  return [...new Set((await savedCards(env, customerId)).map((card) => card.fingerprint))];
}

/**
 * Takes a card that can't unlock free hours off the Stripe customer, so the
 * next try goes through Checkout with another card. Best effort: a failure
 * is reported and the refusal stands.
 */
async function detachRefusedCard(env: CloudEnv, userId: string, paymentMethodId: string): Promise<void> {
  try {
    await stripeRequest(env, "POST", `/payment_methods/${encodeURIComponent(paymentMethodId)}/detach`);
  } catch (error) {
    reportCloudFailure("cloud.free_unlock_card_detach_failed", { userId, status: error instanceof StripeRequestError ? error.status : 0 });
  }
}

const CARD_USED_MESSAGE = "This card already unlocked free credits on another DAEX account. Pick a plan, or wait until your GitHub account is 30 days old.";
const CARD_REFUSED_MESSAGE = "This card can't unlock free credits. Pick a plan, or wait until your GitHub account is 30 days old.";

/**
 * `POST /cloud/billing/free-unlock`: a card saved with no charge starts the
 * free hours of a GitHub account younger than 30 days (`freePlanGithub.ts`),
 * and unlocks ADE Free Models for any GitHub hold but a check still running
 * (no GitHub, or one another ADE account used: the free hours stay held then).
 * A card already on file unlocks at once; otherwise this answers a Stripe
 * Checkout in setup mode (nothing is charged), and its
 * `checkout.session.completed` unlocks.
 */
export async function createFreeUnlockUrl(env: CloudEnv, userId: string, back: BillingReturnUrlFor, ctx: { now: number; waitUntil?: CloudWaitUntil }): Promise<CloudFreeUnlockResult> {
  const waitUntil: CloudWaitUntil = ctx.waitUntil ?? ((promise) => { void promise; });
  const account = await loadAccount(env, userId, ctx.now);
  if (account.free_card_unlocked_at != null) return { url: null, unlocked: true };
  // `freeModelsHoldOf`: on a Free account with no card on file; a check still running clears on its own.
  const hold = freeModelsHoldOf(account);
  if (!hold || hold === "github_checking") {
    throw new CloudBillingError("nothing_to_unlock", "Your free credits don't need a card.", 409);
  }
  if (!env.STRIPE_SECRET_KEY?.trim()) {
    reportCloudFailure("cloud.billing_not_configured", { plan: FREE_UNLOCK_PURPOSE });
    throw unavailable();
  }
  try {
    const savedCard = account.stripe_customer_id ? (await savedCards(env, account.stripe_customer_id))[0] ?? null : null;
    if (savedCard) {
      const claim = await claimCardForFreeUnlock(env, userId, savedCard.fingerprint, { now: ctx.now, waitUntil });
      if (claim !== "claimed") {
        // Off the customer, so the next try can pick another card in Checkout.
        await detachRefusedCard(env, userId, savedCard.id);
        throw new CloudBillingError("card_refused", claim === "taken" ? CARD_USED_MESSAGE : CARD_REFUSED_MESSAGE, 409);
      }
      await unlockFreePlanWithCard(env, account, "card_on_file", { now: ctx.now, waitUntil });
      return { url: null, unlocked: true };
    }
    const customer = await ensureCustomer(env, account, ctx.now);
    const session = await stripeRequest(env, "POST", "/checkout/sessions", {
      mode: "setup",
      currency: "usd",
      // Managed Payments (on for the plans' Checkout) takes only subscription and payment modes.
      "managed_payments[enabled]": "false",
      customer,
      client_reference_id: userId,
      "metadata[ade_user_id]": userId,
      "metadata[ade_purpose]": FREE_UNLOCK_PURPOSE,
      "setup_intent_data[metadata][ade_user_id]": userId,
      "setup_intent_data[metadata][ade_purpose]": FREE_UNLOCK_PURPOSE,
      // A card only: its fingerprint is what limits one free unlock per card. 3D Secure whenever the card supports it.
      "payment_method_types[0]": "card",
      "payment_method_options[card][request_three_d_secure]": "any",
      success_url: back("card"),
      cancel_url: back("card_cancelled"),
    });
    const url = textOf(session.url);
    if (!url) throw unavailable();
    captureCloudFreePlan(env, waitUntil, userId, "card_unlock_started", null, ctx.now);
    return { url, unlocked: false };
  } catch (error) {
    if (error instanceof StripeRequestError) {
      reportCloudFailure("cloud.free_unlock_checkout_failed", { status: error.status, message: error.stripeMessage });
      throw unavailable();
    }
    throw error;
  }
}

/**
 * A setup-mode Checkout finished: the card is saved (its SetupIntent
 * succeeded), so the free hours unlock, if the card's fingerprint isn't
 * already another account's free unlock or on the block list.
 */
async function onFreeUnlockCompleted(env: CloudEnv, session: StripeObject, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  const metadata = objectOf(session.metadata);
  const userId = textOf(session.client_reference_id) ?? textOf(metadata?.ade_user_id);
  if (!userId) return;
  if (session.status !== "complete") {
    logCloud("cloud.free_unlock_incomplete", { userId, status: textOf(session.status) });
    return;
  }
  const setupIntentId = idOf(session.setup_intent);
  if (!setupIntentId) {
    reportCloudFailure("cloud.free_unlock_no_setup_intent", { userId });
    return;
  }
  const intent = await stripeRequest(env, "GET", `/setup_intents/${encodeURIComponent(setupIntentId)}?expand[]=payment_method`);
  if (intent.status !== "succeeded") {
    logCloud("cloud.free_unlock_not_succeeded", { userId, status: textOf(intent.status) });
    return;
  }
  const paymentMethod = objectOf(intent.payment_method);
  const fingerprint = textOf(objectOf(paymentMethod?.card)?.fingerprint);
  if (!fingerprint) {
    // Checkout takes cards only, so this is Stripe answering something new: nothing unlocks until a person looks.
    reportCloudFailure("cloud.free_unlock_no_fingerprint", { userId });
    return;
  }
  const claim = await claimCardForFreeUnlock(env, userId, fingerprint, { now, waitUntil });
  if (claim !== "claimed") {
    logCloud("cloud.free_unlock_card_refused", { userId, claim });
    // Off the customer, so the next try can pick another card in Checkout.
    const paymentMethodId = textOf(paymentMethod?.id);
    if (paymentMethodId) await detachRefusedCard(env, userId, paymentMethodId);
    // Told why only when the card is another account's: a blocked card is never named as blocked.
    await sendCloudEmail(env, { userId, subject: "Your card didn't unlock DAEX Cloud free credits", text: claim === "taken" ? CARD_USED_MESSAGE : CARD_REFUSED_MESSAGE });
    return;
  }
  const account = await loadAccount(env, userId, now);
  await unlockFreePlanWithCard(env, account, "checkout", { now, waitUntil });
}

/** The portal setup stripe-setup made (card, cancel at period end, invoices), when set. */
const portalConfigParams = (env: CloudEnv): Record<string, string> => {
  const id = env.STRIPE_PORTAL_CONFIG_ID?.trim();
  return id ? { configuration: id } : {};
};

type SubscriptionItem = { id: string; price: string | null; meter: string | null };

/** The meter a price bills from, or null for a licensed price. */
const meterOfPrice = (price: unknown): string | null => idOf(objectOf(objectOf(price)?.recurring)?.meter);

/** The subscription's items: which one is the plan, and the price (and meter) of each. */
export async function subscriptionItems(env: CloudEnv, subscriptionId: string): Promise<SubscriptionItem[]> {
  const subscription = await stripeRequest(env, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  const items = (objectOf(subscription.items)?.data as StripeObject[] | undefined) ?? [];
  return items.flatMap((item) => {
    const id = textOf(item.id);
    return id ? [{ id, price: idOf(item.price), meter: meterOfPrice(item.price) }] : [];
  });
}

/**
 * Moves the subscription's extra-hours item to the price `plan` bills with
 * now, uncharged. Each price is on the same meter as the one it replaces, so
 * what was reported keeps counting. An upgrade moves it at once; a renewal
 * moves it too, which is how a downgrade's price and an older extra-hours
 * price move: at the start of a period, never mid-period. Extra disk is no
 * longer sold (Pricing v2), so a disk item is left as it is: nothing reports
 * to its meter any more.
 */
async function moveMeteredItems(env: CloudEnv, subscriptionId: string, plan: CloudPaidPlanId, now: number): Promise<void> {
  const items = await subscriptionItems(env, subscriptionId);
  const hoursPrices = extraHoursPrices(env);
  const move = async (item: SubscriptionItem, price: string, what: "extra_hours") => {
    await stripeRequest(env, "POST", `/subscription_items/${encodeURIComponent(item.id)}`, { price, proration_behavior: "none" },
      `ade-metered:${item.id}:${price}:${Math.floor(now / PLAN_CHANGE_RETRY_WINDOW_MS)}`);
    logCloud("cloud.metered_price_moved", { subscriptionId, what, plan, from: item.price, to: price });
  };
  const hoursPrice = extraHoursPriceFor(env, plan);
  // None until the person turns extra hours on (Checkout sells only the plan); that adds it at the plan's price.
  const hoursItem = items.find((item) => item.price != null && hoursPrices.has(item.price));
  if (hoursItem && hoursPrice && hoursItem.price !== hoursPrice) await move(hoursItem, hoursPrice, "extra_hours");
}

/**
 * A move between paid plans (Plus, Pro, Max) on the subscription itself, never
 * the billing portal: Stripe refuses a portal plan switch on a subscription
 * with more than one item (one with extra hours on), and ADE's
 * own switch is the one that checks a downgrade's cleanup pick.
 * - Upgrade: charged now for the rest of the period; a declined card changes
 *   nothing. The higher plan's hours apply at once, the hours used stay, and
 *   extra hours move to its cheaper price.
 * - Downgrade: no refund and no charge; the next invoice is the cheaper plan.
 *   The higher plan's hours, computer limit and extra-hour price stay until
 *   the period ends (`applyCloudPlanChange`; the renewal moves the price).
 *   Over the cheaper plan's computer limit, the person's pick (`cleanup`) is checked before
 *   Stripe is asked, so a pick that doesn't fit changes nothing; once the plan
 *   changed, the pick is recorded and the minute cron frees exactly those
 *   computers.
 * - Back to the plan in force before a downgrade took effect: the item goes
 *   back, uncharged.
 * The webhook that follows applies the same change again, which is a no-op.
 */
/**
 * After a failed upgrade from a waiting downgrade, the item goes back to the
 * cheaper plan's price, uncharged. `operation` names the plan change it undoes
 * (as its restore's key does), so a later, different change's rollback is a
 * new request and only a retry of this same one replays.
 */
async function putBackWaitingPrice(env: CloudEnv, userId: string, itemId: string, price: string, operation: string): Promise<void> {
  try {
    await stripeRequest(env, "POST", `/subscription_items/${encodeURIComponent(itemId)}`, { price, quantity: "1", proration_behavior: "none" },
      `ade-plan:${itemId}:put-back:${price}:${operation}`);
    logCloud("cloud.plan_waiting_price_restored", { userId });
  } catch (error) {
    // The renewal would bill the plan in force instead of the waiting one: the owner must see it.
    reportCloudFailure("cloud.plan_waiting_price_not_restored", { userId, status: error instanceof StripeRequestError ? error.status : 0 });
  }
}

async function changePaidPlan(
  env: CloudEnv,
  account: AccountRow,
  to: CloudPaidPlanId,
  toPrice: string,
  now: number,
  waitUntil: CloudWaitUntil,
  cleanup?: CloudPlanCleanupPick,
): Promise<CloudCheckoutResult> {
  if (!account.stripe_subscription_id) throw unavailable();
  if (account.stripe_status === "past_due") {
    throw new CloudBillingError("past_due", "Your last payment didn't go through. Update your card in Manage, then change your plan.", 409);
  }
  const current = paidPlanOf(account);
  const downgrade = isPaidDowngrade(current, to);
  // A downgrade's pick is checked before Stripe: one that doesn't fit changes nothing.
  const computers = downgrade ? await listComputers(env, account.user_id) : [];
  let picked: CloudPlanCleanupPick | null = null;
  if (downgrade && cleanup) {
    const check = checkPlanCleanupPick(env, account, computers, to, cleanup);
    if (!check.ok && check.code !== "nothing_to_free") throw new CloudBillingError(check.code, check.message, check.code === "bad_request" ? 400 : 409);
    if (check.ok) picked = { push: cleanup.push, instanceIds: check.instanceIds };
  }
  const undoDowngrade = to === current && account.paid_plan_next != null;
  // Upward from the plan in force is charged; going back to it isn't. A higher plan
  // than the one in force while a downgrade waits is still an upgrade from it.
  const charged = !downgrade && !undoDowngrade;
  const subscriptionId = account.stripe_subscription_id;
  const planItemOf = async () => (await subscriptionItems(env, subscriptionId)).find((item) => paidPlanOfPrice(env, item.price) != null) ?? null;
  let planItem: { id: string; price: string | null } | null;
  try {
    planItem = await planItemOf();
  } catch (error) {
    if (error instanceof CloudBillingError) throw error;
    reportCloudFailure("cloud.plan_change_failed", { step: "read", status: error instanceof StripeRequestError ? error.status : 0 });
    throw unavailable();
  }
  if (!planItem) {
    reportCloudFailure("cloud.plan_item_missing", { userId: account.user_id });
    throw unavailable();
  }
  // An upgrade while a downgrade waits: the item sits on the cheaper plan's price, and Stripe would
  // credit only that. It goes back to the plan in force first, uncharged, so the proration credits
  // what the person paid for.
  const inForcePrice = planPriceIds(env)[current];
  // This plan change, as its Stripe keys name it: a retry after a lost answer is the same one.
  const operation = `${current}:${to}:${account.updated_at}:${Math.floor(now / PLAN_CHANGE_RETRY_WINDOW_MS)}`;
  let waitingPrice: string | null = null;
  if (charged && account.paid_plan_next != null && inForcePrice && planItem.price !== inForcePrice && planItem.price !== toPrice) {
    try {
      const restored = await stripeRequest(env, "POST", `/subscription_items/${encodeURIComponent(planItem.id)}`, {
        price: inForcePrice,
        quantity: "1",
        proration_behavior: "none",
      }, `ade-plan:${planItem.id}:${current}:restore:${account.updated_at}:${Math.floor(now / PLAN_CHANGE_RETRY_WINDOW_MS)}`);
      if (idOf(restored.price) !== inForcePrice) throw new Error("item_not_restored");
      waitingPrice = planItem.price;
      planItem = { id: planItem.id, price: inForcePrice };
    } catch (error) {
      // An uncertain answer: Stripe may have restored anyway. Ask it, and put the waiting price back
      // before saying nothing changed, or the renewal would bill the plan in force.
      const waiting = planItem.price;
      const after = await planItemOf().catch((readError: unknown) => {
        reportCloudFailure("cloud.plan_waiting_price_unknown", { userId: account.user_id, status: readError instanceof StripeRequestError ? readError.status : 0 });
        return null;
      });
      if (after && waiting && after.price !== waiting) await putBackWaitingPrice(env, account.user_id, planItem.id, waiting, operation);
      reportCloudFailure("cloud.plan_change_refused", {
        userId: account.user_id,
        to,
        step: "restore_in_force",
        status: error instanceof StripeRequestError ? error.status : 0,
      });
      throw new CloudBillingError("plan_change_refused", "DAEX Cloud couldn't change your plan right now. Nothing changed. Try again later.", 409);
    }
  }
  if (planItem.price !== toPrice) {
    let confirmed = false;
    let failure: unknown = null;
    try {
      const changed = await stripeRequest(env, "POST", `/subscription_items/${encodeURIComponent(planItem.id)}`, {
        price: toPrice,
        quantity: "1",
        proration_behavior: charged ? "always_invoice" : "none",
        // A declined card leaves the subscription as it was: no half-switched plan.
        ...(charged ? { payment_behavior: "error_if_incomplete" } : {}),
        // The mode and the account's last change are in the key: "Stay on Pro" after a round
        // trip, or the same switch again after it, is a new request; a retry after a lost answer is not.
      }, `ade-plan:${planItem.id}:${to}:${charged ? "charge" : "no-charge"}:${account.updated_at}:${Math.floor(now / PLAN_CHANGE_RETRY_WINDOW_MS)}`);
      // Trust the item Stripe returns, not the request: a replayed or partial answer writes nothing.
      confirmed = idOf(changed.price) === toPrice;
    } catch (error) {
      failure = error;
    }
    if (!confirmed) {
      // A failed or unexpected answer: Stripe may have switched anyway, so ask it and follow what it says.
      const error = failure;
      const after = await planItemOf().catch(() => null);
      if (after?.price !== toPrice) {
        // The upgrade didn't happen: the waiting downgrade's price goes back, so the next invoice is still the cheaper plan.
        if (waitingPrice && planItem) await putBackWaitingPrice(env, account.user_id, planItem.id, waitingPrice, operation);
        // The account stays exactly as it was. Managed Payments may refuse some subscription changes from the API.
        if (error instanceof StripeRequestError && charged && error.status === 402) {
          reportCloudFailure("cloud.plan_upgrade_declined", { userId: account.user_id });
          throw new CloudBillingError("payment_failed", "Your card was declined, so your plan didn't change. Update your card in Manage.", 402);
        }
        reportCloudFailure("cloud.plan_change_refused", {
          userId: account.user_id,
          to,
          status: error instanceof StripeRequestError ? error.status : 0,
          message: error instanceof StripeRequestError ? error.stripeMessage : error instanceof Error ? error.name : error == null ? "item_not_on_target_price" : "unknown",
        });
        throw new CloudBillingError("plan_change_refused", "DAEX Cloud couldn't change your plan right now. Nothing changed. Try again later.", 409);
      }
      reportCloudFailure("cloud.plan_change_unconfirmed", { userId: account.user_id, to });
    }
  }
  try {
    // A pick answers the over-the-limits email's question already: it isn't sent.
    await applyAndAnnounce(env, account, { paidPlan: to }, now, waitUntil, { pickMade: picked != null });
  } catch (error) {
    // Stripe switched; the webhook that follows saves the same change.
    reportCloudFailure("cloud.plan_change_unsaved", { userId: account.user_id, to, message: error instanceof Error ? error.message : "unknown" });
  }
  if (!downgrade) {
    // The cheaper extra hour of the higher plan starts now. A failure leaves the old price until the renewal moves it.
    try {
      await moveMeteredItems(env, subscriptionId, to, now);
    } catch (error) {
      reportCloudFailure("cloud.extra_hours_price_move_failed", { userId: account.user_id, to, status: error instanceof StripeRequestError ? error.status : 0 });
    }
    return { url: null, change: "now" };
  }
  if (picked) {
    if (await recordPlanCleanupPick(env, account.user_id, to, picked, now)) return { url: null, change: "next_period", freeing: picked.instanceIds };
    // Another pick started meanwhile: the plan changed, and nothing of this one is freed.
    reportCloudFailure("cloud.plan_cleanup_pick_lost", { userId: account.user_id });
  }
  // No pick (an older build): nothing is deleted; the answer says what goes over the cheaper plan.
  const over = planCleanupFor(env, account, computers, to);
  return { url: null, change: "next_period", ...(over ? { cleanup: { ...over, startsAt: account.period_end, freeing: null } } : {}) };
}

/**
 * `POST /cloud/billing/plan-cleanup`: the person's pick for an account already
 * over a cheaper plan (the plan in force, or the one a downgrade or a cancel
 * made outside ADE waits for). The same check as a downgrade's pick, then the
 * same freeing.
 */
export async function pickPlanCleanup(env: CloudEnv, userId: string, planId: unknown, pick: CloudPlanCleanupPick, now: number): Promise<void> {
  const account = await loadAccount(env, userId, now);
  const computers = await listComputers(env, userId);
  const target = planCleanupTargetOf(env, account, computers);
  if (!target) throw new CloudBillingError("nothing_to_free", "Your computers already fit your plan.", 409);
  if (planId !== target) throw new CloudBillingError("cleanup_changed", "Your plan changed since DAEX showed this. Look again.", 409);
  const check = checkPlanCleanupPick(env, account, computers, target, pick);
  if (!check.ok) throw new CloudBillingError(check.code, check.message, check.code === "bad_request" ? 400 : 409);
  if (!(await recordPlanCleanupPick(env, userId, target, { push: pick.push, instanceIds: check.instanceIds }, now))) {
    throw new CloudBillingError("cleanup_running", "DAEX is still freeing the computers you picked. Try again when it's done.", 409);
  }
}

export async function createPortalUrl(env: CloudEnv, userId: string, back: BillingReturnUrlFor, now: number): Promise<{ url: string }> {
  const account = await loadAccount(env, userId, now);
  if (!account.stripe_customer_id) throw new CloudBillingError("no_billing", "There's nothing to manage until you've bought a plan.", 409);
  try {
    const session = await stripeRequest(env, "POST", "/billing_portal/sessions", {
      customer: account.stripe_customer_id,
      return_url: back("portal"),
      ...portalConfigParams(env),
    });
    const url = textOf(session.url);
    if (!url) throw unavailable();
    return { url };
  } catch (error) {
    if (error instanceof StripeRequestError) {
      reportCloudFailure("cloud.portal_failed", { status: error.status, message: error.stripeMessage });
      throw unavailable();
    }
    throw error;
  }
}

/**
 * Makes sure the subscription bills extra hours before they can be used: a
 * subscription bought since Cloud 8 has only the plan until the person turns
 * extra hours on. Any extra-hours price counts as held (one from an older
 * plan or before Cloud 7 moves at the renewal), so there is never a second
 * item on the hours meter. Meter events bill by customer, so the item must be
 * there before the first extra hour is reported; once added it stays, at
 * zero while extra hours are off, which also keeps billing what was used
 * before they went off.
 *
 * Stripe keeps a key's first answer for a day, a 500 too, so a create that
 * failed on Stripe's side would fail every later turn-on the same way. After a
 * 5xx the subscription is read again: an item that landed is enough, and with
 * none the create is tried once more under a key of its own (`now`). Stripe
 * refuses a second item with a price the subscription already has.
 */
async function ensureExtraHoursItem(env: CloudEnv, account: AccountRow, now: number): Promise<void> {
  const subscriptionId = account.stripe_subscription_id;
  // The plan in force: a downgrade waiting for the period end still bills the higher plan's hour.
  const price = extraHoursPriceFor(env, paidPlanOf(account));
  if (!subscriptionId || !price) {
    reportCloudFailure("cloud.extra_hours_not_configured", { userId: account.user_id });
    throw unavailable();
  }
  try {
    const hoursPrices = extraHoursPrices(env);
    const items = await subscriptionItems(env, subscriptionId);
    if (items.some((item) => item.price != null && hoursPrices.has(item.price))) return;
    const key = `ade-cloud-hours-item-${subscriptionId}-${price}`;
    const create = (idempotencyKey: string) => stripeRequest(env, "POST", "/subscription_items", { subscription: subscriptionId, price }, idempotencyKey);
    await create(key).catch(async (error: unknown) => {
      if (!(error instanceof StripeRequestError) || error.status < 500) throw error;
      if (await holdsExtraHoursItem(env, subscriptionId)) return;
      await create(`${key}-${now}`);
    });
    logCloud("cloud.extra_hours_item_added", { userId: account.user_id, subscriptionId });
  } catch (error) {
    if (error instanceof StripeRequestError) {
      // A 409 is usually a second turn-on racing this one: the item it added is all that's needed.
      if (error.status === 409 && await holdsExtraHoursItem(env, subscriptionId)) return;
      reportCloudFailure("cloud.extra_hours_item_failed", { status: error.status, message: error.stripeMessage });
      throw unavailable();
    }
    throw error;
  }
}

/** Whether the subscription now holds an extra-hours item; false when Stripe can't say. */
async function holdsExtraHoursItem(env: CloudEnv, subscriptionId: string): Promise<boolean> {
  try {
    const hoursPrices = extraHoursPrices(env);
    return (await subscriptionItems(env, subscriptionId)).some((item) => item.price != null && hoursPrices.has(item.price));
  } catch (error) {
    if (!(error instanceof StripeRequestError)) throw error;
    reportCloudFailure("cloud.extra_hours_item_reread_failed", { status: error.status, message: error.stripeMessage });
    return false;
  }
}

export async function setExtraHours(env: CloudEnv, userId: string, enabled: boolean, now: number): Promise<void> {
  const account = await loadAccount(env, userId, now);
  if (accountRules(account) !== "paid") throw new CloudBillingError("needs_paid_plan", "Extra credits need a paid plan.", 403);
  // Before the switch goes on: an extra hour with nothing on the subscription to bill it would be free.
  if (enabled) await ensureExtraHoursItem(env, account, now);
  // Turning them off stops new use; what was already used is still reported.
  const owed = !enabled && extraActive(account)
    ? extraOwedMilli(account, liveUsedMilli(account, await listComputers(env, userId), now) + await unsettledPhoneMilli(env, account, now))
    : 0;
  const recordOwed = () => env.DB.prepare("update cloud_accounts set extra_owed_milli = ?, updated_at = ? where user_id = ?").bind(owed, now, userId).run();
  // Before the switch moves: read after a failure, the switch being off would forget what's owed.
  if (owed > 0) await recordOwed();
  await applyCloudPlanChange(env, userId, { extraEnabled: enabled }, now);
  if (enabled) await recordOwed();
}

/**
 * Ends the account's subscriptions now, for a deleted or blocked account:
 * no proration credit and no refund (`prorate=false`), and no final invoice
 * for usage not yet billed (`invoice_now=false`). Already gone counts as done.
 * The one the account recorded goes when it is this account's: it names the
 * account (`ade_user_id`), or names none and is on the account's own
 * customer (`isOwnRecorded`). So does every other live plan subscription its
 * Stripe customer holds for this account (`ade_user_id` and a plan price): a
 * Checkout whose event never came made one it never saw. For a deletion, one
 * that names the account goes whatever its price (an old plan's), and one
 * that names no account is left to the owner by email (once per account).
 * Anything else (a recorded id that names another account or sits on another
 * customer, another account's subscription) is reported, never cancelled. A customer Stripe no longer has holds nothing. A failed
 * read or cancel throws, so the caller's retry runs it again. The account's
 * own plan fields are cleared either way. Answers how many it cancelled.
 */
export async function cancelAccountSubscription(
  env: CloudEnv,
  account: Pick<AccountRow, "user_id" | "stripe_subscription_id" | "stripe_customer_id">,
  now: number,
  reason: "deleted_account" | "blocked_account" = "deleted_account",
): Promise<number> {
  const recorded = account.stripe_subscription_id;
  const ids = new Set<string>();
  const others: string[] = [];
  const unnamed: string[] = [];
  const deleted = reason === "deleted_account";
  const sort = (id: string, item: StripeObject): void => {
    if (ENDED_SUBSCRIPTION.has(textOf(item.status) ?? "")) return;
    const facts = subscriptionFactsOf(env, id, item);
    const own = id === recorded
      ? isOwnRecorded(facts, account)
      : facts.userId === account.user_id && (deleted || facts.paidPlan != null);
    if (own) ids.add(id);
    else others.push(id);
    if (!own && deleted && facts.userId == null) unnamed.push(id);
  };
  let recordedListed = false;
  for (const item of await customerSubscriptions(env, account.stripe_customer_id)) {
    const id = textOf(item.id);
    if (!id) continue;
    recordedListed ||= id === recorded;
    sort(id, item);
  }
  // Recorded but not on the account's customer: read it, so another account's plan is never cancelled for this one.
  if (recorded && !recordedListed) {
    const item = await subscriptionOrNull(env, recorded);
    if (item) sort(recorded, item);
  }
  if (others.length) reportCloudFailure("cloud.subscription_left_on_customer", { userId: account.user_id, reason, subscriptionIds: others.join(",") });
  // Live on the deleted person's customer and naming nobody: maybe theirs, so the owner looks.
  if (unnamed.length) await alertDeletedAccountBilled(env, account, "unnamed", unnamed.join(", "));
  if (!ids.size && !recorded) return 0;
  for (const id of ids) {
    try {
      await stripeRequest(env, "DELETE", `/subscriptions/${encodeURIComponent(id)}`, { prorate: "false", invoice_now: "false" });
    } catch (error) {
      if (!(error instanceof StripeRequestError && error.status === 404)) throw error;
    }
  }
  await env.DB.prepare("update cloud_accounts set plan = 'free', stripe_subscription_id = null, stripe_status = null, extra_enabled = 0, extra_owed_milli = 0, cancel_at_period_end = 0, updated_at = ? where user_id = ?")
    .bind(now, account.user_id).run();
  logCloud(reason === "blocked_account" ? "cloud.subscription_cancelled_for_blocked_account" : "cloud.subscription_cancelled_for_deleted_account", { userId: account.user_id, cancelled: ids.size });
  return ids.size;
}

/** A Stripe customer's subscriptions, every status; none for no customer or one Stripe no longer has. */
async function customerSubscriptions(env: CloudEnv, customer: string | null): Promise<StripeObject[]> {
  if (!customer) return [];
  try {
    const list = await stripeRequest(env, "GET", `/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=100`);
    return (Array.isArray(list.data) ? list.data : []) as StripeObject[];
  } catch (error) {
    // Deleted in Stripe, or an id of the other mode: Stripe answers "No such customer".
    if (error instanceof StripeRequestError && (error.status === 404 || (error.status === 400 && /no such customer/i.test(error.stripeMessage)))) return [];
    throw error;
  }
}

/** A subscription the account recorded is its own when it names the account, or names none and is on its customer. */
const isOwnRecorded = (facts: SubscriptionFacts, account: Pick<AccountRow, "user_id" | "stripe_customer_id">): boolean =>
  facts.userId === account.user_id || (facts.userId == null && facts.customer != null && facts.customer === account.stripe_customer_id);

/** One subscription (with its latest invoice when asked), or null when Stripe no longer has it. */
async function subscriptionOrNull(env: CloudEnv, id: string, withInvoice = false): Promise<StripeObject | null> {
  try {
    return await stripeRequest(env, "GET", `/subscriptions/${encodeURIComponent(id)}${withInvoice ? "?expand[]=latest_invoice" : ""}`);
  } catch (error) {
    if (error instanceof StripeRequestError && (error.status === 404 || (error.status === 400 && /no such subscription/i.test(error.stripeMessage)))) return null;
    throw error;
  }
}

type DeletedBilling = Pick<AccountRow, "user_id" | "stripe_subscription_id" | "stripe_customer_id">;

const deletedBillingOf = (env: CloudEnv, userId: string): Promise<DeletedBilling | null> =>
  env.DB.prepare("select user_id, stripe_subscription_id, stripe_customer_id from cloud_accounts where user_id = ? and deleted_at is not null")
    .bind(userId).first<DeletedBilling>();

/**
 * A deleted account's billing, its own erasure step (`accountErasure.ts`), after its data and computers: Stripe
 * being down never keeps them, and this step's failure is reported and run again on the next repeat by itself. Its
 * first failure also tells the owner, once per account: the person may still be billed.
 */
export async function cancelDeletedAccountBilling(env: CloudEnv, userId: string): Promise<void> {
  const account = await deletedBillingOf(env, userId);
  if (!account) return;
  try {
    await cancelAccountSubscription(env, account, Date.now());
  } catch (error) {
    await alertDeletedAccountBilled(env, account, "failed", error instanceof Error ? error.message : "unknown");
    throw error;
  }
}

/**
 * The deletion gave up (`accountErasure.ts`) with its billing step still failing: the owner is told the account may
 * still be billed and nothing will try again.
 */
export async function alertDeletedAccountBillingGaveUp(env: CloudEnv, userId: string): Promise<void> {
  const account = await deletedBillingOf(env, userId);
  if (account) await alertDeletedAccountBilled(env, account, "gave_up", "the deletion stopped trying");
}

/**
 * One owner email per account and stage (`cloud_owner_alerts`, keyed by a hash of the account, never its id): a
 * deleted account whose Stripe subscriptions could not be cancelled. Never throws (`sendOwnerAlert`).
 */
async function alertDeletedAccountBilled(env: CloudEnv, account: DeletedBilling, stage: "failed" | "gave_up" | "unnamed", message: string): Promise<void> {
  const key = `deleted_account_billed:${stage}:${(await sha256Hex(account.user_id)).slice(0, 32)}`;
  const { subject, reason } = {
    failed: {
      subject: "DAEX Cloud deleted account may still be billed",
      reason: `Account ${account.user_id} was deleted, and cancelling its Stripe subscriptions failed (${message}). DAEX tries again with each repeat of the deletion. If the customer below still has a live plan subscription, cancel it.`,
    },
    gave_up: {
      subject: "DAEX Cloud deleted account still billed",
      reason: `Account ${account.user_id} was deleted, and cancelling its Stripe subscriptions still failed after 7 days (${message}). DAEX no longer tries: cancel any live plan subscription of the customer below and refund what it billed after the deletion.`,
    },
    unnamed: {
      subject: "DAEX Cloud deleted account's customer holds an unknown subscription",
      reason: `Account ${account.user_id} was deleted. Its Stripe customer below still holds live subscriptions that name no account (${message}), so DAEX left them. If they bill this person, cancel them.`,
    },
  }[stage];
  await sendOwnerAlert(env, {
    key,
    kind: "deleted_account_billed",
    userId: null,
    subject,
    reason,
    counts: { "Stripe customer": account.stripe_customer_id ?? "none", "Recorded subscription": account.stripe_subscription_id ?? "none" },
  }, Date.now());
}

/** A subscription that bills nothing more. */
const ENDED_SUBSCRIPTION = new Set(["canceled", "incomplete_expired"]);

/* ---- Webhook ---- */

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  return new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
};

/** `Stripe-Signature`: `t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">`, possibly several v1s. */
async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowMs: number): Promise<boolean> {
  if (!header) return false;
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name === "t") timestamp = value;
    else if (name === "v1") signatures.push(value);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = encoder.encode(`${timestamp}.${rawBody}`);
  for (const signature of signatures) {
    const bytes = hexToBytes(signature);
    // `verify` compares in constant time.
    if (bytes && await crypto.subtle.verify("HMAC", key, bytes, signed)) return true;
  }
  return false;
}

export type SubscriptionFacts = {
  id: string;
  status: string;
  customer: string | null;
  userId: string | null;
  cancelAtPeriodEnd: boolean;
  /** Which plan the plan item is; null when no item is a plan price (setup or Stripe changed). */
  paidPlan: CloudPaidPlanId | null;
  /** Seconds, from the plan's own item. Null only if Stripe's shape changed. */
  periodStart: number | null;
  periodEnd: number | null;
  hasThreshold: boolean;
  /** The extra-hours item and its price, or null when the subscription has none. */
  hoursItem: { id: string; price: string } | null;
};

export async function readSubscription(env: CloudEnv, id: string): Promise<SubscriptionFacts> {
  return subscriptionFactsOf(env, id, await stripeRequest(env, "GET", `/subscriptions/${encodeURIComponent(id)}`));
}

/** What the webhook and the backstop (`stripeBackstop.ts`) read from a Stripe subscription object. */
export function subscriptionFactsOf(env: CloudEnv, id: string, subscription: StripeObject): SubscriptionFacts {
  const items = (objectOf(subscription.items)?.data as StripeObject[] | undefined) ?? [];
  // Never `items[0]`: the metered items (extra hours, an old extra-disk item) carry their own periods.
  const planItem = items.find((item) => paidPlanOfPrice(env, idOf(item.price)) != null);
  if (!planItem) reportCloudFailure("cloud.plan_item_missing", { subscriptionId: id });
  const metadata = objectOf(subscription.metadata);
  const hoursPrices = extraHoursPrices(env);
  const hoursItem = items.flatMap((item) => {
    const itemId = textOf(item.id);
    const price = idOf(item.price);
    return itemId && price && hoursPrices.has(price) ? [{ id: itemId, price }] : [];
  })[0] ?? null;
  return {
    id,
    status: textOf(subscription.status) ?? "unknown",
    customer: idOf(subscription.customer),
    userId: textOf(metadata?.ade_user_id),
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true || subscription.cancel_at != null,
    paidPlan: planItem ? paidPlanOfPrice(env, idOf(planItem.price)) : null,
    periodStart: typeof planItem?.current_period_start === "number" ? planItem.current_period_start : null,
    periodEnd: typeof planItem?.current_period_end === "number" ? planItem.current_period_end : null,
    hasThreshold: objectOf(subscription.billing_thresholds)?.amount_gte != null,
    hoursItem,
  };
}

/**
 * An upgrade moves the extra-hours item to the higher plan's price at once
 * (`changePaidPlan`); when that move failed, every later active-subscription
 * event moves it until it holds. Only an item on another plan's own price
 * moves: the first price (before Cloud 7) waits for the renewal, as
 * `moveMeteredItems` says, and a renewal moves everything itself. An item
 * already on the plan's price is left alone, so a replay changes nothing.
 * A failure is reported and the next event tries again.
 */
async function reconcileExtraHoursPrice(env: CloudEnv, userId: string, subscription: SubscriptionFacts, now: number): Promise<void> {
  const item = subscription.hoursItem;
  if (!item) return;
  const account = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId).first<AccountRow>();
  if (!account || account.plan !== "paid" || account.stripe_status === "past_due") return;
  const plan = paidPlanOf(account);
  const target = extraHoursPriceFor(env, plan);
  if (!target || item.price === target) return;
  const ownPrices = { plus: env.STRIPE_EXTRA_HOURS_PLUS_PRICE_ID, pro: env.STRIPE_EXTRA_HOURS_PRO_PRICE_ID, max: env.STRIPE_EXTRA_HOURS_MAX_PRICE_ID };
  const otherPlans = (["plus", "pro", "max"] as const).filter((other) => other !== plan && ownPrices[other]?.trim() === item.price);
  if (otherPlans.length === 0) return;
  try {
    await stripeRequest(env, "POST", `/subscription_items/${encodeURIComponent(item.id)}`, { price: target, proration_behavior: "none" },
      `ade-metered:${item.id}:${target}:${Math.floor(now / PLAN_CHANGE_RETRY_WINDOW_MS)}`);
    logCloud("cloud.extra_hours_price_reconciled", { userId, subscriptionId: subscription.id, plan, from: item.price, to: target });
  } catch (error) {
    reportCloudFailure("cloud.extra_hours_price_reconcile_failed", { userId, plan, status: error instanceof StripeRequestError ? error.status : 0 });
  }
}

const periodChange = (subscription: SubscriptionFacts): Pick<CloudPlanChange, "periodStart" | "periodEnd"> =>
  subscription.periodStart != null && subscription.periodEnd != null
    ? { periodStart: subscription.periodStart * 1000, periodEnd: subscription.periodEnd * 1000 }
    : {};

/** An existing account only: a webhook naming an id with no account must not create one. */
async function userForSubscription(env: CloudEnv, subscription: SubscriptionFacts): Promise<string | null> {
  if (subscription.userId) {
    const named = await env.DB.prepare("select user_id from cloud_accounts where user_id = ?")
      .bind(subscription.userId).first<{ user_id: string }>();
    if (named) return named.user_id;
  }
  if (!subscription.customer) return null;
  const row = await env.DB.prepare("select user_id from cloud_accounts where stripe_customer_id = ?")
    .bind(subscription.customer).first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/**
 * Banner and email, once, when a payment fails or a paid invoice brings the
 * plan back; and when a downgrade or a cancel is made over the cheaper plan's
 * limits, the email naming what those limits will free (a cancel from the
 * billing portal is never seen in ADE first).
 */
async function announceChange(env: CloudEnv, before: AccountRow, after: AccountRow, options: { pickMade?: boolean } = {}): Promise<void> {
  const waitingBefore = waitingPlanOf(before);
  const waitingAfter = waitingPlanOf(after);
  if (waitingAfter && waitingAfter !== waitingBefore && !options.pickMade) {
    // Its own failure must not cost the past-due or restored email below: Stripe's retry sees no change and never sends it.
    try {
      await warnPlanCleanupAhead(env, after, await listComputers(env, after.user_id), waitingAfter);
    } catch (error) {
      reportCloudFailure("cloud.plan_cleanup_warn_ahead_failed", { userId: after.user_id, message: error instanceof Error ? error.message : "unknown" });
    }
  }
  const wasPastDue = before.stripe_status === "past_due";
  const isPastDue = after.stripe_status === "past_due";
  if (!wasPastDue && isPastDue && after.plan === "paid") {
    logCloud("cloud.billing_past_due", { userId: after.user_id });
    await sendCloudEmail(env, {
      userId: after.user_id,
      subject: "Your DAEX Cloud payment didn't go through",
      text: "We couldn't charge your card, so your account is on the free plan's credits and extra credits are off. Update your card in DAEX to get your plan back.",
    });
    return;
  }
  if (wasPastDue && !isPastDue && after.plan === "paid") {
    logCloud("cloud.billing_restored", { userId: after.user_id });
    await sendCloudEmail(env, {
      userId: after.user_id,
      subject: "Your DAEX Cloud plan is back",
      text: "Your payment went through, so your plan and its credits are back.",
    });
  }
}

async function applyAndAnnounce(env: CloudEnv, before: AccountRow, change: CloudPlanChange, now: number, waitUntil?: CloudWaitUntil, options: { pickMade?: boolean; origin?: CloudActionOrigin } = {}): Promise<void> {
  const after = await applyCloudPlanChange(env, before.user_id, change, now);
  await announceChange(env, before, after, options);
  const plan = boughtPlanIdOf(after);
  if (plan !== boughtPlanIdOf(before)) {
    logCloud("cloud.plan_changed", { userId: after.user_id, from: boughtPlanIdOf(before), to: plan });
    captureCloudAction(env, waitUntil, after.user_id, { action: "plan_change", plan, origin: options.origin ?? "person" }, `plan:${plan}`, now);
  }
}

/**
 * Matches the account to what Stripe says about its subscription right now, read here just before it applies: the
 * webhook's rules, and the backstop's (`stripeBackstop.ts`).
 */
export async function syncSubscription(env: CloudEnv, subscriptionId: string | null, now: number, waitUntil: CloudWaitUntil, paidInvoice?: StripeObject, origin: CloudActionOrigin = "person"): Promise<void> {
  if (!subscriptionId) return;
  const subscription = await readSubscription(env, subscriptionId);
  const userId = await userForSubscription(env, subscription);
  if (!userId) {
    reportCloudFailure("cloud.stripe_unknown_subscription", { subscriptionId });
    return;
  }
  const account = await loadAccount(env, userId, now);
  // Paid on an old subscription of this account that DAEX cancelled as left beside a new plan (its payment still in
  // flight at the cancel): the person was charged for nothing they keep, so the owner checks it, once per invoice.
  // Never for a cancel of any other kind: the final invoice of a plan the person cancelled, or of a deleted account,
  // bills usage that is owed.
  if (paidInvoice && subscription.status === "canceled" && subscription.userId === userId && account.stripe_subscription_id !== subscription.id
    && await cancelledAsLeft(env, subscription.id)) {
    await alertPaidOnCancelled(env, account, subscription.id, paidInvoice, now);
    return;
  }
  // Before Checkout is recorded, or a subscription this account has moved on from.
  if (account.stripe_subscription_id !== subscription.id) return;

  const { status, cancelAtPeriodEnd } = subscription;
  if (status === "canceled" || status === "incomplete_expired") {
    await applyAndAnnounce(env, account, { plan: "free", stripeSubscriptionId: null, stripeStatus: null, cancelAtPeriodEnd: false }, now, waitUntil, { origin });
    return;
  }
  if (status === "past_due" || status === "unpaid") {
    await applyAndAnnounce(env, account, { stripeStatus: "past_due", cancelAtPeriodEnd }, now, waitUntil, { origin });
    return;
  }
  if (status !== "active" && status !== "trialing") return;

  // A renewal's invoice covers the period that just ended, so it ends where the current one starts.
  const isRenewal = paidInvoice?.billing_reason === "subscription_cycle" && paidInvoice.period_end === subscription.periodStart;
  // A Checkout whose payment was still pending, now paid: the plan starts here.
  const starting = account.plan !== "paid" && account.stripe_status === "incomplete";
  const movesPeriod = starting || isRenewal || account.stripe_status === "past_due";
  await applyAndAnnounce(env, account, {
    ...(starting ? { plan: "paid" as const } : {}),
    // An upgrade or back: the plan's hours change now, the hours used stay.
    ...(subscription.paidPlan ? { paidPlan: subscription.paidPlan } : {}),
    stripeStatus: status,
    cancelAtPeriodEnd,
    ...(movesPeriod ? periodChange(subscription) : {}),
  }, now, waitUntil, { origin });
  // A pending Checkout's plan starting: the account's other live subscriptions go (its old id was overwritten when this one was recorded).
  if (starting) await cancelSubscriptionsBeside(env, account, subscription.id, now);
  // On every active event, so a threshold that failed after the plan was saved still gets set.
  if (starting || account.plan === "paid") await ensureThreshold(env, subscription);
  // A new period bills extra hours at the plan's price now: a downgrade's move happens here.
  // A failure throws, so Stripe's retry moves it.
  if (isRenewal && subscription.paidPlan) {
    await moveMeteredItems(env, subscription.id, subscription.paidPlan, now);
    return;
  }
  // Any other active event: an extra-hours item an upgrade failed to move goes to the plan's price now.
  await reconcileExtraHoursPrice(env, userId, subscription, now);
}

/** Stripe refuses a threshold at Checkout on these subscriptions; it accepts one afterward. */
async function ensureThreshold(env: CloudEnv, subscription: SubscriptionFacts): Promise<void> {
  if (subscription.hasThreshold) return;
  await stripeRequest(env, "POST", `/subscriptions/${encodeURIComponent(subscription.id)}`, {
    "billing_thresholds[amount_gte]": EXTRA_THRESHOLD_CENTS,
    "billing_thresholds[reset_billing_cycle_anchor]": "false",
  });
}

async function onCheckoutCompleted(env: CloudEnv, session: StripeObject, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  const subscriptionId = idOf(session.subscription);
  const metadata = objectOf(session.metadata);
  const userId = textOf(session.client_reference_id) ?? textOf(metadata?.ade_user_id);
  if (session.mode !== "subscription" || !subscriptionId || !userId) return;
  await applyCheckout(env, userId, await readSubscription(env, subscriptionId), idOf(session.customer), now, waitUntil);
}

/**
 * A finished Checkout's subscription on its account: the webhook's `checkout.session.completed`, and the backstop
 * (`stripeBackstop.ts`) for one whose event never came. `subscription` is read just before, as both do.
 */
export async function applyCheckout(env: CloudEnv, userId: string, subscription: SubscriptionFacts, sessionCustomer: string | null, now: number, waitUntil: CloudWaitUntil, origin: CloudActionOrigin = "person"): Promise<void> {
  const subscriptionId = subscription.id;
  // A Checkout opened before the owner blocked the account, or before the account was deleted: the block or the
  // deletion had no subscription to cancel then, so this one is cancelled now (no proration) instead of joining it.
  const deleted = (await env.DB.prepare("select deleted_at from cloud_accounts where user_id = ?").bind(userId).first<{ deleted_at: number | null }>())?.deleted_at != null;
  if (deleted || await isCloudBlocked(env, userId)) {
    await stripeRequest(env, "DELETE", `/subscriptions/${encodeURIComponent(subscription.id)}`, { prorate: "false", invoice_now: "false" });
    logCloud(deleted ? "cloud.subscription_cancelled_for_deleted_account" : "cloud.subscription_cancelled_for_blocked_account", { userId, via: "checkout" });
    return;
  }
  if (subscription.status === "incomplete") {
    // Payment still pending: remember the subscription so its `active` event starts the plan.
    const pending = await loadAccount(env, userId, now);
    if (pending.plan !== "paid") {
      await applyAndAnnounce(env, pending, {
        stripeCustomerId: subscription.customer ?? sessionCustomer,
        stripeSubscriptionId: subscription.id,
        stripeStatus: "incomplete",
        ...(subscription.paidPlan ? { paidPlan: subscription.paidPlan } : {}),
      }, now, waitUntil, { origin });
      // Never the old subscription here: this payment isn't confirmed yet. The plan's start cancels it (`cancelSubscriptionsBeside`).
    }
    return;
  }
  if (subscription.status !== "active" && subscription.status !== "trialing") return;
  const account = await loadAccount(env, userId, now);

  if (account.plan === "paid" && account.stripe_subscription_id && account.stripe_subscription_id !== subscription.id) {
    // Two Checkouts finished: keep the first plan and don't leave the person paying twice.
    await stripeRequest(env, "DELETE", `/subscriptions/${encodeURIComponent(subscription.id)}`);
    reportCloudFailure("cloud.duplicate_subscription_cancelled", { userId, subscriptionId });
    await sendCloudEmail(env, { owner: true, subject: "DAEX Cloud double purchase to refund", text: `Subscription ${subscription.id} duplicated an existing plan and was cancelled. Refund its first invoice.` });
    return;
  }
  if (account.stripe_subscription_id !== subscription.id || account.plan !== "paid") {
    await applyAndAnnounce(env, account, {
      plan: "paid",
      ...(subscription.paidPlan ? { paidPlan: subscription.paidPlan } : {}),
      ...periodChange(subscription),
      stripeCustomerId: subscription.customer ?? sessionCustomer,
      stripeSubscriptionId: subscription.id,
      stripeStatus: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    }, now, waitUntil, { origin });
    await cancelSubscriptionsBeside(env, account, subscription.id, now);
  }
  await ensureThreshold(env, subscription);
}

/** How long a failed cancel of a subscription left beside a new plan is tried again, from its first failure. */
export const LEFT_SUBSCRIPTION_RETRY_MS = 3 * 24 * 60 * 60_000;

/** Statuses of a subscription that can still bill (an unpaid one may be collected later). */
const BILLING_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

/**
 * A plan has just started on `keptId` (`applyCheckout`, or `syncSubscription` for a pending Checkout now paid): the
 * account's other subscriptions that would bill the person twice are cancelled now. The one it recorded before, when
 * it is its own (`isOwnRecorded`) and still live, whatever its period; and every other live plan subscription its
 * customer holds for this account whose period isn't paid (its renewal unpaid, or past due). One whose period is paid
 * is left to the duplicate rule (`applyCheckout`, the backstop's Checkout look), which cancels it and tells the owner.
 * Never throws: the plan that started stays.
 */
async function cancelSubscriptionsBeside(env: CloudEnv, account: Pick<AccountRow, "user_id" | "stripe_customer_id" | "stripe_subscription_id">, keptId: string, now: number): Promise<void> {
  const replaced = account.stripe_subscription_id && account.stripe_subscription_id !== keptId ? account.stripe_subscription_id : null;
  if (replaced) await cancelLeftSubscription(env, account, replaced, now, true);
  let others: StripeObject[];
  try {
    others = await customerSubscriptions(env, account.stripe_customer_id);
  } catch (error) {
    reportCloudFailure("cloud.left_subscriptions_unread", { userId: account.user_id, message: error instanceof Error ? error.message : "unknown" });
    return;
  }
  for (const item of others) {
    const id = textOf(item.id);
    if (!id || id === keptId || id === replaced || !BILLING_STATUSES.has(textOf(item.status) ?? "")) continue;
    const facts = subscriptionFactsOf(env, id, item);
    if (facts.userId === account.user_id && facts.paidPlan != null) await cancelLeftSubscription(env, account, id, now, false);
  }
}

/**
 * Cancels `id`, a subscription of the account left live beside the plan it runs now (`cancelSubscriptionsBeside`; the
 * backstop's Checkout look after a failure), when it is the account's own (`isOwnRecorded`) and still live; with
 * `paidToo` false, only when its latest invoice isn't paid. No proration and no final invoice. Its latest invoice
 * paid, or open (a payment may still be on its way): the owner is told to check it. A failed read or cancel tells the
 * owner once and keeps the account's Checkout watched (`stripeBackstop.ts`) for `LEFT_SUBSCRIPTION_RETRY_MS` from
 * the first failure, never longer. Answers that first failure's time when it failed, else null. Never throws.
 */
export async function cancelLeftSubscription(env: CloudEnv, account: Pick<AccountRow, "user_id" | "stripe_customer_id">, id: string, now: number, paidToo: boolean): Promise<number | null> {
  try {
    const item = await subscriptionOrNull(env, id, true);
    if (!item || ENDED_SUBSCRIPTION.has(textOf(item.status) ?? "")) return null;
    if (!isOwnRecorded(subscriptionFactsOf(env, id, item), account)) {
      reportCloudFailure("cloud.subscription_left_on_customer", { userId: account.user_id, reason: "replaced", subscriptionIds: id });
      return null;
    }
    const invoice = textOf(objectOf(item.latest_invoice)?.status);
    if (!paidToo && invoice === "paid") return null;
    try {
      await stripeRequest(env, "DELETE", `/subscriptions/${encodeURIComponent(id)}`, { prorate: "false", invoice_now: "false" });
    } catch (error) {
      if (!(error instanceof StripeRequestError && error.status === 404)) throw error;
    }
    // Kept once (a row that sends nothing): a payment that lands on it later is a refund to check (`syncSubscription`).
    await env.DB.prepare("insert into cloud_owner_alerts (alert_key, kind, user_id, created_at) values (?, 'left_subscription_cancelled', null, ?) on conflict (alert_key) do nothing")
      .bind(await leftCancelKey(id), now).run().catch((recordError: unknown) => {
        reportCloudFailure("cloud.replaced_subscription_record_failed", { userId: account.user_id, message: recordError instanceof Error ? recordError.message : "unknown" });
      });
    reportCloudFailure("cloud.replaced_subscription_cancelled", { userId: account.user_id, subscriptionId: id, invoice: invoice ?? "none" });
    if (invoice === "paid") {
      await sendCloudEmail(env, { owner: true, subject: "DAEX Cloud double purchase to refund", text: `Subscription ${id} was left beside a new plan subscription and was cancelled. Its last invoice was paid: check whether that period was used before you refund it.` });
    } else if (invoice === "open") {
      await sendCloudEmail(env, { owner: true, subject: "DAEX Cloud cancelled subscription may still be charged", text: `Subscription ${id} was left beside a new plan subscription and was cancelled while its last invoice was open: a payment may still be on its way. Check it, and refund it if it was charged.` });
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    reportCloudFailure("cloud.replaced_subscription_cancel_failed", { userId: account.user_id, subscriptionId: id, message });
    const hash = (await sha256Hex(id)).slice(0, 32);
    let firstFailedAt = now;
    try {
      // The first failure's time, kept once (a row that sends nothing), so the retries end three days after it.
      await env.DB.prepare("insert into cloud_owner_alerts (alert_key, kind, user_id, created_at) values (?, 'left_subscription_first_failure', null, ?) on conflict (alert_key) do nothing")
        .bind(`left_subscription_first_failure:${hash}`, now).run();
      firstFailedAt = (await env.DB.prepare("select created_at from cloud_owner_alerts where alert_key = ?").bind(`left_subscription_first_failure:${hash}`).first<{ created_at: number }>())?.created_at ?? now;
      // Watched as a Checkout from that first failure (a later Checkout keeps its own time): the backstop's looks cancel it.
      if (now - firstFailedAt < LEFT_SUBSCRIPTION_RETRY_MS) {
        await env.DB.prepare(`
          insert into cloud_stripe_backstop (user_id, checkout_at, failures)
          select ?, ?, 0 where exists (select 1 from cloud_accounts where user_id = ? and deleted_at is null)
          on conflict (user_id) do update set checkout_at = max(coalesce(cloud_stripe_backstop.checkout_at, 0), excluded.checkout_at)
        `).bind(account.user_id, firstFailedAt, account.user_id).run();
      }
    } catch (watchError) {
      reportCloudFailure("cloud.replaced_subscription_watch_failed", { userId: account.user_id, message: watchError instanceof Error ? watchError.message : "unknown" });
    }
    await sendOwnerAlert(env, {
      key: `replaced_subscription_left:${hash}`,
      kind: "replaced_subscription_left",
      userId: null,
      subject: "DAEX Cloud old subscription left live beside a new plan",
      reason: `Account ${account.user_id} started a plan on a new subscription, and cancelling its old one failed (${message}). DAEX tries again with the Stripe backstop's looks for three days. If it is still live after that, cancel it.`,
      counts: { "Stripe customer": account.stripe_customer_id ?? "none", "Old subscription": id },
    }, now);
    return firstFailedAt;
  }
}

const leftCancelKey = async (subscriptionId: string): Promise<string> => `left_subscription_cancelled:${(await sha256Hex(subscriptionId)).slice(0, 32)}`;

/** Whether DAEX cancelled this subscription as one left beside a new plan (`cancelLeftSubscription`). */
async function cancelledAsLeft(env: CloudEnv, subscriptionId: string): Promise<boolean> {
  return (await env.DB.prepare("select 1 as one from cloud_owner_alerts where alert_key = ?").bind(await leftCancelKey(subscriptionId)).first<{ one: number }>()) != null;
}

/** A paid invoice on a subscription DAEX cancelled as left beside a new plan: one owner alert per invoice, to check and refund. */
async function alertPaidOnCancelled(env: CloudEnv, account: Pick<AccountRow, "user_id" | "stripe_customer_id">, subscriptionId: string, invoice: StripeObject, now: number): Promise<void> {
  const invoiceId = textOf(invoice.id) ?? `${subscriptionId}:${String(invoice.period_end ?? "")}`;
  reportCloudFailure("cloud.paid_on_cancelled_subscription", { userId: account.user_id, subscriptionId });
  await sendOwnerAlert(env, {
    key: `paid_on_cancelled:${(await sha256Hex(invoiceId)).slice(0, 32)}`,
    kind: "paid_on_cancelled",
    userId: null,
    subject: "DAEX Cloud payment on a cancelled subscription to refund",
    reason: `Account ${account.user_id} was charged on subscription ${subscriptionId} after DAEX cancelled it (a payment that was already on its way). Check whether that period was used before you refund it.`,
    counts: { "Stripe customer": account.stripe_customer_id ?? "none", Invoice: invoiceId },
  }, now);
}

const invoiceSubscriptionId = (invoice: StripeObject): string | null =>
  idOf(objectOf(objectOf(invoice.parent)?.subscription_details)?.subscription) ?? idOf(invoice.subscription);

async function applyStripeEvent(env: CloudEnv, type: string, object: StripeObject, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  if (type === "checkout.session.completed") {
    if (object.mode === "setup" && textOf(objectOf(object.metadata)?.ade_purpose) === FREE_UNLOCK_PURPOSE) return onFreeUnlockCompleted(env, object, now, waitUntil);
    return onCheckoutCompleted(env, object, now, waitUntil);
  }
  if (type === "customer.subscription.updated" || type === "customer.subscription.deleted") return syncSubscription(env, idOf(object.id), now, waitUntil);
  if (type === "invoice.paid") return syncSubscription(env, invoiceSubscriptionId(object), now, waitUntil, object);
  if (type === "invoice.payment_failed") return syncSubscription(env, invoiceSubscriptionId(object), now, waitUntil);
}

/** Takes this event for one delivery: a first delivery, or one whose earlier claim was lost mid-work. */
async function claimStripeEvent(env: CloudEnv, eventId: string, type: string, now: number): Promise<"claimed" | "duplicate" | "in_progress"> {
  const claim = await env.DB.prepare("insert or ignore into cloud_stripe_events (event_id, type, received_at) values (?, ?, ?)")
    .bind(eventId, type, now).run();
  if (claim.meta.changes !== 0) return "claimed";
  const earlier = await env.DB.prepare("select received_at, applied_at from cloud_stripe_events where event_id = ?")
    .bind(eventId).first<{ received_at: number; applied_at: number | null }>();
  if (earlier?.applied_at != null) return "duplicate";
  if (earlier && now - earlier.received_at < EVENT_CLAIM_STALE_MS) return "in_progress";
  const retaken = await env.DB.prepare("update cloud_stripe_events set received_at = ? where event_id = ? and received_at = ? and applied_at is null")
    .bind(now, eventId, earlier?.received_at ?? 0).run();
  return retaken.meta.changes === 1 ? "claimed" : "in_progress";
}

async function handleStripeWebhook(request: Request, env: CloudEnv, waitUntil: CloudWaitUntil): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) {
    logCloud("cloud.stripe_webhook_not_configured");
    return json({ error: "not configured" }, 503);
  }
  const now = Date.now();
  const read = await readBoundedBody(request, MAX_WEBHOOK_BODY_BYTES);
  if (!read.ok) {
    logCloud("cloud.stripe_webhook_too_large");
    return json({ error: "payload too large" }, 413);
  }
  const rawBody = read.text;
  if (!await verifyStripeSignature(rawBody, request.headers.get("stripe-signature"), secret, now)) {
    return json({ error: "invalid signature" }, 400);
  }
  let event: StripeObject;
  try {
    event = JSON.parse(rawBody) as StripeObject;
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  const eventId = textOf(event.id);
  const type = textOf(event.type);
  const object = objectOf(objectOf(event.data)?.object);
  if (!eventId || !type || !object) return json({ error: "invalid event" }, 400);
  // Production takes live events only: a test-mode event (a test key's webhook pointed here by mistake) is dropped. Other environments keep them.
  if (event.livemode === false && isProduction(env)) {
    logCloud("cloud.stripe_test_event_dropped", { type });
    return json({ received: true, ignored: "test_mode" });
  }

  const claim = await claimStripeEvent(env, eventId, type, now);
  if (claim === "duplicate") return json({ received: true, duplicate: true });
  // Not done, so Stripe asks again later.
  if (claim === "in_progress") return json({ error: "in progress" }, 409);
  try {
    await applyStripeEvent(env, type, object, now, waitUntil);
    await env.DB.prepare("update cloud_stripe_events set applied_at = ? where event_id = ?").bind(Date.now(), eventId).run();
  } catch (error) {
    reportCloudFailure("cloud.stripe_webhook_failed", { type, eventId, status: error instanceof StripeRequestError ? error.status : null });
    // Give the claim back so Stripe's retry runs it again. If this fails too, the stale claim is retaken.
    await env.DB.prepare("delete from cloud_stripe_events where event_id = ?").bind(eventId).run().catch((deleteError: unknown) => {
      reportCloudFailure("cloud.stripe_claim_release_failed", { eventId, message: deleteError instanceof Error ? deleteError.message : "unknown" });
    });
    return json({ error: "try again" }, 500);
  }
  return json({ received: true });
}

/* ---- Public routes ---- */

function returnPage(url: URL, method: string): Response {
  if (method !== "GET") return json({ error: "method not allowed" }, 405);
  const html = cloudReturnPageHtml(url.searchParams.get("to") ?? "", url.searchParams.get("plan"));
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // Inline styles and inline SVG only: no script, no image, nothing from the network.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
    },
  });
}

/** Stripe's webhook and the page Stripe sends people back to: no bearer, so outside `/cloud`. */
export function isCloudBillingPublicRequest(url: URL): boolean {
  return url.pathname === WEBHOOK_PATH || url.pathname === RETURN_PATH;
}

export async function handleCloudBillingPublicRequest(request: Request, env: CloudEnv, waitUntil?: CloudWaitUntil): Promise<Response> {
  const url = new URL(request.url);
  return url.pathname === WEBHOOK_PATH ? handleStripeWebhook(request, env, waitUntil) : returnPage(url, request.method);
}

/* ---- Extra hours to the meter ---- */

/** Stripe refused a report because this identifier was already counted. */
export const isDuplicateReport = (error: unknown): boolean =>
  error instanceof StripeRequestError && error.status === 400 && /identifier/i.test(error.stripeMessage) && /(already|duplicate|exists)/i.test(error.stripeMessage);

/**
 * Each whole extra hour (a Medium-hour since Pricing v2) is one report whose identifier is its place in
 * the period, so a retry after a crash can never count an hour twice. The part
 * of an hour left over waits for the next tick. A tick with no account on
 * extra hours is one indexed read.
 */
export async function reportExtraHours(env: CloudEnv, now = Date.now()): Promise<void> {
  const eventName = env.STRIPE_METER_EVENT?.trim();
  if (!eventName || !env.STRIPE_SECRET_KEY?.trim()) return;
  const rows = await env.DB.prepare(`
    select * from cloud_accounts
    where (extra_enabled = 1 or extra_owed_milli > 0) and plan = 'paid' and coalesce(stripe_status, '') <> 'past_due'
  `).all<AccountRow>();
  // Filtered here, not in the query: a `stripe_customer_id` term makes SQLite pick that index and read every customer each minute.
  const accounts = (rows.results ?? []).filter((account) => account.stripe_customer_id && account.stripe_subscription_id);
  if (accounts.length === 0) return;

  const awake = await env.DB.prepare(`select ${COMPUTER_ROW} from cloud_computers where deleted_at is null and awake_since is not null and user_id in (select value from json_each(?))`)
    .bind(JSON.stringify(accounts.map((account) => account.user_id))).all<ComputerRow>();
  const awakeByUser = groupByUser(awake.results ?? []);

  for (const account of accounts) {
    const live = liveUsedMilli(account, awakeByUser.get(account.user_id) ?? [], now);
    // With the switch off, only what was used before it went off is billed.
    // Earned hours come before extra hours: only what they don't cover is billed.
    const billable = account.extra_enabled === 1 ? extraUsedMilli(account, live) : account.extra_owed_milli;
    const owedHours = Math.floor((billable - account.extra_reported_milli) / MILLI_PER_HOUR);
    let reported = account.extra_reported_milli;
    for (let sent = 0; sent < Math.min(owedHours, MAX_REPORTS_PER_ACCOUNT_TICK); sent += 1) {
      const place = Math.floor(reported / MILLI_PER_HOUR) + 1;
      try {
        await stripeRequest(env, "POST", "/billing/meter_events", {
          event_name: eventName,
          identifier: `ade-extra:${account.stripe_subscription_id}:${account.period_start}:${place}`,
          "payload[stripe_customer_id]": account.stripe_customer_id as string,
          "payload[value]": "1",
        });
      } catch (error) {
        if (!isDuplicateReport(error)) {
          reportCloudFailure("cloud.meter_report_failed", { userId: account.user_id, status: error instanceof StripeRequestError ? error.status : null });
          break;
        }
      }
      // Compare first: a renewal may have reset this count while the report was out.
      const next = reported + MILLI_PER_HOUR;
      const saved = await env.DB.prepare("update cloud_accounts set extra_reported_milli = ?, updated_at = ? where user_id = ? and extra_reported_milli = ?")
        .bind(next, now, account.user_id, reported).run();
      if (saved.meta.changes !== 1) break;
      reported = next;
    }
    // Under a whole hour left: nothing more to report, and the row stops being read each tick.
    if (account.extra_enabled !== 1 && account.extra_owed_milli > 0 && account.extra_owed_milli - reported < MILLI_PER_HOUR) {
      await env.DB.prepare("update cloud_accounts set extra_owed_milli = 0, updated_at = ? where user_id = ? and extra_enabled = 0 and extra_owed_milli = ?")
        .bind(now, account.user_id, account.extra_owed_milli).run();
    }
  }
}
