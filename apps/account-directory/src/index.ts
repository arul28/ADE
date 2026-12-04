import { runCloudWakes } from "./cloudWake";
import { createComputerSettled, forkComputerSettled, handleCloudRequest, isCloudRequest, macTimedWake, prWakeComputer } from "./cloud/routes";
import { runCloudPrWakes } from "./cloud/prWakes";
import { noteAutomationLaunchProgress, runCloudAutomations } from "./cloud/automations";
import { handleInviteLookup, isInviteLookupRequest } from "./cloud/referrals";
import { runCloudMinuteCron } from "./cloud/cron";
import { handlePublicPricing, isPublicPricingRequest } from "./cloud/adPrice";
import { handlePublicPrProofRequest, isPublicPrProofRequest } from "./cloud/prProof";
import { runAccountErasureRepeats } from "./accountErasure";
import { pruneSponsored } from "./cloud/sponsoredReport";
import { syncAllSmallRates } from "./cloud/sponsoredSmall";
import { expireAccountTests } from "./cloud/ownerAccounts";
import { expireCloudLaunches, failUnjoinedLaunches } from "./cloud/launches";
import { runProjectComputerDeletes } from "./cloud/projectComputers";
import { runCloudMoves } from "./cloud/moves";
import { sweepStaleBackupUploads } from "./cloud/laneBackups";
import { runPlanCleanupPicks } from "./cloud/planCleanup";
import { runIdleCleanup } from "./cloud/idleCleanup";
import { runBotComputerReleases } from "./cloud/botComputerRelease";
import { createComputerProvider } from "./cloud/computerProvider";
import { handleCloudBillingPublicRequest, isCloudBillingPublicRequest, reportExtraHours } from "./cloud/billing";
import type { CloudEnv } from "./cloud/store";
import * as Sentry from "@sentry/cloudflare";
import { handleRequest } from "./directory";
import { logScheduledCleanupFailure } from "./logging";
import { cloudflareTransientKind, logCloudflareTransient, retryD1Reads, transientUnavailableResponse } from "./cloudflareTransient";
import { reportJobFailure, reportRequest, type PostHogLogsEnv } from "./posthogLogs";
import { sentryOptions, type SentryEnv } from "./sentry";
import { scrubString } from "./sentryScrub";
import { cleanupExpiredPairingGrants } from "./pairingGrants";
import { runMachineGrantRevokes, type MachineGrantEnv } from "./machineGrants";
import { cleanupExpiredDeviceAuthorizations } from "./deviceAuthorization";
import {
  cleanupDiagnosticsUploadDays,
  handleDiagnosticsRequest,
  isDiagnosticsRequest,
  type DiagnosticsEnv,
} from "./diagnostics";
import {
  handleModelRegistryRequest,
  isModelRegistryRequest,
  runModelRegistryCron,
  type ModelRegistryEnv,
} from "./modelRegistry";
import {
  handleMusicDeveloperTokenRequest,
  isMusicDeveloperTokenRequest,
  type MusicDeveloperTokenEnv,
} from "./musicDeveloperToken";
import { cleanupJevBonusDays, handleJevBonusRequest, isJevBonusRequest, type JevBonusEnv } from "./jevBonus";
import { handleSignupAnalyticsRequest, isSignupAnalyticsRequest, type SignupAnalyticsEnv } from "./signupAnalytics";
import { cleanupLaneShares, handleLaneShareRequest, isLaneShareRequest, type LaneShareEnv } from "./laneShares/routes";
import { handleAccountProjectRequest, isAccountProjectRequest, type AccountProjectEnv } from "./accountProjects/routes";
import { handleAccountLanesRequest, isAccountLanesRequest } from "./accountLanes/routes";
import { handleAccountModelFavoritesRequest, isAccountModelFavoritesRequest } from "./accountModelFavorites/routes";
import { cleanupAccountSpend, handleAccountSpendRequest, isAccountSpendRequest } from "./spendCap/routes";
import { handleGithubAppRequest, isGithubAppRequest, type GithubAppEnv } from "./githubApp/routes";
import { handleComposioRequest, isComposioRequest, type ComposioEnv } from "./composio/routes";
import { runComposioCronCleanup } from "./composio/store";
import { handleLatestReleasesRequest, isLatestReleasesRequest, type LatestReleasesEnv } from "./latestReleases";
import { handleClientMinimumRequest, isClientMinimumRequest } from "./clientMinimum";
import { handleAccountSelfDeleteRequest, isAccountSelfDeleteRequest } from "./accountSelfDelete";
import { runGithubAppCron } from "./githubApp/grants";
import { runStripeBackstopCron } from "./cloud/stripeBackstop";
import { handleUnsubscribeRequest, isUnsubscribeRequest, runWelcomeEmails, type WelcomeEmailEnv } from "./welcomeEmail";
import { handleOwnerLifecycleRequest, isOwnerLifecycleRequest, runLifecycleEmails, type LifecycleEmailEnv } from "./lifecycleEmail/engine";
import {
  cleanupUsageResearch,
  handleUsageResearchRequest,
  isUsageResearchRequest,
  type UsageResearchEnv,
} from "./usageResearch";

type WorkerEnv = DiagnosticsEnv & UsageResearchEnv & ModelRegistryEnv & MusicDeveloperTokenEnv & JevBonusEnv
  & SignupAnalyticsEnv & SentryEnv & PostHogLogsEnv & CloudEnv & LaneShareEnv & AccountProjectEnv & GithubAppEnv
  & ComposioEnv & LatestReleasesEnv & WelcomeEmailEnv & MachineGrantEnv & LifecycleEmailEnv;

const WORKER_NAME = "ade-account-directory";

const CLEANUP_MONITOR_SLUG = "account-directory-cleanup";
const CLEANUP_MONITOR_CONFIG = {
  // Keep in step with `triggers.crons` in wrangler.jsonc.
  schedule: { type: "crontab", value: "* * * * *" },
  checkinMargin: 5,
  maxRuntime: 10,
  timezone: "UTC",
  // A minute cron misses the odd tick on a Cloudflare hiccup: open an issue
  // only after five missed or failed ticks in a row.
  failureIssueThreshold: 5,
  recoveryThreshold: 1,
} satisfies Parameters<typeof Sentry.captureCheckIn>[1];

function route(request: Request, env: WorkerEnv, ctx?: ExecutionContext): Promise<Response> {
  // Diagnostics and usage research are matched before the directory because
  // they are the routes here that are not account-scoped: `handleRequest`
  // answers an unknown OPTIONS with 404 and applies the directory's
  // exact-origin CORS rule, neither of which fits a write-only sink that an
  // unauthenticated client has to be able to reach.
  const url = new URL(request.url);
  const held = ctx ? { waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise) } : {};
  if (isDiagnosticsRequest(url)) return handleDiagnosticsRequest(request, env, held);
  if (isUsageResearchRequest(url)) return handleUsageResearchRequest(request, env, held);
  // The model registry takes an account bearer but is not a directory route:
  // it answers GET and HEAD only, has no CORS (the ADE brain is the only
  // caller), and caches with an ETag.
  if (isModelRegistryRequest(url)) return handleModelRegistryRequest(request, env);
  // Apple Music developer tokens: same shape as the registry (account bearer,
  // GET only, no CORS — the desktop main process is the only caller).
  if (isMusicDeveloperTokenRequest(url)) return handleMusicDeveloperTokenRequest(request, env);
  // The Jev bonus: account bearer, POST only, no CORS — the ADE brain is the
  // only caller. It forwards to TypeSafe with ADE's key under a daily cap.
  if (isJevBonusRequest(url)) return handleJevBonusRequest(request, env);
  // The newest ADE build on each track, for the phone's and the web's
  // "Update & restart" on other machines: account bearer, GET only, the
  // directory's exact-origin CORS for the web client.
  if (isLatestReleasesRequest(url)) return handleLatestReleasesRequest(request, env);
  // DAEX Cloud's prices for the website (Pricing v3): public, no auth, CORS `*`.
  if (isPublicPricingRequest(url)) return handlePublicPricing(request, env);
  // Hosted PR proof media (`prProof.ts`): public unguessable read for GitHub camo and browsers.
  if (isPublicPrProofRequest(url)) return handlePublicPrProofRequest(request, url, env);
  // The oldest build each kind of install may run (the update gate). Public
  // and read-only: a signed-out app must still learn it has to update.
  if (isClientMinimumRequest(url)) return handleClientMinimumRequest(request, env);
  // The person deletes their own account from the app: once Clerk confirms, the
  // deletion is recorded for the minute cron (Clerk's webhook runs it too).
  if (isAccountSelfDeleteRequest(url)) return handleAccountSelfDeleteRequest(request, env);
  // ADE Cloud (src/cloud): account bearer, the directory's exact-origin CORS for
  // the web client (routes.ts). Timed wakes ride the same gate. Everything
  // under /cloud refuses an account the owner blocked (403), except a launch's
  // join, which a new computer makes with its one-time code, and the owner's
  // block routes, which take CLOUD_OWNER_TOKEN instead (safety.ts).
  // The owner's lifecycle emails (`lifecycleEmail/engine.ts`): CLOUD_OWNER_TOKEN
  // only, no CORS. Matched before the rest of /cloud, which it sits beside.
  if (isOwnerLifecycleRequest(url)) return handleOwnerLifecycleRequest(request, env);
  if (isCloudRequest(url)) return handleCloudRequest(request, env, held.waitUntil);
  // Stripe's webhook (signed, so no bearer) and the page
  // Stripe sends a person back to after Checkout or the billing portal.
  if (isCloudBillingPublicRequest(url)) return handleCloudBillingPublicRequest(request, env, held.waitUntil);
  // Clerk's sign-up webhook: Svix-signed, POST only, no CORS (Clerk is the
  // only caller). It records one `ade_signed_up` per account.
  if (isSignupAnalyticsRequest(url)) return handleSignupAnalyticsRequest(request, env);
  // The getting-started email's unsubscribe link (`welcomeEmail.ts`): signed,
  // no bearer, no CORS. GET shows a button; only POST records the opt-out.
  if (isUnsubscribeRequest(url)) return handleUnsubscribeRequest(request, env);
  // The website's invite page: public and rate-limited, it answers only the
  // inviter's first name, and never for an inviter the owner blocked.
  if (isInviteLookupRequest(url)) return handleInviteLookup(request, env);
  // Lane sharing (src/laneShares): account bearer, the directory's exact-origin
  // CORS for the web client, none for the host read (machines only).
  if (isLaneShareRequest(url)) return handleLaneShareRequest(request, env);
  // The account's project list (src/accountProjects): account bearer, the
  // directory's exact-origin CORS for the web client, none for the copies
  // route (machines only). Matched before the directory, which owns only
  // `/account/machines`.
  if (isAccountProjectRequest(url)) return handleAccountProjectRequest(request, env);
  // The account lane index (src/accountLanes): account bearer, exact-origin
  // CORS for the read only; brains publish. Matched before the directory.
  if (isAccountLanesRequest(url)) return handleAccountLanesRequest(request, env);
  // The model picker's favorites (src/accountModelFavorites): account bearer,
  // exact-origin CORS for the read and the change. Matched before the directory.
  if (isAccountModelFavoritesRequest(url)) return handleAccountModelFavoritesRequest(request, env);
  // The spend cap's counted dollars (src/spendCap): account bearer; machines
  // report turns, the web client's exact origin may read the totals.
  if (isAccountSpendRequest(url)) return handleAccountSpendRequest(request, env);
  // The account's GitHub App sign-in (src/githubApp): account bearer and the
  // same exact-origin CORS, except the callback and Setup URL pages that a
  // browser opens. 503 for every bearer route until its two secrets are set.
  if (isGithubAppRequest(url)) return handleGithubAppRequest(request, env, held.waitUntil);
  // Composio Platform app connections, 3-tier approvals, and MCP gateway (src/composio).
  if (isComposioRequest(url)) return handleComposioRequest(request, env);
  return handleRequest(request, env);
}

export default Sentry.withSentry(sentryOptions, {
  async fetch(request: Request, workerEnv: WorkerEnv, ctx?: ExecutionContext): Promise<Response> {
    // Reads ride through D1's short Cloudflare-side outages.
    const env = { ...workerEnv, DB: retryD1Reads(workerEnv.DB) };
    const startedAt = Date.now();
    try {
      const response = await route(request, env, ctx);
      reportRequest(workerEnv, ctx, WORKER_NAME, request, response.status, startedAt);
      return response;
    } catch (error) {
      // A route outside the directory hit D1 restarting under Cloudflare: the
      // caller retries a 503, so answer that and keep it out of Sentry.
      const transient = cloudflareTransientKind(error);
      if (!transient) {
        reportRequest(workerEnv, ctx, WORKER_NAME, request, 500, startedAt, error);
        throw error;
      }
      logCloudflareTransient("ade-account-directory", transient, scrubString(new URL(request.url).pathname), error);
      const response = transientUnavailableResponse();
      reportRequest(workerEnv, ctx, WORKER_NAME, request, response.status, startedAt, error);
      return response;
    }
  },

  async scheduled(event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    // Each cleanup settles on its own: one table that throws logs a line and
    // leaves the other sweeps to finish, instead of failing the whole tick.
    const settle = (task: string, run: () => Promise<unknown>): Promise<void> =>
      Promise.resolve()
        .then(run)
        .then(
          () => {},
          (error: unknown) => {
            logScheduledCleanupFailure({ task, error });
            reportJobFailure(env, ctx, WORKER_NAME, task, error);
          },
        );
    // One Sentry cron monitor (the Team plan includes one; never add
    // `cronTriggersIntegration`, which makes a billed monitor per trigger).
    // It is upserted by the check-in, alerts when a minute's tick goes
    // missing, and is reached only from `production` (src/sentry.ts sends
    // nothing else). Each sweep's own failure is a log line above, not a
    // failed check-in.
    //
    // One closing check-in per tick, captured here rather than through
    // `Sentry.withMonitor`: that forks the isolation scope and loses the
    // invocation's `waitUntil`, so its closing check-in was sent detached and
    // Cloudflare cancelled it when the tick returned — the monitor saw a run
    // that started and never finished, timed out, and regressed every hour.
    // Captured in this scope the check-in rides the SDK's end-of-invocation
    // flush. A tick that hangs never checks in and shows up as missed.
    const startedAt = Date.now();
    let status: "ok" | "error" = "ok";
    try {
      await Promise.all([
        settle("device_authorizations", () => cleanupExpiredDeviceAuthorizations(env)),
        settle("pairing_grants", () => cleanupExpiredPairingGrants(env)),
        // Sign-in grants of removed computers whose revoke at Clerk is due (a
        // failed call's retry, a deleted DAEX Cloud computer's, a re-sign-in's
        // old grant). One indexed read when none is due (`machineGrants.ts`).
        settle("machine_grants", () => runMachineGrantRevokes(env, Date.now())),
        // Only today's budget row is ever read; the rest is kept for a week so a
        // support question about a fleet-wide refusal still has a row to point at.
        settle("diagnostics_upload_days", () => cleanupDiagnosticsUploadDays(env)),
        // Usage research: reports past `USAGE_RESEARCH_RETENTION_DAYS` (500 rows
        // a tick), budget rows past a week, identity rows past their day.
        settle("usage_research", () => cleanupUsageResearch(env)),
        // Model registry: rebuilt from its public sources once the newest
        // snapshot is a day old; every other tick is one indexed read.
        // `MODEL_REGISTRY_REFRESH=0` stops the fetches.
        settle("model_registry", () => runModelRegistryCron(env)),
        // Jev bonus: per-account day counts past a week.
        settle("jev_bonus_days", () => cleanupJevBonusDays(env)),
        // Spend cap: turn rows past 15 days (500 a tick) and day counts past a week.
        settle("account_spend", () => cleanupAccountSpend(env)),
        // Deleted accounts: the deletion runs again at 15 min, 75 min, 3 h and
        // 24 h, for writes by a sign-in token still valid (`accountErasure.ts`).
        // One indexed read when none is due.
        settle("account_erasures", () => runAccountErasureRepeats(env, Date.now())),
        // Lane shares: clock-derived states written, rows closed 90 days ago
        // deleted, invite budget rows past a week. Bounded per tick.
        settle("lane_shares", () => cleanupLaneShares(env)),
        // Timed wakes: requests each due Linux machine's wake URL, and starts
        // each due Mac through the provider (`macTimedWake`).
        settle("cloud_wakes", () => runCloudWakes(env, { wakeMac: macTimedWake(env) })),
        // Pull request wakes (`cloud/prWakes.ts`): reads resting computers'
        // pull requests at GitHub with ETags, and wakes a computer only when
        // one changed. One indexed read when none is due.
        settle("cloud_pr_wakes", () => runCloudPrWakes(env, prWakeComputer(env))),
        // ADE Cloud: reads the provider list once, meters hours, stops computers
        // at 0 hours, and runs the daily and ten-minute checks. No computers, no
        // provider calls. First, each on its own, the two sweeps that re-rate
        // Small computers, so the hours check reads their stretches after them
        // (a re-rate during it would count one stretch twice):
        // - the account test tool (`cloud/ownerAccounts.ts`): tests whose time
        //   is up end. One indexed read when none is due.
        // - Free's Small computers (`cloud/gravity.ts`): a page of accounts whose
        //   Small runs at the wrong rate after a switch flipped. One read when
        //   none is wrong.
        settle("cloud_account", async () => {
          await settle("cloud_account_tests", () => expireAccountTests(env, event.scheduledTime));
          await settle("cloud_small_rates", () => syncAllSmallRates(env, Date.now(), { waitUntil: (promise) => ctx.waitUntil(promise) }));
          await runCloudMinuteCron(env, { waitUntil: (promise) => ctx.waitUntil(promise) });
        }),
        // ADE Cloud extra hours: reports whole hours to the Stripe meter. One
        // indexed read when no account has extra hours on.
        settle("cloud_extra_hours", () => reportExtraHours(env)),
        // DAEX Cloud plans whose Stripe event never came (a lost Checkout, renewal
        // or cancel): minute 41 of each hour, up to 20 accounts, one Stripe read
        // each, with the webhook's own code (`cloud/stripeBackstop.ts`). Nothing on other ticks.
        settle("cloud_stripe_backstop", () => runStripeBackstopCron(env, event.scheduledTime, (promise) => ctx.waitUntil(promise))),
        // GitHub App sign-in: minute 17 of each hour prunes old sign-ins and
        // limit windows; 03:17 UTC also renews up to 50 grants whose refresh
        // token ends within 30 days. Every other tick makes no query.
        settle("github_app", () => runGithubAppCron(env, event.scheduledTime)),
        // Composio connections: expire 30-minute background approval cards and
        // prune old burst windows and resolved approvals.
        settle("composio_cleanup", () => runComposioCronCleanup(env.DB, Date.now())),
        // The day-2 getting-started email: minute 4 of every ten, up to 20
        // due rows. One indexed read when none is due; nothing on other ticks.
        settle("welcome_emails", () => runWelcomeEmails(env, event.scheduledTime)),
        // Lifecycle emails (`lifecycleEmail/`): minute 7 of every ten, the
        // campaigns the owner turned on (all start off). One read of the
        // switches when none is on or due; nothing on other ticks.
        settle("lifecycle_emails", () => runLifecycleEmails(env, event.scheduledTime)),
        // Sponsored cards (`cloud/gravity.ts`): minutes 23 and 53 delete where
        // people watched from (IP, user agent, device) and reply answers a day
        // old, for every account. Nothing on other ticks.
        settle("cloud_sponsored_prune", () => pruneSponsored(env, event.scheduledTime)),
        // The server launcher's records past their week (and a draft's day),
        // with their files. One indexed read when none is due.
        settle("cloud_launches", () => expireCloudLaunches(env)),
        // Launches whose computer never signed in: the computer deleted, the
        // launch failed (an automation's run follows). Also a start that made
        // no computer, and the computer a cancel left behind. Indexed reads
        // when none.
        settle("cloud_launches_unjoined", async () => {
          await failUnjoinedLaunches(env, {
            provider: createComputerProvider(env),
            onProgress: (record) => noteAutomationLaunchProgress(env, record, { now: Date.now() }),
          });
        }),
        // Automations whose home is ADE Cloud: due schedules and runs that need
        // the server, in one indexed read; nothing more when none is due.
        settle("cloud_automations", async () => {
          const provider = createComputerProvider(env);
          const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
          await runCloudAutomations(env, {
            provider,
            // The free plan's GitHub rules are settled first, as a launch's request settles them.
            createComputer: (userId, launchProvider, extras) => createComputerSettled(env, userId, launchProvider, extras, { now: Date.now(), waitUntil }),
          });
        }),
        // The server's own jobs (a computer moved to the other kind, freed or
        // copied): one or two short steps each, a few a tick. One indexed read when none is due.
        settle("cloud_jobs", async () => {
          const provider = createComputerProvider(env);
          if (!provider) return;
          const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
          await runCloudMoves(env, {
            provider,
            createComputer: (userId, jobProvider, extras) => createComputerSettled(env, userId, jobProvider, extras, { now: Date.now(), waitUntil }),
            forkComputer: (source, jobProvider, extras) => forkComputerSettled(env, source, jobProvider, extras, { now: Date.now(), waitUntil }),
          });
        }),
        // "Delete the project's cloud computers" jobs: a few computers a tick.
        // One indexed read when no job waits.
        settle("cloud_project_deletes", async () => {
          const provider = createComputerProvider(env);
          if (provider) await runProjectComputerDeletes(env, provider);
        }),
        // Lane backup uploads nobody committed (`laneBackups.ts`): their parts
        // go. One indexed read when none is stale.
        settle("cloud_backup_uploads", () => sweepStaleBackupUploads(env, Date.now())),
        // The computers a person picked to free for a cheaper plan: saved,
        // then freed, a few a tick. One indexed read when no pick waits.
        settle("cloud_plan_cleanups", async () => {
          const provider = createComputerProvider(env);
          if (provider) await runPlanCleanupPicks(env, provider);
        }),
        // Idle cleanup: warnings and follow-up emails for unused computers,
        // then each one's work saved and the computer deleted, its lane kept,
        // a few a tick. Two indexed reads when no computer is idle.
        // A deleted scout's own DAEX Cloud computer, once it rests with its work
        // saved (`cloud/botComputerRelease.ts`): one indexed read when no scout
        // computer rests, one push relay call a tick at most.
        settle("cloud_bot_releases", async () => {
          const provider = createComputerProvider(env);
          if (provider) await runBotComputerReleases(env, provider, Date.now(), (promise) => ctx.waitUntil(promise));
        }),
        settle("cloud_idle_cleanup", async () => {
          const provider = createComputerProvider(env);
          if (provider) await runIdleCleanup(env, provider, Date.now(), (promise) => ctx.waitUntil(promise));
        }),
      ]);
    } catch (error) {
      status = "error";
      throw error;
    } finally {
      Sentry.captureCheckIn(
        { monitorSlug: CLEANUP_MONITOR_SLUG, status, duration: (Date.now() - startedAt) / 1000 },
        CLEANUP_MONITOR_CONFIG,
      );
    }
  },
});
