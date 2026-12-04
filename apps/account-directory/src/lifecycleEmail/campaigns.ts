/**
 * The lifecycle email campaigns. Adding one is adding an entry here: its id,
 * category (what "Stop these" stops), how it starts (the owner's list, or the
 * minute cron with its own eligibility SQL), what it re-checks at send time
 * and its copy. The engine (`engine.ts`) does everything they share: the
 * on/off switch (every campaign starts off), suppression (deleted, internal,
 * opted out, the category opted out), the frequency cap, the holdout, the send
 * log, Resend and the PostHog event.
 *
 * Eligibility reads the account server's own tables, never PostHog: sign-ups
 * (`welcome_emails.signed_up_at`, one row per account since 2026-11-22),
 * computers (`machines`, whose `last_seen_at` moves with every 30 s heartbeat
 * while DAEX runs, so it says "DAEX was running", not "the person used it"),
 * DAEX Cloud computers and their metered days, saved chat copies of DAEX
 * Cloud chats (`cloud_chat_copies`) and the lane index (`account_lane_index`).
 * The one exception is `winback`'s recipient list, imported once from PostHog
 * by the owner (`scripts/cloud-owner.mjs lifecycle-send`).
 *
 * Not campaigns, on purpose:
 * - `idle_cloud_computer_cleanup_notice`: `cloud/idleCleanup.ts` already emails
 *   the warning, follow-up, held and deleted notices (`idle_*`). No duplicate.
 * - Per-event emails (an agent finished while away, a first chat failed): in-app
 *   and push notices cover them; the owner decided against email for them.
 */

import { SITE_URL } from "../cloud/email";
import { uuidFromSeed } from "../sinkUtils";
import type { LifecycleCategory } from "./categories";
import type { LifecycleEmailContent } from "./render";

export const LIFECYCLE_CAMPAIGN_IDS = ["winback", "no_computer_day3", "weekly_digest", "first_success_next_step", "winback_whats_new"] as const;
export type LifecycleCampaignId = (typeof LIFECYCLE_CAMPAIGN_IDS)[number];

const DAY_MS = 24 * 60 * 60_000;
const SUPPORT_FROM = "DAEX Support <support@ade-app.dev>";
const WEB_APP = "https://app.ade-app.dev/";

/** Links carry `utm_source=email&utm_medium=lifecycle&utm_campaign=<campaign>`. */
export function campaignUrl(base: string, utmCampaign: string): string {
  return `${base}${base.includes("?") ? "&" : "?"}utm_source=email&utm_medium=lifecycle&utm_campaign=${utmCampaign}`;
}

/** One account a cron campaign found eligible, and which occurrence it is. */
export type LifecycleCandidate = { userId: string; occurrence: string };

/** What a campaign's send-time step sees. */
export type LifecycleSendContext = {
  db: D1Database;
  userId: string;
  occurrence: string;
  /** Clerk's first name, cut to one word, or null. */
  firstName: string | null;
  now: number;
};

/** The campaign's own copy (the engine adds the footer's link and the logo's link). */
export type CampaignContent = Omit<LifecycleEmailContent, "unsubscribeUrl" | "homeUrl">;

export type PreparedSend = { kind: "send"; content: CampaignContent } | { kind: "skip"; reason: string };

export type LifecycleCampaign = {
  id: LifecycleCampaignId;
  category: LifecycleCategory;
  /** `owner_list`: only `POST /cloud/owner/lifecycle` with a list of accounts. `cron`: the minute cron finds them. */
  trigger: "owner_list" | "cron";
  utmCampaign: string;
  from: string;
  /** Resend's idempotency key for one account's occurrence. */
  idempotencyKey: (userId: string, occurrence: string) => Promise<string>;
  /** Cron campaigns: whether the tick at `scheduledMs` (UTC) runs this campaign. */
  runsAt?: (scheduledMs: number) => boolean;
  /** How long a failed or capped try waits before the next (default `RETRY_AFTER_MS`); shorter for a campaign whose window is shorter than a day. */
  retryAfterMs?: number;
  /** Cron campaigns: up to `limit` accounts due now that have no settled row for that occurrence (`openRowSql`). */
  candidates?: (db: D1Database, now: number, limit: number) => Promise<LifecycleCandidate[]>;
  /** At send time, after suppression: re-checks what the account server knows and builds the copy, or skips. */
  prepare: (context: LifecycleSendContext) => Promise<PreparedSend>;
};

/**
 * SQL: `alias.user_id` has no row of this campaign's occurrence that settles
 * it. A failed try or a cap skip a day old (the campaign's `retryAfterMs`)
 * may run again (up to 3 tries), and a claim 10 minutes old is a send that
 * died. Binds: campaign id, then `openRowBinds(now, retryAfterMs)`. The
 * engine's claim takes over exactly these rows.
 */
export function openRowSql(alias: string, occurrenceSql: string): string {
  return `not exists (select 1 from lifecycle_email_log l where l.user_id = ${alias}.user_id and l.campaign_id = ? and l.occurrence = ${occurrenceSql}
    and not ((((l.outcome = 'failed' and l.attempts < 3) or l.outcome = 'skipped_cap') and l.claimed_at < ?) or (l.outcome = 'sending' and l.claimed_at < ?)))`;
}
export const RETRY_AFTER_MS = DAY_MS;
export const CLAIM_TIMEOUT_MS = 10 * 60_000;
export const retryAfterOf = (campaign: Pick<LifecycleCampaign, "retryAfterMs">): number => campaign.retryAfterMs ?? RETRY_AFTER_MS;
export const openRowBinds = (now: number, retryAfterMs = RETRY_AFTER_MS): [number, number] => [now - retryAfterMs, now - CLAIM_TIMEOUT_MS];

const idempotencyFor = (prefix: string, campaign: LifecycleCampaignId) => async (userId: string, occurrence: string) =>
  `${prefix}/${await uuidFromSeed(`ade-lifecycle-email-v1:${campaign}:${userId}:${occurrence}`)}`;

const utcHour = (ms: number): number => new Date(ms).getUTCHours();
const dayLabel = (ms: number): string => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/**
 * The Free plan's cloud computer, said truthfully (Pricing v3, `plans.ts`,
 * `freePlanGithub.ts`): it runs on the plan's monthly credits, which need a
 * linked GitHub account at least 30 days old, or on ads where DAEX shows them.
 */
const FREE_PLAN_NOTE = "On the Free plan, a cloud computer runs on your free monthly credits (they need a linked GitHub account at least 30 days old), or with ads in the countries where DAEX shows them.";

// ---------------------------------------------------------------------------
// winback: one email, to the owner's list of accounts that went quiet.

/** Real use on DAEX Cloud since the list was made: a chat with activity or a new cloud computer in the last 16 days. */
async function usedDaexCloudRecently(db: D1Database, userId: string, now: number): Promise<boolean> {
  const since = now - 16 * DAY_MS;
  const row = await db.prepare(`
    select 1 as found from cloud_chat_copies where user_id = ? and last_activity_at >= ?
    union all select 1 from cloud_computers where user_id = ? and created_at >= ?
    limit 1
  `).bind(userId, since, userId, since).first<{ found: number }>();
  return Boolean(row);
}

const WINBACK_UTM = "winback_2026_12";

/**
 * What a Free account gets on DAEX Cloud, said truthfully (Pricing v3,
 * `plans.ts`): a Small Linux computer costs no credits while it shows
 * sponsored cards (`GRAVITY_COUNTRIES`: US, Canada, UK, Australia); the
 * DAEX Cloud iPhone (`CLOUD_PHONE_ACCESS` all) and the cloud Mac
 * (`mac_computers` all) run by the minute on the monthly credits. Free keeps
 * at most 2 cloud computers (`computerLimit`). Recheck this copy when any of
 * those change.
 */
const WINBACK_OFFER = [
  "Unlimited free time on Linux cloud computers, with sponsored cards.",
  "Free iPhone Simulator minutes every month on a DAEX Cloud iPhone.",
  "Cloud Macs with Xcode for Apple builds, by the minute on the same free credits.",
];
const WINBACK_OFFER_NOTE = "Free plan: up to 2 cloud computers. Free Linux time with sponsored cards is in the US, Canada, the UK and Australia; elsewhere it uses your monthly credits. Monthly credits need a linked GitHub account at least 30 days old, or a card saved with no charge.";

const winback: LifecycleCampaign = {
  id: "winback",
  category: "winback",
  trigger: "owner_list",
  utmCampaign: WINBACK_UTM,
  from: SUPPORT_FROM,
  // One per account, ever: `winback-2026-12/<uuid from the user id>`.
  idempotencyKey: async (userId) => `winback-2026-12/${await uuidFromSeed(`ade-winback-email-v1:${userId}`)}`,
  async prepare({ db, userId, firstName, now }) {
    if (await usedDaexCloudRecently(db, userId, now)) return { kind: "skip", reason: "active_recently" };
    return {
      kind: "send",
      content: {
        subject: "Your free cloud computer is ready",
        heading: firstName ? `${firstName}, your free cloud computer is ready` : "Your free cloud computer is ready",
        intro: "Start an agent and close your laptop.",
        paragraphs: [
          "Your DAEX account comes with DAEX Cloud. Start an agent on a cloud computer and it keeps working after you close your laptop. Check in from your phone or any browser to see what it did, answer its questions, or send the next task.",
          "What your free account includes:",
        ],
        bullets: WINBACK_OFFER,
        primary: { label: "Start an agent in your browser", url: campaignUrl(WEB_APP, WINBACK_UTM) },
        secondary: { label: "Open DAEX on your computer", url: campaignUrl(`${SITE_URL}/`, WINBACK_UTM) },
        note: WINBACK_OFFER_NOTE,
        footer: "You have a DAEX account and haven’t used DAEX in a few weeks. This is a one-time email.",
      },
    };
  },
};

// ---------------------------------------------------------------------------
// no_computer_day3: signed up 3 to 7 days ago, no computer of its own or on
// DAEX Cloud. The welcome email's `start` form went out on day 2, so the
// frequency cap (3 days) holds this one back until day 4 or later; the 7-day
// edge keeps a campaign turned on late from reaching old accounts.

const NO_COMPUTER_UTM = "no_computer_day3";

const noComputerDay3: LifecycleCampaign = {
  id: "no_computer_day3",
  category: "onboarding",
  trigger: "cron",
  utmCampaign: NO_COMPUTER_UTM,
  from: SUPPORT_FROM,
  idempotencyKey: idempotencyFor("lifecycle-no-computer-day3", "no_computer_day3"),
  runsAt: () => true,
  async candidates(db, now, limit) {
    const { results } = await db.prepare(`
      select w.user_id from welcome_emails w
      where w.signed_up_at <= ? and w.signed_up_at > ?
        and not exists (select 1 from machines m where m.user_id = w.user_id)
        and not exists (select 1 from forgotten_machines f where f.user_id = w.user_id)
        and not exists (select 1 from cloud_computers c where c.user_id = w.user_id)
        and ${openRowSql("w", "''")}
      order by w.signed_up_at limit ?
    `).bind(now - 3 * DAY_MS, now - 7 * DAY_MS, "no_computer_day3", ...openRowBinds(now), limit).all<{ user_id: string }>();
    return results.map((row) => ({ userId: row.user_id, occurrence: "" }));
  },
  async prepare({ db, userId, firstName }) {
    const row = await db.prepare(`
      select w.signed_up_at,
        exists (select 1 from machines where user_id = w.user_id)
          or exists (select 1 from forgotten_machines where user_id = w.user_id)
          or exists (select 1 from cloud_computers where user_id = w.user_id) as has_computer
      from welcome_emails w where w.user_id = ?
    `).bind(userId).first<{ signed_up_at: number; has_computer: number }>();
    if (!row) return { kind: "skip", reason: "no_signup_row" };
    if (row.has_computer) return { kind: "skip", reason: "has_computer" };
    return {
      kind: "send",
      content: {
        subject: "Start your free cloud computer",
        heading: firstName ? `${firstName}, start your free cloud computer` : "Start your free cloud computer",
        intro: "No install needed. Your agents run on DAEX Cloud.",
        paragraphs: [
          "You signed up for DAEX a few days ago and haven’t connected a computer yet. The quickest way in is a DAEX Cloud computer: open DAEX in your browser, pick a repo and an agent you use, and ask it something.",
          "It keeps working when you close the tab, and you can check in from your phone.",
        ],
        primary: { label: "Start your free cloud computer", url: campaignUrl(WEB_APP, NO_COMPUTER_UTM) },
        note: FREE_PLAN_NOTE,
        footer: `You signed up for DAEX on ${dayLabel(row.signed_up_at)}. This is a one-time email.`,
      },
    };
  },
};

// ---------------------------------------------------------------------------
// weekly_digest: Mondays (15:00 to 20:59 UTC, so every batch drains), the week
// before, for accounts that used DAEX Cloud that week: metered computer time
// or a chat with activity. A machine's heartbeat alone does not count (a
// background brain sends one). Gap: turns, agent work and pull requests made
// on a person's own computer never reach the account server (PostHog only),
// so the digest shows what the server has: DAEX Cloud hours, DAEX Cloud chats
// with activity, computers signed in that week, and lanes with a pull request.

const DIGEST_UTM = "weekly_digest";
/** A failed try runs again within the same Monday's window (a day later, the week has moved on). */
const DIGEST_RETRY_AFTER_MS = 60 * 60_000;

/** Monday 00:00 UTC of the week before `now`, and its ISO-week key (`2026-W48`). */
export function previousWeek(now: number): { startMs: number; endMs: number; key: string } {
  const today = new Date(now);
  const sinceMonday = (today.getUTCDay() + 6) % 7;
  const thisMonday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - sinceMonday);
  const startMs = thisMonday - 7 * DAY_MS;
  // ISO week number: the week's Thursday decides the year.
  const thursday = new Date(startMs + 3 * DAY_MS);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / (7 * DAY_MS)) + 1;
  return { startMs, endMs: thisMonday, key: `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}` };
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const weeklyDigest: LifecycleCampaign = {
  id: "weekly_digest",
  category: "activity",
  trigger: "cron",
  utmCampaign: DIGEST_UTM,
  from: SUPPORT_FROM,
  idempotencyKey: idempotencyFor("lifecycle-weekly-digest", "weekly_digest"),
  runsAt: (ms) => new Date(ms).getUTCDay() === 1 && utcHour(ms) >= 15 && utcHour(ms) <= 20,
  retryAfterMs: DIGEST_RETRY_AFTER_MS,
  async candidates(db, now, limit) {
    const week = previousWeek(now);
    const { results } = await db.prepare(`
      select a.user_id from (
        select user_id from cloud_computer_days where day >= ? and day < ? and metered_ms > 0
        union select user_id from cloud_chat_copies where last_activity_at >= ? and last_activity_at < ?
      ) a
      -- Usage kept after an account was deleted is re-keyed deleted:<hash>: never a recipient.
      where a.user_id not like 'deleted:%' and ${openRowSql("a", "?")}
      limit ?
    `).bind(utcDay(week.startMs), utcDay(week.endMs), week.startMs, week.endMs, "weekly_digest", week.key, ...openRowBinds(now, DIGEST_RETRY_AFTER_MS), limit)
      .all<{ user_id: string }>();
    return results.map((row) => ({ userId: row.user_id, occurrence: week.key }));
  },
  async prepare({ db, userId, now }) {
    const week = previousWeek(now);
    const row = await db.prepare(`
      select
        (select coalesce(sum(metered_ms), 0) from cloud_computer_days where user_id = ? and day >= ? and day < ?) as metered_ms,
        (select count(*) from cloud_chat_copies where user_id = ? and last_activity_at >= ? and last_activity_at < ?) as chats,
        (select count(*) from machines where user_id = ? and last_seen_at >= ?) as computers,
        (select count(*) from account_lane_index where user_id = ? and pr_number is not null) as pr_lanes
    `).bind(userId, utcDay(week.startMs), utcDay(week.endMs), userId, week.startMs, week.endMs, userId, week.startMs, userId)
      .first<{ metered_ms: number; chats: number; computers: number; pr_lanes: number }>();
    const hours = Math.round(((row?.metered_ms ?? 0) / 3_600_000) * 10) / 10;
    if (!row || (hours === 0 && row.chats === 0)) return { kind: "skip", reason: "no_activity" };
    const facts = [
      { label: "Hours on DAEX Cloud computers", value: hours.toLocaleString("en-US") },
      { label: "DAEX Cloud chats with activity", value: String(row.chats) },
      { label: "Your computers running DAEX", value: String(row.computers) },
      { label: "Lanes with a pull request", value: String(row.pr_lanes) },
    ].filter((fact) => fact.value !== "0");
    return {
      kind: "send",
      content: {
        subject: "Your week on DAEX Cloud",
        heading: "Your week in DAEX",
        intro: `From ${dayLabel(week.startMs)} to ${dayLabel(week.endMs - DAY_MS)}.`,
        paragraphs: ["Here is what ran on your account last week."],
        facts,
        primary: { label: "Open DAEX", url: campaignUrl(WEB_APP, DIGEST_UTM) },
        note: "Start the next task before you log off. Your DAEX Cloud computer keeps working while you’re away.",
        footer: "A weekly summary, sent only for weeks you use DAEX Cloud.",
      },
    };
  },
};

// ---------------------------------------------------------------------------
// first_success_next_step: once, for an account that signed up in the last 14
// days and has a DAEX Cloud chat with a reply in it. Gap: the server never
// learns that a turn finished. The nearest signal it has is a saved copy of a
// DAEX Cloud chat with at least two parts (`cloud_chat_copies.last_seq >= 2`:
// a message and something after it). Chats on a person's own computer never
// reach the server, so a desktop-only account is never found here; a
// brain-to-server "first turn finished" signal would close that.

const FIRST_SUCCESS_UTM = "first_success_next_step";

const firstSuccessNextStep: LifecycleCampaign = {
  id: "first_success_next_step",
  category: "onboarding",
  trigger: "cron",
  utmCampaign: FIRST_SUCCESS_UTM,
  from: SUPPORT_FROM,
  idempotencyKey: idempotencyFor("lifecycle-first-success", "first_success_next_step"),
  runsAt: () => true,
  async candidates(db, now, limit) {
    const { results } = await db.prepare(`
      select w.user_id from welcome_emails w
      where w.signed_up_at > ?
        and exists (select 1 from cloud_chat_copies c where c.user_id = w.user_id and c.last_seq >= 2)
        and ${openRowSql("w", "''")}
      order by w.signed_up_at limit ?
    `).bind(now - 14 * DAY_MS, "first_success_next_step", ...openRowBinds(now), limit).all<{ user_id: string }>();
    return results.map((row) => ({ userId: row.user_id, occurrence: "" }));
  },
  async prepare({ firstName }) {
    return {
      kind: "send",
      content: {
        subject: "Two things to try next in DAEX",
        heading: firstName ? `Nice first chat, ${firstName}` : "Nice first chat",
        intro: "Two ways to get more out of DAEX.",
        paragraphs: ["Your first agent chat on DAEX Cloud is done. Here is what to try next:"],
        bullets: [
          "Run two agents at once. Start each one in its own lane and they work side by side without touching each other’s files.",
          "Check in from your phone or any browser. Your DAEX Cloud chats keep running, so you can read the reply and send the next task from anywhere.",
        ],
        primary: { label: "Open DAEX", url: campaignUrl(WEB_APP, FIRST_SUCCESS_UTM) },
        footer: "You started your first DAEX Cloud chat recently. This is a one-time tip.",
      },
    };
  },
};

// ---------------------------------------------------------------------------
// winback_whats_new: the automatic win-back. An account whose last sign of
// DAEX (a computer's heartbeat or a DAEX Cloud chat's activity) is 14 to 16 or
// 30 to 32 days old gets one email per quiet stretch: the stretch is named by
// the day of that last sign, so the 30-day window only reaches an account
// the 14-day one missed (the campaign was off, or the cap held it). It lists
// what shipped since that day (`WHATS_NEW`); with nothing new it skips. Not
// within 30 days of the owner's `winback`. Gap: a heartbeat means DAEX was
// running, not that the person used it; PostHog's app use is the better
// signal and is not on the server. Runs once a day (16:00 to 18:59 UTC).

/**
 * What shipped, in words a returning person reads: the owner adds a line when
 * something worth coming back for ships. Only what is live for everyone.
 * `day` is the day it became live for everyone. The email keeps the first 4
 * lines in list order that are newer than the reader's last visit. So the
 * highlights come first (the cloud Mac and the DAEX Cloud iPhone, owner,
 * 2026-12-01), and the other lines follow, newest first. The two highlights
 * must stay true with `WINBACK_OFFER`.
 */
export const WHATS_NEW: ReadonlyArray<{ day: string; text: string }> = [
  { day: "2026-11-29", text: "Cloud Macs with Xcode for Apple builds, by the minute on your monthly credits." },
  { day: "2026-11-26", text: "A DAEX Cloud iPhone: run an iPhone Simulator in the cloud, by the minute on your monthly credits." },
  { day: "2026-11-30", text: "The cloud computer size you picked last is the default for the next one." },
  { day: "2026-11-29", text: "Rename a project, rename its folder or move it, from the project menu." },
  { day: "2026-11-29", text: "DAEX Free Models: models you can use at no cost on any plan in the United States and Canada, paid for by ads, once you turn them on." },
  { day: "2026-11-28", text: "When a provider ships a newer version of your model, the chat suggests it." },
  { day: "2026-11-28", text: "Agents close banners and popups before they take screenshots for proof." },
];

const WHATS_NEW_UTM = "winback_whats_new";

const winbackWhatsNew: LifecycleCampaign = {
  id: "winback_whats_new",
  category: "winback",
  trigger: "cron",
  utmCampaign: WHATS_NEW_UTM,
  from: SUPPORT_FROM,
  idempotencyKey: idempotencyFor("lifecycle-winback-whats-new", "winback_whats_new"),
  runsAt: (ms) => utcHour(ms) >= 16 && utcHour(ms) <= 18,
  async candidates(db, now, limit) {
    const { results } = await db.prepare(`
      select q.user_id, q.stretch from (
        select user_id, strftime('%Y-%m-%d', max(last_at) / 1000, 'unixepoch') as stretch, max(last_at) as last_at from (
          select user_id, max(last_seen_at) as last_at from machines group by user_id
          union all select user_id, max(last_activity_at) from cloud_chat_copies group by user_id
        ) group by user_id
      ) q
      where ((q.last_at between ? and ?) or (q.last_at between ? and ?))
        and not exists (select 1 from lifecycle_email_log r where r.user_id = q.user_id and r.campaign_id = 'winback' and r.outcome = 'sent' and r.sent_at > ?)
        and ${openRowSql("q", "q.stretch")}
      limit ?
    `).bind(now - 16 * DAY_MS, now - 14 * DAY_MS, now - 32 * DAY_MS, now - 30 * DAY_MS, now - 30 * DAY_MS, "winback_whats_new", ...openRowBinds(now), limit)
      .all<{ user_id: string; stretch: string }>();
    return results.map((row) => ({ userId: row.user_id, occurrence: row.stretch }));
  },
  async prepare({ firstName, occurrence }) {
    // `occurrence` is the day of the last sign of DAEX: list what shipped after it.
    const news = WHATS_NEW.filter((entry) => entry.day > occurrence).slice(0, 4).map((entry) => entry.text);
    if (!news.length) return { kind: "skip", reason: "no_news" };
    return {
      kind: "send",
      content: {
        subject: "What’s new in DAEX since your last visit",
        heading: firstName ? `${firstName}, here’s what’s new in DAEX` : "Here’s what’s new in DAEX",
        intro: "A few things changed since you last opened DAEX.",
        paragraphs: [],
        bullets: news,
        primary: { label: "Open DAEX", url: campaignUrl(WEB_APP, WHATS_NEW_UTM) },
        secondary: { label: "Open DAEX on your computer", url: campaignUrl(`${SITE_URL}/`, WHATS_NEW_UTM) },
        note: "Start an agent on DAEX Cloud and it keeps working after you close your laptop.",
        footer: "You have a DAEX account and haven’t used DAEX in a while. You get this at most once each time you’re away.",
      },
    };
  },
};

export const LIFECYCLE_CAMPAIGNS: Readonly<Record<LifecycleCampaignId, LifecycleCampaign>> = {
  winback,
  no_computer_day3: noComputerDay3,
  weekly_digest: weeklyDigest,
  first_success_next_step: firstSuccessNextStep,
  winback_whats_new: winbackWhatsNew,
};

export function lifecycleCampaignOf(value: unknown): LifecycleCampaign | null {
  return typeof value === "string" && (LIFECYCLE_CAMPAIGN_IDS as readonly string[]).includes(value)
    ? LIFECYCLE_CAMPAIGNS[value as LifecycleCampaignId]
    : null;
}
