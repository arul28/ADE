import * as Sentry from "@sentry/cloudflare";
import { phoneCreditMilliAtSql } from "./credits";
import type { CallerTokenEnv } from "../callerToken";
import { cloudflareTransientKindOfText } from "../cloudflareTransient";
import { CLOUD_BOT_QUEUE_ASKS_PER_ACCOUNT_DAY, CLOUD_EVENT_WAKE_FILTER_CHECKS_PER_ACCOUNT_DAY, CLOUD_INTEGRATION_REQUESTS_PER_MINUTE, CLOUD_LAUNCH_JOIN_TTL_MS, type CloudExtraDiskState, type CloudHoursState, type CloudInstance, type CloudPlanId } from "./contract";
import { readClerkUser, type CloudEmailEnv } from "./email";
import {
  CLOUD_PLANS,
  FREE_INCLUDED_MILLI,
  PAID_PLAN_RANK,
  computeCostMicrosFor,
  isPaidPlanId,
  usesHours,
  type CloudOffers,
  freePeriodFor,
  hoursMilliFor,
  isMeteredStatus,
  isRestingStatus,
  splitByUtcDay,
  utcDay,
  type CloudComputerType,
  type CloudPaidPlanId,
} from "./plans";
import { CloudProviderError, TRY_AGAIN_CODE, type CloudProvider } from "./provider";
import { keepLaneStatement, laneFactsOf } from "./lanesWithoutComputer";
import { machineCopiesGoneStatements } from "../accountProjects/store";

/**
 * The computers and accounts in D1, and the one place that moves hours. Live
 * hours are `used_milli` plus the open stretches in `cloud_computers`, so a
 * tick writes only when something changed.
 */

export type CloudEnv = CallerTokenEnv & CloudEmailEnv & {
  DB: D1Database;
  AGENT37_API_KEY?: string;
  /**
   * Which ADE Cloud server this Worker is: `production` or `development`
   * (unset reads as production). Two servers can share one provider key, so
   * every computer one makes carries this as `ade_env`, and each adopts by
   * request tag only its own (`isOwnEnvironment`).
   */
  CLOUD_ENVIRONMENT?: string;
  /** Secret. The provider's status webhook signing secret (`whsec_…`, `computerStatus.ts`). Unset: the webhook answers 503. */
  AGENT37_WEBHOOK_SECRET?: string;
  /** `1`: ADE Cloud makes no new computers or launches (the owner's kill switch); existing computers keep working. */
  CLOUD_CREATES_PAUSED?: string;
  /** Secret. The bearer of the owner's block and unblock routes (`safety.ts`). Unset: those routes answer 503. */
  CLOUD_OWNER_TOKEN?: string;
  /** Secret. NoMac's account key (`nmk_…`) for the ADE Cloud iPhone (`phoneNomac.ts`). Unset: the phone answers `off`. */
  NOMAC_API_KEY?: string;
  /** The ceiling of the `mac_computers` setting (`wrangler.jsonc`); unset or `off`, a hard off. */
  MAC_COMPUTERS?: string;
  /** A test Worker's own URL, given to a Mac's brain as its account server (`bootMac`); unset in production. */
  MAC_DIRECTORY_URL?: string;
  /** This Worker's Clerk (public identifiers, `callerToken.ts`): a test Worker's Mac signs in with them (`bootMac`). */
  CLERK_ISSUER?: string;
  CLERK_JWKS_URL?: string;
  CLERK_OAUTH_CLIENT_ID?: string;
  /** This environment's start of every Mac label at NoMac (`macProvider.ts`); unset: production's `adem:`. */
  MAC_LABEL_PREFIX?: string;
  /** Secret. NoMac's embed secret (`nme_…`): signs each view link for its account alone. Unset: the link alone is the permission. */
  NOMAC_EMBED_SECRET?: string;
  /** Secret. Signs NoMac's webhook deliveries (`/cloud/nomac/webhook`). Unset: the webhook answers 503 and the ten-minute check settles phones alone. */
  NOMAC_WEBHOOK_SECRET?: string;
  /** Secret. ADE's Revyl partner key for the ADE Cloud iPhone on Revyl (`phoneRevyl.ts`). Unset: no phone starts on Revyl. */
  REVYL_PARTNER_API_KEY?: string;
  /** Read-only Cloudflare token with billing read: the daily report's Cloudflare invoice line (`costReport.ts`). */
  CLOUDFLARE_BILLING_TOKEN?: string;
  /** The owner's switch for Revyl: `on` lets new phones start there (with the key set). Unset or anything else: NoMac only (`revylEnabled`). */
  CLOUD_PHONE_REVYL?: string;
  /** The Xcode image Revyl builds run on (`ios-macos-26-xcode-27.2`); unset: `REVYL_BUILD_IMAGE` in `phoneRevylBuild.ts`. */
  CLOUD_PHONE_REVYL_IMAGE?: string;
  /** Who may use the ADE Cloud iPhone: `beta` (default, the owner's list), `all`, or `off` (`phones.ts`). */
  CLOUD_PHONE_ACCESS?: string;
  /** `1`: no new ADE Cloud iPhones (running ones finish). */
  CLOUD_PHONES_PAUSED?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PLAN_PRICE_ID?: string;
  /** The older name of the first extra-hours price: a Worker secret in production, so `STRIPE_EXTRA_HOURS_PRICE_ID` (a var) wins. */
  STRIPE_EXTRA_PRICE_ID?: string;
  /**
   * The extra-hours price before Cloud 7 (1 cent, 0.85 after 1,000 hours).
   * Subscriptions that hold it keep it until their next renewal or plan
   * change; it is also what a plan without its own price below uses.
   */
  STRIPE_EXTRA_HOURS_PRICE_ID?: string;
  /** Each paid plan's own extra-hours price, all on the one hours meter (`scripts/stripe-setup.mjs`). */
  STRIPE_EXTRA_HOURS_PLUS_PRICE_ID?: string;
  STRIPE_EXTRA_HOURS_PRO_PRICE_ID?: string;
  STRIPE_EXTRA_HOURS_MAX_PRICE_ID?: string;
  /**
   * Extra-hours prices a plan no longer sells (comma-separated), so a
   * subscription that still holds one is known to have its extra-hours item:
   * a renewal moves it to the plan's price, and turning extra hours on adds
   * no second item on the hours meter. Add a plan's old id here whenever a
   * `scripts/stripe-setup.mjs` rerun replaces it.
   */
  STRIPE_EXTRA_HOURS_RETIRED_PRICE_IDS?: string;
  STRIPE_METER_EVENT?: string;
  /** Pro's monthly price (`scripts/stripe-setup.mjs`). Unset: only Plus can be bought. */
  STRIPE_PRO_PRICE_ID?: string;
  /** Max's monthly price. Unset (or Pro unset): Max isn't sold. */
  STRIPE_MAX_PRICE_ID?: string;
  /** Extra disk's metered price and meter, from before Pricing v2. Unread: extra disk is no longer sold. */
  STRIPE_DISK_PRICE_ID?: string;
  STRIPE_DISK_METER_EVENT?: string;
  /** The billing portal setup (card, cancel at period end, invoices). */
  STRIPE_PORTAL_CONFIG_ID?: string;
  /** A clean https origin on this Worker for Stripe's return pages (`https://account.ade-app.dev`). Unset: the request's own origin. */
  BILLING_RETURN_ORIGIN?: string;
  /** Server-side product analytics (`analytics.ts`); unset sends nothing. */
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_HOST?: string;
  /** Saved chats: sealed transcript parts. Created at rollout; missing answers 503. */
  CLOUD_CHATS?: R2Bucket;
  /** 32 random bytes, base64. Seals each user's chat key. Required for saved chats. */
  CLOUD_CHAT_MASTER_KEY?: string;
  /** `production` only in the deployed config (`sentry.ts`). */
  SENTRY_ENVIRONMENT?: string;
  /** The hosted web client's exact origin: the only browser origin `/cloud/*` answers (CORS). */
  WEB_CLIENT_ORIGIN?: string;
  /** The server launcher's join mints the device sign-in link with Clerk's backend key (`deviceAppApproval.ts`). */
  CLERK_SECRET_KEY?: string;
  DEVICE_PAGE_ORIGIN?: string;
  /** The server launcher's join codes are HMACs under this key (`launches.ts`). Unset: a server launch can't start (503). */
  CLOUD_LAUNCH_JOIN_KEY?: string;
  /** The ADE GitHub App (`githubApp/grants.ts`): the free plan's GitHub rules read the account's grant and, once, its GitHub account's age. */
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  GITHUB_APP_TOKEN_KEY?: string;
  GITHUB_WEB_BASE_URL?: string;
  GITHUB_API_BASE_URL?: string;
};

/** The deployed production Worker, where a missing secret or an email that can't be sent is a failure, not a setup. */
export const isProduction = (env: Pick<CloudEnv, "SENTRY_ENVIRONMENT">): boolean => env.SENTRY_ENVIRONMENT?.trim() === "production";

/** The metadata key naming the server that made a computer (`CLOUD_ENVIRONMENT`), written by the server on every create and copy. */
export const CLOUD_ENV_METADATA = "ade_env";
const PRODUCTION_CLOUD = "production";
/** This Worker's ADE Cloud server. Unset is production, so the deployed server and tests need no setting. */
export const cloudEnvironmentOf = (env: Pick<CloudEnv, "CLOUD_ENVIRONMENT">): string => env.CLOUD_ENVIRONMENT?.trim() || PRODUCTION_CLOUD;
export const isProductionCloud = (env: Pick<CloudEnv, "CLOUD_ENVIRONMENT">): boolean => cloudEnvironmentOf(env) === PRODUCTION_CLOUD;
/**
 * A provider computer this server made, read from its tag. A computer made
 * before the tag counts as production's. The provider's list holds every
 * server's computers when they share a key: a match by request tag that
 * skipped this would let one server adopt, then sleep or delete, another's.
 */
export const isOwnEnvironment = (env: Pick<CloudEnv, "CLOUD_ENVIRONMENT">, instance: Pick<CloudInstance, "metadata">): boolean =>
  (instance.metadata[CLOUD_ENV_METADATA]?.trim() || PRODUCTION_CLOUD) === cloudEnvironmentOf(env);

/** What a function needs that only touches the tables. */
export type CloudDb = Pick<CloudEnv, "DB">;

export type ComputerRow = {
  instance_id: string;
  user_id: string;
  request_id: string | null;
  type: CloudComputerType;
  cpu: number;
  memory_gb: number;
  disk_gb: number;
  disk_reserved_at: number | null;
  /** While a grow waits for the provider: the size it last confirmed (billed until then). */
  disk_confirmed_gb: number | null;
  multiplier_milli: number;
  template_version: string | null;
  machine_key: string | null;
  name: string | null;
  status: string;
  status_changed_at: number;
  awake_since: number | null;
  last_awake_at: number | null;
  created_at: number;
  deleted_at: number | null;
  /** The network (AS number) its brain calls ADE's server from (`sponsoredSmall.ts`, Free Small's tripwire). */
  net_asn?: number | null;
  /** The network it joined from (its launch join, the computer's own; `sponsoredSmall.ts`). */
  join_asn?: number | null;
  /** Pricing v3 (`adPrice.ts`, migration 0073): its full rate while it runs at the ad price; null (or absent) at the full price. */
  ad_full_milli?: number | null;
  /**
   * Pricing v3 (migration 0077): the first message its create was priced at the ad price for
   * (`[chat id, message id]`), until it counts as its proof (`countStoredFirstProof`).
   */
  ad_first_proof?: string | null;
  /** While a move runs: the computer it moves (see `MOVE_GRACE_MS`). */
  moving_from: string | null;
  /** When an owner's block cut it off the internet (migration 0037, `safety.ts`); null again on unblock. */
  network_denied_at?: number | null;
  /** The last try at that policy, landed or not (migration 0037). */
  network_deny_tried_at?: number | null;
  cold_storage: number;
  free_wake_started_at: number | null;
  free_wake_until: number | null;
  free_wake_used_at: number | null;
  zero_stop_started_at: number | null;
  delete_warned_7d_at: number | null;
  delete_warned_1d_at: number | null;
  /** Updates (migration 0020, `updates.ts`): the channel the computer follows, `stable` or `beta`. */
  channel: string;
  /** The image before the last update, for the rollback. */
  previous_template: string | null;
  /** null, `updating` (waiting for the boot report) or `failed`. */
  update_state: string | null;
  update_started_at: number | null;
  /** `manual`, `idle`, `asleep` or `rollback`. */
  update_reason: string | null;
  /** The last boot report on a new image. */
  updated_at: number | null;
  /** An image this computer failed to start on: never tried again on its own. */
  update_failed_template: string | null;
  update_error: string | null;
  /** Whether the update in flight's image sends a boot report (1/0), saved at its start; null before migration 0020's column. */
  update_expects_report?: number | null;
  /** The lane the computer holds (migration 0021, `lanesWithoutComputer.ts`), kept here so no live read is needed to keep it. */
  lane_id?: string | null;
  lane_name?: string | null;
  lane_project_origin?: string | null;
  lane_branch?: string | null;
  /**
   * The bot this computer is home to (migration 0096, `botComputers.ts`): from a `bot` launch's
   * metadata, or a CTO home computer's (`ade_cto_home`). One live computer per bot and account.
   * Kept in `cloud_bot_computers`, not on the row: set only on rows read through `withBotLinks`.
   */
  bot_id?: string | null;
  /** That bot's project note when the computer was made (a `github-repo` event topic may name only it). */
  bot_project_origin?: string | null;
  /** `freed`, `inactive`, `idle_cleanup` or `plan_limit` while a delete that keeps the lane runs: closing the row writes the lane's row. */
  lane_keep_reason?: string | null;
  /** Use facts (migration 0022, `diskUsage.ts`): the last disk measure, as JSON, and when it was taken. */
  disk_usage_json?: string | null;
  disk_measured_at?: number | null;
  /** When the computer last did work, as it reported at its idle step. */
  last_active_at?: number | null;
  /** Its lane's work (`CloudLaneWork`), as JSON. */
  lane_work_json?: string | null;
  /** Idle cleanup (migration 0034, `idleCleanup.ts`): the warning, the delete time it announced, the last email. */
  idle_warned_at?: number | null;
  idle_deletes_at?: number | null;
  idle_emailed_at?: number | null;
  /** The person pressed "Keep it": the idle clock restarts here. */
  idle_kept_at?: number | null;
  /** A save-and-delete run in flight. */
  idle_claimed_at?: number | null;
  /** That run's claim to delete, taken just before the provider delete; "Keep it" is refused after it. */
  idle_deleting_at?: number | null;
  /** The save didn't go through, so the computer was kept: when, and why. */
  idle_held_at?: number | null;
  idle_held_reason?: string | null;
  /** Saves that failed in a row this idle stretch: the next try waits longer each time. */
  idle_held_count?: number | null;
  /** A run that failed after or outside the save (a refused delete): tried again after a wait. */
  idle_failed_at?: number | null;
  idle_failed_count?: number | null;
  /** Files git ignores that a delete would lose (`CloudIgnoredFiles` as JSON). */
  ignored_files_json?: string | null;
  /** The ADE version of its last brain start (migration 0039, `POST .../booted`). */
  ade_version?: string | null;
  ade_version_at?: number | null;
  /** Comma list of `CLOUD_COMPUTER_FEATURES` from the last boot report; null: an older image. */
  ade_features?: string | null;
  /** The computer's last lane backup report (migration 0044, `laneBackups.ts`). */
  backup_report_id?: string | null;
  backup_report_state?: string | null;
  backup_report_at?: number | null;
  backup_problems_json?: string | null;
  /** It went to rest right after a report that saved every lane; any wake clears it. */
  backup_rest_at?: number | null;
  /*
   * The DAEX Cloud Mac (migration 0080, `macProvider.ts`). Null on every
   * Linux computer: `provider` null is Agent 37 and `os` null is linux.
   */
  provider?: string | null;
  os?: string | null;
  /** The NoMac session it has now; null while it is stopped with only its drive. */
  mac_session_id?: string | null;
  mac_label?: string | null;
  /** `CloudMacStateName`, when it entered it, and why the last start ended with no Mac. */
  mac_state?: string | null;
  mac_state_at?: number | null;
  mac_start_failed?: string | null;
  mac_booted_session?: string | null;
  mac_hard_deadline_at?: number | null;
  mac_drive_used_bytes?: number | null;
  mac_drive_saved_at?: number | null;
  /** The drive as a run's brain last reported it (migration 0091), and the session it came from. */
  mac_drive_live_used_bytes?: number | null;
  mac_drive_live_total_bytes?: number | null;
  mac_drive_live_at?: number | null;
  mac_drive_live_session?: string | null;
  mac_last_session_at?: number | null;
  mac_metadata_json?: string | null;
  mac_boot_env_json?: string | null;
  mac_touched_at?: number | null;
  mac_start_token?: string | null;
  mac_boot_job_id?: string | null;
  mac_boot_failures?: number | null;
  /** A delete that waits on NoMac (`markMacDeleteAfterSave`): when it was asked, and its `MacDeleteAfterSave`. */
  mac_delete_after_save_at?: number | null;
  mac_delete_after_save_json?: string | null;
  /** The session DAEX itself last asked to stop (migration 0092): its end is no failed start. */
  mac_stopped_session_id?: string | null;
};

export type AccountRow = {
  user_id: string;
  plan: "free" | "paid";
  /** Which paid plan; read only while `plan` is `paid`. */
  paid_plan: CloudPaidPlanId;
  /** A downgrade waiting for the next period; `paid_plan` holds until then. */
  paid_plan_next: CloudPaidPlanId | null;
  included_milli: number;
  used_milli: number;
  period_start: number;
  period_end: number;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_status: string | null;
  cancel_at_period_end: number;
  extra_enabled: number;
  extra_reported_milli: number;
  extra_owed_milli: number;
  past_due_used_milli: number | null;
  past_due_period_end: number | null;
  warned_80_at: number | null;
  warned_95_at: number | null;
  warned_zero_at: number | null;
  hours_restored_at: number | null;
  billing_restored_at: number | null;
  extra_disk_state: CloudExtraDiskState;
  extra_disk_limit_cents: number | null;
  extra_disk_asked_at: number | null;
  /** Unused since Pricing v2 (extra disk is no longer sold). */
  extra_disk_over_limit_at: number | null;
  /** Earned hours (migration 0026, `referrals.ts`): every grant, recomputed from `cloud_earned_hours`. */
  earned_granted_milli: number;
  /** What ended periods drew from earned hours. The balance is granted minus this. */
  earned_used_milli: number;
  /** What the period a failed payment cut short drew from earned hours, given back if that period is restored. */
  past_due_earned_milli: number | null;
  /** Refused the free plan: its computer already gave another account free hours (`freePlan.ts`). Free hours are 0 while set. */
  free_refused_at: number | null;
  /*
   * Unused since credits (no code reads or writes them; the old iPhone
   * minutes): `phone_extra_*` and `phone_warned_*` (migration 0048),
   * `test_phone_minutes` (0058), `phone_start_credits*` (0060).
   */
  /** A phone start whose answer was lost: the provider and when (migration 0057, `heldToUnsureStart`). */
  phone_start_unsure?: string | null;
  phone_start_unsure_at?: number | null;
  /** When the ADE account was created (Clerk), for the invite code's 30-day window. */
  account_created_at: number | null;
  /** Unused since Pricing v2 (Cloud 7's old plan terms, migration 0033): every new period writes 0. */
  old_plan_terms?: number | null;
  /** Unused since Pricing v2 (migration 0033). */
  old_terms_told_at?: number | null;
  /** Unused since Pricing v2: extra disk is no longer sold (migration 0033). */
  extra_disk_old_price?: number | null;
  /** The hours of the paid period a failed payment cut short, restored with it (`restored_same_period`; migration 0033). */
  past_due_included_milli?: number | null;
  /** Why the GitHub rules hold the free hours at 0 (`freePlanGithub.ts`, migration 0035); null while nothing is held. */
  free_github_hold: string | null;
  /** 1: used ADE Cloud before the GitHub rules shipped, so they don't apply. */
  free_github_exempt: number;
  /** When a card saved with no charge unlocked the free hours for a GitHub account younger than 30 days. */
  free_card_unlocked_at: number | null;
  /** Unused since migration 0032 (the grace design's due time and warned list); always null. */
  plan_cleanup_due_at: number | null;
  plan_cleanup_warned_json: string | null;
  /** The person's pick of computers to free for a cheaper plan, while ADE frees it (migration 0032, `planCleanup.ts` `PlanCleanupChoice`). */
  plan_cleanup_choice_json: string | null;
  /** When the person was told the account is over the plan in force (new computers refused); null while it fits. */
  plan_over_told_at: number | null;
  /** The last pick's outcome so far (`CloudPlanCleanupDone` as JSON), and when it last changed. */
  plan_cleanup_result_json: string | null;
  plan_cleanup_result_at: number | null;
  /** Timed wake-ups cancelled this period (`accountNotices.ts`): when, how many, and why. */
  wakes_cancelled_at: number | null;
  wakes_cancelled_count: number | null;
  wakes_cancelled_reason: string | null;
  /**
   * The account test tool (migration 0056, `ownerAccounts.ts`): the plan the
   * account acts as and its own limits, for testing. Limits, the hours meter
   * and sponsored cards read them; billing never does. Absent before the
   * migration; all null for the real plan.
   */
  test_plan?: string | null;
  test_computers?: number | null;
  test_hours_milli?: number | null;
  test_until?: number | null;
  test_note?: string | null;
  /** Pricing v3 (migration 0084): when a reply's ad request delivered the ads notice to an account that never answered it (`adPrice.ts` `adsOnHere`). */
  ad_notice_shown_at?: number | null;
  /** Pricing v3 (migration 0084): the account's first counted proof, not a Free Models one (`adPrice.ts` `UNANSWERED_PROOF_MS`). */
  ad_first_proof_at?: number | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
};

/** One JSON log line. `kind` is the event: written last, so a `kind` in `meta` never hides it (name such a field otherwise). */
export function logCloud(event: string, meta: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), svc: "ade-account-directory", ...meta, kind: event }));
}

/** `logCloud` at warn: something an owner should see in the Worker's logs. */
export function warnCloud(event: string, meta: Record<string, unknown> = {}): void {
  console.warn(JSON.stringify({ ts: new Date().toISOString(), svc: "ade-account-directory", level: "warn", ...meta, kind: event }));
}

/** Requests one account may make in a minute, per bucket (`takeRequest`). */
const REQUESTS_PER_MINUTE = {
  /** Linear and Jira, with the account's own credentials (`integrations.ts`). */
  integrations: CLOUD_INTEGRATION_REQUESTS_PER_MINUTE,
  /**
   * A computer's saved copies: shell and CLI copies, Git summaries, fork
   * capsule parts and commits, lane backups, saved chats' proof pictures; and the files of a launch or a
   * queued message (at most ten per send). A delete's save sends one capsule per chat,
   * four at a time, from every computer of the account; this stops a loop,
   * never a real save.
   */
  uploads: 1_200,
  /** Agent limits, event-wake topics, the account lane index and model favorites changes. */
  settings: 120,
  /** The spend cap (`spendCap/`): a machine's turn reports (one per finished pay-per-use turn, batched) and totals reads. */
  spend: 120,
  /** Sponsored cards and the Index (`gravity.ts`): a few per finished reply and open chat; this stops a loop. */
  sponsored: 30,
  /** A brain's report of which chat drove a phone (`POST /cloud/phone/chat`): once per pair, so this only stops a loop. */
  phone_chat: 60,
  /** Pricing v3's message proofs (`/cloud/sponsored/sent`, `adProof.ts`): one per message a person sends, on every device. */
  sponsored_sent: 60,
  /** Pricing v3's start proofs (`/cloud/sponsored/started`, `adProof.ts`): one per Start, Wake or Try again a person presses. */
  sponsored_started: 20,
  /**
   * ADE Free Models' model calls (`freeModels.ts`), per account: under
   * the partner's limit for one person, with room for a tool loop.
   */
  free_models: 50,
  /** Every account's ADE Free Models calls together (counted under `*`): under the partner's limit for DAEX. */
  free_models_all: 550,
  /** A slowed account's ADE Free Models calls (`freeModelsMeter.ts`): no cards asked for in too long. */
  free_models_slowed: 2,
  /** ADE Free Models' answer and "this chat is open" notes: a few per open chat and minute. */
  free_models_seen: 60,
  /** A bot's copy and the shared shelf (`GET /cloud/bots/...`): each is up to 51 vault reads at the push relay. */
  bot_reads: 60,
} as const;

/** Requests one account may make in an hour, per bucket (`takeRequest`). */
const REQUESTS_PER_HOUR = {
  /**
   * Answers about sponsored cards (`PUT /cloud/sponsored/consent`): a person
   * answers a few times at most. Each answer moves the account's prices
   * (Pricing v3), restarting each running computer's stretch.
   */
  sponsored_consent: 20,
} as const;

/** Counts one account may run in a UTC day, per bucket (`takeRequest`). */
const REQUESTS_PER_DAY = {
  /** Bot asks queued for a cloud bot (`origin: "bot"`, `chatMessages.ts`), every bot of the account together. */
  bot_queue_asks: CLOUD_BOT_QUEUE_ASKS_PER_ACCOUNT_DAY,
  /** Event filter checks (`eventWakes.ts`): one per listening computer per delivery; past it, listeners wake unfiltered. */
  event_filter_checks: CLOUD_EVENT_WAKE_FILTER_CHECKS_PER_ACCOUNT_DAY,
} as const;

export type CloudRequestBucket = keyof typeof REQUESTS_PER_MINUTE | keyof typeof REQUESTS_PER_HOUR | keyof typeof REQUESTS_PER_DAY;

const requestLimitOf = (bucket: CloudRequestBucket): { limit: number; windowMs: number } =>
  bucket in REQUESTS_PER_DAY
    ? { limit: REQUESTS_PER_DAY[bucket as keyof typeof REQUESTS_PER_DAY], windowMs: 24 * 60 * 60_000 }
    : bucket in REQUESTS_PER_HOUR
      ? { limit: REQUESTS_PER_HOUR[bucket as keyof typeof REQUESTS_PER_HOUR], windowMs: 60 * 60_000 }
      : { limit: REQUESTS_PER_MINUTE[bucket as keyof typeof REQUESTS_PER_MINUTE], windowMs: 60_000 };

/**
 * Counts `amount` requests (one by default) against the account's minute,
 * hour or day for `bucket`, in one upsert. True when the count, with these,
 * is within the bucket's limit. One row per account and bucket
 * (`cloud_request_windows`); a new window resets it.
 */
export async function takeRequest(env: CloudDb, userId: string, bucket: CloudRequestBucket, now: number, amount = 1): Promise<boolean> {
  const { limit, windowMs } = requestLimitOf(bucket);
  const add = Math.max(1, Math.floor(amount));
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await env.DB.prepare(`
    insert into cloud_request_windows (user_id, bucket, window_start, count) values (?, ?, ?, ?)
    on conflict (user_id, bucket) do update set
      count = case when cloud_request_windows.window_start = excluded.window_start then cloud_request_windows.count + excluded.count else excluded.count end,
      window_start = excluded.window_start
    returning count
  `).bind(userId, bucket, windowStart, add).first<{ count: number }>();
  const count = row?.count ?? add;
  if (count <= limit) return true;
  // Once a window per bucket, at the first refused request.
  if (count - add < limit + 1) logCloud("cloud.rate_limited", { bucket });
  return false;
}

/** One Sentry issue per failure kind and isolate an hour: these repeat each tick while the cause lasts. */
const FAILURE_REPORT_INTERVAL_MS = 60 * 60_000;
const lastFailureReport = new Map<string, number>();

/** A JSON column of a launch row, or `fallback` when it is empty or unreadable (reported). */
export function parseJsonColumn<T>(text: string | null, fallback: T, where: { launchId: string; column: string }): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    reportCloudFailure("cloud.launch_column_unreadable", { ...where, message: error instanceof Error ? error.message : "unknown" });
    return fallback;
  }
}

/** Page size for bounded bulk deletes in D1. */
export const DELETE_PAGE_SIZE = 200;

/**
 * Repeats a paged delete until no rows remain. If a non-empty page deletes
 * nothing and rows still remain on re-read (rather than having been removed
 * concurrently), throws so the caller knows cleanup is incomplete and can retry
 * without silently advancing to dependent deletes.
 */
export async function drainPages<T>(
  fetchPage: (limit: number) => Promise<T[]>,
  deletePage: (rows: T[]) => Promise<number>,
  pageSize = DELETE_PAGE_SIZE,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await fetchPage(pageSize);
    if (!rows.length) return total;
    const deleted = await deletePage(rows);
    total += deleted;
    if (deleted === 0) {
      const remaining = await fetchPage(1);
      if (remaining.length > 0) throw new Error("Paged delete made no progress while rows remained.");
      return total;
    }
    if (rows.length < pageSize) {
      const remaining = await fetchPage(1);
      if (remaining.length === 0) return total;
      if (deleted < rows.length) throw new Error("Paged delete left rows behind on final page.");
    }
  }
}

/**
 * {@link logCloud} for a failure that's ADE's to fix: the line stays local, the event name reaches Sentry.
 * `area` tags the Sentry issue (`cloud`, `cloud-referrals`, `cloud-free-plan`) so alert rules can pick one.
 */
export function reportCloudFailure(event: string, meta: Record<string, unknown> = {}, area = "cloud"): void {
  // Cloudflare's own short failure (D1 overloaded, a storage reset): the next
  // tick or request runs it again. A burst fails every sweep of a tick at
  // once, which was one Sentry issue per sweep; now all of them share one
  // issue per kind, so a short burst is one event and an outage that lasts
  // still shows (once an hour per isolate).
  const transient = typeof meta.message === "string" ? cloudflareTransientKindOfText(meta.message) : null;
  logCloud(event, transient ? { ...meta, transient } : meta);
  const throttleKey = transient ? `cloudflare-transient:${transient}` : event;
  const now = Date.now();
  if (now - (lastFailureReport.get(throttleKey) ?? 0) < FAILURE_REPORT_INTERVAL_MS) return;
  lastFailureReport.set(throttleKey, now);
  if (transient) {
    Sentry.captureMessage(`Cloudflare transient: ${transient}`, {
      level: "warning",
      fingerprint: ["cloudflare-transient", transient],
      tags: { area, transient, failure_event: event },
    });
    return;
  }
  // The event name, plus the closed codes that say which failure it was:
  // `meta` also carries account and instance ids and free text, which stay in the log.
  Sentry.captureMessage(event, { level: "warning", fingerprint: [event], tags: { area, ...failureCodeTags(meta) } });
}

/**
 * `meta` fields that hold a closed code (`provider_timeout`, `push`, `free`), never an id or a sentence, and the
 * Sentry tag each one sets. What a failure is about is named for itself in the log line (`kind` there is the event,
 * `logCloud`): a Stripe backstop look, a job, an owner alert, an abuse signal or kind, an idle-cleanup email. Each
 * still sets `failure_kind`, the tag Sentry searches and alerts already use.
 */
const FAILURE_CODE_TAGS: ReadonlyArray<readonly [string, string]> = [
  ["code", "failure_code"], ["kind", "failure_kind"], ["step", "failure_step"], ["reason", "failure_reason"],
  ["look", "failure_kind"], ["job", "failure_kind"], ["alert", "failure_kind"], ["signal", "failure_kind"], ["abuse", "failure_kind"], ["emailKind", "failure_kind"],
];
const FAILURE_CODE_VALUE = /^[A-Za-z][A-Za-z0-9_.:-]{0,47}$/;

function failureCodeTags(meta: Record<string, unknown>): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const [key, tag] of FAILURE_CODE_TAGS) {
    const value = meta[key];
    if (typeof value === "string" && FAILURE_CODE_VALUE.test(value)) tags[tag] ??= value;
  }
  return tags;
}

/**
 * Abuse the owner should see: logged, sent to Sentry at error level every
 * time (no hourly throttle: each one is its own event), and saved as a
 * `cloud_abuse_events` row for the account. `detail` holds counts and closed
 * codes, never a secret. Never throws: a failed write is reported and the caller goes on.
 */
export async function reportCloudAbuse(env: CloudDb, kind: string, userId: string | null, detail: Record<string, unknown> = {}, now = Date.now()): Promise<void> {
  logCloud(`cloud.abuse.${kind}`, { userId, ...detail });
  // Only the kind: the account id stays in the log line and the row.
  Sentry.captureMessage(`cloud.abuse.${kind}`, { level: "error", fingerprint: ["cloud.abuse", kind], tags: { area: "cloud-abuse" } });
  try {
    await env.DB.prepare("insert into cloud_abuse_events (user_id, kind, detail_json, created_at) values (?, ?, ?, ?)")
      .bind(userId, kind, JSON.stringify(detail), now).run();
  } catch (error) {
    reportCloudFailure("cloud.abuse_event_write_failed", { abuse: kind, message: error instanceof Error ? error.message : "unknown" });
  }
}

/** A reservation with no computer behind it after this long is given up on. */
export const PENDING_TIMEOUT_MS = 15 * 60_000;
/**
 * What the awake cap counts (`AWAKE_COMPUTER_CAP`): awake, on its way there
 * (`waking`, `starting`), or a reservation still being made. One on its way
 * counts only for `PENDING_TIMEOUT_MS` after it started (the tick reads the
 * provider's status meanwhile), so a lost wake never holds a slot. Binds one
 * `?`, that cutoff (`now - PENDING_TIMEOUT_MS`). Shared by the wake and create
 * checks (`routes.ts`) and the timed wakes (`cloudWake.ts`), so they all
 * count the same computers.
 */
export const AWAKE_CAP_COUNT_SQL = "(status in ('running', 'restarting', 'updating') or (status in ('provisioning', 'waking', 'starting') and (case when status = 'provisioning' then created_at else status_changed_at end) > ?))";
const PENDING_PREFIX = "pending:";
export const isPendingId = (id: string): boolean => id.startsWith(PENDING_PREFIX);
export const newPendingId = (): string => `${PENDING_PREFIX}${crypto.randomUUID()}`;

export async function readSetting(env: CloudEnv, key: string): Promise<string | null> {
  const row = await env.DB.prepare("select value from cloud_settings where key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

/** A stored time in ms; 0 when it was never written. */
export async function readTimeSetting(env: CloudEnv, key: string): Promise<number> {
  return Number(await readSetting(env, key) ?? 0);
}

export async function writeSetting(env: CloudEnv, key: string, value: string, now: number): Promise<void> {
  await env.DB.prepare(`
    insert into cloud_settings (key, value, updated_at) values (?, ?, ?)
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
  `).bind(key, value, now).run();
}

/* ---- Computers ---- */

/**
 * Puts each computer's bot link (`cloud_bot_computers`, migration 0096, `botComputers.ts`) on its row as
 * `bot_id` / `bot_project_origin`, in one read. Never as columns of a whole-row read: `cloud_computers` is
 * at 99 columns, and D1 refuses a result past 100 (`too many columns in result set`).
 */
export async function withBotLinks<T extends Pick<ComputerRow, "instance_id"> & Partial<Pick<ComputerRow, "bot_id" | "bot_project_origin">>>(
  env: CloudDb,
  rows: T[],
): Promise<T[]> {
  if (rows.length === 0) return rows;
  const links = (await env.DB.prepare("select instance_id, bot_id, bot_project_origin from cloud_bot_computers where instance_id in (select value from json_each(?))")
    .bind(JSON.stringify([...new Set(rows.map((row) => row.instance_id))])).all<{ instance_id: string; bot_id: string; bot_project_origin: string | null }>()).results ?? [];
  const byId = new Map(links.map((link) => [link.instance_id, link]));
  for (const row of rows) {
    const link = byId.get(row.instance_id);
    row.bot_id = link?.bot_id ?? null;
    row.bot_project_origin = link?.bot_project_origin ?? null;
  }
  return rows;
}

/** `withBotLinks` for one row, or none. */
export async function withBotLink<T extends Pick<ComputerRow, "instance_id"> & Partial<Pick<ComputerRow, "bot_id" | "bot_project_origin">>>(
  env: CloudDb,
  row: T | null,
): Promise<T | null> {
  if (row) await withBotLinks(env, [row]);
  return row;
}

export async function ownedComputer(env: CloudEnv, userId: string, instanceId: string): Promise<ComputerRow | null> {
  return await withBotLink(env, await env.DB.prepare("select * from cloud_computers where instance_id = ? and user_id = ? and deleted_at is null")
    .bind(instanceId, userId).first<ComputerRow>());
}

/**
 * Where a saved copy moves from `fromMachineKey` to the person's own machine
 * `toMachineKey` with no ADE Cloud computer asking (a kept lane moved to
 * their computer), or why it may not. Everything is read under the caller's
 * own account, so another account's keys answer `not_found`:
 *
 * - the destination is one of the account's machines (signed in, not
 *   revoked) and no ADE Cloud computer's key (a computer moves a copy with
 *   its `instanceId`);
 * - the source is a deleted ADE Cloud computer's key: no live computer of the
 *   account has it, and a deleted one does. A live computer's copies stay
 *   with it.
 *
 * The match is case-insensitive, and the answer is the key as the account
 * registered it: every later read matches the key exactly, so the move
 * writes that spelling.
 */
export async function ownMachineMoveTarget(
  env: CloudDb,
  userId: string,
  fromMachineKey: string,
  toMachineKey: string,
): Promise<{ ok: true; machineKey: string } | { ok: false; code: "not_found" | "wrong_machine" | "computer_exists"; message: string; status: number }> {
  const [machine, revoked, cloudTarget, source] = await Promise.all([
    env.DB.prepare("select machine_key from machines where user_id = ? and lower(machine_key) = lower(?) limit 1").bind(userId, toMachineKey).first<{ machine_key: string }>(),
    env.DB.prepare("select 1 as n from revoked_machines where user_id = ? and lower(machine_key) = lower(?) limit 1").bind(userId, toMachineKey).first<{ n: number }>(),
    env.DB.prepare("select 1 as n from cloud_computers where user_id = ? and lower(machine_key) = lower(?) limit 1").bind(userId, toMachineKey).first<{ n: number }>(),
    env.DB.prepare(`
      select coalesce(sum(case when deleted_at is null then 1 else 0 end), 0) as live,
        coalesce(sum(case when deleted_at is not null then 1 else 0 end), 0) as gone
      from cloud_computers where user_id = ? and lower(machine_key) = lower(?)
    `).bind(userId, fromMachineKey).first<{ live: number; gone: number }>(),
  ]);
  if (!machine || revoked) return { ok: false, code: "not_found", message: "DAEX doesn't know that machine of yours.", status: 404 };
  if (cloudTarget) return { ok: false, code: "wrong_machine", message: "A DAEX Cloud computer moves a saved copy to itself with its own id.", status: 409 };
  if ((source?.live ?? 0) > 0) return { ok: false, code: "computer_exists", message: "This copy's DAEX Cloud computer still exists: move the chat from it instead.", status: 409 };
  if ((source?.gone ?? 0) === 0) return { ok: false, code: "not_found", message: "That saved copy isn't on a deleted DAEX Cloud computer.", status: 404 };
  return { ok: true, machineKey: machine.machine_key };
}

/** A queued message to a chat that moves to the person's own machine: no computer drains it there, so it ends as failed and keeps its text. */
export const MOVED_TO_OWN_MACHINE_MESSAGE_ERROR = "This chat moved to your computer before DAEX Cloud sent this message. Send it again there.";

/**
 * The queued messages of a moved chat or CLI follow it to `toMachineKey`.
 * To an ADE Cloud computer (`instanceId`), its queue drains them. The
 * person's own machine drains no queue, so a message still queued there
 * ends as failed with `MOVED_TO_OWN_MACHINE_MESSAGE_ERROR` (its text stays,
 * so the person can send it again). A message that rides a launch keeps
 * its launch. `onlyIf`: a condition the move's own batch holds (its claim
 * of the source), so a move that lost re-keys nothing.
 */
export function moveQueuedMessagesStatement(
  env: CloudDb,
  args: { userId: string; fromMachineKey: string; toMachineKey: string; chatId: string; instanceId: string | null; now: number; onlyIf?: { sql: string; binds: Array<string | number> } },
): D1PreparedStatement {
  const { userId, fromMachineKey, toMachineKey, chatId, instanceId, now } = args;
  const onlyIf = args.onlyIf ? ` and ${args.onlyIf.sql}` : "";
  const onlyIfBinds = args.onlyIf?.binds ?? [];
  if (instanceId) {
    return env.DB.prepare(`
      update cloud_chat_messages set machine_key = ?, instance_id = case when via_launch = 0 and state = 'queued' then ? else instance_id end
      where user_id = ? and machine_key = ? and chat_id = ?${onlyIf}
    `).bind(toMachineKey, instanceId, userId, fromMachineKey, chatId, ...onlyIfBinds);
  }
  return env.DB.prepare(`
    update cloud_chat_messages set machine_key = ?,
      state = case when via_launch = 0 and state = 'queued' then 'failed' else state end,
      error = case when via_launch = 0 and state = 'queued' then ? else error end,
      updated_at = case when via_launch = 0 and state = 'queued' then ? else updated_at end
    where user_id = ? and machine_key = ? and chat_id = ?${onlyIf}
  `).bind(toMachineKey, MOVED_TO_OWN_MACHINE_MESSAGE_ERROR, now, userId, fromMachineKey, chatId, ...onlyIfBinds);
}

/** A message the old computer took before a move paused it: it may have reached the chat there, so it is never sent again. */
export const MOVE_CUT_MESSAGE_ERROR = "The move to the new computer started while this message was being sent. Check the chat, and send it again if it isn't there.";

/**
 * A computer move (`moves.ts`) took the lane to `toInstanceId`: the messages
 * still queued for the old computer are the new one's to send. They keep
 * their chat address (machine key and chat id), so every client reads them
 * where it queued them. One the old computer claimed and never finished
 * ends failed (`MOVE_CUT_MESSAGE_ERROR`) with its text. Safe to run again.
 */
export function handOverQueuedMessagesStatements(
  env: CloudDb,
  args: { userId: string; fromInstanceId: string; toInstanceId: string; now: number },
): D1PreparedStatement[] {
  const { userId, fromInstanceId, toInstanceId, now } = args;
  return [
    env.DB.prepare(`
      update cloud_chat_messages set instance_id = ?, updated_at = ?
      where user_id = ? and instance_id = ? and via_launch = 0 and state = 'queued'
    `).bind(toInstanceId, now, userId, fromInstanceId),
    env.DB.prepare(`
      update cloud_chat_messages set state = 'failed', error = ?, updated_at = ?
      where user_id = ? and instance_id = ? and via_launch = 0 and state in ('sending', 'waiting_for_sign_in')
    `).bind(MOVE_CUT_MESSAGE_ERROR, now, userId, fromInstanceId),
  ];
}

export async function listComputers(env: CloudDb, userId: string): Promise<ComputerRow[]> {
  const rows = await env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null")
    .bind(userId).all<ComputerRow>();
  return await withBotLinks(env, rows.results ?? []);
}

/**
 * The computers the person sees (the instance list, the account read): a launch's Mac that waits only for its
 * delete (`deleteLaunchComputer`) is left out, as it is from the limit, and reported with the deleted ids.
 */
export async function listShownComputers(env: CloudDb, userId: string): Promise<ComputerRow[]> {
  return (await listComputers(env, userId)).filter((computer) => computer.mac_delete_after_save_at == null);
}

/**
 * Holds a statement back unless the row still reads what the caller read, so two
 * requests racing a status change (the idle call and a tick or read) charge once.
 */
export type StatusGuard = { sql: string; binds: Array<string | number> };

export function statusGuard(computer: Pick<ComputerRow, "instance_id" | "status" | "awake_since">): StatusGuard {
  return computer.awake_since == null
    ? { sql: "exists (select 1 from cloud_computers where instance_id = ? and status = ? and awake_since is null)", binds: [computer.instance_id, computer.status] }
    : { sql: "exists (select 1 from cloud_computers where instance_id = ? and status = ? and awake_since = ?)", binds: [computer.instance_id, computer.status, computer.awake_since] };
}

/**
 * Where a stretch's charge ends. A Mac is billed by the whole minute, as its
 * provider bills ADE: a stretch that closes (a stop, a delete) rounds up to
 * the next minute, and one that only settles part of itself (a restart at a
 * rate change or a period's turn, `partial`) charges the whole minutes so far
 * and leaves the rest open. Every other computer is charged to the ms.
 */
export function stretchChargeEnd(computer: Pick<ComputerRow, "awake_since" | "provider">, upTo: number, partial: boolean): number {
  const start = computer.awake_since;
  if (start == null || computer.provider !== "nomac" || upTo <= start) return upTo;
  const minutes = (upTo - start) / 60_000;
  return start + (partial ? Math.floor(minutes) : Math.ceil(minutes)) * 60_000;
}

/** Closes the part of the open stretch up to `upTo` and charges it. Empty when nothing is open. `partial`: see `stretchChargeEnd`. */
export function settleStatements(env: CloudDb, computer: ComputerRow, upTo: number, guard?: StatusGuard, { partial = false }: { partial?: boolean } = {}): D1PreparedStatement[] {
  const start = computer.awake_since;
  if (start == null) return [];
  upTo = stretchChargeEnd(computer, upTo, partial);
  const statements: D1PreparedStatement[] = [];
  let chargedMilli = 0;
  const shape = { type: computer.type, cpu: computer.cpu, memoryGb: computer.memory_gb };
  for (const { day, ms } of splitByUtcDay(start, upTo)) {
    const milli = hoursMilliFor(ms, computer.multiplier_milli);
    chargedMilli += milli;
    // What the provider charges for this stretch, for the owner's daily report.
    const costMicros = computeCostMicrosFor(ms, shape);
    // At the ad price (Pricing v3, `adPrice.ts`): what the discount took off, for the owner's report.
    const adMs = computer.ad_full_milli != null ? ms : 0;
    const adDiscount = computer.ad_full_milli != null ? Math.max(0, hoursMilliFor(ms, computer.ad_full_milli) - milli) : 0;
    // The stretch is stamped with the account's plan as it is now: run on free-plan rules, its cost also counts as free use (the owner's cap).
    statements.push(env.DB.prepare(`
      insert into cloud_computer_days (instance_id, day, user_id, metered_ms, metered_milli, multiplier_milli, cost_micros, ad_ms, ad_discount_milli, free_cost_micros)
      select ?, ?, ?, ?, ?, ?, ?, ?, ?, ${freeShareSql("?", "?")}
      where ${guard ? guard.sql : "1"}
      on conflict (instance_id, day) do update set
        metered_ms = metered_ms + excluded.metered_ms,
        metered_milli = metered_milli + excluded.metered_milli,
        multiplier_milli = excluded.multiplier_milli,
        cost_micros = cost_micros + excluded.cost_micros,
        ad_ms = ad_ms + excluded.ad_ms,
        ad_discount_milli = ad_discount_milli + excluded.ad_discount_milli,
        free_cost_micros = free_cost_micros + excluded.free_cost_micros
    `).bind(computer.instance_id, day, computer.user_id, ms, milli, computer.multiplier_milli, costMicros, adMs, adDiscount, computer.user_id, costMicros, ...(guard?.binds ?? [])));
  }
  if (chargedMilli > 0) {
    statements.push(env.DB.prepare(`update cloud_accounts set used_milli = used_milli + ?, updated_at = ? where user_id = ?${guard ? ` and ${guard.sql}` : ""}`)
      .bind(chargedMilli, upTo, computer.user_id, ...(guard?.binds ?? [])));
  }
  return statements;
}

/** Charges the open stretch up to `now` and starts a new one there, guarded against a status change since this row was read. */
export function restartStretchStatements(env: CloudEnv, computer: ComputerRow, now: number): D1PreparedStatement[] {
  return restartStretchAtStatements(env, computer, now);
}

/**
 * `restartStretchStatements` at `at` (from the stretch's start up to the
 * caller's now): the time before `at` is charged at the rate the row reads,
 * the new stretch starts at `at`. Pricing v3 restarts at the exact end of a
 * computer's ad window (`adPrice.ts`), so no minute is charged twice or lost.
 */
export function restartStretchAtStatements(env: CloudEnv, computer: ComputerRow, at: number): D1PreparedStatement[] {
  const guard = statusGuard(computer);
  // A Mac's new stretch starts at the last whole minute charged: the part minute goes on at the new rate.
  const restartAt = stretchChargeEnd(computer, at, true);
  const statements = [
    ...settleStatements(env, computer, at, guard, { partial: true }),
    env.DB.prepare(`update cloud_computers set awake_since = ? where instance_id = ? and ${guard.sql}`).bind(restartAt, computer.instance_id, ...guard.binds),
  ];
  computer.awake_since = restartAt;
  return statements;
}

/** The free time of a closing stretch (an automatic update's window), so the daily reconcile doesn't charge it. */
export function freeWakeStatements(env: CloudDb, computer: ComputerRow, closedAt: number, guard: StatusGuard): D1PreparedStatement[] {
  if (computer.free_wake_started_at == null || computer.free_wake_until == null) return [];
  const freeEnd = Math.min(closedAt, computer.free_wake_until);
  return splitByUtcDay(computer.free_wake_started_at, freeEnd).map(({ day, ms }) =>
    env.DB.prepare(`
      insert into cloud_computer_days (instance_id, day, user_id, free_ms, multiplier_milli)
      select ?, ?, ?, ?, ?
      where ${guard.sql}
      on conflict (instance_id, day) do update set free_ms = free_ms + excluded.free_ms
    `).bind(computer.instance_id, day, computer.user_id, ms, computer.multiplier_milli, ...guard.binds));
}

/**
 * A computer whose delete the person asked for but the provider refused (a
 * launch's owed delete, `markDeleteOwed` in launches.ts): charged up to `at`,
 * the delete's moment, then free until its delete closes it, as an update's
 * window is. A free window it already held (a sign-in wait) stays free. The
 * free time lands in `free_ms` at the close, so the stretch, the day rows and
 * the reconcile agree. Empty when nothing is metered.
 */
export function deleteOwedMeterStatements(env: CloudDb, computer: ComputerRow, at: number, until: number): D1PreparedStatement[] {
  if (computer.awake_since == null) return [];
  const guard = statusGuard(computer);
  const statements = [
    ...settleStatements(env, computer, at, guard),
    ...freeWakeStatements(env, computer, at, guard),
    // Last: the writes above read the row through the guard.
    env.DB.prepare(`update cloud_computers set awake_since = ?, free_wake_started_at = ?, free_wake_until = ? where instance_id = ? and ${guard.sql}`)
      .bind(until, at, until, computer.instance_id, ...guard.binds),
  ];
  computer.awake_since = until;
  computer.free_wake_started_at = at;
  computer.free_wake_until = until;
  return statements;
}

/** What the computer's open stretch has used up to `now`, in milli (0 while nothing is open). */
export function liveMilli(computer: Pick<ComputerRow, "awake_since" | "multiplier_milli" | "provider">, now: number): number {
  // A running Mac counts its minute so far as whole, as its stop will charge it.
  return computer.awake_since == null ? 0 : hoursMilliFor(stretchChargeEnd(computer, now, false) - computer.awake_since, computer.multiplier_milli);
}

/** The power action a status change reads as, or null when it is not one. */
function powerAction(previous: string, next: string): "wake" | "sleep" | "stop" | "start" | "starting" | null {
  if (next === "sleeping") return "sleep";
  if (next === "stopped") return "stop";
  // A start that is on its way (a Mac in its provider's line or held by DAEX) is logged when it is asked, with who
  // asked; its `start` (the one the counts and the idle clock read) comes when it runs.
  if (next === "starting" && isRestingStatus(previous)) return "starting";
  if (isMeteredStatus(next) && !isMeteredStatus(previous)) {
    return previous === "sleeping" || previous === "waking" ? "wake" : "start";
  }
  return null;
}

export function powerLogStatement(env: CloudEnv, computer: Pick<ComputerRow, "instance_id" | "user_id">, action: string, reason: string, now: number): D1PreparedStatement {
  return env.DB.prepare("insert into cloud_power_log (instance_id, user_id, action, reason, created_at) values (?, ?, ?, ?, ?)")
    .bind(computer.instance_id, computer.user_id, action, reason, now);
}

/**
 * The new status for a computer: settles time on change, opens or closes its
 * stretch, logs the power change, and updates `computer` in place so the rest
 * of a tick sees it. Writes nothing when the status didn't change.
 */
/** As long as the idle cleanup's claim holds (`CLAIM_STALE_MS` in idleCleanup.ts): a claim older than this died with its request. */
export const SAVED_DELETE_CLAIM_STALE_MS = 20 * 60_000;

/**
 * A wake's side of the delete claim (`claimSavedDelete`, the idle cleanup's
 * `claimDelete`): one conditional write, read fresh in D1, that holds only
 * while no delete claims the row, and that clears the backups it rested with,
 * which every delete claim needs. Of a wake and a delete claim at once,
 * exactly one write passes: a claim first refuses the wake here, and a wake
 * first makes the claim fail. It clears the report too, as a wake's status
 * write does, so a Sleep that saved before this wake can't mark the computer
 * resting with that report after it (`markRestedWithBackups` needs the
 * report). False when a delete holds the computer. A start that then fails
 * leaves the computer resting not saved; its next sleep saves it. Every
 * path that starts a resting computer takes it first: a person's wake, an
 * event wake, a resize, a free's and a move's wake (`frees.ts`, `moves.ts`).
 */
export async function takeFromDeletes(env: CloudEnv, instanceId: string, now: number): Promise<boolean> {
  const taken = await env.DB.prepare(`
    update cloud_computers set backup_rest_at = null, backup_report_state = null, backup_report_id = null
    where instance_id = ? and deleted_at is null and (idle_deleting_at is null or idle_deleting_at < ?)
  `).bind(instanceId, now - SAVED_DELETE_CLAIM_STALE_MS).run();
  return (taken.meta?.changes ?? 0) === 1;
}

/**
 * The account's machine row for a cloud computer that just named its account
 * key takes the computer's name, unless a name was set on it already (the
 * person's, or a move's or copy's). A computer the server made (a launch from
 * the phone or the web) otherwise lists under its instance id: its ADE names
 * its row for its host, and only the desktop renamed it after the sign-in.
 */
export function nameMachineAfterComputerStatement(env: CloudEnv, computer: Pick<ComputerRow, "user_id" | "name">, machineKey: string): D1PreparedStatement | null {
  const name = computer.name?.trim();
  if (!name) return null;
  return env.DB.prepare("update machines set custom_name = ? where user_id = ? and machine_key = ? and custom_name is null").bind(name, computer.user_id, machineKey);
}

/**
 * The writes of a status change, read from `computer` as it was read. `onlyIf`: a condition every write also
 * needs, checked in the same batch (a Mac's webhook start counts only where its own guarded move landed).
 */
export function statusChangeStatements(env: CloudEnv, computer: ComputerRow, status: string, now: number, reason: string, onlyIf?: StatusGuard): D1PreparedStatement[] {
  if (computer.status === status) return [];
  const statements: D1PreparedStatement[] = [];
  const previous = computer.status;
  // Read before the row changes below: every statement here needs the row as it was read.
  const read = statusGuard(computer);
  const guard: StatusGuard = onlyIf ? { sql: `${read.sql} and ${onlyIf.sql}`, binds: [...read.binds, ...onlyIf.binds] } : read;
  const also = onlyIf ? ` and ${onlyIf.sql}` : "";
  const alsoBinds = onlyIf?.binds ?? [];
  const wasMetered = computer.awake_since != null;
  const nextMetered = isMeteredStatus(status);
  if (wasMetered && !nextMetered) {
    statements.push(...settleStatements(env, computer, now, guard), ...freeWakeStatements(env, computer, now, guard));
    // Pricing v3 (`adPrice.ts`): the full-price work its brain reported, and an outside agent's
    // message, end with the stretch awake.
    statements.push(env.DB.prepare(`update cloud_ad_targets set full_work = '[]', full_work_at = ?, outside_at = null, outside_busy_at = null, updated_at = ? where target = ? and (coalesce(full_work, '[]') <> '[]' or outside_at is not null)${also}`)
      .bind(now, now, computer.instance_id, ...alsoBinds));
    // A free wake that didn't count as use (an automatic update's window) leaves
    // `last_awake_at` before its start; closing it keeps the 30-day delete clock where it was.
    const freeWakeNotUse = computer.free_wake_started_at != null
      && (computer.last_awake_at == null || computer.last_awake_at < computer.free_wake_started_at);
    computer.awake_since = null;
    computer.free_wake_started_at = null;
    computer.free_wake_until = null;
    if (!freeWakeNotUse) computer.last_awake_at = now;
  } else if (!wasMetered && nextMetered) {
    computer.awake_since = now;
    computer.last_awake_at = now;
    computer.delete_warned_7d_at = null;
    computer.delete_warned_1d_at = null;
    // Awake, its lanes can change: the backups it rested with are not current any more.
    statements.push(clearBackupRestStatement(env, computer.instance_id, onlyIf));
  }
  computer.status = status;
  computer.status_changed_at = now;
  computer.cold_storage = 0;
  const action = powerAction(previous, status);
  if (action) {
    statements.push(env.DB.prepare(`insert into cloud_power_log (instance_id, user_id, action, reason, created_at) select ?, ?, ?, ?, ? where ${guard.sql}`)
      .bind(computer.instance_id, computer.user_id, action, reason, now, ...guard.binds));
  }
  // Last: the writes above read this row through the guard.
  statements.push(env.DB.prepare(`
    update cloud_computers set status = ?, status_changed_at = ?, awake_since = ?, last_awake_at = ?,
      cold_storage = 0, free_wake_started_at = ?, free_wake_until = ?, delete_warned_7d_at = ?, delete_warned_1d_at = ?
    where instance_id = ? and status = ?${also}
  `).bind(
    status, now, computer.awake_since, computer.last_awake_at,
    computer.free_wake_started_at, computer.free_wake_until, computer.delete_warned_7d_at, computer.delete_warned_1d_at,
    computer.instance_id, previous, ...alsoBinds,
  ));
  return statements;
}

/**
 * A computer that wakes may change its lanes, so the backup report it rested
 * with is no longer current (`laneBackups.ts`). Every path that starts a
 * computer runs this with its status write.
 */
export function clearBackupRestStatement(env: CloudDb, instanceId: string, onlyIf?: StatusGuard): D1PreparedStatement {
  return env.DB.prepare(`update cloud_computers set backup_rest_at = null, backup_report_state = null, backup_report_id = null where instance_id = ?${onlyIf ? ` and ${onlyIf.sql}` : ""}`)
    .bind(instanceId, ...(onlyIf?.binds ?? []));
}

export function deleteLogStatement(
  env: CloudDb,
  computer: Pick<ComputerRow, "instance_id" | "user_id">,
  args: { who: string | null; reason: string; events: unknown[] | null },
  now: number,
): D1PreparedStatement {
  const events = args.events ? JSON.stringify(args.events.slice(-500)) : null;
  // Once per computer: a second close of a closed row (the tick's gone check racing a delete) logs nothing.
  return env.DB.prepare(`
    insert into cloud_delete_log (instance_id, user_id, who, reason, events_json, created_at)
    select ?, ?, ?, ?, ?, ? where exists (select 1 from cloud_computers where instance_id = ? and deleted_at is null)
  `).bind(computer.instance_id, computer.user_id, args.who, args.reason, events, now, computer.instance_id);
}

/** A launch whose computer was deleted before it finished: it ends with this error, and Retry makes a new computer. */
export const LAUNCH_COMPUTER_DELETED = "This launch's DAEX Cloud computer was deleted before it finished. Retry makes a new one.";
/** The same ending as rows saved before the rename hold it; compare stored errors with both. */
export const LEGACY_LAUNCH_COMPUTER_DELETED = "This launch's ADE Cloud computer was deleted before it finished. Retry makes a new one.";

/** Settles an open stretch and marks the computer deleted, for after the provider's delete. */
export function markDeletedStatements(env: CloudDb, computer: ComputerRow, now: number): D1PreparedStatement[] {
  // Guarded: two deletes of one computer charge its last stretch once. A free
  // window it held (an update's, a launch's sign-in wait) goes into `free_ms`,
  // so the daily reconcile doesn't charge it back.
  const guard = statusGuard(computer);
  const statements = [...settleStatements(env, computer, now, guard), ...freeWakeStatements(env, computer, now, guard)];
  computer.awake_since = null;
  computer.free_wake_started_at = null;
  computer.free_wake_until = null;
  computer.deleted_at = now;
  // The disk breakdown, the lane's work (branch names, pull request state), the lane's facts, a bot's project note, the
  // ignored file names and the backup report (lane names) go with the computer.
  statements.push(env.DB.prepare(`
    update cloud_computers set deleted_at = coalesce(deleted_at, ?), awake_since = null, free_wake_started_at = null, free_wake_until = null, status = 'deleted', status_changed_at = ?, disk_usage_json = null, lane_work_json = null,
      lane_id = null, lane_name = null, lane_project_origin = null, lane_branch = null, lane_keep_reason = null,
      idle_held_reason = null, ignored_files_json = null,
      backup_report_id = null, backup_report_state = null, backup_report_at = null, backup_problems_json = null, backup_rest_at = null
    where instance_id = ?
  `).bind(now, now, computer.instance_id));
  statements.push(env.DB.prepare("update cloud_bot_computers set bot_project_origin = null where instance_id = ?").bind(computer.instance_id));
  // Its unfinished launch ends too, or the web and phone list it as running for good.
  // Not a Retry in flight ('retrying'): that launch is getting a new computer.
  statements.push(env.DB.prepare(`
    update cloud_launches set state = 'failed', error = ?, updated_at = ?
    where instance_id = ? and state in ('making', 'joining', 'needs_approval', 'joined', 'waiting_for_sign_in', 'running')
  `).bind(LAUNCH_COMPUTER_DELETED, now, computer.instance_id));
  return statements;
}

/**
 * A delete's power log rows: `delete` once the computer is gone, and
 * `delete_failed` for each try the provider refused. A provider's expected
 * "not yet" (`try_again`: a Mac whose drive still saves) is no failure: it
 * writes one `delete_waiting` when the wait starts, and nothing more until the
 * delete, a real failure or a start or wake.
 */
export const DELETE_POWER_ACTION = "delete";
export const DELETE_FAILED_POWER_ACTION = "delete_failed";
export const DELETE_WAITING_POWER_ACTION = "delete_waiting";

/** The power row for a refused delete try: each failure, but a wait only when it starts. */
function refusedDeleteStatement(env: CloudDb, computer: Pick<ComputerRow, "instance_id" | "user_id">, error: unknown, reason: string, now: number): D1PreparedStatement {
  if (!(error instanceof CloudProviderError && error.code === TRY_AGAIN_CODE)) {
    return env.DB.prepare("insert into cloud_power_log (instance_id, user_id, action, reason, created_at) values (?, ?, ?, ?, ?)")
      .bind(computer.instance_id, computer.user_id, DELETE_FAILED_POWER_ACTION, reason, now);
  }
  return env.DB.prepare(`
    insert into cloud_power_log (instance_id, user_id, action, reason, created_at)
    select ?1, ?2, '${DELETE_WAITING_POWER_ACTION}', ?3, ?4
    where coalesce((
      select action from cloud_power_log where instance_id = ?1 and action in ('${DELETE_WAITING_POWER_ACTION}', '${DELETE_FAILED_POWER_ACTION}', 'start', 'wake')
      order by id desc limit 1
    ), '') <> '${DELETE_WAITING_POWER_ACTION}'
  `).bind(computer.instance_id, computer.user_id, reason, now);
}

/**
 * Who deleted a computer and why. `reason` is the delete log's (and what a
 * kept lane reads); `powerReason`, when given, is the power log's finer one
 * (the idle cleanup's day).
 */
export type DeleteArgs = { who: string | null; reason: string; powerReason?: string };

/**
 * The log entry and the closed row for a computer that's gone. A row marked to
 * keep its lane (`lane_keep_reason`, set just before the delete) writes the
 * lane's row in the same batch, read from the row as stored, so a close after a
 * crash (the tick finding the computer gone) keeps it too. An account being
 * deleted keeps nothing.
 */
export function closedComputerStatements(
  env: CloudDb,
  computer: ComputerRow,
  args: DeleteArgs & { events: unknown[] | null },
  now: number,
): D1PreparedStatement[] {
  return [
    deleteLogStatement(env, computer, args, now),
    // The power change, like every other one, so support and the guard read why it went. Once, like the log above.
    env.DB.prepare(`
      insert into cloud_power_log (instance_id, user_id, action, reason, created_at)
      select ?, ?, '${DELETE_POWER_ACTION}', ?, ? where exists (select 1 from cloud_computers where instance_id = ? and deleted_at is null)
    `).bind(computer.instance_id, computer.user_id, args.powerReason ?? args.reason, now, computer.instance_id),
    // Before the close below clears the lane's facts.
    ...(args.reason === "account_deleted" ? [] : [keepLaneStatement(env, computer.instance_id, now)]),
    ...markDeletedStatements(env, computer, now),
    ...forgetMachineStatements(env, computer, now),
    // The topics that woke it at rest and its last event wake (`eventWakes.ts`) go with it.
    env.DB.prepare("delete from cloud_event_wakes where instance_id = ?").bind(computer.instance_id),
    env.DB.prepare("delete from cloud_event_wake_state where instance_id = ?").bind(computer.instance_id),
    // The pull requests the server watched for it at rest (`prWakes.ts`).
    env.DB.prepare("delete from cloud_pr_wakes where instance_id = ? and user_id = ?").bind(computer.instance_id, computer.user_id),
    env.DB.prepare("delete from cloud_pr_wake_state where instance_id = ? and user_id = ?").bind(computer.instance_id, computer.user_id),
    // Its status menu's facts (`computerStatus.ts`): the provider's status changes and its brain's last report.
    env.DB.prepare("delete from cloud_instance_events where instance_id = ?").bind(computer.instance_id),
    env.DB.prepare("delete from cloud_computer_activity where instance_id = ?").bind(computer.instance_id),
  ];
}

/**
 * A deleted computer leaves the account's machine list, as a machine the person
 * removes does: revoked (so its key can't register again), off the roster, its
 * lanes off the account lane index, and its project copies gone (the project list's cursor moves, so every client
 * reads it again). The desktop did this itself after its own deletes; a delete
 * from the web, the phone or the server (idle cleanup, a sign-in that never
 * finished) left it listed as an offline machine. Kept when another live
 * computer of the account carries the same key (a move or a copy of its files).
 */
function forgetMachineStatements(env: CloudDb, computer: ComputerRow, now: number): D1PreparedStatement[] {
  const key = computer.machine_key;
  if (!key) return [];
  const unshared = {
    sql: "not exists (select 1 from cloud_computers where user_id = ? and machine_key = ? and instance_id <> ? and deleted_at is null)",
    binds: [computer.user_id, key, computer.instance_id],
  };
  return [
    ...machineCopiesGoneStatements(env.DB, computer.user_id, key, now, unshared),
    // Signed out with it (`sign_out = 1`): a brain still running on a copy of
    // its drive is told so and signs itself out.
    env.DB.prepare(`
      insert into revoked_machines (user_id, machine_key, device_id, revoked_at, reason, sign_out)
      select user_id, machine_key, device_id, ?, 'cloud_deleted', 1 from machines where user_id = ? and machine_key = ? and ${unshared.sql}
      on conflict (user_id, machine_key) do update set revoked_at = excluded.revoked_at, reason = excluded.reason, sign_out = 1
    `).bind(now, computer.user_id, key, ...unshared.binds),
    env.DB.prepare(`delete from machines where user_id = ? and machine_key = ? and ${unshared.sql}`)
      .bind(computer.user_id, key, ...unshared.binds),
    env.DB.prepare(`delete from forgotten_machines where user_id = ? and machine_key = ? and ${unshared.sql}`)
      .bind(computer.user_id, key, ...unshared.binds),
    // The computer's sign-ins end at Clerk: its kept grants are queued for the
    // minute cron (`runMachineGrantRevokes`), so every close path (a person's
    // delete, idle cleanup, a computer gone from the provider) gets it.
    env.DB.prepare(`
      update machine_grants
         set revoke_requested_at = coalesce(revoke_requested_at, ?), revoke_next_at = coalesce(revoke_next_at, ?)
       where user_id = ? and machine_key = ? and ${unshared.sql}
    `).bind(now, now, computer.user_id, key, ...unshared.binds),
    // Its lanes leave the account lane index, as `dropAccountLanes` does for a
    // removed machine; kept, every client listed them under a machine that's gone.
    env.DB.prepare(`delete from account_lane_index where user_id = ? and lower(machine_key) = lower(?) and ${unshared.sql}`)
      .bind(computer.user_id, key, ...unshared.binds),
    env.DB.prepare(`delete from account_lane_index_state where user_id = ? and lower(machine_key) = lower(?) and ${unshared.sql}`)
      .bind(computer.user_id, key, ...unshared.binds),
  ];
}

/** A computer the provider no longer has, though nobody here deleted it. */
export function goneFromProviderStatements(env: CloudEnv, computer: ComputerRow, now: number): D1PreparedStatement[] {
  return closedComputerStatements(env, computer, { who: null, reason: "gone_from_provider", events: null }, now);
}

/**
 * The provider deleted the computer, but its row couldn't be closed: the row
 * stays open with what it was marked with (a lane to keep), so a retry of the
 * delete, or the tick finding the computer gone, closes it.
 */
export class ComputerCloseError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "DAEX Cloud deleted the computer but couldn't record it. Try again.", { cause });
    this.name = "ComputerCloseError";
  }
}

/**
 * Deletes a computer on the provider, then logs it and closes its row. Its events
 * go with it, so they're read first. Already gone counts as deleted; any other
 * provider failure throws, with the row left open. A close that fails after
 * the provider's delete throws `ComputerCloseError`.
 */
export async function deleteComputer(
  env: CloudDb,
  provider: Pick<CloudProvider, "instanceEvents" | "deleteInstance">,
  computer: ComputerRow,
  args: DeleteArgs,
  now: number,
): Promise<void> {
  const events = await provider.instanceEvents(computer.instance_id).catch((error: unknown) => {
    reportCloudFailure("cloud.delete_events_read_failed", { instanceId: computer.instance_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    return null;
  });
  try {
    await provider.deleteInstance(computer.instance_id);
  } catch (error) {
    if (!(error instanceof CloudProviderError && error.status === 404)) {
      // A retry's refused tries read in order before its `delete`. Never in place of the error.
      await refusedDeleteStatement(env, computer, error, args.powerReason ?? args.reason, now).run()
        .catch((logError: unknown) => reportCloudFailure("cloud.delete_failed_log_failed", { instanceId: computer.instance_id, message: logError instanceof Error ? logError.message : "unknown" }));
      throw error;
    }
  }
  try {
    await env.DB.batch(closedComputerStatements(env, computer, { ...args, events }, now));
  } catch (error) {
    throw new ComputerCloseError(error);
  }
}

/**
 * A reservation becoming the real row. `not exists`: a deleted row keeps its id,
 * and a clash here must adopt nothing. The log line needs the row this update
 * just wrote, so a reservation another path already adopted logs once.
 */
export function adoptionStatements(
  env: CloudEnv,
  args: { pendingId: string; instance: CloudInstance; machineKey: string | null; now: number; reason: string },
): D1PreparedStatement[] {
  const { pendingId, instance, machineKey, now, reason } = args;
  // A reservation made before the row kept lane facts gets them from the instance.
  const lane = laneFactsOf(instance.metadata);
  return [
    env.DB.prepare(`
      update cloud_computers set instance_id = ?, machine_key = coalesce(?, machine_key), status = ?, status_changed_at = ?,
        awake_since = ?, last_awake_at = ?,
        lane_id = coalesce(lane_id, ?), lane_name = coalesce(lane_name, ?), lane_project_origin = coalesce(lane_project_origin, ?),
        lane_branch = coalesce(?, lane_branch)
      where instance_id = ? and not exists (select 1 from cloud_computers where instance_id = ?)
    `).bind(
      instance.id, machineKey, instance.status, now, isMeteredStatus(instance.status) ? now : null, now,
      lane.laneId, lane.laneName, lane.projectOrigin, lane.branch,
      pendingId, instance.id,
    ),
    // Its bot link follows it, only when the update above moved the row (the reservation's id is gone, the real one is there).
    env.DB.prepare(`
      update cloud_bot_computers set instance_id = ?
      where instance_id = ? and exists (select 1 from cloud_computers where instance_id = ?)
        and not exists (select 1 from cloud_computers where instance_id = ?)
        and not exists (select 1 from cloud_bot_computers where instance_id = ?)
    `).bind(instance.id, pendingId, instance.id, pendingId, instance.id),
    // An adoption that learns the machine key after the account's machine
    // row exists names that row here (the registration names a row made
    // later, and the tick only names on a key it hasn't seen).
    env.DB.prepare(`
      update machines set custom_name = (select nullif(trim(c.name), '') from cloud_computers c where c.instance_id = ?)
      where custom_name is null and (user_id, machine_key) in (
        select user_id, machine_key from cloud_computers
        where instance_id = ? and deleted_at is null and machine_key is not null and nullif(trim(name), '') is not null
      )
    `).bind(instance.id, instance.id),
    // The lane this computer is for has a computer again. In the adoption's
    // batch, and safe to repeat, so a create that died after it (or a replay
    // of it) can't leave the lane listed twice.
    env.DB.prepare(`
      delete from cloud_lanes_without_computer
      where (user_id, lane_id) in (select user_id, lane_id from cloud_computers where instance_id = ? and deleted_at is null and lane_id is not null)
    `).bind(instance.id),
    env.DB.prepare(`
      insert into cloud_power_log (instance_id, user_id, action, reason, created_at)
      select ?, user_id, 'start', ?, ? from cloud_computers where instance_id = ? and status_changed_at = ?
    `).bind(instance.id, reason, now, instance.id, now),
    lostStartLinkStatement(env, instance.id, now),
  ];
}

/**
 * A person's start (a `chat` or `lane` launch) whose create answer was lost,
 * most often because the client went away mid-start (a phone in the
 * background, a closed tab) and the Worker stopped with it while the provider
 * still made the computer. Whichever path adopts that computer (the tick, the
 * list, a repeated start) links the launch to it here, in the adoption's batch,
 * as a repeated start always did: its join window opens and it is `joining`,
 * so the computer, still asking to join (`join_not_ready`, up to 10 minutes),
 * joins and the launch runs to its end with no client. The join hash stays the
 * one the start's claim wrote, the code the computer holds. A start cancelled
 * meanwhile is linked too, keeping `cancelled`, so its computer goes with it
 * (`failUnjoinedLaunches`). A create that answered links its own launch after
 * this (`onMade`); server copies and moves (`machine`) bind their own.
 */
function lostStartLinkStatement(env: CloudEnv, instanceId: string, now: number): D1PreparedStatement {
  return env.DB.prepare(`
    update cloud_launches set instance_id = ?,
      join_expires_at = case when state = 'making' then ? else join_expires_at end,
      state = case when state = 'making' then 'joining' else state end,
      updated_at = ?
    where instance_id is null and state in ('making', 'cancelled') and kind in ('chat', 'lane')
      and (launch_id, user_id) in (select request_id, user_id from cloud_computers where instance_id = ? and deleted_at is null)
  `).bind(instanceId, now + CLOUD_LAUNCH_JOIN_TTL_MS, now, instanceId);
}

export function groupByUser<T extends { user_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.user_id);
    if (list) list.push(row);
    else out.set(row.user_id, [row]);
  }
  return out;
}

/* ---- Accounts ---- */

/** {@link accountRules} is `paid`, as SQL on a `cloud_accounts` row. The two must say the same. */
export const PAID_RULES_SQL = "(plan = 'paid' and coalesce(stripe_status, '') <> 'past_due')";

/** `past_due` puts a paid account on free-plan rules until a paid invoice. */
export function accountRules(account: Pick<AccountRow, "plan" | "stripe_status">): "free" | "paid" {
  return account.plan === "paid" && account.stripe_status !== "past_due" ? "paid" : "free";
}

/** Which paid plan the row names (the column defaults to Plus). */
export function paidPlanOf(account: Pick<AccountRow, "paid_plan">): CloudPaidPlanId {
  return account.paid_plan === "pro" || account.paid_plan === "max" ? account.paid_plan : "plus";
}

/** Whether a move from one paid plan to another is a downgrade (it waits for the period end). */
export const isPaidDowngrade = (from: CloudPaidPlanId, to: CloudPaidPlanId): boolean => PAID_PLAN_RANK[to] < PAID_PLAN_RANK[from];

type TestFields = Pick<AccountRow, "test_plan" | "test_computers" | "test_hours_milli">;

/** Whether the account test tool has anything in force on this account (`ownerAccounts.ts`): its plan, computers or hours. */
export function hasAccountTest(account: Partial<TestFields>): boolean {
  return testPlanOf(account) != null || account.test_computers != null || account.test_hours_milli != null;
}

/** The plan the account test tool has the account act as, or null (`ownerAccounts.ts`). */
export function testPlanOf(account: Partial<TestFields>): CloudPlanId | null {
  const plan = account.test_plan;
  return plan === "free" || isPaidPlanId(plan) ? plan : null;
}

/**
 * The plan whose limits are in force: `past_due` is the free plan until a
 * paid invoice. The real plan: billing reads this. The
 * account test tool's plan reaches only the paths that ask for it
 * (`limitsPlanIdOf`, `shownPlanIdOf`).
 */
export function planIdOf(account: Pick<AccountRow, "plan" | "stripe_status" | "paid_plan">): CloudPlanId {
  return accountRules(account) === "free" ? "free" : paidPlanOf(account);
}

/** `planIdOf`, or the account test tool's plan: for limits only (outside agents), never billing. */
export function limitsPlanIdOf(account: Pick<AccountRow, "plan" | "stripe_status" | "paid_plan"> & Partial<TestFields>): CloudPlanId {
  return testPlanOf(account) ?? planIdOf(account);
}

/**
 * The plan the person sees and its features follow (sponsored cards, the
 * catalog): the bought plan, `past_due` included, or the test plan.
 */
export function shownPlanIdOf(account: Pick<AccountRow, "plan" | "paid_plan"> & Partial<TestFields>): CloudPlanId {
  return testPlanOf(account) ?? boughtPlanIdOf(account);
}

/** Free or paid rules as the person sees them: a test plan's, else `accountRules`. Never for billing. */
export function shownRulesOf(account: Pick<AccountRow, "plan" | "stripe_status"> & Partial<TestFields>): "free" | "paid" {
  const test = testPlanOf(account);
  return test ? (test === "free" ? "free" : "paid") : accountRules(account);
}

/**
 * The plan's hours this period as the limits count them: the account test
 * tool's hours, else a test plan's, else the period's own. Billing (extra
 * hours, earned draws, the period roll) keeps `included_milli`. A test plan
 * with fewer credits than the period's keeps the period's: `used_milli` is
 * the real meter, so acting as a lower plan must never stop real work or
 * spend what the person paid for. Fewer credits on purpose is `test_hours_milli`.
 */
export function includedMilliOf(account: Pick<AccountRow, "included_milli"> & Partial<TestFields>): number {
  if (account.test_hours_milli != null && account.test_hours_milli >= 0) return account.test_hours_milli;
  const test = testPlanOf(account);
  return test ? Math.max(CLOUD_PLANS[test].includedMilli, account.included_milli) : account.included_milli;
}

/** The plan the person pays for, `past_due` included. */
export function boughtPlanIdOf(account: Pick<AccountRow, "plan" | "paid_plan">): CloudPlanId {
  return account.plan === "paid" ? paidPlanOf(account) : "free";
}

/**
 * Pro and Max are sold only once their Stripe prices are set
 * (`scripts/stripe-setup.mjs`). Extra disk is no longer sold (Pricing v2):
 * each size has its own disk maximum instead of a disk the account shares.
 */
export function cloudOffers(env: Pick<CloudEnv, "STRIPE_PLAN_PRICE_ID" | "STRIPE_PRO_PRICE_ID" | "STRIPE_MAX_PRICE_ID">): CloudOffers {
  const pro = Boolean(env.STRIPE_PLAN_PRICE_ID?.trim() && env.STRIPE_PRO_PRICE_ID?.trim());
  return { pro, max: pro && Boolean(env.STRIPE_MAX_PRICE_ID?.trim()) };
}

/**
 * How many cloud computers the account may have, asleep or not (Pricing v2).
 * The plan it pays for, so a `past_due` account keeps its plan's limit while
 * Stripe still tries the card (it is never cleaned either, `cleanupPlanOf`),
 * and a downgrade waiting for the period end keeps the bought plan's limit
 * until then: the person paid for it. Going over the cheaper plan at the
 * switch is the downgrade's cleanup (`planCleanup.ts`).
 */
export function computerLimitOf(account: Pick<AccountRow, "plan" | "paid_plan"> & Partial<TestFields>): number {
  if (account.test_computers != null && account.test_computers >= 0) return account.test_computers;
  return CLOUD_PLANS[computerLimitPlanOf(account)].computerLimit;
}

/** The plan whose computer limit holds now (`computerLimitOf`): the bought plan, until the period ends, or the test plan. */
export function computerLimitPlanOf(account: Pick<AccountRow, "plan" | "paid_plan"> & Partial<TestFields>): CloudPlanId {
  return shownPlanIdOf(account);
}

/**
 * SQL for how many computers count toward the computer limit, as a scalar
 * subquery for the account named by `userIdSql` (a `?` or a column), and the
 * `binds` for its other `?`s, in order after `userIdSql`'s own. `moveFrom` is
 * a computer to leave out (a move's source: the move replaces it); `cutoff`
 * is the reservation cutoff (`now - PENDING_TIMEOUT_MS`).
 * Every computer not deleted counts, asleep, stopped or failed (the person
 * frees or deletes it), and so does a reservation still being made, so two
 * creates at once can't both take the last slot. A reservation older than
 * `PENDING_TIMEOUT_MS` stops counting (the tick adopts or drops it), so a
 * lost create never holds a slot. A move's source and its new computer count
 * once while the move runs: the source is left out only while its new
 * computer counts, so a move whose reservation timed out counts its source
 * again at once, not when the tick cleans it up. Once `endMoves` ends a move
 * that ran past `MOVE_GRACE_MS`, both count.
 *
 * A `moveFrom` is a move's own check: it leaves out its own source (and
 * another move's new computer from that same source, so a second move of one
 * computer answers `computer_busy`, not the limit), and the source of every
 * other move still running counts too. A
 * move's source may outlive the move (the desktop never deletes it), so two
 * moves at once from an account at its limit must not both pass: the second
 * sees the first's pair as two and meets the limit.
 */
export function accountComputerCountSql(userIdSql: string, { moveFrom = null, cutoff, hideMacs = false }: { moveFrom?: string | null; cutoff: number; hideMacs?: boolean }): { sql: string; binds: unknown[] } {
  const counts = (alias: string) => `(${alias}.instance_id not like '${PENDING_PREFIX}%' or ${alias}.created_at > ?)`;
  const moveSources = moveFrom != null;
  return {
    sql: `(select count(*) from cloud_computers cc where cc.user_id = ${userIdSql} and cc.deleted_at is null and cc.instance_id <> ?`
      // A move's own check leaves out another move of the same source too, so that one answers `computer_busy`.
      + (moveSources
        ? " and (cc.moving_from is null or cc.moving_from <> ?)"
        : ` and not exists (select 1 from cloud_computers cm where cm.moving_from = cc.instance_id and cm.deleted_at is null and ${counts("cm")})`)
      + ` and ${counts("cc")}`
      // A Mac the switch no longer shows this account doesn't count (`macReaches`): it holds only its drive.
      + (hideMacs ? " and cc.type <> 'mac'" : "")
      // A launch's Mac that waits only for its delete (`deleteLaunchComputer`) holds no place.
      + " and cc.mac_delete_after_save_at is null"
      + ")",
    binds: moveSources ? [moveFrom, moveFrom, cutoff] : ["", cutoff, cutoff],
  };
}

/** Whether `computer` (not deleted) counts toward the limit: made, or a reservation still being made. */
const countsTowardLimit = (computer: Pick<ComputerRow, "instance_id" | "created_at">, now: number): boolean =>
  !isPendingId(computer.instance_id) || computer.created_at > now - PENDING_TIMEOUT_MS;

/** The computers `computers` (one account's, not deleted) count toward the limit; as `accountComputerCountSql` with nothing left out. */
export function countedComputers(all: Pick<ComputerRow, "instance_id" | "moving_from" | "created_at" | "type" | "mac_delete_after_save_at">[], now: number, { hideMacs = false }: { hideMacs?: boolean } = {}): number {
  const computers = all.filter((computer) => computer.mac_delete_after_save_at == null && (!hideMacs || computer.type !== "mac"));
  const moving = new Set(computers.filter((computer) => computer.moving_from != null && countsTowardLimit(computer, now)).map((computer) => computer.moving_from));
  return computers.filter((computer) => !moving.has(computer.instance_id) && countsTowardLimit(computer, now)).length;
}

/**
 * How many computers count toward the account's limit now. `moveFrom` is a
 * move's own check: that source is left out and other moves' sources count
 * (`accountComputerCountSql` with `moveFrom`).
 */
export async function accountComputerCount(env: CloudDb, userId: string, now: number, moveFrom: string | null = null, hideMacs = false): Promise<number> {
  const count = accountComputerCountSql("?", { moveFrom, cutoff: now - PENDING_TIMEOUT_MS, hideMacs });
  const row = await env.DB.prepare(`select ${count.sql} as n`).bind(userId, ...count.binds).first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * How long a move's source may stay without counting toward the disk. The
 * desktop deletes it when the files are across (at most about 45 minutes); one
 * still there after this counts again, so a move can't keep two copies free.
 */
export const MOVE_GRACE_MS = 2 * 60 * 60_000;

/**
 * SQL for the free share of a cost: `costSql` when the account named by
 * `userIdSql` (a `?` or a column) is on free-plan rules now, else 0. Stamps
 * each stretch with the plan it ran on, for the owner's cap on free use.
 */
export function freeShareSql(userIdSql: string, costSql: string): string {
  return `case when exists (select 1 from cloud_accounts where user_id = ${userIdSql} and ${PAID_RULES_SQL}) then 0 else ${costSql} end`;
}

/**
 * SQL for the disk an account's computers hold now, as a scalar subquery for
 * the account named by `userIdSql` (a `?` or a column). A move's source is
 * left out while its move runs (`moving_from`). With `except`, it takes one
 * more `?`: an instance to leave out (a move about to start, or a computer
 * about to change size). `billable` counts only disk the provider made: a
 * create or copy not yet adopted (`pending:`) counts nothing, and a computer
 * whose grow it hasn't confirmed (`disk_reserved_at`) counts its confirmed size.
 */
export function accountDiskSql(userIdSql: string, options: { except?: boolean; billable?: boolean } = {}): string {
  const disk = options.billable ? "case when dc.disk_reserved_at is null then dc.disk_gb else coalesce(dc.disk_confirmed_gb, dc.disk_gb) end" : "dc.disk_gb";
  return `(select coalesce(sum(${disk}), 0) from cloud_computers dc where dc.user_id = ${userIdSql} and dc.deleted_at is null`
    // A Mac's drive comes with the Mac (its minute price); it is no disk of the plan.
    + " and dc.type <> 'mac'"
    + " and not exists (select 1 from cloud_computers dm where dm.moving_from = dc.instance_id and dm.deleted_at is null)"
    + `${options.billable ? ` and dc.instance_id not like '${PENDING_PREFIX}%'` : ""}${options.except ? " and dc.instance_id <> ?" : ""})`;
}

/** The disk `computers` (one account's, not deleted) count toward the plan; as `accountDiskSql`. */
export function countedDiskGb(computers: Pick<ComputerRow, "instance_id" | "disk_gb" | "moving_from" | "type">[]): number {
  const moving = new Set(computers.map((computer) => computer.moving_from).filter((id) => id != null));
  return computers.reduce((sum, computer) => (moving.has(computer.instance_id) || computer.type === "mac" ? sum : sum + computer.disk_gb), 0);
}

/** Disk the account's computers hold now, reservations included; `except` leaves one computer out. */
export async function accountDiskGb(env: CloudDb, userId: string, except = ""): Promise<number> {
  const row = await env.DB.prepare(`select ${accountDiskSql("?", { except: true })} as gb`)
    .bind(userId, except).first<{ gb: number }>();
  return row?.gb ?? 0;
}

export type DiskDayAccount = Pick<AccountRow, "user_id" | "plan" | "stripe_status">;

/**
 * Raises today's peak disk for the account to what its computers hold now.
 * Run once the provider has made every change that adds disk (a reservation
 * alone counts nothing), after every plan change, and when a move runs past
 * `MOVE_GRACE_MS`; the daily run writes each day's starting row. The rows
 * feed the owner's cost report only: there is no account-wide disk and no
 * extra disk since Pricing v2, so `plan_gb` and `billable` are always 0 (the
 * columns stay for the days billed before). A day counts as free use (`free`)
 * only if the account was on free rules at every write, so a paid account
 * that drops to free mid-day doesn't charge its paid peak to free use.
 */
export function diskDayStatement(env: CloudDb, account: DiskDayAccount, now: number): D1PreparedStatement {
  return env.DB.prepare(`
    insert into cloud_disk_days (user_id, day, peak_gb, plan_gb, billable, free)
    values (?, ?, ${accountDiskSql("?", { billable: true })}, 0, 0, ?)
    on conflict (user_id, day) do update set
      peak_gb = max(peak_gb, excluded.peak_gb),
      billable = 0,
      free = min(free, excluded.free)
  `).bind(account.user_id, utcDay(now), account.user_id, accountRules(account) === "free" ? 1 : 0);
}

/*
 * ---- Earned hours (migration 0026, `referrals.ts`) ----
 *
 * Order of use in a period: the plan's hours, then earned hours, then paid
 * extra hours. A period draws from earned hours only what it used past the
 * plan's hours and past the extra hours already billed or owed in it (a grant
 * that lands after extra hours were billed covers only what comes next, so
 * nothing is both billed and drawn). The draw is live while the period runs
 * and is settled into `earned_used_milli` when the period ends
 * (`startFreshPeriod`). Earned hours never expire.
 */

type EarnedAccount = Pick<AccountRow, "plan" | "stripe_status" | "included_milli" | "extra_reported_milli" | "extra_owed_milli" | "earned_granted_milli" | "earned_used_milli">;

/** Earned hours this period may draw from: every grant minus what ended periods drew. */
export function earnedBalanceMilli(account: Pick<AccountRow, "earned_granted_milli" | "earned_used_milli">): number {
  return Math.max(0, account.earned_granted_milli - account.earned_used_milli);
}

/** Extra hours this period already billed or owes: never drawn from earned hours. Only paid rules bill them. */
function billedExtraMilli(account: Pick<AccountRow, "plan" | "stripe_status" | "extra_reported_milli" | "extra_owed_milli">): number {
  return accountRules(account) === "paid" ? Math.max(account.extra_reported_milli, account.extra_owed_milli, 0) : 0;
}

/** What this period draws from earned hours with `liveUsed` used. */
export function earnedDrawMilli(account: EarnedAccount, liveUsed: number): number {
  const pastPlan = Math.max(0, liveUsed - account.included_milli);
  return Math.min(earnedBalanceMilli(account), Math.max(0, pastPlan - billedExtraMilli(account)));
}

/** Earned hours left now. */
export function earnedLeftMilli(account: EarnedAccount, liveUsed: number): number {
  return earnedBalanceMilli(account) - earnedDrawMilli(account, liveUsed);
}

/**
 * {@link earnedDrawMilli} as SQL on a `cloud_accounts` row with its settled
 * `used_milli`, for the statement that ends a period.
 */
const EARNED_DRAW_SQL = `min(max(0, earned_granted_milli - earned_used_milli), max(0, used_milli - included_milli - (case
  when ${PAID_RULES_SQL} then max(extra_reported_milli, extra_owed_milli, 0) else 0 end)))`;

/** The hours past the plan's that extra hours bill: what earned hours don't cover. */
export function extraUsedMilli(account: EarnedAccount, liveUsed: number): number {
  return Math.max(0, liveUsed - account.included_milli - earnedDrawMilli(account, liveUsed));
}

/** Extra hours already used: what is still billed once the switch goes off. */
export function extraOwedMilli(account: AccountRow, liveUsed: number): number {
  return Math.max(account.extra_owed_milli, extraUsedMilli(account, liveUsed), 0);
}

export function extraActive(account: AccountRow): boolean {
  return accountRules(account) === "paid" && account.extra_enabled === 1;
}

/** `extraActive` as the limits see it: a test Free plan has no extra hours. Never for billing. */
export function extraActiveForLimits(account: AccountRow): boolean {
  return extraActive(account) && testPlanOf(account) !== "free";
}

/**
 * Earned hours left as the limits count them: `earnedLeftMilli` against the
 * hours in force (`includedMilliOf`). The same as it with no test.
 */
export function earnedLeftForLimits(account: AccountRow, liveUsed: number): number {
  const pastPlan = Math.max(0, liveUsed - includedMilliOf(account));
  return earnedBalanceMilli(account) - Math.min(earnedBalanceMilli(account), Math.max(0, pastPlan - billedExtraMilli(account)));
}

/** Live hours used in thousandths: settled plus every running stretch. */
export function liveUsedMilli(account: AccountRow, computers: ComputerRow[], now: number): number {
  return computers.reduce((sum, computer) => sum + liveMilli(computer, now), account.used_milli);
}

/** Out once the plan's hours and every earned hour are used, unless extra hours are on. */
export function isOutOfHours(account: AccountRow, liveUsed: number): boolean {
  return !extraActiveForLimits(account) && liveUsed >= includedMilliOf(account) && earnedLeftForLimits(account, liveUsed) <= 0;
}

/**
 * An account with no free plan: refused it (`free_refused_at`, one free plan
 * per computer) or held by the GitHub rules (`free_github_hold`). Its free
 * hours are 0, and once its earned hours are used it runs nothing, Small
 * computers included (`isOutOfHoursFor`).
 */
export function hasNoFreePlan(account: Pick<AccountRow, "plan" | "free_refused_at" | "free_github_hold">): boolean {
  return account.plan === "free" && (account.free_refused_at != null || account.free_github_hold != null);
}

/**
 * Whether a computer at `multiplierMilli` may not run for lack of hours
 * (Pricing v2): only sizes that use hours stop at 0 hours, and a Small
 * computer keeps working, except on an account with no free plan
 * (`hasNoFreePlan`), which runs nothing once it is out.
 */
export function isOutOfHoursFor(account: AccountRow, liveUsed: number, multiplierMilli: number): boolean {
  return isOutOfHours(account, liveUsed) && (usesHours(multiplierMilli) || hasNoFreePlan(account));
}

/** Whole percent of the included hours used; extra hours can pass 100. */
export function percentUsed(account: AccountRow, liveUsed: number): number {
  const included = includedMilliOf(account);
  if (included <= 0) return 100;
  return Math.floor((liveUsed * 100) / included);
}

/**
 * Whole percent of everything this period may use before it runs out: the
 * plan's hours and the earned hours it can draw. What the 80% and 95%
 * warnings read, so earned hours push them back.
 */
export function allowancePercentUsed(account: AccountRow, liveUsed: number): number {
  const allowance = includedMilliOf(account) + earnedBalanceMilli(account);
  if (allowance <= 0) return 100;
  return Math.floor((liveUsed * 100) / allowance);
}

export function hoursState(account: AccountRow, liveUsed: number): CloudHoursState {
  if (isOutOfHours(account, liveUsed)) return "zero";
  const percent = allowancePercentUsed(account, liveUsed);
  if (percent >= 95) return "warn95";
  if (percent >= 80) return "warn80";
  return "none";
}

/** Gets the account, creating it (free) on first use and rolling a due period. */
export async function loadAccount(env: CloudEnv, userId: string, now: number): Promise<AccountRow> {
  let account = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId).first<AccountRow>();
  if (!account) {
    const period = freePeriodFor(now);
    await env.DB.prepare(`
      insert or ignore into cloud_accounts (user_id, plan, included_milli, period_start, period_end, created_at, updated_at)
      values (?, 'free', ?, ?, ?, ?, ?)
    `).bind(userId, FREE_INCLUDED_MILLI, period.start, period.end, now, now).run();
    account = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId).first<AccountRow>();
    if (!account) throw new Error("cloud account row missing after insert");
    // Only on the account's first appearance, and only while the owner has testers waiting.
    if (account.created_at === now) await claimTesterInvites(env, userId, now);
  }
  return raiseFreeHours(env, await rollPeriodIfDue(env, account, now), now);
}

/**
 * The owner's lists of testers by email: the ADE Cloud iPhone's beta
 * (`phoneBeta.ts`) and the DAEX Cloud Mac's (`macSwitch.ts`). Each is a pair
 * of tables of one shape: the accounts on it (`user_id`, the `email` the
 * owner typed, `added_at`) and the emails no account had yet
 * (`email`, `added_at`, `checked_at`). One mechanism adds, claims, retries
 * and removes for both (`handleOwnerTesterList` in `phoneBeta.ts`).
 */
export type TesterList = {
  /** The accounts on the list. A constant, never input: it is put in the SQL. */
  table: "cloud_phone_beta" | "cloud_mac_testers";
  /** The emails waiting for an account. */
  pendingTable: "cloud_phone_beta_pending" | "cloud_mac_testers_pending";
  /** The log and Sentry name of its events (`cloud.<event>_claimed`). */
  event: "phone_beta" | "mac_tester";
};

export const PHONE_TESTERS: TesterList = { table: "cloud_phone_beta", pendingTable: "cloud_phone_beta_pending", event: "phone_beta" };
export const MAC_TESTERS: TesterList = { table: "cloud_mac_testers", pendingTable: "cloud_mac_testers_pending", event: "mac_tester" };
const TESTER_LISTS: readonly TesterList[] = [PHONE_TESTERS, MAC_TESTERS];

/**
 * Puts `userId` on a tester list, keeping `email` (the address the owner
 * typed) when one is given and the one it had otherwise. Shared by the
 * owner's add, a waiting email's claim and its hourly retry. `whilePending`:
 * a claim adds only while that waiting email is still there, in the same
 * write, so an owner's remove during the Clerk lookup holds. The phone row's
 * `provider` is the tester's own pick (`phones.ts`): never set here.
 */
export function testerAddStatement(db: D1Database, list: TesterList, userId: string, email: string | null, now: number, { whilePending = false }: { whilePending?: boolean } = {}): D1PreparedStatement {
  const upsert = `on conflict(user_id) do update set email = coalesce(excluded.email, ${list.table}.email)`;
  return whilePending
    ? db.prepare(`insert into ${list.table} (user_id, email, added_at) select ?, ?, ? from ${list.pendingTable} where email = ? ${upsert}`)
      .bind(userId, email, now, email)
    : db.prepare(`insert into ${list.table} (user_id, email, added_at) values (?, ?, ?) ${upsert}`).bind(userId, email, now);
}

/**
 * The owner adds testers by email, before or after they sign up. An email no
 * ADE account had yet waits in its list's pending table; the account that
 * first appears with it moves onto the list here. Its email is read from
 * Clerk once, and only while some email waits on some list, so an account
 * read never asks Clerk. Best effort: a failure leaves the email waiting and
 * reports it; the owner check asks Clerk again for each waiting email
 * (`resolvePendingTesters` in `phoneBeta.ts`), so a failed read or an
 * address verified later still lands.
 */
async function claimTesterInvites(env: CloudEnv, userId: string, now: number): Promise<void> {
  try {
    const waitingLists: TesterList[] = [];
    for (const list of TESTER_LISTS) {
      // A list whose table isn't there yet (a Worker ahead of its migration) is skipped, never a failed sign-up.
      const waiting = await env.DB.prepare(`select 1 as waiting from ${list.pendingTable} limit 1`).first<{ waiting: number }>().catch((error: unknown) => {
        reportCloudFailure("cloud.tester_list_unreadable", { list: list.event, message: error instanceof Error ? error.message : "unknown" });
        return null;
      });
      if (waiting) waitingLists.push(list);
    }
    if (!waitingLists.length) return;
    const user = await readClerkUser(env, userId);
    const emails = (user?.emails ?? []).map((email) => email.trim().toLowerCase()).filter(Boolean);
    if (!emails.length) return;
    for (const list of waitingLists) {
      const found = await env.DB.prepare(`select email from ${list.pendingTable} where email in (select value from json_each(?)) limit 1`)
        .bind(JSON.stringify(emails)).first<{ email: string }>();
      if (!found) continue;
      await env.DB.batch([
        testerAddStatement(env.DB, list, userId, found.email, now, { whilePending: true }),
        env.DB.prepare(`delete from ${list.pendingTable} where email = ?`).bind(found.email),
      ]);
      logCloud(`cloud.${list.event}_claimed`, { userId });
    }
  } catch (error) {
    reportCloudFailure("cloud.phone_beta_claim_failed", { userId, message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * A free period that began on fewer hours than the free plan has now (a
 * release raised them, as Cloud 7 did from 50 to 100) gets the new number at
 * once: more hours never hurt, and the plan line and the hours line then
 * agree. Only an account with the free plan's hours: one refused them or held
 * by the GitHub rules has 0 and keeps it. Its hour warnings clear: they
 * were for the smaller number. Paid periods keep their own hours
 * (`old_plan_terms`). Held to the row it read, so a refusal written meanwhile
 * wins.
 */
async function raiseFreeHours(env: CloudEnv, account: AccountRow, now: number): Promise<AccountRow> {
  if (account.plan !== "free" || account.free_refused_at != null || account.free_github_hold != null) return account;
  if (account.included_milli <= 0 || account.included_milli >= FREE_INCLUDED_MILLI) return account;
  const raised = await env.DB.prepare(`
    update cloud_accounts set included_milli = ?,
      warned_80_at = null, warned_95_at = null, warned_zero_at = null, hours_restored_at = case when warned_zero_at is not null then ? else hours_restored_at end, updated_at = ?
    where user_id = ? and plan = 'free' and free_refused_at is null and free_github_hold is null and included_milli = ? and period_start = ?
  `).bind(FREE_INCLUDED_MILLI, now, now, account.user_id, account.included_milli, account.period_start).run();
  if ((raised.meta?.changes ?? 0) !== 1) return account;
  logCloud("cloud.free_hours_raised", { userId: account.user_id, from: account.included_milli, to: FREE_INCLUDED_MILLI });
  return {
    ...account,
    included_milli: FREE_INCLUDED_MILLI,
    warned_80_at: null,
    warned_95_at: null,
    warned_zero_at: null,
    hours_restored_at: account.warned_zero_at != null ? now : account.hours_restored_at,
    updated_at: now,
  };
}

/** `included: "free"`: the free plan's hours, which an account refused the free plan doesn't get (`freePlan.ts`). */
type FreshPeriod = { plan: "free" | "paid"; start: number; end: number; included: "free" | number };

/**
 * Settles what's open into the period that's ending, then starts `next`,
 * resetting warnings. What the ending period drew from earned hours is
 * settled in the same batch, once: the statement is held to the period it
 * read, so two rolls racing each other draw once. `stashEarnedDraw` keeps that
 * draw aside too, for a failed payment whose period may still be restored.
 * `heldToPeriod` (a roll): the start itself is held to the period read too, so
 * a second roll of the same period changes nothing (it would wipe what the new
 * period used since), and the row is answered as it is after the batch.
 */
async function startFreshPeriod(
  env: CloudEnv,
  account: AccountRow,
  next: FreshPeriod,
  now: number,
  alongside: D1PreparedStatement[] = [],
  options: { stashEarnedDraw?: boolean; heldToPeriod?: boolean } = {},
): Promise<AccountRow> {
  const computers = await listComputers(env, account.user_id);
  const statements: D1PreparedStatement[] = [];
  // Each held to the row as read: a stop or a price move that charged the stretch since (a request, the
  // Mac tick beside the minute tick) is never charged again, and its new stretch isn't restarted.
  // Open stretches restart at the boundary (a free update window keeps its future start); a Mac's at its last whole minute charged.
  for (const computer of computers) {
    if (computer.awake_since == null || computer.awake_since > now) continue;
    const guard = statusGuard(computer);
    statements.push(
      ...settleStatements(env, computer, now, guard, { partial: true }),
      env.DB.prepare(`
        update cloud_computers set awake_since = case when provider = 'nomac' then awake_since + ((cast(? as integer) - awake_since) / 60000) * 60000 else ? end
        where instance_id = ? and ${guard.sql}
      `).bind(now, now, computer.instance_id, ...guard.binds),
    );
  }
  // A running credits phone's minutes its provider hasn't billed yet go into the ending period, at its time
  // so far, before the earned draw reads `used_milli`; its later answers add nothing to the new period
  // (`phoneCreditStatements` counts a phone only in the period it started). Held to the period read, so
  // two racing rolls add them once; the phones' marks only grow.
  const phonePeriod = [account.user_id, account.period_start] as const;
  const phoneMilliAt = phoneCreditMilliAtSql(now);
  statements.push(env.DB.prepare(`
    update cloud_accounts set used_milli = used_milli + coalesce((
      select sum(max(0, ${phoneMilliAt} - credited_milli)) from cloud_phones
      where user_id = ? and state = 'live' and credits = 1 and created_at >= ?
    ), 0)
    where user_id = ? and period_start = ?
  `).bind(...phonePeriod, ...phonePeriod));
  statements.push(env.DB.prepare(`
    update cloud_phones set credited_milli = max(credited_milli, ${phoneMilliAt})
    where user_id = ? and state = 'live' and credits = 1 and created_at >= ?
      and exists (select 1 from cloud_accounts where user_id = ? and period_start = ?)
  `).bind(...phonePeriod, ...phonePeriod));
  // After the settles above, before `used_milli` resets below; both columns read the row as it was.
  statements.push(env.DB.prepare(`
    update cloud_accounts set earned_used_milli = earned_used_milli + ${EARNED_DRAW_SQL}
      ${options.stashEarnedDraw ? `, past_due_earned_milli = ${EARNED_DRAW_SQL}` : ""}
    where user_id = ? and period_start = ?
  `).bind(account.user_id, account.period_start));
  const restored = account.warned_zero_at != null ? now : account.hours_restored_at;
  // A refusal written since `account` was read still holds: the free hours are read from the row.
  const included = next.included === "free" ? `case when free_refused_at is not null or free_github_hold is not null then 0 else ${FREE_INCLUDED_MILLI} end` : "?";
  statements.push(env.DB.prepare(`
    update cloud_accounts set plan = ?, included_milli = ${included},
      used_milli = 0, period_start = ?, period_end = ?, old_plan_terms = 0,
      warned_80_at = null, warned_95_at = null, warned_zero_at = null, hours_restored_at = ?, updated_at = ?
    where user_id = ?${options.heldToPeriod ? " and period_start = ?" : ""}
  `).bind(next.plan, ...(next.included === "free" ? [] : [next.included]), next.start, next.end, restored, now, account.user_id,
    ...(options.heldToPeriod ? [account.period_start] : [])));
  // The links of chats to phones before the new period (`cloud_phone_chats`): `chatUse` reads the current one only.
  statements.push(env.DB.prepare(`
    delete from cloud_phone_chats where user_id = ?
      and phone_id in (select phone_id from cloud_phones where user_id = ? and created_at < ?)
  `).bind(account.user_id, account.user_id, next.start));
  // One batch: a retry decides from these columns, so half of a change could never be finished.
  await env.DB.batch([...statements, ...alongside]);
  if (options.heldToPeriod) {
    // This roll's start, or the one that started the next period first.
    const current = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(account.user_id).first<AccountRow>();
    if (!current) throw new Error("cloud account row missing after a period start");
    return current;
  }
  const after = await env.DB.prepare("select earned_used_milli, past_due_earned_milli, included_milli from cloud_accounts where user_id = ?")
    .bind(account.user_id).first<Pick<AccountRow, "earned_used_milli" | "past_due_earned_milli" | "included_milli">>();
  // The batch just wrote this row.
  if (!after) throw new Error("cloud account row missing after a period start");
  return {
    ...account,
    plan: next.plan,
    included_milli: after.included_milli,
    earned_used_milli: after.earned_used_milli,
    past_due_earned_milli: after.past_due_earned_milli,
    used_milli: 0,
    period_start: next.start,
    period_end: next.end,
    old_plan_terms: 0,
    warned_80_at: null,
    warned_95_at: null,
    warned_zero_at: null,
    hours_restored_at: restored,
    updated_at: now,
  };
}

/**
 * Free periods (and a paid plan cancelled at its end) roll here. A paid
 * renewal waits for the Stripe webhook so its dates come from Stripe.
 */
export async function rollPeriodIfDue(env: CloudEnv, account: AccountRow, now: number): Promise<AccountRow> {
  if (account.period_end > now) return account;
  const cancelled = account.plan === "paid" && account.cancel_at_period_end === 1;
  if (accountRules(account) === "paid" && !cancelled) return account;
  const period = freePeriodFor(now);
  // `past_due` stays a paid account underneath: only a cancel ends the plan here.
  const nextPlan = cancelled ? "free" : account.plan === "paid" ? "paid" : "free";
  // The cancel ends only with this roll's free period: a roll that lost to another, or to a new plan, changes nothing.
  return startFreshPeriod(env, account, { plan: nextPlan, start: period.start, end: period.end, included: "free" }, now, cancelled ? [
    env.DB.prepare("update cloud_accounts set cancel_at_period_end = 0, extra_enabled = 0, stripe_status = null, updated_at = ? where user_id = ? and cancel_at_period_end = 1 and plan = 'free'")
      .bind(now, account.user_id),
  ] : [], { heldToPeriod: true });
}

export type CloudPlanChange = {
  plan?: "free" | "paid";
  /** Which paid plan the subscription's plan item is. */
  paidPlan?: CloudPaidPlanId;
  periodStart?: number;
  periodEnd?: number;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  stripeStatus?: string | null;
  cancelAtPeriodEnd?: boolean;
  extraEnabled?: boolean;
};

type PlanTransition = {
  kind: "past_due" | "restored_same_period" | "restored_new_period" | "to_paid" | "to_free" | "renewal";
  next: FreshPeriod;
};

/** Which fresh period a plan change starts, or null when it starts none. */
function planTransition(
  account: AccountRow,
  change: CloudPlanChange,
  state: { nextPlan: "free" | "paid"; nextPaidPlan: CloudPaidPlanId; wasPastDue: boolean; isPastDue: boolean; now: number },
): PlanTransition | null {
  const { nextPlan, nextPaidPlan, wasPastDue, isPastDue, now } = state;
  const paidIncluded = CLOUD_PLANS[nextPaidPlan].includedMilli;
  const free = freePeriodFor(now);
  if (!wasPastDue && isPastDue && account.plan === "paid") {
    return { kind: "past_due", next: { plan: "paid", start: free.start, end: free.end, included: "free" } };
  }
  if (wasPastDue && !isPastDue && nextPlan === "paid") {
    const stashEnd = account.past_due_period_end;
    const end = change.periodEnd ?? stashEnd ?? free.end;
    return stashEnd != null && stashEnd > now && end === stashEnd
      // The same period comes back with the hours it had when the payment failed (an upgrade
      // mid-period changed them); a stash from before that column falls back to the plan's.
      ? { kind: "restored_same_period", next: { plan: "paid", start: change.periodStart ?? account.period_start, end, included: account.past_due_included_milli ?? CLOUD_PLANS[nextPaidPlan].includedMilli } }
      : { kind: "restored_new_period", next: { plan: "paid", start: change.periodStart ?? now, end, included: paidIncluded } };
  }
  if (account.plan === "free" && nextPlan === "paid") {
    return { kind: "to_paid", next: { plan: "paid", start: change.periodStart ?? now, end: change.periodEnd ?? free.end, included: paidIncluded } };
  }
  if (account.plan === "paid" && nextPlan === "free") {
    return { kind: "to_free", next: { plan: "free", start: free.start, end: free.end, included: "free" } };
  }
  if (nextPlan === "paid" && change.periodStart !== undefined && change.periodStart !== account.period_start && !isPastDue) {
    return { kind: "renewal", next: { plan: "paid", start: change.periodStart, end: change.periodEnd ?? account.period_end, included: paidIncluded } };
  }
  return null;
}

/**
 * The one place a plan changes; the Stripe webhook calls this. Fields left out
 * keep their value. Free to paid and paid to free each start fresh hours, a
 * renewal (a new `periodStart`) starts the plan's fresh hours, `past_due`
 * drops to free rules with fresh hours and turns extra hours off, and a later
 * paid invoice restores what the account had used if the same period is still
 * running. Plus to Pro gives Pro's hours now and keeps the hours used; Pro to
 * Plus waits for the next period (`paid_plan_next`).
 */
export async function applyCloudPlanChange(env: CloudEnv, userId: string, change: CloudPlanChange, now = Date.now()): Promise<AccountRow> {
  const account = await loadAccount(env, userId, now);
  const nextPlan = change.plan ?? account.plan;
  const nextStripeStatus = change.stripeStatus === undefined ? account.stripe_status : change.stripeStatus;
  const wasPastDue = account.stripe_status === "past_due";
  const isPastDue = nextStripeStatus === "past_due";
  const currentPaidPlan = paidPlanOf(account);
  const requestedPaidPlan = change.paidPlan ?? currentPaidPlan;
  // A downgrade waits for the next period: the person paid for the higher plan's hours and disk until then.
  const newPeriod = change.periodStart !== undefined && change.periodStart !== account.period_start;
  const deferDowngrade = account.plan === "paid" && nextPlan === "paid" && !wasPastDue && !isPastDue
    && isPaidDowngrade(currentPaidPlan, requestedPaidPlan) && !newPeriod;
  const nextPaidPlan: CloudPaidPlanId = deferDowngrade ? currentPaidPlan : requestedPaidPlan;
  /** A new billing period: nothing is reported or owed in it yet. */
  const clearExtraReports: Array<[keyof AccountRow, unknown]> = [["extra_reported_milli", 0], ["extra_owed_milli", 0]];

  const extras: Array<[keyof AccountRow, unknown]> = [];
  if (change.stripeCustomerId !== undefined) extras.push(["stripe_customer_id", change.stripeCustomerId]);
  if (change.stripeSubscriptionId !== undefined) extras.push(["stripe_subscription_id", change.stripeSubscriptionId]);
  if (change.stripeStatus !== undefined) extras.push(["stripe_status", change.stripeStatus]);
  if (change.cancelAtPeriodEnd !== undefined) extras.push(["cancel_at_period_end", change.cancelAtPeriodEnd ? 1 : 0]);
  if (nextPaidPlan !== account.paid_plan) extras.push(["paid_plan", nextPaidPlan]);
  if (deferDowngrade) {
    if (account.paid_plan_next !== requestedPaidPlan) extras.push(["paid_plan_next", requestedPaidPlan]);
  } else if ((change.paidPlan !== undefined || nextPlan === "free") && account.paid_plan_next != null) {
    // The new period began, the person went back to the higher plan, or the plan ended.
    extras.push(["paid_plan_next", null]);
  }

  const transition = planTransition(account, change, { nextPlan, nextPaidPlan, wasPastDue, isPastDue, now });
  if (transition?.kind === "past_due") {
    // Read before the fresh start replaces them: a later paid invoice restores these.
    const stashUsed = liveUsedMilli(account, await listComputers(env, userId), now);
    const stashPeriodEnd = change.periodEnd ?? account.period_end;
    // Extra hours go off here, but what was already used is still owed.
    const owed = extraActive(account) ? extraOwedMilli(account, stashUsed) : account.extra_owed_milli;
    extras.push(["past_due_used_milli", stashUsed], ["past_due_period_end", stashPeriodEnd], ["past_due_included_milli", account.included_milli], ["extra_enabled", 0], ["extra_owed_milli", owed]);
  }
  const updates: D1PreparedStatement[] = [];
  switch (transition?.kind) {
    case "restored_same_period":
      updates.push(env.DB.prepare("update cloud_accounts set used_milli = ? where user_id = ?").bind(account.past_due_used_milli ?? 0, userId));
      // The restored hours draw from earned hours again when this period ends, so what the cut drew comes back.
      updates.push(env.DB.prepare("update cloud_accounts set earned_used_milli = max(0, earned_used_milli - coalesce(past_due_earned_milli, 0)), past_due_earned_milli = null where user_id = ?").bind(userId));
      extras.push(["past_due_used_milli", null], ["past_due_period_end", null], ["past_due_included_milli", null], ["billing_restored_at", now]);
      break;
    case "restored_new_period":
      extras.push(...clearExtraReports, ["past_due_used_milli", null], ["past_due_period_end", null], ["past_due_included_milli", null], ["past_due_earned_milli", null], ["billing_restored_at", now]);
      break;
    case "to_paid":
    case "renewal":
      extras.push(...clearExtraReports);
      break;
    case "to_free":
      extras.push(["extra_enabled", 0]);
      break;
  }
  // An upgrade, or back to the higher plan, inside a running period (no new period start): the
  // hours used stay, and the plan's hours change now. An upgrade at 0 hours
  // gives hours back, so the warnings start over.
  if (!transition && nextPlan === "paid" && account.plan === "paid" && !isPastDue && nextPaidPlan !== account.paid_plan) {
    const included = CLOUD_PLANS[nextPaidPlan].includedMilli;
    extras.push(["included_milli", included]);
    if (included > account.included_milli) {
      extras.push(["warned_80_at", null], ["warned_95_at", null], ["warned_zero_at", null]);
      if (account.warned_zero_at != null) extras.push(["hours_restored_at", now]);
    }
  }

  if (change.extraEnabled !== undefined && nextPlan === "paid" && !isPastDue) extras.push(["extra_enabled", change.extraEnabled ? 1 : 0]);
  if (extras.length) {
    const sets = extras.map(([column]) => `${column} = ?`).join(", ");
    updates.push(env.DB.prepare(`update cloud_accounts set ${sets}, updated_at = ? where user_id = ?`)
      .bind(...extras.map(([, value]) => value), now, userId));
  }
  if (transition) {
    await startFreshPeriod(env, account, transition.next, now, updates, { stashEarnedDraw: transition.kind === "past_due" });
  }
  else if (updates.length) await env.DB.batch(updates);
  const after = (await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId).first<AccountRow>()) ?? account;
  // Today's disk-day follows the plan as it is now (its free-use mark, for the owner's cost report).
  if (transition || nextPaidPlan !== account.paid_plan || nextStripeStatus !== account.stripe_status) {
    await diskDayStatement(env, after, now).run();
  }
  return after;
}

