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
  ruleSpent,
  spendCapFromLegacy,
  spendCapProviderLabel,
  spendPeriodStart,
  stricterSpendCaps,
  turnSpendUsd,
  addSpend,
  emptySpendSums,
  type CountedSpendCapRule,
  type SpendCapBilling,
  type SpendCapRule,
  type SpendCapSettings,
} from "../../../shared/spendCap";
import { spendCapTurnGeneration, type SpendCapAccount, type SpendTotalsView } from "./spendCapAccount";
import { BRAND } from "../../../shared/brand";
import { pathKey } from "../shared/pathCompare";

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
  /**
   * This machine's stable key. The "old cap moved" marker carries it: the
   * marker lives in the synced kv table, and another computer's marker must
   * never stop that computer's own move.
   */
  machineKey?(): string | null;
};

/** The turn ledger's read, for this computer's own dollars of a folder with no account cap. */
export type SpendCapLedgerReader = {
  readTurns(args?: { sinceMs?: number }): Promise<AdeTurnUsageRecord[]>;
};

/** Who is about to spend. */
export type SpendCapSurface = "chat" | "automation" | "cli";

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

/** A cap rule as the check reads it: the rule, what it counts, and the zone its days start in. */
type HeldRule = CountedSpendCapRule & { timeZone: string };

export type BudgetCapService = ReturnType<typeof createBudgetCapService>;

const LEDGER_CACHE_MS = 30_000;

const ALLOW = (capSource: SpendCapDecision["capSource"]): SpendCapDecision => ({ action: "allow", message: null, noticeKey: null, capSource });

/** The kv key that says this computer's old cap moved for one account and repository. */
const movedMarker = (machine: string, userId: string, repoKey: string): string => `spend_cap.moved:${machine}:${userId}:${repoKey}`;

type DayWeek = { dayStart: number; weekStart: number };

/** What `describeSpendCap` answers: the caps in force and, per dollar rule, what it has spent. */
export type SpendCapStatus = {
  source: "account" | "computer" | "none";
  caps: Array<CountedSpendCapRule & { timeZone: string; spentUsd: number | null; estimated: boolean }>;
  /** What a chat send would get now (the plan-or-key billing unknown). */
  chatDecision: SpendCapDecision;
};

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

  /** The local cap config, or null when it could not be read (not the same as none). */
  function tryReadConfig(): BudgetCapConfig | null {
    try {
      const snapshot = projectConfigService.get();
      return normalizeBudgetCapConfig(snapshot.local?.usage) ?? {};
    } catch (error) {
      logger.warn("budgetCap.config_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  function readConfig(): BudgetCapConfig {
    return tryReadConfig() ?? {};
  }

  /** The repository keys while an account cap applies (signed in, a GitHub project); else null. */
  let accountReadWarned = false;
  function accountKeys(): RepositoryKeys | null {
    if (!account) return null;
    try {
      if (!account.signedIn()) return null;
      return account.repositoryKeys();
    } catch (error) {
      // This computer's own cap applies instead. Said once: every check reads it.
      if (!accountReadWarned) {
        accountReadWarned = true;
        logger.warn("budgetCap.account_read_failed", { error: error instanceof Error ? error.message : String(error) });
      }
      return null;
    }
  }

  /** This computer's marker key for the one-time move; null with no account. */
  function moveMarker(keys: RepositoryKeys): string | null {
    const userId = account?.accountUserId() ?? null;
    if (!userId) return null;
    const machine = account?.machineKey?.()?.trim() || account?.computerName?.()?.trim() || "this-computer";
    return movedMarker(machine, userId, keys.write);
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
    source: "account" | "computer" | "none";
    /** Where the dollars come from: the account's count, or this computer's own turns. */
    totals: "account" | "own";
    repoKey: string | null;
  };

  /** Each row's rules, in that row's own zone: every computer counts the same day for one rule. */
  function held(settings: SpendCapSettings | null | undefined, counts: CountedSpendCapRule["counts"], fallbackZone: string): HeldRule[] {
    const timeZone = settings?.timeZone ?? fallbackZone;
    return (settings?.caps ?? []).map((rule) => ({ ...rule, counts, timeZone }));
  }

  function activeCaps(): ActiveCaps {
    const keys = accountKeys();
    if (keys && account) {
      const project = readProjectRow(keys);
      const everywhere = normalizeSpendCapSettings(account.readSetting(ACCOUNT_SCOPE_ALL, SPEND_CAP_SETTING_KEY));
      const device = deviceTimeZone();
      const rules: HeldRule[] = [
        ...held(project, "project", everywhere?.timeZone ?? device),
        ...held(everywhere, "all-projects", project?.timeZone ?? device),
      ];
      // Until this computer's old cap has moved (the account had not synced
      // yet), it still applies: a cap never lapses on the way to the account.
      const marker = moveMarker(keys);
      if (!project && marker && !db.getJson<boolean>(marker)) {
        const local = spendCapFromLegacy(readConfig());
        if (local?.caps.length) {
          rules.push(...held(local, "project", everywhere?.timeZone ?? device));
          return { rules, source: "computer", totals: "account", repoKey: keys.write };
        }
      }
      return { rules, source: rules.length ? "account" : "none", totals: "account", repoKey: keys.write };
    }
    // Signed out, no account store, or a folder with no GitHub repository:
    // this computer's own cap, read from `.ade/local.yaml`.
    const local = spendCapFromLegacy(readConfig());
    const rules = held(local, "project", deviceTimeZone());
    return { rules, source: rules.length ? "computer" : "none", totals: "own", repoKey: null };
  }

  // ------------------------------------------------------------------
  // Dollars
  // ------------------------------------------------------------------

  let ledgerCache: { at: number; weekStart: number; generation: number; rows: AdeTurnUsageRecord[] } | null = null;

  /** This computer's own turns of this project since `weekStart` (cached for 30 s, or until a turn settles). */
  async function ownLedgerTurns(weekStart: number): Promise<AdeTurnUsageRecord[]> {
    if (!ledger || !projectRoot) return [];
    const generation = spendCapTurnGeneration();
    if (ledgerCache && ledgerCache.weekStart === weekStart && ledgerCache.generation === generation && now() - ledgerCache.at < LEDGER_CACHE_MS) return ledgerCache.rows;
    let read: AdeTurnUsageRecord[];
    try {
      read = await ledger.readTurns({ sinceMs: weekStart });
    } catch (error) {
      // This check goes on without it; the next one reads again (nothing kept).
      logger.warn("budgetCap.ledger_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return [];
    }
    // One folder can be spelled two ways (case and separators on Windows and macOS).
    const rootKey = pathKey(projectRoot);
    // A row from disk may hold anything; only a string root can match.
    const rows = read.filter((row) => typeof row.projectRoot === "string" && pathKey(row.projectRoot) === rootKey);
    ledgerCache = { at: now(), weekStart, generation, rows };
    return rows;
  }

  function ownLedgerTotals(rows: AdeTurnUsageRecord[], dayStart: number): SpendTotalsView {
    const week = emptySpendSums();
    const day = emptySpendSums();
    for (const row of rows) {
      const spend = turnSpendUsd(row);
      if (!spend) continue;
      addSpend(week, row.provider, spend.usd, spend.estimated);
      if (Date.parse(row.at) >= dayStart) addSpend(day, row.provider, spend.usd, spend.estimated);
    }
    return { project: { day, week }, allProjects: { day, week }, source: "own", asOf: null, machines: 1 };
  }

  /** The counted dollars of one zone's day and week (the account's, or this computer's own turns). */
  async function dollarTotals(caps: ActiveCaps, period: DayWeek, waitMs: number | null): Promise<SpendTotalsView> {
    const spend = caps.totals === "account" ? account?.spend() ?? null : null;
    // Signed out, a folder with no GitHub origin, or no machine sync installed
    // (an in-process DAEX): this computer's own turns.
    if (!spend) return ownLedgerTotals(await ownLedgerTurns(period.weekStart), period.dayStart);
    return spend.totals({ repoKey: caps.repoKey, ...period, ...(waitMs != null ? { waitMs } : {}) });
  }

  /**
   * The totals for every zone the dollar rules count in, read once per zone
   * (usually one). A zone whose read failed is absent: no total, never "over".
   */
  async function dollarTotalsByZone(caps: ActiveCaps, nowMs: number, waitMs: number | null): Promise<Map<string, DayWeek & { totals: SpendTotalsView }>> {
    const zones = new Set(caps.rules.filter((rule) => rule.kind === "usd-per-day" || rule.kind === "usd-per-week").map((rule) => rule.timeZone));
    const out = new Map<string, DayWeek & { totals: SpendTotalsView }>();
    await Promise.all([...zones].map(async (zone) => {
      const period = { dayStart: spendPeriodStart("day", nowMs, zone), weekStart: spendPeriodStart("week", nowMs, zone) };
      try {
        out.set(zone, { ...period, totals: await dollarTotals(caps, period, waitMs) });
      } catch (error) {
        // The server never blocks work: a failed read is no total.
        logger.warn("budgetCap.totals_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }));
    return out;
  }

  /** What a day or week rule has spent in its zone's totals (a project rule with no project sums reads the account's). */
  function spentUnder(rule: Pick<CountedSpendCapRule, "kind" | "provider" | "counts">, totals: SpendTotalsView): { usd: number; estimated: boolean } | null {
    return ruleSpent(rule, { project: totals.project ?? totals.allProjects, allProjects: totals.allProjects });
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
    if (!caps.rules.length) return ALLOW(caps.source);
    const nowMs = now();
    const rules = caps.rules.filter((rule) => appliesTo(rule, args));
    if (!rules.length) return ALLOW(caps.source);
    const dollars = await dollarTotalsByZone({ ...caps, rules }, nowMs, waitMs);

    let block: { rule: HeldRule; message: string; key: string } | null = null;
    let warn: { rule: HeldRule; message: string; key: string } | null = null;
    for (const rule of rules) {
      const whose = rule.counts === "all-projects" ? "Your account" : "This project";
      let reached: { message: string; key: string } | null = null;
      if (rule.kind === "usd-per-day" || rule.kind === "usd-per-week") {
        const zone = dollars.get(rule.timeZone);
        const spent = zone ? spentUnder(rule, zone.totals) : null;
        if (!zone || !spent || spent.usd < rule.limit) continue;
        const period = rule.kind === "usd-per-day" ? "today" : "this week";
        const onProvider = rule.provider === "any" ? "" : ` on ${spendCapProviderLabel(rule.provider)}`;
        const across = rule.counts === "all-projects" ? " across all projects" : "";
        reached = {
          message: `${whose} reached its spend cap (${formatUsd(rule.limit)}${onProvider} ${period}${across}; ${spent.estimated ? "about " : ""}${formatUsd(spent.usd)} spent). Raise it in Settings or ${untilText(rule.kind, rule.timeZone, nowMs, null)}.`,
          key: `${rule.counts}:${rule.id}:${rule.kind === "usd-per-day" ? zone.dayStart : zone.weekStart}`,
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
          message: `${whose} reached its spend cap (${who} at ${Math.round(reading.percent)}% of its ${windowName} window; the cap is ${rule.limit}%). Raise it in Settings or ${untilText(rule.kind, rule.timeZone, nowMs, reading.resetsAt)}.`,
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
    return ALLOW(caps.source);
  }

  /**
   * The spend cap's answer before work starts: allow, warn, or block (a chat
   * or an automation the person set to block; a CLI only ever warns). Never
   * throws, and a server that can't be reached never blocks.
   */
  async function checkSpendCap(args: SpendCapCheckArgs): Promise<SpendCapDecision> {
    try {
      return await evaluate(args, args.waitMs ?? null);
    } catch (error) {
      logger.warn("budgetCap.check_failed", { error: error instanceof Error ? error.message : String(error) });
      return ALLOW("none");
    }
  }

  /** This week's counted dollars (this project, or every project), in the zone the caps count in. */
  async function weekDollars(counts: CountedSpendCapRule["counts"], provider: BudgetCapProvider): Promise<number> {
    const caps = activeCaps();
    const zone = caps.rules.find((rule) => rule.counts === counts)?.timeZone ?? deviceTimeZone();
    const nowMs = now();
    const period = { dayStart: spendPeriodStart("day", nowMs, zone), weekStart: spendPeriodStart("week", nowMs, zone) };
    const totals = await dollarTotals(caps, period, null);
    const spent = spentUnder({ kind: "usd-per-week", provider, counts }, totals);
    return spent?.usd ?? 0;
  }

  // ------------------------------------------------------------------
  // The one-time move of this computer's old cap
  // ------------------------------------------------------------------

  /**
   * Moves this computer's old cap (`.ade/local.yaml`) to the account, once per
   * computer, account and repository. Call after the account settings
   * synced, so another computer's row is known. The file keeps its cap
   * (older versions read it).
   * - The account has none: the old cap goes there.
   * - The account's cap came from another computer's move: the two join,
   *   the stricter rule wins, and the cap says so.
   * - A person set the account's cap: theirs stays.
   */
  function moveLocalCapToAccount(): { moved: boolean; merged: boolean } {
    const keys = accountKeys();
    const marker = keys ? moveMarker(keys) : null;
    if (!keys || !account || !marker) return { moved: false, merged: false };
    if (db.getJson<boolean>(marker)) return { moved: false, merged: false };
    // A failed read is not "no cap": leave the move for the next try.
    const config = tryReadConfig();
    if (!config) return { moved: false, merged: false };
    const local = spendCapFromLegacy(config);
    if (!local?.caps.length) {
      db.setJson(marker, true);
      return { moved: false, merged: false };
    }
    const computer = account.computerName?.()?.trim() || "a computer";
    const heldRow = readProjectRow(keys);
    let next: SpendCapSettings | null = null;
    let merged = false;
    if (!heldRow) {
      next = {
        v: 1,
        caps: local.caps,
        timeZone: local.timeZone ?? deviceTimeZone(),
        moved: true,
        note: `Moved from the spend cap saved on ${computer}.`,
      };
    } else if (heldRow.moved) {
      const joined = stricterSpendCaps(heldRow, local);
      if (joined.dropped) logger.warn("budgetCap.move_rules_dropped", { dropped: joined.dropped });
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
    checkSpendCap,

    moveLocalCapToAccount,

    /**
     * The caps in force for this project (the account's, or this computer's),
     * what each dollar rule has spent, and what a chat send would get now.
     * For agents that report on spend (the CTO's `getBudgetStatus`).
     */
    async describeSpendCap(): Promise<SpendCapStatus> {
      const caps = activeCaps();
      const dollars = await dollarTotalsByZone(caps, now(), null);
      return {
        source: caps.source,
        caps: caps.rules.map((rule) => {
          const zone = dollars.get(rule.timeZone);
          const spent = zone ? spentUnder(rule, zone.totals) : null;
          return { ...rule, spentUsd: spent?.usd ?? null, estimated: spent?.estimated ?? false };
        }),
        chatDecision: await checkSpendCap({ surface: "chat", provider: "any" }),
      };
    },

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
      const decision = await checkSpendCap({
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

    /**
     * This week's counted dollars for this project. Tokens are no longer
     * counted (the spend cap counts dollars), so `totalTokens` is 0.
     */
    async getCumulativeUsage(
      _scope: BudgetCapScope,
      _scopeId: string,
      provider: BudgetCapProvider = "any"
    ): Promise<{ totalTokens: number; totalCostUsd: number; weekKey: string }> {
      return { totalTokens: 0, totalCostUsd: await weekDollars("project", provider), weekKey: currentWeekKey(new Date(now())) };
    },

    /** This week's counted dollars across every project on the account. */
    async getGlobalCumulativeUsage(
      provider: BudgetCapProvider = "any"
    ): Promise<{ totalTokens: number; totalCostUsd: number; weekKey: string }> {
      return { totalTokens: 0, totalCostUsd: await weekDollars("all-projects", provider), weekKey: currentWeekKey(new Date(now())) };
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
  };
}
