import type { ProviderInstanceProvider } from "./providerInstances";
import type { SpendCapSettings } from "../spendCap";

// ---------------------------------------------------------------------------
// Usage dashboard types
// ---------------------------------------------------------------------------

export type UsageModelBreakdown = {
  provider: string;
  model: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  costEstimateUsd: number;
};

export type UsageRecentSession = {
  id: string;
  feature: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  success: boolean;
  timestamp: string;
};

export type UsageActiveSession = {
  id: string;
  feature: string;
  provider: string;
  model: string;
  startedAt: string;
  elapsedMs: number;
};

export type AggregatedUsageStats = {
  summary: {
    totalSessions: number;
    activeSessions: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalDurationMs: number;
    totalCostEstimateUsd: number;
  };
  byModel: UsageModelBreakdown[];
  recentSessions: UsageRecentSession[];
  activeSessions: UsageActiveSession[];
};

export type GetAggregatedUsageArgs = {
  since?: string | null;
  limit?: number;
};

export const ADE_USAGE_RANGE_PRESETS = ["today", "7d", "30d", "year", "all"] as const;

export type AdeUsageRangePreset = (typeof ADE_USAGE_RANGE_PRESETS)[number];

export function isAdeUsageRangePreset(value: unknown): value is AdeUsageRangePreset {
  return typeof value === "string"
    && (ADE_USAGE_RANGE_PRESETS as readonly string[]).includes(value);
}

export const ADE_USAGE_CLIENT_SURFACES = ["desktop", "mobile", "cli", "web", "api"] as const;

export type AdeUsageClientSurface = (typeof ADE_USAGE_CLIENT_SURFACES)[number];

/**
 * Reads a client surface from the wire or a stored row. Older clients and
 * brains send `tui` for the `ade` command line (the name dates from the
 * removed ADE Code terminal client); it is the same surface as `cli`.
 */
export function normalizeAdeUsageClientSurface(value: unknown): AdeUsageClientSurface | null {
  if (value === "tui") return "cli";
  return (ADE_USAGE_CLIENT_SURFACES as readonly unknown[]).includes(value)
    ? value as AdeUsageClientSurface
    : null;
}

/**
 * Scope of provider-ledger metrics.
 * - `account` — every machine on the ADE account, merged from published rollups.
 * - `machine` — every session found in the provider's local ledgers (codeburn-comparable).
 * - `project` — only sessions attributable to the current project root (cwd match).
 * GitHub and ADE-DB metrics are always project/repo scoped regardless of this value.
 *
 * The three are mutually exclusive rather than two independent axes. A project
 * normally lives on one machine, so "this project across all machines" is a
 * combination worth neither the second control nor the four states to test.
 *
 * `account` deliberately does not change the live quota windows: provider rate
 * limits are tied to the provider account, not the machine, so every machine
 * already reports the same window and splitting it per machine would imply a
 * difference that does not exist.
 */
export const ADE_USAGE_SCOPES = ["account", "machine", "project"] as const;

export type AdeUsageScope = (typeof ADE_USAGE_SCOPES)[number];

export function isAdeUsageScope(value: unknown): value is AdeUsageScope {
  return typeof value === "string" && (ADE_USAGE_SCOPES as readonly string[]).includes(value);
}

/**
 * How a provider's token counts were obtained.
 * - `exact` — provider-recorded token counts.
 * - `chars` — estimated from character length (chars/4).
 * - `distribution` — real session totals spread across calls/days (per-day values synthetic).
 * - `mixed` — some entries exact, some estimated.
 */
export type AdeUsageEstimationKind = "exact" | "chars" | "distribution" | "mixed";

export type GetAdeUsageStatsArgs = {
  preset?: AdeUsageRangePreset;
  /** Custom timestamps are widened to include the whole machine-local calendar day. */
  since?: string | null;
  /** Custom timestamps are widened to include the whole machine-local calendar day. */
  until?: string | null;
  /** Defaults to "machine" (legacy behavior). */
  scope?: AdeUsageScope;
  /**
   * Bypass the account fan-out's rate floor for this read.
   *
   * Set only by an explicit user action (the Refresh button). The floor exists
   * because an account-scoped read starts a refresh whose update causes another
   * read; a user pressing Refresh is outside that loop and must not be silently
   * suppressed merely because the page already read on mount.
   */
  force?: boolean;
};

/**
 * Where the rates behind a cost figure came from.
 *
 * `list` = models.dev (fetched or from its cache), which is authoritative;
 * `fallback` = the registry / model-manifest price for a model models.dev does
 * not list yet, or zero; `mixed` = both, across different models.
 */
export type AdeUsagePricingSource = "list" | "fallback" | "mixed";

/**
 * The billing speed of one request. Codex writes it as `service_tier`
 * (`priority` is Fast); Claude Code as `usage.speed`.
 */
export type UsageSpeed = "standard" | "fast" | "ultrafast";

/**
 * Where a cost figure's dollars went, computed on the host so every client
 * shows the same split without carrying rate tables.
 *
 * The five type fields sum to the cost. `other` is a provider-reported cost
 * that no list rate can split (a model with no public price). The two premium
 * fields are the part of the cost a faster service tier added over the
 * standard rate; they are inside the type fields, not on top of them.
 *
 * Optional everywhere it appears: a host that predates the split omits it and
 * clients hide the split rather than show zeros.
 */
export type AdeUsageCostSplit = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  other: number;
  fastPremium: number;
  ultrafastPremium: number;
};

export type AdeUsageProviderSummary = {
  provider: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  rangeCostUsd: number;
  todayCostUsd: number;
  last30dCostUsd: number;
  /** Omitted/`exact` when counts are provider-recorded. */
  estimation?: AdeUsageEstimationKind;
  /**
   * Which rate card priced this provider's tokens: the maintained public rate
   * list, ADE's built-in fallback, or both across different models.
   */
  pricingSource?: AdeUsagePricingSource;
  /** False when this provider's ledger cannot be filtered to a project (machine-only). */
  scopeSupported?: boolean;
  /** Tokens attributed to ADE-originated sessions (subset of totalTokens). */
  adeOriginatedTokens?: number;
  /** Tokens from sessions launched outside ADE (subset of totalTokens). */
  externalTokens?: number;
  /** `rangeCostUsd` split by token type and speed premium. */
  costSplit?: AdeUsageCostSplit;
};

export type AdeUsageModelSummary = {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  /** `costUsd` split by token type and speed premium. */
  costSplit?: AdeUsageCostSplit;
  /** Cache-write tokens, so a client can show cache hit rate per model. Inside `cachedTokens`. */
  cacheWriteTokens?: number;
};

export const ADE_USAGE_COST_BREAKDOWN_BY = ["chat", "lane", "account"] as const;
export type AdeUsageCostBreakdownBy = (typeof ADE_USAGE_COST_BREAKDOWN_BY)[number];

export function isAdeUsageCostBreakdownBy(value: unknown): value is AdeUsageCostBreakdownBy {
  return typeof value === "string" && (ADE_USAGE_COST_BREAKDOWN_BY as readonly string[]).includes(value);
}

export type GetAdeUsageCostBreakdownArgs = {
  by: AdeUsageCostBreakdownBy;
  preset?: AdeUsageRangePreset;
  since?: string | null;
  until?: string | null;
  /** With `by: "chat"`, only that lane's chats (the lane drill-down). */
  laneId?: string | null;
  /** Rows before the tail folds into `other`. Default 50, max 200. */
  limit?: number;
  /** What ranks the rows before that fold: cost (default) or tokens. An older host ranks by cost. */
  rankBy?: "cost" | "tokens";
};

/**
 * One chat, lane, or account in the cost breakdown. Every dollar figure is
 * from ADE's per-turn ledger, so it covers chats ADE ran on this machine.
 *
 * `costUsd` is the API-equivalent value (the turns at public list prices,
 * the one currency that compares plans with keys). `billedUsd` is what API
 * keys and routed-away accounts were actually charged; `planValueUsd` is the
 * list-price value of turns a subscription covered. A local model's turns are
 * in neither.
 */
export type AdeUsageCostBreakdownRow = {
  key: string;
  label: string;
  /** Secondary text: a chat's lane, an account's provider and plan. */
  detail?: string | null;
  laneId?: string | null;
  sessionId?: string | null;
  provider?: string | null;
  accountKind?: "subscription" | "api_key" | "local" | "unknown" | null;
  turns: number;
  totalTokens: number;
  costUsd: number;
  billedUsd: number;
  planValueUsd: number;
};

export type AdeUsageCostBreakdownTotals = Pick<AdeUsageCostBreakdownRow, "turns" | "totalTokens" | "costUsd" | "billedUsd" | "planValueUsd">;

export type AdeUsageCostBreakdown = {
  by: AdeUsageCostBreakdownBy;
  range: { since: string | null; until: string };
  /** False when this host keeps no turn ledger. */
  available: boolean;
  /** Ranked by `costUsd`, then tokens. */
  rows: AdeUsageCostBreakdownRow[];
  /** The tail past `limit`, folded into one figure. */
  other: (AdeUsageCostBreakdownTotals & { count: number }) | null;
  totals: AdeUsageCostBreakdownTotals;
};

export type GetAdeUsageModelDetailArgs = {
  provider: string;
  /** The model as `AdeUsageModelSummary.model` names it. */
  model: string;
  preset?: AdeUsageRangePreset;
  since?: string | null;
  until?: string | null;
  scope?: AdeUsageScope;
};

/** One model's day, for the detail trend. */
export type AdeUsageModelDetailDay = {
  date: string;
  costUsd: number;
  totalTokens: number;
};

/** USD per million tokens. A missing cache rate bills at the input rate. */
export type AdeUsageModelPrice = {
  input: number;
  output: number;
  cacheRead?: number | null;
  cacheWrite?: number | null;
};

export type AdeUsageModelDetail = {
  provider: string;
  model: string;
  range: { since: string | null; until: string };
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** Cache reads plus cache writes. */
  cachedTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  /** `costUsd` per million total tokens; null with no tokens. */
  costPerMillionUsd: number | null;
  /** Cache reads over the whole input side (uncached + cache read + cache write); null with no input. */
  cacheHitRate: number | null;
  costSplit?: AdeUsageCostSplit;
  daily: AdeUsageModelDetailDay[];
  /**
   * The rate ADE prices this model at now: `custom` is a price the user set,
   * `list` models.dev, `fallback` the built-in registry or zero (`unpriced`).
   */
  price: AdeUsageModelPrice & { source: "custom" | "list" | "fallback"; unpriced: boolean };
  /** The model ids this machine records the model under ("Map to" sources and the raw ids). */
  modelIds: string[];
  /** Where a "Map to" sends this model, when the user set one. */
  mapTo: string | null;
  /**
   * Model ids the user mapped onto this one. Their usage is counted here and
   * they no longer appear on their own, so this is where they are unmapped.
   * An older host omits it.
   */
  mappedFrom?: string[];
};

/** The prices and "Map to" mappings the user set on this machine. */
export type AdeUsagePriceOverrides = {
  prices: Record<string, AdeUsageModelPrice>;
  aliases: Record<string, string>;
};

export type SetAdeUsageModelPriceArgs = {
  model: string;
  /**
   * Other raw ids the same change applies to: one display name can stand for
   * several (a dated id, a `[1m]` variant). An older host ignores this.
   */
  models?: string[];
  /** Null removes the user's price, back to automatic. */
  price?: AdeUsageModelPrice | null;
  /** Null or empty removes the mapping. Mapping a model drops its own price. */
  mapTo?: string | null;
};

export type AdeUsageAgentProviderSummary = {
  provider: string;
  sessions: number;
  models: number;
  latestAt: string | null;
};

export type AdeUsageAgentModelSummary = {
  provider: string;
  model: string;
  sessions: number;
  latestAt: string | null;
};

export type AdeUsageFeatureSummary = {
  feature: string;
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  successRate: number;
};

export type AdeUsageLaneSummary = {
  laneId: string;
  laneName: string;
  sessions: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
};

export type AdeUsageActivitySummary = {
  kind: string;
  count: number;
};

export type AdeUsageClientSummary = {
  client: AdeUsageClientSurface;
  interactions: number;
  activeDays: number;
  sessions: number;
  lastActiveAt: string | null;
};

/** One provider's contribution to a single day. */
export type AdeUsageDailyProviderPoint = {
  totalTokens: number;
  /**
   * Cost of this provider's tokens for the day, at full API rates. Not money
   * spent — subscription plans bill separately.
   */
  costUsd: number;
};

export type AdeUsageDailyPoint = {
  /** Local calendar day (YYYY-MM-DD in the machine's timezone). */
  date: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Cache-read tokens for the day (provider ledgers). */
  cachedTokens?: number;
  /** Local (ADE DB / git operations) measures — never merged with GitHub values. */
  commits: number;
  prs: number;
  insertions: number;
  deletions: number;
  filesChanged: number;
  sessions: number;
  durationMs?: number;
  interactions?: number;
  clients?: Partial<Record<AdeUsageClientSurface, number>>;
  /**
   * Per-provider split of this day's tokens and cost, keyed by provider id.
   *
   * The flat `totalTokens` above answers "how much", but the daily chart plots
   * one series per provider, which cannot be recovered from a sum. Optional
   * because hosts predating this field still report the flat totals, and the
   * chart falls back to a single combined series rather than rendering empty.
   */
  byProvider?: Record<string, AdeUsageDailyProviderPoint>;
  /** GitHub-reported measures for the same day, kept separate from local ones. */
  githubCommits?: number;
  githubPrs?: number;
  githubAdditions?: number;
  githubDeletions?: number;
};

/**
 * The signed-in GitHub user's contribution calendar (the green squares on
 * their profile): every day of the last year, across every repository, as
 * GitHub counts it. Machine-level: read with this machine's `gh` login.
 */
export type GithubContributionCalendar = {
  /** GitHub's own total for the year. */
  total: number;
  /** One entry per day, oldest first; `date` is YYYY-MM-DD. */
  days: Array<{ date: string; count: number }>;
  fetchedAt: string;
};

/** GitHub-scoped activity, reported separately from local activity (never max-merged). */
export type AdeUsageGithubActivity = {
  commits: number;
  prsTracked: number;
  prsOpen: number;
  prsMerged: number;
  prsClosed: number;
  prAdditions: number;
  prDeletions: number;
};

/** Current-project ADE DB / git-operation activity, reported separately from GitHub. */
export type AdeUsageLocalActivity = {
  commits: number;
  pushOperations: number;
  prLandings: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
};

export type AdeUsageStats = {
  generatedAt: string;
  /** Scope the provider-ledger metrics were computed at. Absent = machine (legacy hosts). */
  scope?: AdeUsageScope;
  range: {
    preset: AdeUsageRangePreset;
    since: string | null;
    until: string;
  };
  summary: {
    totalTokens: number;
    tokenTotalSource: "provider_logs" | "ade_db" | "combined";
    observedProviderTokens: number;
    observedProviderInputTokens: number;
    observedProviderOutputTokens: number;
    observedProviderCachedTokens: number;
    observedProviderCostRangeUsd: number;
    observedProviderCost30dUsd: number;
    observedProviderCostTodayUsd: number;
    adeRuntimeTokens?: number;
    adeRuntimeInputTokens?: number;
    adeRuntimeOutputTokens?: number;
    adeRuntimeCachedTokens?: number;
    adeRuntimeCostRangeUsd?: number;
    adeRuntimeCost30dUsd?: number;
    adeRuntimeCostTodayUsd?: number;
    adeTotalTokens?: number;
    adeTotalCostRangeUsd?: number;
    trackedAdeTokens?: number;
    trackedAdeInputTokens?: number;
    trackedAdeOutputTokens?: number;
    trackedAdeCalls?: number;
    trackedAdeDurationMs?: number;
    workerTokens?: number;
    workerCostUsd?: number;
    chatSessions?: number;
    terminalSessions?: number;
    /**
     * Account scope only: true when the session counts leave out a machine
     * that used a model in the range but runs an ADE too old to report them,
     * so the numbers are a floor ("12+"), not the total.
     */
    sessionCountsPartial?: boolean;
    activeLanes?: number;
    lanesCreated?: number;
    lanesArchived?: number;
    lanesDeleted?: number;
    commitsCreated: number;
    pushOperations: number;
    prLandings: number;
    prsTracked: number;
    prsOpen: number;
    prsMerged: number;
    prsClosed: number;
    prAdditions: number;
    prDeletions: number;
    filesChanged: number;
    insertions: number;
    deletions: number;
    artifactsCaptured?: number;
    automationRuns?: number;
    workerRuns?: number;
    totalInteractions?: number;
    activeDays?: number;
    currentStreakDays?: number;
    longestStreakDays?: number;
    longestSessionMs?: number;
  };
  /**
   * GitHub vs local activity as separate labeled groups. When present, the UI
   * must prefer these over the legacy max-merged summary fields.
   */
  githubActivity?: AdeUsageGithubActivity;
  localActivity?: AdeUsageLocalActivity;
  providers: AdeUsageProviderSummary[];
  models: AdeUsageModelSummary[];
  adeProviders?: AdeUsageProviderSummary[];
  adeModels?: AdeUsageModelSummary[];
  agentProviders?: AdeUsageAgentProviderSummary[];
  agentModels?: AdeUsageAgentModelSummary[];
  features?: AdeUsageFeatureSummary[];
  lanes?: AdeUsageLaneSummary[];
  activities?: AdeUsageActivitySummary[];
  clients?: AdeUsageClientSummary[];
  daily: AdeUsageDailyPoint[];
  github: {
    repo: string | null;
    available: boolean;
    lastFetchedAt: string | null;
    error: string | null;
  };
  sourceNotes?: string[];
  /**
   * When the loaded copy of the public rate list was fetched. Null = none is
   * loaded, so every cost here came from the built-in fallback table.
   */
  pricingUpdatedAt?: string | null;
  freshness?: {
    state: "fresh" | "refreshing" | "stale";
    providerUpdatedAt: string | null;
    githubUpdatedAt: string | null;
  };
  /**
   * Which machines contributed to an `account`-scoped result, and how well.
   * Optional so a host predating account scope still returns a valid payload —
   * the UI then shows the single-machine numbers with no machine list.
   */
  machines?: AdeUsageMachineContribution[];
  /**
   * Per-machine live quota readings, for the pooled cross-environment limits.
   *
   * Optional and additive: a host that predates pooling omits it, and every
   * client reads that as "no live limits to pool". These readings are the
   * in-memory side channel from each machine's rollup; they never enter the
   * CRR-replicated rollup store.
   */
  liveQuota?: { environments: AdeUsageLiveEnvironment[] };
};

/**
 * One machine's live quota reading, for the pooled limits view.
 *
 * `windows` and `accounts` are exactly what that machine's `UsageSnapshot`
 * carried — the accounts the windows are attributed to travel with them, so a
 * reader can pool by account identity across machines.
 */
export type AdeUsageLiveEnvironment = {
  machineKey: string;
  label: string;
  platform: string | null;
  isLocal: boolean;
  state: AdeUsageMachineState;
  windows: UsageWindow[];
  accounts: UsageAccount[];
};

// ---------------------------------------------------------------------------
// Account-wide (multi-machine) usage merge
// ---------------------------------------------------------------------------

/**
 * How one machine ended up in (or out of) an account-scoped total.
 *
 * - `live`    — refreshed directly from the machine while the page was open.
 * - `rollup`  — counted from the machine's last published daily rollup.
 * - `stale`   — counted from a rollup older than the freshness horizon. Still
 *               in the totals; the UI should say the numbers lag.
 * - `deduped` — excluded because another machine reads the same transcript
 *               source (synced home directory, shared mount). Counting both
 *               would double every token.
 * - `failed`  — reported nothing usable. Missing from the totals, never an
 *               error that empties the page.
 */
export type AdeUsageMachineState = "live" | "rollup" | "stale" | "deduped" | "failed";

export type AdeUsageMachineContribution = {
  machineKey: string;
  /** Best available display label (custom name, then hostname, then key). */
  label: string;
  platform: string | null;
  /** True for the machine that produced this response. */
  isLocal: boolean;
  state: AdeUsageMachineState;
  /** When this machine's counted data was captured. */
  lastReportedAt: string | null;
  /** Machine key this one was deduped against, when `state` is "deduped". */
  dedupedAgainstMachineKey?: string | null;
  /** Tokens this machine contributed to the merged range total (0 when excluded). */
  totalTokens: number;
  /** Cost this machine contributed to the merged range total (0 when excluded). */
  costUsd: number;
  /** Log-free reason for `failed`/`stale`, safe to show. */
  message?: string | null;
};

/** One day × provider × model aggregate row. Never a transcript record. */
export type AdeUsageRollupRow = {
  /** Local calendar day, YYYY-MM-DD. */
  date: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  calls: number;
  /**
   * `costUsd` split by token type and speed premium. Carried only on a live
   * rollup response; the replicated rollup table does not store it, so a row
   * read from it arrives without one and the merge drops the split for every
   * summary that row feeds rather than show a partial one.
   */
  costSplit?: AdeUsageCostSplit;
};

/**
 * Identity of the transcript files a machine read.
 *
 * Two machines that mount the same home directory read the same marker id
 * (`sourceId`, written into that directory so it travels with the files) and
 * fold the same paths into the same `roots`.
 *
 * The rule the merge applies (`isSameTranscriptSource`): when both sides carry
 * a marker, equal ids are the same source and different ids are not — full
 * stop. When either side has no marker, the folded `roots` must match exactly.
 *
 * A marker is a file, so a disk image or a restored backup hands two genuinely
 * separate machines the same id and they merge, under-counting. That is a
 * deliberate trade for a rule with no moving parts, and it shows up in the
 * machine list rather than silently — see `accountUsageSource.ts`.
 */
export type AdeUsageTranscriptSource = {
  /** Marker id read from the transcript home, or null when unavailable. */
  sourceId: string | null;
  /**
   * sha256 digests of the comparison-normalized transcript roots, sorted.
   * Digested, not raw: no absolute path leaves the machine that scanned it.
   */
  roots: string[];
};

/** A machine's compact, self-describing contribution to account totals. */
export type AdeUsageRollup = {
  /** Rollup wire version. Bump when the row shape changes meaning. */
  version: 1;
  machineKey: string;
  label: string;
  platform: string | null;
  /** When the underlying ledger scan produced these rows. */
  capturedAt: string;
  source: AdeUsageTranscriptSource;
  rows: AdeUsageRollupRow[];
  /**
   * Live quota windows and their accounts, for a peer's pooled cross-machine
   * limits view.
   *
   * An **in-memory side channel only**: unlike `rows`, this is never written to
   * the CRR-replicated `usage_machine_rollups` — it changes every poll, and
   * storing it would churn the CRR clock and reopen the self-feeding refresh
   * loop the store's no-op detection exists to prevent. `applyAccountRollups`
   * strips it before `publish`.
   */
  windows?: UsageWindow[];
  accounts?: UsageAccount[];
  /**
   * The machine's chats, shells, commits and PRs per day, one entry per
   * project database it read. Absent means the machine's ADE predates it,
   * so its share is unknown (not zero). Stored, unlike `windows`: it rides
   * the meta row's retired `source_window` column, which every build since
   * the table exists has and none reads.
   */
  activity?: AdeUsageRollupActivity;
};

/** One day of one project database: chats, shells, commits, PRs. */
export type AdeUsageActivityDay = [chats: number, shells: number, commits: number, prs: number];

/**
 * A project database's counts on one machine.
 *
 * `id` names the database, not the machine: it is the database's oldest
 * `projects` row id, which every replica of one synced database shares. Two
 * machines that report the same `id` hold copies of the same sessions, so the
 * merge takes the larger count per day instead of adding them up. `scope` is
 * a digest of the folder this machine reads the database from; it is only the
 * publishing machine's own bookkeeping (which entry a re-read replaces).
 */
export type AdeUsageActivityDatabase = {
  id: string;
  scope: string;
  /** Local day key → counts. A deleted lane's counts sit on its last active day. */
  days: Record<string, AdeUsageActivityDay>;
};

export type AdeUsageRollupActivity = {
  version: 1;
  dbs: AdeUsageActivityDatabase[];
};

// ---------------------------------------------------------------------------
// Live quota tracking types (Claude/Codex API windows plus local runtime cost scans)
// ---------------------------------------------------------------------------

export type UsageProvider = "claude" | "codex" | "cursor" | "copilot" | "grok" | "opencode" | "kimi" | "muse" | "antigravity";

/**
 * Providers the live-quota poller can publish. History-only providers stay off
 * this list. Antigravity's reading is agy's own headless `/usage`, read only
 * while a usage surface is on screen (`antigravityLiveQuota.ts`).
 */
export const LIVE_QUOTA_PROVIDERS = [
  "claude",
  "codex",
  "cursor",
  "copilot",
  "grok",
  "opencode",
  "kimi",
  "muse",
  "antigravity",
] as const satisfies readonly UsageProvider[];

/**
 * Providers whose limits DAEX reads only some of the time, and where the
 * person reads them otherwise.
 *
 * Antigravity: its ACP server reports no usage, so DAEX runs agy's own
 * `/usage` and `/credits` headless (Google's terms, section 6, permit the CLI
 * in headless mode and from another harness). When that read fails, or agy is
 * not downloaded or has no account quota (a key sign-in), the limits popover
 * shows `where` and `links` instead of an error. With a reading it shows
 * `more` under the bars. The heading's link is the provider's
 * `USAGE_PROVIDER_ACCOUNT_URLS` entry.
 */
export const USAGE_READ_ELSEWHERE: Partial<Record<UsageProvider, {
  where: string;
  links: ReadonlyArray<{ label: string; url: string }>;
  more: { label: string; url: string };
}>> = {
  antigravity: {
    where: "See your limits in Antigravity under Settings › Models, or run /usage in agy.",
    links: [
      { label: "Plans and limits", url: "https://antigravity.google/docs/plans" },
      { label: "The /usage command", url: "https://antigravity.google/docs/cli/commands/usage" },
    ],
    more: { label: "More on Google's page", url: "https://antigravity.google/docs/plans" },
  },
};

export type UsageWindowType = "five_hour" | "weekly" | "monthly" | "weekly_oauth_apps" | "weekly_cowork";

export type UsageWindow = {
  provider: UsageProvider;
  windowType: UsageWindowType;
  /**
   * Which account's quota this reading is. Matches a `UsageAccount.id` in the
   * same snapshot. Omitted by hosts that predate account attribution, which the
   * clients read as "the one account this provider has here".
   */
  accountId?: string;
  modelBreakdown?: Record<string, number>;
  /** Exact request meter when the provider exposes counts (e.g. Copilot premium requests). */
  usedCount?: number;
  entitlementCount?: number;
  unlimited?: boolean;
  percentUsed: number;
  resetsAt: string;
  resetsInMs: number;
  windowDurationMs?: number;
  /** Pace of this specific window (ahead/behind a steady burn). Computed per-window. */
  pacing?: UsagePacing;
  /**
   * When a live poll last read this window. A carried-forward window keeps the
   * time it was really read, so two machines' readings of one login can be
   * told apart by age per account, not by the provider's last poll.
   */
  readAt?: string;
};

export type UsagePacingStatus =
  | "far-behind"
  | "behind"
  | "slightly-behind"
  | "on-track"
  | "slightly-ahead"
  | "ahead"
  | "far-ahead";

export type UsagePacing = {
  status: UsagePacingStatus;
  /** Projected usage % at the end of the tracked quota window. */
  projectedWeeklyPercent: number;
  /** % of the tracked quota window that has elapsed. */
  weekElapsedPercent: number;
  /** Expected usage % at this point if usage were perfectly linear */
  expectedPercent: number;
  /** Actual - expected (positive = using faster than pace) */
  deltaPercent: number;
  /** Hours until 100% at current rate, null if rate is ~0 */
  etaHours: number | null;
  /** Whether current rate will last until the tracked reset */
  willLastToReset: boolean;
  /** Hours until the tracked window resets */
  resetsInHours: number;
};

export type UsagePacingByProvider = Partial<Record<UsageProvider, UsagePacing>>;

/**
 * Per-provider freshness/health for the most recent poll. Lets the UI keep
 * showing last-good numbers while signalling a quiet retry, instead of wiping
 * data and surfacing a raw error string.
 *
 * - `ok`       — this poll returned fresh windows.
 * - `stale`    — this poll failed, but we are still showing carried-forward data.
 * - `unauthed` — no credentials for this provider (sign-in required).
 * - `error`    — this poll failed and there is no prior data to fall back to.
 */
export type UsageProviderState = "ok" | "stale" | "unauthed" | "error";

export type UsageProviderSource = "oauth" | "http" | "cli";

export type UsageProviderErrorKind =
  | "auth"
  | "forbidden"
  | "conflict"
  | "rate_limited"
  | "timeout"
  | "network"
  | "invalid_response"
  | "unavailable"
  | "unknown";

export type UsageProviderStatus = {
  state: UsageProviderState;
  /** ISO timestamp of the last poll that returned real windows, if any. */
  lastSuccessAt: string | null;
  /** Provider source that produced the displayed windows. */
  source?: UsageProviderSource;
  /** ISO timestamp of the data currently being displayed. */
  updatedAt?: string | null;
  /** ISO timestamp of the most recent attempted refresh. */
  lastAttemptAt?: string | null;
  /** Typed failure classification for stale/error/unauthed states. */
  errorKind?: UsageProviderErrorKind;
  /** ISO timestamp before which automatic refresh should remain backed off. */
  nextRetryAt?: string | null;
  /** Friendly, log-free reason for a non-ok state (e.g. "Couldn't reach Claude"). */
  message?: string;
  /**
   * Email of the account these windows belong to, when the provider records one
   * locally (Codex `auth.json` id_token, Claude `.claude.json` oauthAccount).
   * Absent when unknown — clients must not guess.
   */
  accountEmail?: string;
  /** Subscription the account is on, e.g. "ChatGPT Pro" or "Claude Max". */
  accountPlan?: string;
  /**
   * Provider-hosted limits page for this account, stamped by the host so every
   * client (desktop, iOS, web) opens the same URL from one source.
   */
  accountUrl?: string;
};

export type UsageProviderStatusMap = Partial<Record<UsageProvider, UsageProviderStatus>>;

export type CostTokenBreakdown = {
  input: number;
  output: number;
  cached: number;
  cacheWrite?: number;
  costUsd?: number;
  costSplit?: AdeUsageCostSplit;
  /** Model requests behind these tokens; absent when the ledger does not record them. */
  calls?: number;
};

export type CostSnapshot = {
  provider: string;
  last30dCostUsd: number;
  todayCostUsd: number;
  costUsdByPreset?: Partial<Record<AdeUsageRangePreset, number>>;
  tokenBreakdown: Record<string, CostTokenBreakdown>;
  tokenBreakdownByPreset?: Partial<Record<AdeUsageRangePreset, Record<string, CostTokenBreakdown>>>;
  dailyTokenBreakdownByPreset?: Partial<Record<AdeUsageRangePreset, Record<string, Record<string, CostTokenBreakdown>>>>;
  dailyTokensByPreset?: Partial<Record<AdeUsageRangePreset, Record<string, number>>>;
  /** How this provider's token counts were obtained. Omitted = exact. */
  estimation?: AdeUsageEstimationKind;
  /** Which rate card priced this provider's models. */
  pricingSource?: AdeUsagePricingSource;
  /** False when this ledger cannot be filtered to a project scope. */
  scopeSupported?: boolean;
  /** Tokens attributed to ADE-originated sessions, by preset. */
  adeOriginatedTokensByPreset?: Partial<Record<AdeUsageRangePreset, number>>;
  /** Tokens attributed to ADE-originated sessions by local day, by preset. */
  adeOriginatedDailyTokensByPreset?: Partial<Record<AdeUsageRangePreset, Record<string, number>>>;
};

export type ExtraUsage = {
  provider: UsageProvider;
  isEnabled: boolean;
  usedCreditsUsd: number;
  monthlyLimitUsd: number;
  utilization: number | null;
  currency: string;
};

export type UsageProviderMessage = {
  provider: UsageProvider;
  id: string;
  kind: "headline" | "announcement" | "unknown";
  message: string;
  createdAt?: string | null;
};

/**
 * One provider account the snapshot has readings for.
 *
 * Accounts are pooled by email so the same login seen from two machines is one
 * account with two `machines` entries, not two columns of the same numbers.
 * Today a machine has exactly one account per provider (Codex and Claude each
 * resolve a single `CODEX_HOME`/`CLAUDE_CONFIG_DIR` per process) and quota is
 * polled locally, so a snapshot normally carries one account per provider with
 * one machine. The shape is the pooled one regardless, so a fan-out can fill it
 * without moving the clients.
 */
export type UsageAccountMachine = {
  /** Account-directory machine key, when the reading came from the directory. */
  machineKey?: string;
  /** Human label for the machine that polled this account. */
  label: string;
  /** ISO timestamp of that machine's most recent successful reading. */
  checkedAt?: string;
};

export type UsageAccount = {
  /**
   * Stable within a snapshot.
   *
   * For the providers that can hold several local logins (`claude`, `codex`)
   * this is `<provider>:<instanceId>` — the ADE provider account the reading
   * came from, which is the only identity that stays stable when two logins
   * share an email or a login has no readable email at all. Providers with one
   * identity per machine keep the older `<provider>:<email>` / `<provider>:local`
   * shape.
   */
  id: string;
  provider: UsageProvider;
  email?: string;
  plan?: string;
  /**
   * The ADE provider account ("instance") this reading came from.
   *
   * Optional and additive: absent on providers that have exactly one local
   * identity, and on hosts that predate provider accounts. `id` already encodes
   * it, but the clients need the bare id to line a usage row up with the
   * account row in Settings without re-parsing a composite key.
   */
  instanceId?: string;
  /** The account's user-facing name, e.g. "Default" or "Work". */
  label?: string;
  /** `#rrggbb` the user picked to tell their accounts apart. */
  accentColor?: string;
  /** Every machine reporting this account, freshest first. */
  machines: UsageAccountMachine[];
  /**
   * Provider-hosted limits page, from the shared URL source.
   *
   * Unprefixed: on a type already called `UsageAccount`, `accountUrl` repeats
   * the noun — and it repeated it on only one of three fields, which is what
   * made `email`/`plan`/`accountUrl` read as three different provenances.
   */
  url?: string;
  /**
   * Banked reset credits for this account, when the provider grants them and
   * the host tracks them.
   *
   * Optional and additive: a host that does not know about reset credits omits
   * it, and every client reads that as "no credit to spend", which is what the
   * absence of the field means. `availableCount` is what the clients gate the
   * spend action on; `nextExpiresAt` is when the soonest credit lapses.
   *
   * `groups` says what each banked reset does, one entry per kind ("Fable
   * reset · 3"), including the ones that cannot be spent right now and why.
   * Optional: an older host omits it and a client falls back to the count.
   */
  resetCredits?: UsageResetCredits;
  /**
   * The other machine that holds `resetCredits`, when this machine cannot read
   * the login's credits itself (its login expired, or it is signed in only
   * there). A spend uses the credit on that machine, with that machine's
   * id for the account. Absent when the credits are this machine's own.
   */
  resetCreditsOn?: { machineKey: string; label: string; accountId: string };
  /**
   * Why this account has no fresh numbers, when the polling host knows.
   *
   * Set only while the provider is throttling the usage check AND the account
   * has no unexpired window to show: a carried reading still answers the
   * question the row exists to answer, but "No usage yet" for an account the
   * provider just 429'd reads as a broken account.
   *
   * `message` is the host's STATE ("Rate-limited"), not a finished sentence;
   * the retry phrase and countdown belong to the client, which is the only side
   * that knows "now". `nextRetryAt` is when the host will ask again. Local to
   * the polling machine — a peer's notice describes the peer's attempt, so it
   * never travels in a rollup.
   */
  notice?: { message: string; nextRetryAt?: string };
  /**
   * What this machine's stored login for the account can do, from its last poll.
   *
   * - `ok`: a live token.
   * - `expired`: the token expired. The provider CLI refreshes it the next time
   *   it runs on this account, so the account can still take a chat.
   * - `signed_out`: no usable login. The account cannot take a chat until the
   *   user signs in again, even when old windows still show room.
   *
   * Absent until a poll has read the account, and on providers with one login.
   * Local to the polling machine, like `notice`.
   */
  login?: UsageAccountLogin;
  /**
   * The other machine whose reading these windows are, when this machine's own
   * was missing, expired, or older. Quota belongs to the login, not the
   * machine, so a fresher reading anywhere on the ADE account is the truth.
   * Absent when the windows are this machine's own reading.
   */
  readingFrom?: { machineKey: string; label: string; checkedAt?: string };
  /**
   * The login is signed in on another machine on the ADE account but not on
   * this one. Shown so every account's room is in one place; it cannot take a
   * chat here, so smart balance never picks it.
   */
  notSignedInHere?: boolean;
};

export type UsageAccountLogin = "ok" | "expired" | "signed_out";

/**
 * What one banked reset refills, in Claude Code's own four names.
 *
 * - `session`: the 5-hour limit.
 * - `weekly`: the weekly limit.
 * - `fable`: gives back what Fable used on the weekly limit, and refills
 *   Fable's own allowance. It does not reset the whole week.
 * - `full`: every limit (a Codex reset credit is one of these).
 */
export type UsageResetCreditKind = "session" | "weekly" | "fable" | "full";

/**
 * Why a banked reset cannot be spent right now. Claude's reason vocabulary,
 * with the per-model "blocked" reasons folded into `blocked_model`.
 */
export type UsageResetCreditBlock =
  | "cooldown"
  | "blocked_five_hour"
  | "blocked_seven_day"
  | "blocked_model"
  | "blocked_other"
  | "cannot_clear"
  | "needs_limit"
  | "paused"
  | "unavailable";

/** The banked resets of one kind on one account. */
export type UsageResetCreditGroup = {
  kind: UsageResetCreditKind;
  /** Resets of this kind left. */
  count: number;
  /** When the soonest of them lapses. */
  expiresAt?: string;
  /**
   * How much one reset gives back right now: the used percent of the limit it
   * refills (for `fable`, Fable's share of the weekly limit). Absent when the
   * provider does not say.
   */
  givesBackPercent?: number;
  /** Absent when a reset of this kind can be spent now. */
  blocked?: UsageResetCreditBlock;
  /**
   * For a kind that can be spent now: how many of `count` cannot (paused, or
   * not usable yet). Absent when none wait. A blocked kind waits whole.
   */
  waiting?: number;
  /**
   * The provider spends resets in its own order; this is the kind a spend
   * uses next. At most one group has it.
   */
  next?: boolean;
};

export type UsageResetCredits = {
  availableCount: number;
  nextExpiresAt?: string;
  groups?: UsageResetCreditGroup[];
};

/** Why a pick was not a quota-based decision (one login, no readings, every login gone, every account blocked). */
export type AccountBalanceSkipReason =
  | "one_account"
  | "no_usage_data"
  | "all_signed_out"
  | "all_full";

/**
 * A reason smart balance cannot do its job, shown in the top bar.
 *
 * - `signed_out`: an account ADE lists as signed in has no usable login, so
 *   balance skips it. The fix is to sign that account in again.
 * - `no_usage_data`: the last new chat found no quota readings, so it stayed
 *   on the default account.
 * - `error`: the last balance decision threw.
 *
 * Present only while smart balance is on for the provider.
 */
export type AccountBalanceIssue = {
  provider: ProviderInstanceProvider;
  kind: "signed_out" | "no_usage_data" | "error";
  /** Short text for the pill, e.g. "Claude account 90 signed out". */
  title: string;
  /** One or two sentences for the tooltip and the log. */
  detail: string;
  /** The provider accounts the issue is about. */
  instanceIds?: string[];
  at: string;
};

/**
 * What spending a reset credit did, said once for every client.
 *
 * `status` is the outcome the UI phrases; `message` is a host sentence for the
 * cases the status vocabulary does not cover (an older host that cannot spend
 * credits at all). A client that gets neither treats it as a plain failure —
 * never as a success, because a fake "reset applied" is worse than an error.
 */
export type UsageResetCreditStatus =
  | "reset"
  | "nothingToReset"
  | "noCredit"
  | "alreadyRedeemed"
  | "failure";

export type UsageResetCreditResult = {
  ok: boolean;
  status?: UsageResetCreditStatus;
  message?: string;
};

export type UsageSnapshot = {
  windows: UsageWindow[];
  /** Accounts the windows belong to, pooled by email. Omitted by older hosts. */
  accounts?: UsageAccount[];
  /** Codex account-level spend control state. Omitted when the server does not report it. */
  spendControlReached?: boolean;
  pacing: UsagePacing;
  pacingByProvider?: UsagePacingByProvider;
  /** Per-provider freshness/health for the latest poll (drives quiet-retry UI). */
  providerStatus?: UsageProviderStatusMap;
  providerMessages?: UsageProviderMessage[];
  /** Problems that stop smart balance from spreading chats. Omitted when there are none. */
  balanceIssues?: AccountBalanceIssue[];
  /**
   * Where smart balance would send a new chat right now, per provider with it
   * on and a real choice to make. Omitted when no provider has one.
   */
  balanceNext?: Array<{ provider: ProviderInstanceProvider; instanceId: string }>;
  costs: CostSnapshot[];
  /** Local runtime usage that can be attributed specifically to ADE-originated sessions. */
  adeCosts?: CostSnapshot[];
  extraUsage: ExtraUsage[];
  /** Per-provider daily token usage for the last 7 calendar days, oldest first. */
  dailyUsage7d?: Partial<Record<UsageProvider, number[]>>;
  /** ISO timestamp of the last poll that included local cost/history scans. */
  costsLastPolledAt?: string;
  lastPolledAt: string;
  errors: string[];
  /**
   * Producer-stamped ordering. `producerId` identifies the service instance that
   * built the snapshot; `seq` increases by one on every snapshot that instance
   * emits or returns. Consumers order by seq only within one producerId; a
   * snapshot from a different producer is always accepted. Optional only for
   * snapshots read from an older on-disk cache.
   */
  revision?: { producerId: string; seq: number };
};

// ---------------------------------------------------------------------------
// Budget cap types for shared automation usage enforcement
// ---------------------------------------------------------------------------

export type BudgetCapScope =
  | "global"
  | "automation-rule";

export type BudgetCapType =
  | "weekly-percent"
  | "five-hour-percent"
  | "usd-per-run"
  | "usd-per-day";

export type BudgetCapAction = "pause" | "warn" | "block";

export type BudgetCapProvider = "claude" | "codex" | "any";

export type BudgetCap = {
  id: string;
  scope: BudgetCapScope;
  scopeId?: string;
  capType: BudgetCapType;
  provider: BudgetCapProvider;
  limit: number;
  action: BudgetCapAction;
};

export type BudgetCheckResult = {
  allowed: boolean;
  reason?: string;
  remainingPercent?: number;
  remainingUsd?: number;
  warnings: string[];
};

export type BudgetCheckContext = {
  /** Usage records for `usd-per-run` are keyed to the active run, not the rule. */
  runScopeId?: string | null;
};

export type BudgetCheckArgs = {
  scope: BudgetCapScope;
  scopeId?: string;
  provider: BudgetCapProvider;
  runScopeId?: string | null;
};

export type BudgetUsageRecord = {
  id: string;
  scope: BudgetCapScope;
  scopeId: string;
  provider: string;
  tokensUsed: number;
  costUsd: number;
  weekKey: string;
  recordedAt: string;
};

export type BudgetPreset = "conservative" | "maximize" | "fixed";

export type BudgetCapConfig = {
  refreshIntervalMin?: number;
  budgetCaps?: Array<{
    scope: BudgetCapScope;
    scopeId?: string;
    capType: BudgetCapType;
    provider: BudgetCapProvider;
    limit: number;
    action: BudgetCapAction;
  }>;
  alertAtWeeklyPercent?: number;
  preset?: BudgetPreset;
  /**
   * This computer's own cap in the new shape (`shared/spendCap.ts`), for a
   * folder with no GitHub repository or while signed out. The fields above
   * are the old cap, kept as written for older versions.
   */
  spendCap?: SpendCapSettings;
};

// ---------------------------------------------------------------------------
// Provider-hosted limits pages
// ---------------------------------------------------------------------------

/**
 * The single source for "open my limits on the provider's site".
 *
 * Desktop reads it directly; iOS and the web client receive it on
 * `UsageProviderStatus.accountUrl` rather than keeping a second copy, so a URL
 * change lands everywhere at once.
 */
export const USAGE_PROVIDER_ACCOUNT_URLS: Partial<Record<UsageProvider, string>> = {
  claude: "https://claude.ai/new#settings/usage",
  codex: "https://chatgpt.com/codex/cloud/settings/analytics#usage",
  cursor: "https://cursor.com/dashboard?tab=usage",
  copilot: "https://github.com/settings/copilot",
  grok: "https://grok.com",
  opencode: "https://opencode.ai",
  antigravity: "https://antigravity.google/docs/plans",
};

export function usageProviderAccountUrl(provider: UsageProvider): string | undefined {
  return USAGE_PROVIDER_ACCOUNT_URLS[provider];
}
