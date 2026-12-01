import type { AdeDb } from "../state/kvDb";
import type { Logger } from "../logging/logger";
import type {
  BudgetCapScope,
  BudgetCapProvider,
  BudgetCheckResult,
  BudgetCheckContext,
  BudgetCapConfig,
  UsageSnapshot
} from "../../../shared/types/usage";
import type { AdeTurnUsageRecord } from "../../../shared/types/turnUsage";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import {
  SPEND_CAP_SETTING_KEY,
  deviceTimeZone,
  formatUsd,
  isDollarKind,
  normalizeBudgetCapConfig,
  normalizeSpendCapSettings,
  percentWindowOf,
  roundUsd,
  spendCapFromLegacy,
  spendCapProviderLabel,
  spendPeriodStart,
  stricterSpendCaps,
  turnSpendUsd,
  type SpendCapCounts,
  type SpendCapRule,
  type SpendCapSettings,
} from "../../../shared/spendCap";
import type { SpendCapAccount, SpendSumsView, SpendTotalsView } from "./spendCapAccount";
import { BRAND } from "../../../shared/brand";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** ISO week key: "2026-W10" */
function currentWeekKey(now = new Date()): string {
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Service types
// ---------------------------------------------------------------------------

type ProjectConfigService = {
  get(): { local: { usage?: BudgetCapConfig; [k: string]: unknown }; shared?: Record<string, unknown>; [k: string]: unknown };
  save(candidate: { shared?: Record<string, unknown>; local?: Record<string, unknown> }): { local?: Record<string, unknown> };
};

type UsageTrackingService = {
  getUsageSnapshot(): UsageSnapshot | null;
};

/**
 * Where the account cap and its counted dollars come from, on a brain that
 * has an account. Absent (DAEX in-process with no brain): only this
 * computer's cap applies.
 */
export type SpendCapAccountSource = {
  /** One cached account settings row (`accountSettingsStore.get`); undefined when absent. */
  readSetting(scope: string, key: string): unknown;
  /** Writes one row (the one-time move of the old cap). */
  writeSetting(scope: string, key: string, value: unknown): unknown;
  /** True while an account is signed in on this brain. */
  signedIn(): boolean;
  /** The signed-in account's user id, for the once-per-account move. */
  accountUserId(): string | null;
  /** The project's repository keys; null with no GitHub origin. */
  repositoryKeys(): RepositoryKeys | null;
  /** The machine's counted dollars (`spendCapAccount.ts`); null when not installed. */
  spend(): SpendCapAccount | null;
  /** This computer's name, for the moved cap's note. */
  computerName?(): string | null;
};

/** The turn ledger's read, for this computer's own dollars of a folder with no account cap. */
export type SpendCapLedgerReader = {
  readTurns(args?: { sinceMs?: number }): Promise<AdeTurnUsageRecord[]>;
};

/** Who is about to spend. */
export type SpendCapSurface = "chat" | "automation" | "cli";

/** How the next turn will bill, as far as the caller knows. */
export type SpendCapBilling = "pay_per_use" | "plan" | "unknown";

export type SpendCapCheckArgs = {
  surface: SpendCapSurface;
  /** The provider id, or `any` when the caller does not know it yet. */
  provider: string;
  billing?: SpendCapBilling;
  automationRuleId?: string | null;
  /** How long a check may wait for the account's totals (default 1.5 s). */
  waitMs?: number;
};

export type SpendCapDecision = {
  action: "allow" | "warn" | "block";
  /** One plain sentence for the person; null with `allow`. */
  message: string | null;
  /** The cap and period that decided it, so a warning shows once per cap per period. */
  noticeKey: string | null;
  /** Where the cap came from: the account, this computer, or none. */
  capSource: "account" | "computer" | "none";
};

/** A cap rule as the check reads it: the rule and what it counts. */
type HeldRule = SpendCapRule & { counts: SpendCapCounts };

export type BudgetCapService = ReturnType<typeof createBudgetCapService>;

const LEDGER_CACHE_MS = 30_000;

/** The kv key that says this computer's old cap moved for one account and repository. */
const movedMarker = (userId: string, repoKey: string): string => `spend_cap.moved:${userId}:${repoKey}`;

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createBudgetCapService({
  db,
  logger,
  projectConfigService,
  usageTrackingService,
  projectRoot = null,
  account = null,
  ledger = null,
  now = Date.now,
}: {
  db: AdeDb;
  logger: Logger;
  projectConfigService: ProjectConfigService;
  usageTrackingService?: UsageTrackingService;
  /** This project's folder, to count this computer's own turns of it. */
  projectRoot?: string | null;
  account?: SpendCapAccountSource | null;
  ledger?: SpendCapLedgerReader | null;
  now?: () => number;
}) {
  // ------------------------------------------------------------------
  // Config reading
  // ------------------------------------------------------------------

  function readConfig(): BudgetCapConfig {
    try {
      const snapshot = projectConfigService.get();
      return normalizeBudgetCapConfig(snapshot.local?.usage) ?? {};
    } catch {
      return {};
    }
  }

  /** The repository keys while an account cap applies (signed in, a GitHub project); else null. */
  function accountKeys(): RepositoryKeys | null {
    if (!account) return null;
    try {
      if (!account.signedIn()) return null;
      return account.repositoryKeys();
    } catch {
      return null;
    }
  }

  /** The project's account row: the first of the repository's keys that holds one. */
  function readProjectRow(keys: RepositoryKeys): SpendCapSettings | null {
    for (const scope of keys.read) {
      const value = account?.readSetting(scope, SPEND_CAP_SETTING_KEY);
      if (value !== undefined) return normalizeSpendCapSettings(value);
    }
    return null;
  }

  type ActiveCaps = {
    rules: HeldRule[];
    timeZone: string;
    source: "account" | "computer" | "none";
    /** Where the dollars come from: the account's count, or this computer's own turns. */
    totals: "account" | "own";
    repoKey: string | null;
  };

  function activeCaps(): ActiveCaps {
    const keys = accountKeys();
    if (keys && account) {
      const project = readProjectRow(keys);
      const everywhere = normalizeSpendCapSettings(account.readSetting(ACCOUNT_SCOPE_ALL, SPEND_CAP_SETTING_KEY));
      const rules: HeldRule[] = [
        ...(project?.caps ?? []).map((rule) => ({ ...rule, counts: "project" as const })),
        ...(everywhere?.caps ?? []).map((rule) => ({ ...rule, counts: "all-projects" as const })),
      ];
      // Until this computer's old cap has moved (the account had not synced
      // yet), it still applies: a cap never lapses on the way to the account.
      const userId = account.accountUserId();
      if (!project && userId && !db.getJson<boolean>(movedMarker(userId, keys.write))) {
        const local = spendCapFromLegacy(readConfig());
        if (local?.caps.length) {
          rules.push(...local.caps.map((rule) => ({ ...rule, counts: "project" as const })));
          return { rules, timeZone: local.timeZone ?? everywhere?.timeZone ?? deviceTimeZone(), source: "computer", totals: "account", repoKey: keys.write };
        }
      }
      return {
        rules,
        timeZone: project?.timeZone ?? everywhere?.timeZone ?? deviceTimeZone(),
        source: rules.length ? "account" : "none",
        totals: "account",
        repoKey: keys.write,
      };
    }
    // Signed out, no account store, or a folder with no GitHub repository:
    // this computer's own cap, read from `.ade/local.yaml`.
    const local = spendCapFromLegacy(readConfig());
    const rules = (local?.caps ?? []).map((rule) => ({ ...rule, counts: "project" as const }));
    return { rules, timeZone: local?.timeZone ?? deviceTimeZone(), source: rules.length ? "computer" : "none", totals: "own", repoKey: null };
  }

  // ------------------------------------------------------------------
  // Dollars
  // ------------------------------------------------------------------

  let ledgerCache: { at: number; weekStart: number; rows: AdeTurnUsageRecord[] } | null = null;

  /** This computer's own turns of this project since `weekStart` (cached for 30 s). */
  async function ownLedgerTurns(weekStart: number): Promise<AdeTurnUsageRecord[]> {
    if (!ledger || !projectRoot) return [];
    if (ledgerCache && ledgerCache.weekStart === weekStart && now() - ledgerCache.at < LEDGER_CACHE_MS) return ledgerCache.rows;
    const rows = (await ledger.readTurns({ sinceMs: weekStart }).catch(() => [])).filter((row) => row.projectRoot === projectRoot);
    ledgerCache = { at: now(), weekStart, rows };
    return rows;
  }

  function ownLedgerTotals(rows: AdeTurnUsageRecord[], dayStart: number): SpendTotalsView {
    const empty = (): SpendSumsView => ({ usd: 0, estimated: false, byProvider: {} });
    const week = empty();
    const day = empty();
    const add = (sums: SpendSumsView, provider: string, usd: number, estimated: boolean) => {
      sums.usd = roundUsd(sums.usd + usd);
      sums.estimated ||= estimated;
      const held = sums.byProvider[provider] ?? { usd: 0, estimated: false };
      held.usd = roundUsd(held.usd + usd);
      held.estimated ||= estimated;
      sums.byProvider[provider] = held;
    };
    for (const row of rows) {
      const spend = turnSpendUsd(row);
      if (!spend) continue;
      add(week, row.provider, spend.usd, spend.estimated);
      if (Date.parse(row.at) >= dayStart) add(day, row.provider, spend.usd, spend.estimated);
    }
    return { project: { day, week }, allProjects: { day, week }, source: "own", asOf: null, machines: 1 };
  }

  async function dollarTotals(caps: ActiveCaps, nowMs: number, waitMs: number | null): Promise<{ totals: SpendTotalsView; dayStart: number; weekStart: number } | null> {
    if (!caps.rules.some((rule) => rule.kind === "usd-per-day" || rule.kind === "usd-per-week")) return null;
    const dayStart = spendPeriodStart("day", nowMs, caps.timeZone);
    const weekStart = spendPeriodStart("week", nowMs, caps.timeZone);
    if (caps.totals === "account") {
      const spend = account?.spend() ?? null;
      // No machine sync installed (an in-process DAEX): this computer's own turns.
      if (!spend) return { totals: ownLedgerTotals(await ownLedgerTurns(weekStart), dayStart), dayStart, weekStart };
      const totals = await spend.totals({ repoKey: caps.repoKey, dayStart, weekStart, ...(waitMs != null ? { waitMs } : {}) });
      return { totals, dayStart, weekStart };
    }
    return { totals: ownLedgerTotals(await ownLedgerTurns(weekStart), dayStart), dayStart, weekStart };
  }

  // ------------------------------------------------------------------
  // Percent
  // ------------------------------------------------------------------

  function maxWindow(windowType: "weekly" | "five_hour" | "monthly", provider: string, loginId?: string): { percent: number; resetsAt: string | null; provider: string } | null {
    const snapshot = usageTrackingService?.getUsageSnapshot();
    if (!snapshot) return null;
    // A login signed in only on another machine never runs work here, so its
    // windows cannot be what this machine's caps guard.
    const elsewhere = new Set((snapshot.accounts ?? []).filter((a) => a.notSignedInHere).map((a) => a.id));
    const relevant = snapshot.windows.filter((w) => w.windowType === windowType
      && !(w.accountId && elsewhere.has(w.accountId))
      && (provider === "any" || w.provider === provider)
      && (!loginId || w.accountId === loginId));
    if (relevant.length === 0) return null;
    const top = relevant.reduce((best, w) => (w.percentUsed > best.percentUsed ? w : best));
    return { percent: top.percentUsed, resetsAt: top.resetsAt ?? null, provider: top.provider };
  }

  // ------------------------------------------------------------------
  // The check
  // ------------------------------------------------------------------

  function appliesTo(rule: HeldRule, args: SpendCapCheckArgs): boolean {
    if (rule.automationRuleId && (args.surface !== "automation" || rule.automationRuleId !== args.automationRuleId)) return false;
    // A run's dollars are not counted on this machine yet; a run cap never stops a chat.
    if (rule.kind === "usd-per-run") return false;
    if (rule.provider !== "any" && args.provider !== "any" && rule.provider !== args.provider) return false;
    const billing = args.billing ?? "unknown";
    // A plan turn adds no dollars; a pay-per-use turn moves no plan window.
    if (isDollarKind(rule.kind) && billing === "plan") return false;
    if (percentWindowOf(rule.kind) && billing === "pay_per_use") return false;
    return true;
  }

  function untilText(kind: SpendCapRule["kind"], timeZone: string, nowMs: number, resetsAt: string | null): string {
    if (kind === "usd-per-day") return "wait until tomorrow";
    if (kind === "usd-per-week") return "wait until Monday";
    if (resetsAt) {
      const at = new Date(resetsAt);
      if (Number.isFinite(at.getTime()) && at.getTime() > nowMs) {
        try {
          return `wait until it resets ${at.toLocaleString("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" })}`;
        } catch {
          return "wait until the window resets";
        }
      }
    }
    return "wait until the window resets";
  }

  async function evaluate(args: SpendCapCheckArgs, waitMs: number | null): Promise<SpendCapDecision> {
    const caps = activeCaps();
    if (!caps.rules.length) return { action: "allow", message: null, noticeKey: null, capSource: caps.source };
    const nowMs = now();
    const rules = caps.rules.filter((rule) => appliesTo(rule, args));
    if (!rules.length) return { action: "allow", message: null, noticeKey: null, capSource: caps.source };
    const dollars = await dollarTotals({ ...caps, rules }, nowMs, waitMs).catch((error: unknown) => {
      // The server never blocks work: a failed read is no total.
      logger.warn("budgetCap.totals_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    });

    let block: { rule: HeldRule; message: string; key: string } | null = null;
    let warn: { rule: HeldRule; message: string; key: string } | null = null;
    for (const rule of rules) {
      const whose = rule.counts === "all-projects" ? "Your account" : "This project";
      let reached: { message: string; key: string } | null = null;
      if (rule.kind === "usd-per-day" || rule.kind === "usd-per-week") {
        if (!dollars) continue;
        const scope = rule.counts === "all-projects" ? dollars.totals.allProjects : dollars.totals.project ?? dollars.totals.allProjects;
        const sums = rule.kind === "usd-per-day" ? scope.day : scope.week;
        const spent = rule.provider === "any" ? sums.usd : sums.byProvider[rule.provider]?.usd ?? 0;
        const estimated = rule.provider === "any" ? sums.estimated : sums.byProvider[rule.provider]?.estimated ?? false;
        if (spent < rule.limit) continue;
        const period = rule.kind === "usd-per-day" ? "today" : "this week";
        const onProvider = rule.provider === "any" ? "" : ` on ${spendCapProviderLabel(rule.provider)}`;
        const across = rule.counts === "all-projects" ? " across all projects" : "";
        reached = {
          message: `${whose} reached its spend cap (${formatUsd(rule.limit)}${onProvider} ${period}${across}; ${estimated ? "about " : ""}${formatUsd(spent)} spent). Raise it in Settings or ${untilText(rule.kind, caps.timeZone, nowMs, null)}.`,
          key: `${rule.counts}:${rule.id}:${rule.kind === "usd-per-day" ? dollars.dayStart : dollars.weekStart}`,
        };
      } else {
        const windowType = percentWindowOf(rule.kind);
        if (!windowType) continue;
        // "Any provider" caps each provider at its own window: a Codex chat is
        // measured by Codex's window, not another provider's.
        const reading = maxWindow(windowType, rule.provider === "any" ? args.provider : rule.provider, rule.loginId);
        if (!reading || reading.percent < rule.limit) continue;
        const windowName = windowType === "five_hour" ? "5-hour" : windowType;
        const who = spendCapProviderLabel(reading.provider);
        reached = {
          message: `${whose} reached its spend cap (${who} at ${Math.round(reading.percent)}% of its ${windowName} window; the cap is ${rule.limit}%). Raise it in Settings or ${untilText(rule.kind, caps.timeZone, nowMs, reading.resetsAt)}.`,
          key: `${rule.counts}:${rule.id}:${reading.resetsAt ?? windowType}`,
        };
      }
      if (!reached) continue;
      const choice = args.surface === "cli" ? "warn" : args.surface === "automation" ? rule.automations : rule.chats;
      if (choice === "block" && !block) block = { rule, ...reached };
      if (choice === "warn" && !warn) warn = { rule, ...reached };
    }
    if (block) {
      logger.warn("budgetCap.blocked", { surface: args.surface, provider: args.provider, capId: block.rule.id, counts: block.rule.counts, source: caps.source });
      return { action: "block", message: block.message, noticeKey: block.key, capSource: caps.source };
    }
    if (warn) return { action: "warn", message: warn.message, noticeKey: warn.key, capSource: caps.source };
    return { action: "allow", message: null, noticeKey: null, capSource: caps.source };
  }

  // ------------------------------------------------------------------
  // The one-time move of this computer's old cap
  // ------------------------------------------------------------------

  /**
   * Moves this computer's old cap (`.ade/local.yaml`) to the account, once per
   * account and repository. Call after the account settings synced, so another
   * computer's row is known. The file keeps its cap (older versions read it).
   * - The account has none: the old cap goes there.
   * - The account's cap came from another computer's move: the two join,
   *   the stricter rule wins, and the cap says so.
   * - A person set the account's cap: theirs stays.
   */
  function moveLocalCapToAccount(): { moved: boolean; merged: boolean } {
    const keys = accountKeys();
    const userId = account?.accountUserId() ?? null;
    if (!keys || !account || !userId) return { moved: false, merged: false };
    const marker = movedMarker(userId, keys.write);
    if (db.getJson<boolean>(marker)) return { moved: false, merged: false };
    const local = spendCapFromLegacy(readConfig());
    if (!local?.caps.length) {
      db.setJson(marker, true);
      return { moved: false, merged: false };
    }
    const computer = account.computerName?.()?.trim() || "a computer";
    const held = readProjectRow(keys);
    let next: SpendCapSettings | null = null;
    let merged = false;
    if (!held) {
      next = {
        v: 1,
        caps: local.caps,
        timeZone: local.timeZone ?? deviceTimeZone(),
        moved: true,
        note: `Moved from the spend cap saved on ${computer}.`,
      };
    } else if (held.moved) {
      const joined = stricterSpendCaps(held, local);
      if (joined.changed) {
        merged = true;
        next = {
          ...joined.settings,
          moved: true,
          note: `Two computers had different spend caps, so ${BRAND.NAME} kept the stricter of each.`,
        };
      }
    }
    if (next) {
      account.writeSetting(keys.write, SPEND_CAP_SETTING_KEY, next);
      logger.info("budgetCap.moved_to_account", { merged, rules: next.caps.length });
    }
    db.setJson(marker, true);
    return { moved: Boolean(next), merged };
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------

  return {
    /**
     * The spend cap's answer before work starts: allow, warn, or block (a
     * chat or an automation the person set to block; a CLI only ever warns).
     * Never throws, and a server that can't be reached never blocks.
     */
    async checkSpendCap(args: SpendCapCheckArgs): Promise<SpendCapDecision> {
      try {
        return await evaluate(args, args.waitMs ?? null);
      } catch (error) {
        logger.warn("budgetCap.check_failed", { error: error instanceof Error ? error.message : String(error) });
        return { action: "allow", message: null, noticeKey: null, capSource: "none" };
      }
    },

    moveLocalCapToAccount,

    /**
     * The old automation preflight (`automation-rule` scope): the cap as an
     * automation sees it, from the totals already held (no network).
     */
    async checkBudget(
      scope: BudgetCapScope,
      scopeId: string,
      provider: BudgetCapProvider,
      _context: BudgetCheckContext = {}
    ): Promise<BudgetCheckResult> {
      const decision = await this.checkSpendCap({
        surface: "automation",
        provider,
        automationRuleId: scope === "automation-rule" ? scopeId : null,
        waitMs: 0,
      });
      return {
        allowed: decision.action !== "block",
        ...(decision.action === "block" && decision.message ? { reason: decision.message } : {}),
        warnings: decision.action === "warn" && decision.message ? [decision.message] : [],
      };
    },

    /** The old per-week usage read (no longer recorded); kept for the action contract. */
    getCumulativeUsage(
      _scope: BudgetCapScope,
      _scopeId: string,
      _provider: BudgetCapProvider = "any"
    ): { totalTokens: number; totalCostUsd: number; weekKey: string } {
      return { totalTokens: 0, totalCostUsd: 0, weekKey: currentWeekKey() };
    },

    getGlobalCumulativeUsage(
      _provider: BudgetCapProvider = "any"
    ): { totalTokens: number; totalCostUsd: number; weekKey: string } {
      return { totalTokens: 0, totalCostUsd: 0, weekKey: currentWeekKey() };
    },

    /** This computer's cap (`.ade/local.yaml`). */
    getConfig(): BudgetCapConfig {
      return readConfig();
    },

    /** Saves this computer's cap; the old fields stay as written for older versions. */
    updateConfig(nextConfig: BudgetCapConfig): BudgetCapConfig {
      const snapshot = projectConfigService.get();
      const normalized = normalizeBudgetCapConfig({ ...(readConfig()), ...nextConfig }) ?? {};
      const saved = projectConfigService.save({
        shared: (snapshot.shared as Record<string, unknown> | undefined) ?? {},
        local: {
          ...(snapshot.local ?? {}),
          usage: normalized,
        },
      });
      logger.info("budgetCap.updateConfig", {
        capCount: normalized.spendCap?.caps.length ?? normalized.budgetCaps?.length ?? 0,
      });
      return normalizeBudgetCapConfig(saved.local?.usage) ?? normalized;
    },

    /** Exposed for testing. */
    _currentWeekKey: currentWeekKey
  };
}
