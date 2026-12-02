/**
 * The lifecycle email engine: what every campaign in `campaigns.ts` shares.
 *
 * For each account a campaign names (the cron's eligibility query, or the
 * owner's list), at send time and in this order:
 *
 * 1. Suppression: a deleted account (`account_erasures`, or Clerk's 404) gets
 *    nothing and no row; an account that stopped all tips (`email_opt_outs`)
 *    or this category (`email_category_opt_outs`), an internal account (Clerk
 *    `ade_internal`, which DAEX's App Review demo account must carry: the
 *    server cannot see `review_context`) or one with no address is logged as
 *    skipped. A settled row for this occurrence means already done.
 * 2. The campaign's own re-check and copy (`prepare`).
 * 3. The holdout: a fixed ~10% of accounts per campaign (a hash of campaign and
 *    account) get no email and a `held_out` row, so PostHog can compare who
 *    came back (`ade_lifecycle_email_sent`, `variant` sent or held_out).
 * 4. The claim, which is also the frequency cap: one statement inserts the
 *    row only while the account had no lifecycle or welcome email in 3 days
 *    and fewer than 2 in 7 days, so two campaigns or two ticks never both send.
 * 5. Resend, with the campaign's idempotency key, the category's unsubscribe
 *    link and the one-click `List-Unsubscribe` headers; then the row is `sent`.
 *
 * Every campaign is off until the owner turns it on (`lifecycle_email_switches`,
 * `POST /cloud/owner/lifecycle`); `LIFECYCLE_EMAILS=0` (a Worker var) stops
 * every send. The cron (minute 7 of every ten) runs the enabled `cron`
 * campaigns; `owner_list` campaigns (the win-back) run only from the owner's
 * route, as a dry run unless the request says `confirm: true`.
 *
 * Log lines name the campaign and the outcome, never the address, the name or
 * the account id.
 */

import { sendAnalyticsEvent } from "../cloud/analytics";
import { lookupClerkUser, REQUEST_TIMEOUT_MS, RESEND_URL } from "../cloud/email";
import { logCloud, reportCloudFailure, warnCloud } from "../cloud/store";
import { constantTimeEqual } from "../githubApp/seal";
import { accountDistinctId, sha256Hex, uuidFromSeed } from "../sinkUtils";
import { publicOrigin, retryableResendStatus, unsubscribeUrl, type WelcomeEmailEnv } from "../welcomeEmail";
import {
  campaignUrl,
  CLAIM_TIMEOUT_MS,
  LIFECYCLE_CAMPAIGN_IDS,
  LIFECYCLE_CAMPAIGNS,
  lifecycleCampaignOf,
  retryAfterOf,
  type LifecycleCampaign,
  type LifecycleCandidate,
} from "./campaigns";
import { renderLifecycleEmail } from "./render";
import { EMAIL_CAP_LONG_MAX, EMAIL_CAP_LONG_MS, EMAIL_CAP_SHORT_MS } from "./categories";

export type LifecycleEmailEnv = WelcomeEmailEnv & {
  /** `0` stops every lifecycle send (the owner's switches stay as they are). */
  LIFECYCLE_EMAILS?: string;
  CLOUD_OWNER_TOKEN?: string;
};

/** The share of each campaign's eligible accounts held out. */
export const HOLDOUT_SHARE = 0.1;
const CAP_SHORT_MS = EMAIL_CAP_SHORT_MS;
const CAP_LONG_MS = EMAIL_CAP_LONG_MS;
const CAP_LONG_MAX = EMAIL_CAP_LONG_MAX;
const RUN_MINUTE = 7;
const CRON_BATCH = 20;
const CRON_TICK_MAX = 40;
const OWNER_MAX_USERS = 50;
export const OWNER_LIFECYCLE_PATH = "/cloud/owner/lifecycle";

export type RecipientResult = {
  userId: string;
  result: "sent" | "held_out" | "would_send" | "would_hold_out" | "skipped" | "failed" | "retry_later";
  reason?: string;
};

type Sender = { resendKey: string; origin: string };

/** The sender, or why no lifecycle email can go out (the same keys as the welcome email, its own off switch). */
function readSender(env: LifecycleEmailEnv): { kind: "ready"; sender: Sender } | { kind: "blocked"; reason: string } {
  if (env.LIFECYCLE_EMAILS?.trim() === "0") return { kind: "blocked", reason: "turned_off" };
  const resendKey = env.RESEND_API_KEY?.trim();
  if (!resendKey) return { kind: "blocked", reason: "no_resend_key" };
  if (!env.CLERK_SECRET_KEY?.trim()) return { kind: "blocked", reason: "no_clerk_key" };
  // Without it the unsubscribe link would be keyed with the public development constant.
  if (!env.CLOUD_CHAT_MASTER_KEY?.trim()) return { kind: "blocked", reason: "no_signing_key" };
  const origin = publicOrigin(env);
  if (!origin) return { kind: "blocked", reason: "no_public_origin" };
  return { kind: "ready", sender: { resendKey, origin } };
}

/** Whether this account is in the campaign's holdout: fixed per campaign and account. */
export async function isHeldOut(campaignId: string, userId: string): Promise<boolean> {
  const hex = await sha256Hex(`ade-lifecycle-holdout-v1:${campaignId}:${userId}`);
  return parseInt(hex.slice(0, 8), 16) / 0x1_0000_0000 < HOLDOUT_SHARE;
}

async function readSwitches(db: D1Database): Promise<Set<string>> {
  const { results } = await db.prepare("select campaign_id from lifecycle_email_switches where enabled = 1").all<{ campaign_id: string }>();
  return new Set(results.map((row) => row.campaign_id));
}

/** SQL over the existing row in an upsert: a row a new try may take over (the cron's `openRowSql`, same rule). Binds ?8 and ?9. */
// A cap wait is not a send attempt: only failed sends count toward the 3 tries.
const OPEN_ROW_UPDATE = `((lifecycle_email_log.outcome = 'failed' and lifecycle_email_log.attempts < 3) or lifecycle_email_log.outcome = 'skipped_cap') and lifecycle_email_log.claimed_at < ?8
  or (lifecycle_email_log.outcome = 'sending' and lifecycle_email_log.claimed_at < ?9)`;

/** SQL: emails (lifecycle claims and sends, the welcome email sent or being sent) to account ?1 since ?N, other than this campaign occurrence (?2, ?3). */
const sentSince = (param: string) => `(
  (select count(*) from lifecycle_email_log c where c.user_id = ?1 and c.outcome in ('sending', 'sent') and c.claimed_at > ${param}
    and not (c.campaign_id = ?2 and c.occurrence = ?3))
  + (select count(*) from welcome_emails w where w.user_id = ?1
    and ((w.outcome = 'sent' and w.finished_at > ${param}) or (w.finished_at is null and w.claimed_at > ${param}))))`;
const CAP_OK = `${sentSince("?6")} = 0 and ${sentSince("?7")} < ${CAP_LONG_MAX}`;

type Binds = [string, string, string, string, number, number, number, number, number];
const binds = (campaign: LifecycleCampaign, candidate: LifecycleCandidate, outcome: string, now: number): Binds => [
  candidate.userId, campaign.id, candidate.occurrence, outcome, now, now - CAP_SHORT_MS, now - CAP_LONG_MS, now - retryAfterOf(campaign), now - CLAIM_TIMEOUT_MS,
];

/**
 * The claim and the cap in one statement: the row is written (or a failed,
 * capped or dead try taken over) only while the cap allows. A held-out
 * account passes the same cap, so both groups are alike. Whether it wrote.
 */
async function claim(db: D1Database, campaign: LifecycleCampaign, candidate: LifecycleCandidate, outcome: "sending" | "held_out", now: number): Promise<boolean> {
  const result = await db.prepare(`
    insert into lifecycle_email_log (user_id, campaign_id, occurrence, outcome, claimed_at, attempts)
    select ?1, ?2, ?3, ?4, ?5, 1 where ${CAP_OK}
    on conflict(user_id, campaign_id, occurrence) do update set
      outcome = excluded.outcome, claimed_at = excluded.claimed_at, sent_at = null, attempts = lifecycle_email_log.attempts + 1
    where ${OPEN_ROW_UPDATE}
  `).bind(...binds(campaign, candidate, outcome, now)).run();
  return (result.meta?.changes ?? 0) === 1;
}

/** A skip that settles the occurrence (or, for `skipped_cap`, holds it for the campaign's retry wait). Never overwrites a settled row. */
async function recordSkip(db: D1Database, campaign: LifecycleCampaign, candidate: LifecycleCandidate, reason: string, now: number): Promise<void> {
  await db.prepare(`
    insert into lifecycle_email_log (user_id, campaign_id, occurrence, outcome, claimed_at, attempts)
    select ?1, ?2, ?3, ?4, ?5, case when ?4 = 'skipped_cap' then 0 else 1 end where ?6 = ?6 and ?7 = ?7
    on conflict(user_id, campaign_id, occurrence) do update set
      outcome = excluded.outcome, claimed_at = excluded.claimed_at,
      attempts = lifecycle_email_log.attempts + case when excluded.outcome = 'skipped_cap' then 0 else 1 end
    where ${OPEN_ROW_UPDATE}
  `).bind(...binds(campaign, candidate, `skipped_${reason}`, now)).run();
}

async function finishRow(db: D1Database, campaign: LifecycleCampaign, candidate: LifecycleCandidate, outcome: "sent" | "failed", now: number): Promise<void> {
  await db.prepare(`
    update lifecycle_email_log set outcome = ?, sent_at = ?
    where user_id = ? and campaign_id = ? and occurrence = ? and outcome = 'sending'
  `).bind(outcome, outcome === "sent" ? now : null, candidate.userId, campaign.id, candidate.occurrence).run();
}

/** The row's outcome when it settles this occurrence (anything but a try that may run again). */
async function settledOutcome(db: D1Database, campaign: LifecycleCampaign, candidate: LifecycleCandidate, now: number): Promise<string | null> {
  const row = await db.prepare(`
    select outcome, claimed_at, attempts from lifecycle_email_log where user_id = ? and campaign_id = ? and occurrence = ?
  `).bind(candidate.userId, campaign.id, candidate.occurrence).first<{ outcome: string; claimed_at: number; attempts: number }>();
  if (!row) return null;
  const retryable = (((row.outcome === "failed" && row.attempts < 3) || row.outcome === "skipped_cap") && row.claimed_at < now - retryAfterOf(campaign))
    || (row.outcome === "sending" && row.claimed_at < now - CLAIM_TIMEOUT_MS);
  return retryable ? null : row.outcome;
}

/** The dry run's read of the cap. */
async function capAllows(db: D1Database, campaign: LifecycleCampaign, candidate: LifecycleCandidate, now: number): Promise<boolean> {
  const row = await db.prepare(`select case when ${CAP_OK} then 1 else 0 end as ok where ?4 = ?4 and ?5 = ?5 and ?8 = ?8 and ?9 = ?9`)
    .bind(...binds(campaign, candidate, "sending", now)).first<{ ok: number }>();
  return row?.ok === 1;
}

/** `ade_lifecycle_email_sent` on the account's distinct id, for the sent and the held-out group. Best effort. */
async function captureOutcome(env: LifecycleEmailEnv, campaign: LifecycleCampaign, candidate: LifecycleCandidate, variant: "sent" | "held_out"): Promise<void> {
  try {
    await sendAnalyticsEvent(env, {
      event: "ade_lifecycle_email_sent",
      distinct_id: await accountDistinctId(candidate.userId),
      uuid: await uuidFromSeed(`ade-lifecycle-email-sent-v1:${campaign.id}:${candidate.userId}:${candidate.occurrence}:${variant}`),
      timestamp: new Date().toISOString(),
      properties: {
        campaign_id: campaign.id,
        category: campaign.category,
        variant,
        client: "account",
        interactive: false,
        $process_person_profile: false,
        $geoip_disable: true,
      },
    });
  } catch {
    warnCloud("lifecycle_email.capture_failed", { campaign: campaign.id, variant });
  }
}

/**
 * One account through every guard, then the email (or, in a dry run, what
 * would happen: no write, no email, no event). `sender` is null in a dry run
 * whose Worker can't send yet.
 */
export async function processRecipient(
  env: LifecycleEmailEnv,
  db: D1Database,
  campaign: LifecycleCampaign,
  candidate: LifecycleCandidate,
  options: { dryRun: boolean; sender: Sender | null; now: number },
): Promise<RecipientResult> {
  const { dryRun, now } = options;
  const userId = candidate.userId;
  const skip = async (reason: string, write = true): Promise<RecipientResult> => {
    if (write && !dryRun) await recordSkip(db, campaign, candidate, reason, now);
    return { userId, result: "skipped", reason };
  };

  // Deleted in the last day (Clerk may still answer for a moment): no row is ever written back.
  const erased = await db.prepare("select 1 as found from account_erasures where user_id = ?").bind(userId).first<{ found: number }>();
  if (erased) return skip("deleted", false);
  const settled = await settledOutcome(db, campaign, candidate, now);
  if (settled) return { userId, result: "skipped", reason: `already_${settled}` };
  const optOut = await db.prepare(`
    select (select 1 from email_opt_outs where user_id = ?) as all_tips,
      (select 1 from email_category_opt_outs where user_id = ? and category = ?) as category
  `).bind(userId, userId, campaign.category).first<{ all_tips: number | null; category: number | null }>();
  if (optOut?.all_tips) return skip("opted_out");
  if (optOut?.category) return skip("category_opted_out");

  let lookup: Awaited<ReturnType<typeof lookupClerkUser>>;
  try {
    lookup = await lookupClerkUser(env, userId);
  } catch {
    return { userId, result: "retry_later", reason: "clerk_unreachable" };
  }
  // Only Clerk's 404 means the account is gone.
  if (lookup.kind === "missing") return skip("deleted", false);
  if (lookup.kind !== "found") return { userId, result: "retry_later", reason: `clerk_${lookup.kind}` };
  const { user } = lookup;
  if (user.internal) return skip("internal");
  if (!user.email) return skip("no_address");

  const prepared = await campaign.prepare({ db, userId, occurrence: candidate.occurrence, firstName: user.firstName?.trim() || null, now });
  if (prepared.kind === "skip") return skip(prepared.reason);
  const heldOut = await isHeldOut(campaign.id, userId);

  if (dryRun) {
    if (!(await capAllows(db, campaign, candidate, now))) return { userId, result: "skipped", reason: "frequency_cap" };
    return { userId, result: heldOut ? "would_hold_out" : "would_send" };
  }
  const sender = options.sender;
  if (!sender) return { userId, result: "retry_later", reason: "sender_not_ready" };

  if (!(await claim(db, campaign, candidate, heldOut ? "held_out" : "sending", now))) {
    const raced = await settledOutcome(db, campaign, candidate, now);
    if (raced) return { userId, result: "skipped", reason: `already_${raced}` };
    await recordSkip(db, campaign, candidate, "cap", now);
    return { userId, result: "skipped", reason: "frequency_cap" };
  }
  if (heldOut) {
    logCloud("lifecycle_email.held_out", { campaign: campaign.id });
    await captureOutcome(env, campaign, candidate, "held_out");
    return { userId, result: "held_out" };
  }

  const unsubscribe = await unsubscribeUrl(env, sender.origin, userId, campaign.category);
  const email = renderLifecycleEmail({
    ...prepared.content,
    unsubscribeUrl: unsubscribe,
    homeUrl: campaignUrl("https://ade-app.dev/", campaign.utmCampaign),
  });
  const failed = async (code: string): Promise<RecipientResult> => {
    reportCloudFailure("lifecycle_email.failed", { campaign: campaign.id, code }, "lifecycle_email");
    await finishRow(db, campaign, candidate, "failed", Date.now());
    return { userId, result: "failed", reason: code };
  };
  let response: Response;
  try {
    response = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sender.resendKey}`,
        "content-type": "application/json",
        "idempotency-key": await campaign.idempotencyKey(userId, candidate.occurrence),
      },
      body: JSON.stringify({
        from: campaign.from,
        to: [user.email],
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: {
          "List-Unsubscribe": `<${unsubscribe}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        tags: [{ name: "kind", value: campaign.id }, { name: "category", value: campaign.category }],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return failed("resend_unreachable");
  }
  // 409: an earlier try under the same idempotency key reached Resend; that email is the one that went.
  if (!response.ok && response.status !== 409) {
    warnCloud("lifecycle_email.refused", { campaign: campaign.id, status: response.status, retryable: retryableResendStatus(response.status) });
    return failed(`resend_${response.status}`);
  }
  await finishRow(db, campaign, candidate, "sent", Date.now());
  logCloud("lifecycle_email.sent", { campaign: campaign.id });
  await captureOutcome(env, campaign, candidate, "sent");
  return { userId, result: "sent" };
}

/**
 * The cron's step: minute 7 of every ten. One read of the switches; nothing
 * more while no `cron` campaign is on or due this hour.
 */
export async function runLifecycleEmails(env: LifecycleEmailEnv, scheduledMs: number): Promise<void> {
  if (!env.DB) return;
  if (new Date(scheduledMs).getUTCMinutes() % 10 !== RUN_MINUTE) return;
  const enabled = await readSwitches(env.DB);
  const due = LIFECYCLE_CAMPAIGN_IDS.map((id) => LIFECYCLE_CAMPAIGNS[id])
    .filter((campaign) => campaign.trigger === "cron" && enabled.has(campaign.id) && campaign.candidates && campaign.runsAt?.(scheduledMs));
  if (!due.length) return;
  const settings = readSender(env);
  if (settings.kind === "blocked") {
    warnCloud("lifecycle_email.waiting", { reason: settings.reason, campaigns: due.length });
    return;
  }
  let budget = CRON_TICK_MAX;
  for (const campaign of due) {
    if (budget <= 0) break;
    const now = Date.now();
    const candidates = await campaign.candidates!(env.DB, now, Math.min(CRON_BATCH, budget));
    for (const candidate of candidates) {
      budget -= 1;
      await processRecipient(env, env.DB, campaign, candidate, { dryRun: false, sender: settings.sender, now: Date.now() });
    }
  }
}

// ---------------------------------------------------------------------------
// The owner's route

export const isOwnerLifecycleRequest = (url: URL): boolean => url.pathname.replace(/\/+$/, "") === OWNER_LIFECYCLE_PATH;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const refuse = (code: string, message: string, status: number): Response => json({ ok: false, error: { code, message } }, status);

/** The bearer against `CLOUD_OWNER_TOKEN`, hashed first so the compare leaks no length (`cloud/safety.ts`'s rule). */
async function ownerTokenMatches(env: LifecycleEmailEnv, request: Request): Promise<boolean | null> {
  const expected = env.CLOUD_OWNER_TOKEN?.trim();
  if (!expected) return null;
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given) return false;
  const [left, right] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  return constantTimeEqual(left, right);
}

const USER_ID = /^user_[A-Za-z0-9]{1,64}$/;

async function ownerLog(db: D1Database, action: string, detail: unknown): Promise<void> {
  await db.prepare("insert into cloud_owner_log (at, action, user_id, detail) values (?, ?, null, ?)")
    .bind(Date.now(), action, JSON.stringify(detail)).run();
}

/**
 * `POST /cloud/owner/lifecycle`, owner token only (`scripts/cloud-owner.mjs`):
 * - `{ action: "status" }`: every campaign, on or off, and its rows by outcome.
 * - `{ action: "set", campaign, enabled }`: turns a campaign on or off.
 * - `{ action: "send", campaign, userIds, confirm? }`: an `owner_list`
 *   campaign for up to 50 accounts. A dry run unless `confirm` is `true`: it
 *   reads, writes nothing and answers what each account would get. A real
 *   send needs the campaign on.
 */
export async function handleOwnerLifecycleRequest(request: Request, env: LifecycleEmailEnv): Promise<Response> {
  if (request.method !== "POST") return refuse("not_found", "No such route.", 404);
  const allowed = await ownerTokenMatches(env, request);
  if (allowed == null) return refuse("unavailable", "The owner routes aren't set up.", 503);
  if (!allowed) {
    logCloud("lifecycle_email.owner_route_refused");
    return refuse("unauthorized", "That owner token isn't valid.", 401);
  }
  if (!env.DB) return refuse("unavailable", "The database isn't set up.", 503);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return refuse("bad_request", "That request could not be read.", 400);
  const db = env.DB;

  if (body.action === "status") {
    const enabled = await readSwitches(db);
    const { results } = await db.prepare("select campaign_id, outcome, count(*) as rows from lifecycle_email_log group by campaign_id, outcome")
      .all<{ campaign_id: string; outcome: string; rows: number }>();
    const sender = readSender(env);
    return json({
      ok: true,
      sender: sender.kind === "ready" ? "ready" : sender.reason,
      campaigns: LIFECYCLE_CAMPAIGN_IDS.map((id) => ({
        id,
        category: LIFECYCLE_CAMPAIGNS[id].category,
        trigger: LIFECYCLE_CAMPAIGNS[id].trigger,
        enabled: enabled.has(id),
        rows: Object.fromEntries(results.filter((row) => row.campaign_id === id).map((row) => [row.outcome, row.rows])),
      })),
    });
  }

  const campaign = lifecycleCampaignOf(body.campaign);
  if (!campaign) return refuse("bad_request", `Name a campaign: ${LIFECYCLE_CAMPAIGN_IDS.join(", ")}.`, 400);

  if (body.action === "set") {
    if (typeof body.enabled !== "boolean") return refuse("bad_request", "enabled is true or false.", 400);
    await db.prepare(`
      insert into lifecycle_email_switches (campaign_id, enabled, updated_at) values (?, ?, ?)
      on conflict(campaign_id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at
    `).bind(campaign.id, body.enabled ? 1 : 0, Date.now()).run();
    await ownerLog(db, "lifecycle_switch", { campaign: campaign.id, enabled: body.enabled });
    return json({ ok: true, campaign: campaign.id, enabled: body.enabled });
  }

  if (body.action !== "send") return refuse("bad_request", "action is status, set or send.", 400);
  if (campaign.trigger !== "owner_list") return refuse("bad_request", "That campaign runs from the cron, not from a list.", 400);
  const ids = Array.isArray(body.userIds) ? [...new Set(body.userIds)] : [];
  if (!ids.length || ids.length > OWNER_MAX_USERS) return refuse("bad_request", `userIds is a list of 1 to ${OWNER_MAX_USERS} Clerk user ids.`, 400);
  if (!ids.every((id): id is string => typeof id === "string" && USER_ID.test(id))) return refuse("bad_request", "Every userId is a Clerk user id (user_...).", 400);
  const dryRun = body.confirm !== true;
  const enabled = (await readSwitches(db)).has(campaign.id);
  const settings = readSender(env);
  if (!dryRun) {
    if (!enabled) return refuse("campaign_off", `${campaign.id} is off. Turn it on first (lifecycle-set ${campaign.id} on).`, 409);
    if (settings.kind === "blocked") return refuse("unavailable", `No email can go out yet: ${settings.reason}.`, 503);
  }
  const sender = settings.kind === "ready" ? settings.sender : null;
  const recipients: RecipientResult[] = [];
  for (const userId of ids) {
    recipients.push(await processRecipient(env, db, campaign, { userId, occurrence: "" }, { dryRun, sender, now: Date.now() }));
  }
  const summary: Record<string, number> = {};
  for (const recipient of recipients) {
    const key = recipient.reason ? `${recipient.result}:${recipient.reason}` : recipient.result;
    summary[key] = (summary[key] ?? 0) + 1;
  }
  if (!dryRun) await ownerLog(db, "lifecycle_send", { campaign: campaign.id, summary });
  return json({ ok: true, campaign: campaign.id, dryRun, enabled, sender: settings.kind === "ready" ? "ready" : settings.reason, summary, recipients });
}
