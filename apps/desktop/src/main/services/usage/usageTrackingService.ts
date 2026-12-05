/**
 * usageTrackingService.ts
 *
 * Polls live usage for Claude, Codex, Cursor, Copilot, Grok, and OpenCode.
 * Scans local provider ledgers for ADE-supported runtime cost/token aggregation.
 * Computes pacing relative to provider reset windows.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { Logger } from "../logging/logger";
import type { AdeDb } from "../state/kvDb";
import type {
  AdeUsageCostBreakdown,
  AdeUsageCostBreakdownBy,
  AdeUsageCostSplit,
  AdeUsageDailyPoint,
  GetAdeUsageCostBreakdownArgs,
  GetAdeUsageModelDetailArgs,
  AdeUsageModelDetail,
  AdeUsagePriceOverrides,
  SetAdeUsageModelPriceArgs,
  AdeUsageEstimationKind,
  AdeUsagePricingSource,
  AdeUsageModelSummary,
  AdeUsageProviderSummary,
  AdeUsageRangePreset,
  AdeUsageActivityDatabase,
  AdeUsageRollup,
  AdeUsageRollupActivity,
  AdeUsageRollupRow,
  AdeUsageScope,
  AdeUsageStats,
  AdeUsageTranscriptSource,
  AdeTurnUsageLedgerSummary,
  GetAdeUsageStatsArgs,
  GetTurnUsageSummaryArgs,
  UsageProvider,
  UsageWindow,
  UsagePacing,
  UsageProviderErrorKind,
  UsageProviderSource,
  UsageProviderStatus,
  UsageProviderStatusMap,
  UsageAccount,
  UsageAccountLogin,
  AccountBalanceIssue,
  CostSnapshot,
  CostTokenBreakdown,
  ExtraUsage,
  UsageResetCreditResult,
  UsageResetCreditStatus,
  UsageSnapshot,
} from "../../../shared/types";
import {
  isAdeUsageCostBreakdownBy,
  ADE_USAGE_RANGE_PRESETS,
  isAdeUsageRangePreset,
  isAdeUsageScope,
  LIVE_QUOTA_PROVIDERS,
  usageProviderAccountUrl,
} from "../../../shared/types";
import { finiteNumberOrNull, isRecord, nowIso, getErrorMessage, safeJsonParse } from "../shared/utils";
import { launchQuietRemainingMs, runAfterLaunchQuiet } from "../shared/launchQuiet";
import {
  decodeOpenCodeRegistryId,
  getModelById,
  parseLocalProviderFromModelId,
  resolveModelAlias,
  type ModelDescriptor,
} from "../../../shared/modelRegistry";
import {
  readClaudeAccount,
  readCodexAccount,
  resolveProviderAccounts,
  type ProviderAccountIdentity,
} from "./providerAccountIdentity";
import {
  claudeConfigHome,
  codexConfigHome,
  factoryConfigHome,
} from "../shared/providerConfigHomes";
import {
  PROVIDER_INSTANCE_ENV_KEY,
  PROVIDER_INSTANCE_PROVIDERS,
  defaultProviderInstanceId,
  isBaseProviderInstance,
  providerInstanceHasAccount,
  type ProviderInstance,
  type ProviderInstanceProvider,
} from "../../../shared/types/providerInstances";
import { getMachineProviderInstanceStore, sameLoginOwner } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { claudePassKeyOfAccountId } from "../../../shared/types/providerLogins";
import {
  claudePassUsageWindows,
  claudePassUseOf,
  claudePassVerifiedEmail,
} from "../claudePass/claudePassUse";
import type { ClaudePassCheck } from "../../../shared/cloudSignIns";
import { machineProviderUsageHomes } from "./providerUsageHomes";
import {
  accountBalanceModelWeight,
  firstTurnFiveHourBurnForModel,
  pickInstanceForNewChat,
  PRIOR_FIVE_HOUR_BURN_PER_RUNNING_CHAT,
  PRIOR_WEEKLY_BURN_PER_RUNNING_CHAT,
  type AccountBalanceLoad,
  type AccountBalanceResult,
  type ProviderAccountChatLoad,
} from "./accountBalance";
import { createWindowAutoStartScheduler } from "./windowAutoStart";
import {
  invalidateCachedClaudeCredentials,
  isClaudeTokenExpiredOrExpiring,
  isCodexTokenStale,
  probeClaudeCredentialsFile,
  probeClaudeKeychainSecret,
  type ClaudeCredentialsFileProbe,
  type ClaudeKeychainSecretProbe,
  readClaudeLogin,
  readCodexCredentials,
  type ClaudeLoginRead,
} from "../ai/providerCredentialSources";
import { listLinkedLaneWorktreeRoots } from "../projects/worktreeParent";
import { resolveClaudeCodeExecutable } from "../ai/claudeCodeExecutable";
import { isClaudeRuntimeAuthError } from "../ai/claudeRuntimeProbe";
import { resolveCodexExecutable } from "../ai/codexExecutable";
import { requireInstalledPinnedProviderExecutable } from "../ai/pinnedProviderTools";
import { CODEX_APP_SERVER_STARTUP_ARGS, providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { resolveCliSpawnInvocation, terminateProcessTree } from "../shared/processExecution";
import { loadNodePty } from "../shared/lazyPackages";
import { ensureNodePtySpawnHelperExecutable } from "../pty/nodePtySpawnHelper";
import { offThreadSpawnEnabled, OffThreadChild, spawnOffThread, terminateOffThreadChildTree } from "../shared/offThreadSpawn";
import { stripAnsi } from "../../../shared/ansiStrip";
import {
  dynamicTokenPricingUpdatedAt,
  isZeroTokenPrice,
  priceTokenSplitDetailed,
  refreshDynamicTokenPricing,
  resetDynamicTokenPricingForTest,
  resolveTokenPrice,
  setDynamicTokenPricingForTest,
  tokenPriceSource,
  WEB_SEARCH_COST_USD,
} from "./usagePricing";
import { applyUsageModelAlias, onAccountPriceOverridesChanged, readUsagePriceOverrides, updateUsagePriceOverrides } from "./usagePriceOverrides";
import { buildModelDetail, type ModelDetailDayRow } from "./usageModelDetail";
import {
  type TokenEntry,
  discoverClaudeProjectDirs,
  findJsonlFiles,
  findRecentFiles,
  parseCopilotEvents,
  parseGeminiEntries,
  scanClaudeLogs,
  scanCodexLogs,
  scanCopilotLogs,
  scanCursorAgentLogs,
  scanCursorLogs,
  scanDroidLogs,
  scanGeminiLogs,
  scanOpenClawLogs,
  scanOpenCodeLogs,
  runLedgerScanWithCompleteness,
  sanitizeClaudeProjectPath,
  usageLedgerTranscriptRoots,
} from "./ledgers/localUsageLedgers";
import {
  DAILY_7D_PROVIDERS,
  usageLedgerScanners,
  type UsageLedgerScannerOverrides,
} from "./usageLedgerScanners";
import { listCursorBilledUsage } from "./cursorBilledUsageStore";
import { isPathInside, pathComparisonKey, pathKey } from "../shared/pathCompare";
import {
  MAX_LIVE_QUOTA_ACCOUNTS,
  MAX_LIVE_QUOTA_WINDOWS,
  buildRollupRows,
  mergeAccountUsageStats,
  mergeOwnActivity,
  omitUnknownAccountCounts,
  type AccountUsageContribution,
} from "./accountUsageRollup";
import { createPeerLiveQuota, type AccountLiveQuotaFetcher } from "./peerLiveQuota";
import type { AccountResetCreditSpender } from "./accountUsageLiveRefresh";
import { buildTranscriptSource, type UsageSourceFsApi } from "./accountUsageSource";
import { addCostSplit, emptyCostSplit, finalizeCostSplit, parseCostSplit } from "../../../shared/usageCostSplit";
import { buildCostBreakdown } from "./usageCostBreakdown";
import type { ProductAnalyticsCapture } from "../../../shared/types/productAnalytics";
import {
  resetCreditOutcomeKey,
  resetKindName,
  resetKindOf,
  resetKindSpoken,
  type ResetCreditOutcomeKey,
} from "../../../shared/usageResetCredit";
import type { UsageResetCreditKind } from "../../../shared/types";
import { usageScopeSelectedCapture } from "../analytics/usageScopeAnalytics";
import {
  captureModelPriceAnalytics,
  captureResetCreditAnalytics,
  type ResetCreditAnalyticsOutcome,
} from "../analytics/featureProductAnalytics";
import { getOrCreateLocalAccountMachineIdentity } from "../account/localMachineIdentity";
import {
  createAccountUsageRollupStore,
  ROLLUP_RETAINED_DAYS,
  type AccountUsageRollupStore,
} from "./accountUsageRollupStore";
import {
  collectAdeDatabaseUsageStats,
  collectDatabaseActivityDays,
  readActivityDatabaseId,
  type AdeDatabaseUsageStats,
} from "./usageStatsStore";
import {
  scanUsageLedgersInWorker,
  type UsageLedgerScanResult,
} from "./usageLedgerWorkerClient";
import type {
  FreshUsageProviderPollResult,
  UsageProviderPollContext,
  UsageProviderPollResult,
  UsageProviderStrategy,
  UsageRefreshReason,
} from "./usageProviderStrategies";
import {
  pollCopilotQuota,
  pollCursorQuota,
  pollGrokQuota,
  pollKimiQuota,
  pollOpenCodeQuota,
} from "./extraProviderQuota";
import { createMuseQuotaStore, type MuseQuotaStore } from "./museLiveQuota";
import { createAntigravityQuotaReader } from "./antigravityLiveQuota";
import { PROVIDER_DISPLAY_NAME } from "../../../shared/providers";
import { localDayKey, localDayOffset, localDayStart } from "./localDay";
import { buildTurnUsageLedgerSummary, repriceTurnForUserPrices, type TurnUsageLedger } from "./turnUsageLedger";
import type { ModelCatalogArgs, ModelRouterService, RouterPreviewArgs, RouterRoutesArgs } from "../router/modelRouterService";
import { usageAccountId, usageAccountIdForInstance } from "./usageAccountId";
import {
  EMPTY_GITHUB_STATS,
  makeEmptyGithubStats,
  scanGithubActivityStats,
  scanGithubPullRequestPages,
  type GitHubActivityStats,
} from "./githubActivityStats";
import {
  computeResetsInMs,
  parseClaudeWindows,
  parseCodexRateLimitSnapshot,
  parseCodexRateLimitWindows,
  parseCodexResetCredits,
  type ClaudeUsageResponse,
  type CodexResetCredits,
} from "./providerQuotaParsers";
import {
  consumeClaudeResetCredit,
  readClaudeResetCredits,
  type ClaudeResetCredits,
} from "./claudeResetCredits";
import { BRAND } from "../../../shared/brand";
import { ADE_DIR_NAMES, resolveDefaultAdeHome } from "../../../shared/adeDirNames";

// ── Constants ────────────────────────────────────────────────────

const DEFAULT_POLL_INTERVAL_MS = 2 * 60_000; // 2 min
const MIN_POLL_INTERVAL_MS = 60_000;          // 1 min
const MAX_POLL_INTERVAL_MS = 15 * 60_000;     // 15 min
/**
 * How long a measured burn rate stays useful without new movement. A chat that
 * went idle stops moving the provider's percentage, and a rate that never
 * decays would keep an account looking busy forever.
 */
const WEEKLY_BURN_HALF_LIFE_MS = 45 * 60_000;
const FIVE_HOUR_BURN_HALF_LIFE_MS = 20 * 60_000;
/** A just-assigned chat's placeholder burn, before the next poll sees it. */
const PENDING_ASSIGNMENT_HALF_LIFE_MS = 20 * 60_000;
const PENDING_ASSIGNMENT_TTL_MS = 60 * 60_000;
/** The chat service's load is read at most this often; a new chat is pending. */
const CHAT_LOAD_CACHE_MS = 15_000;
/** Provider readings round to whole points; below this a delta is noise. */
const MIN_BURN_SAMPLE_MS = 60_000;
const MAX_BURN_POINTS_PER_HOUR = 200;
const ACTIVE_POLL_INTERVAL_MS = 60_000;
const IDLE_POLL_INTERVAL_MS = 5 * 60_000;
const IDLE_AFTER_MS = 15 * 60_000;
const QUOTA_DEMAND_LEASE_MS = 90_000;
/**
 * The first automatic poll after the process starts, when a snapshot from the
 * last run is already on disk to show. A poll starts the ledger worker, which
 * reads every provider's transcript history, and at boot it competed with the
 * project opens and the first clients. Anyone who asks for usage sooner
 * (`noteQuotaDemand`, `forceRefresh`) still polls at once.
 */
const FIRST_AUTOMATIC_POLL_DELAY_MS = 20_000;
const COST_CACHE_TTL_MS = 60 * 60_000;        // 1 hour; history scans are intentionally low priority
const COST_REFRESH_RETRY_BASE_MS = 60_000;
const COST_REFRESH_RETRY_MAX_MS = 15 * 60_000;
const CODEX_CLI_RPC_TIMEOUT_MS = 10_000;
const CLAUDE_CLI_USAGE_TIMEOUT_MS = 16_000;
const QUOTA_REFRESH_RESPONSE_TIMEOUT_MS = 20_000;
/**
 * A spend sent to the machine that holds the credit: the claim (up to 25 s for
 * Claude) plus that machine's quota re-read (up to 20 s), with room for the hop.
 */
const PEER_RESET_CREDIT_TIMEOUT_MS = 60_000;
/**
 * Schema *and computation* version of the persisted usage snapshot.
 *
 * BUMP THIS whenever you change how tokens or costs are computed — not only
 * when the snapshot's shape changes. The persisted snapshot is loaded straight
 * into `cachedCosts` at construction, and `COST_CACHE_TTL_MS` only gates
 * *re-scanning*; it never invalidates numbers a previous build wrote. Without a
 * bump, a build that fixes the math silently keeps serving the old build's
 * figures until the TTL happens to expire, and any field the new math added
 * (e.g. `dailyTokenBreakdownByPreset` → `AdeUsageDailyPoint.byProvider`) is
 * missing from the cached costs, so the daily chart collapses to a single
 * "All providers" series.
 *
 * v4: Codex token accounting was corrected (lifetime Codex tokens moved from
 * 251.3B to ~91.7B, cross-checked against an independent counter), so every v3
 * snapshot on disk carries obsolete totals and must be discarded.
 *
 * v5: Claude fast-mode requests now price at the fast multiple, which the
 * transcript scan reads from `usage.speed`. A v4 snapshot's costs were computed
 * without the flag, so they must be re-derived once.
 *
 * v6: Codex Fast/Ultrafast requests price at their published tier rates (the
 * scan reads `service_tier`), Claude fast mode at models.dev's fast rate, and
 * costs carry their split by token type and speed.
 *
 * v7: per-model token breakdowns carry `calls` (requests counted by the
 * ledger scan). A v6 snapshot has none, so request counts would read zero
 * until the next scan.
 */
const USAGE_SNAPSHOT_CACHE_VERSION = 7;
const USAGE_SNAPSHOT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const machineAdeHome = process.env.ADE_HOME?.trim();
const USAGE_SNAPSHOT_CACHE_PATH = path.join(
  machineAdeHome ? path.resolve(machineAdeHome) : resolveDefaultAdeHome(null),
  "cache",
  "usage-snapshot.json",
);
const GITHUB_STATS_CACHE_TTL_MS = 10 * 60_000;
const GITHUB_STATS_FAST_RESPONSE_TIMEOUT_MS = 2_500;
let usageSnapshotCacheWriteTail: Promise<void> = Promise.resolve();
let usageSnapshotCacheWriteSequence = 0;

function isBenignStdinCloseError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
}

function shouldUseSnapshotCache(): boolean {
  return process.env.VITEST !== "true" && process.env.NODE_ENV !== "test";
}

function isCostSnapshotArray(value: unknown): value is CostSnapshot[] {
  return Array.isArray(value) && value.every((entry) => isRecord(entry) && typeof entry.provider === "string");
}

export function isUsageSnapshot(value: unknown): value is UsageSnapshot {
  return isRecord(value)
    && Array.isArray(value.windows)
    && (value.spendControlReached === undefined || typeof value.spendControlReached === "boolean")
    && isCostSnapshotArray(value.costs)
    && isCostSnapshotArray(value.adeCosts)
    && typeof value.lastPolledAt === "string"
    && Array.isArray(value.errors);
}

function readCachedUsageSnapshot(logger: Logger): UsageSnapshot | null {
  if (!shouldUseSnapshotCache()) return null;
  try {
    const raw = fs.readFileSync(USAGE_SNAPSHOT_CACHE_PATH, "utf8");
    const parsed = safeJsonParse<unknown>(raw, null);
    if (!isRecord(parsed) || parsed.version !== USAGE_SNAPSHOT_CACHE_VERSION || !isUsageSnapshot(parsed.snapshot)) return null;
    const generatedAt = Date.parse(parsed.snapshot.lastPolledAt);
    if (!Number.isFinite(generatedAt) || Date.now() - generatedAt > USAGE_SNAPSHOT_CACHE_TTL_MS) return null;
    return parsed.snapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      logger.debug("usage.snapshot_cache_read_failed", { error: getErrorMessage(error) });
    }
    return null;
  }
}

async function writeCachedUsageSnapshot(snapshot: UsageSnapshot, logger: Logger): Promise<void> {
  if (!shouldUseSnapshotCache()) return;
  const sequence = ++usageSnapshotCacheWriteSequence;
  const tempPath = `${USAGE_SNAPSHOT_CACHE_PATH}.${process.pid}.${sequence}.tmp`;
  const write = usageSnapshotCacheWriteTail.then(async () => {
    try {
      const cacheDir = path.dirname(USAGE_SNAPSHOT_CACHE_PATH);
      // Owner-only: the snapshot carries the signed-in account email and this
      // machine's quota. On a shared *nix box the inherited umask would
      // otherwise leave both world-readable. `chmod` is best-effort everywhere
      // (and effectively a no-op on Windows) so a failure never blocks the write.
      await fs.promises.mkdir(cacheDir, { recursive: true, mode: 0o700 });
      await fs.promises.chmod(cacheDir, 0o700).catch(() => {});
      await fs.promises.writeFile(
        tempPath,
        JSON.stringify({ version: USAGE_SNAPSHOT_CACHE_VERSION, snapshot }),
        { mode: 0o600 },
      );
      // `writeFile` only applies `mode` when it CREATES the file; a leftover
      // temp from an earlier run keeps its old permissions.
      await fs.promises.chmod(tempPath, 0o600).catch(() => {});
      await fs.promises.rename(tempPath, USAGE_SNAPSHOT_CACHE_PATH);
    } catch (error) {
      await fs.promises.rm(tempPath, { force: true }).catch(() => {});
      logger.debug("usage.snapshot_cache_write_failed", { error: getErrorMessage(error) });
    }
  });
  usageSnapshotCacheWriteTail = write;
  await write;
}

const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

// ── HTTP Helper ──────────────────────────────────────────────────

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 15_000,
  init?: { method?: string; body?: string },
): Promise<{ ok: boolean; status: number; data: unknown; retryAfterMs?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: init?.method ?? "GET",
      headers,
      ...(init?.body != null ? { body: init.body } : {}),
      signal: controller.signal,
    });
    let data: unknown = null;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    const retryAfterHeader = resp.headers?.get?.("retry-after")?.trim();
    let retryAfterMs: number | undefined;
    if (retryAfterHeader) {
      const seconds = Number(retryAfterHeader);
      if (Number.isFinite(seconds) && seconds >= 0) {
        retryAfterMs = Math.round(seconds * 1000);
      } else {
        const retryAt = Date.parse(retryAfterHeader);
        if (Number.isFinite(retryAt)) retryAfterMs = Math.max(0, retryAt - Date.now());
      }
    }
    return {
      ok: resp.ok,
      status: resp.status,
      data,
      ...(retryAfterMs != null ? { retryAfterMs } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Only genuine *server*/transport faults are retried. We deliberately do NOT
// retry any 4xx — a 429 means "back off, you're rate-limited", so retrying it
// amplifies load and sustains the throttle (CodexBar and the pre-retry code
// issue one request per poll and stay under the limit). 401 keeps its dedicated
// token-refresh path; 409/429/etc. return immediately and rely on carry-forward.
const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);

type RetryOptions = {
  attempts?: number;
  perAttemptTimeoutMs?: number;
  /** Base backoff; attempt N waits backoffMs * 3^(N-1). Set 0 to disable (tests). */
  backoffMs?: number;
  init?: { method?: string; body?: string };
};

/**
 * fetchJson with a single bounded retry for transient server / network faults
 * (5xx, plus network/timeout aborts). Any 4xx — including 429 (rate-limit) and
 * 409 — returns on the first try so we never hammer a throttled endpoint; a
 * thrown error on the final attempt propagates to the caller.
 */
async function fetchJsonWithRetry(
  url: string,
  headers: Record<string, string>,
  opts: RetryOptions = {},
): Promise<{ ok: boolean; status: number; data: unknown; retryAfterMs?: number }> {
  const attempts = Math.max(1, opts.attempts ?? 2);
  const timeoutMs = opts.perAttemptTimeoutMs ?? 8_000;
  const backoffMs = opts.backoffMs ?? 400;
  let last: { ok: boolean; status: number; data: unknown; retryAfterMs?: number } | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0 && backoffMs > 0) {
      await delay(backoffMs * 3 ** (attempt - 1));
    }
    try {
      const result = await fetchJson(url, headers, timeoutMs, opts.init);
      last = result;
      if (result.ok || !RETRYABLE_STATUS.has(result.status)) return result;
    } catch (err) {
      if (attempt === attempts - 1) throw err;
    }
  }
  return last ?? { ok: false, status: 0, data: null };
}

function errorKindForHttpStatus(status: number): UsageProviderErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status === 0) return "network";
  return "unknown";
}

/**
 * Whether the Claude CLI fallback can help after a non-OK usage response.
 *
 * A 429 or 403 is the provider answering about the ACCOUNT: `claude /usage`
 * reads the same endpoint with the same token, so spawning it adds a second
 * request to an account that just asked us to back off — the exact way a
 * transient throttle becomes a sustained one. Every other status is worth the
 * bounded pty attempt the fallback exists for (401 repairs, 5xx/network are
 * transport, an unrecognized body is a schema question). Codex refuses its CLI
 * fallback for 403/409/429; Claude's usage endpoint has no 409 path, so this
 * covers its two.
 */
function claudeCliFallbackFitsStatus(status: number): boolean {
  const kind = errorKindForHttpStatus(status);
  return kind !== "rate_limited" && kind !== "forbidden";
}

function errorKindForThrown(error: unknown): UsageProviderErrorKind {
  const message = getErrorMessage(error).toLowerCase();
  if (message.includes("abort") || message.includes("timed out") || message.includes("timeout")) {
    return "timeout";
  }
  return "network";
}

async function measureUsagePhase<T>(
  logger: Logger,
  args: {
    provider?: UsageProvider;
    phase: string;
    reason: UsageRefreshReason;
  },
  work: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const value = await work();
    logger.debug("usage.refresh.phase", {
      ...args,
      durationMs: Date.now() - startedAt,
      outcome: "ok",
    });
    return value;
  } catch (error) {
    logger.debug("usage.refresh.phase", {
      ...args,
      durationMs: Date.now() - startedAt,
      outcome: "error",
      errorKind: errorKindForThrown(error),
    });
    throw error;
  }
}

function parseClaudeCliReset(raw: string | null, fallbackDurationMs: number, nowMs = Date.now()): string {
  if (!raw) return new Date(nowMs + fallbackDurationMs).toISOString();
  const cleaned = raw
    .replace(/^\s*resets?\s*(?:at\s*)?/i, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\bat\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const timeOnly = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (timeOnly) {
    let hour = Number(timeOnly[1]);
    const minute = Number(timeOnly[2] ?? 0);
    const suffix = timeOnly[3]?.toLowerCase();
    if (suffix === "pm" && hour < 12) hour += 12;
    if (suffix === "am" && hour === 12) hour = 0;
    const next = new Date(nowMs);
    next.setHours(hour, minute, 0, 0);
    if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }

  const hasYear = /\b\d{4}\b/.test(cleaned);
  const candidateText = hasYear ? cleaned : `${cleaned} ${new Date(nowMs).getFullYear()}`;
  let parsed = Date.parse(candidateText);
  if (Number.isFinite(parsed)) {
    if (!hasYear && parsed < nowMs - 86_400_000) {
      parsed = Date.parse(`${cleaned} ${new Date(nowMs).getFullYear() + 1}`);
    }
    if (Number.isFinite(parsed) && parsed > nowMs - 86_400_000) return new Date(parsed).toISOString();
  }
  return new Date(nowMs + fallbackDurationMs).toISOString();
}

function parseClaudeCliWindow(
  text: string,
  label: RegExp,
  windowType: UsageWindow["windowType"],
  durationMs: number,
): UsageWindow | null {
  const match = label.exec(text);
  if (!match || match.index == null) return null;
  const tail = text.slice(match.index, match.index + 1_400);
  const boundary = tail.slice(1).search(/current\s+(?:session|week)/i);
  const block = boundary >= 0 ? tail.slice(0, boundary + 1) : tail;
  const percentMatch = block.match(/([0-9]{1,3}(?:\.[0-9]+)?)\s*%\s*(used|spent|consumed|left|remaining|available)?/i);
  if (!percentMatch) return null;
  const rawPercent = Math.max(0, Math.min(100, Number(percentMatch[1])));
  if (!Number.isFinite(rawPercent)) return null;
  const qualifier = percentMatch[2]?.toLowerCase();
  const percentUsed = qualifier === "used" || qualifier === "spent" || qualifier === "consumed"
    ? rawPercent
    : 100 - rawPercent;
  const resetMatch = block.match(/resets?\s*(?:at\s*)?([^\n\r]+)/i);
  const resetsAt = parseClaudeCliReset(resetMatch?.[0] ?? null, durationMs);
  return {
    provider: "claude",
    windowType,
    percentUsed,
    resetsAt,
    resetsInMs: computeResetsInMs(resetsAt),
    windowDurationMs: durationMs,
  };
}

function parseClaudeCliUsage(text: string): UsageWindow[] {
  const clean = stripAnsi(text);
  const panelStart = clean.toLowerCase().lastIndexOf("settings:");
  const panel = panelStart >= 0 ? clean.slice(panelStart) : clean;
  return [
    parseClaudeCliWindow(panel, /current\s+session/i, "five_hour", 5 * 60 * 60_000),
    parseClaudeCliWindow(panel, /current\s+week\s*\(all\s+models\)/i, "weekly", 7 * 24 * 60 * 60_000),
  ].filter((window): window is UsageWindow => window != null);
}

async function captureClaudeCliUsage(logger: Logger, configHome?: string): Promise<string> {
  const spawnHelperRepair = ensureNodePtySpawnHelperExecutable();
  if (spawnHelperRepair.status === "failed") {
    throw new Error(
      `node-pty spawn-helper (${spawnHelperRepair.path ?? "spawn-helper"}) is not executable: ${spawnHelperRepair.error}`,
    );
  }
  const nodePty = await loadNodePty();
  const resolved = requireInstalledPinnedProviderExecutable("claude", () => resolveClaudeCodeExecutable());
  const env = {
    ...process.env,
    ...providerSelfUpdateEnv("claude"),
    TERM: "xterm-256color",
    ...(configHome ? { [PROVIDER_INSTANCE_ENV_KEY.claude]: configHome } : {}),
  };
  const invocation = resolveCliSpawnInvocation(resolved.path, [], env);
  const ptyArgs = invocation.windowsVerbatimArguments ? invocation.args.join(" ") : invocation.args;
  const cwd = path.join(resolveDefaultAdeHome(null), "cache", "claude-usage-probe");
  await fs.promises.mkdir(cwd, { recursive: true });

  return await new Promise<string>((resolve, reject) => {
    let output = "";
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const answeredPrompts = new Set<string>();
    const terminal = nodePty.spawn(invocation.command, ptyArgs, {
      name: "xterm-256color",
      cols: 100,
      rows: 40,
      cwd,
      env,
    });
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(enterTimer);
      if (settleTimer) clearTimeout(settleTimer);
      try {
        terminal.kill();
      } catch {
        // already exited
      }
      if (error) reject(error);
      else resolve(output);
    };
    const timeout = setTimeout(() => {
      finish(new Error(`Claude CLI /usage timed out after ${CLAUDE_CLI_USAGE_TIMEOUT_MS}ms`));
    }, CLAUDE_CLI_USAGE_TIMEOUT_MS);
    timeout.unref?.();
    const enterTimer = setInterval(() => {
      try {
        terminal.write("\r");
      } catch {
        // process is exiting
      }
    }, 800);
    enterTimer.unref?.();

    terminal.onData((chunk) => {
      if (output.length < 120_000) output += chunk.slice(0, 120_000 - output.length);
      const clean = stripAnsi(output);
      const lower = clean.toLowerCase();
      const promptResponses = [
        ["do you trust the files in this folder?", "y\r"],
        ["quick safety check:", "\r"],
        ["yes, i trust this folder", "\r"],
        ["ready to code here?", "\r"],
        ["press enter to continue", "\r"],
      ] as const;
      for (const [prompt, response] of promptResponses) {
        if (lower.includes(prompt) && !answeredPrompts.has(prompt)) {
          answeredPrompts.add(prompt);
          terminal.write(response);
        }
      }
      if (lower.includes("login") && (lower.includes("not signed in") || lower.includes("authentication required"))) {
        finish(new Error("Claude CLI sign-in is required."));
        return;
      }
      if (parseClaudeCliUsage(clean).length > 0 && !settleTimer) {
        settleTimer = setTimeout(() => finish(), 700);
      }
    });
    terminal.onExit(({ exitCode }) => {
      if (parseClaudeCliUsage(output).length > 0) finish();
      else finish(new Error(`Claude CLI exited before returning usage (${exitCode}).`));
    });

    setTimeout(() => {
      if (settled) return;
      try {
        terminal.write("/usage\r");
      } catch (error) {
        logger.debug("usage.refresh.phase", {
          provider: "claude",
          phase: "cli_write",
          outcome: "error",
          errorKind: errorKindForThrown(error),
        });
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    }, 500).unref?.();
  });
}

async function pollClaudeViaCli(
  logger: Logger,
  configHome?: string,
): Promise<FreshUsageProviderPollResult> {
  try {
    const output = await captureClaudeCliUsage(logger, configHome);
    const windows = parseClaudeCliUsage(output);
    if (windows.length === 0) {
      return {
        windows: [],
        source: "cli",
        errors: ["claude: CLI usage response contained no recognized windows"],
        errorKind: "invalid_response",
      };
    }
    return { windows, source: "cli", errors: [] };
  } catch (error) {
    const message = getErrorMessage(error);
    const isAuth = message === "Claude CLI sign-in is required." || isClaudeRuntimeAuthError(message);
    return {
      windows: [],
      source: "cli",
      errors: [`claude: CLI fallback failed: ${message}`],
      errorKind: isAuth ? "auth" : errorKindForThrown(error) === "timeout" ? "timeout" : "unavailable",
    };
  }
}

// Cursor usage polling was removed in 2026-05 — Cursor only exposes
// team-admin endpoints (/teams/spend, /teams/filtered-usage-events,
// /teams/daily-usage-data) with no personal-user surface, so the per-user
// drawer state could never be meaningful for the typical ADE user.

/**
 * One local provider account the quota poller has to read.
 *
 * A machine can hold several Claude or Codex logins, each one a provider config
 * directory (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`). The poller therefore reads a
 * *set* of homes rather than one, and never by mutating `process.env` — every
 * read takes the home explicitly and every spawn gets a per-call env object.
 */
type QuotaInstance = {
  id: string;
  label: string;
  accentColor?: string;
  /** Absolute path to this account's provider config directory. */
  configHome: string;
  isDefault: boolean;
  /** What the registry last recorded for this account, if anything. */
  account?: ProviderAccountIdentity;
  /** Present when the registry knows whether this account has a login. */
  signedIn?: boolean;
  /** True when the saved login for this account is known broken. */
  loginBroken?: boolean;
};

/** Providers that can hold more than one local login. */
type QuotaInstanceProvider = "claude" | "codex";

/** The one account a machine with no registry (or an unreadable one) has. */
function fallbackQuotaInstance(provider: QuotaInstanceProvider): QuotaInstance {
  return {
    id: defaultProviderInstanceId(provider),
    label: "Default",
    configHome: provider === "claude" ? claudeConfigHome() : codexConfigHome(),
    isDefault: true,
  };
}

/**
 * Every local account for a provider, the default first.
 *
 * The registry synthesizes the machine's pre-existing login as the default
 * instance, so a machine that has never created a second account returns
 * exactly one entry and the poller behaves as it did before accounts existed.
 * An unreadable registry degrades to that same single entry rather than to a
 * poll that reads nothing.
 *
 * Default first because its result decides the provider-level facts that stay
 * singular: the status line's account email, the poll `source`, and the Codex
 * spend-control / 7-day series.
 */
function listQuotaInstances(provider: QuotaInstanceProvider): QuotaInstance[] {
  try {
    const mapped: QuotaInstance[] = getMachineProviderInstanceStore()
      .list(provider)
      .filter((instance) => instance.configHome.trim().length > 0)
      .map((instance) => ({
        id: instance.id,
        label: instance.label,
        ...(instance.accentColor ? { accentColor: instance.accentColor } : {}),
        configHome: instance.configHome,
        isDefault: instance.isDefault,
        signedIn: instance.signedIn,
        ...(instance.loginBroken ? { loginBroken: true } : {}),
        ...(instance.account ? { account: instance.account } : {}),
      }));
    if (mapped.length === 0) return [fallbackQuotaInstance(provider)];
    return mapped.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  } catch {
    return [fallbackQuotaInstance(provider)];
  }
}

/**
 * The config home to pass to a per-account reader, or `undefined` for the
 * base identity.
 *
 * `undefined` is load-bearing rather than lazy: the credential readers treat an
 * absent home as "this machine's default account" and run exactly the code path
 * they ran before accounts existed — the fixed `~/.claude/.credentials.json`
 * and, on macOS, the bare `Claude Code-credentials` Keychain item. Passing the
 * default account's resolved home instead would quietly change both (a scoped
 * home reads its own credentials file and its own suffixed Keychain item). The
 * selected/default flag is mutable: a secondary account can be promoted to
 * default, but it must still read its own home.
 */
function scopedConfigHome(
  provider: QuotaInstanceProvider,
  instance: QuotaInstance,
): string | undefined {
  return isBaseProviderInstance({ id: instance.id, provider }) ? undefined : instance.configHome;
}

/**
 * Whether this Claude poll may open the macOS Keychain.
 *
 * The default account's background polls stay on the credentials file and the
 * in-memory cache: that Keychain lookup is what used to prompt and stall
 * unattended refreshes. A scoped account often has no credentials file at
 * all — Claude Code files its login under a namespaced Keychain item — so a
 * background poll that refuses the Keychain can never see it. The read is
 * cached per account, so the Keychain is opened once per process, then the
 * cache serves every later poll.
 *
 * The cache holds a token for about eight hours. Without another Keychain
 * read, the default account's background polls then stop, and its meters
 * freeze until the user refreshes. So once a poll in this process has read
 * the default login from the Keychain (`defaultKeychainRead`), background
 * polls may read it again: the user has already allowed that lookup.
 */
export function claudePollAllowsKeychain(
  reason: UsageProviderPollContext["reason"],
  configHome: string | undefined,
  defaultKeychainRead = defaultClaudeKeychainRead,
): boolean {
  if (configHome?.trim()) return true;
  return reason === "user" || defaultKeychainRead;
}

/**
 * True after a poll in this process opened the Keychain for the default
 * Claude account and found its login there. False again after a read that
 * the Keychain refused. Process-local: a new brain waits for the next user
 * poll before it reads that Keychain item in the background.
 */
let defaultClaudeKeychainRead = false;

/**
 * Per-account rate-limit memory for multi-account providers.
 *
 * The scheduler's failure and backoff state is per provider, and a healthy
 * account used to erase it for a throttled sibling: the merged poll had windows
 * to show, so nothing backed off, and the account that had just answered 429
 * was asked again on the next cadence tick. That is how a transient throttle
 * becomes a sustained one — and the throttled account, having no earlier
 * reading to carry, is the one the user sees stuck at "No usage yet".
 *
 * So each account remembers when it may be asked again. A `Retry-After` from
 * the provider wins; otherwise the wait doubles from two minutes up to fifteen,
 * and a read that produced windows clears it (an empty-but-OK response keeps
 * the ladder step, so the next failure does not restart at the base). Process-
 * local by design: a restart is a fresh, policed attempt.
 *
 * A skipped account returns `null` from its instance poll exactly like an
 * unreadable login, which is what carries its previous windows forward in
 * `mergeInstancePollResults`.
 */
const ACCOUNT_RATE_LIMIT_BASE_COOLDOWN_MS = 2 * 60_000;
const ACCOUNT_RATE_LIMIT_MAX_COOLDOWN_MS = 15 * 60_000;
type AccountRateLimitEntry = { nextAttemptAtMs: number; failureCount: number };
const accountRateLimits = new Map<string, AccountRateLimitEntry>();

function accountRateLimitNextAttemptAtMs(accountId: string, nowMs: number = Date.now()): number {
  const entry = accountRateLimits.get(accountId);
  // An elapsed entry is returned as "free" but deliberately NOT deleted: its
  // `failureCount` is the ladder step the next failure doubles from. An entry
  // leaves the map only on a read that produced windows, so a long-lived
  // process holds one small record per account id ever polled *without* a
  // windows-producing read — bounded in practice by the number of accounts the
  // machine has had, and the price of escalating instead of pinning every
  // failure at the base wait.
  if (!entry || entry.nextAttemptAtMs <= nowMs) return 0;
  return entry.nextAttemptAtMs;
}

const CLAUDE_BACKGROUND_REFRESH_INTERVAL_MS = 30 * 60_000;

/**
 * When each account last had its stale Claude login refreshed by a background
 * poll, by usage account id.
 *
 * ADE never refreshes a Claude token itself (see `readClaudeLogin`), and smart
 * balance does not send a chat to an account it has no reading for, so an
 * idle account's login has no chat coming to refresh it. A background poll
 * runs the Claude CLI for it instead, which refreshes and saves its own token,
 * at most once per {@link CLAUDE_BACKGROUND_REFRESH_INTERVAL_MS} per account so
 * a CLI that keeps failing is not spawned on every cadence tick.
 */
const claudeBackgroundRefreshAt = new Map<string, number>();

/**
 * The access token the usage API last rejected with a 401, by usage account id.
 * Re-reading the login returns that same token until the CLI replaces it, so a
 * background poll answers the 401 again without sending the token; the
 * refresh allowance decides when the CLI tries again.
 */
const rejectedClaudeTokens = new Map<string, string>();

function claimClaudeBackgroundRefresh(accountId: string, nowMs: number = Date.now()): boolean {
  const last = claudeBackgroundRefreshAt.get(accountId);
  if (last !== undefined && nowMs - last < CLAUDE_BACKGROUND_REFRESH_INTERVAL_MS) return false;
  claudeBackgroundRefreshAt.set(accountId, nowMs);
  return true;
}

/** Drops the per-account cooldowns so a test starts from a clean cadence. */
function resetAccountRateLimitsForTest(): void {
  accountRateLimits.clear();
  accountLogins.clear();
  runtimeAuthFailedTokens.clear();
  runtimeAuthFailureGenerations.clear();
  accountRecoveryRevisions.clear();
  lastSeenClaudeTokens.clear();
  claudeBackgroundRefreshAt.clear();
  rejectedClaudeTokens.clear();
}

/**
 * The last login state each account's poll saw, by usage account id.
 *
 * Smart balance reads this through `UsageAccount.login`: an account whose
 * login is gone keeps its old windows on screen until they reset, and those
 * windows must not make it look like the account with the most room.
 */
const accountLogins = new Map<string, UsageAccountLogin>();
/**
 * Accounts whose real chat/prewarm failed authentication on this computer,
 * mapped to the access token that was present when auth failed (`null` if no
 * token was cached/observed yet). Until a live request succeeds (chat, prewarm,
 * or usage API/CLI returning windows) or a fresh sign-in replaces the token,
 * an unverified local Keychain read (`ok`/`expired`) or a 401 must not clear
 * the confirmed `signed_out` mark.
 */
const runtimeAuthFailedTokens = new Map<string, string | null>();
/**
 * Monotonic per-account generation bumped on each confirmed auth failure
 * (real chat/prewarm or confirmed CLI sign-out) so an in-flight usage request
 * that started before the failure can never clear or overwrite it later.
 */
const runtimeAuthFailureGenerations = new Map<string, number>();
/**
 * Monotonic per-account revision bumped on every confirmed live recovery
 * (chat/prewarm turn success or live usage/CLI windows), even when the account
 * is already `ok`. Kept separate from `runtimeAuthFailureGenerations` so late
 * credential reads, stale 401s, or CLI auth probes that started before the
 * recovery never overwrite the newer working state.
 */
const accountRecoveryRevisions = new Map<string, number>();
/** Last access token observed per account so `reportProviderAccountAuthFailure` can bind it synchronously. */
const lastSeenClaudeTokens = new Map<string, string>();
const accountLoginListeners = new Set<() => void>();

function notifyAccountLoginListeners(): void {
  for (const listener of accountLoginListeners) {
    try {
      listener();
    } catch {
      // One listener failing must not block other services from updating.
    }
  }
}

function noteAccountLogin(accountId: string, instanceId: string, login: UsageAccountLogin): void {
  const previous = accountLogins.get(accountId);
  accountLogins.set(accountId, login);
  // The registry reports `signedIn` from the email in the config home, which
  // outlives a cleared login. Every account list (model picker, Settings, the
  // AI status) reads the registry, so it learns the real state here.
  try {
    getMachineProviderInstanceStore().setLoginBroken(instanceId, login === "signed_out");
  } catch {
    // An unreadable registry already degrades every reader to its defaults.
  }
  if (previous !== login) notifyAccountLoginListeners();
}

/**
 * Records that an account's login failed authentication during a real chat or
 * prewarm on this computer, so the top-bar chip, Settings card, and usage
 * snapshot immediately mark it signed out — even when another computer can
 * still read that account's usage.
 */
export function reportProviderAccountAuthFailure(
  provider: ProviderInstanceProvider,
  instanceId: string,
): void {
  const trimmedId = instanceId.trim();
  if (!trimmedId) return;
  const accountId = usageAccountId({ provider, instanceId: trimmedId });
  if (provider === "claude") {
    try {
      const store = getMachineProviderInstanceStore();
      const instance = store.get(trimmedId);
      const configHome = instance && !isBaseProviderInstance(instance) ? instance.configHome : undefined;
      invalidateCachedClaudeCredentials(configHome);
    } catch {
      invalidateCachedClaudeCredentials();
    }
  }
  runtimeAuthFailureGenerations.set(accountId, (runtimeAuthFailureGenerations.get(accountId) ?? 0) + 1);
  runtimeAuthFailedTokens.set(accountId, lastSeenClaudeTokens.get(accountId) ?? null);
  noteAccountLogin(accountId, trimmedId, "signed_out");
}

/**
 * Clears a previous signed-out mark once a real turn succeeds on that account
 * on this computer. No-op when the account is not currently marked signed out.
 */
export function reportProviderAccountAuthRestored(
  provider: ProviderInstanceProvider,
  instanceId: string,
): void {
  const trimmedId = instanceId.trim();
  if (!trimmedId) return;
  const accountId = usageAccountId({ provider, instanceId: trimmedId });
  // Advance recovery revision unconditionally (even when already `ok`) so any
  // in-flight credential read or CLI auth probe that started before this live
  // turn succeeded cannot overwrite the recovered state when it settles later.
  accountRecoveryRevisions.set(accountId, (accountRecoveryRevisions.get(accountId) ?? 0) + 1);
  runtimeAuthFailedTokens.delete(accountId);
  rejectedClaudeTokens.delete(accountId);
  let brokenInStore = false;
  try {
    brokenInStore = getMachineProviderInstanceStore().get(trimmedId)?.loginBroken === true;
  } catch {
    // ignore
  }
  const currentLogin = accountLogins.get(accountId);
  if (currentLogin !== "signed_out" && currentLogin !== "expired" && !brokenInStore) return;
  noteAccountLogin(accountId, trimmedId, "ok");
}

/**
 * Reads the saved login of Claude accounts marked signed out, now, for a
 * refresh the user asked for. Returns the ids whose login works again.
 *
 * Only a usage poll clears the signed-out mark, and a background poll serves
 * the credential miss cache, so a fresh sign-in stayed "signed out" for one
 * idle poll cycle (up to five minutes). The add-account sheet refreshes once
 * when its login shell exits, so it reported a successful sign-in as failed.
 * `instanceId` re-reads that one account even when it is not marked.
 */
export async function recheckSignedOutLogins(
  args: { provider?: ProviderInstanceProvider; instanceId?: string; afterLogin?: boolean } = {},
): Promise<string[]> {
  if (args.provider && args.provider !== "claude") return [];
  const wanted = args.instanceId?.trim();
  const store = getMachineProviderInstanceStore();
  // A Claude pass account has no login file to read (its token joins at the spawn).
  const targets = store.list("claude").filter((instance) => (
    (wanted ? instance.id === wanted : instance.loginBroken === true) && !store.cloudPassOf(instance.id)
  ));
  const restored: string[] = [];
  await Promise.all(targets.map(async (instance) => {
    const accountId = usageAccountId({ provider: "claude", instanceId: instance.id });
    const authGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
    const recoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
    const configHome = isBaseProviderInstance(instance) ? undefined : instance.configHome;
    invalidateCachedClaudeCredentials(configHome);
    const login = await readClaudeLogin({
      allowKeychain: true,
      skipMissCache: true,
      ...(configHome ? { configHome } : {}),
    }).catch((): ClaudeLoginRead => ({ state: "unreadable" }));
    if (login.state === "unreadable") return;
    // An inconclusive file fallback after a Keychain read failure must never
    // clear a confirmed sign-out or publish `ok` without a conclusive read.
    if ((login.state === "ok" || login.state === "expired") && login.keychainFailed === true) return;
    if ((runtimeAuthFailureGenerations.get(accountId) ?? 0) !== authGen) return;
    if ((accountRecoveryRevisions.get(accountId) ?? 0) !== recoveryRev) return;
    if (login.state === "ok") lastSeenClaudeTokens.set(accountId, login.credentials.accessToken);
    let confirmedRecovery = false;
    if (runtimeAuthFailedTokens.has(accountId)) {
      const rejectedToken = runtimeAuthFailedTokens.get(accountId) ?? null;
      // Keep confirmed runtime auth failure unless a genuinely new token
      // replaced it (or an interactive login flow just completed with no prior
      // token baseline).
      const replaced = login.state === "ok"
        && (rejectedToken !== null ? login.credentials.accessToken !== rejectedToken : args.afterLogin === true);
      if (!replaced) {
        if (login.state === "ok" && rejectedToken === null) {
          runtimeAuthFailedTokens.set(accountId, login.credentials.accessToken);
        }
        return;
      }
      confirmedRecovery = true;
    } else if (login.state === "ok" && (accountLogins.get(accountId) === "signed_out" || instance.loginBroken === true)) {
      confirmedRecovery = true;
    }
    if (confirmedRecovery) {
      // Advance recovery revision BEFORE clearing failure and publishing `ok`
      // so any pending CLI auth probe that started earlier cannot stamp
      // `signed_out` over this verified replacement.
      accountRecoveryRevisions.set(accountId, (accountRecoveryRevisions.get(accountId) ?? 0) + 1);
      runtimeAuthFailedTokens.delete(accountId);
    }
    noteAccountLogin(accountId, instance.id, login.state);
    if (login.state !== "signed_out" && instance.loginBroken === true) restored.push(instance.id);
  }));
  return restored;
}

/**
 * Each account's login state on this machine. A poll's reading wins. With
 * none, an account the registry counts as signed in here (its email is known
 * and no poll found the login broken) is `ok`: Codex polls never record a
 * state, and a Codex login kept in the keyring has no file to read, so its row
 * said "Unknown" while Settings said "Signed in" for the same account.
 */
function attachAccountLogins(
  accounts: UsageAccount[],
  listInstances: (provider: QuotaInstanceProvider) => QuotaInstance[],
): void {
  const signedInHere = new Set<string>();
  const brokenHere = new Set<string>();
  for (const provider of ["claude", "codex"] as const) {
    for (const instance of listInstances(provider)) {
      const id = usageAccountId({ provider, instanceId: instance.id });
      if (instance.loginBroken === true) brokenHere.add(id);
      else if (instance.signedIn === true) signedInHere.add(id);
    }
  }
  for (const account of accounts) {
    if (account.notSignedInHere) continue;
    const login = accountLogins.get(account.id)
      ?? (brokenHere.has(account.id) ? "signed_out" : signedInHere.has(account.id) ? "ok" : undefined);
    if (login) account.login = login;
  }
}

/**
 * Mark accounts the provider is throttling and that have nothing to show.
 *
 * Without it the row's only words are "No usage yet" — the same sentence a
 * brand-new account gets — which is what made a throttle read as a broken
 * account. Only accounts with no unexpired window are marked: a carried
 * reading still answers the question the row exists to answer, and the host's
 * own status already says it is stale.
 *
 * `message` is the STATE, not the sentence: "Rate-limited". The retry phrase
 * and its countdown belong to the client, which is the only side that knows
 * "now" — a host-rendered clock would be stale between polls.
 *
 * The `notice` is deliberately local: it describes THIS machine's last attempt,
 * so `boundPeerAccount` drops it when accounts travel in a rollup.
 */
function attachAccountRateLimitNotices(
  accounts: UsageAccount[],
  windows: readonly UsageWindow[],
  nowMs: number = Date.now(),
): void {
  for (const account of accounts) {
    const nextAttemptAtMs = accountRateLimitNextAttemptAtMs(account.id, nowMs);
    if (nextAttemptAtMs <= 0) continue;
    if (windows.some((window) => window.provider === account.provider && window.accountId === account.id)) continue;
    account.notice = {
      message: "Rate-limited",
      nextRetryAt: new Date(nextAttemptAtMs).toISOString(),
    };
  }
}

function noteAccountPollOutcome(
  accountId: string,
  result: UsageProviderPollResult | null,
  nowMs: number = Date.now(),
): void {
  // `null` is "not asked" or "no login either way", never a verdict on the
  // account's quota, so it must not move the cooldown in either direction.
  if (!result) return;
  if (result.errorKind !== "rate_limited") {
    if (result.windows.length > 0) accountRateLimits.delete(accountId);
    return;
  }
  const failureCount = (accountRateLimits.get(accountId)?.failureCount ?? 0) + 1;
  const exponential = Math.min(
    ACCOUNT_RATE_LIMIT_MAX_COOLDOWN_MS,
    ACCOUNT_RATE_LIMIT_BASE_COOLDOWN_MS * 2 ** Math.min(3, failureCount - 1),
  );
  // Mirrors `providerBackoffMs`: the provider's own `Retry-After` is honoured
  // however long it is, and the exponential only sets the floor.
  const cooldownMs = Math.max(result.retryAfterMs ?? 0, exponential);
  accountRateLimits.set(accountId, { nextAttemptAtMs: nowMs + cooldownMs, failureCount });
}

/**
 * Fold one provider's per-account results into the single result the scheduler
 * consumes.
 *
 * `null` means the account has nothing to report this pass — no readable
 * login, or a poll skipped inside the account's own rate-limit cooldown (see
 * `pollQuotaInstances`). It contributes no windows and no error, because a
 * second account the user has not signed into yet must not raise a failure a
 * single-account machine would never have seen. It is not a sign-out, though — a scoped macOS login can
 * live only in the Keychain, and a miss still happens — so the account's last
 * windows are carried forward (bounded by their own reset times) instead of
 * vanishing on every restart.
 *
 * Windows are stamped with their own account here, which is the only place that
 * knows which home produced them. Provider-level facts that cannot be plural
 * (`source`, `errorKind`, `retryAfterMs`, Codex's spend control and 7-day
 * series, Claude's extra usage) come from the DEFAULT account, so a
 * single-account machine gets byte-equivalent output.
 */
function mergeInstancePollResults(
  provider: QuotaInstanceProvider,
  entries: ReadonlyArray<{ instance: QuotaInstance; result: UsageProviderPollResult | null }>,
  previousSnapshot?: UsageSnapshot,
): UsageProviderPollResult {
  const fresh: Array<{ instance: QuotaInstance; result: FreshUsageProviderPollResult }> = [];
  const unreadableAccounts: QuotaInstance[] = [];
  let preservedSource: UsageProviderSource | undefined;
  let preservedDefaultSource: UsageProviderSource | undefined;
  let preservedDefault: QuotaInstance | undefined;
  let preserved = false;
  for (const entry of entries) {
    if (!entry.result) {
      // Every `null` result — a login this pass could not read, and a
      // rate-limited account the poll deliberately skipped — carries its
      // previous windows below. The default used to be excluded here, which
      // blanked exactly the account the skip path was written to protect.
      unreadableAccounts.push(entry.instance);
      continue;
    }
    if (entry.result.disposition === "preserve_previous") {
      preserved = true;
      if (entry.instance.isDefault) {
        preservedDefault = entry.instance;
        preservedDefaultSource = entry.result.source;
      }
      preservedSource = preservedSource ?? entry.result.source;
      continue;
    }
    if (entry.result.disposition === "not_signed_in") continue;
    fresh.push({ instance: entry.instance, result: entry.result });
  }
  if (fresh.length === 0) {
    // Nothing was authoritatively checked. Preserving is the whole-provider
    // answer, which is what it was when a provider had one account.
    if (preserved && preservedSource) {
      return { disposition: "preserve_previous", windows: [], errors: [], source: preservedSource };
    }
    if (preserved) return { disposition: "preserve_previous", windows: [], errors: [] };
    return { windows: [], errors: [] };
  }
  const base = (fresh.find((entry) => entry.instance.isDefault) ?? fresh[0]!).result;
  const previousDefaultStatus = preservedDefault
    ? previousSnapshot?.providerStatus?.[provider]
    : undefined;
  const previousDefaultAccountId = preservedDefault
    ? usageAccountId({ provider, instanceId: preservedDefault.id })
    : undefined;
  const polledAt = nowIso();
  const windows: UsageWindow[] = previousDefaultAccountId
    ? filterUnexpiredCarriedWindows(
      previousSnapshot?.windows
        .filter((window) => window.provider === provider
          && (!window.accountId || window.accountId === previousDefaultAccountId))
        .map((window) => ({ ...window, accountId: window.accountId ?? previousDefaultAccountId })) ?? [],
      polledAt,
    )
    : [];
  const errors: string[] = [];
  for (const { instance, result } of fresh) {
    const accountId = usageAccountId({ provider, instanceId: instance.id });
    if (result.windows.length > 0) {
      for (const window of result.windows) windows.push({ ...window, accountId, readAt: polledAt });
    } else {
      // An account that answered with no windows must not erase its last usable
      // reading while the provider is transiently unavailable. That applies to
      // the DEFAULT account too: the provider-level reconciliation only carries
      // previous windows when nothing read fresh at all, so one healthy sibling
      // used to be enough to blank it. Windows that predate account
      // attribution belong to the default and are adopted here, exactly as the
      // preserved-default path above does.
      windows.push(...filterUnexpiredCarriedWindows(
        previousSnapshot?.windows
          .filter((window) => (
            window.provider === provider
            && (window.accountId ? window.accountId === accountId : instance.isDefault)
          ))
          .map((window) => (window.accountId ? window : { ...window, accountId })) ?? [],
        polledAt,
      ));
      // The error stays below so the UI can show the degraded poll honestly.
    }
    errors.push(...result.errors);
  }
  const freshWindowCount = fresh.reduce((sum, entry) => sum + entry.result.windows.length, 0);
  if (freshWindowCount > 0) {
    for (const instance of unreadableAccounts) {
      // No login was readable for this account this pass. Keep its last reading
      // (until its own reset) rather than erasing a signed-in account's quota
      // because the only copy of its token is a Keychain item a background poll
      // may not open. A genuinely signed-out account has no previous windows to
      // carry, and a removed one is no longer in `entries` at all.
      //
      // Only when something was actually read elsewhere: with zero fresh
      // windows the whole-provider reconciliation in `buildProviderWindows`
      // already carries every previous window and marks the provider stale.
      const accountId = usageAccountId({ provider, instanceId: instance.id });
      windows.push(...filterUnexpiredCarriedWindows(
        previousSnapshot?.windows.filter((window) => (
          window.provider === provider && window.accountId === accountId
        )) ?? [],
        polledAt,
      ));
    }
  }
  const previousExtraUsage = preservedDefault
    ? previousSnapshot?.extraUsage.find((extra) => extra.provider === provider)
    : undefined;
  const previousDailyUsage7d = preservedDefault
    ? previousSnapshot?.dailyUsage7d?.[provider]
    : undefined;
  const previousProviderMessages = preservedDefault
    ? previousSnapshot?.providerMessages?.filter((message) => message.provider === provider)
    : undefined;
  const previousSpendControlReached = preservedDefault
    ? previousSnapshot?.spendControlReached
    : undefined;
  const source = previousDefaultStatus?.source
    ?? preservedDefaultSource
    ?? (preservedDefault ? preservedSource : base.source);
  return {
    windows,
    errors,
    // How many of `windows` a live read produced this pass. `windows` also
    // carries previous readings for accounts that failed or could not be read,
    // so it is not a success signal on its own.
    freshWindowCount,
    ...(source ? { source } : {}),
    ...(base.errorKind ? { errorKind: base.errorKind } : {}),
    ...(base.retryAfterMs != null ? { retryAfterMs: base.retryAfterMs } : {}),
    ...(previousExtraUsage !== undefined
      ? { extraUsage: previousExtraUsage }
      : (base.extraUsage !== undefined ? { extraUsage: base.extraUsage } : {})),
    ...(previousDailyUsage7d !== undefined
      ? { dailyUsage7d: previousDailyUsage7d }
      : (base.dailyUsage7d ? { dailyUsage7d: base.dailyUsage7d } : {})),
    ...(previousProviderMessages !== undefined
      ? { providerMessages: previousProviderMessages }
      : (base.providerMessages ? { providerMessages: base.providerMessages } : {})),
    ...(typeof previousSpendControlReached === "boolean"
      ? { spendControlReached: previousSpendControlReached }
      : (typeof base.spendControlReached === "boolean"
        ? { spendControlReached: base.spendControlReached }
        : {})),
  };
}

/**
 * Poll every local account once, skipping any account inside its own
 * rate-limit cooldown.
 *
 * The skip is the whole point: an account whose provider just said "slow down"
 * is not asked again until its own `Retry-After` elapses, while its siblings
 * keep polling. A skipped account returns `null`, exactly like a login this
 * pass could not read, which is what carries its previous windows forward in
 * `mergeInstancePollResults`. When every account is cooling down, the provider
 * reports a preserved state rather than a fresh empty one, so the scheduler's
 * failure count does not grow over attempts deliberately not taken.
 */
async function pollQuotaInstances(
  logger: Logger,
  provider: QuotaInstanceProvider,
  context: UsageProviderPollContext,
  instances: readonly QuotaInstance[],
  preservedSource: UsageProviderSource,
  pollInstance: (
    logger: Logger,
    context: UsageProviderPollContext,
    instance: QuotaInstance,
  ) => Promise<UsageProviderPollResult | null>,
): Promise<UsageProviderPollResult> {
  let skippedForRateLimit = 0;
  const entries = await Promise.all(instances.map(async (instance) => {
    const accountId = usageAccountId({ provider, instanceId: instance.id });
    if (accountRateLimitNextAttemptAtMs(accountId) > 0) {
      skippedForRateLimit += 1;
      return { instance, result: null };
    }
    const result = await pollInstance(logger, context, instance);
    noteAccountPollOutcome(accountId, result);
    return { instance, result };
  }));
  if (skippedForRateLimit > 0 && entries.every((entry) => entry.result === null)) {
    return { disposition: "preserve_previous", windows: [], errors: [], source: preservedSource };
  }
  return mergeInstancePollResults(provider, entries, context.previousSnapshot);
}

type ClaudeCliAuthFailureOutcome =
  | "confirmed_signed_out"
  | "store_unreadable"
  | "superseded_by_recovery"
  | "credential_changed";

/**
 * Only records `signed_out` from a Claude CLI auth error when:
 * 1. A current secret-read result succeeded or confirmed the item is missing
 *    (an unlocked Keychain whose `-w` secret read fails or an unresolvable
 *    overflow pointer stays inconclusive and never marks `signed_out`).
 * 2. No live recovery or verified replacement landed since the CLI attempt started.
 * 3. The stored credential did not change relative to `tokenBeforeCli` during
 *    the attempt (otherwise the CLI failure cannot be safely attributed to the
 *    current store credential, so the result stays inconclusive).
 *
 * When confirmed, records the failure in `runtimeAuthFailedTokens` bound to the
 * actually observed post-CLI store credential (never an unverified earlier HTTP
 * token) and bumps `runtimeAuthFailureGenerations` so subsequent unverified
 * credential reads preserve `loginBroken` until recovery is verified.
 */
async function noteClaudeCliAuthFailure(
  accountId: string,
  instanceId: string,
  configHome: string | undefined,
  keychainFailed: boolean,
  authGenBeforeAttempt: number,
  recoveryRevBeforeAttempt: number,
  tokenBeforeCli?: string,
  logger?: Logger,
): Promise<ClaudeCliAuthFailureOutcome> {
  if (keychainFailed) return "store_unreadable";
  const secretProbe = await probeClaudeKeychainSecret(configHome)
    .catch((): ClaudeKeychainSecretProbe => ({ state: "unreadable" }));
  if (secretProbe.state === "unreadable") return "store_unreadable";
  let observedToken: string | null;
  if (secretProbe.state === "readable" && secretProbe.accessToken) {
    observedToken = secretProbe.accessToken;
  } else {
    const fileProbe = await probeClaudeCredentialsFile(configHome)
      .catch((): ClaudeCredentialsFileProbe => ({ state: "unreadable", errorCode: "READ_ERROR" }));
    if (fileProbe.state === "unreadable") {
      logger?.warn("usage.poll.claude_credentials_file_unreadable", {
        operation: "probe_claude_credentials_file",
        errorCode: fileProbe.errorCode,
      });
      return "store_unreadable";
    }
    observedToken = fileProbe.state === "readable" ? (fileProbe.accessToken ?? null) : null;
  }
  if ((accountRecoveryRevisions.get(accountId) ?? 0) !== recoveryRevBeforeAttempt) {
    return "superseded_by_recovery";
  }
  if (tokenBeforeCli !== undefined) {
    if (observedToken !== null && observedToken !== tokenBeforeCli) {
      // Store credential changed between the pre-CLI read and the post-CLI probe;
      // leave inconclusive rather than attributing the CLI failure to the wrong token.
      return "credential_changed";
    }
  } else if (observedToken !== null) {
    // No pre-attempt baseline: we cannot prove the CLI rejected `observedToken`
    // rather than an earlier credential that was replaced mid-attempt. Preserve
    // any earlier binding and stay inconclusive so a fresh sign-in is never
    // bound as failed.
    return "credential_changed";
  }
  // If a newer failure already landed while this CLI attempt/probe was in flight,
  // leave that newer failure's bound token and generation untouched.
  if ((runtimeAuthFailureGenerations.get(accountId) ?? 0) !== authGenBeforeAttempt) {
    return "confirmed_signed_out";
  }
  // Both failure generation and recovery revision are still current, so bind
  // this confirmed failure to the verified rejected credential (`observedToken`,
  // updating e.g. from an earlier token A failure to a newer verified token B failure).
  runtimeAuthFailureGenerations.set(accountId, authGenBeforeAttempt + 1);
  if (tokenBeforeCli !== undefined || !runtimeAuthFailedTokens.has(accountId)) {
    runtimeAuthFailedTokens.set(accountId, observedToken);
  }
  noteAccountLogin(accountId, instanceId, "signed_out");
  return "confirmed_signed_out";
}

/**
 * Has the Claude CLI refresh an account's stale login from a background poll,
 * and returns its reading; `null` when the poll may not or the CLI did not
 * produce one.
 *
 * The next background poll reads the refreshed login: a scoped account's own
 * Keychain item, or the credentials file the CLI rewrites off macOS. The base
 * account on macOS is left out until a poll has read its Keychain item: before
 * that its background poll skips the Keychain, so a refresh there would
 * respawn the CLI on every allowance without being read.
 */
async function refreshClaudeLoginInBackground(
  logger: Logger,
  context: UsageProviderPollContext,
  instanceId: string,
  accountId: string,
  configHome: string | undefined,
  keychainFailed = false,
  failedToken?: string,
): Promise<UsageProviderPollResult | null> {
  if (context.reason === "user") return null;
  if (configHome === undefined && process.platform === "darwin" && !defaultClaudeKeychainRead) return null;
  if (!claimClaudeBackgroundRefresh(accountId)) return null;
  const authGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
  const recoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
  const refreshed = await measureUsagePhase(
    logger,
    { provider: "claude", phase: "cli_fallback", reason: context.reason },
    () => pollClaudeViaCli(logger, configHome),
  );
  if (refreshed.windows.length === 0) {
    if (refreshed.errorKind === "auth") {
      const outcome = await noteClaudeCliAuthFailure(
        accountId,
        instanceId,
        configHome,
        keychainFailed,
        authGen,
        recoveryRev,
        failedToken,
        logger,
      );
      if (
        (accountRecoveryRevisions.get(accountId) ?? 0) !== recoveryRev
        || outcome === "superseded_by_recovery"
        || outcome === "credential_changed"
      ) {
        return {
          disposition: "preserve_previous",
          windows: [],
          errors: [],
          source: "cli",
        };
      }
      if (outcome === "store_unreadable") {
        return {
          windows: [],
          source: "cli",
          extraUsage: null,
          errors: [process.platform === "darwin" ? "claude: Keychain could not be read" : "claude: credentials file could not be read"],
          errorKind: "unavailable",
        };
      }
      if (outcome === "confirmed_signed_out") {
        logger.warn("usage.poll.claude_background_refresh_failed", {
          instanceId,
          errorKind: refreshed.errorKind ?? null,
        });
        return refreshed;
      }
    }
    if ((accountRecoveryRevisions.get(accountId) ?? 0) !== recoveryRev) {
      return {
        disposition: "preserve_previous",
        windows: [],
        errors: [],
        source: "cli",
      };
    }
    logger.warn("usage.poll.claude_background_refresh_failed", {
      instanceId,
      errorKind: refreshed.errorKind ?? null,
    });
    return null;
  }
  if ((runtimeAuthFailureGenerations.get(accountId) ?? 0) === authGen) {
    accountRecoveryRevisions.set(accountId, (accountRecoveryRevisions.get(accountId) ?? 0) + 1);
    rejectedClaudeTokens.delete(accountId);
    runtimeAuthFailedTokens.delete(accountId);
    noteAccountLogin(accountId, instanceId, "ok");
  }
  return refreshed;
}

function claudePassOfInstance(instanceId: string): { key: string; email: string | null; check: ClaudePassCheck } | null {
  try {
    return getMachineProviderInstanceStore().cloudPassOf(instanceId);
  } catch {
    return null;
  }
}

function isClaudePassAccount(instanceId: string): boolean {
  return claudePassOfInstance(instanceId) !== null;
}

function claudePassUsageIdentity(pass: { email: string | null; check: ClaudePassCheck }): ProviderAccountIdentity {
  const email = claudePassVerifiedEmail(pass);
  return email ? { email } : {};
}

function claudePassMachines(pass: { key: string }, machineLabel: string): UsageAccount["machines"] {
  const use = claudePassUseOf(pass.key);
  return [{ label: machineLabel, ...(use.state === "seen" ? { checkedAt: new Date(use.lastSeenAt).toISOString() } : {}) }];
}

function withoutEmail(account: UsageAccount): UsageAccount {
  const { email: _email, ...rest } = account;
  return rest;
}

/**
 * Quota for ONE Claude account. `null` = this account's config home holds no
 * login, so it has nothing to report.
 */
async function pollClaudeInstance(
  logger: Logger,
  context: UsageProviderPollContext,
  instance: QuotaInstance,
): Promise<UsageProviderPollResult | null> {
  // A Claude pass account (cloud computer) has no login file or Keychain item
  // to read, so a read would mark it signed out. Its limits come from its own
  // turns (`rate_limit_event`, claudePassUse.ts): memory only, no read, no
  // network. Nothing seen yet → null, which shows no number, never 0 %.
  if (isClaudePassAccount(instance.id)) {
    const windows = claudePassUsageWindows(instance.id);
    return windows.length > 0 ? { windows, extraUsage: null, errors: [] } : null;
  }
  // The CLI probe is for a user who just asked — background polls must not
  // spawn Claude. The Keychain is narrower: the default account still skips
  // it on background polls (that lookup can prompt), but a scoped account's
  // only login is its namespaced Keychain item, so those polls may open it.
  // A successful read is cached per account, and later polls reuse the cache.
  const allowInteractiveSources = context.reason === "user";
  const configHome = scopedConfigHome("claude", instance);
  const accountId = usageAccountId({ provider: "claude", instanceId: instance.id });
  const allowKeychain = claudePollAllowsKeychain(context.reason, configHome);
  const readAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
  const readRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
  const login = await measureUsagePhase(
    logger,
    { provider: "claude", phase: "credentials", reason: context.reason },
    () => readClaudeLogin({
      allowKeychain,
      // A scoped background poll may open the Keychain once, then has to
      // honor the miss cache. Treating allowKeychain as "user initiated"
      // made every automatic poll of a missing login run `security` again.
      skipMissCache: context.reason === "user",
      includeExpiredAccessToken: true,
      ...(configHome ? { configHome } : {}),
    }),
  );
  if (!configHome && allowKeychain) {
    // Only a login that came out of the Keychain counts. A file login, or a
    // file found after the Keychain timed out or the prompt was cancelled,
    // says nothing about whether a background read would prompt.
    const source = login.state === "ok" ? login.credentials.source : login.state === "expired" ? login.source : undefined;
    if (source === "macos-keychain") defaultClaudeKeychainRead = true;
    else if (login.state === "unreadable") defaultClaudeKeychainRead = false;
  }
  const readStateStillCurrent = (runtimeAuthFailureGenerations.get(accountId) ?? 0) === readAuthGen
    && (accountRecoveryRevisions.get(accountId) ?? 0) === readRecoveryRev;
  if (login.state === "ok" && readStateStillCurrent) {
    lastSeenClaudeTokens.set(accountId, login.credentials.accessToken);
    // Keep an unbound (`null`) runtime auth failure record unbound on a mere
    // read: only an actual rejection (HTTP 401 / confirmed CLI auth error) or
    // non-afterLogin recheck may bind it, so a background poll that reads a
    // freshly signed-in token before hitting 429/5xx never blocks `afterLogin`.
  }
  const hasRuntimeAuthFailure = runtimeAuthFailedTokens.has(accountId);
  // On macOS the login lives in the Keychain. A read that skipped it saw only
  // the credentials file, so its miss says nothing about the account. When a
  // real chat/prewarm or confirmed CLI auth failure already marked the account
  // signed out, keep `signed_out` across unverified reads until a live request
  // succeeds (or a fresh sign-in proves recovery).
  if (
    readStateStillCurrent
    && login.state !== "unreadable"
    && (allowKeychain || process.platform !== "darwin" || login.state === "ok")
    && (!hasRuntimeAuthFailure || login.state === "signed_out")
  ) {
    noteAccountLogin(accountId, instance.id, login.state);
  }
  const keychainFailed = login.state === "unreadable"
    || ((login.state === "ok" || login.state === "expired") && login.keychainFailed === true);
  // When the macOS Keychain could not be read, never forward raw `401` or CLI
  // `authentication error` text into `buildProviderWindows`, which would
  // otherwise upgrade the inconclusive store error to a false `unauthed` prompt.
  const inconclusiveKeychainError = (
    source: "oauth" | "cli",
    retryAfterMs?: number,
  ): FreshUsageProviderPollResult => ({
    windows: [],
    source,
    extraUsage: null,
    errors: [process.platform === "darwin" ? "claude: Keychain could not be read" : "claude: credentials file could not be read"],
    errorKind: "unavailable",
    ...(retryAfterMs != null ? { retryAfterMs } : {}),
  });
  const preserveAfterRecovery = (source: "oauth" | "cli"): UsageProviderPollResult => ({
    disposition: "preserve_previous",
    windows: [],
    errors: [],
    source,
  });
  const markLiveLoginWorked = (requestAuthGen: number): void => {
    // Never let an in-flight usage response that started before a confirmed
    // runtime auth failure erase that newer signed-out mark.
    if ((runtimeAuthFailureGenerations.get(accountId) ?? 0) !== requestAuthGen) return;
    accountRecoveryRevisions.set(accountId, (accountRecoveryRevisions.get(accountId) ?? 0) + 1);
    rejectedClaudeTokens.delete(accountId);
    runtimeAuthFailedTokens.delete(accountId);
    noteAccountLogin(accountId, instance.id, "ok");
  };
  if (login.state === "expired") {
    // The CLI refreshes and saves its own token. A user poll runs it every
    // time; a background poll on a per-account allowance.
    if (allowInteractiveSources) {
      const cliAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
      const cliRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
      const cliResult = await measureUsagePhase(
        logger,
        { provider: "claude", phase: "cli_fallback", reason: context.reason },
        () => pollClaudeViaCli(logger, configHome),
      );
      if (cliResult.windows.length > 0) {
        markLiveLoginWorked(cliAuthGen);
      } else if (cliResult.errorKind === "auth") {
        const outcome = await noteClaudeCliAuthFailure(
          accountId,
          instance.id,
          configHome,
          keychainFailed,
          cliAuthGen,
          cliRecoveryRev,
          login.accessToken,
          logger,
        );
        if (
          (accountRecoveryRevisions.get(accountId) ?? 0) !== cliRecoveryRev
          || outcome === "superseded_by_recovery"
          || outcome === "credential_changed"
        ) {
          return preserveAfterRecovery("cli");
        }
        if (outcome === "store_unreadable") return inconclusiveKeychainError("cli");
      }
      return cliResult;
    }
    const refreshed = await refreshClaudeLoginInBackground(
      logger,
      context,
      instance.id,
      accountId,
      configHome,
      keychainFailed,
      login.accessToken,
    );
    if (refreshed) return refreshed;
    if (!instance.isDefault) return null;
    return {
      disposition: "preserve_previous",
      windows: [],
      errors: [],
      source: "oauth",
    };
  }
  if (login.state === "signed_out" || login.state === "unreadable") {
    // A secondary account with no credentials file is simply unsigned-in.
    // Spawning the Claude CLI for it holds a pty until the sign-in timeout.
    if (allowInteractiveSources && instance.isDefault) {
      const cliAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
      const cliRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
      const cliResult = await measureUsagePhase(
        logger,
        { provider: "claude", phase: "cli_fallback", reason: context.reason },
        () => pollClaudeViaCli(logger, configHome),
      );
      if (cliResult.windows.length > 0) {
        markLiveLoginWorked(cliAuthGen);
      } else if (cliResult.errorKind === "auth") {
        if ((accountRecoveryRevisions.get(accountId) ?? 0) !== cliRecoveryRev) {
          return preserveAfterRecovery("cli");
        }
        if (keychainFailed) {
          // Keep an unreadable Keychain inconclusive instead of publishing `unauthed`.
          return inconclusiveKeychainError("cli");
        }
      }
      return cliResult;
    }
    if (!instance.isDefault) return null;
    return {
      disposition: "preserve_previous",
      windows: [],
      errors: [],
      source: "oauth",
    };
  }
  const creds = login.credentials;
  const rejected = (): FreshUsageProviderPollResult => ({
    windows: [],
    source: "oauth",
    extraUsage: null,
    errors: ["claude: API returned 401"],
    errorKind: errorKindForHttpStatus(401),
  });
  if (!allowInteractiveSources && rejectedClaudeTokens.get(accountId) === creds.accessToken) {
    // Not cached either, so the next poll re-reads the login and sees the
    // token the CLI writes when it replaces this one.
    invalidateCachedClaudeCredentials(configHome);
    return await refreshClaudeLoginInBackground(
      logger,
      context,
      instance.id,
      accountId,
      configHome,
      keychainFailed,
      creds.accessToken,
    ) ?? (keychainFailed ? inconclusiveKeychainError("oauth") : rejected());
  }

  try {
    // Reuse the auth/recovery snapshot captured BEFORE `readClaudeLogin` so a
    // failure or recovery that landed while credentials were being read cannot
    // be overwritten by a stale HTTP 200 or 401 for those earlier credentials.
    const httpAuthGen = readAuthGen;
    const httpRecoveryRev = readRecoveryRev;
    const result = await measureUsagePhase(
      logger,
      { provider: "claude", phase: "oauth_http", reason: context.reason },
      () => fetchJsonWithRetry(CLAUDE_USAGE_URL, {
        Authorization: `Bearer ${creds.accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
      }),
    );

    if (!result.ok) {
      if (result.status === 401) {
        // The token was rejected before its expiry. ADE does not spend the
        // refresh token (see `readClaudeLogin`); the CLI fallback below, or the
        // next chat on this account, refreshes it. Never let an older HTTP 401
        // overwrite a newer confirmed failure's bound token or a live recovery.
        invalidateCachedClaudeCredentials(configHome);
        const sameAuthGen = (runtimeAuthFailureGenerations.get(accountId) ?? 0) === httpAuthGen;
        const sameRecoveryRev = (accountRecoveryRevisions.get(accountId) ?? 0) === httpRecoveryRev;
        if (!sameRecoveryRev) {
          return preserveAfterRecovery("oauth");
        }
        if (sameAuthGen) {
          if (runtimeAuthFailedTokens.has(accountId)) {
            if (runtimeAuthFailedTokens.get(accountId) === null) {
              runtimeAuthFailedTokens.set(accountId, creds.accessToken);
            }
          } else {
            noteAccountLogin(accountId, instance.id, "expired");
          }
          rejectedClaudeTokens.set(accountId, creds.accessToken);
        }
      }

      // A throttled or forbidden endpoint is the one status the CLI cannot fix:
      // `claude /usage` reads the same endpoint with the same account, so
      // spawning it doubles the pressure on a token that just asked us to back
      // off — which is exactly how a transient 429 becomes a sustained one.
      // Codex already refuses its CLI fallback for 403/409/429; same rule here.
      const httpErrorKind = errorKindForHttpStatus(result.status);
      if (allowInteractiveSources && claudeCliFallbackFitsStatus(result.status)) {
        const cliAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
        const cliRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
        const fallback = await measureUsagePhase(
          logger,
          { provider: "claude", phase: "cli_fallback", reason: context.reason },
          () => pollClaudeViaCli(logger, configHome),
        );
        if (fallback.windows.length > 0) {
          markLiveLoginWorked(cliAuthGen);
          return fallback;
        }
        if (fallback.errorKind === "auth") {
          const outcome = await noteClaudeCliAuthFailure(
            accountId,
            instance.id,
            configHome,
            keychainFailed,
            cliAuthGen,
            cliRecoveryRev,
            creds.accessToken,
            logger,
          );
          if (
            (accountRecoveryRevisions.get(accountId) ?? 0) !== cliRecoveryRev
            || outcome === "superseded_by_recovery"
            || outcome === "credential_changed"
          ) {
            return preserveAfterRecovery("cli");
          }
          if (outcome === "store_unreadable") return inconclusiveKeychainError("cli");
        }
      } else if (result.status === 401) {
        // Re-reading the login returns the same rejected token, so it never
        // reaches the `expired` branch; the CLI has to refresh it.
        const refreshed = await refreshClaudeLoginInBackground(
          logger,
          context,
          instance.id,
          accountId,
          configHome,
          keychainFailed,
          creds.accessToken,
        );
        if (refreshed) return refreshed;
      }
      if (result.status === 401 && keychainFailed) {
        return inconclusiveKeychainError("oauth", result.retryAfterMs);
      }
      return {
        windows: [],
        source: "oauth",
        extraUsage: null,
        errors: [`claude: API returned ${result.status}`],
        errorKind: httpErrorKind,
        ...(result.retryAfterMs != null ? { retryAfterMs: result.retryAfterMs } : {}),
      };
    }

    const parsed = parseClaudeWindows(result.data as ClaudeUsageResponse);
    if (parsed.windows.length === 0) {
      logger.warn("usage.poll.claude_unrecognized_shape", {
        keys: isRecord(result.data) ? Object.keys(result.data).slice(0, 12) : [],
      });
      if (allowInteractiveSources) {
        const cliAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
        const cliRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
        const fallback = await measureUsagePhase(
          logger,
          { provider: "claude", phase: "cli_fallback", reason: context.reason },
          () => pollClaudeViaCli(logger, configHome),
        );
        if (fallback.windows.length > 0) {
          markLiveLoginWorked(cliAuthGen);
          return fallback;
        }
        if (fallback.errorKind === "auth") {
          const outcome = await noteClaudeCliAuthFailure(
            accountId,
            instance.id,
            configHome,
            keychainFailed,
            cliAuthGen,
            cliRecoveryRev,
            creds.accessToken,
            logger,
          );
          if (
            (accountRecoveryRevisions.get(accountId) ?? 0) !== cliRecoveryRev
            || outcome === "superseded_by_recovery"
            || outcome === "credential_changed"
          ) {
            return preserveAfterRecovery("cli");
          }
          if (outcome === "store_unreadable") return inconclusiveKeychainError("cli");
          return fallback;
        }
      }
      return {
        windows: [],
        source: "oauth",
        extraUsage: null,
        errors: ["claude: usage response contained no recognized windows"],
        errorKind: "invalid_response",
      };
    }
    markLiveLoginWorked(httpAuthGen);
    return { windows: parsed.windows, source: "oauth", extraUsage: parsed.extraUsage, errors: [] };
  } catch (error) {
    if (allowInteractiveSources) {
      const cliAuthGen = runtimeAuthFailureGenerations.get(accountId) ?? 0;
      const cliRecoveryRev = accountRecoveryRevisions.get(accountId) ?? 0;
      const fallback = await measureUsagePhase(
        logger,
        { provider: "claude", phase: "cli_fallback", reason: context.reason },
        () => pollClaudeViaCli(logger, configHome),
      );
      if (fallback.windows.length > 0) {
        markLiveLoginWorked(cliAuthGen);
        return fallback;
      }
      if (fallback.errorKind === "auth") {
        const outcome = await noteClaudeCliAuthFailure(
          accountId,
          instance.id,
          configHome,
          keychainFailed,
          cliAuthGen,
          cliRecoveryRev,
          creds.accessToken,
          logger,
        );
        if (
          (accountRecoveryRevisions.get(accountId) ?? 0) !== cliRecoveryRev
          || outcome === "superseded_by_recovery"
          || outcome === "credential_changed"
        ) {
          return preserveAfterRecovery("cli");
        }
        if (outcome === "store_unreadable") return inconclusiveKeychainError("cli");
      }
    }
    return {
      windows: [],
      source: "oauth",
      extraUsage: null,
      errors: [`claude: ${getErrorMessage(error)}`],
      errorKind: errorKindForThrown(error),
    };
  }
}

/** Claude quota for every local account, merged into one provider result. */
async function pollClaudeUsage(
  logger: Logger,
  context: UsageProviderPollContext = { reason: "user" },
  instances: readonly QuotaInstance[] = listQuotaInstances("claude"),
): Promise<UsageProviderPollResult> {
  return await pollQuotaInstances(logger, "claude", context, instances, "oauth", pollClaudeInstance);
}

// ── Codex Usage Polling ──────────────────────────────────────────

/**
 * Quota for ONE Codex account. `null` = this account's config home holds no
 * login, which only a non-default account can be: the default account keeps
 * reporting "no credentials found" exactly as it always has.
 */
async function pollCodexInstance(
  logger: Logger,
  context: UsageProviderPollContext,
  instance: QuotaInstance,
): Promise<FreshUsageProviderPollResult | null> {
  const configHome = scopedConfigHome("codex", instance);
  const codexAccountId = usageAccountId({ provider: "codex", instanceId: instance.id });
  const codexAuthGen = runtimeAuthFailureGenerations.get(codexAccountId) ?? 0;
  // Windows read with this account's own login prove the login works. A miss
  // proves nothing: a login kept in the keyring has no auth.json to read.
  const loginWorked = (): void => {
    if ((runtimeAuthFailureGenerations.get(codexAccountId) ?? 0) !== codexAuthGen) return;
    runtimeAuthFailedTokens.delete(codexAccountId);
    noteAccountLogin(codexAccountId, instance.id, "ok");
  };
  const creds = await measureUsagePhase(
    logger,
    { provider: "codex", phase: "credentials", reason: context.reason },
    () => readCodexCredentials(configHome),
  );
  if (!creds) {
    if (!instance.isDefault) return null;
    return {
      windows: [],
      source: "http",
      errors: ["codex: no credentials found"],
      errorKind: "auth",
    };
  }

  try {
    const result = await measureUsagePhase(
      logger,
      { provider: "codex", phase: "quota_http", reason: context.reason },
      () => fetchJsonWithRetry(CODEX_USAGE_URL, {
        Authorization: `Bearer ${creds.accessToken}`,
      }),
    );

    if (result.ok && isRecord(result.data)) {
      const snapshot = parseCodexRateLimitSnapshot(result.data);
      if (snapshot.windows.length > 0) {
        loginWorked();
        return { ...snapshot, source: "http", errors: [] };
      }
      const fallback = await measureUsagePhase(
        logger,
        { provider: "codex", phase: "cli_rpc_fallback", reason: context.reason },
        () => pollCodexViaCliRpc(logger, configHome),
      );
      if (fallback.windows.length > 0) loginWorked();
      return fallback.windows.length > 0
        ? { ...fallback, source: "cli", errors: [] }
        : {
            ...fallback,
            source: "cli",
            errorKind: fallback.errorKind ?? "invalid_response",
          };
    }

    if (!result.ok && (result.status === 401 || RETRYABLE_STATUS.has(result.status))) {
      const fallback = await measureUsagePhase(
        logger,
        { provider: "codex", phase: "cli_rpc_fallback", reason: context.reason },
        () => pollCodexViaCliRpc(logger, configHome),
      );
      if (fallback.windows.length > 0) {
        loginWorked();
        return { ...fallback, source: "cli", errors: [] };
      }
      return {
        ...fallback,
        source: "cli",
        errors: [`codex: API returned ${result.status}`, ...fallback.errors],
        // Preserve confirmed HTTP 401 auth rejection even when the CLI RPC fallback is unavailable/times out.
        errorKind: result.status === 401 ? "auth" : (fallback.errorKind ?? errorKindForHttpStatus(result.status)),
        ...(result.retryAfterMs != null ? { retryAfterMs: result.retryAfterMs } : {}),
      };
    }

    return {
      windows: [],
      source: "http",
      errors: [`codex: API returned ${result.status}`],
      errorKind: errorKindForHttpStatus(result.status),
      ...(result.retryAfterMs != null ? { retryAfterMs: result.retryAfterMs } : {}),
    };
  } catch (error) {
    return {
      windows: [],
      source: "http",
      errors: [`codex: ${getErrorMessage(error)}`],
      errorKind: errorKindForThrown(error),
    };
  }
}

/** Codex quota for every local account, merged into one provider result. */
async function pollCodexUsage(
  logger: Logger,
  context: UsageProviderPollContext = { reason: "user" },
  instances: readonly QuotaInstance[] = listQuotaInstances("codex"),
): Promise<UsageProviderPollResult> {
  return await pollQuotaInstances(logger, "codex", context, instances, "http", pollCodexInstance);
}

/**
 * `configHome` points the spawned `codex app-server` at ONE account via a
 * per-call env object. `process.env` is never mutated: the poller runs inside
 * the same process as every chat and PTY launch, and a mutation there would
 * move their config home too.
 */
/**
 * The app-server started and then exited non-zero.
 *
 * Distinguished from a spawn failure or a timeout because the quota poll
 * reports it with its own sentence — the CLI ran and refused, which is a
 * different fact for the user than "Codex could not be reached".
 */
class CodexAppServerExitError extends Error {
  constructor(readonly exitCode: number | null) {
    super("codex CLI RPC exited with non-zero code");
    this.name = "CodexAppServerExitError";
  }
}

type CodexAppServerRpcRequest = {
  id: number;
  method: string;
  params?: unknown;
};

/**
 * Run one short-lived `codex app-server` and collect the JSON-RPC results.
 *
 * Every Codex app-server read outside a chat goes through here — the quota
 * fallback, the reset-credit probe, and spending a credit — so the spawn
 * shape is stated once: read-only sandbox, never-ask approvals (Codex 0.153 dropped `untrusted`), a per-call env
 * pointing `CODEX_HOME` at ONE account, and a hard timeout that kills the
 * process tree. `process.env` is never mutated; this poller shares a process
 * with every chat and PTY launch, and a mutation here would move their config
 * home too.
 *
 * Throws on a missing binary, a spawn failure, a non-zero exit, or the timeout.
 * Callers decide what an unavailable app-server means for them — a poll
 * degrades, a credit spend fails loudly.
 *
 * stdin stays open until every requested response id has arrived (or the
 * timeout kills the tree). The app-server aborts an in-flight request the
 * instant it sees stdin EOF, and a rate-limit read is a network round-trip —
 * closing stdin right after the write returned only the `initialize` reply and
 * silently dropped the read.
 */
/** What runCodexAppServerJsonRpc needs from a child; ChildProcess and OffThreadChild both fit. */
type CodexRpcChild = {
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  stdin: {
    on(event: "error", listener: (error: Error) => void): unknown;
    write(text: string): boolean;
    end(): unknown;
  } | null;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
};

async function runCodexAppServerJsonRpc(args: {
  logger: Logger;
  configHome?: string;
  requests: readonly CodexAppServerRpcRequest[];
  timeoutMs?: number;
}): Promise<Map<number, Record<string, unknown>>> {
  const { logger, configHome, requests } = args;
  const timeoutMs = args.timeoutMs ?? CODEX_CLI_RPC_TIMEOUT_MS;
  // ADE's pinned Codex when it is here. A usage read never downloads it.
  const codexPath = requireInstalledPinnedProviderExecutable("codex", () => resolveCodexExecutable()).path;
  const lines = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: { elicitation: {} },
        clientInfo: {
          name: "ade-codex-rpc-client",
          title: "Codex",
          version: "0.47.0",
        },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
    ...requests.map((request) => JSON.stringify({
      jsonrpc: "2.0",
      id: request.id,
      method: request.method,
      params: request.params ?? {},
    })),
  ];
  const combined = `${lines.join("\n")}\n`;

  const env = {
    ...process.env,
    ...(configHome ? { [PROVIDER_INSTANCE_ENV_KEY.codex]: configHome } : {}),
  };
  const invocation = resolveCliSpawnInvocation(
    codexPath,
    [...CODEX_APP_SERVER_STARTUP_ARGS, "-s", "read-only", "-a", "never", "app-server"],
    env,
  );

  const result = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>(
    (resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        callback();
      };
      // On Windows a process start runs on the calling thread, and this one
      // (often during a project open) held the brain ~500 ms there, so a
      // native codex.exe starts on the off-thread spawner. A .cmd shim needs
      // verbatim cmd.exe arguments and keeps the direct start.
      const child: CodexRpcChild = offThreadSpawnEnabled() && !invocation.windowsVerbatimArguments
        ? spawnOffThread(invocation.command, invocation.args, {
          envPatch: configHome ? { [PROVIDER_INSTANCE_ENV_KEY.codex]: configHome } : undefined,
          keepStdinOpen: true,
        })
        : spawn(invocation.command, invocation.args, {
          stdio: ["pipe", "pipe", "pipe"],
          env,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          windowsHide: true,
        });

      let stdout = "";
      let stderr = "";
      const maxStdout = 50_000;
      const maxStderr = 10_000;

      // Every requested response id must arrive before stdin closes. The
      // app-server interleaves notifications (configWarning,
      // remoteControl/status/changed, account/updated) between replies; they
      // carry no numeric id and are ignored here. The result parse after close
      // still filters to lines that carry a `result`.
      const pendingResponseIds = new Set<number>(requests.map((request) => request.id));
      let stdinClosed = false;
      let stdoutCarry = "";
      const closeStdinOnceRepliesArrive = () => {
        if (stdinClosed || pendingResponseIds.size > 0) return;
        stdinClosed = true;
        try {
          child.stdin?.end();
        } catch (err) {
          if (isBenignStdinCloseError(err)) return;
          logger.warn("usage.poll.codex_cli_rpc_stdin_failed", {
            error: getErrorMessage(err),
          });
        }
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length >= maxStdout) return;
        const s = chunk.toString("utf8");
        stdout += s.slice(0, maxStdout - stdout.length);
        stdoutCarry += s;
        const lines = stdoutCarry.split("\n");
        stdoutCarry = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.length) continue;
          const parsed = safeJsonParse<Record<string, unknown>>(trimmed, {});
          if (typeof parsed.id === "number") pendingResponseIds.delete(parsed.id);
        }
        closeStdinOnceRepliesArrive();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length >= maxStderr) return;
        const s = chunk.toString("utf8");
        stderr += s.slice(0, maxStderr - stderr.length);
      });

      timer = setTimeout(() => {
        if (child instanceof OffThreadChild) terminateOffThreadChildTree(child, "SIGKILL");
        else terminateProcessTree(child as ChildProcess, "SIGKILL", (detail) => {
          logger.warn("usage.poll.codex_cli_rpc_taskkill_failed", {
            ...detail,
            error: detail.error ? getErrorMessage(detail.error) : null,
          });
        });
        logger.warn("usage.poll.codex_cli_rpc_timeout", { timeoutMs });
        finish(() => reject(new Error(`codex CLI RPC timed out after ${timeoutMs}ms`)));
      }, timeoutMs);

      child.on("error", (error) => {
        logger.warn("usage.poll.codex_cli_rpc_spawn_failed", {
          error: getErrorMessage(error),
        });
        finish(() => reject(error));
      });
      child.on("close", (code) => {
        finish(() => resolve({ stdout, stderr, exitCode: code }));
      });
      child.stdin?.on("error", (error) => {
        if (isBenignStdinCloseError(error)) return;
        logger.warn("usage.poll.codex_cli_rpc_stdin_failed", {
          error: getErrorMessage(error),
        });
        finish(() => reject(error));
      });

      try {
        child.stdin?.write(combined);
      } catch (err) {
        if (isBenignStdinCloseError(err)) return;
        logger.warn("usage.poll.codex_cli_rpc_stdin_failed", {
          error: getErrorMessage(err),
        });
        finish(() => reject(err));
        return;
      }
      // With no requests there is nothing to wait for; otherwise the stdout
      // handler closes stdin once every reply is in.
      closeStdinOnceRepliesArrive();
    },
  );

  if (result.exitCode !== 0) {
    logger.warn("usage.poll.codex_cli_rpc_non_zero_exit", {
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
    throw new CodexAppServerExitError(result.exitCode);
  }

  const responses = new Map<number, Record<string, unknown>>();
  for (const line of result.stdout.split("\n").filter((entry: string) => entry.trim())) {
    const parsed = safeJsonParse<Record<string, unknown>>(line, {});
    if (!parsed.result || typeof parsed.result !== "object") continue;
    if (typeof parsed.id !== "number") continue;
    responses.set(parsed.id, parsed.result as Record<string, unknown>);
  }
  return responses;
}

/**
 * `configHome` points the spawned `codex app-server` at ONE account via a
 * per-call env object.
 */
async function pollCodexViaCliRpc(
  logger: Logger,
  configHome?: string,
): Promise<FreshUsageProviderPollResult> {
  const windows: UsageWindow[] = [];
  const errors: string[] = [];
  let spendControlReached: boolean | undefined;

  let responses: Map<number, Record<string, unknown>>;
  try {
    responses = await runCodexAppServerJsonRpc({
      logger,
      ...(configHome ? { configHome } : {}),
      requests: [{ id: 1, method: "account/rateLimits/read" }],
    });
  } catch (err) {
    if (err instanceof CodexAppServerExitError) {
      errors.push("codex: CLI RPC exited with non-zero code");
      return { windows, errors };
    }
    errors.push(`codex: CLI RPC error: ${getErrorMessage(err)}`);
    return {
      windows,
      source: "cli",
      errors,
      errorKind: errorKindForThrown(err) === "timeout" ? "timeout" : "unavailable",
    };
  }

  const rateLimitsResult = responses.get(1);
  if (rateLimitsResult) {
    const snapshot = parseCodexRateLimitSnapshot(rateLimitsResult);
    if (snapshot.windows.length > 0) windows.push(...snapshot.windows);
    if (typeof snapshot.spendControlReached === "boolean") {
      spendControlReached = snapshot.spendControlReached;
    }
    // The credits ride on the same response the quota poll already pays for, so
    // a poll that falls back to the CLI refreshes them for free. The HTTP path
    // cannot see them at all, which is what the standalone probe is for.
    rememberCodexResetCredits(configHome, parseCodexResetCredits(rateLimitsResult));
  }

  if (windows.length === 0 && errors.length === 0) {
    errors.push("codex: CLI RPC returned no recognized rate limits");
  }
  return {
    windows,
    ...(typeof spendControlReached === "boolean" ? { spendControlReached } : {}),
    source: "cli",
    errors,
    ...(windows.length === 0 ? { errorKind: "invalid_response" as const } : {}),
  };
}

// ── Codex reset credits ──────────────────────────────────────────────────
//
// A reset credit is a single-use token that clears an account's rate-limit
// windows. Only the app-server reports them, so the HTTP quota poll — the fast
// path this service prefers — can never see one. That is why there is a
// separate, bounded probe rather than a field on the poll result.

/** At most one probe per account per this interval; explicit refresh bypasses it. */
const CODEX_RESET_CREDIT_PROBE_INTERVAL_MS = 15 * 60_000;
const CODEX_RESET_CREDIT_CONSUME_TIMEOUT_MS = 20_000;

type CodexResetCreditCacheEntry = {
  /** Null until a read succeeds: a failed first read is not a count of zero. */
  credits: CodexResetCredits | null;
  readAt: number;
};

/** Keyed by config home; `""` is the machine default account. */
const codexResetCreditCache = new Map<string, CodexResetCreditCacheEntry>();
/** Probes in flight, so a burst of snapshot reads spawns one app-server. */
const codexResetCreditProbesInFlight = new Map<string, Promise<void>>();

function codexResetCreditCacheKey(configHome: string | undefined): string {
  return configHome?.trim() ?? "";
}

function rememberCodexResetCredits(
  configHome: string | undefined,
  credits: CodexResetCredits | null,
): void {
  if (!credits) return;
  codexResetCreditCache.set(codexResetCreditCacheKey(configHome), {
    credits,
    readAt: Date.now(),
  });
}

function readCachedCodexResetCredits(
  configHome: string | undefined,
): CodexResetCredits | null {
  return codexResetCreditCache.get(codexResetCreditCacheKey(configHome))?.credits ?? null;
}

/**
 * Read one account's banked credits, at most once per
 * {@link CODEX_RESET_CREDIT_PROBE_INTERVAL_MS} unless `force` is set.
 *
 * Never throws: a machine with no Codex binary, a signed-out account, or an
 * app-server that does not know the method all mean "no credits to offer",
 * which is what the absent field already means to every client.
 */
async function probeCodexResetCredits(args: {
  logger: Logger;
  configHome?: string;
  force?: boolean;
}): Promise<void> {
  const key = codexResetCreditCacheKey(args.configHome);
  const cached = codexResetCreditCache.get(key);
  if (!args.force && cached && Date.now() - cached.readAt < CODEX_RESET_CREDIT_PROBE_INTERVAL_MS) {
    return;
  }
  const inFlight = codexResetCreditProbesInFlight.get(key);
  if (inFlight) return inFlight;
  const probe = (async () => {
    try {
      const responses = await runCodexAppServerJsonRpc({
        logger: args.logger,
        ...(args.configHome ? { configHome: args.configHome } : {}),
        requests: [{ id: 1, method: "account/rateLimits/read" }],
      });
      const result = responses.get(1);
      // A response with no credit container is a real answer: this account has
      // none. Cached as zero so the probe does not re-run every snapshot.
      codexResetCreditCache.set(key, {
        credits: (result ? parseCodexResetCredits(result) : null) ?? { availableCount: 0 },
        readAt: Date.now(),
      });
    } catch (error) {
      args.logger.warn("usage.codex_reset_credit_probe_failed", {
        error: getErrorMessage(error),
      });
      // Remembered as a failed attempt so a machine without Codex does not
      // spawn a process on every snapshot. The previous reading is kept when
      // there was one; only the clock moves.
      codexResetCreditCache.set(key, {
        credits: cached?.credits ?? null,
        readAt: Date.now(),
      });
    } finally {
      codexResetCreditProbesInFlight.delete(key);
    }
  })();
  codexResetCreditProbesInFlight.set(key, probe);
  return probe;
}

/** Spends in flight, keyed by config home — one per account at a time. */
const codexResetCreditConsumeInFlight = new Map<string, Promise<UsageResetCreditResult>>();
/**
 * The idempotency key held for an account until an outcome comes back.
 *
 * Held rather than minted per attempt: a spend that times out may already have
 * been applied server-side, and a retry with a fresh key would burn a second
 * credit. Cleared only once an outcome is known.
 */
const codexResetCreditIdempotencyKeys = new Map<string, string>();

type CodexResetCreditOutcome = Exclude<UsageResetCreditStatus, "failure">;

/**
 * One analytics outcome per outcome key. Keyed by the shared classifier's
 * verdict, not by the raw wire status, so analytics and the sentence every
 * client shows can never disagree about what happened. A table rather than a
 * chain so adding an outcome is a compile error here instead of a silent
 * "failed".
 */
const RESET_CREDIT_ANALYTICS_OUTCOME: Record<ResetCreditOutcomeKey, ResetCreditAnalyticsOutcome> = {
  reset: "completed",
  nothingToReset: "nothing_to_reset",
  noCredit: "no_credit",
  alreadyRedeemed: "already_redeemed",
  failure: "failed",
  // The host explained itself instead of naming an outcome; that is a spend
  // that did not happen.
  hostMessage: "failed",
};

function codexResetCreditOutcomeStatus(value: unknown): CodexResetCreditOutcome | null {
  return value === "reset"
    || value === "nothingToReset"
    || value === "noCredit"
    || value === "alreadyRedeemed"
    ? value
    : null;
}

async function consumeCodexResetCredit(args: {
  logger: Logger;
  configHome?: string;
}): Promise<UsageResetCreditResult> {
  const key = codexResetCreditCacheKey(args.configHome);
  const inFlight = codexResetCreditConsumeInFlight.get(key);
  if (inFlight) return inFlight;
  const idempotencyKey = codexResetCreditIdempotencyKeys.get(key) ?? randomUUID();
  codexResetCreditIdempotencyKeys.set(key, idempotencyKey);
  // Started on the next tick: an attempt that answers before its first await
  // must not run its `finally` before it is in the map, or the map would keep
  // the finished attempt and hand its answer to every later spend.
  const attempt = Promise.resolve().then(async (): Promise<UsageResetCreditResult> => {
    try {
      const responses = await runCodexAppServerJsonRpc({
        logger: args.logger,
        ...(args.configHome ? { configHome: args.configHome } : {}),
        requests: [{ id: 1, method: "account/rateLimitResetCredit/consume", params: { idempotencyKey } }],
        timeoutMs: CODEX_RESET_CREDIT_CONSUME_TIMEOUT_MS,
      });
      const outcome = codexResetCreditOutcomeStatus(responses.get(1)?.outcome);
      if (!outcome) {
        // The call came back but said nothing ADE understands. Reporting
        // success here would tell the user their windows cleared when nothing
        // proves they did.
        return {
          ok: false,
          status: "failure",
          message: "Codex did not report what the reset did. Check your limits before retrying.",
        };
      }
      // An outcome — any outcome — is the server having decided. The key has
      // done its job and a later spend is a new intent.
      codexResetCreditIdempotencyKeys.delete(key);
      return {
        ok: outcome === "reset",
        status: outcome,
        ...(outcome === "reset"
          ? {}
          : { message: CODEX_RESET_CREDIT_OUTCOME_MESSAGE[outcome] }),
      };
    } catch (error) {
      // The key is deliberately KEPT: this attempt may have been applied and
      // the retry must be able to say "this is the same spend".
      args.logger.warn("usage.codex_reset_credit_consume_failed", {
        error: getErrorMessage(error),
      });
      return {
        ok: false,
        status: "failure",
        message: `Could not reach Codex to spend the credit: ${getErrorMessage(error)}`,
      };
    } finally {
      codexResetCreditConsumeInFlight.delete(key);
    }
  });
  codexResetCreditConsumeInFlight.set(key, attempt);
  return attempt;
}

/** The three non-success outcomes, phrased once for every client. */
const CODEX_RESET_CREDIT_OUTCOME_MESSAGE: Record<
  Exclude<CodexResetCreditOutcome, "reset">,
  string
> = {
  nothingToReset: "Nothing to reset — this account is not over a limit.",
  noCredit: "No reset credit is banked on this account.",
  alreadyRedeemed: "That reset credit was already redeemed.",
};

// ── Claude reset credits ─────────────────────────────────────────────────
//
// Claude Code's `cedar_ember` program grants banked resets the way Codex does:
// the CLI reads the grants from its OAuth usage endpoint and claims one against
// the account's organization. ADE reads the same endpoint with the token the
// quota poll just used (its in-memory login cache), falling back to the CLI's
// on-disk token off macOS. The probe itself never opens the Keychain: on macOS
// it rides the poll's cached read, so an account whose poll could not read its
// login keeps its last answer. The read is the fast HTTP path — no subprocess.

/** At most one read per account per this interval; explicit refresh bypasses it. */
const CLAUDE_RESET_CREDIT_PROBE_INTERVAL_MS = 15 * 60_000;

type ClaudeResetCreditCacheEntry = {
  /** Null until a read succeeds: a failed first read is not a count of zero. */
  credits: ClaudeResetCredits | null;
  readAt: number;
};

/** Keyed by config home; `""` is the machine default account. */
const claudeResetCreditCache = new Map<string, ClaudeResetCreditCacheEntry>();
/** Reads in flight, so a burst of snapshot reads sends one request. */
const claudeResetCreditProbesInFlight = new Map<string, Promise<void>>();

function claudeResetCreditCacheKey(configHome: string | undefined): string {
  return configHome?.trim() ?? "";
}

function readCachedClaudeResetCredits(configHome: string | undefined): ClaudeResetCredits | null {
  return claudeResetCreditCache.get(claudeResetCreditCacheKey(configHome))?.credits ?? null;
}

/**
 * The client-facing shape. `creditIdsByKind` and `nextCreditId` are redemption
 * handles, not facts a client needs, so they stay in the main process; the rest
 * (the count, the kinds and why one cannot be spent) is what the reset controls
 * read.
 */
function claudeResetCreditsContract(
  credits: ClaudeResetCredits | null,
): UsageAccount["resetCredits"] | null {
  if (!credits) return null;
  const { nextCreditId: _handle, creditIdsByKind: _handles, ...contract } = credits;
  return contract;
}

/**
 * Read one account's banked credits, at most once per
 * {@link CLAUDE_RESET_CREDIT_PROBE_INTERVAL_MS} unless `force` is set.
 *
 * Never throws. On a real read failure (including macOS with no cached login
 * to borrow) the previous reading is kept
 * — a transient outage must not blank a live control — and only a confirmed
 * response can replace it, with zero when the account has no redeemable grant.
 * The token comes from the credential path's cache when it has one (possibly
 * refreshed), falling back to the file.
 */
async function probeClaudeResetCredits(args: {
  logger: Logger;
  configHome?: string;
  force?: boolean;
}): Promise<void> {
  const key = claudeResetCreditCacheKey(args.configHome);
  const cached = claudeResetCreditCache.get(key);
  if (!args.force && cached && Date.now() - cached.readAt < CLAUDE_RESET_CREDIT_PROBE_INTERVAL_MS) {
    return;
  }
  const inFlight = claudeResetCreditProbesInFlight.get(key);
  if (inFlight) return inFlight;
  const probe = (async () => {
    try {
      const accessToken = await readClaudeCredentialAccessToken(args.logger, args.configHome);
      const read = await readClaudeResetCredits({
        ...(args.configHome ? { configHome: args.configHome } : {}),
        ...(accessToken ? { accessToken } : {}),
      });
      claudeResetCreditCache.set(key, {
        credits: read.status === "ok"
          ? read.credits ?? { availableCount: 0 }
          : cached?.credits ?? null,
        readAt: Date.now(),
      });
    } catch (error) {
      args.logger.warn("usage.claude_reset_credit_probe_failed", {
        error: getErrorMessage(error),
      });
      // Remembered as a failed attempt so a machine without Claude does not
      // re-send on every snapshot. The previous reading is kept when there was
      // one; only the clock moves.
      claudeResetCreditCache.set(key, {
        credits: cached?.credits ?? null,
        readAt: Date.now(),
      });
    } finally {
      claudeResetCreditProbesInFlight.delete(key);
    }
  })();
  claudeResetCreditProbesInFlight.set(key, probe);
  return probe;
}

/**
 * The cached access token for one Claude account, or null when it expired.
 *
 * The background probe passes no `allowKeychain`, so it never opens the macOS
 * Keychain; the quota poll that runs earlier in the same pass has usually
 * already warmed this cache. A spend is a user's click, the same standing a
 * user-initiated poll has, so it may read the Keychain when the cache is cold.
 */
async function readClaudeCredentialAccessToken(
  logger: Logger,
  configHome: string | undefined,
  options: { allowKeychain?: boolean } = {},
): Promise<string | null> {
  const login = await readClaudeLogin({
    allowKeychain: options.allowKeychain === true,
    ...(configHome ? { configHome } : {}),
  });
  return login.state === "ok" ? login.credentials.accessToken : null;
}

/** Spends in flight, keyed by config home — one per account at a time. */
const claudeResetCreditConsumeInFlight = new Map<string, {
  promise: Promise<UsageResetCreditResult>;
  kind: UsageResetCreditKind | undefined;
}>();
/**
 * The request id held for an account and kind until an outcome comes back.
 *
 * Held rather than minted per attempt: a claim that timed out or that Claude
 * could not confirm may already have been applied, and a retry with a fresh id
 * would ask Claude to treat it as a second claim. Keyed by account + kind so a
 * retry for that kind repeats its exact grant and request id, while confirming
 * a different kind never sends another kind's held grant.
 */
const claudeResetCreditRequestIds = new Map<string, {
  requestId: string;
  grantId: string;
  kind?: UsageResetCreditKind;
  /** True when an older client without `kind` started this unconfirmed claim. */
  fromOmittedKind?: boolean;
}>();

function claudeResetRequestKey(
  configHomeKey: string,
  kind: UsageResetCreditKind | undefined,
): string {
  return `${configHomeKey}::${kind ?? ""}`;
}

/** Find an unconfirmed claim started without `kind` for this config home. */
function findHeldOmittedClaudeResetClaim(configHomeKey: string): {
  requestKey: string;
  claim: { requestId: string; grantId: string; kind?: UsageResetCreditKind; fromOmittedKind?: boolean };
} | null {
  const prefix = `${configHomeKey}::`;
  for (const [requestKey, claim] of claudeResetCreditRequestIds.entries()) {
    if (requestKey.startsWith(prefix) && claim.fromOmittedKind) {
      return { requestKey, claim };
    }
  }
  return null;
}

/** Resolve the kind of `nextCreditId` from a cached Claude reset snapshot. */
function cachedNextClaudeResetKind(cached: ClaudeResetCredits | null): UsageResetCreditKind | undefined {
  const fromGroup = cached?.groups?.find((group) => group.next)?.kind;
  if (fromGroup) return fromGroup;
  if (!cached?.nextCreditId || !cached.creditIdsByKind) return undefined;
  for (const [kind, id] of Object.entries(cached.creditIdsByKind)) {
    if (id === cached.nextCreditId) return kind as UsageResetCreditKind;
  }
  return undefined;
}

/**
 * Spend one banked Claude reset credit for `configHome`.
 *
 * Single-flight per account, with the pending claim — its grant id and request
 * id together — held per kind across an unconfirmed claim, so a retry repeats
 * the exact request that may already have applied instead of spending a second
 * credit on whatever grant a later probe selected. When `expectedKind` is set,
 * only that kind's grant may be claimed — never another kind. The windows are
 * re-read afterwards by the caller because the outcome alone is not the
 * user-visible fact.
 */
async function spendClaudeResetCredit(args: {
  logger: Logger;
  configHome?: string;
  /**
   * The kind the person confirmed. When set, only a grant of that exact kind
   * is claimed; if that kind is no longer spendable, nothing is spent.
   */
  expectedKind?: UsageResetCreditKind;
}): Promise<UsageResetCreditResult> {
  const key = claudeResetCreditCacheKey(args.configHome);
  const heldOmitted = args.expectedKind === undefined ? findHeldOmittedClaudeResetClaim(key) : null;
  const cachedForInFlight = args.expectedKind === undefined && !heldOmitted
    ? readCachedClaudeResetCredits(args.configHome)
    : null;
  const resolvedKind = args.expectedKind ?? heldOmitted?.claim.kind ?? cachedNextClaudeResetKind(cachedForInFlight);
  const inFlight = claudeResetCreditConsumeInFlight.get(key);
  if (inFlight) {
    if (inFlight.kind === resolvedKind) return inFlight.promise;
    return {
      ok: false,
      status: "failure",
      message: "Another reset is already in progress for this account.",
    };
  }
  // Started on the next tick: an attempt that answers before its first await
  // must not run its `finally` before it is in the map, or the map would keep
  // the finished attempt and hand its answer to every later spend.
  const attempt = Promise.resolve().then(async (): Promise<UsageResetCreditResult> => {
    try {
      const requestKey = heldOmitted?.requestKey ?? claudeResetRequestKey(key, resolvedKind);
      const held = heldOmitted?.claim ?? claudeResetCreditRequestIds.get(requestKey);
      // A held claim is retried exactly, even when a newer probe selected a
      // different grant; only a fresh claim reads the cache.
      const cached = held ? null : (cachedForInFlight ?? readCachedClaudeResetCredits(args.configHome));
      const grantId = held?.grantId ?? (args.expectedKind
        ? cached?.creditIdsByKind?.[args.expectedKind]
        : cached?.nextCreditId);
      if (!grantId) {
        // Nothing was sent, so no request id is minted or held.
        if (args.expectedKind && cached && cached.availableCount > 0) {
          args.logger.info("usage.claude_reset_credit_kind_unavailable", { expected: args.expectedKind });
          return {
            ok: false,
            status: "failure",
            message: `Nothing was used. ${resetKindName(args.expectedKind)} is not available right now. Check your resets, then try again.`,
          };
        }
        return {
          ok: false,
          status: "noCredit",
          message: "No reset credit is banked on this account.",
        };
      }
      const requestId = held?.requestId ?? randomUUID();
      const spentKind = held?.kind ?? resolvedKind;
      const accessToken = await readClaudeCredentialAccessToken(args.logger, args.configHome, { allowKeychain: true });
      // Hold the pending claim right before sending so a local credential read
      // failure does not pin an unsent grant across later attempts. Stored
      // under the resolved kind so an older client's omitted-kind claim and a
      // newer client's explicit-kind retry share the same idempotency entry.
      claudeResetCreditRequestIds.set(requestKey, {
        requestId,
        grantId,
        ...(spentKind ? { kind: spentKind } : {}),
        ...(held?.fromOmittedKind || args.expectedKind === undefined ? { fromOmittedKind: true } : {}),
      });
      const { result, retrySameClaim } = await consumeClaudeResetCredit({
        ...(args.configHome ? { configHome: args.configHome } : {}),
        ...(accessToken ? { accessToken } : {}),
        grantId,
        requestId,
      });
      if (!retrySameClaim) claudeResetCreditRequestIds.delete(requestKey);
      if (result.status === "failure") {
        args.logger.warn("usage.claude_reset_credit_consume_failed", {
          error: result.message,
        });
      }
      return result;
    } catch (error) {
      args.logger.warn("usage.claude_reset_credit_consume_failed", {
        error: getErrorMessage(error),
      });
      return {
        ok: false,
        status: "failure",
        message: `Could not reach Claude to spend the reset: ${getErrorMessage(error)}`,
      };
    } finally {
      claudeResetCreditConsumeInFlight.delete(key);
    }
  });
  claudeResetCreditConsumeInFlight.set(key, { promise: attempt, kind: resolvedKind });
  return attempt;
}

// ── Local Cost Scanning ──────────────────────────────────────────

export function bucketDaily7d(entries: TokenEntry[], nowMs: number): number[] {
  const buckets = new Array<number>(7).fill(0);
  const today = new Date(nowMs);
  const bucketByDay = new Map<string, number>();
  for (let index = 0; index < 7; index += 1) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
    bucketByDay.set(localDayKey(day), index);
  }
  for (const entry of entries) {
    if (entry.timestamp > nowMs) continue;
    const bucketIndex = bucketByDay.get(localDayKey(entry.timestamp));
    if (bucketIndex == null) continue;
    buckets[bucketIndex] += entry.inputTokens + entry.outputTokens + entry.cachedTokens + toNonNegativeInt(entry.cacheWriteTokens);
  }
  return buckets;
}

type TokenBreakdown = Record<string, CostTokenBreakdown & { cacheWrite: number; costUsd: number }>;
type DailyTokenBreakdown = Record<string, number>;
type DailyModelTokenBreakdown = Record<string, TokenBreakdown>;

function addTokenBreakdownEntry(breakdown: TokenBreakdown, entry: TokenEntry, cost: EntryCost = calculateTokenEntryCost(entry)): void {
  const modelKey = entry.model || "unknown";
  if (!breakdown[modelKey]) {
    breakdown[modelKey] = { input: 0, output: 0, cached: 0, cacheWrite: 0, costUsd: 0, costSplit: emptyCostSplit() };
  }
  const row = breakdown[modelKey];
  row.input += entry.inputTokens;
  row.output += entry.outputTokens;
  row.cached += entry.cachedTokens;
  row.cacheWrite += toNonNegativeInt(entry.cacheWriteTokens);
  row.costUsd += cost.costUsd;
  addCostSplit(row.costSplit ??= emptyCostSplit(), cost.split);
  const requests = toNonNegativeInt(entry.requests);
  if (requests > 0) row.calls = toNonNegativeInt(row.calls) + requests;
}

function addDailyTokenEntry(breakdown: DailyTokenBreakdown, entry: TokenEntry): void {
  const date = localDayKey(entry.timestamp);
  if (!date) return;
  const tokens = entry.inputTokens + entry.outputTokens + entry.cachedTokens + toNonNegativeInt(entry.cacheWriteTokens);
  breakdown[date] = (breakdown[date] ?? 0) + tokens;
}

function addDailyModelTokenEntry(breakdown: DailyModelTokenBreakdown, entry: TokenEntry, cost: EntryCost): void {
  const date = localDayKey(entry.timestamp);
  if (!date) return;
  if (!breakdown[date]) breakdown[date] = {};
  addTokenBreakdownEntry(breakdown[date]!, entry, cost);
}

type EntryCost = { costUsd: number; split: AdeUsageCostSplit };

/**
 * One ledger entry's dollars and where they went. A provider-reported cost
 * (`costOverrideUsd`) is the figure; it is split in proportion to what the
 * list rates would have charged each token type, and lands in `other` when no
 * list rate prices the model. Web search is a per-request fee: `other`.
 */
function calculateTokenEntryCost(entry: TokenEntry): EntryCost {
  const listed = priceTokenSplitDetailed(entry.model, resolveTokenPrice(entry.model), {
    input: toNonNegativeInt(entry.billableInputTokens ?? entry.inputTokens),
    output: toNonNegativeInt(entry.billableOutputTokens ?? entry.outputTokens),
    cacheRead: toNonNegativeInt(entry.billableCachedTokens ?? entry.cachedTokens),
    cacheWrite: toNonNegativeInt(entry.cacheWriteTokens),
    cacheWrite1h: toNonNegativeInt(entry.oneHourCacheWriteTokens),
  }, {
    contextTokens: entry.requestContextTokens,
    timestampMs: entry.timestamp,
    speed: entry.speed ?? "standard",
  });
  const override = finiteNumberOrNull(entry.costOverrideUsd);
  if (override != null && override >= 0) {
    if (listed.totalUsd > 0) return { costUsd: override, split: splitFromListed(listed, entry.speed, override / listed.totalUsd) };
    return { costUsd: override, split: { ...emptyCostSplit(), other: override } };
  }
  const split = splitFromListed(listed, entry.speed, 1);
  const webSearchUsd = toNonNegativeInt(entry.webSearchRequests) * WEB_SEARCH_COST_USD;
  split.other += webSearchUsd;
  return { costUsd: listed.totalUsd + webSearchUsd, split };
}

/** A listed price's split, scaled (a provider's own figure over the list total), with its speed premium. */
function splitFromListed(
  listed: ReturnType<typeof priceTokenSplitDetailed>,
  speed: TokenEntry["speed"],
  scale: number,
): AdeUsageCostSplit {
  const split = emptyCostSplit();
  addCostSplit(split, { ...listed.byType, other: 0, fastPremium: 0, ultrafastPremium: 0 }, scale);
  const premiumUsd = listed.speedPremiumUsd * scale;
  if (premiumUsd > 0 && speed === "ultrafast") split.ultrafastPremium += premiumUsd;
  else if (premiumUsd > 0 && speed === "fast") split.fastPremium += premiumUsd;
  return split;
}

function aggregateCosts(
  entries: TokenEntry[],
  provider: string,
  options: {
    estimation?: AdeUsageEstimationKind;
    scopeSupported?: boolean;
  } = {},
): CostSnapshot {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayStartMs = todayStart.getTime();
  const sevenDayStart = new Date(todayStart);
  sevenDayStart.setDate(sevenDayStart.getDate() - 6);
  const sevenDaysAgo = sevenDayStart.getTime();
  const thirtyDayStart = new Date(todayStart);
  thirtyDayStart.setDate(thirtyDayStart.getDate() - 29);
  const thirtyDaysAgo = thirtyDayStart.getTime();
  const yearStart = new Date(todayStart);
  yearStart.setDate(yearStart.getDate() - 364);
  const yearAgo = yearStart.getTime();

  const starts: Record<AdeUsageRangePreset, number | null> = {
    today: todayStartMs,
    "7d": sevenDaysAgo,
    "30d": thirtyDaysAgo,
    year: yearAgo,
    all: null,
  };
  const accumulators = Object.fromEntries(ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, {
    costUsd: 0,
    tokenBreakdown: {} as TokenBreakdown,
    dailyTokens: {} as DailyTokenBreakdown,
    dailyModelTokens: {} as DailyModelTokenBreakdown,
    adeOriginatedTokens: 0,
    adeOriginatedDailyTokens: {} as DailyTokenBreakdown,
  }])) as Record<AdeUsageRangePreset, {
    costUsd: number;
    tokenBreakdown: TokenBreakdown;
    dailyTokens: DailyTokenBreakdown;
    dailyModelTokens: DailyModelTokenBreakdown;
    adeOriginatedTokens: number;
    adeOriginatedDailyTokens: DailyTokenBreakdown;
  }>;

  for (const rawEntry of entries) {
    // "Map to": a mapped model's usage is bucketed and priced as its target.
    const mappedModel = applyUsageModelAlias(rawEntry.model);
    const entry = mappedModel === rawEntry.model ? rawEntry : { ...rawEntry, model: mappedModel };
    const cost = calculateTokenEntryCost(entry);
    for (const preset of ADE_USAGE_RANGE_PRESETS) {
      const startMs = starts[preset];
      if (startMs != null && entry.timestamp < startMs) continue;
      const accumulator = accumulators[preset];
      accumulator.costUsd += cost.costUsd;
      addTokenBreakdownEntry(accumulator.tokenBreakdown, entry, cost);
      addDailyTokenEntry(accumulator.dailyTokens, entry);
      addDailyModelTokenEntry(accumulator.dailyModelTokens, entry, cost);
      if (entry.adeOriginated || entry.originator?.trim().toLowerCase().startsWith("ade")) {
        const adeOriginatedTokens = entry.inputTokens
          + entry.outputTokens
          + entry.cachedTokens
          + toNonNegativeInt(entry.cacheWriteTokens);
        accumulator.adeOriginatedTokens += adeOriginatedTokens;
        const date = localDayKey(entry.timestamp);
        if (date) {
          accumulator.adeOriginatedDailyTokens[date] = (accumulator.adeOriginatedDailyTokens[date] ?? 0)
            + adeOriginatedTokens;
        }
      }
    }
  }

  const roundedCost = (preset: AdeUsageRangePreset) => Math.round(accumulators[preset].costUsd * 100) / 100;

  const entryEstimations = new Set<AdeUsageEstimationKind>(
    entries.flatMap((entry) => entry.estimation ? [entry.estimation] : []),
  );
  const estimation = options.estimation
    ?? (entryEstimations.size === 1 ? [...entryEstimations][0] : entryEstimations.size > 1 ? "mixed" : undefined);

  // Which rate card actually priced these tokens. Computed over the distinct
  // models rather than per entry: the answer only varies by model, and there
  // are a handful of models behind millions of entries.
  const pricingSources = new Set(
    [...new Set(entries.map((entry) => entry.model))].map((model) => tokenPriceSource(model)),
  );
  const pricingSource: AdeUsagePricingSource | undefined = pricingSources.size === 1
    ? [...pricingSources][0]
    : pricingSources.size > 1 ? "mixed" : undefined;

  return {
    provider,
    last30dCostUsd: roundedCost("30d"),
    todayCostUsd: roundedCost("today"),
    costUsdByPreset: Object.fromEntries(ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, roundedCost(preset)])),
    tokenBreakdown: accumulators["30d"].tokenBreakdown,
    tokenBreakdownByPreset: Object.fromEntries(ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, accumulators[preset].tokenBreakdown])),
    dailyTokenBreakdownByPreset: Object.fromEntries(ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, accumulators[preset].dailyModelTokens])),
    dailyTokensByPreset: Object.fromEntries(ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, accumulators[preset].dailyTokens])),
    ...(estimation ? { estimation } : {}),
    ...(pricingSource ? { pricingSource } : {}),
    ...(options.scopeSupported != null ? { scopeSupported: options.scopeSupported } : {}),
    adeOriginatedTokensByPreset: Object.fromEntries(
      ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, accumulators[preset].adeOriginatedTokens]),
    ),
    adeOriginatedDailyTokensByPreset: Object.fromEntries(
      ADE_USAGE_RANGE_PRESETS.map((preset) => [preset, accumulators[preset].adeOriginatedDailyTokens]),
    ),
  };
}

/**
 * Whether a provider's ledger can be narrowed to one project.
 *
 * `false` is a claim about the data on disk, not about effort: it means the
 * ledger records no working directory anywhere, so every token it holds is
 * machine-wide by construction and the page must say so rather than quietly
 * drop it from a project total. Cursor's IDE ledger is the only one that
 * qualifies — its per-turn `bubbleId:` rows in the global state DB carry a
 * model and a token count and nothing that identifies a workspace.
 *
 * Every other agent CLI does record its cwd, and the ledger readers now
 * capture it: Claude/Codex from the transcript `cwd`, Droid and OpenClaw from
 * their `session_start`/`session` records, Copilot from `session.start`
 * context or VS Code's `workspace.json`, Gemini from `.project_root`,
 * OpenCode from `session.directory`, Cursor Agent from its per-project
 * transcript directory name.
 */
const PROVIDER_SCOPE_SUPPORT: Readonly<Record<string, boolean>> = {
  claude: true,
  codex: true,
  cursor: false,
  "cursor-agent": true,
  openclaw: true,
  opencode: true,
  droid: true,
  copilot: true,
  gemini: true,
  // Pi, Qwen and Grok record the session cwd in their own history files, so
  // their entries carry a projectPath and can be filtered to one project.
  pi: true,
  qwen: true,
  grok: true,
};

const PROVIDER_ESTIMATION: Readonly<Partial<Record<string, AdeUsageEstimationKind>>> = {
  cursor: "mixed",
  "cursor-agent": "chars",
  droid: "distribution",
};

export type ProviderTokenEntries = Map<string, TokenEntry[]>;

function canonicalProjectRoot(projectRoot: string): string {
  const resolved = path.resolve(projectRoot);
  const normalized = resolved.replace(/\\/g, "/");
  // A lane under either data folder name counts as its project.
  const markerIndex = Math.max(...ADE_DIR_NAMES.map((name) => normalized.indexOf(`/${name}/worktrees/`)));
  return markerIndex >= 0 ? path.resolve(normalized.slice(0, markerIndex)) : resolved;
}

/**
 * Map key for per-project cost snapshots. `pathKey` folds Windows/macOS case
 * so `C:\\repo` and `c:\\repo` are one cache slot; a bare `===` left a stale
 * extra key behind when one spelling detached.
 */
function scopeRootKey(root: string | null | undefined): string {
  const trimmed = root?.trim();
  if (!trimmed) return "";
  return pathKey(path.resolve(trimmed));
}

/**
 * Both comparisons here are against paths a *provider* wrote into its own
 * ledger, not paths ADE controls, so their case is whatever that tool happened
 * to see. On Windows and macOS the filesystem resolves case-insensitively, so a
 * bare `===` drops usage data silently — the numbers just come back missing
 * with no error. The drive letter is the usual culprit (`C:\Users` vs
 * `c:\users`); `projectKey` inherits the same problem because
 * `sanitizeClaudeProjectPath` preserves case.
 */
/**
 * Every tool that names a directory after a path dashes out its separators,
 * but no two agree on how many dashes a `/.ade/` produces: Claude writes
 * `--ade-worktrees-`, Droid `-.ade-worktrees-`, Cursor Agent `-ade-worktrees-`
 * with no leading dash at all. Comparing those literally makes the match a
 * per-vendor special case that silently fails for the next tool added.
 *
 * Collapsing every run of non-alphanumerics to a single dash puts all three
 * conventions into one form. The worktree marker stays part of the comparison
 * rather than a bare prefix test, so a sibling project (`.../ADE-old`) cannot
 * be swallowed by its neighbour's key.
 */
function collapsedProjectKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").toLowerCase();
}

type ProjectMatchRoot = {
  root: string;
  rootKey: string;
  collapsedRoot: string;
  /** The project root itself, whose `.ade/worktrees/` lanes match by key prefix. */
  isProjectRoot: boolean;
};

/**
 * The project root plus every git-linked worktree of it. A lane outside
 * `.ade/worktrees/` (a sibling `repo-worktrees/feature` checkout) is part of
 * the project, but neither its path nor its key sits under the project root.
 */
function projectMatchRoots(projectRoot: string | null | undefined): ProjectMatchRoot[] {
  if (!projectRoot) return [];
  const root = canonicalProjectRoot(projectRoot);
  return [root, ...listLinkedLaneWorktreeRoots(root).map((worktree) => path.resolve(worktree))].map((candidate, index) => ({
    root: candidate,
    rootKey: pathComparisonKey(sanitizeClaudeProjectPath(candidate)),
    collapsedRoot: collapsedProjectKey(candidate),
    isProjectRoot: index === 0,
  }));
}

function tokenEntryMatchesProject(entry: TokenEntry, roots: readonly ProjectMatchRoot[]): boolean {
  for (const { root, rootKey, collapsedRoot, isProjectRoot } of roots) {
    // `root` is already resolved; resolve the candidate to match, since
    // pathCompare normalizes but deliberately does not resolve.
    if (entry.projectPath && isPathInside(path.resolve(entry.projectPath), root)) return true;
    if (!entry.projectKey) continue;
    const entryKey = pathComparisonKey(entry.projectKey);
    if (entryKey === rootKey || (isProjectRoot && entryKey.startsWith(`${rootKey}--ade-worktrees-`))) return true;
    const collapsedEntry = collapsedProjectKey(entry.projectKey);
    if (collapsedEntry === collapsedRoot) return true;
    if (isProjectRoot && collapsedRoot && collapsedEntry.startsWith(`${collapsedRoot}-ade-worktrees-`)) return true;
  }
  return false;
}

export function buildCostSnapshots(
  entriesByProvider: ProviderTokenEntries,
  scope: AdeUsageScope,
  projectRoot: string | null | undefined,
): CostSnapshot[] {
  const costs: CostSnapshot[] = [];
  const matchRoots = scope === "project" ? projectMatchRoots(projectRoot) : [];
  for (const [provider, machineEntries] of entriesByProvider) {
    const scopeSupported = PROVIDER_SCOPE_SUPPORT[provider] === true;
    const entries = scope === "project"
      ? scopeSupported ? machineEntries.filter((entry) => tokenEntryMatchesProject(entry, matchRoots)) : []
      : machineEntries;
    if (entries.length === 0) {
      if (scope === "project" && !scopeSupported && machineEntries.length > 0) {
        costs.push(aggregateCosts([], provider, {
          estimation: PROVIDER_ESTIMATION[provider],
          scopeSupported,
        }));
      }
      continue;
    }
    costs.push(aggregateCosts(entries, provider, {
      estimation: PROVIDER_ESTIMATION[provider],
      scopeSupported,
    }));
  }
  return costs;
}

// ── Stats Aggregation ────────────────────────────────────────────

type ResolvedAdeUsageRange = {
  preset: AdeUsageRangePreset;
  since: string | null;
  until: string;
};

/** One row from the project database, or null when the read fails (a table missing on an old schema). */
function safeUsageRow<T extends Record<string, unknown>>(db: AdeDb, sql: string, params: (string | number | null)[]): T | null {
  try {
    return db.get<T>(sql, params) ?? null;
  } catch {
    return null;
  }
}

function toFiniteNumber(value: unknown): number {
  const numberValue = Number(value ?? 0);
  return Number.isFinite(numberValue) ? numberValue : 0;
}

function toNonNegativeInt(value: unknown): number {
  return Math.max(0, Math.floor(toFiniteNumber(value)));
}

function startOfLocalDayIso(nowMs: number): string {
  return localDayOffset(nowMs, 0)?.toISOString() ?? new Date(nowMs).toISOString();
}

function startOfLocalDayOffsetIso(nowMs: number, daysBack: number): string {
  return localDayOffset(nowMs, -Math.max(0, daysBack))?.toISOString() ?? new Date(nowMs).toISOString();
}

function widenRangeToLocalDays(range: ResolvedAdeUsageRange): ResolvedAdeUsageRange {
  const since = range.since
    ? localDayOffset(range.since, 0)?.toISOString() ?? range.since
    : null;
  const nextDay = localDayOffset(range.until, 1);
  const until = nextDay
    ? new Date(nextDay.getTime() - 1).toISOString()
    : range.until;
  return { ...range, since, until };
}

function normalizePreset(value: unknown): AdeUsageRangePreset {
  return isAdeUsageRangePreset(value) ? value : "7d";
}

function normalizeScope(value: unknown): AdeUsageScope {
  return isAdeUsageScope(value) ? value : "machine";
}

function validIsoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function resolveAdeUsageRange(args: GetAdeUsageStatsArgs | undefined, nowMs: number): ResolvedAdeUsageRange {
  const preset = normalizePreset(args?.preset);
  const until = validIsoOrNull(args?.until ?? null) ?? new Date(nowMs).toISOString();
  const untilMs = Date.parse(until);
  const explicitSince = validIsoOrNull(args?.since ?? null);
  let range: ResolvedAdeUsageRange;
  if (explicitSince) {
    range = {
      preset,
      since: Date.parse(explicitSince) > untilMs ? until : explicitSince,
      until,
    };
  } else {
    switch (preset) {
      case "today":
        range = { preset, since: startOfLocalDayIso(untilMs), until };
        break;
      case "30d":
        range = { preset, since: startOfLocalDayOffsetIso(untilMs, 29), until };
        break;
      case "year":
        range = { preset, since: startOfLocalDayOffsetIso(untilMs, 364), until };
        break;
      case "all":
        range = { preset, since: null, until };
        break;
      case "7d":
      default:
        range = { preset: "7d", since: startOfLocalDayOffsetIso(untilMs, 6), until };
        break;
    }
  }

  // Provider snapshots are calendar-day buckets. Widen custom timestamps here
  // so provider, database, and GitHub sources all use the same local-day range.
  return args?.since || args?.until ? widenRangeToLocalDays(range) : range;
}

type ProviderModelAggregation = {
  providers: Map<string, AdeUsageProviderSummary>;
  models: Map<string, AdeUsageModelSummary>;
};

function normalizeUsageLabel(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > 0 ? text : fallback;
}

function resolveUsageModelDescriptor(model: unknown): ModelDescriptor | null {
  const text = normalizeUsageLabel(model, "");
  if (!text) return null;
  return getModelById(text) ?? resolveModelAlias(text) ?? null;
}

function displayModelName(model: unknown): string {
  const modelText = normalizeUsageLabel(model, "unknown");
  const descriptor = resolveUsageModelDescriptor(modelText);
  if (descriptor) return descriptor.displayName || descriptor.providerModelId || descriptor.id;

  const decodedOpenCode = decodeOpenCodeRegistryId(modelText);
  if (decodedOpenCode) return decodedOpenCode.openCodeModelId;

  const localProvider = parseLocalProviderFromModelId(modelText);
  if (localProvider) return modelText.slice(localProvider.length + 1) || modelText;

  return modelText;
}

function createProviderModelAggregation(): ProviderModelAggregation {
  return { providers: new Map(), models: new Map() };
}

function addProviderModelUsage(
  aggregation: ProviderModelAggregation,
  args: {
    provider: string;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    calls?: number;
    costUsd?: number;
    rangeCostUsd?: number;
    todayCostUsd?: number;
    last30dCostUsd?: number;
    costSplit?: AdeUsageCostSplit | null;
  },
): void {
  const provider = normalizeUsageLabel(args.provider, "unknown");
  const inputTokens = toNonNegativeInt(args.inputTokens);
  const outputTokens = toNonNegativeInt(args.outputTokens);
  const cachedTokens = toNonNegativeInt(args.cachedTokens);
  const totalTokens = inputTokens + outputTokens + cachedTokens;
  const costUsd = Math.max(0, toFiniteNumber(args.costUsd));
  const rangeCostUsd = Math.max(0, toFiniteNumber(args.rangeCostUsd ?? args.costUsd));
  const todayCostUsd = Math.max(0, toFiniteNumber(args.todayCostUsd));
  const last30dCostUsd = Math.max(0, toFiniteNumber(args.last30dCostUsd));
  if (inputTokens + outputTokens + cachedTokens === 0 && costUsd + rangeCostUsd + todayCostUsd + last30dCostUsd === 0) {
    return;
  }

  let providerSummary = aggregation.providers.get(provider);
  if (!providerSummary) {
    providerSummary = {
      provider,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      rangeCostUsd: 0,
      todayCostUsd: 0,
      last30dCostUsd: 0,
    };
    aggregation.providers.set(provider, providerSummary);
  }
  providerSummary.inputTokens += inputTokens;
  providerSummary.outputTokens += outputTokens;
  providerSummary.cachedTokens += cachedTokens;
  providerSummary.totalTokens += totalTokens;
  // Accumulated unrounded and rounded once, in `sortedProviderModelSummaries`.
  // Rounding on every add made a provider's total the sum of *its* rounding
  // steps and each model row the sum of a different set, so the model rows
  // stopped adding up to the provider they belong to (and the providers to the
  // range total) by up to a cent per row.
  providerSummary.rangeCostUsd += rangeCostUsd;
  providerSummary.todayCostUsd += todayCostUsd;
  providerSummary.last30dCostUsd += last30dCostUsd + costUsd;
  if (args.costSplit) addCostSplit(providerSummary.costSplit ??= emptyCostSplit(), args.costSplit);

  const model = normalizeUsageLabel(args.model, "");
  if (!model) return;

  const modelKey = `${provider}\u0000${model}`;
  let modelSummary = aggregation.models.get(modelKey);
  if (!modelSummary) {
    modelSummary = {
      provider,
      model,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    aggregation.models.set(modelKey, modelSummary);
  }
  modelSummary.calls += toNonNegativeInt(args.calls);
  modelSummary.inputTokens += inputTokens;
  modelSummary.outputTokens += outputTokens;
  modelSummary.cachedTokens += cachedTokens;
  modelSummary.totalTokens += totalTokens;
  modelSummary.costUsd += rangeCostUsd;
  const cacheWriteTokens = toNonNegativeInt(args.cacheWriteTokens);
  if (cacheWriteTokens > 0) modelSummary.cacheWriteTokens = toNonNegativeInt(modelSummary.cacheWriteTokens) + cacheWriteTokens;
  if (args.costSplit) addCostSplit(modelSummary.costSplit ??= emptyCostSplit(), args.costSplit);
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function sortedProviderModelSummaries(aggregation: ProviderModelAggregation): {
  providers: AdeUsageProviderSummary[];
  models: AdeUsageModelSummary[];
} {
  const providers = Array.from(aggregation.providers.values())
    .sort((a, b) => (b.totalTokens - a.totalTokens) || (b.last30dCostUsd - a.last30dCostUsd) || a.provider.localeCompare(b.provider));
  const models = Array.from(aggregation.models.values())
    .sort((a, b) => (b.totalTokens - a.totalTokens) || (b.costUsd - a.costUsd) || a.model.localeCompare(b.model));
  for (const provider of providers) {
    provider.rangeCostUsd = roundUsd(provider.rangeCostUsd);
    provider.todayCostUsd = roundUsd(provider.todayCostUsd);
    provider.last30dCostUsd = roundUsd(provider.last30dCostUsd);
    const providerSplit = finalizeCostSplit(provider.costSplit);
    if (providerSplit) provider.costSplit = providerSplit;
    else delete provider.costSplit;
  }
  for (const model of models) {
    model.costUsd = roundUsd(model.costUsd);
    const modelSplit = finalizeCostSplit(model.costSplit);
    if (modelSplit) model.costSplit = modelSplit;
    else delete model.costSplit;
  }
  return { providers, models };
}

function addSnapshotProviderUsage(
  aggregation: ProviderModelAggregation,
  snapshot: UsageSnapshot,
  range: ResolvedAdeUsageRange,
  exactRange: boolean,
): void {
  addCostSnapshotsProviderUsage(aggregation, snapshot.costs, range, exactRange);
}

function addCostSnapshotsProviderUsage(
  aggregation: ProviderModelAggregation,
  costs: CostSnapshot[],
  range: ResolvedAdeUsageRange,
  exactRange: boolean,
): void {
  for (const cost of costs) {
    const tokenBreakdown = exactRange
      ? tokenBreakdownForExactRange(cost, range)
      : cost.tokenBreakdownByPreset?.[range.preset] ?? cost.tokenBreakdown;
    const providerTotalTokens = Object.values(tokenBreakdown).reduce((sum, entry) => (
      sum + toNonNegativeInt(entry.input) + toNonNegativeInt(entry.output) + toNonNegativeInt(entry.cached) + toNonNegativeInt(entry.cacheWrite)
    ), 0);
    const rangeCostUsd = Math.max(0, toFiniteNumber(
      exactRange
        ? sumTokenBreakdownCost(tokenBreakdown)
        : cost.costUsdByPreset?.[range.preset] ??
          (range.preset === "today" ? cost.todayCostUsd : cost.last30dCostUsd),
    ));
    let providerSummary = aggregation.providers.get(cost.provider);
    if (!providerSummary) {
      providerSummary = {
        provider: cost.provider,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        rangeCostUsd: 0,
        todayCostUsd: 0,
        last30dCostUsd: 0,
      };
      aggregation.providers.set(cost.provider, providerSummary);
    }
    if (cost.estimation) providerSummary.estimation = cost.estimation;
    if (cost.pricingSource) {
      providerSummary.pricingSource = providerSummary.pricingSource
        && providerSummary.pricingSource !== cost.pricingSource
        ? "mixed"
        : cost.pricingSource;
    }
    if (cost.scopeSupported != null) providerSummary.scopeSupported = cost.scopeSupported;
    const adeOriginatedTokens = exactRange
      ? adeOriginatedTokensForExactRange(cost, range)
      : toNonNegativeInt(cost.adeOriginatedTokensByPreset?.[range.preset]);
    if (adeOriginatedTokens != null) {
      const narrowedAdeOriginatedTokens = Math.min(providerTotalTokens, adeOriginatedTokens);
      providerSummary.adeOriginatedTokens = toNonNegativeInt(providerSummary.adeOriginatedTokens) + narrowedAdeOriginatedTokens;
      providerSummary.externalTokens = toNonNegativeInt(providerSummary.externalTokens)
        + providerTotalTokens
        - narrowedAdeOriginatedTokens;
    }
    for (const [model, tokens] of Object.entries(tokenBreakdown)) {
      const modelInput = toNonNegativeInt(tokens.input);
      const modelOutput = toNonNegativeInt(tokens.output);
      const modelCached = toNonNegativeInt(tokens.cached) + toNonNegativeInt(tokens.cacheWrite);
      const share = providerTotalTokens > 0 ? (modelInput + modelOutput + modelCached) / providerTotalTokens : 0;
      const modelCostUsd = Math.max(0, toFiniteNumber(tokens.costUsd ?? rangeCostUsd * share));
      addProviderModelUsage(aggregation, {
        provider: cost.provider,
        model: displayModelName(model),
        inputTokens: modelInput,
        outputTokens: modelOutput,
        cachedTokens: modelCached,
        cacheWriteTokens: toNonNegativeInt(tokens.cacheWrite),
        calls: toNonNegativeInt(tokens.calls),
        // Only a breakdown that carries its own dollars carries a split of
        // them; a share-of-provider estimate has nothing to split.
        costSplit: tokens.costUsd != null ? parseCostSplit(tokens.costSplit) : null,
        rangeCostUsd: modelCostUsd,
        todayCostUsd: cost.todayCostUsd * share,
        last30dCostUsd: cost.last30dCostUsd * share,
      });
    }
  }
}

function adeOriginatedTokensForExactRange(cost: CostSnapshot, range: ResolvedAdeUsageRange): number | null {
  const dailyTokens = cost.adeOriginatedDailyTokensByPreset?.all;
  if (!dailyTokens) return null;
  return Object.entries(dailyTokens).reduce((sum, [date, tokens]) => (
    dateIntersectsRange(date, range) ? sum + toNonNegativeInt(tokens) : sum
  ), 0);
}

function tokenBreakdownForExactRange(cost: CostSnapshot, range: ResolvedAdeUsageRange): Record<string, CostTokenBreakdown> {
  const dailyBreakdown = cost.dailyTokenBreakdownByPreset?.all;
  if (!dailyBreakdown) return {};
  const selected: TokenBreakdown = {};
  for (const [date, breakdown] of Object.entries(dailyBreakdown)) {
    if (!dateIntersectsRange(date, range)) continue;
    for (const [model, entry] of Object.entries(breakdown)) {
      if (!selected[model]) selected[model] = { input: 0, output: 0, cached: 0, cacheWrite: 0, costUsd: 0 };
      selected[model].input += toNonNegativeInt(entry.input);
      selected[model].output += toNonNegativeInt(entry.output);
      selected[model].cached += toNonNegativeInt(entry.cached);
      selected[model].cacheWrite += toNonNegativeInt(entry.cacheWrite);
      selected[model].costUsd += Math.max(0, toFiniteNumber(entry.costUsd));
      const dayCalls = toNonNegativeInt(entry.calls);
      if (dayCalls > 0) selected[model].calls = toNonNegativeInt(selected[model].calls) + dayCalls;
      const daySplit = parseCostSplit(entry.costSplit);
      if (daySplit) addCostSplit(selected[model].costSplit ??= emptyCostSplit(), daySplit);
    }
  }
  return selected;
}

function sumTokenBreakdownCost(breakdown: Record<string, CostTokenBreakdown>): number {
  return Math.round(Object.values(breakdown).reduce((sum, entry) => sum + Math.max(0, toFiniteNumber(entry.costUsd)), 0) * 100) / 100;
}

function dateIntersectsRange(date: string, range: ResolvedAdeUsageRange): boolean {
  const start = localDayStart(date);
  if (!start) return false;
  const dayStart = start.getTime();
  const dayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime() - 1;
  if (range.since && dayEnd < Date.parse(range.since)) return false;
  return dayStart <= Date.parse(range.until);
}

function emptyDailyPoint(date: string): AdeUsageDailyPoint {
  return {
    date,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    commits: 0,
    prs: 0,
    insertions: 0,
    deletions: 0,
    filesChanged: 0,
    sessions: 0,
    githubCommits: 0,
    githubPrs: 0,
    githubAdditions: 0,
    githubDeletions: 0,
  };
}

function ensureDailyPoint(points: AdeUsageDailyPoint[], byDate: Map<string, AdeUsageDailyPoint>, date: string): AdeUsageDailyPoint {
  const existing = byDate.get(date);
  if (existing) return existing;
  const point = emptyDailyPoint(date);
  points.push(point);
  byDate.set(date, point);
  return point;
}

function makeDailySkeleton(range: ResolvedAdeUsageRange, nowMs: number): AdeUsageDailyPoint[] {
  const until = new Date(range.until);
  const untilMs = Number.isFinite(until.getTime()) ? until.getTime() : nowMs;
  const maxDays =
    range.preset === "today" ? 1 :
    range.preset === "7d" ? 7 :
    range.preset === "year" || range.preset === "all" ? 365 :
    30;
  const untilDay = localDayOffset(untilMs, 0) ?? localDayOffset(nowMs, 0)!;
  const windowStart = new Date(
    untilDay.getFullYear(),
    untilDay.getMonth(),
    untilDay.getDate() - (maxDays - 1),
  );
  const sinceDay = range.since ? localDayOffset(range.since, 0) : null;
  const start = sinceDay && sinceDay.getTime() > windowStart.getTime() ? sinceDay : windowStart;

  const points: AdeUsageDailyPoint[] = [];
  for (let index = 0; index < maxDays; index += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    if (date.getTime() > untilDay.getTime()) break;
    points.push(emptyDailyPoint(localDayKey(date)));
  }
  return points;
}

/**
 * Records one provider's contribution to a day. Called once per (provider, day)
 * — never per ledger row — so the daily fold stays allocation-free in the hot
 * loop. Days with no provider attribution keep `byProvider` undefined rather
 * than carrying an empty object.
 */
function addDailyProviderPoint(
  point: AdeUsageDailyPoint,
  provider: string,
  totalTokens: number,
  costUsd: number,
): void {
  if (totalTokens <= 0 && costUsd <= 0) return;
  let byProvider = point.byProvider;
  if (!byProvider) {
    byProvider = {};
    point.byProvider = byProvider;
  }
  const existing = byProvider[provider];
  if (existing) {
    existing.totalTokens += totalTokens;
    existing.costUsd += costUsd;
    return;
  }
  byProvider[provider] = { totalTokens, costUsd };
}

function mergeSnapshotDailyTokens(
  points: AdeUsageDailyPoint[],
  costs: CostSnapshot[],
  range: ResolvedAdeUsageRange,
  exactRange: boolean,
): void {
  const byDate = new Map(points.map((point) => [point.date, point]));
  for (const cost of costs) {
    const dailyBreakdown = exactRange
      ? cost.dailyTokenBreakdownByPreset?.all
      : cost.dailyTokenBreakdownByPreset?.[range.preset];
    if (dailyBreakdown) {
      for (const [date, models] of Object.entries(dailyBreakdown)) {
        if (exactRange && !dateIntersectsRange(date, range)) continue;
        const point = ensureDailyPoint(points, byDate, date);
        let dayTokens = 0;
        let dayCostUsd = 0;
        for (const tokens of Object.values(models)) {
          const input = toNonNegativeInt(tokens.input);
          const output = toNonNegativeInt(tokens.output);
          const cached = toNonNegativeInt(tokens.cached) + toNonNegativeInt(tokens.cacheWrite);
          point.inputTokens += input;
          point.outputTokens += output;
          point.cachedTokens = toNonNegativeInt(point.cachedTokens) + cached;
          point.totalTokens += input + output + cached;
          dayTokens += input + output + cached;
          // Same per-model `costUsd` the provider summary sums for
          // `rangeCostUsd` (see `tokenBreakdownForExactRange` /
          // `costUsdByPreset`), so the two can never drift apart. Left
          // unrounded: the summary rounds once at range level, and rounding
          // each day would make the days stop adding up to it.
          dayCostUsd += Math.max(0, toFiniteNumber(tokens.costUsd));
        }
        addDailyProviderPoint(point, cost.provider, dayTokens, dayCostUsd);
      }
      continue;
    }

    // Legacy hosts report flat daily totals with no per-model cost. The
    // provider summary derives `rangeCostUsd` for these the same way — 0 when
    // the range is exact (no per-day cost to sum), otherwise the preset total —
    // so apportion that one number by token share instead of pricing again.
    const legacyDailyTokens = exactRange
      ? cost.dailyTokensByPreset?.all ?? {}
      : cost.dailyTokensByPreset?.[range.preset] ?? {};
    const legacyRangeCostUsd = exactRange
      ? 0
      : Math.max(0, toFiniteNumber(
        cost.costUsdByPreset?.[range.preset]
          ?? (range.preset === "today" ? cost.todayCostUsd : cost.last30dCostUsd),
      ));
    let legacyRangeTokens = 0;
    if (legacyRangeCostUsd > 0) {
      for (const [date, value] of Object.entries(legacyDailyTokens)) {
        if (exactRange && !dateIntersectsRange(date, range)) continue;
        legacyRangeTokens += toNonNegativeInt(value);
      }
    }
    for (const [date, value] of Object.entries(legacyDailyTokens)) {
      if (exactRange && !dateIntersectsRange(date, range)) continue;
      const point = ensureDailyPoint(points, byDate, date);
      const tokens = toNonNegativeInt(value);
      point.totalTokens += tokens;
      addDailyProviderPoint(
        point,
        cost.provider,
        tokens,
        legacyRangeTokens > 0 ? legacyRangeCostUsd * (tokens / legacyRangeTokens) : 0,
      );
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
}

function summarizeObservedProviderUsage(providers: AdeUsageProviderSummary[]): {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costRangeUsd: number;
  cost30dUsd: number;
  costTodayUsd: number;
} {
  const inputTokens = providers.reduce((sum, provider) => sum + provider.inputTokens, 0);
  const outputTokens = providers.reduce((sum, provider) => sum + provider.outputTokens, 0);
  const cachedTokens = providers.reduce((sum, provider) => sum + provider.cachedTokens, 0);
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    totalTokens: inputTokens + outputTokens + cachedTokens,
    costRangeUsd: Math.round(providers.reduce((sum, provider) => sum + provider.rangeCostUsd, 0) * 100) / 100,
    cost30dUsd: Math.round(providers.reduce((sum, provider) => sum + provider.last30dCostUsd, 0) * 100) / 100,
    costTodayUsd: Math.round(providers.reduce((sum, provider) => sum + provider.todayCostUsd, 0) * 100) / 100,
  };
}

function mergeGithubDaily(points: AdeUsageDailyPoint[], githubStats: GitHubActivityStats | null | undefined): void {
  if (!githubStats) return;
  const byDate = new Map(points.map((point) => [point.date, point]));
  for (const row of githubStats.daily) {
    const point = ensureDailyPoint(points, byDate, row.date);
    point.githubCommits = toNonNegativeInt(point.githubCommits) + toNonNegativeInt(row.commits);
    point.githubPrs = toNonNegativeInt(point.githubPrs) + toNonNegativeInt(row.prs);
    point.githubAdditions = toNonNegativeInt(point.githubAdditions) + toNonNegativeInt(row.insertions);
    point.githubDeletions = toNonNegativeInt(point.githubDeletions) + toNonNegativeInt(row.deletions);
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
}

function mergeDatabaseDaily(points: AdeUsageDailyPoint[], databaseStats: AdeDatabaseUsageStats | null | undefined): void {
  if (!databaseStats) return;
  const byDate = new Map(points.map((point) => [point.date, point]));
  for (const row of databaseStats.daily) {
    const point = ensureDailyPoint(points, byDate, row.date);
    // Provider ledgers are the authoritative token source when present. The
    // ADE DB log is a subset of those calls, so use it only as a gap-filler.
    if (point.totalTokens === 0 && toNonNegativeInt(row.totalTokens) > 0) {
      point.inputTokens = toNonNegativeInt(row.inputTokens);
      point.outputTokens = toNonNegativeInt(row.outputTokens);
      point.totalTokens = toNonNegativeInt(row.totalTokens);
      // Carry the per-provider split with the total. A gap-filled day that
      // raised `totalTokens` but left `byProvider` empty made the chart's
      // stacked series stop summing to the day's own total — the fill would
      // show up in the headline number and in no series at all.
      for (const [provider, contribution] of Object.entries(row.byProvider ?? {})) {
        addDailyProviderPoint(
          point,
          provider,
          toNonNegativeInt(contribution?.totalTokens),
          Math.max(0, toFiniteNumber(contribution?.costUsd)),
        );
      }
    }
    point.sessions += toNonNegativeInt(row.sessions);
    point.durationMs = toNonNegativeInt(point.durationMs) + toNonNegativeInt(row.durationMs);
    point.interactions = toNonNegativeInt(point.interactions) + toNonNegativeInt(row.interactions);
    point.clients = { ...(point.clients ?? {}), ...(row.clients ?? {}) };
    point.commits += toNonNegativeInt(row.commits);
    point.prs += toNonNegativeInt(row.prs);
    point.insertions += toNonNegativeInt(row.insertions);
    point.deletions += toNonNegativeInt(row.deletions);
    point.filesChanged += toNonNegativeInt(row.filesChanged);
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
}

function collectAdeUsageStats({
  snapshot,
  githubStats,
  databaseStats,
  args,
  nowMs = Date.now(),
}: {
  snapshot: UsageSnapshot;
  githubStats?: GitHubActivityStats | null;
  databaseStats?: AdeDatabaseUsageStats | null;
  args?: GetAdeUsageStatsArgs;
  nowMs?: number;
}): AdeUsageStats {
  const range = resolveAdeUsageRange(args, nowMs);
  const scope = normalizeScope(args?.scope);
  const exactProviderRange = Boolean(args?.since || args?.until);
  const providerModelAggregation = createProviderModelAggregation();
  addSnapshotProviderUsage(providerModelAggregation, snapshot, range, exactProviderRange);
  const { providers, models } = sortedProviderModelSummaries(providerModelAggregation);
  const fallbackObserved = summarizeObservedProviderUsage(providers);
  const runtimeDaily = makeDailySkeleton(range, nowMs);
  mergeSnapshotDailyTokens(runtimeDaily, snapshot.costs, range, exactProviderRange);
  const resolvedGithubStats = githubStats ?? EMPTY_GITHUB_STATS;
  mergeGithubDaily(runtimeDaily, resolvedGithubStats);
  mergeDatabaseDaily(runtimeDaily, databaseStats);
  const dbSummary = databaseStats?.summary;
  const trackedAdeTokens = toNonNegativeInt(dbSummary?.trackedAdeTokens);
  const totalTokens = fallbackObserved.totalTokens > 0 ? fallbackObserved.totalTokens : trackedAdeTokens;
  const pricingUpdatedAtMs = dynamicTokenPricingUpdatedAt();
  const fallback: AdeUsageStats = {
    generatedAt: new Date(nowMs).toISOString(),
    scope,
    range,
    pricingUpdatedAt: pricingUpdatedAtMs ? new Date(pricingUpdatedAtMs).toISOString() : null,
    summary: {
      totalTokens,
      tokenTotalSource: fallbackObserved.totalTokens > 0 ? "provider_logs" : "ade_db",
      observedProviderTokens: fallbackObserved.totalTokens,
      observedProviderInputTokens: fallbackObserved.inputTokens,
      observedProviderOutputTokens: fallbackObserved.outputTokens,
      observedProviderCachedTokens: fallbackObserved.cachedTokens,
      observedProviderCostRangeUsd: fallbackObserved.costRangeUsd,
      observedProviderCost30dUsd: fallbackObserved.cost30dUsd,
      observedProviderCostTodayUsd: fallbackObserved.costTodayUsd,
      adeRuntimeTokens: 0,
      adeRuntimeInputTokens: 0,
      adeRuntimeOutputTokens: 0,
      adeRuntimeCachedTokens: 0,
      adeRuntimeCostRangeUsd: 0,
      adeRuntimeCost30dUsd: 0,
      adeRuntimeCostTodayUsd: 0,
      adeTotalTokens: 0,
      adeTotalCostRangeUsd: 0,
      trackedAdeTokens,
      trackedAdeInputTokens: toNonNegativeInt(dbSummary?.trackedAdeInputTokens),
      trackedAdeOutputTokens: toNonNegativeInt(dbSummary?.trackedAdeOutputTokens),
      trackedAdeCalls: toNonNegativeInt(dbSummary?.trackedAdeCalls),
      trackedAdeDurationMs: toNonNegativeInt(dbSummary?.trackedAdeDurationMs),
      workerTokens: 0,
      workerCostUsd: 0,
      chatSessions: toNonNegativeInt(dbSummary?.chatSessions),
      terminalSessions: toNonNegativeInt(dbSummary?.terminalSessions),
      activeLanes: toNonNegativeInt(dbSummary?.activeLanes),
      lanesCreated: toNonNegativeInt(dbSummary?.lanesCreated),
      lanesArchived: toNonNegativeInt(dbSummary?.lanesArchived),
      lanesDeleted: toNonNegativeInt(dbSummary?.lanesDeleted),
      // Legacy code-movement fields are local ADE DB values only. GitHub
      // activity is exposed through githubActivity and the github* daily fields.
      commitsCreated: toNonNegativeInt(dbSummary?.commitsCreated),
      pushOperations: toNonNegativeInt(dbSummary?.pushOperations),
      prLandings: toNonNegativeInt(dbSummary?.prLandings),
      prsTracked: resolvedGithubStats.prsTracked,
      prsOpen: resolvedGithubStats.prsOpen,
      prsMerged: resolvedGithubStats.prsMerged,
      prsClosed: resolvedGithubStats.prsClosed,
      prAdditions: resolvedGithubStats.prAdditions,
      prDeletions: resolvedGithubStats.prDeletions,
      filesChanged: toNonNegativeInt(dbSummary?.filesChanged),
      insertions: toNonNegativeInt(dbSummary?.insertions),
      deletions: toNonNegativeInt(dbSummary?.deletions),
      artifactsCaptured: toNonNegativeInt(dbSummary?.artifactsCaptured),
      automationRuns: toNonNegativeInt(dbSummary?.automationRuns),
      workerRuns: toNonNegativeInt(dbSummary?.workerRuns),
      totalInteractions: toNonNegativeInt(dbSummary?.totalInteractions),
      activeDays: toNonNegativeInt(dbSummary?.activeDays),
      currentStreakDays: toNonNegativeInt(dbSummary?.currentStreakDays),
      longestStreakDays: toNonNegativeInt(dbSummary?.longestStreakDays),
      longestSessionMs: toNonNegativeInt(dbSummary?.longestSessionMs),
    },
    githubActivity: {
      commits: resolvedGithubStats.commitsCreated,
      prsTracked: resolvedGithubStats.prsTracked,
      prsOpen: resolvedGithubStats.prsOpen,
      prsMerged: resolvedGithubStats.prsMerged,
      prsClosed: resolvedGithubStats.prsClosed,
      prAdditions: resolvedGithubStats.prAdditions,
      prDeletions: resolvedGithubStats.prDeletions,
    },
    localActivity: {
      commits: toNonNegativeInt(dbSummary?.commitsCreated),
      pushOperations: toNonNegativeInt(dbSummary?.pushOperations),
      prLandings: toNonNegativeInt(dbSummary?.prLandings),
      filesChanged: toNonNegativeInt(dbSummary?.filesChanged),
      insertions: toNonNegativeInt(dbSummary?.insertions),
      deletions: toNonNegativeInt(dbSummary?.deletions),
    },
    providers,
    models,
    adeProviders: databaseStats?.providers ?? [],
    adeModels: databaseStats?.models ?? [],
    agentProviders: databaseStats?.agentProviders ?? [],
    agentModels: databaseStats?.agentModels ?? [],
    features: databaseStats?.features ?? [],
    lanes: databaseStats?.lanes ?? [],
    activities: databaseStats?.activities ?? [],
    clients: databaseStats?.clients ?? [],
    daily: runtimeDaily,
    github: {
      repo: resolvedGithubStats.repo,
      available: resolvedGithubStats.available,
      lastFetchedAt: resolvedGithubStats.fetchedAt,
      error: resolvedGithubStats.error,
    },
    sourceNotes: [
      "Provider totals are deduplicated from local provider ledgers.",
      `${BRAND.NAME} sessions, code movement, and client activity come from the project database.`,
      ...(resolvedGithubStats.available ? ["GitHub commit and pull request activity is cached separately."] : []),
    ],
  };

  return fallback;
}

// ── Pacing Calculation ───────────────────────────────────────────

function emptyPacing(): UsagePacing {
  return {
    status: "on-track",
    projectedWeeklyPercent: 0,
    weekElapsedPercent: 0,
    expectedPercent: 0,
    deltaPercent: 0,
    etaHours: null,
    willLastToReset: true,
    resetsInHours: 0,
  };
}

function defaultWindowDurationMs(windowType: UsageWindow["windowType"]): number {
  switch (windowType) {
    case "five_hour":
      return 5 * 60 * 60 * 1000;
    case "monthly":
      return 30 * 24 * 60 * 60 * 1000;
    case "weekly":
    case "weekly_oauth_apps":
    case "weekly_cowork":
    default:
      return 7 * 24 * 60 * 60 * 1000;
  }
}

function selectPacingWindow(windows: UsageWindow[]): UsageWindow | null {
  return (
    windows.find((w) => w.windowType === "weekly") ??
    windows.find((w) => w.windowType === "monthly") ??
    windows.find((w) => w.windowType === "five_hour") ??
    windows.find((w) => w.resetsInMs > 0) ??
    null
  );
}

function stageForDelta(deltaPercent: number): UsagePacing["status"] {
  const absDelta = Math.abs(deltaPercent);
  if (absDelta <= 2) return "on-track";
  if (absDelta <= 6) return deltaPercent >= 0 ? "slightly-ahead" : "slightly-behind";
  if (absDelta <= 12) return deltaPercent >= 0 ? "ahead" : "behind";
  return deltaPercent >= 0 ? "far-ahead" : "far-behind";
}

function calculatePacingForWindow(window: UsageWindow): UsagePacing {
  if (!window.resetsAt || window.resetsInMs <= 0) return emptyPacing();

  const totalWindowMs = window.windowDurationMs && window.windowDurationMs > 0
    ? window.windowDurationMs
    : defaultWindowDurationMs(window.windowType);
  const elapsedMs = totalWindowMs - window.resetsInMs;
  const weekElapsedPercent = Math.min(100, Math.max(0, (elapsedMs / totalWindowMs) * 100));
  const resetsInHours = window.resetsInMs / 3_600_000;

  const expectedPercent = weekElapsedPercent;
  const deltaPercent = window.percentUsed - expectedPercent;

  // Project usage to the end of the tracked quota window.
  let projectedWeeklyPercent: number;
  let etaHours: number | null = null;
  let willLastToReset = true;

  if (weekElapsedPercent < 1) {
    projectedWeeklyPercent = window.percentUsed;
  } else {
    const ratePerMs = window.percentUsed / elapsedMs;
    projectedWeeklyPercent = Math.min(300, ratePerMs * totalWindowMs);

    // ETA to 100% at current rate.
    if (ratePerMs > 0) {
      const remainingPercent = 100 - window.percentUsed;
      if (remainingPercent <= 0) {
        etaHours = 0; // Already exhausted
        willLastToReset = false;
      } else {
        const msTo100 = remainingPercent / ratePerMs;
        etaHours = Math.round((msTo100 / 3_600_000) * 10) / 10;
        willLastToReset = msTo100 >= window.resetsInMs;
      }
    }
  }

  return {
    status: stageForDelta(deltaPercent),
    projectedWeeklyPercent: Math.round(projectedWeeklyPercent * 10) / 10,
    weekElapsedPercent: Math.round(weekElapsedPercent * 10) / 10,
    expectedPercent: Math.round(expectedPercent * 10) / 10,
    deltaPercent: Math.round(deltaPercent * 10) / 10,
    etaHours,
    willLastToReset,
    resetsInHours: Math.round(resetsInHours * 10) / 10,
  };
}

function calculatePacing(windows: UsageWindow[]): UsagePacing {
  // Preserve the legacy aggregate preference for consumers that still expect a
  // single app-level badge, then expose per-provider pacing separately below.
  const legacyWindow =
    windows.find((w) => w.windowType === "weekly" && w.provider === "claude") ??
    windows.find((w) => w.windowType === "weekly") ??
    windows.find((w) => w.windowType === "monthly") ??
    windows.find((w) => w.windowType === "five_hour") ??
    null;
  return legacyWindow ? calculatePacingForWindow(legacyWindow) : emptyPacing();
}

function calculatePacingByProvider(windows: UsageWindow[]): UsageSnapshot["pacingByProvider"] {
  const providers = Array.from(new Set(windows.map((window) => window.provider)));
  const out: UsageSnapshot["pacingByProvider"] = {};
  for (const provider of providers) {
    const selected = selectPacingWindow(windows.filter((window) => window.provider === provider));
    if (selected) out[provider] = calculatePacingForWindow(selected);
  }
  return out;
}

const USAGE_PROVIDER_LABEL: Record<UsageProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  copilot: "Copilot",
  grok: "Grok",
  opencode: "OpenCode",
  kimi: "Kimi",
  muse: PROVIDER_DISPLAY_NAME.muse,
  antigravity: "Antigravity",
};

/**
 * Names for the nine ledger providers, which are a superset of the three that
 * report quota windows above. Used only in prose the user reads.
 */
const LEDGER_PROVIDER_DISPLAY_NAME: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  "cursor-agent": "Cursor Agent",
  openclaw: "OpenClaw",
  opencode: "OpenCode",
  droid: "Droid",
  copilot: "Copilot",
  gemini: "Gemini",
};

function formatProviderList(providers: readonly string[]): string {
  const names = providers.map((provider) => LEDGER_PROVIDER_DISPLAY_NAME[provider] ?? provider);
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function filterUnexpiredCarriedWindows(prevWindows: UsageWindow[], polledAt: string): UsageWindow[] {
  const nowMs = Date.parse(polledAt);
  if (!Number.isFinite(nowMs)) return prevWindows;
  return prevWindows
    .filter((window) => {
      const resetMs = Date.parse(window.resetsAt);
      return !Number.isFinite(resetMs) || resetMs > nowMs;
    })
    .map((window) => {
      const resetMs = Date.parse(window.resetsAt);
      if (!Number.isFinite(resetMs)) return window;
      const resetsInMs = Math.max(0, resetMs - nowMs);
      return resetsInMs === window.resetsInMs ? window : { ...window, resetsInMs };
    });
}

/**
 * Reconcile a provider's freshly-polled windows against the last snapshot so a
 * transient failure never blanks good data. When the poll yields nothing, we
 * carry forward the previous windows and mark the provider `stale` (or
 * `unauthed`/`error` when there is no fallback). Returns the windows to render
 * plus the per-provider status and the timestamp of the last real success.
 */
/**
 * Who a NON-default account is signed in as.
 *
 * Read straight from that account's config home, uncached: the shared TTL cache
 * in `providerAccountIdentity` is keyed by provider, which is exactly right for
 * the one identity a provider had before accounts and exactly wrong for a
 * second. The files are two small JSON reads and the poll interval is a minute
 * at its fastest, so re-reading them is cheaper than a second cache that can
 * hand one account another's email.
 *
 * Never throws: an unreadable home falls back to whatever the registry last
 * recorded, and then to nothing.
 */
async function readInstanceAccountIdentity(
  provider: QuotaInstanceProvider,
  instance: QuotaInstance,
): Promise<ProviderAccountIdentity> {
  try {
    return provider === "claude"
      ? await readClaudeAccount(os.homedir(), instance.configHome)
      : await readCodexAccount(os.homedir(), instance.configHome);
  } catch {
    // An unreadable home is not a sign-out, so the row keeps whatever the
    // account registry last recorded rather than blanking.
    return instance.account ?? {};
  }
}

/**
 * Stamp account identity onto each provider status and pool every local account
 * into the snapshot's account directory.
 *
 * Two different questions, deliberately answered from two sources:
 *
 *  - `providerStatus[provider].accountEmail` is the DEFAULT account's email. It
 *    is the one-line "who is this" on a provider, so it stays singular and it
 *    keeps coming from `resolveProviderAccounts`, which owns the carry rule (a
 *    transiently unreadable config keeps the last identity it read; a config
 *    that is simply gone means the user signed out and reports nothing).
 *  - `accounts` is one entry per local login, because a machine with two Claude
 *    accounts has two quotas and a window has to say which one it describes.
 *
 * The default account is always listed, so a machine that has never added a
 * second one produces the single account it always did. A signed-in account is
 * listed even before its email or its first window can be read, so the usage
 * box can say it has no readings yet. An account the user created but has not
 * signed into stays out — that row would have no login and no numbers.
 *
 * The limits URL is a constant, so it is always rewritten.
 */
async function stampProviderAccounts(
  providerStatus: UsageProviderStatusMap,
  machineLabel: string,
  activeAccountIds: ReadonlySet<string>,
  listInstances: (provider: QuotaInstanceProvider) => QuotaInstance[],
): Promise<{
  accounts: UsageAccount[];
  defaultAccountIdByProvider: Map<UsageProvider, string>;
  /** Accounts left out because an earlier one holds the same login. */
  duplicateAccountIds: Set<string>;
}> {
  // `resolveProviderAccounts` never rejects — it is total by construction.
  const { identities } = await resolveProviderAccounts();
  const accounts: UsageAccount[] = [];
  const duplicateAccountIds = new Set<string>();
  const defaultAccountIdByProvider = new Map<UsageProvider, string>();
  for (const key of Object.keys(providerStatus) as UsageProvider[]) {
    const status = providerStatus[key];
    if (!status) continue;
    // The machine's own login — the identity `resolveProviderAccounts` owns,
    // including its carry rule. It belongs to the BASE instance, which is not
    // necessarily the default one: promoting a second account moves the
    // default pointer, it does not move this identity.
    const baseIdentity: ProviderAccountIdentity = {
      ...(identities[key]?.email ? { email: identities[key]!.email! } : {}),
      ...(identities[key]?.plan ? { plan: identities[key]!.plan! } : {}),
    };
    const url = usageProviderAccountUrl(key);
    const stampStatus = (identity: ProviderAccountIdentity): void => {
      providerStatus[key] = {
        ...status,
        ...(identity.email ? { accountEmail: identity.email } : {}),
        ...(identity.plan ? { accountPlan: identity.plan } : {}),
        ...(url ? { accountUrl: url } : {}),
      };
    };
    const checkedAt = status.updatedAt ?? status.lastSuccessAt ?? undefined;
    const machines = [{ label: machineLabel, ...(checkedAt ? { checkedAt } : {}) }];
    if (!isQuotaInstanceProvider(key)) {
      // One login per machine. The poller may already have learned the email
      // from the quota response; the shared identity reader only covers
      // Claude and Codex.
      const identity = baseIdentity.email || baseIdentity.plan
        ? baseIdentity
        : {
          ...(status.accountEmail ? { email: status.accountEmail } : {}),
          ...(status.accountPlan ? { plan: status.accountPlan } : {}),
        };
      stampStatus(identity);
      accounts.push({
        id: usageAccountId({ provider: key, email: identity.email }),
        provider: key,
        ...(identity.email ? { email: identity.email } : {}),
        ...(identity.plan ? { plan: identity.plan } : {}),
        machines,
        ...(url ? { url } : {}),
      });
      continue;
    }
    // The provider line stays singular and describes the DEFAULT account, so it
    // is stamped once the loop below has read whichever account that is.
    let defaultIdentity = baseIdentity;
    let registryStale = false;
    for (const instance of listInstances(key)) {
      const id = usageAccountId({ provider: key, instanceId: instance.id });
      if (instance.isDefault) defaultAccountIdByProvider.set(key, id);
      // Per ACCOUNT, never per default: the base row is the machine identity
      // (its `.claude.json` sits beside the home directory, so reading it with
      // a scoped home reports a signed-in machine as signed out), and every
      // other row is read from its own home (stamping the base email on a
      // promoted secondary shows one account under another's address).
      // A Claude pass has no account file: its identity is the email Claude
      // named at the check, never a typed one, so peers' readings of that
      // account pool onto it (smart balance before its first turn).
      const pass = key === "claude" ? claudePassOfInstance(instance.id) : null;
      const diskIdentity = pass
        ? claudePassUsageIdentity(pass)
        : isBaseProviderInstance({ id: instance.id, provider: key })
          ? baseIdentity
          : await readInstanceAccountIdentity(key, instance);
      // When a local login broke (for example Claude CLI cleared its own
      // oauthAccount after an expired token), keep the registry's last known
      // email so peer quota pooling and the signed-out banner still know which
      // account broke instead of splitting it into a duplicate row.
      const identity = !diskIdentity.email && instance.loginBroken && instance.account?.email
        ? { ...instance.account, ...diskIdentity }
        : diskIdentity;
      if (instance.isDefault) defaultIdentity = identity;
      if (identity.email && instance.account?.email
        && identity.email.trim().toLowerCase() !== instance.account.email.trim().toLowerCase()) {
        registryStale = true;
      }
      const known = Boolean(identity.email || identity.plan);
      const signedIn = instance.signedIn === true;
      if (!instance.isDefault && !known && !signedIn && !activeAccountIds.has(id)) continue;
      // Claude and Codex both grant banked resets; every other provider leaves
      // the field absent, which every client reads as "nothing to spend".
      const resetCredits = key === "codex"
        ? readCachedCodexResetCredits(scopedConfigHome(key, instance))
        : key === "claude"
          ? claudeResetCreditsContract(readCachedClaudeResetCredits(scopedConfigHome(key, instance)))
          : null;
      accounts.push({
        id,
        provider: key,
        ...(identity.email ? { email: identity.email } : {}),
        ...(identity.plan ? { plan: identity.plan } : {}),
        instanceId: instance.id,
        label: instance.label,
        ...(instance.accentColor ? { accentColor: instance.accentColor } : {}),
        // A pass's reading is as old as its last turn, not as the poll that copied it.
        machines: pass ? claudePassMachines(pass, machineLabel) : machines,
        ...(url ? { url } : {}),
        ...(resetCredits ? { resetCredits } : {}),
      });
    }
    for (const id of sameLoginDuplicates(
      accounts.filter((account) => account.provider === key),
      defaultAccountIdByProvider.get(key) ?? "",
    )) {
      duplicateAccountIds.add(id);
    }
    if (registryStale) {
      // The registry reads identities once per process. A login that changed
      // under it (a new sign-in in the same config home) left Settings and the
      // picker on the old email. Once it matches, this stops firing.
      void getMachineProviderInstanceStore().refreshAccounts(key).catch(() => undefined);
    }
    stampStatus(defaultIdentity);
  }
  return {
    accounts: accounts.filter((account) => !duplicateAccountIds.has(account.id)),
    defaultAccountIdByProvider,
    duplicateAccountIds,
  };
}

/**
 * Date each multi-login account by its own newest read, not the provider's poll.
 *
 * Every account of a provider starts with one shared `machines` entry stamped
 * with the provider's last poll. One login read fresh moves that time for all
 * of them, including a login whose windows were only carried forward, and
 * another machine's genuinely newer reading of that login then lost to this
 * stale one. The windows know when they were read (`readAt`), so the account
 * takes the newest of its own. An account with no dated window keeps the
 * provider's time, which is what older snapshots meant.
 */
function stampAccountReadTimes(accounts: UsageAccount[], windows: readonly UsageWindow[]): void {
  const newestByAccount = new Map<string, number>();
  for (const window of windows) {
    if (!window.accountId || !window.readAt) continue;
    const at = Date.parse(window.readAt);
    if (!Number.isFinite(at)) continue;
    newestByAccount.set(window.accountId, Math.max(newestByAccount.get(window.accountId) ?? at, at));
  }
  for (let index = 0; index < accounts.length; index += 1) {
    const account = accounts[index]!;
    const newest = newestByAccount.get(account.id);
    if (newest === undefined || !account.instanceId) continue;
    const checkedAt = new Date(newest).toISOString();
    // A new array per account: the poll shares one `machines` entry across a
    // provider's accounts.
    accounts[index] = {
      ...account,
      machines: account.machines.map((machine, at) => (at === 0 ? { ...machine, checkedAt } : machine)),
    };
  }
}

/**
 * The accounts that are copies of another account's login.
 *
 * Two config homes can hold one login: signing a second account in while the
 * browser is still on the first account's claude.ai session does exactly that.
 * They are one quota, so the snapshot shows the login once and balance never
 * counts it twice. The owner is the registry's (`sameLoginOwner`), read
 * against the emails this pass actually read.
 */
function sameLoginDuplicates(accounts: readonly UsageAccount[], defaultAccountId: string): string[] {
  const holdersByEmail = new Map<string, UsageAccount[]>();
  for (const account of accounts) {
    const email = account.email?.trim().toLowerCase();
    if (!email || !account.instanceId) continue;
    holdersByEmail.set(email, [...(holdersByEmail.get(email) ?? []), account]);
  }
  const duplicates: string[] = [];
  for (const holders of holdersByEmail.values()) {
    const owner = sameLoginOwner(holders, defaultAccountId, (id) => accountLogins.get(id) === "signed_out");
    for (const holder of holders) if (holder !== owner) duplicates.push(holder.id);
  }
  return duplicates;
}

function isQuotaInstanceProvider(provider: UsageProvider): provider is QuotaInstanceProvider {
  return provider === "claude" || provider === "codex";
}

/**
 * The provider a reset-credit account id belongs to, or null for an id that
 * names no provider ADE can spend a credit on.
 *
 * Account ids are `<provider>:<instanceId>` (see `usageAccountId`), so the
 * prefix is the only thing to read before touching the account registry.
 */
function resetCreditProviderForAccountId(accountId: string): QuotaInstanceProvider | null {
  const prefix = accountId.split(":")[0];
  return prefix === "claude" || prefix === "codex" ? prefix : null;
}

/**
 * Reconcile one provider's poll into the windows and status the snapshot
 * carries.
 *
 * The optional tail is one object rather than four more positional parameters:
 * six leading arguments of plain data plus a heterogeneous optional run is a
 * signature where named fields read, and review, far better than position does.
 */
function buildProviderWindows(
  provider: UsageProvider,
  freshWindows: UsageWindow[],
  errors: string[],
  prevWindows: UsageWindow[],
  prevStatus: UsageProviderStatus | string | null,
  polledAt: string,
  options: {
    source?: UsageProviderSource;
    errorKind?: UsageProviderErrorKind;
    nextRetryAt?: string | null;
    /**
     * How many of `freshWindows` a live read produced this pass.
     *
     * Multi-account providers merge carried-forward readings into
     * `freshWindows`, so a non-empty list is not a success. When no live window
     * arrived, the provider is degraded and the previous readings are carried
     * with a stale/error status instead of being relabelled "ok" at poll time.
     * Absent (an older or injected single-account caller) reads as
     * `freshWindows.length`, which is what it always meant.
     */
    freshWindowCount?: number;
    authMessage?: string;
  } = {},
): { windows: UsageWindow[]; status: UsageProviderStatus; lastSuccessAt: string | null } {
  const { source, errorKind, nextRetryAt, freshWindowCount, authMessage } = options;
  const normalizedPrevStatus: UsageProviderStatus | null = typeof prevStatus === "string"
    ? { state: "stale", lastSuccessAt: prevStatus, updatedAt: prevStatus }
    : prevStatus;
  const prevLastSuccessAt = normalizedPrevStatus?.lastSuccessAt ?? null;
  const resolvedSource = source ?? normalizedPrevStatus?.source;
  const freshCount = freshWindowCount ?? freshWindows.length;
  if (freshCount > 0) {
    return {
      windows: freshWindows,
      status: {
        state: "ok",
        lastSuccessAt: polledAt,
        updatedAt: polledAt,
        lastAttemptAt: polledAt,
        ...(resolvedSource ? { source: resolvedSource } : {}),
      },
      lastSuccessAt: polledAt,
    };
  }

  const name = USAGE_PROVIDER_LABEL[provider] ?? provider;
  const unauthed = errorKind === "auth" || errors.some((entry) => /no .*credentials/i.test(entry));
  // A 401/403 means we reached the API but auth was rejected (expired token,
  // failed refresh) — that's "reconnect", not "couldn't reach".
  const authExpired = errors.some((entry) => /\b(401|403)\b|authentication|invalid.*credential/i.test(entry));

  const carriedWindows = filterUnexpiredCarriedWindows(prevWindows, polledAt);
  if (unauthed || authExpired) {
    return {
      windows: carriedWindows,
      status: {
        state: "unauthed",
        lastSuccessAt: prevLastSuccessAt,
        updatedAt: normalizedPrevStatus?.updatedAt ?? prevLastSuccessAt,
        lastAttemptAt: polledAt,
        errorKind: errorKind ?? "auth",
        ...(resolvedSource ? { source: resolvedSource } : {}),
        ...(nextRetryAt ? { nextRetryAt } : {}),
        message: authMessage ?? `${name} sign-in required — reconnect to refresh`,
      },
      lastSuccessAt: prevLastSuccessAt,
    };
  }

  if (carriedWindows.length > 0) {
    return {
      windows: carriedWindows,
      status: {
        state: "stale",
        lastSuccessAt: prevLastSuccessAt,
        updatedAt: normalizedPrevStatus?.updatedAt ?? prevLastSuccessAt,
        lastAttemptAt: polledAt,
        ...(resolvedSource ? { source: resolvedSource } : {}),
        ...(errorKind ? { errorKind } : {}),
        ...(nextRetryAt ? { nextRetryAt } : {}),
        message: `Couldn't refresh ${name} — showing last reading`,
      },
      lastSuccessAt: prevLastSuccessAt,
    };
  }

  return {
    windows: [],
    status: {
      state: "error",
      lastSuccessAt: prevLastSuccessAt,
      updatedAt: normalizedPrevStatus?.updatedAt ?? prevLastSuccessAt,
      lastAttemptAt: polledAt,
      ...(resolvedSource ? { source: resolvedSource } : {}),
      ...(errorKind ? { errorKind } : {}),
      ...(nextRetryAt ? { nextRetryAt } : {}),
      message: prevWindows.length > 0
        ? `Couldn't refresh ${name} — last reading expired`
        : errorKind === "rate_limited"
          ? `${name} is rate-limiting usage checks — waiting to retry`
          : `Couldn't reach ${name} — retrying`,
    },
    lastSuccessAt: prevLastSuccessAt,
  };
}

// ── Service Factory ──────────────────────────────────────────────

export type UsageTrackingService = ReturnType<typeof createUsageTrackingService>;

/**
 * A project scope attached to one machine-level tracker.
 *
 * Provider quota is a machine fact, so one brain polls it once. Everything that
 * genuinely differs per project — which repository GitHub activity is read
 * from, which database ADE's own stats and account rollups live in, which
 * project the analytics fact is attributed to — arrives through here, and the
 * handle `attachProjectScope` returns is the per-project face of that single
 * poller.
 */
export type UsageTrackingProjectScopeInput = {
  /** Stable identity for this scope. Re-attaching the same key replaces it. */
  key: string;
  projectRoot?: string | null;
  db?: AdeDb | null;
  logger?: Logger;
  captureAnalytics?: (input: ProductAnalyticsCapture) => void;
  /** Receives every snapshot the shared tracker publishes. */
  onUpdate?: (snapshot: UsageSnapshot) => void;
};

/** Who this machine is, for the account directory. */
type LocalMachineIdentity = { machineKey: string; label: string; platform: string | null };

/**
 * The injectable ledger scanners (`scanClaudeLogs`, ...) come from
 * `usageLedgerScanners`. Injecting any one of them isolates the service from
 * this machine's history.
 */
type UsageTrackingDependencies = UsageLedgerScannerOverrides & {
  pollClaudeUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollCodexUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollCursorUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollCopilotUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollGrokUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollOpenCodeUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollKimiUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  pollMuseUsage?: (context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>;
  /**
   * The machine-local per-turn ledger. When present, every published snapshot
   * adds its changed quota readings to it, and `getTurnUsageSummary` reads it.
   */
  turnUsageLedger?: TurnUsageLedger | null;
  /**
   * The machine-wide model router (shadow mode). When present, the router
   * actions read it: `getModelRoutes`, `previewModelRoute`,
   * `getRouterShadowSummary`, `getRouterEfficiency`, `refreshModelRegistry`.
   */
  modelRouter?: ModelRouterService | null;
  scanGitHubStats?: (range: ResolvedAdeUsageRange, projectRoot?: string | null) => Promise<GitHubActivityStats>;
  collectDatabaseStats?: (range: ResolvedAdeUsageRange, db?: AdeDb | null) => AdeDatabaseUsageStats | null;
  scanUsageLedgers?: (
    projectRoot: string | null | undefined,
    signal: AbortSignal,
    projectRoots?: readonly string[],
  ) => Promise<UsageLedgerScanResult>;
  /** Durable per-machine rollup storage. Omitted = account scope has only this machine. */
  accountRollupStore?: AccountUsageRollupStore;
  /** Identity/label this machine publishes under. Null = not resolvable yet. */
  localMachineIdentity?: () => LocalMachineIdentity | null;
  /** Transcript roots to fingerprint for cross-machine dedupe. */
  transcriptRoots?: () => string[];
  /**
   * This machine's local provider accounts. Omitted = the real machine
   * registry; injected by tests so they never read the developer's own logins.
   */
  listProviderInstances?: (provider: QuotaInstanceProvider) => QuotaInstance[];
  /** Provider account/settings seam used by chat balancing and auto-start. */
  providerInstanceStore?: Pick<
    ReturnType<typeof getMachineProviderInstanceStore>,
    "list" | "getProviderSettings"
  >;
  /**
   * Chat state per provider account, for smart balance's reservations. Omitted
   * (tests, a host with no chat service) means balance sees measured burn only.
   */
  listProviderAccountChatLoad?: () => ReadonlyMap<string, ProviderAccountChatLoad>;
  /** Home directory holding the shared-source marker (injected for tests). */
  transcriptHome?: string;
  /** Filesystem seam for the shared-source marker (injected for tests). */
  transcriptSourceFs?: UsageSourceFsApi;
  /**
   * Product-analytics sink for the one coarse fact this service owns: which
   * usage scope an installation actually looked at. Omitted = no capture, which
   * is what every non-desktop host and every test does.
   */
  captureAnalytics?: (input: ProductAnalyticsCapture) => void;
  /** Brain/main-owned sink for the low-frequency reset-credit mutation. */
  captureInternalAnalytics?: (input: ProductAnalyticsCapture) => unknown;
};

/**
 * Opportunistic live refresh of other machines' rollups.
 *
 * Wired after construction because the account directory and the remote
 * connection pool are built downstream of the usage service. Resolving to a
 * partial list is normal and expected — this is an accuracy improvement layered
 * on the durable rollups, never a precondition for rendering.
 */
export type AccountRollupFetcher = (options: { timeoutMs: number; signal: AbortSignal }) => Promise<{
  rollups: AdeUsageRollup[];
  failures: Array<{ machineKey: string; label: string; platform: string | null; message: string }>;
}>;

/** What one fan-out over the account's machines produced. */
export type AccountRollupFetchResult = Awaited<ReturnType<AccountRollupFetcher>>;

export type { AccountLiveQuotaFetcher } from "./peerLiveQuota";

/** Shape guard for a rollup fan-out result that arrived over RPC. */
function isAdeUsageRollupRow(value: unknown): value is AdeUsageRollupRow {
  return isRecord(value)
    && typeof value.date === "string"
    && typeof value.provider === "string"
    && typeof value.model === "string"
    && typeof value.inputTokens === "number"
    && typeof value.outputTokens === "number"
    && typeof value.cachedTokens === "number"
    && typeof value.totalTokens === "number"
    && typeof value.costUsd === "number"
    && typeof value.calls === "number";
}

function isAdeUsageTranscriptSource(value: unknown): value is AdeUsageTranscriptSource {
  return isRecord(value)
    && (value.sourceId === null || typeof value.sourceId === "string")
    && Array.isArray(value.roots)
    && value.roots.every((root) => typeof root === "string");
}

function isAccountRollup(value: unknown): value is AdeUsageRollup {
  return isRecord(value)
    && typeof value.machineKey === "string"
    && typeof value.capturedAt === "string"
    && isAdeUsageTranscriptSource(value.source)
    && Array.isArray(value.rows)
    && value.rows.every(isAdeUsageRollupRow);
}

function isAccountRollupFailure(
  value: unknown,
): value is AccountRollupFetchResult["failures"][number] {
  return isRecord(value)
    && typeof value.machineKey === "string"
    && typeof value.message === "string";
}

export function isAccountRollupFetchResult(value: unknown): value is AccountRollupFetchResult {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.rollups) || !Array.isArray(value.failures)) return false;
  return value.rollups.every(isAccountRollup) && value.failures.every(isAccountRollupFailure);
}

/** How long the opportunistic live pull may run before the stored rollups stand alone. */
const ACCOUNT_LIVE_REFRESH_TIMEOUT_MS = 4_000;

/**
 * Floor on how often this machine may fan out to the account's machines.
 *
 * Account scope closes a feedback loop by construction: the read starts a
 * refresh, the refresh emits a usage update, every subscriber re-reads, and the
 * re-read is another account-scoped read. The in-flight collapse only covers
 * concurrent calls — it is cleared before the renderer's follow-up arrives — so
 * without a floor the page would fan out to up to `MAX_LIVE_MACHINES` peers on
 * a cycle bounded by nothing but RPC latency, for as long as it was open.
 *
 * One floor, not one per cache key. `fetchAccountRollups` takes no range and
 * asks every machine for its whole rollup, so the work is identical whatever
 * the reader is looking at: keying the floor by range let a user walk
 * day → week → month → year → all and fire five full fan-outs in as many
 * seconds, and rotated the key at local midnight for good measure.
 *
 * Thirty seconds is well under the rate at which a machine's own ledger scan
 * produces new numbers, so nothing visible is delayed by it — and an explicit
 * Refresh bypasses it outright, because a user pressing a button is not part of
 * the loop this defends against.
 */
const ACCOUNT_LIVE_REFRESH_MIN_INTERVAL_MS = 30_000;
/** How long a machine's refresh failure stays listed without a fan-out repeating it. */
const ACCOUNT_ROLLUP_FAILURE_TTL_MS = 30 * 60_000;


let cachedLocalMachineKey: string | null = null;

/**
 * Identity this machine publishes its rollup under.
 *
 * It must be the *account directory's* machine key, because that is the key
 * every peer files this machine's numbers under: the live refresh stamps the
 * directory key onto whatever a peer returns, and the fetcher's self-filter
 * compares against it. Publishing under anything else (a hostname, say) creates
 * a second, phantom computer that no peer ever reconciles with the real one —
 * and, when neither copy carries a source marker, double-counts its tokens.
 *
 * Resolved lazily and memoized: the key is stable for the life of the install,
 * but reading it touches the secrets directory, which must not happen at import
 * time.
 *
 * A failure returns null rather than substituting a hostname. A hostname is a
 * *different* key, and publishing under it is exactly the phantom machine this
 * comment warns about — replicated account-wide, reconciled with nothing, never
 * cleaned up. Not knowing who we are is a retryable failure: the publish is
 * skipped, `getUsageRollup` answers null, and the next scan tries again because
 * the failure is not memoized.
 */
let deviceDisplayName: (() => string) | null = null;
let deviceDisplayNameLoad: Promise<void> | null = null;

/**
 * The name the person gave this computer ("Arul's Mac Studio"), as the machine
 * picker shows it; peers print it in "via". The network hostname ("Mac.lan")
 * stands in until the name is known. The device registry loads on first use,
 * as the brain loads it: at module load it would bring the Tailscale probe in.
 */
function localMachineLabel(): string {
  if (!deviceDisplayName && !deviceDisplayNameLoad) {
    deviceDisplayNameLoad = import("../../../../../ade-cli/src/services/sync/deviceRegistryService")
      .then((module) => {
        deviceDisplayName = module.resolveDeviceDisplayName;
        deviceDisplayName();
      })
      .catch(() => undefined);
  }
  return deviceDisplayName?.() ?? os.hostname();
}

function defaultLocalMachineIdentity(): LocalMachineIdentity | null {
  if (!cachedLocalMachineKey) {
    try {
      cachedLocalMachineKey = getOrCreateLocalAccountMachineIdentity().machineKey.trim() || null;
    } catch {
      cachedLocalMachineKey = null;
    }
  }
  if (!cachedLocalMachineKey) return null;
  return {
    machineKey: cachedLocalMachineKey,
    label: localMachineLabel(),
    platform: process.platform,
  };
}

/**
 * Where each provider keeps its transcripts on this machine.
 *
 * Only providers that actually produced usage are fingerprinted, so a machine
 * with Claude alone is never judged "different source" from a shared home just
 * because the other side also has Codex installed. Paths are folded through
 * `pathKey` at comparison time, so separators and case are handled per platform.
 */
function defaultTranscriptRoots(
  costs: readonly CostSnapshot[],
  listInstances: (provider: QuotaInstanceProvider) => QuotaInstance[] = listQuotaInstances,
): string[] {
  const home = os.homedir();
  const factoryDir = process.env.FACTORY_DIR?.trim();
  // The scanners' own roots where they name the same directory a fingerprint
  // wants. The other providers differ on purpose: a fingerprint covers every
  // account's home, while a scan root is one transcript directory inside it.
  const ledgerRoots = usageLedgerTranscriptRoots();
  const byProvider: Record<string, string[]> = {
    // The config-home helpers, not a re-derived `~/.claude`: `CLAUDE_CONFIG_DIR`
    // and `CODEX_HOME` move the directory ADE's own CLI launches read, and a
    // fingerprint of a directory nobody writes to identifies nothing. Every
    // additional account's home joins it, since each one is a separate
    // transcript corpus on this machine.
    claude: [claudeConfigHome(), ...listInstances("claude").map((instance) => instance.configHome)],
    codex: [codexConfigHome(), ...listInstances("codex").map((instance) => instance.configHome)],
    cursor: [path.join(home, ".cursor")],
    "cursor-agent": [path.join(home, ".cursor")],
    // `FACTORY_HOME_OVERRIDE` is the variable Droid's own binary honours (it
    // appends `.factory` to it); `FACTORY_DIR` is kept as a secondary root so
    // an install that set it keeps being fingerprinted.
    droid: [factoryConfigHome(), ...(factoryDir ? [factoryDir] : [])],
    copilot: [path.join(home, ".copilot")],
    gemini: [path.join(home, ".gemini")],
    pi: ledgerRoots.pi ?? [],
    qwen: ledgerRoots.qwen ?? [],
    grok: ledgerRoots.grok ?? [],
    openclaw: [path.join(home, ".openclaw")],
    opencode: [process.env.XDG_DATA_HOME
      ? path.join(process.env.XDG_DATA_HOME, "opencode")
      : path.join(home, ".local", "share", "opencode")],
  };
  // Keyed through `pathKey`, not `Set<string>`: two accounts can name one
  // directory in two spellings, and on Windows and macOS those are the same
  // directory. The first spelling wins so the value stays displayable.
  const roots = new Map<string, string>();
  for (const cost of costs) {
    for (const root of byProvider[cost.provider] ?? []) {
      if (!root) continue;
      const key = pathKey(root);
      if (!roots.has(key)) roots.set(key, root);
    }
  }
  return [...roots.values()];
}

type PollOptions = {
  reason?: UsageRefreshReason;
};

function providerBackoffMs(result: UsageProviderPollResult, failureCount: number): number {
  const exponential = Math.min(
    MAX_POLL_INTERVAL_MS,
    60_000 * 2 ** Math.min(4, failureCount - 1),
  );
  if (result.errorKind === "rate_limited") return Math.max(result.retryAfterMs ?? 0, exponential);
  if (result.errorKind === "forbidden") return MAX_POLL_INTERVAL_MS;
  return exponential;
}

function costRefreshBackoffMs(failureCount: number): number {
  return Math.min(
    COST_REFRESH_RETRY_MAX_MS,
    COST_REFRESH_RETRY_BASE_MS * 2 ** Math.min(4, Math.max(0, failureCount - 1)),
  );
}

export function createUsageTrackingService({
  logger,
  pollIntervalMs: configuredInterval,
  onUpdate,
  dependencies,
  projectRoot,
  db,
  museQuota = createMuseQuotaStore(),
}: {
  logger: Logger;
  pollIntervalMs?: number;
  onUpdate?: (snapshot: UsageSnapshot) => void;
  dependencies?: UsageTrackingDependencies;
  projectRoot?: string | null;
  db?: AdeDb | null;
  /** The process's Muse quota store (the chat service records into it). Absent gets a private one. */
  museQuota?: MuseQuotaStore;
}) {
  const pollIntervalMs = Math.max(
    MIN_POLL_INTERVAL_MS,
    Math.min(MAX_POLL_INTERVAL_MS, configuredInterval ?? DEFAULT_POLL_INTERVAL_MS)
  );

  /**
   * Producer-stamped ordering (see `UsageSnapshot.revision`).
   *
   * Two windows on one machine used to compare snapshots by wall-clock
   * `lastPolledAt` across unrelated producers. `producerId` names this instance
   * and `seq` counts every snapshot it hands out, so a consumer can order
   * within a producer and never has to guess across producers.
   */
  const producerId = randomUUID();
  let revisionSeq = 0;
  function stampRevision(snapshot: UsageSnapshot): UsageSnapshot {
    revisionSeq += 1;
    return { ...snapshot, revision: { producerId, seq: revisionSeq } };
  }

  const diskCachedSnapshot = readCachedUsageSnapshot(logger);
  /**
   * Never null. Every read path returns exactly this object, so a snapshot a
   * caller receives is always one this instance also emitted (or is byte
   * identical to the current one) — no caller ever gets private freshness.
   *
   * The disk cache is re-stamped as this instance's seq 1: it was produced by
   * a previous process, and carrying that process's revision forward would let
   * a consumer order two unrelated producers against each other.
   */
  let lastSnapshot: UsageSnapshot = stampRevision(diskCachedSnapshot ?? emptySnapshot());
  let cachedCosts: CostSnapshot[] = diskCachedSnapshot?.costs ?? [];
  let cachedAdeCosts: CostSnapshot[] = diskCachedSnapshot?.adeCosts ?? [];
  /**
   * Project-scoped cost snapshots, per attached scope. One brain hosts several
   * projects and walks the ledgers once for all of them; the projection per
   * root is a filter over entries the scan already read.
   */
  const cachedProjectCostsByRoot = new Map<string, CostSnapshot[]>();
  let projectCostsReady = false;
  /**
   * Providers whose scan threw on the last round.
   *
   * Load-bearing for the rollup store: those providers contributed no rows, and
   * the store must not read that silence as "these days were removed" and
   * delete this machine's replicated history for them.
   */
  let cachedFailedProviders: string[] = [];
  /**
   * Providers this round could not read in full — a directory that refused to
   * list, a locked ledger, a root that exists and produced nothing.
   *
   * Held separately from `cachedFailedProviders` only because the two are
   * discovered differently; every consumer treats them identically. A partial
   * read leaves days short of rows they should have had, which is the same
   * "absence is not a deletion" problem one granularity finer.
   */
  let cachedIncompleteProviders: string[] = [];
  /**
   * Providers whose last scan was partial and whose numbers on screen are
   * therefore carried forward from an earlier, complete round.
   *
   * Separate from `cachedIncompleteProviders` because that set is "could not be
   * read this round" while this one is "and so what you are reading is older
   * than the rest of the page" — the part a user has to be told about.
   */
  let cachedIncompleteScanProviders: string[] = [];
  const cachedCostTimestampIso = diskCachedSnapshot?.costsLastPolledAt
    ?? (cachedCosts.length > 0 || cachedAdeCosts.length > 0 ? diskCachedSnapshot?.lastPolledAt : null);
  const cachedCostTimestampMs = cachedCostTimestampIso ? Date.parse(cachedCostTimestampIso) : Number.NaN;
  let costCacheTimestamp = Number.isFinite(cachedCostTimestampMs) ? cachedCostTimestampMs : 0;
  let costRefreshFailureCount = 0;
  let costRefreshNextRetryAtMs = 0;
  let cachedDaily7d: Partial<Record<UsageProvider, number[]>> = diskCachedSnapshot?.dailyUsage7d ?? {};
  // Track the last poll that returned real windows per provider so carried-forward
  // (stale) data can still report when it was genuinely fresh.
  const providerLastSuccess: Partial<Record<UsageProvider, string>> = {};
  for (const provider of LIVE_QUOTA_PROVIDERS) {
    const cachedStatus = diskCachedSnapshot?.providerStatus?.[provider];
    if (cachedStatus?.lastSuccessAt) {
      providerLastSuccess[provider] = cachedStatus.lastSuccessAt;
    } else if (diskCachedSnapshot && diskCachedSnapshot.windows.some((w) => w.provider === provider)) {
      providerLastSuccess[provider] = diskCachedSnapshot.lastPolledAt;
    }
  }
  const githubStatsCache = new Map<string, { fetchedAtMs: number; stats: GitHubActivityStats }>();
  const githubStatsInFlight = new Map<string, Promise<GitHubActivityStats>>();
  const statsRefreshInFlight = new Map<string, Promise<void>>();
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * A poll round finished, so an empty panel now means "nothing to show", not
   * "not read yet". A snapshot loaded from disk counts: its readings are a
   * completed poll's, and a demand read must not start one at launch.
   */
  let hasCompletedPoll = lastSnapshot.windows.length > 0;
  let pollingEnabled = false;
  let inFlightPoll: Promise<UsageSnapshot> | null = null;
  let inFlightPollReason: UsageRefreshReason | null = null;
  let inFlightHistoryRefresh: Promise<UsageSnapshot> | null = null;
  let demandLeaseUntilMs = 0;
  let lastDemandAtMs = Date.now();
  const providerFailureCount: Partial<Record<UsageProvider, number>> = {};
  const providerNextRetryAtMs: Partial<Record<UsageProvider, number>> = {};
  const providerInstanceStore = dependencies?.providerInstanceStore ?? getMachineProviderInstanceStore();
  const readQuotaInstances = dependencies?.listProviderInstances ?? listQuotaInstances;
  const runClaudeUsagePoll = dependencies?.pollClaudeUsage
    ?? ((context) => pollClaudeUsage(logger, context, readQuotaInstances("claude")));
  const runCodexUsagePoll = dependencies?.pollCodexUsage
    ?? ((context) => pollCodexUsage(logger, context, readQuotaInstances("codex")));
  // Vitest imports this module. The extra pollers read the developer machine's
  // Cursor session and would call the network from unrelated quota tests.
  // Production has no VITEST, so the real pollers run there. An injected poller
  // still runs under test.
  const extraPollsDisabled = () => process.env.VITEST === "true" && process.env.ADE_USAGE_EXTRA_PROVIDERS !== "1";
  const defaultExtraPoll = (
    poll: (context: UsageProviderPollContext) => Promise<UsageProviderPollResult>,
  ): ((context?: UsageProviderPollContext) => Promise<UsageProviderPollResult>) => (context) => {
    if (extraPollsDisabled()) {
      return Promise.resolve({ disposition: "not_signed_in", windows: [], errors: [] });
    }
    return poll(context ?? { reason: "automatic" });
  };
  const runCursorUsagePoll = dependencies?.pollCursorUsage ?? defaultExtraPoll(pollCursorQuota);
  const runCopilotUsagePoll = dependencies?.pollCopilotUsage ?? defaultExtraPoll(pollCopilotQuota);
  const runGrokUsagePoll = dependencies?.pollGrokUsage ?? defaultExtraPoll(pollGrokQuota);
  const runOpenCodeUsagePoll = dependencies?.pollOpenCodeUsage ?? defaultExtraPoll(pollOpenCodeQuota);
  const runKimiUsagePoll = dependencies?.pollKimiUsage ?? defaultExtraPoll(pollKimiQuota);
  // Muse's reading is pushed by its chat runtime (MSP `usage/read` and
  // `usage/changed`); the poll only publishes the latest one, no I/O.
  const runMuseUsagePoll = dependencies?.pollMuseUsage ?? (() => museQuota.poll());
  // Antigravity's reading is agy's own `/usage`, read only while a usage
  // surface is on screen or on a Refresh, cached 5 min (antigravityLiveQuota.ts).
  const antigravityQuota = createAntigravityQuotaReader();
  const runAntigravityUsagePoll = defaultExtraPoll(antigravityQuota.poll);
  const providerStrategies: UsageProviderStrategy[] = [
    { provider: "claude", poll: (context) => runClaudeUsagePoll(context) },
    { provider: "codex", poll: (context) => runCodexUsagePoll(context) },
    { provider: "cursor", poll: (context) => runCursorUsagePoll(context) },
    { provider: "copilot", poll: (context) => runCopilotUsagePoll(context) },
    { provider: "grok", poll: (context) => runGrokUsagePoll(context) },
    { provider: "opencode", poll: (context) => runOpenCodeUsagePoll(context) },
    { provider: "kimi", poll: (context) => runKimiUsagePoll(context) },
    { provider: "muse", poll: (context) => runMuseUsagePoll(context) },
    { provider: "antigravity", poll: (context) => runAntigravityUsagePoll(context) },
  ];
  /**
   * A caller that injects any ledger scanner is a harness isolating the
   * service from this machine's history: the scan runs in process instead of
   * in the worker, and every scanner the harness left out reads nothing.
   */
  const hasInjectedLedgerScanners = usageLedgerScanners.some((scanner) => Boolean(dependencies?.[scanner.dependency]));
  const emptyLedgerScan = async (): Promise<TokenEntry[]> => [];
  /**
   * Adds the Cursor rows `getUsage` billed to the Cursor scan, one per message
   * id. Constructor `db` is only the in-process default scope. The brain
   * builds the tracker with no database and attaches each project's db
   * afterward, so the billed rows live on those scopes, not on the
   * closed-over constructor handle.
   */
  const withCursorBilledUsage = (scan: () => Promise<TokenEntry[]>) => async (): Promise<TokenEntry[]> => {
    const scanned = await scan();
    const billedById = new Map<string, TokenEntry>();
    for (const scope of allScopes()) {
      if (!scope.db) continue;
      for (const entry of listCursorBilledUsage(scope.db)) {
        billedById.set(entry.messageId, entry);
      }
    }
    if (billedById.size === 0) return scanned;
    const seen = new Set(scanned.map((entry) => entry.messageId));
    return [
      ...scanned,
      ...[...billedById.values()].filter((entry) => !seen.has(entry.messageId)),
    ];
  };
  const inProcessLedgerScanners = usageLedgerScanners.map((scanner) => {
    const scan = dependencies?.[scanner.dependency] ?? emptyLedgerScan;
    return { provider: scanner.provider, scan: scanner.provider === "cursor" ? withCursorBilledUsage(scan) : scan };
  });
  const scanGitHubStatsForRange = dependencies?.scanGitHubStats
    ?? ((range: ResolvedAdeUsageRange, root?: string | null) => scanGithubActivityStats(root ?? null, range));
  const collectDatabaseStatsForRange = dependencies?.collectDatabaseStats
    ?? ((range: ResolvedAdeUsageRange, scopeDb?: AdeDb | null) =>
      collectAdeDatabaseUsageStats(scopeDb ?? null, range, logger));
  const ledgerAbortController = new AbortController();
  let disposed = false;

  // ── Project scopes ─────────────────────────────────────────────
  type AttachedScope = {
    key: string;
    projectRoot: string | null;
    db: AdeDb | null;
    logger: Logger;
    captureAnalytics?: (input: ProductAnalyticsCapture) => void;
    onUpdate?: (snapshot: UsageSnapshot) => void;
    rollupStore: AccountUsageRollupStore;
  };

  const makeScope = (input: UsageTrackingProjectScopeInput): AttachedScope => {
    const scopeLogger = input.logger ?? logger;
    const scopeDb = input.db ?? null;
    return {
      key: input.key,
      projectRoot: input.projectRoot ?? null,
      db: scopeDb,
      logger: scopeLogger,
      captureAnalytics: input.captureAnalytics,
      onUpdate: input.onUpdate,
      rollupStore: dependencies?.accountRollupStore
        ?? createAccountUsageRollupStore({ db: scopeDb, logger: scopeLogger }),
    };
  };

  /**
   * The scope this instance was constructed with. Always present, so a host
   * that never attaches a scope (the desktop in-process context, every test)
   * behaves exactly as it did when the service was one-per-project.
   */
  const defaultScope = makeScope({
    key: "__default__",
    projectRoot: projectRoot ?? null,
    db: db ?? null,
    logger,
    captureAnalytics: dependencies?.captureAnalytics,
    onUpdate,
  });
  const attachedScopes = new Map<string, AttachedScope>();
  const allScopes = (): AttachedScope[] => [defaultScope, ...attachedScopes.values()];
  const scopeProjectRoots = (): string[] => {
    const seen = new Set<string>();
    const roots: string[] = [];
    for (const scope of allScopes()) {
      const root = scope.projectRoot?.trim();
      if (!root) continue;
      const key = scopeRootKey(root);
      if (seen.has(key)) continue;
      seen.add(key);
      roots.push(root);
    }
    return roots;
  };

  // ── Account scope ──────────────────────────────────────────────
  /**
   * Rollups are replicated per project database, so a machine-level poller has
   * to write through to every attached scope rather than pick one. Reads merge
   * the scopes and keep the freshest row per machine: two project databases on
   * one computer are two replicas of the same account fact, not two facts.
   */
  const accountRollupStore: AccountUsageRollupStore = {
    publish: (rollup, options) => {
      let changed = false;
      for (const scope of allScopes()) {
        if (scope.rollupStore.publish(rollup, options)) changed = true;
      }
      return changed;
    },
    readAll: () => {
      const byMachine = new Map<string, AdeUsageRollup>();
      for (const scope of allScopes()) {
        for (const rollup of scope.rollupStore.readAll()) {
          const existing = byMachine.get(rollup.machineKey);
          if (existing && Date.parse(existing.capturedAt) >= Date.parse(rollup.capturedAt)) continue;
          byMachine.set(rollup.machineKey, rollup);
        }
      }
      return [...byMachine.values()];
    },
    prune: (oldestDayKey) => {
      for (const scope of allScopes()) scope.rollupStore.prune(oldestDayKey);
    },
  };
  const readLocalMachineIdentity = dependencies?.localMachineIdentity
    ?? defaultLocalMachineIdentity;
  const readTranscriptRoots = dependencies?.transcriptRoots
    ?? (() => defaultTranscriptRoots(cachedCosts, readQuotaInstances));
  const transcriptHome = dependencies?.transcriptHome ?? os.homedir();
  let fetchAccountRollups: AccountRollupFetcher | null = null;
  /** The one fan-out that may be running. The work is range-independent. */
  let accountLiveRefreshInFlight: Promise<void> | null = null;
  /** When the last fan-out started. See `ACCOUNT_LIVE_REFRESH_MIN_INTERVAL_MS`. */
  let accountLiveRefreshStartedAtMs = 0;
  /**
   * Machines the last live refresh could not reach, keyed by machine key.
   *
   * A machine that answers neither live nor from the durable store must still
   * appear on the page. Dropping it silently would read as a genuine fall in
   * usage — the account total would simply be smaller, with nothing to say why.
   */
  const accountRollupFailures = new Map<
    string,
    { label: string; platform: string | null; message: string; atMs: number }
  >();

  /**
   * The other machines' live quota (see `peerLiveQuota.ts`). `lastSnapshot`
   * itself stays this machine's own reading — polls carry it forward, the disk
   * cache stores it, and peers pool it — so a peer's reading is never echoed
   * back as this machine's. Only the views below mix them.
   */
  const peerQuota = createPeerLiveQuota({
    logger,
    localMachineKey: () => readLocalMachineIdentity()?.machineKey ?? null,
    timeoutMs: ACCOUNT_LIVE_REFRESH_TIMEOUT_MS,
    // A peer's fresher reading changes what this machine shows for a login and
    // where smart balance sends the next chat.
    onChanged: () => publishSnapshot(lastSnapshot),
  });

  /** This machine's logins, each with its freshest reading anywhere. What decisions read. */
  function quotaForPicking(snapshot: UsageSnapshot): UsageSnapshot {
    return peerQuota.views(snapshot).forPicking;
  }

  /** That, plus logins only another machine holds. What every screen shows. */
  function quotaForDisplay(snapshot: UsageSnapshot): UsageSnapshot {
    return peerQuota.views(snapshot).forDisplay;
  }

  /**
   * The transcript-source marker, resolved once per ledger scan.
   *
   * `buildTranscriptSource` reads — and on a fresh machine creates — a dot file
   * in the transcript home. `buildLocalRollup` runs on *every* account-scoped
   * read, so without this the marker was stat'd and read on every render of the
   * Usage page. It only ever changes when the roots change, which only happens
   * when a scan runs, so `pollCosts` clears it just before it republishes. The
   * marker's create-once semantics are untouched: this caches the answer, not
   * the decision to write.
   */
  let cachedTranscriptSource: AdeUsageTranscriptSource | null = null;

  function resolveTranscriptSource(): AdeUsageTranscriptSource {
    if (cachedTranscriptSource) return cachedTranscriptSource;
    cachedTranscriptSource = buildTranscriptSource({
      roots: readTranscriptRoots(),
      home: transcriptHome,
      ...(dependencies?.transcriptSourceFs ? { io: dependencies.transcriptSourceFs } : {}),
    });
    return cachedTranscriptSource;
  }

  /**
   * The store's retention edge as a day key: rows on or after it are kept.
   *
   * One definition, used by `prune` (`day < oldestDay` is deleted) and by
   * `buildRollupRows` (`date < oldestDay` is never built). They must agree, or
   * every publish re-inserts exactly what the preceding prune removed.
   */
  function rollupOldestDay(nowMs: number): string | null {
    const oldest = localDayOffset(nowMs, -ROLLUP_RETAINED_DAYS);
    return oldest ? localDayKey(oldest) || null : null;
  }

  /**
   * This machine's rollup: aggregates only, derived from the last ledger scan,
   * bounded at the retention edge.
   *
   * Bounded here rather than at the publish site because the same rollup is
   * also what `getUsageRollup` hands a peer — an unbounded payload would simply
   * move the delete/re-insert churn onto the machine that fetched it.
   *
   * Null while this machine's account identity cannot be resolved: a rollup
   * needs the key every peer files this machine under, and any other key is a
   * phantom computer. See `defaultLocalMachineIdentity`.
   */
  /**
   * This machine's chats, shells, commits and PRs per day, per project
   * database, as last read. Refreshed by `refreshLocalActivity` on the ledger
   * scan's publish; null until the first read in this process.
   */
  let cachedLocalActivity: AdeUsageRollupActivity | null = null;

  /**
   * Re-read the activity of every attached project database.
   *
   * Rides the scan's publish (and runs once lazily before the first one), so
   * it adds no cadence of its own: three plain scans per attached database
   * per ledger scan. Databases not attached right now keep their last counts
   * (`mergeOwnActivity`), from this process's cache or, after a restart, from
   * this machine's own stored meta row.
   */
  function refreshLocalActivity(nowMs: number, machineKey: string): AdeUsageRollupActivity {
    const oldestDay = rollupOldestDay(nowMs);
    let previous = cachedLocalActivity;
    if (!previous) {
      previous = accountRollupStore.readAll().find((stored) => stored.machineKey === machineKey)?.activity ?? null;
    }
    const fresh: AdeUsageActivityDatabase[] = [];
    for (const scope of allScopes()) {
      try {
        const counted = collectDatabaseActivityDays(scope.db, oldestDay);
        if (!counted) continue;
        const folder = scopeRootKey(scope.projectRoot) || scope.key;
        fresh.push({
          id: counted.id,
          scope: createHash("sha256").update(folder).digest("hex").slice(0, 16),
          days: counted.days,
        });
      } catch (error) {
        logger.warn("usage.account.activity_read_failed", { error: getErrorMessage(error) });
      }
    }
    cachedLocalActivity = mergeOwnActivity(previous, fresh, oldestDay);
    return cachedLocalActivity;
  }

  function buildLocalRollup(nowMs: number): AdeUsageRollup | null {
    const identity = readLocalMachineIdentity();
    if (!identity) return null;
    const rows = buildRollupRows(cachedCosts, { oldestDay: rollupOldestDay(nowMs) });
    const activity = cachedLocalActivity ?? refreshLocalActivity(nowMs, identity.machineKey);
    return {
      version: 1,
      machineKey: identity.machineKey,
      label: identity.label,
      platform: identity.platform,
      capturedAt: new Date(costCacheTimestamp || nowMs).toISOString(),
      source: resolveTranscriptSource(),
      rows,
      // The live side channel a peer pools for its cross-machine limits view.
      // Bounded here too, so an unbounded snapshot cannot ride the wire.
      windows: lastSnapshot.windows.slice(0, MAX_LIVE_QUOTA_WINDOWS),
      accounts: (lastSnapshot.accounts ?? []).slice(0, MAX_LIVE_QUOTA_ACCOUNTS),
      activity,
    };
  }

  function publishLocalRollup(nowMs: number): void {
    try {
      const machineKey = readLocalMachineIdentity()?.machineKey;
      if (machineKey) refreshLocalActivity(nowMs, machineKey);
      const rollup = buildLocalRollup(nowMs);
      // No identity, no publish. A hostname-keyed rollup replicates to every
      // machine on the account as a second computer that never reconciles with
      // this one, and nothing ever deletes it.
      if (!rollup) {
        logger.warn("usage.account.publish_skipped_no_identity");
        return;
      }
      const oldestDay = rollupOldestDay(nowMs);
      if (oldestDay) accountRollupStore.prune(oldestDay);
      // Incomplete counts as failed here for the same reason a thrown scan
      // does: the rows that provider did not produce this round are missing
      // because they were unreadable, not because the days went away, and
      // reconciling on that silence deletes replicated history.
      accountRollupStore.publish(rollup, {
        skipReconcileProviders: [...new Set([...cachedFailedProviders, ...cachedIncompleteProviders])],
      });
    } catch (error) {
      // A rollup that cannot be published costs other machines this machine's
      // history until the next scan. It must never fail the scan itself.
      logger.warn("usage.account.publish_failed", { error: getErrorMessage(error) });
    }
  }

  function setAccountRollupFetcher(fetcher: AccountRollupFetcher | null): void {
    fetchAccountRollups = fetcher;
  }

  /** How a reset banked on another machine is spent there; null until the brain installs it. */
  let spendPeerResetCredit: AccountResetCreditSpender | null = null;
  function setAccountResetCreditSpender(spender: AccountResetCreditSpender | null): void {
    spendPeerResetCredit = spender;
  }

  /**
   * Store what a fan-out over the account's machines returned.
   *
   * Split out from `refreshAccountRollupsInBackground` because the fan-out and
   * the storing of its result do not have to happen in the same process: the
   * brain owns the rollup store and the poller, while the peer transport lives
   * in the desktop app, which pushes results here.
   */
  function applyAccountRollups(
    result: AccountRollupFetchResult,
    startedAtMs: number = Date.now(),
  ): void {
    // Crosses a process boundary (the desktop app pushes its fan-out result to
    // the brain over the local socket), so the shape is checked here rather
    // than trusted from the call site. One stale peer must not wipe the rest
    // of the account: keep typed entries and drop only the malformed ones.
    const payload: unknown = result;
    if (!isRecord(payload) || !Array.isArray(payload.rollups) || !Array.isArray(payload.failures)) {
      logger.warn("usage.account.apply_rollups_rejected");
      return;
    }
    const rollups = payload.rollups.filter(isAccountRollup);
    const failures = payload.failures.filter(isAccountRollupFailure);
    if (rollups.length !== payload.rollups.length || failures.length !== payload.failures.length) {
      logger.warn("usage.account.apply_rollups_partially_rejected", {
        droppedRollups: payload.rollups.length - rollups.length,
        droppedFailures: payload.failures.length - failures.length,
      });
    }
    // `publish` returns true only when it really wrote something. Counting
    // "did not throw" instead would emit an update for every refresh,
    // including one that stored byte-identical history — and that update is
    // what makes the next read, which starts the next refresh.
    let published = 0;
    // A peer on an older build still sends its whole decade of history. It
    // must be cut to the same retention edge before it is stored, or this
    // machine's own `prune` deletes those rows and the next fetch puts them
    // straight back — the CRR delete/insert churn, arriving over the wire.
    const oldestDay = rollupOldestDay(startedAtMs);
    let liveQuotaChanged = false;
    for (const rollup of rollups) {
      try {
        // Unknown identity cannot match anything, and nothing was published
        // under this machine's name either, so there is no self-row to skip.
        if (rollup.machineKey === readLocalMachineIdentity()?.machineKey) continue;
        // Every machine that answered replaces what it said last time, empty
        // included: a machine that signed its only login out must stop
        // showing it here.
        const live = {
          machineKey: rollup.machineKey,
          label: rollup.label,
          windows: Array.isArray(rollup.windows) ? rollup.windows : [],
          accounts: Array.isArray(rollup.accounts) ? rollup.accounts : [],
        };
        if (peerQuota.set(live, startedAtMs)) liveQuotaChanged = true;
        // The live side channel is never stored: it changes every poll, and a
        // stored copy would churn the CRR clock. Strip it before publish.
        const { windows: _windows, accounts: _accounts, ...storedRollup } = rollup;
        const bounded = oldestDay
          ? { ...storedRollup, rows: storedRollup.rows.filter((row) => row.date >= oldestDay) }
          : storedRollup;
        // Fetched from that machine, not scanned here: this side cannot know
        // which of the peer's providers failed, so it must not delete one
        // that simply did not appear. See `publish`'s `ownerAuthoritative`.
        if (accountRollupStore.publish(bounded, { ownerAuthoritative: false })) published += 1;
      } catch (error) {
        logger.warn("usage.account.apply_rollup_failed", { error: getErrorMessage(error) });
      }
    }
    // Per machine, not wholesale: a machine that answered drops its old error
    // and a machine that failed records its new one; a machine this round did
    // not ask keeps what it had. Two fan-outs feed this (the desktop window's
    // and the brain's own) and they do not reach the same machines, so
    // replacing the whole list made each one erase the other's errors and
    // republish every round.
    //
    // "Changed" is a real comparison against the previous round, not "there
    // were failures". A peer that is permanently unreachable reports the
    // same failure every time, and reading that as a change would keep the
    // page emitting updates forever over news it already showed.
    const previousFailures = new Map(accountRollupFailures);
    for (const rollup of rollups) accountRollupFailures.delete(rollup.machineKey);
    // A failure no fan-out has repeated in a while is about a machine nobody
    // asks any more (offline, unpaired, gone): it expires instead of staying
    // on the page for the rest of the process.
    for (const [machineKey, failure] of accountRollupFailures) {
      if (startedAtMs - failure.atMs > ACCOUNT_ROLLUP_FAILURE_TTL_MS) accountRollupFailures.delete(machineKey);
    }
    const failureKeys = new Set(failures.map((failure) => failure.machineKey));
    for (const failure of failures) {
      accountRollupFailures.set(failure.machineKey, {
        label: failure.label,
        platform: failure.platform,
        message: failure.message,
        atMs: startedAtMs,
      });
    }
    for (const raw of payload.rollups) {
      if (isAccountRollup(raw) || !isRecord(raw) || typeof raw.machineKey !== "string") continue;
      if (failureKeys.has(raw.machineKey)) continue;
      failureKeys.add(raw.machineKey);
      accountRollupFailures.set(raw.machineKey, {
        label: typeof raw.label === "string" ? raw.label : raw.machineKey,
        platform: typeof raw.platform === "string" ? raw.platform : null,
        message: "malformed rollup",
        atMs: startedAtMs,
      });
    }
    let failuresChanged = previousFailures.size !== accountRollupFailures.size;
    if (!failuresChanged) {
      for (const [machineKey, failure] of accountRollupFailures) {
        const before = previousFailures.get(machineKey);
        if (before
          && before.label === failure.label
          && before.platform === failure.platform
          && before.message === failure.message) continue;
        failuresChanged = true;
        break;
      }
    }
    // Content is unchanged; the rollup store behind it is not. Republish
    // through the same path so the snapshot carries a new revision — an
    // emit that reuses the current revision is dropped by ordering.
    // A peer's fresher reading changes what this machine shows for that login
    // and where smart balance sends the next chat, even when no history moved.
    if (published > 0 || failuresChanged || liveQuotaChanged) publishSnapshot(lastSnapshot);
  }

  /**
   * Refresh reachable machines in the background and republish what they say.
   *
   * Deliberately not awaited by `getAdeUsageStats`: a sleeping laptop must cost
   * the page nothing. The stored rollups render immediately, this lands later,
   * and `emitUpdate` nudges the UI to re-read.
   */
  function refreshAccountRollupsInBackground({ force = false }: { force?: boolean } = {}): void {
    // The in-flight collapse holds even for a forced refresh: pressing Refresh
    // twice must not put two fan-outs on the network, and the one already
    // running will report what the second would have.
    if (!fetchAccountRollups || accountLiveRefreshInFlight) return;
    const startedAtMs = Date.now();
    // The in-flight handle is cleared in `finally`, before the update this
    // refresh emits has made it back through the renderer. The floor is what
    // actually stops the read → refresh → emit → read loop — and `force` is the
    // user standing outside that loop, asking for a pull.
    if (!force && startedAtMs - accountLiveRefreshStartedAtMs < ACCOUNT_LIVE_REFRESH_MIN_INTERVAL_MS) return;
    accountLiveRefreshStartedAtMs = startedAtMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ACCOUNT_LIVE_REFRESH_TIMEOUT_MS);
    timer.unref?.();
    const task = fetchAccountRollups({ timeoutMs: ACCOUNT_LIVE_REFRESH_TIMEOUT_MS, signal: controller.signal })
      .then((result) => {
        applyAccountRollups(result, startedAtMs);
      })
      .catch((error) => {
        logger.warn("usage.account.live_refresh_failed", { error: getErrorMessage(error) });
      })
      .finally(() => {
        clearTimeout(timer);
        accountLiveRefreshInFlight = null;
      });
    accountLiveRefreshInFlight = task;
  }

  /**
   * Turn stored rollups into merge inputs.
   *
   * The local machine always contributes from the live in-memory scan rather
   * than from its own stored row, so the page is never a republish behind
   * itself.
   *
   * A machine that the last live refresh could not reach and that has never
   * published contributes a null rollup, which the merge renders as a listed
   * "failed" machine. That is the point: the totals are honestly short by one
   * computer, and the page says which one.
   */
  function collectAccountContributions(nowMs: number): AccountUsageContribution[] {
    const identity = readLocalMachineIdentity();
    // Display-only key for the window where the account identity cannot be
    // read. It is never published and never stored — it exists so this page can
    // say "this computer isn't reporting" instead of quietly dropping a machine
    // out of the totals. Publishing under it is what makes a phantom computer.
    const localKey = identity?.machineKey ?? `unidentified:${os.hostname()}`;
    const contributions: AccountUsageContribution[] = [{
      machineKey: localKey,
      label: identity?.label ?? localMachineLabel(),
      platform: identity?.platform ?? process.platform,
      isLocal: true,
      origin: "live",
      // Same readiness gate `getUsageRollup` applies. Before the first ledger
      // scan the cost cache is empty, and an unguarded rollup would list this
      // machine as `live` with zero tokens — an authoritative "I contributed
      // nothing" that is indistinguishable from a machine that really has no
      // usage. A null rollup lists it honestly as not yet reporting.
      rollup: costCacheTimestamp === 0 ? null : buildLocalRollup(nowMs),
      ...(identity ? {} : { message: "couldn't identify this computer" }),
      liveWindows: lastSnapshot.windows,
      liveAccounts: lastSnapshot.accounts ?? [],
    }];
    const seen = new Set<string>([localKey]);
    for (const rollup of accountRollupStore.readAll()) {
      if (rollup.machineKey === localKey) continue;
      seen.add(rollup.machineKey);
      const live = peerQuota.get(rollup.machineKey);
      contributions.push({
        machineKey: rollup.machineKey,
        label: rollup.label,
        platform: rollup.platform,
        isLocal: false,
        origin: "rollup",
        rollup,
        ...(live ? { liveWindows: live.windows, liveAccounts: live.accounts } : {}),
      });
    }
    for (const [machineKey, failure] of accountRollupFailures) {
      // A machine with a stored rollup is reported from that rollup, flagged
      // stale if it is old — an unreachable machine we still have numbers for
      // is not a hole in the totals.
      if (seen.has(machineKey)) continue;
      contributions.push({
        machineKey,
        label: failure.label,
        platform: failure.platform,
        isLocal: false,
        origin: "live",
        rollup: null,
        message: failure.message,
      });
    }
    return contributions;
  }

  function emptySnapshot(): UsageSnapshot {
    return {
      windows: [],
      pacing: emptyPacing(),
      pacingByProvider: {},
      providerStatus: {},
      costs: [],
      adeCosts: [],
      extraUsage: [],
      lastPolledAt: nowIso(),
      errors: [],
    };
  }

  function emitUpdate(snapshot: UsageSnapshot): void {
    if (disposed) return;
    const view = quotaForDisplay(snapshot);
    // Constructor `onUpdate` lives on `defaultScope`. Attached project scopes
    // add their own. One loop, so a host cannot observe a snapshot the others
    // did not receive.
    for (const scope of allScopes()) {
      try {
        scope.onUpdate?.(view);
      } catch {
        // Never crash on callback error
      }
    }
  }

  const autoStartScheduler = createWindowAutoStartScheduler({
    logger,
    listInstances: (provider) => providerInstanceStore.list(provider),
    getProviderSettings: (provider) => providerInstanceStore.getProviderSettings(provider),
    requestQuotaRefresh: () => forceRefresh({ allowInteractiveAuth: false }),
  });

  /**
   * The one way a new snapshot becomes visible: stamp it, store it, emit it,
   * and hand the *same* object back to whoever asked. A return path that built
   * a fresher snapshot without emitting it gave one window a value no other
   * window could ever receive, which is exactly how two windows drifted.
   */
  /**
   * The last new-chat balance decision that could not balance, per provider.
   * Cleared by the next decision that picks an account on the numbers.
   */
  const balancePickIssues = new Map<ProviderInstanceProvider, AccountBalanceIssue>();

  /**
   * Burn learned from consecutive quota readings: the provider's own percentage
   * moved by this much per hour in this window instance. It is the only load
   * signal that sees every client on the login (the CLI, another machine, the
   * phone), not only the chats this process happens to know about.
   */
  type BurnReading = {
    percentUsed: number;
    resetsAt: string;
    rate?: number;
    /** Last time the percentage actually moved; the rate's own anchor. */
    rateAtMs: number;
  };
  const burnReadings = new Map<string, BurnReading>();
  /**
   * Chats this process just assigned, before the next poll can show their burn.
   * Without this, ten chats created in one minute all see the same idle
   * snapshot and all choose the same account.
   */
  const pendingAssignments = new Map<string, Array<{ atMs: number; weight: number }>>();
  let chatLoadCache: { atMs: number; byInstanceId: ReadonlyMap<string, ProviderAccountChatLoad> } | null = null;

  function providerTitle(provider: ProviderInstanceProvider): string {
    return provider === "claude" ? "Claude" : "Codex";
  }

  function sameBurnWindow(a: { resetsAt: string }, b: { resetsAt: string }): boolean {
    const left = Date.parse(a.resetsAt);
    const right = Date.parse(b.resetsAt);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return a.resetsAt === b.resetsAt;
    return Math.abs(left - right) <= 5 * 60_000;
  }

  function burnKey(
    provider: string,
    accountId: string,
    windowType: "weekly" | "five_hour",
  ): string {
    return `${provider}|${accountId}|${windowType}`;
  }

  /**
   * Learn a burn rate from the snapshot the poller just produced. Only a
   * changed percentage teaches anything: a stale or failed poll repeats the
   * old reading and must not be read as "nothing burned".
   */
  function observeBurnReadings(snapshot: UsageSnapshot): void {
    const atMs = Date.parse(snapshot.lastPolledAt);
    if (!Number.isFinite(atMs)) return;
    for (const window of snapshot.windows) {
      if (!window.accountId) continue;
      if (window.windowType !== "weekly" && window.windowType !== "five_hour") continue;
      const key = burnKey(window.provider, window.accountId, window.windowType);
      const previous = burnReadings.get(key);
      if (!previous || !sameBurnWindow(previous, window) || window.percentUsed < previous.percentUsed) {
        burnReadings.set(key, {
          percentUsed: window.percentUsed,
          resetsAt: window.resetsAt,
          rateAtMs: atMs,
        });
        continue;
      }
      const delta = window.percentUsed - previous.percentUsed;
      if (delta <= 0) continue;
      // Divide by the time since the percentage last moved, not the last poll:
      // whole-point readings often sit still for several polls, and dividing by
      // one poll interval would overstate the rate many times over.
      const elapsedMs = atMs - previous.rateAtMs;
      if (elapsedMs < MIN_BURN_SAMPLE_MS) continue;
      const sample = Math.min(MAX_BURN_POINTS_PER_HOUR, delta / (elapsedMs / 3_600_000));
      const rate = previous.rate == null ? sample : previous.rate * 0.4 + sample * 0.6;
      burnReadings.set(key, {
        percentUsed: window.percentUsed,
        resetsAt: window.resetsAt,
        rate: Math.min(MAX_BURN_POINTS_PER_HOUR, Math.max(0, rate)),
        rateAtMs: atMs,
      });
    }
  }

  /** A rate decays when the window stops moving; idleness is not a guess. */
  function measuredBurn(
    provider: ProviderInstanceProvider,
    accountId: string,
    windowType: "weekly" | "five_hour",
    nowMs: number,
  ): number | undefined {
    const reading = burnReadings.get(burnKey(provider, accountId, windowType));
    if (!reading?.rate) return undefined;
    if (Date.parse(reading.resetsAt) <= nowMs) return undefined;
    const halfLife = windowType === "five_hour" ? FIVE_HOUR_BURN_HALF_LIFE_MS : WEEKLY_BURN_HALF_LIFE_MS;
    const ageMs = Math.max(0, nowMs - reading.rateAtMs);
    return reading.rate * 0.5 ** (ageMs / halfLife);
  }

  function pendingBurn(instanceId: string, nowMs: number): { weekly: number; fiveHour: number } {
    const assignments = pendingAssignments.get(instanceId);
    if (!assignments?.length) return { weekly: 0, fiveHour: 0 };
    let weekly = 0;
    let fiveHour = 0;
    for (const assignment of assignments) {
      const ageMs = Math.max(0, nowMs - assignment.atMs);
      if (ageMs > PENDING_ASSIGNMENT_TTL_MS) continue;
      const decay = 0.5 ** (ageMs / PENDING_ASSIGNMENT_HALF_LIFE_MS);
      const weight = Math.max(0, assignment.weight);
      weekly += PRIOR_WEEKLY_BURN_PER_RUNNING_CHAT * weight * decay;
      fiveHour += PRIOR_FIVE_HOUR_BURN_PER_RUNNING_CHAT * weight * decay;
    }
    return { weekly, fiveHour };
  }

  /** Remember a chat this process just placed, so the next one sees it. */
  function recordBalanceAssignment(instanceId: string, modelWeight: number): void {
    const nowMs = Date.now();
    const assignments = (pendingAssignments.get(instanceId) ?? [])
      .filter((assignment) => nowMs - assignment.atMs <= PENDING_ASSIGNMENT_TTL_MS);
    assignments.push({ atMs: nowMs, weight: Math.max(0, modelWeight) });
    pendingAssignments.set(instanceId, assignments);
  }

  function readChatLoad(): ReadonlyMap<string, ProviderAccountChatLoad> {
    const nowMs = Date.now();
    if (chatLoadCache && nowMs - chatLoadCache.atMs < CHAT_LOAD_CACHE_MS) {
      return chatLoadCache.byInstanceId;
    }
    let byInstanceId: ReadonlyMap<string, ProviderAccountChatLoad> = new Map();
    try {
      byInstanceId = dependencies?.listProviderAccountChatLoad?.() ?? new Map();
    } catch (error) {
      logger.warn("usage.account_chat_load_failed", { error: getErrorMessage(error) });
    }
    chatLoadCache = { atMs: nowMs, byInstanceId };
    return byInstanceId;
  }

  /**
   * The load map the picker scores against: a pending assignment covers the
   * gap before the next poll, and chat state supplies the reservations for
   * chats that are open but not burning. The picker takes the larger of the
   * measured rate and the pending commitment.
   */
  function balanceLoad(
    provider: ProviderInstanceProvider,
    instances: readonly ProviderInstance[],
    snapshot: UsageSnapshot,
    nowMs: number,
  ): Map<string, AccountBalanceLoad> {
    const chatLoad = readChatLoad();
    const out = new Map<string, AccountBalanceLoad>();
    for (const instance of instances) {
      if (instance.provider !== provider) continue;
      const accountId = usageAccountIdForInstance({
        provider,
        instanceId: instance.id,
        accounts: snapshot.accounts,
      });
      const measuredWeekly = measuredBurn(provider, accountId, "weekly", nowMs);
      const measuredFiveHour = measuredBurn(provider, accountId, "five_hour", nowMs);
      const pending = pendingBurn(instance.id, nowMs);
      const chat = chatLoad.get(`${provider}:${instance.id}`);
      out.set(instance.id, {
        ...(measuredWeekly != null ? { weeklyRate: measuredWeekly } : {}),
        ...(measuredFiveHour != null ? { fiveHourRate: measuredFiveHour } : {}),
        ...(pending.weekly > 0 ? { pendingWeeklyRate: pending.weekly } : {}),
        ...(pending.fiveHour > 0 ? { pendingFiveHourRate: pending.fiveHour } : {}),
        ...(chat ? { runningWeight: chat.runningWeight, idle: chat.idle } : {}),
      });
    }
    return out;
  }

  /**
   * What stops smart balance right now, for every provider that has it on.
   * Recomputed on each publish from the accounts in the snapshot, so a
   * signed-out login shows while it lasts and goes away with the next poll
   * after the user signs in again.
   */
  function computeBalanceIssues(snapshot: UsageSnapshot): AccountBalanceIssue[] {
    const issues: AccountBalanceIssue[] = [];
    for (const provider of PROVIDER_INSTANCE_PROVIDERS) {
      try {
        const smartBalance = providerInstanceStore.getProviderSettings(provider).smartBalance;
        // Accounts the user added, signed in or with a broken login: a broken
        // one must always surface as signed out on this computer (even when
        // another computer still reads its usage or smart balance is off).
        const known = providerInstanceStore.list(provider).filter(providerInstanceHasAccount);
        const signedOut = known.filter((instance) => instance.loginBroken || snapshot.accounts?.some((account) => (
          account.provider === provider && account.instanceId === instance.id && account.login === "signed_out"
        )));
        if (signedOut.length > 0) {
          const names = signedOut.map((instance) => instance.account?.email?.trim() || instance.label || instance.id);
          const plural = signedOut.length > 1;
          const detail = smartBalance && known.length >= 2
            ? plural
              ? `Smart balance skips ${names.join(", ")} because their saved logins no longer work. Sign in again in Settings > Providers.`
              : `Smart balance skips ${names[0]} because the saved login no longer works. Sign in to it again in Settings > Providers.`
            : plural
              ? `${names.join(", ")} can't start chats on this computer because their saved logins no longer work. Sign in again in Settings > Providers.`
              : `${names[0]} can't start chats on this computer because the saved login no longer works. Sign in to it again in Settings > Providers.`;
          issues.push({
            provider,
            kind: "signed_out",
            title: plural
              ? `${signedOut.length} ${providerTitle(provider)} accounts signed out`
              : `${providerTitle(provider)} signed out: ${names[0]}`,
            detail,
            instanceIds: signedOut.map((instance) => instance.id),
            at: snapshot.lastPolledAt,
          });
        }
        if (smartBalance && known.length >= 2) {
          const pickIssue = balancePickIssues.get(provider);
          if (pickIssue) issues.push(pickIssue);
        }
      } catch (error) {
        logger.warn("usage.account_balance_issue_scan_failed", { provider, error: getErrorMessage(error) });
      }
    }
    return issues;
  }

  function windowsByAccount(windows: readonly UsageWindow[]): Map<string, UsageWindow[]> {
    const byAccount = new Map<string, UsageWindow[]>();
    for (const window of windows) {
      if (!window.accountId) continue;
      const accountWindows = byAccount.get(window.accountId) ?? [];
      accountWindows.push(window);
      byAccount.set(window.accountId, accountWindows);
    }
    return byAccount;
  }

  /**
   * Smart balance's pick for a provider on one snapshot, or `null` when the
   * provider has balance off. Chat creation and the Settings preview both use
   * it; the preview assumes a normal chat, so a Fable/Opus chat can choose a
   * different account when the five-hour gate is the deciding constraint.
   */
  function balancedPick(
    provider: ProviderInstanceProvider,
    snapshot: UsageSnapshot,
    firstTurnFiveHourBurn?: number,
  ): AccountBalanceResult | null {
    if (!providerInstanceStore.getProviderSettings(provider).smartBalance) return null;
    const nowMs = Date.now();
    const instances = providerInstanceStore.list(provider);
    return pickInstanceForNewChat({
      provider,
      instances,
      accounts: snapshot.accounts ?? [],
      windowsByAccountId: windowsByAccount(snapshot.windows),
      nowMs,
      loadByInstanceId: balanceLoad(provider, instances, snapshot, nowMs),
      ...(firstTurnFiveHourBurn != null ? { firstTurnFiveHourBurn } : {}),
    });
  }

  /** Preview the next account without placing a chat on it. */
  function peekBalancedInstance(provider: ProviderInstanceProvider): AccountBalanceResult | null {
    return balancedPick(provider, quotaForPicking(lastSnapshot));
  }

  /**
   * The load the picker uses for one provider, so the usage-limit rescue scores
   * the same measured burn and reservations as a new chat.
   */
  function getAccountBalanceLoad(provider: ProviderInstanceProvider): ReadonlyMap<string, AccountBalanceLoad> {
    const nowMs = Date.now();
    return balanceLoad(provider, providerInstanceStore.list(provider), quotaForPicking(lastSnapshot), nowMs);
  }

  /**
   * The account each balancing provider would give a new chat now, so
   * Settings can mark it. A pick that skipped balancing is not a decision and
   * is left out.
   */
  function computeBalanceNext(snapshot: UsageSnapshot): NonNullable<UsageSnapshot["balanceNext"]> {
    const next: NonNullable<UsageSnapshot["balanceNext"]> = [];
    for (const provider of PROVIDER_INSTANCE_PROVIDERS) {
      try {
        const result = balancedPick(provider, snapshot);
        if (result && !result.skip) next.push({ provider, instanceId: result.instanceId });
      } catch {
        // A preview that cannot run leaves the mark off; chat creation reports
        // its own failure through `balanceIssues`.
      }
    }
    return next;
  }

  /** Reconciles local `account.login` states on snapshot accounts without disturbing peer readings. */
  function syncSnapshotAccountLogins(snapshot: UsageSnapshot): UsageSnapshot {
    if (!snapshot.accounts || snapshot.accounts.length === 0) return snapshot;
    const brokenByAccountId = new Set<string>();
    for (const provider of PROVIDER_INSTANCE_PROVIDERS) {
      try {
        for (const instance of providerInstanceStore.list(provider)) {
          if (instance.loginBroken === true) {
            brokenByAccountId.add(usageAccountId({ provider, instanceId: instance.id }));
          }
        }
      } catch (error) {
        logger.warn("usage.account_login_sync_store_failed", { provider, error: getErrorMessage(error) });
      }
    }
    let changed = false;
    const nextAccounts = snapshot.accounts.map((account) => {
      if (account.notSignedInHere) return account;
      const desired = accountLogins.get(account.id)
        ?? (brokenByAccountId.has(account.id) ? "signed_out" : undefined);
      if (!desired || account.login === desired) return account;
      changed = true;
      return { ...account, login: desired };
    });
    return changed ? { ...snapshot, accounts: nextAccounts } : snapshot;
  }

  /** The snapshot with this moment's local login states, balance issues and next picks in place of any it carried. */
  function withBalanceIssues(snapshot: UsageSnapshot): UsageSnapshot {
    const synced = syncSnapshotAccountLogins(snapshot);
    const { balanceIssues: _previousIssues, balanceNext: _previousNext, ...rest } = synced;
    // Judged on the account-wide reading: a login this machine last saw full
    // may have room again by another machine's fresher read.
    const pooled = quotaForPicking(synced);
    const balanceIssues = computeBalanceIssues(pooled);
    const balanceNext = computeBalanceNext(pooled);
    return {
      ...rest,
      ...(balanceIssues.length > 0 ? { balanceIssues } : {}),
      ...(balanceNext.length > 0 ? { balanceNext } : {}),
    };
  }

  // Cached `balanceNext` was computed by a previous process. Refresh it before
  // this service can return its initial snapshot: measured burn and pending
  // assignments start empty, so the marker must be recomputed from today's data.
  lastSnapshot = withBalanceIssues(lastSnapshot);

  function publishSnapshot(snapshot: UsageSnapshot): UsageSnapshot {
    // Only a snapshot with a new window array came from a real poll. Balance-only
    // updates and the error path reuse the old readings; observing them would
    // teach the learner that nothing burned.
    if (snapshot.windows !== lastSnapshot.windows) observeBurnReadings(snapshot);
    const published = stampRevision(withBalanceIssues(snapshot));
    lastSnapshot = published;
    emitUpdate(published);
    autoStartScheduler.onSnapshot(published);
    dependencies?.turnUsageLedger?.observeQuotaSnapshot(published);
    return published;
  }

  /**
   * The router's view of this machine: ledger totals by provider, account,
   * and model, plus what one percent of each subscription window has cost.
   * The totals are machine-level like the quota poller, so every scope answers
   * the same; the `recent` rows are the calling scope's project only.
   */
  function getTurnUsageSummary(
    args: GetTurnUsageSummaryArgs = {},
    forScope: AttachedScope = defaultScope,
  ): Promise<AdeTurnUsageLedgerSummary> {
    return buildTurnUsageLedgerSummary(dependencies?.turnUsageLedger ?? null, args, Date.now(), {
      projectRoot: forScope.projectRoot,
    });
  }

  /**
   * Spend by chat, lane, or account, from the per-turn ledger. Chats and lanes
   * are the calling project's (their names live in its database); accounts
   * are the machine's, like the quota they draw on. The ledger keeps three
   * months, so a longer range reports what it still holds.
   */
  async function getCostBreakdown(
    args: GetAdeUsageCostBreakdownArgs,
    forScope: AttachedScope = defaultScope,
  ): Promise<AdeUsageCostBreakdown> {
    const by: AdeUsageCostBreakdownBy = isAdeUsageCostBreakdownBy(args?.by) ? args.by : "chat";
    const nowMs = Date.now();
    const range = widenRangeToLocalDays(resolveAdeUsageRange(args, nowMs));
    const rangeOut = { since: range.since, until: range.until };
    const ledger = dependencies?.turnUsageLedger ?? null;
    if (!ledger) {
      return { by, range: rangeOut, available: false, rows: [], other: null, totals: { turns: 0, totalTokens: 0, costUsd: 0, billedUsd: 0, planValueUsd: 0 } };
    }
    const sinceMs = range.since ? Date.parse(range.since) : 0;
    const untilMs = Date.parse(range.until);
    const scopeRoot = forScope.projectRoot ? pathKey(path.resolve(forScope.projectRoot)) : null;
    const rows = (await ledger.store.readTurns({ sinceMs })).filter((row) => {
      const atMs = Date.parse(row.at);
      if (!(atMs >= sinceMs && atMs <= untilMs)) return false;
      if (by === "account" || !scopeRoot) return true;
      return Boolean(row.projectRoot) && pathKey(path.resolve(row.projectRoot!)) === scopeRoot;
    }).map(repriceTurnForUserPrices);
    const db = forScope.db;
    const chatCache = new Map<string, { title: string | null; laneId: string | null } | null>();
    const laneCache = new Map<string, string | null>();
    return buildCostBreakdown({
      rows,
      by,
      range: rangeOut,
      laneId: args.laneId ?? null,
      limit: args.limit,
      rankBy: args.rankBy === "tokens" ? "tokens" : "cost",
      labels: {
        chat: (sessionId) => {
          if (!chatCache.has(sessionId)) {
            const row = db ? safeUsageRow<{ title: string | null; lane_id: string | null }>(db, "select title, lane_id from terminal_sessions where id = ?", [sessionId]) : null;
            chatCache.set(sessionId, row ? { title: row.title ?? null, laneId: row.lane_id ?? null } : null);
          }
          return chatCache.get(sessionId) ?? null;
        },
        lane: (laneId) => {
          if (!laneCache.has(laneId)) {
            const row = db ? safeUsageRow<{ name: string | null }>(db, "select name from lanes where id = ?", [laneId]) : null;
            laneCache.set(laneId, row?.name?.trim() || null);
          }
          return laneCache.get(laneId) ?? null;
        },
      },
    });
  }

  const requireModelRouter = (): ModelRouterService => {
    const router = dependencies?.modelRouter;
    if (!router) throw new Error("The model router is not available in this host.");
    return router;
  };
  /** Every route this machine can run, rated from the model registry. */
  const getModelRoutes = (args: RouterRoutesArgs = {}) => requireModelRouter().routes(args);
  /** Every model this machine can run, with its full registry profile and billing. */
  const getModelCatalog = (args: ModelCatalogArgs = {}) => requireModelRouter().catalog(args);
  /** The same models organized by task kind, with scores, tiers and plain-English notes. */
  const getModelSheet = (args: ModelCatalogArgs = {}) => requireModelRouter().sheet(args);
  /**
   * The route the router would pick for one task, without running anything.
   * Each plan names its account by id and by the login's email, never only by
   * the id, which reads like a label.
   */
  const previewModelRoute = async (args: RouterPreviewArgs) => {
    const preview = await requireModelRouter().preview(args);
    const emailById = new Map((getUsageSnapshot().accounts ?? []).map((account) => [account.id, account.email ?? null]));
    const plans = Object.fromEntries(Object.entries(preview.plans).map(([plan, state]) => [
      plan,
      state.accountId ? { ...state, accountEmail: emailById.get(state.accountId) ?? null } : state,
    ]));
    return { ...preview, plans };
  };
  /** What the shadow router would have changed over the last days. */
  const getRouterShadowSummary = (args: { days?: number } = {}) => requireModelRouter().shadowSummary(args);
  /** What the router would have saved against what ran: ledger threads replayed, plus shadow-logged subagents. */
  const getRouterEfficiency = (args: { days?: number } = {}) => requireModelRouter().efficiency(args);
  const refreshModelRegistry = (args: { force?: boolean } = {}) => requireModelRouter().refreshRegistry(args);

  function cachedCostResult(): { costs: CostSnapshot[]; adeCosts: CostSnapshot[] } {
    return { costs: cachedCosts, adeCosts: cachedAdeCosts };
  }

  async function pollCosts(
    options: { force?: boolean } = {},
  ): Promise<{ costs: CostSnapshot[]; adeCosts: CostSnapshot[] }> {
    const now = Date.now();
    if (!options.force
      && costCacheTimestamp > 0
      && now - costCacheTimestamp < COST_CACHE_TTL_MS
      && projectCostsReady
      && cachedProjectCostsByRoot.has(scopeRootKey(projectRoot))
      && scopeProjectRoots().every((root) => cachedProjectCostsByRoot.has(scopeRootKey(root)))) {
      return cachedCostResult();
    }

    const startedAt = Date.now();
    if (process.env.VITEST !== "true") {
      await refreshDynamicTokenPricing(logger).catch((error) => {
        logger.debug("usage.pricing_refresh_failed", { error: getErrorMessage(error) });
        return 0;
      });
    }

    let scanResult: UsageLedgerScanResult;
    if (!hasInjectedLedgerScanners) {
      const roots = scopeProjectRoots();
      scanResult = await (dependencies?.scanUsageLedgers ?? ((root, signal, allRoots) => (
        scanUsageLedgersInWorker(root, { signal, additionalProjectRoots: allRoots, extraProviderHomes: machineProviderUsageHomes() })
      )))(projectRoot ?? null, ledgerAbortController.signal, roots);
    } else {
      // Recorded, not merely logged: a provider whose scan failed produced no
      // rows, and a peer sharing this home must be able to tell that from a
      // provider that was scanned and genuinely had none. Reading the first as
      // the second is what makes two views of one directory look divergent.
      const injectedProviderErrors: Record<string, string> = {};
      const injectedIncompleteProviders: string[] = [];
      const scanInjected = async (provider: string, work: () => Promise<TokenEntry[]>): Promise<TokenEntry[]> => {
        try {
          // Same completeness capture as the worker: a scanner that swallowed
          // an unreadable directory and returned partial rows is not a scanner
          // that read the directory.
          const { value, complete } = await runLedgerScanWithCompleteness(work);
          if (!complete) injectedIncompleteProviders.push(provider);
          return value;
        } catch (error) {
          injectedProviderErrors[provider] = getErrorMessage(error);
          return [];
        }
      };
      const scanned = await Promise.all(inProcessLedgerScanners.map(async (scanner) => (
        [scanner.provider, await scanInjected(scanner.provider, scanner.scan)] as const
      )));
      const providerEntries: ProviderTokenEntries = new Map(scanned);
      scanResult = {
        costs: buildCostSnapshots(providerEntries, "machine", projectRoot),
        projectCosts: buildCostSnapshots(providerEntries, "project", projectRoot),
        projectCostsByRoot: Object.fromEntries(scopeProjectRoots().map((root) => [
          root,
          buildCostSnapshots(providerEntries, "project", root),
        ])),
        daily7d: Object.fromEntries(
          Array.from(providerEntries)
            .filter(([provider, entries]) => DAILY_7D_PROVIDERS.has(provider) && entries.length > 0)
            .map(([provider, entries]) => [provider, bucketDaily7d(entries, now)]),
        ),
        entryCounts: Object.fromEntries(
          Array.from(providerEntries, ([provider, entries]) => [provider, entries.length]),
        ),
        providerErrors: injectedProviderErrors,
        incompleteProviders: injectedIncompleteProviders,
      };
    }
    if (disposed) throw new Error("Usage tracking service disposed during ledger scan");
    for (const [provider, error] of Object.entries(scanResult.providerErrors)) {
      logger.warn(`usage.cost_scan.${provider}_failed`, { error });
    }

    // Carried, not just logged: `publishLocalRollup` needs both of these to
    // keep an unreliable provider's stored days out of the delete-reconcile
    // below. `providerErrors` is a provider whose scan threw;
    // `incompleteProviders` is one whose scan swallowed an unreadable
    // directory, file or database and returned the rest. Both mean "absent
    // because unreadable", which is never a removal.
    cachedFailedProviders = Object.keys(scanResult.providerErrors);
    cachedIncompleteProviders = [...(scanResult.incompleteProviders ?? [])];
    // Keeping an unreliable provider's stored days is not enough on its own:
    // the in-memory cache is what the page reads, what the rollup is built
    // from, and what gets persisted across restarts. Overwriting it with a
    // partial round's subset silently lowered a complete provider's totals —
    // permanently, because `costCacheTimestamp` moving forward also disarmed
    // the automatic retry. Carry the last good snapshot forward instead.
    const unreadableProviders = new Set([...cachedFailedProviders, ...cachedIncompleteProviders]);
    const carriedProviders = new Set<string>();
    // Lifetime tokens, which only ever grow for a provider that was read in
    // full. A partial round that produced *some* entries lands below the last
    // good round, which is how a mid-walk read error is told apart from real
    // new usage without keeping any transcript state around.
    const snapshotTokenTotal = (snapshot: CostSnapshot): number => {
      let total = 0;
      const addAll = (byModel: Record<string, CostTokenBreakdown>): void => {
        for (const breakdown of Object.values(byModel)) {
          total += breakdown.input + breakdown.output + breakdown.cached + (breakdown.cacheWrite ?? 0);
        }
      };
      addAll(snapshot.tokenBreakdownByPreset?.all ?? snapshot.tokenBreakdown);
      if (total > 0) return total;
      // Some ledgers only fill the per-day breakdown; read the same tokens
      // from there rather than treating the provider as having no history.
      for (const byModel of Object.values(snapshot.dailyTokenBreakdownByPreset?.all ?? {})) addAll(byModel);
      return total;
    };
    const carryForward = (
      previous: readonly CostSnapshot[],
      next: readonly CostSnapshot[],
    ): CostSnapshot[] => {
      if (unreadableProviders.size === 0) return [...next];
      const previousByProvider = new Map(previous.map((snapshot) => [snapshot.provider, snapshot]));
      // A provider whose scan hit a read error mid-walk still returns the
      // entries it got to, so "produced nothing" is only half the failure.
      // Keep the larger of the two rounds for an unreadable provider, or one
      // unreadable file quietly lowers its totals and moves the cache
      // timestamp forward, disarming the retry that would have fixed it.
      const kept = next.map((snapshot) => {
        if (!unreadableProviders.has(snapshot.provider)) return snapshot;
        const before = previousByProvider.get(snapshot.provider);
        if (!before || snapshotTokenTotal(before) <= snapshotTokenTotal(snapshot)) return snapshot;
        carriedProviders.add(snapshot.provider);
        return before;
      });
      const produced = new Set(next.map((snapshot) => snapshot.provider));
      const carried = previous.filter(
        (snapshot) => unreadableProviders.has(snapshot.provider) && !produced.has(snapshot.provider),
      );
      for (const snapshot of carried) carriedProviders.add(snapshot.provider);
      return [...kept, ...carried];
    };
    const nextCosts = carryForward(cachedCosts, scanResult.costs);
    const scannedProjectCostsByRoot = new Map<string, CostSnapshot[]>();
    for (const [root, snapshots] of Object.entries(scanResult.projectCostsByRoot ?? {})) {
      const key = scopeRootKey(root);
      if (!scannedProjectCostsByRoot.has(key)) scannedProjectCostsByRoot.set(key, snapshots);
    }
    // The constructor's own root is keyed by "" when there is none, so a host
    // with no project at all still records that its project history was read
    // (and is empty) rather than rescanning on every read.
    const primaryRootKey = scopeRootKey(projectRoot);
    if (!scannedProjectCostsByRoot.has(primaryRootKey)) {
      scannedProjectCostsByRoot.set(primaryRootKey, scanResult.projectCosts);
    }
    const nextProjectCostsByRoot = new Map<string, CostSnapshot[]>();
    for (const [key, scanned] of scannedProjectCostsByRoot) {
      const previous = cachedProjectCostsByRoot.get(key);
      nextProjectCostsByRoot.set(
        key,
        projectCostsReady && previous ? carryForward(previous, scanned) : [...scanned],
      );
    }
    // A worker that reported no projection for a root the caller asked about
    // must still leave that root marked as read. A missing key means "project
    // history was never scanned", which forces a full ledger walk on every
    // project-scoped read of that scope.
    for (const root of scopeProjectRoots()) {
      const key = scopeRootKey(root);
      if (nextProjectCostsByRoot.has(key)) continue;
      nextProjectCostsByRoot.set(key, cachedProjectCostsByRoot.get(key) ?? []);
    }
    const nextDaily7d: Partial<Record<UsageProvider, number[]>> = { ...scanResult.daily7d };
    for (const [provider, buckets] of Object.entries(cachedDaily7d) as [UsageProvider, number[]][]) {
      if (unreadableProviders.has(provider) && !(provider in nextDaily7d)) {
        nextDaily7d[provider] = buckets;
        carriedProviders.add(provider);
      }
    }
    if (cachedIncompleteProviders.length > 0 || carriedProviders.size > 0) {
      // Warn, not debug: a partial read is the difference between "usage fell"
      // and "we couldn't read it", and only this line says which.
      logger.warn("usage.cost_scan.partial_providers", {
        providers: cachedIncompleteProviders.join(","),
        carried: [...carriedProviders].join(","),
      });
    }
    // The note is driven off every provider we could not read in full, not
    // only the ones whose snapshot was carried. A partial round that still
    // produced entries (nothing to carry, or the partial was the larger of the
    // two) is exactly the case the page must not present as complete.
    cachedIncompleteScanProviders = [...new Set([
      ...carriedProviders,
      ...cachedIncompleteProviders,
      ...cachedFailedProviders,
    ])].sort();
    cachedCosts = nextCosts;
    cachedAdeCosts = [];
    cachedProjectCostsByRoot.clear();
    for (const [root, snapshots] of nextProjectCostsByRoot) {
      cachedProjectCostsByRoot.set(root, snapshots);
    }
    projectCostsReady = true;
    cachedDaily7d = nextDaily7d;
    costCacheTimestamp = now;
    // Publishing rides the scan that just happened rather than adding a second
    // cadence of its own: the rollup is a projection of exactly these snapshots,
    // so there is never a reason to walk the transcripts again to build it.
    // The roots are derived from these very snapshots, so this is the one point
    // where the cached transcript source can be stale — drop it and let the
    // publish below pay for the single re-read.
    cachedTranscriptSource = null;
    publishLocalRollup(now);
    const durationMs = Date.now() - startedAt;
    if (durationMs > 500) {
      logger.warn("usage.cost_scan_slow", {
        durationMs,
        isolated: !hasInjectedLedgerScanners,
        providerCount: scanResult.costs.length,
        entryCounts: scanResult.entryCounts,
      });
    }
    return { costs: scanResult.costs, adeCosts: [] };
  }

  async function poll(options: PollOptions = {}): Promise<UsageSnapshot> {
    const reason = options.reason ?? "automatic";
    while (inFlightPoll) {
      if (reason === "automatic" || inFlightPollReason === "user") {
        return await inFlightPoll;
      }
      await inFlightPoll.catch(() => null);
    }

    let currentPoll!: Promise<UsageSnapshot>;
    inFlightPollReason = reason;
    currentPoll = Promise.resolve().then(async () => {
      const errors: string[] = [];
      let allWindows: UsageWindow[] = [];
      const refreshStartedAt = Date.now();

      try {
        const providerTasks = providerStrategies.map(async (strategy) => {
          const previousStatus = lastSnapshot.providerStatus?.[strategy.provider] ?? null;
          const nextRetryMs = providerNextRetryAtMs[strategy.provider] ?? 0;
          const shouldHonorBackoff = reason === "automatic" || previousStatus?.errorKind === "rate_limited";
          if (shouldHonorBackoff && nextRetryMs > Date.now()) {
            return {
              provider: strategy.provider,
              skipped: true as const,
              // A user-initiated refresh that gets skipped is still an attempt,
              // and the snapshot has to say so — see `backoffSkipped` below.
              backoffSkipped: reason !== "automatic",
              absent: false,
              result: {
                windows: [],
                source: previousStatus?.source,
                errors: [],
                errorKind: previousStatus?.errorKind,
              } satisfies UsageProviderPollResult,
            };
          }
          try {
            const result = await strategy.poll({
              reason,
              previousSnapshot: lastSnapshot,
              onScreen: demandLeaseUntilMs > Date.now(),
            });
            if (result.disposition === "preserve_previous" || result.disposition === "not_signed_in") {
              if (result.disposition === "not_signed_in") {
                providerFailureCount[strategy.provider] = 0;
                providerNextRetryAtMs[strategy.provider] = 0;
              }
              return {
                provider: strategy.provider,
                skipped: true as const,
                backoffSkipped: false,
                absent: result.disposition === "not_signed_in",
                result,
              };
            }
            // Carried-forward windows keep the display honest through a
            // transient failure, so they are not evidence this pass reached the
            // provider. Only windows a live read produced clear the backoff —
            // otherwise one healthy account keeps erasing the rate limit of its
            // throttled sibling. Injected pollers predate the field and keep
            // their old reading.
            const freshWindowCount = result.freshWindowCount ?? result.windows.length;
            if (freshWindowCount > 0) {
              providerFailureCount[strategy.provider] = 0;
              providerNextRetryAtMs[strategy.provider] = 0;
            } else {
              const failureCount = (providerFailureCount[strategy.provider] ?? 0) + 1;
              providerFailureCount[strategy.provider] = failureCount;
              providerNextRetryAtMs[strategy.provider] = Date.now() + providerBackoffMs(result, failureCount);
            }
            return { provider: strategy.provider, skipped: false as const, backoffSkipped: false, absent: false, result };
          } catch (error) {
            const message = `${strategy.provider}: poll failed: ${getErrorMessage(error)}`;
            logger.warn(`usage.poll.${strategy.provider}_failed`, { error: message });
            const failureCount = (providerFailureCount[strategy.provider] ?? 0) + 1;
            providerFailureCount[strategy.provider] = failureCount;
            providerNextRetryAtMs[strategy.provider] = Date.now()
              + Math.min(MAX_POLL_INTERVAL_MS, 60_000 * 2 ** Math.min(4, failureCount - 1));
            return {
              provider: strategy.provider,
              skipped: false as const,
              backoffSkipped: false,
              absent: false,
              result: {
                windows: [],
                errors: [message],
                errorKind: errorKindForThrown(error),
              } satisfies UsageProviderPollResult,
            };
          }
        });
        const providerResults = await Promise.all(providerTasks);
        const resultsByProvider = new Map(providerResults.map((entry) => [entry.provider, entry]));
        const emptyPollResult: FreshUsageProviderPollResult = { windows: [], errors: [] };
        const claudePollEntry = resultsByProvider.get("claude");
        const codexPollEntry = resultsByProvider.get("codex");
        const claudeResult = claudePollEntry && !claudePollEntry.skipped
          ? claudePollEntry.result
          : emptyPollResult;
        const codexResult = codexPollEntry && !codexPollEntry.skipped
          ? codexPollEntry.result
          : emptyPollResult;
        for (const entry of providerResults) {
          if (!entry.skipped) errors.push(...entry.result.errors);
        }

        // Reconcile each provider against the last snapshot so a transient
        // failure (409/timeout) carries forward good data instead of wiping it.
        const polledAt = nowIso();
        const prevWindows = lastSnapshot.windows;
        const providerStatus: UsageProviderStatusMap = {};
        const mergedRaw: UsageWindow[] = [];
        for (const entry of providerResults) {
          const { provider, result, skipped, backoffSkipped } = entry;
          const previousStatus = lastSnapshot.providerStatus?.[provider] ?? null;
          // Signed out, or never signed in. Drop any previous windows so the
          // chip leaves with the credential instead of lingering as stale.
          if (entry.absent) continue;
          if (skipped) {
            /*
             * A user asked for this refresh and the provider was skipped because
             * its own `Retry-After` has not elapsed.
             *
             * The backoff is honoured rather than bypassed: the only reason we
             * are here is that the provider told us to wait, and hammering a
             * 429 lengthens the lockout for the surface the user is trying to
             * unblock. But "skipped" must not look like "nothing happened" — the
             * status used to be carried forward byte-identically, so the Retry
             * button produced an identical snapshot and the UI could not move.
             * Recording the attempt (and republishing the deadline) is what lets
             * it say "tried, still blocked" and count down honestly.
             */
            if (backoffSkipped && previousStatus) {
              const retryAtMs = providerNextRetryAtMs[provider] ?? 0;
              providerStatus[provider] = {
                ...previousStatus,
                lastAttemptAt: polledAt,
                ...(retryAtMs > Date.now()
                  ? { nextRetryAt: new Date(retryAtMs).toISOString() }
                  : {}),
              };
              mergedRaw.push(...filterUnexpiredCarriedWindows(
                prevWindows.filter((window) => window.provider === provider),
                polledAt,
              ));
              continue;
            }
            const carriedWindows = filterUnexpiredCarriedWindows(
              prevWindows.filter((window) => window.provider === provider),
              polledAt,
            );
            mergedRaw.push(...carriedWindows);
            const hasLegacyNonInteractiveCredentialError = provider === "claude"
              && lastSnapshot.errors.includes("claude: no non-interactive credentials found");
            if (
              previousStatus
              && !hasLegacyNonInteractiveCredentialError
              && (previousStatus.state !== "ok" || carriedWindows.length > 0)
            ) {
              providerStatus[provider] = previousStatus;
            } else if (previousStatus?.lastSuccessAt) {
              providerStatus[provider] = {
                state: "stale",
                lastSuccessAt: previousStatus.lastSuccessAt,
                updatedAt: previousStatus.updatedAt ?? previousStatus.lastSuccessAt,
                ...(previousStatus.source ? { source: previousStatus.source } : {}),
                ...(carriedWindows.length === 0
                  ? { message: `${USAGE_PROVIDER_LABEL[provider]} usage window expired` }
                  : {}),
              };
            }
            continue;
          }
          const nextRetryMs = providerNextRetryAtMs[provider] ?? 0;
          const merged = buildProviderWindows(
            provider,
            result.windows,
            result.errors,
            prevWindows.filter((w) => w.provider === provider),
            previousStatus ?? (providerLastSuccess[provider]
              ? { state: "stale", lastSuccessAt: providerLastSuccess[provider]! }
              : null),
            polledAt,
            {
              source: result.source,
              errorKind: result.errorKind,
              nextRetryAt: nextRetryMs > Date.now() ? new Date(nextRetryMs).toISOString() : null,
              freshWindowCount: result.freshWindowCount,
              authMessage: result.authMessage,
            },
          );
          if (merged.lastSuccessAt) providerLastSuccess[provider] = merged.lastSuccessAt;
          const accountEmail = "accountEmail" in result && typeof result.accountEmail === "string"
            ? result.accountEmail
            : undefined;
          const accountPlan = "accountPlan" in result && typeof result.accountPlan === "string"
            ? result.accountPlan
            : undefined;
          providerStatus[provider] = {
            ...merged.status,
            ...(accountEmail ? { accountEmail } : {}),
            ...(accountPlan ? { accountPlan } : {}),
          };
          mergedRaw.push(...merged.windows);
        }

        // Refresh countdowns on carried-forward windows and attach per-window
        // pacing so both the 5-hour and weekly bars can show ahead/behind.
        allWindows = mergedRaw.map((window) => {
          const withReset: UsageWindow = { ...window, resetsInMs: computeResetsInMs(window.resetsAt) };
          return { ...withReset, pacing: calculatePacingForWindow(withReset) };
        });

        const pacing = calculatePacing(allWindows);
        const pacingByProvider = calculatePacingByProvider(allWindows);
        const extraUsage: ExtraUsage[] = [];
        if (claudeResult.extraUsage) extraUsage.push(claudeResult.extraUsage);
        else if (claudePollEntry?.skipped || providerStatus.claude?.state === "stale" || providerStatus.claude?.state === "unauthed") {
          const previousClaudeExtra = lastSnapshot.extraUsage.find((extra) => extra.provider === "claude");
          if (previousClaudeExtra) extraUsage.push(previousClaudeExtra);
        }
        const costsLastPolledAt = lastSnapshot.costsLastPolledAt;
        const dailyUsage7d: Partial<Record<UsageProvider, number[]>> = { ...cachedDaily7d };
        if (codexResult.dailyUsage7d?.some((value) => value > 0)) {
          dailyUsage7d.codex = codexResult.dailyUsage7d;
          cachedDaily7d = dailyUsage7d;
        }
        // Antigravity's AI credits line (antigravityLiveQuota.ts): replaced by a
        // read that ran, kept through a poll that read nothing, dropped on a sign-out.
        const antigravityPollEntry = resultsByProvider.get("antigravity");
        const antigravityResult: UsageProviderPollResult | null = antigravityPollEntry && !antigravityPollEntry.skipped
          ? antigravityPollEntry.result
          : null;
        const keepAntigravityMessages = antigravityPollEntry != null && !antigravityResult && !antigravityPollEntry.absent;
        const providerMessages = [
          ...(lastSnapshot.providerMessages ?? []).filter((message) => message.provider !== "codex"
            && (message.provider !== "antigravity" || keepAntigravityMessages)),
          ...(codexResult.providerMessages ?? []),
          ...(antigravityResult?.providerMessages ?? []),
        ];
        let spendControlReached = codexResult.spendControlReached;
        if (typeof spendControlReached !== "boolean" && (codexPollEntry?.skipped || codexResult.windows.length === 0)) {
          // Codex wasn't polled this round — retain the last known spend-control state.
          spendControlReached = lastSnapshot.spendControlReached;
        }
        const costResult = cachedCostResult();
        // Identity of the account these windows describe, plus the provider's
        // own limits page. Stamped here so every client renders the same two
        // facts from one source instead of each keeping its own copy.
        // Every window carries the account it describes, so a client can group
        // one card per window with one segment per account without re-deriving
        // the mapping from provider names. The per-account pollers already
        // stamped theirs — this pass only names the account for a window that
        // arrived without one (a carried-forward window from a host that
        // predates accounts, or an injected poller in a test), and the honest
        // answer there is the provider's default account.
        // Reset credits are read here rather than inside the provider poll: the
        // Codex credits live only on the app-server the HTTP quota path never
        // touches, and the Claude credits come from a separate usage-endpoint
        // read with `cedar_ember` params. Both stay bounded — one short-lived
        // app-server per Codex account, one HTTP read per Claude account, at
        // most once per 15 minutes; an explicit user refresh bypasses that,
        // because a Refresh that does not refresh is a lie. Neither throws: a
        // machine without Codex or without a readable Claude login has none.
        await Promise.all([
          ...readQuotaInstances("codex").map((instance) => probeCodexResetCredits({
            logger,
            ...(scopedConfigHome("codex", instance) ? { configHome: scopedConfigHome("codex", instance)! } : {}),
            force: reason === "user",
          })),
          ...readQuotaInstances("claude")
            .filter((instance) => {
              const id = usageAccountId({ provider: "claude", instanceId: instance.id });
              return !rejectedClaudeTokens.has(id) && accountLogins.get(id) !== "signed_out";
            })
            .map((instance) => probeClaudeResetCredits({
              logger,
              ...(scopedConfigHome("claude", instance) ? { configHome: scopedConfigHome("claude", instance)! } : {}),
              force: reason === "user",
            })),
        ]);
        const { accounts, defaultAccountIdByProvider, duplicateAccountIds } = await stampProviderAccounts(
          providerStatus,
          readLocalMachineIdentity()?.label ?? localMachineLabel(),
          new Set(allWindows.map((window) => window.accountId).filter((id): id is string => Boolean(id))),
          readQuotaInstances,
        );
        allWindows = allWindows.map((window) => {
          if (window.accountId) return window;
          const accountId = defaultAccountIdByProvider.get(window.provider);
          return accountId ? { ...window, accountId } : window;
        }).filter((window) => !window.accountId || !duplicateAccountIds.has(window.accountId));
        // After attribution, so a legacy window with no accountId counts as the
        // default account's before the notice decides the account has nothing.
        attachAccountRateLimitNotices(accounts, allWindows);
        stampAccountReadTimes(accounts, allWindows);
        attachAccountLogins(accounts, readQuotaInstances);

        const snapshot: UsageSnapshot = {
          windows: allWindows,
          ...(accounts.length ? { accounts } : {}),
          ...(typeof spendControlReached === "boolean" ? { spendControlReached } : {}),
          pacing,
          pacingByProvider,
          providerStatus,
          ...(providerMessages.length ? { providerMessages } : {}),
          costs: costResult.costs,
          adeCosts: costResult.adeCosts,
          extraUsage,
          dailyUsage7d,
          ...(costsLastPolledAt ? { costsLastPolledAt } : {}),
          lastPolledAt: polledAt,
          errors,
        };

        const published = publishSnapshot(snapshot);
        hasCompletedPoll = true;
        void writeCachedUsageSnapshot(published, logger);

        logger.debug("usage.poll.complete", {
          reason,
          durationMs: Date.now() - refreshStartedAt,
          windowCount: allWindows.length,
          errorCount: errors.length,
          pacing: pacing.status,
        });

        return published;
      } catch (err) {
        const msg = getErrorMessage(err);
        // The Error itself, so `logBridge` lifts it into the Sentry event and
        // the issue groups by the real failure; `errorText` keeps the sentence
        // on disk, which `JSON.stringify` writes an Error without.
        logger.error("usage.poll.unexpected_error", { error: err, errorText: msg });
        errors.push(`unexpected: ${msg}`);

        // Published, not merely returned. This snapshot carries a fresher
        // `lastPolledAt` than the one every other window holds, so handing it
        // to this one caller alone is how a second window fell behind and
        // stayed behind until its own poll landed.
        return publishSnapshot({ ...lastSnapshot, errors, lastPolledAt: nowIso() });
      } finally {
        if (inFlightPoll === currentPoll) {
          inFlightPoll = null;
          inFlightPollReason = null;
        }
      }
    });
    inFlightPoll = currentPoll;

    return await currentPoll;
  }

  function nextPollDelayMs(nowMs = Date.now()): number {
    if (demandLeaseUntilMs > nowMs) return ACTIVE_POLL_INTERVAL_MS;
    if (nowMs - lastDemandAtMs >= IDLE_AFTER_MS) return IDLE_POLL_INTERVAL_MS;
    return pollIntervalMs;
  }

  function scheduleNextPoll(delayMs = nextPollDelayMs()): void {
    if (!pollingEnabled) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void poll({ reason: "automatic" })
        .catch(() => {})
        .finally(() => {
          if (pollingEnabled) scheduleNextPoll();
        });
    }, delayMs);
    pollTimer.unref?.();
  }

  let startedOnce = false;
  function start() {
    if (pollingEnabled) return;
    pollingEnabled = true;
    const firstStart = !startedOnce;
    startedOnce = true;
    if (firstStart && diskCachedSnapshot) {
      scheduleNextPoll(FIRST_AUTOMATIC_POLL_DELAY_MS);
      return;
    }
    if (firstStart && launchQuietRemainingMs() > 0) {
      // Nothing on disk to show, and the launch is still on: the poll starts
      // Codex's app-server and Claude's CLI, which read 75 MB each from a cold
      // disk while the person opens their first thread. It runs once the
      // launch is over (`launchQuiet.ts`); asking for usage sooner
      // (`noteQuotaDemand`, a Refresh) still polls at once.
      void runAfterLaunchQuiet(async () => {
        if (!pollingEnabled || pollTimer) return;
        await poll({ reason: "automatic" }).catch(() => {});
      }).finally(() => {
        if (pollingEnabled && !pollTimer) scheduleNextPoll();
      });
      return;
    }
    scheduleNextPoll();
    void poll({ reason: "automatic" })
      .catch(() => {})
      .finally(() => {
        if (pollingEnabled) scheduleNextPoll();
      });
  }

  function stop() {
    pollingEnabled = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function getUsageSnapshot(): UsageSnapshot {
    return quotaForDisplay(lastSnapshot);
  }

  function noteQuotaDemand(): UsageSnapshot {
    const nowMs = Date.now();
    lastDemandAtMs = nowMs;
    demandLeaseUntilMs = nowMs + QUOTA_DEMAND_LEASE_MS;
    if (pollTimer) scheduleNextPoll();
    const snapshot = getUsageSnapshot();
    // A poll that has not finished (a fresh launch, or the first one still
    // waiting out the launch quiet period) leaves the panel empty: the person
    // is looking at it, so poll now. A completed poll that legitimately found
    // no windows is not a reason to poll again on every open. Antigravity is
    // read only while a surface is on screen, so its reading being past its
    // cache is a reason too.
    if (
      !hasCompletedPoll
      || nowMs - Date.parse(snapshot.lastPolledAt) > ACTIVE_POLL_INTERVAL_MS
      || (!extraPollsDisabled() && antigravityQuota.wantsRead(nowMs))
    ) {
      void poll({ reason: "automatic" }).catch(() => {});
    }
    // Someone is looking at limits: pull the other machines' readings too, so a
    // login this machine cannot read right now still shows its real numbers.
    // Quota only, rate-limited and never awaited.
    peerQuota.refresh();
    return snapshot;
  }

  /**
   * The cross-machine quota surface that both the machine-level service and
   * each project scope expose, as one object so the two can never route it
   * differently. The reads return the account-wide display view
   * (`quotaForDisplay`); internal callers — the auto-start scheduler, the poll
   * loop — use the bare functions and this machine's own reading.
   * `getOwnLiveQuota` is the one read that stays this machine's own: it is
   * what peers pool. `setAccountLiveQuotaFetcher` wires the peer pull.
   */
  const accountQuotaReads = {
    getUsageSnapshot,
    async forceRefresh(options: { allowInteractiveAuth?: boolean } = {}): Promise<UsageSnapshot> {
      peerQuota.refresh({ force: true });
      return quotaForDisplay(await forceRefresh(options));
    },
    async refreshHistory(options: { reason?: UsageRefreshReason } = {}): Promise<UsageSnapshot> {
      return quotaForDisplay(await refreshHistory(options));
    },
    async poll(options: PollOptions = {}): Promise<UsageSnapshot> {
      return quotaForDisplay(await poll(options));
    },
    setAccountLiveQuotaFetcher: peerQuota.setFetcher,
    setAccountResetCreditSpender,
    getOwnLiveQuota,
  };

  async function forceRefresh(
    options: { allowInteractiveAuth?: boolean } = {},
  ): Promise<UsageSnapshot> {
    lastDemandAtMs = Date.now();
    const reason: UsageRefreshReason = options.allowInteractiveAuth === false ? "remote" : "user";
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const timeoutSnapshot = new Promise<UsageSnapshot>((resolve) => {
      timeout = setTimeout(() => {
        logger.warn("usage.force_refresh_returning_cached_snapshot", {
          timeoutMs: QUOTA_REFRESH_RESPONSE_TIMEOUT_MS,
        });
        resolve(lastSnapshot);
      }, QUOTA_REFRESH_RESPONSE_TIMEOUT_MS).unref?.();
    });
    try {
      return await Promise.race([poll({ reason }), timeoutSnapshot]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  function captureResetCreditOutcome(
    result: UsageResetCreditResult,
    provider?: "claude" | "codex",
  ): void {
    // `resetCreditOutcomeKey` is the one classifier: it already rejects an
    // unrecognized (or inherited, like `toString`) wire status, so the key it
    // returns can index the table directly. Reading the same verdict the user's
    // sentence is rendered from is the point — analytics that re-derived the
    // outcome would eventually report a different story than the popup showed.
    const outcome: ResetCreditAnalyticsOutcome =
      RESET_CREDIT_ANALYTICS_OUTCOME[resetCreditOutcomeKey(result)];
    const sink = dependencies?.captureInternalAnalytics;
    if (!sink) return;
    try {
      captureResetCreditAnalytics({
        analytics: { captureInternal: sink },
        surface: "api",
        outcome,
        ...(provider ? { provider } : {}),
      });
    } catch (error) {
      logger.debug("usage.reset_credit_analytics_failed", { error: getErrorMessage(error) });
    }
  }

  /**
   * Spend one banked reset credit for `accountId`.
   *
   * Single-flight per config home, with the idempotency key held across a
   * timeout: a reset that timed out may already have applied, and a retry that
   * minted a fresh key would burn a second credit for one user intent.
   *
   * The windows are re-read afterwards because the outcome alone is not the
   * user-visible fact — "reset" is only believable once the meter says so, and
   * the poll is what makes the popup stop showing the old numbers.
   */
  /**
   * Validate a wire-supplied reset kind once so `consumeResetCredit` and
   * `consumeOwnResetCredit` refuse unknown values with the same message and
   * telemetry without spending another kind.
   */
  function parseRequestedResetKind(
    rawKind: unknown,
    provider: "claude" | "codex" | undefined,
  ): { ok: true; kind: UsageResetCreditKind | undefined } | { ok: false; failure: UsageResetCreditResult } {
    const kind = resetKindOf(rawKind);
    if (rawKind !== undefined && rawKind !== null && !kind) {
      const failure: UsageResetCreditResult = {
        ok: false,
        status: "failure",
        message: `Nothing was used. This computer does not support that kind of reset yet. Update ${BRAND.NAME} here, then try again.`,
      };
      captureResetCreditOutcome(failure, provider);
      return { ok: false, failure };
    }
    return { ok: true, kind };
  }

  async function consumeResetCredit(
    args: { accountId: string; kind?: UsageResetCreditKind },
  ): Promise<UsageResetCreditResult> {
    // Reached straight off the action domain, so the argument is whatever the
    // caller sent — a missing one must answer like every other bad account id
    // rather than throwing a TypeError out of the RPC.
    const accountId = typeof args?.accountId === "string" ? args.accountId.trim() : "";
    const parsedKind = parseRequestedResetKind(args?.kind, resetCreditProviderForAccountId(accountId) ?? undefined);
    if (!parsedKind.ok) return parsedKind.failure;
    const { kind } = parsedKind;
    // A login whose banked resets only another machine can read: that machine
    // holds the working login, so the claim has to run there.
    const shown = accountId
      ? quotaForDisplay(lastSnapshot).accounts?.find((account) => account.id === accountId)
      : undefined;
    const lentFrom = shown?.resetCreditsOn;
    if (lentFrom) return await consumePeerResetCredit(accountId, lentFrom, shown?.email?.trim() ?? "", kind);
    return await consumeOwnResetCredit({ accountId, ...(kind ? { kind } : {}) });
  }

  /**
   * Spend a reset that a peer holds, on that peer, then read its quota again
   * so the lent count and the windows catch up.
   */
  async function consumePeerResetCredit(
    accountId: string,
    lentFrom: NonNullable<UsageAccount["resetCreditsOn"]>,
    email: string,
    kind: UsageResetCreditKind | undefined,
  ): Promise<UsageResetCreditResult> {
    const provider = resetCreditProviderForAccountId(accountId) ?? undefined;
    const result = spendPeerResetCredit
      ? await spendPeerResetCredit({ ...lentFrom, email, ...(kind ? { kind } : {}), timeoutMs: PEER_RESET_CREDIT_TIMEOUT_MS })
      : {
        ok: false,
        status: "failure" as const,
        message: `This reset is banked on ${lentFrom.label}, and ${BRAND.NAME} here cannot reach it. Spend it there.`,
      };
    if (result.status === "failure") {
      logger.warn("usage.peer_reset_credit_failed", { provider, error: result.message ?? null });
    }
    // Wait for the peer's new count, so the row stops offering the credit
    // that was just spent before a second click can claim another one. The
    // old count goes first: a read that fails must not bring it back.
    if (result.status !== "failure") peerQuota.forgetResetCredits(lentFrom.machineKey, lentFrom.accountId);
    await peerQuota.refreshNow();
    captureResetCreditOutcome(result, provider);
    return result;
  }

  /**
   * Spend one of this machine's own banked resets. A peer that sends the spend
   * here calls this directly, so a claim never travels on to a third machine.
   */
  async function consumeOwnResetCredit(
    args: { accountId: string; email?: string; kind?: UsageResetCreditKind },
  ): Promise<UsageResetCreditResult> {
    const accountId = typeof args?.accountId === "string" ? args.accountId.trim() : "";
    if (!accountId) {
      const failure: UsageResetCreditResult = {
        ok: false,
        status: "failure",
        message: "Name the account whose reset credit to spend.",
      };
      captureResetCreditOutcome(failure);
      return failure;
    }
    // The account id is `<provider>:<instanceId>` (see `usageAccountId`), so the
    // provider prefix names which reset path to use before any registry read.
    const provider = resetCreditProviderForAccountId(accountId);
    // Use the injected account registry too, so reset spending targets the same
    // selected account that polling and credit probing use.
    const instance = provider
      ? readQuotaInstances(provider)
        .find((entry) => usageAccountId({ provider, instanceId: entry.id }) === accountId)
      : undefined;
    if (!provider || !instance) {
      // Deliberately specific: the caller named an account this machine does
      // not have, which is different from a spend that failed.
      const failure: UsageResetCreditResult = {
        ok: false,
        status: "failure",
        message: "That account is not signed in on this computer.",
      };
      captureResetCreditOutcome(failure, provider ?? undefined);
      return failure;
    }
    // A peer names the login its row showed. The same id can hold another
    // login now (a new sign-in in the account's folder), and that login's
    // reset is not the one the user asked to spend.
    const expectedEmail = typeof args?.email === "string" ? args.email.trim().toLowerCase() : "";
    const heldEmail = lastSnapshot?.accounts?.find((account) => account.id === accountId)?.email?.trim().toLowerCase() ?? "";
    if (expectedEmail && heldEmail !== expectedEmail) {
      const failure: UsageResetCreditResult = {
        ok: false,
        status: "failure",
        message: "That login is no longer signed in on this computer. Nothing was spent.",
      };
      captureResetCreditOutcome(failure, provider);
      return failure;
    }
    const parsedKind = parseRequestedResetKind(args?.kind, provider);
    if (!parsedKind.ok) return parsedKind.failure;
    const { kind } = parsedKind;
    if (provider === "codex" && kind && kind !== "full") {
      const failure: UsageResetCreditResult = {
        ok: false,
        status: "failure",
        message: `Nothing was used. Codex only has full resets, not ${resetKindSpoken(kind)}.`,
      };
      captureResetCreditOutcome(failure, provider);
      return failure;
    }
    const configHome = scopedConfigHome(provider, instance);
    const claudeKey = provider === "claude" ? claudeResetCreditCacheKey(configHome) : "";
    const claudeKindBeforeSpend = provider === "claude"
      ? (kind
        ?? findHeldOmittedClaudeResetClaim(claudeKey)?.claim.kind
        ?? cachedNextClaudeResetKind(readCachedClaudeResetCredits(configHome)))
      : undefined;
    const result = provider === "codex"
      ? await consumeCodexResetCredit({
        logger,
        ...(configHome ? { configHome } : {}),
      })
      : await spendClaudeResetCredit({
        logger,
        ...(configHome ? { configHome } : {}),
        ...(kind ? { expectedKind: kind } : {}),
      });
    // Only a reset that clears the five-hour window (Codex, session, or full)
    // ends it; Fable and weekly resets leave the five-hour window untouched.
    const clearsFiveHour = provider === "codex"
      || (claudeKindBeforeSpend !== "fable" && claudeKindBeforeSpend !== "weekly");
    if (result.status === "reset" && clearsFiveHour) autoStartScheduler.onWindowReset(accountId);
    // Re-read regardless of outcome: `nothingToReset` and `alreadyRedeemed`
    // both mean the displayed numbers may be stale too.
    if (provider === "codex") {
      await probeCodexResetCredits({
        logger,
        ...(configHome ? { configHome } : {}),
        force: true,
      });
    } else {
      await probeClaudeResetCredits({
        logger,
        ...(configHome ? { configHome } : {}),
        force: true,
      });
    }
    try {
      await forceRefresh({ allowInteractiveAuth: false });
    } catch (error) {
      // The credit was still spent, and the answer is returned unchanged.
      // Every client phrases a `reset` status itself (shared
      // `resetCreditOutcomeText`, and `workResetCreditOutcomeText` on iOS), so
      // a `message` added here would never be shown; the stale meter is what
      // the log is for.
      logger.warn("usage.reset_credit_refresh_failed", {
        provider,
        error: getErrorMessage(error),
      });
    }
    captureResetCreditOutcome(result, provider);
    return result;
  }

  async function refreshHistory(
    options: { reason?: UsageRefreshReason } = {},
  ): Promise<UsageSnapshot> {
    if (inFlightHistoryRefresh) return await inFlightHistoryRefresh;
    const reason = options.reason ?? "user";
    if (reason === "automatic" && Date.now() < costRefreshNextRetryAtMs) {
      return lastSnapshot;
    }
    githubStatsCache.clear();
    githubStatsInFlight.clear();
    const startedAt = Date.now();
    let current!: Promise<UsageSnapshot>;
    current = measureUsagePhase(
      logger,
      { phase: "history", reason },
      () => pollCosts({ force: true }),
    )
      .then((costResult) => {
        costRefreshFailureCount = 0;
        costRefreshNextRetryAtMs = 0;
        const refreshedAt = nowIso();
        const published = publishSnapshot({
          ...lastSnapshot,
          costs: costResult.costs,
          adeCosts: costResult.adeCosts,
          dailyUsage7d: { ...cachedDaily7d },
          costsLastPolledAt: refreshedAt,
        });
        void writeCachedUsageSnapshot(published, logger);
        logger.debug("usage.refresh.history_complete", {
          durationMs: Date.now() - startedAt,
          providerCount: costResult.costs.length,
        });
        return published;
      })
      .catch((error) => {
        costRefreshFailureCount += 1;
        const retryDelayMs = costRefreshBackoffMs(costRefreshFailureCount);
        costRefreshNextRetryAtMs = Date.now() + retryDelayMs;
        logger.warn("usage.refresh.history_failed", {
          reason,
          failureCount: costRefreshFailureCount,
          retryDelayMs,
          error: getErrorMessage(error),
        });
        throw error;
      })
      .finally(() => {
        if (inFlightHistoryRefresh === current) inFlightHistoryRefresh = null;
      });
    inFlightHistoryRefresh = current;
    return await current;
  }

  /**
   * Which usage scope this installation actually looked at.
   *
   * This is the boundary that owns the answer -- the renderer's segmented
   * control fires on every render and every `usage.onUpdate` re-read, and a UI
   * event would be one per poll. The capture carries the coarse scope enum and
   * nothing else, and the service's own per-scope 24 h dedupe key means the
   * read-heavy path costs at most three accepted events a day. Never allowed to
   * affect the read: analytics failing must not fail the Usage page.
   */
  function captureScopeAnalytics(usageScope: AdeUsageScope, scope: AttachedScope): void {
    const capture = scope.captureAnalytics;
    if (!capture) return;
    try {
      capture(usageScopeSelectedCapture(usageScope));
    } catch (error) {
      scope.logger.debug("usage.scope_analytics_failed", { error: getErrorMessage(error) });
    }
  }

  /**
   * One model's cost, tokens, cache hit rate, daily trend, split, and the
   * price ADE bills it at, read from the same cached history as the stats.
   * Account scope reads this machine's history: other machines publish only
   * day totals, not a model's split.
   */
  function getModelDetail(args: GetAdeUsageModelDetailArgs, forScope: AttachedScope = defaultScope): AdeUsageModelDetail {
    const nowMs = Date.now();
    const range = widenRangeToLocalDays(resolveAdeUsageRange(args, nowMs));
    const costs = normalizeScope(args.scope) === "project"
      ? cachedProjectCostsByRoot.get(scopeRootKey(forScope.projectRoot)) ?? []
      : lastSnapshot.costs;
    const provider = String(args.provider ?? "");
    const model = String(args.model ?? "");
    const rows: ModelDetailDayRow[] = [];
    for (const cost of costs) {
      if (cost.provider !== provider) continue;
      for (const [date, models] of Object.entries(cost.dailyTokenBreakdownByPreset?.all ?? {})) {
        if (!dateIntersectsRange(date, range)) continue;
        for (const [modelId, row] of Object.entries(models)) {
          if (displayModelName(modelId) !== model) continue;
          rows.push({
            date,
            modelId,
            input: toNonNegativeInt(row.input),
            output: toNonNegativeInt(row.output),
            cacheRead: toNonNegativeInt(row.cached),
            cacheWrite: toNonNegativeInt(row.cacheWrite),
            costUsd: Math.max(0, toFiniteNumber(row.costUsd)),
            costSplit: parseCostSplit(row.costSplit),
          });
        }
      }
    }
    return buildModelDetail({ provider, model, range: { since: range.since, until: range.until }, rows });
  }

  function getModelPriceOverrides(): AdeUsagePriceOverrides {
    const file = readUsagePriceOverrides();
    return { prices: { ...file.prices }, aliases: { ...file.aliases } };
  }

  /**
   * Saves one price or mapping and re-prices history in the background: the
   * history scan is what applies it, and it can take a minute on a large
   * machine, so the caller gets the saved overrides now and the page updates
   * when the scan's snapshot lands. A scan already running read the old
   * prices when it started, so the re-price runs after it, not joined to it.
   */
  function setModelPriceOverride(args: SetAdeUsageModelPriceArgs): AdeUsagePriceOverrides {
    const models = [args?.model, ...(Array.isArray(args?.models) ? args.models : [])]
      .filter((model): model is string => typeof model === "string" && model.trim().length > 0);
    if (models.length === 0) throw new Error("usage.setModelPrice needs a model id.");
    updateUsagePriceOverrides({
      models,
      ...(args.price !== undefined ? { price: args.price } : {}),
      ...(args.mapTo !== undefined ? { mapTo: args.mapTo } : {}),
    });
    const sink = dependencies?.captureInternalAnalytics;
    // The save already happened; analytics failing must not report it failed
    // or skip the re-price below.
    if (sink) {
      try {
        const analytics = { captureInternal: sink };
        if (args.price !== undefined) {
          captureModelPriceAnalytics({ analytics, surface: "api", action: "model_price_changed", outcome: args.price ? "enabled" : "disabled" });
        }
        if (args.mapTo !== undefined) {
          captureModelPriceAnalytics({ analytics, surface: "api", action: "model_mapping_changed", outcome: args.mapTo?.trim() ? "enabled" : "disabled" });
        }
      } catch (error) {
        logger.debug("usage.price_override_analytics_failed", { error: getErrorMessage(error) });
      }
    }
    repriceHistory();
    return getModelPriceOverrides();
  }

  function repriceHistory(): void {
    const reprice = () => refreshHistory({ reason: "user" });
    const running = inFlightHistoryRefresh;
    void (running ? running.then(reprice, reprice) : reprice()).catch((error) => {
      logger.warn("usage.price_override.reprice_failed", { error: getErrorMessage(error) });
    });
  }
  // A price changed on another computer of the account.
  const stopAccountPrices = onAccountPriceOverridesChanged(repriceHistory);

  async function getAdeUsageStats(
    args: GetAdeUsageStatsArgs = {},
    forScope: AttachedScope = defaultScope,
  ): Promise<AdeUsageStats> {
    const nowMs = Date.now();
    const scope = normalizeScope(args.scope);
    captureScopeAnalytics(scope, forScope);
    const range = resolveAdeUsageRange(args, nowMs);
    const exactRange = Boolean(args.since || args.until);
    const cacheKey = githubStatsCacheKey(range, exactRange, forScope);
    const githubCached = githubStatsCache.get(cacheKey)?.stats ?? null;
    const machineSnapshot = lastSnapshot;
    const scopeProjectCosts = cachedProjectCostsByRoot.get(scopeRootKey(forScope.projectRoot)) ?? [];
    const snapshot = scope === "project"
      ? { ...machineSnapshot, costs: scopeProjectCosts }
      : machineSnapshot;
    const providerHistoryMissing = costCacheTimestamp === 0;
    const projectHistoryMissing = scope === "project"
      && !cachedProjectCostsByRoot.has(scopeRootKey(forScope.projectRoot));
    const providerHistoryIncomplete = providerHistoryMissing || projectHistoryMissing;
    const providerHistoryStale = providerHistoryIncomplete
      || nowMs - costCacheTimestamp > COST_CACHE_TTL_MS;
    // Reading the compact Activity card must never start a multi-gigabyte
    // transcript walk merely because a cached history snapshot aged out. A
    // first-run install still populates history in the isolated worker, while
    // established installs keep serving aged history until an explicit refresh.
    // Project scope is the exception because project costs are not persisted.
    const providerNeedsRefresh = providerHistoryIncomplete
      && nowMs >= costRefreshNextRetryAtMs;
    const githubNeedsRefresh = !githubCached || nowMs - (githubStatsCache.get(cacheKey)?.fetchedAtMs ?? 0) > GITHUB_STATS_CACHE_TTL_MS;
    if (providerNeedsRefresh || githubNeedsRefresh) {
      refreshStatsInBackground(range, { provider: providerNeedsRefresh, github: githubNeedsRefresh }, exactRange, forScope);
    }
    const stats = collectAdeUsageStats({
      snapshot,
      githubStats: githubCached,
      databaseStats: collectDatabaseStatsForRange(range, forScope.db),
      args,
      nowMs,
    });
    stats.freshness = {
      state: providerNeedsRefresh || githubNeedsRefresh
        ? "refreshing"
        : providerHistoryStale ? "stale" : "fresh",
      providerUpdatedAt: machineSnapshot.costsLastPolledAt ?? null,
      githubUpdatedAt: githubCached?.fetchedAt ?? null,
    };
    // A partial scan is carried forward rather than allowed to lower the
    // totals, which makes it invisible unless the page says so.
    if (cachedIncompleteScanProviders.length > 0) {
      stats.sourceNotes = [
        ...(stats.sourceNotes ?? []),
        `Couldn't read all of ${formatProviderList(cachedIncompleteScanProviders)} last time, so ${cachedIncompleteScanProviders.length === 1 ? "its numbers may be" : "their numbers may be"} behind.`,
      ];
    }
    if (scope !== "account") return stats;
    // Render from the durable rollups now; sharpen from reachable machines
    // later. The live pull is never awaited, so an asleep or unroutable machine
    // costs the page nothing at all.
    refreshAccountRollupsInBackground({ force: args.force === true });
    try {
      return mergeAccountUsageStats({
        localStats: stats,
        contributions: collectAccountContributions(nowMs),
        nowMs,
        localDatabaseId: readActivityDatabaseId(forScope.db),
      });
    } catch (error) {
      // Account scope is additive. If the merge itself fails, the honest answer
      // is this machine's numbers with an explanation — not an empty page.
      logger.warn("usage.account.merge_failed", { error: getErrorMessage(error) });
      stats.scope = "account";
      omitUnknownAccountCounts(stats);
      stats.sourceNotes = [
        ...(stats.sourceNotes ?? []),
        "Couldn't add up the other computers — showing this one only.",
      ];
      return stats;
    }
  }

  /**
   * This machine's own live quota, for a peer's cross-machine limits view.
   * Never the pooled view: echoing a peer's reading back would let it pass as
   * this machine's and keep a stale number alive between machines.
   */
  function getOwnLiveQuota(): { windows: UsageWindow[]; accounts: UsageAccount[] } {
    return {
      windows: lastSnapshot.windows.slice(0, MAX_LIVE_QUOTA_WINDOWS),
      // A Claude pass gives peers no email, as before: its own numbers reach
      // the person's computers through its status, named as the pass's.
      accounts: (lastSnapshot.accounts ?? []).slice(0, MAX_LIVE_QUOTA_ACCOUNTS)
        .map((account) => (account.email && claudePassKeyOfAccountId(account.instanceId) ? withoutEmail(account) : account)),
    };
  }

  /**
   * This machine's rollup, for another machine to merge. Aggregates only: the
   * caller receives day × provider × model totals and no transcript data.
   *
   * Returns `null` until the first ledger scan has completed. Before then the
   * cost cache is empty and an answer would be an *authoritative* empty rollup:
   * the caller would store zero rows for this machine, and the store's
   * reconcile pass would take that as "this history was removed". A readiness
   * gate turns that window into an honest, retryable failure instead.
   *
   * Null for the same reason when this machine's account identity cannot be
   * read: a peer would file the rows under a key that is not this machine.
   * Both windows read to the caller as "still reading its history", which the
   * store already treats as retryable.
   */
  function getUsageRollup(): AdeUsageRollup | null {
    if (costCacheTimestamp === 0) return null;
    return buildLocalRollup(Date.now());
  }

  function publishBalanceIndicators(): boolean {
    if (disposed) return false;
    const refreshed = withBalanceIssues(lastSnapshot);
    const unchanged = refreshed.accounts === lastSnapshot.accounts
      && JSON.stringify(refreshed.balanceIssues ?? []) === JSON.stringify(lastSnapshot.balanceIssues ?? [])
      && JSON.stringify(refreshed.balanceNext ?? []) === JSON.stringify(lastSnapshot.balanceNext ?? []);
    if (unchanged) return false;
    lastSnapshot = stampRevision(refreshed);
    emitUpdate(lastSnapshot);
    return true;
  }

  const onAccountLoginChanged = () => {
    publishBalanceIndicators();
  };
  accountLoginListeners.add(onAccountLoginChanged);

  /** Set the provider's balance issue. The caller publishes once, after this. */
  function setBalancePickIssue(provider: ProviderInstanceProvider, issue: AccountBalanceIssue | null): void {
    const previous = balancePickIssues.get(provider);
    if (!issue && !previous) return;
    if (issue && previous?.kind === issue.kind) return;
    if (issue) balancePickIssues.set(provider, issue);
    else balancePickIssues.delete(provider);
  }

  /**
   * The account a new chat should use when smart balance is on, or `null` when
   * balance is off or the machine has one signed-in account.
   *
   * A result the picker could not base on quota is still returned, with
   * `skip` set, and it is shown in the top bar through `balanceIssues`. A
   * silent fallback to the default account is how smart balance stayed off
   * for weeks without anyone seeing it.
   */
  function resolveBalancedInstance(
    provider: ProviderInstanceProvider,
    modelId?: string | null,
  ): AccountBalanceResult | null {
    try {
      const result = balancedPick(provider, quotaForPicking(lastSnapshot), firstTurnFiveHourBurnForModel(modelId));
      if (!result) return null;
      if (result.skip === "one_account") {
        // Nothing to balance; an issue from an earlier pick no longer applies.
        setBalancePickIssue(provider, null);
        publishBalanceIndicators();
        return null;
      }
      // This chat is now committed to the account. The next chat in this batch
      // sees that commitment before the poll does; without it, ten chats created
      // in one minute all read the same idle snapshot and choose one account.
      // Record before publishing so the preview it emits already includes it.
      recordBalanceAssignment(result.instanceId, accountBalanceModelWeight(modelId));
      if (result.skip === "no_usage_data") {
        logger.warn("usage.account_balance_skipped", { provider, ...result });
        setBalancePickIssue(provider, {
          provider,
          kind: "no_usage_data",
          title: `${providerTitle(provider)} balance has no usage data`,
          detail: `The last new ${providerTitle(provider)} chat stayed on the default account because ${BRAND.NAME} has no quota readings for your accounts. Open the Usage panel and refresh it.`,
          at: nowIso(),
        });
      } else {
        if (result.skip) logger.info("usage.account_balance_skipped", { provider, ...result });
        setBalancePickIssue(provider, null);
      }
      publishBalanceIndicators();
      return result;
    } catch (error) {
      const message = getErrorMessage(error);
      // The Error itself, so `logBridge` lifts it into the Sentry event and the
      // issue groups by the real failure; `errorText` keeps the sentence on
      // disk, which `JSON.stringify` writes an Error without.
      logger.error("usage.account_balance_resolve_failed", { error, errorText: message, provider });
      setBalancePickIssue(provider, {
        provider,
        kind: "error",
        title: `${providerTitle(provider)} balance failed`,
        detail: `Smart balance could not choose an account for the last new chat: ${message}`,
        at: nowIso(),
      });
      publishBalanceIndicators();
      return null;
    }
  }

  function refreshStatsInBackground(
    range: ResolvedAdeUsageRange,
    requested: { provider: boolean; github: boolean },
    exactRange = false,
    forScope: AttachedScope = defaultScope,
  ): void {
    const key = `${githubStatsCacheKey(range, exactRange, forScope)}:${requested.provider ? "provider" : ""}:${requested.github ? "github" : ""}`;
    if (statsRefreshInFlight.has(key)) return;
    const task = (async () => {
      const work: Promise<unknown>[] = [];
      if (requested.provider) work.push(refreshHistory({ reason: "automatic" }));
      if (requested.github) work.push(getGithubStatsForRange(range, exactRange, true, forScope));
      await Promise.allSettled(work);
      // History refresh emits when its ledger scan settles. GitHub can finish
      // later, so always emit again after its cache is populated.
      if (requested.github) publishSnapshot(lastSnapshot);
    })().finally(() => {
      statsRefreshInFlight.delete(key);
    });
    statsRefreshInFlight.set(key, task);
  }

  function githubStatsCacheKey(
    range: ResolvedAdeUsageRange,
    exactRange = false,
    forScope: AttachedScope = defaultScope,
  ): string {
    // GitHub activity is read from one repository, so the cache is keyed by the
    // scope's project root as well: two projects on one brain must not serve
    // each other's commit counts.
    const scopeKey = scopeRootKey(forScope.projectRoot);
    // Preset ranges move by milliseconds on every request. Keying on `until`
    // made the old cache miss forever, so every Stats render launched `gh`.
    // Calendar-day buckets preserve exact-range semantics while making normal
    // day/week/month/year requests stable for the full cache TTL.
    if (exactRange) {
      return `${scopeKey}:${range.preset}:${range.since ?? "all"}:${range.until}`;
    }
    const untilDay = localDayKey(range.until);
    const sinceDay = range.since ? localDayKey(range.since) : "all";
    return `${scopeKey}:${range.preset}:${sinceDay || "all"}:${untilDay}`;
  }

  async function getGithubStatsForRange(
    range: ResolvedAdeUsageRange,
    exactRange = false,
    waitForComplete = false,
    forScope: AttachedScope = defaultScope,
  ): Promise<GitHubActivityStats> {
    const cacheKey = githubStatsCacheKey(range, exactRange, forScope);
    const cached = githubStatsCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAtMs < GITHUB_STATS_CACHE_TTL_MS) {
      return cached.stats;
    }
    let inFlight = githubStatsInFlight.get(cacheKey);
    if (!inFlight) {
      inFlight = scanGitHubStatsForRange(range, forScope.projectRoot)
        .catch((error) => makeEmptyGithubStats(getErrorMessage(error)))
        .then((statsForRange) => {
          githubStatsCache.set(cacheKey, { fetchedAtMs: Date.now(), stats: statsForRange });
          return statsForRange;
        })
        .finally(() => {
          githubStatsInFlight.delete(cacheKey);
        });
      githubStatsInFlight.set(cacheKey, inFlight);
    }

    if (waitForComplete) return await inFlight;

    let timeout: ReturnType<typeof setTimeout> | null = null;
    const loadingFallback = new Promise<GitHubActivityStats>((resolve) => {
      timeout = setTimeout(() => {
        resolve(makeEmptyGithubStats("GitHub activity is still loading."));
      }, GITHUB_STATS_FAST_RESPONSE_TIMEOUT_MS);
      timeout.unref?.();
    });
    try {
      return await Promise.race([inFlight, loadingFallback]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /**
   * Scopes that asked for polling. The shared poller runs while at least one
   * does and stops when the last one detaches, so a project closing does not
   * take the machine's quota feed away from the projects still open.
   */
  const startedScopeKeys = new Set<string>();

  function attachProjectScope(input: UsageTrackingProjectScopeInput) {
    const scope = makeScope(input);
    attachedScopes.set(scope.key, scope);
    let detached = false;

    const scopeStop = (): void => {
      if (!startedScopeKeys.delete(scope.key)) return;
      if (startedScopeKeys.size === 0) stop();
    };

    return {
      start: (): void => {
        if (detached || startedScopeKeys.has(scope.key)) return;
        startedScopeKeys.add(scope.key);
        start();
      },
      stop: scopeStop,
      ...accountQuotaReads,
      noteQuotaDemand,
      consumeResetCredit,
      consumeOwnResetCredit,
      getAdeUsageStats: (args: GetAdeUsageStatsArgs = {}) => getAdeUsageStats(args, scope),
      getTurnUsageSummary: (args: GetTurnUsageSummaryArgs = {}) => getTurnUsageSummary(args, scope),
      getCostBreakdown: (args: GetAdeUsageCostBreakdownArgs) => getCostBreakdown(args, scope),
      getModelDetail: (args: GetAdeUsageModelDetailArgs) => getModelDetail(args, scope),
      getModelPriceOverrides,
      setModelPriceOverride,
      getModelRoutes,
      getModelCatalog,
      getModelSheet,
      previewModelRoute,
      getRouterShadowSummary,
      getRouterEfficiency,
      refreshModelRegistry,
      getUsageRollup,
      resolveBalancedInstance,
      peekBalancedInstance,
      getAccountBalanceLoad,
      getAutoStartState: autoStartScheduler.getAutoStartState,
      setAccountRollupFetcher,
      applyAccountRollups,
      /**
       * Detach this project, not the machine's poller. The shared service is
       * owned by the process and outlives every scope on it.
       */
      dispose: (): void => {
        if (detached) return;
        detached = true;
        scopeStop();
        if (attachedScopes.get(scope.key) === scope) attachedScopes.delete(scope.key);
        const rootKey = scopeRootKey(scope.projectRoot);
        if (rootKey
          && !allScopes().some((other) => scopeRootKey(other.projectRoot) === rootKey)) {
          cachedProjectCostsByRoot.delete(rootKey);
        }
      },
    };
  }

  return {
    start,
    stop,
    ...accountQuotaReads,
    noteQuotaDemand,
    consumeResetCredit,
    consumeOwnResetCredit,
    getAdeUsageStats,
    getTurnUsageSummary: (args: GetTurnUsageSummaryArgs = {}) => getTurnUsageSummary(args),
    getCostBreakdown: (args: GetAdeUsageCostBreakdownArgs) => getCostBreakdown(args),
    getModelDetail: (args: GetAdeUsageModelDetailArgs) => getModelDetail(args),
    getModelPriceOverrides,
    setModelPriceOverride,
    getModelRoutes,
    getModelCatalog,
    getModelSheet,
    previewModelRoute,
    getRouterShadowSummary,
    getRouterEfficiency,
    refreshModelRegistry,
    getUsageRollup,
    resolveBalancedInstance,
    peekBalancedInstance,
    getAccountBalanceLoad,
    getAutoStartState: autoStartScheduler.getAutoStartState,
    setAccountRollupFetcher,
    applyAccountRollups,
    attachProjectScope,
    /** The producer identity every snapshot from this instance is stamped with. */
    producerId,
    dispose: () => {
      disposed = true;
      accountLoginListeners.delete(onAccountLoginChanged);
      stopAccountPrices();
      ledgerAbortController.abort();
      autoStartScheduler.dispose();
      stop();
    },
  };
}

/** One project's face on a machine-level tracker. See `attachProjectScope`. */
export type UsageTrackingProjectScope = ReturnType<UsageTrackingService["attachProjectScope"]>;

/**
 * What a host consumes from usage tracking: either the machine-level tracker
 * directly (desktop in-process, tests) or one project's scope on a shared one
 * (the brain). Consumers depend on this, never on which of the two they hold.
 */
export type UsageTrackingHost = UsageTrackingService | UsageTrackingProjectScope;

// ── Exported for testing ─────────────────────────────────────────
export const _testing = {
  MIN_POLL_INTERVAL_MS,
  USAGE_SNAPSHOT_CACHE_VERSION,
  MAX_POLL_INTERVAL_MS,
  readCodexCredentials,
  isCodexTokenStale,
  isTokenExpiredOrExpiring: isClaudeTokenExpiredOrExpiring,
  isClaudeTokenExpiredOrExpiring,
  parseClaudeWindows,
  parseClaudeCliUsage,
  parseCodexRateLimitSnapshot,
  parseCodexRateLimitWindows,
  isUsageSnapshot,
  pollClaudeUsage,
  pollCodexUsage,
  resetAccountRateLimitsForTest,
  accountRateLimitNextAttemptAtMs,
  noteAccountPollOutcome,
  claudeCliFallbackFitsStatus,
  consumeCodexResetCredit,
  probeCodexResetCredits,
  readCachedCodexResetCredits,
  spendClaudeResetCredit,
  probeClaudeResetCredits,
  readCachedClaudeResetCredits,
  listQuotaInstances,
  mergeInstancePollResults,
  defaultTranscriptRoots,
  stampProviderAccounts,
  discoverClaudeProjectDirs,
  scanClaudeLogs,
  scanCodexLogs,
  scanCursorLogs,
  scanCursorAgentLogs,
  scanOpenClawLogs,
  scanOpenCodeLogs,
  scanDroidLogs,
  scanCopilotLogs,
  scanGeminiLogs,
  parseCopilotEvents,
  parseGeminiEntries,
  aggregateCosts,
  bucketDaily7d,
  localDayKey,
  makeDailySkeleton,
  dateIntersectsRange,
  buildCostSnapshots,
  scanGithubPullRequestPages,
  collectAdeUsageStats,
  calculatePacing,
  calculatePacingByProvider,
  calculatePacingForWindow,
  buildProviderWindows,
  fetchJson,
  fetchJsonWithRetry,
  findRecentFiles,
  findJsonlFiles,
  resolveTokenPrice,
  refreshDynamicTokenPricing,
  resetDynamicTokenPricingForTest,
  setDynamicTokenPricingForTest,
  pollCodexViaCliRpc,
  noteClaudeCliAuthFailure,
};

export {
  attachSharedUsageTrackingScope,
  clearSharedUsageTrackingServicesForTesting,
  peekSharedUsageTrackingService,
} from "./sharedUsageTracking";
