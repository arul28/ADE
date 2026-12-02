/**
 * The spend cap that follows the account (ADE-233).
 *
 * A cap is a rule a person sets on a project (or on every project): dollars
 * per day or week for pay-per-use turns (an API key, or a turn routed away
 * from the plan), or a percent of a subscription window. The rules live in
 * the account settings store under the project's repository scope (and the
 * all-projects scope), so every computer, the web and the phone read and
 * change the same rules. Dollars are counted on the account server
 * (`apps/account-directory/src/spendCap/`); percent is the provider's own
 * window, which every machine already reads.
 *
 * This file is the contract every client shares: the rule shape, what each
 * provider can be capped on, the period math, and which turns count.
 */
import type { AgentChatUsageAccount } from "./types/chat";
import type { BudgetCapConfig } from "./types/usage";
import { isKnownTimeZone, zonedWallParts, zoneFormatter } from "./timeZones";


/** The account settings row (repo scope, and `all` for every project). */
export const SPEND_CAP_SETTING_KEY = "usage.spendCap";

export type SpendCapKind =
  | "usd-per-day"
  | "usd-per-week"
  | "five-hour-percent"
  | "weekly-percent"
  | "monthly-percent"
  /** Automations only: one run's dollars. Kept from the old cap. */
  | "usd-per-run";

export type SpendCapChoice = "block" | "warn";

/** What a rule counts: this project, or every project on the account. */
export type SpendCapCounts = "project" | "all-projects";

export type SpendCapRule = {
  id: string;
  kind: SpendCapKind;
  /** A provider id (`AgentChatProvider`), or `any`. */
  provider: string;
  /** Dollars, or a percent (1 to 100). */
  limit: number;
  /** What a person's own chats do once the cap is reached. */
  chats: SpendCapChoice;
  /** What automations (and DAEX's own AI features) do. */
  automations: SpendCapChoice;
  /** Only this automation rule (the old per-rule caps). Absent: every chat and run. */
  automationRuleId?: string;
  /** A percent cap on one login (`UsageWindow.accountId`). Absent: the highest window of any login. */
  loginId?: string;
};

export type SpendCapSettings = {
  v: 1;
  caps: SpendCapRule[];
  /**
   * The IANA zone the day and week start in: the zone of the device that
   * saved the cap, so every computer counts the same day. Absent on a cap
   * that never had one: each computer uses its own zone.
   */
  timeZone?: string;
  /** One sentence the editor shows (a cap moved from two computers kept the stricter one). */
  note?: string;
  /**
   * Written by the one-time move of a computer's old cap, and dropped by any
   * save in the editor: a second computer's old cap joins a moved one
   * (stricter wins), never one a person set.
   */
  moved?: true;
};

export const SPEND_CAP_MAX_RULES = 40;
export const SPEND_CAP_MAX_USD = 1_000_000;

// ---------------------------------------------------------------------------
// What each provider can be capped on
// ---------------------------------------------------------------------------

/** How a provider's pay-per-use dollars reach DAEX on a surface. */
export type SpendCapDollarSource =
  /** The provider's own bill for the turn. */
  | "provider"
  /** DAEX prices the turn's tokens at list price ("estimated"). */
  | "estimate"
  /** Neither: dollars can't be capped. */
  | "none";

export type SpendCapProviderSupport = {
  /** Dollars for pay-per-use turns (API key, routed away). */
  dollars: SpendCapDollarSource;
  /** The plan windows DAEX reads for this provider's login. Empty: no percent cap. */
  percentWindows: ReadonlyArray<"five_hour" | "weekly" | "monthly">;
  /** Why something can't be capped, in one plain sentence. */
  why?: string;
};

export type SpendCapProviderRow = {
  provider: string;
  label: string;
  chat: SpendCapProviderSupport;
  cli: SpendCapProviderSupport;
};

const CLI_NO_DOLLARS = "DAEX can't see what a CLI turn costs.";

/**
 * Every provider and both surfaces (CLAUDE.md "Every provider, both
 * surfaces"). Read from each adapter:
 *
 * - Chat dollars: the done event's `costUsd` (`provider`: OpenCode steps,
 *   ACP `usage_update.cost`, Grok ticks, Pi's billed rows) or DAEX's
 *   list-price `apiEquivalentUsd` from the turn's tokens (`estimate`). Claude's
 *   `total_cost_usd` is the SDK's list-price math, so it is an estimate too.
 *   Only turns on an API key or routed away count (`turnSpendUsd`).
 * - Percent: the live quota windows `usageTrackingService` polls
 *   (`providerQuotaParsers.ts`, `extraProviderQuota.ts`, `museLiveQuota.ts`).
 *   They belong to the login, so a CLI turn moves them too.
 * - CLI dollars: no CLI reports a turn's cost to DAEX (Claude Code hooks and
 *   Codex's OSC state carry none), so CLI dollars are never counted.
 */
export const SPEND_CAP_PROVIDERS: readonly SpendCapProviderRow[] = [
  {
    provider: "claude",
    label: "Claude",
    chat: { dollars: "estimate", percentWindows: ["five_hour", "weekly"] },
    cli: { dollars: "none", percentWindows: ["five_hour", "weekly"], why: CLI_NO_DOLLARS },
  },
  {
    provider: "codex",
    label: "Codex",
    chat: { dollars: "estimate", percentWindows: ["five_hour", "weekly"] },
    cli: { dollars: "none", percentWindows: ["five_hour", "weekly"], why: CLI_NO_DOLLARS },
  },
  {
    provider: "cursor",
    label: "Cursor",
    chat: { dollars: "none", percentWindows: ["monthly"], why: "Every Cursor run bills the Cursor plan." },
    cli: { dollars: "none", percentWindows: ["monthly"], why: "Every Cursor run bills the Cursor plan." },
  },
  {
    provider: "droid",
    label: "Droid",
    chat: { dollars: "estimate", percentWindows: [], why: "Factory credits are not a plan window DAEX can read." },
    cli: { dollars: "none", percentWindows: [], why: `${CLI_NO_DOLLARS} Factory credits are not a plan window.` },
  },
  {
    provider: "opencode",
    label: "OpenCode",
    chat: { dollars: "provider", percentWindows: ["five_hour", "weekly", "monthly"] },
    cli: { dollars: "none", percentWindows: ["five_hour", "weekly", "monthly"], why: CLI_NO_DOLLARS },
  },
  {
    provider: "pi",
    label: "Pi",
    chat: { dollars: "provider", percentWindows: [], why: "Pi reports no plan window." },
    cli: { dollars: "none", percentWindows: [], why: `${CLI_NO_DOLLARS} Pi reports no plan window.` },
  },
  {
    provider: "muse",
    label: "Muse",
    chat: { dollars: "none", percentWindows: ["five_hour", "weekly"], why: "Muse runs on its plan only." },
    cli: { dollars: "none", percentWindows: [], why: "Muse reports its windows only from a running Muse chat." },
  },
  {
    provider: "qwen",
    label: "Qwen",
    chat: { dollars: "estimate", percentWindows: [], why: "Qwen reports no plan window." },
    cli: { dollars: "none", percentWindows: [], why: `${CLI_NO_DOLLARS} Qwen reports no plan window.` },
  },
  {
    provider: "kimi",
    label: "Kimi",
    chat: { dollars: "estimate", percentWindows: ["five_hour", "weekly"] },
    cli: { dollars: "none", percentWindows: ["five_hour", "weekly"], why: CLI_NO_DOLLARS },
  },
  {
    provider: "grok",
    label: "Grok",
    chat: { dollars: "provider", percentWindows: ["weekly", "monthly"] },
    cli: { dollars: "none", percentWindows: ["weekly", "monthly"], why: CLI_NO_DOLLARS },
  },
  {
    provider: "copilot",
    label: "Copilot",
    chat: { dollars: "none", percentWindows: ["monthly"], why: "Copilot runs on its plan's premium requests only." },
    cli: { dollars: "none", percentWindows: ["monthly"], why: "Copilot runs on its plan's premium requests only." },
  },
  {
    provider: "devin",
    label: "Devin",
    chat: { dollars: "none", percentWindows: [], why: "Devin bills Windsurf credits and reports neither a cost nor a plan window." },
    cli: { dollars: "none", percentWindows: [], why: "Devin bills Windsurf credits and reports neither a cost nor a plan window." },
  },
  {
    provider: "antigravity",
    label: "Antigravity",
    chat: { dollars: "estimate", percentWindows: [], why: "Antigravity reports no plan window." },
    cli: { dollars: "none", percentWindows: [], why: `${CLI_NO_DOLLARS} Antigravity reports no plan window.` },
  },
];

export function spendCapProviderRow(provider: string): SpendCapProviderRow | null {
  return SPEND_CAP_PROVIDERS.find((row) => row.provider === provider) ?? null;
}

/** True when a chat turn of `provider` can add counted dollars. */
export function providerReportsDollars(provider: string): boolean {
  return (spendCapProviderRow(provider)?.chat.dollars ?? "none") !== "none";
}

export function isDollarKind(kind: SpendCapKind): kind is "usd-per-day" | "usd-per-week" | "usd-per-run" {
  return kind === "usd-per-day" || kind === "usd-per-week" || kind === "usd-per-run";
}

export function percentWindowOf(kind: SpendCapKind): "five_hour" | "weekly" | "monthly" | null {
  if (kind === "five-hour-percent") return "five_hour";
  if (kind === "weekly-percent") return "weekly";
  if (kind === "monthly-percent") return "monthly";
  return null;
}

/** Whether a rule of `kind` on `provider` can count anything (`any` can, when one provider can). */
export function canCap(kind: SpendCapKind, provider: string): boolean {
  const rows = provider === "any" ? SPEND_CAP_PROVIDERS : [spendCapProviderRow(provider)].filter((row): row is SpendCapProviderRow => row != null);
  const window = percentWindowOf(kind);
  return rows.some((row) => (window ? row.chat.percentWindows.includes(window) || row.cli.percentWindows.includes(window) : row.chat.dollars !== "none"));
}

// ---------------------------------------------------------------------------
// Which turns count
// ---------------------------------------------------------------------------

/** How a turn bills: per use (a key, or routed away from the plan), on a plan, free (a local model), or not known. */
export type SpendCapBilling = "pay_per_use" | "plan" | "unknown";

/** How a turn on `account` bills. */
export function billingOfAccount(account: Pick<AgentChatUsageAccount, "kind" | "routedAway"> | null | undefined): SpendCapBilling | "free" {
  if (!account) return "unknown";
  if (account.kind === "local") return "free";
  if (account.kind === "api_key" || account.routedAway) return "pay_per_use";
  if (account.kind === "subscription") return "plan";
  return "unknown";
}

/**
 * The counted dollars of one finished chat turn, or null when it counts
 * none: a subscription turn (its plan window is the measure), a local model
 * (free), a provider that reports no dollars, or a turn with no figure.
 * A routed-away turn (Bedrock, Vertex, a keyed preset) counts as dollars.
 */
export function turnSpendUsd(turn: {
  provider: string;
  account: Pick<AgentChatUsageAccount, "kind" | "routedAway"> | null;
  costUsd: number | null;
  costSource: "provider" | "list_price" | null;
  apiEquivalentUsd: number | null;
}): { usd: number; estimated: boolean } | null {
  if (!providerReportsDollars(turn.provider)) return null;
  if (billingOfAccount(turn.account) !== "pay_per_use") return null;
  if (typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd) && turn.costUsd >= 0) {
    return { usd: roundUsd(turn.costUsd), estimated: turn.costSource !== "provider" };
  }
  if (typeof turn.apiEquivalentUsd === "number" && Number.isFinite(turn.apiEquivalentUsd) && turn.apiEquivalentUsd >= 0) {
    return { usd: roundUsd(turn.apiEquivalentUsd), estimated: true };
  }
  return null;
}

export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** A rule as a check or the editor holds it: the rule and what it counts. */
export type CountedSpendCapRule = SpendCapRule & { counts: SpendCapCounts };

/** Dollars spent in one period: the total and each provider's part. */
export type SpendSums = { usd: number; estimated: boolean; byProvider: Record<string, { usd: number; estimated: boolean }> };

/** Day and week sums for the project and for every project on the account. */
export type SpendPeriods = {
  project: { day: SpendSums; week: SpendSums } | null;
  allProjects: { day: SpendSums; week: SpendSums };
};

export function emptySpendSums(): SpendSums {
  return { usd: 0, estimated: false, byProvider: {} };
}

/** Adds one turn's dollars to `sums` (in place). A zero figure changes nothing. */
export function addSpend(sums: SpendSums, provider: string, usd: number, estimated: boolean): void {
  if (usd === 0) return;
  sums.usd = roundUsd(sums.usd + usd);
  sums.estimated ||= estimated;
  // Own keys only: a provider id such as "constructor" must not reach Object.prototype.
  const held = Object.hasOwn(sums.byProvider, provider) ? sums.byProvider[provider] : { usd: 0, estimated: false };
  held.usd = roundUsd(held.usd + usd);
  held.estimated ||= estimated;
  sums.byProvider[provider] = held;
}

/**
 * What a day or week dollar rule has spent so far: its scope (this project
 * or every project), its period, and its provider (or all of them). Null for
 * a rule that counts no such dollars, or a scope with no sums.
 */
export function ruleSpent(rule: Pick<CountedSpendCapRule, "kind" | "provider" | "counts">, periods: SpendPeriods): { usd: number; estimated: boolean } | null {
  if (rule.kind !== "usd-per-day" && rule.kind !== "usd-per-week") return null;
  const scope = rule.counts === "all-projects" ? periods.allProjects : periods.project;
  if (!scope) return null;
  const sums = rule.kind === "usd-per-day" ? scope.day : scope.week;
  if (rule.provider === "any") return { usd: sums.usd, estimated: sums.estimated };
  const part = Object.hasOwn(sums.byProvider, rule.provider) ? sums.byProvider[rule.provider] : undefined;
  return { usd: part?.usd ?? 0, estimated: part?.estimated ?? false };
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

/** This device's zone, or UTC. */
export function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isKnownTimeZone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

function zonedParts(ms: number, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number } {
  const formatter = zoneFormatter(timeZone) ?? zoneFormatter("UTC")!;
  const wall = zonedWallParts(formatter, ms);
  return { ...wall, weekday: new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay() };
}

/** The UTC ms of a wall-clock midnight in `timeZone` (DST-safe: two passes). */
function zonedMidnight(year: number, month: number, day: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  let guess = wall;
  for (let pass = 0; pass < 2; pass += 1) {
    const p = zonedParts(guess, timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += wall - shown;
  }
  return guess;
}

/**
 * When the current day (midnight) or week (Monday midnight) began in
 * `timeZone`, as UTC ms.
 */
export function spendPeriodStart(period: "day" | "week", nowMs: number, timeZone: string): number {
  const zone = isKnownTimeZone(timeZone) ? timeZone : "UTC";
  const today = zonedParts(nowMs, zone);
  if (period === "day") return zonedMidnight(today.year, today.month, today.day, zone);
  const back = (today.weekday + 6) % 7; // days since Monday
  const monday = new Date(Date.UTC(today.year, today.month - 1, today.day - back));
  return zonedMidnight(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate(), zone);
}

// ---------------------------------------------------------------------------
// Reading a stored value
// ---------------------------------------------------------------------------

const KINDS: readonly SpendCapKind[] = ["usd-per-day", "usd-per-week", "five-hour-percent", "weekly-percent", "monthly-percent", "usd-per-run"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function choice(value: unknown, fallback: SpendCapChoice): SpendCapChoice {
  return value === "block" || value === "warn" ? value : fallback;
}

function shortText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : undefined;
}

export function normalizeSpendCapRule(value: unknown, index = 0): SpendCapRule | null {
  if (!isRecord(value)) return null;
  const kind = KINDS.includes(value.kind as SpendCapKind) ? value.kind as SpendCapKind : null;
  if (!kind) return null;
  const provider = typeof value.provider === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value.provider) ? value.provider : "any";
  // Only a number or a numeric string: an object here can't be converted (and could throw).
  const raw = typeof value.limit === "number" || typeof value.limit === "string" ? Number(value.limit) : Number.NaN;
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const limit = percentWindowOf(kind)
    ? Math.min(100, Math.round(raw * 10) / 10)
    : Math.min(SPEND_CAP_MAX_USD, Math.round(raw * 100) / 100);
  if (limit <= 0) return null;
  const automationRuleId = shortText(value.automationRuleId, 200);
  // A run cap belongs to automations; it never applies to a person's chats.
  if (kind === "usd-per-run" && !automationRuleId && value.automationRuleId !== undefined) return null;
  const loginId = percentWindowOf(kind) ? shortText(value.loginId, 300) : undefined;
  return {
    id: shortText(value.id, 80) ?? `cap-${index + 1}`,
    kind,
    provider,
    limit,
    chats: choice(value.chats, "warn"),
    automations: choice(value.automations, "block"),
    ...(automationRuleId ? { automationRuleId } : {}),
    ...(loginId ? { loginId } : {}),
  };
}

/** A stored value as rules, or null when it is not one. Unknown fields are dropped. */
export function normalizeSpendCapSettings(value: unknown): SpendCapSettings | null {
  if (!isRecord(value) || !Array.isArray(value.caps)) return null;
  const caps = value.caps
    .slice(0, SPEND_CAP_MAX_RULES)
    .map((rule, index) => normalizeSpendCapRule(rule, index))
    .filter((rule): rule is SpendCapRule => rule != null);
  const seen = new Set<string>();
  for (const rule of caps) {
    while (seen.has(rule.id)) rule.id = `${rule.id}-2`;
    seen.add(rule.id);
  }
  const note = shortText(value.note, 400);
  return {
    v: 1,
    caps,
    ...(isKnownTimeZone(value.timeZone) ? { timeZone: value.timeZone } : {}),
    ...(note ? { note } : {}),
    ...(value.moved === true ? { moved: true as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// The old cap in `.ade/local.yaml`
// ---------------------------------------------------------------------------

const LEGACY_SCOPES = new Set(["global", "automation-rule"]);
const LEGACY_TYPES = new Set(["weekly-percent", "five-hour-percent", "usd-per-run", "usd-per-day"]);
const LEGACY_ACTIONS = new Set(["pause", "warn", "block"]);
const LEGACY_PROVIDERS = new Set(["claude", "codex", "any"]);

/**
 * The `usage` block of `.ade/local.yaml` as the file keeps it: the old cap's
 * fields as written (for older versions) and this computer's own cap in the
 * new shape (`spendCap`). Undefined when it holds nothing.
 */
export function normalizeBudgetCapConfig(input: unknown): BudgetCapConfig | undefined {
  if (!isRecord(input)) return undefined;
  const percent = (value: unknown): number | undefined => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : undefined;
  };
  const positive = (value: unknown): number | undefined => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : undefined;
  };
  const preset = input.preset === "conservative" || input.preset === "maximize" || input.preset === "fixed" ? input.preset : undefined;
  const refreshIntervalMin = positive(input.refreshIntervalMin);
  const alertAtWeeklyPercent = input.alertAtWeeklyPercent == null ? undefined : percent(input.alertAtWeeklyPercent);
  const budgetCaps = Array.isArray(input.budgetCaps)
    ? input.budgetCaps.flatMap((cap): NonNullable<BudgetCapConfig["budgetCaps"]> => {
      if (!isRecord(cap)) return [];
      const limit = positive(cap.limit);
      if (!limit || !LEGACY_SCOPES.has(String(cap.scope)) || !LEGACY_TYPES.has(String(cap.capType))
        || !LEGACY_ACTIONS.has(String(cap.action)) || !LEGACY_PROVIDERS.has(String(cap.provider))) return [];
      const scopeId = typeof cap.scopeId === "string" && cap.scopeId.trim() ? cap.scopeId.trim() : undefined;
      return [{
        scope: cap.scope as "global" | "automation-rule",
        ...(scopeId ? { scopeId } : {}),
        capType: cap.capType as "weekly-percent" | "five-hour-percent" | "usd-per-run" | "usd-per-day",
        provider: cap.provider as "claude" | "codex" | "any",
        limit,
        action: cap.action as "pause" | "warn" | "block",
      }];
    })
    : undefined;
  const spendCap = input.spendCap === undefined ? null : normalizeSpendCapSettings(input.spendCap);
  const out: BudgetCapConfig = {
    ...(preset ? { preset } : {}),
    ...(refreshIntervalMin != null ? { refreshIntervalMin } : {}),
    ...(alertAtWeeklyPercent != null ? { alertAtWeeklyPercent } : {}),
    ...(budgetCaps?.length ? { budgetCaps } : {}),
    ...(spendCap ? { spendCap } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

const PRESET_PERCENT = { conservative: 60, maximize: 90, fixed: 100 } as const;

/**
 * The old per-computer cap (`BudgetCapConfig`) as account rules. The old cap
 * only ever stopped automations and DAEX's own AI features, so each moved
 * rule keeps that for automations and only warns in chats.
 */
export function spendCapFromLegacy(config: BudgetCapConfig | null | undefined): SpendCapSettings | null {
  if (!config) return null;
  if (config.spendCap) return normalizeSpendCapSettings(config.spendCap);
  const caps: SpendCapRule[] = [];
  if (config.preset && PRESET_PERCENT[config.preset]) {
    caps.push({ id: "moved-preset", kind: "weekly-percent", provider: "any", limit: PRESET_PERCENT[config.preset], chats: "warn", automations: "block" });
  }
  if (typeof config.alertAtWeeklyPercent === "number" && config.alertAtWeeklyPercent > 0) {
    caps.push({ id: "moved-alert", kind: "weekly-percent", provider: "any", limit: Math.min(100, config.alertAtWeeklyPercent), chats: "warn", automations: "warn" });
  }
  for (const [index, cap] of (config.budgetCaps ?? []).entries()) {
    const rule = normalizeSpendCapRule({
      id: `moved-${index + 1}`,
      kind: cap.capType,
      provider: cap.provider,
      limit: cap.limit,
      chats: "warn",
      automations: cap.action === "warn" ? "warn" : "block",
      ...(cap.scope === "automation-rule" && cap.scopeId ? { automationRuleId: cap.scopeId } : {}),
    }, index);
    // A run cap with no rule named applied to every automation run.
    if (rule) caps.push(rule);
  }
  return caps.length ? { v: 1, caps } : null;
}

function ruleSlot(rule: SpendCapRule): string {
  return `${rule.kind}\u0000${rule.provider}\u0000${rule.automationRuleId ?? ""}\u0000${rule.loginId ?? ""}`;
}

/**
 * Two computers' old caps as one: for each kind of rule, the lower limit and
 * the stronger choices win. `changed` is true when the two disagreed.
 */
export function stricterSpendCaps(a: SpendCapSettings, b: SpendCapSettings): { settings: SpendCapSettings; changed: boolean; dropped: number } {
  // Two rules for one slot, in either input, join the same way: the lower
  // limit and the stronger answer. Distinct slots stay separate.
  const join = (rules: readonly SpendCapRule[]): Map<string, SpendCapRule> => {
    const bySlot = new Map<string, SpendCapRule>();
    for (const rule of rules) {
      const slot = ruleSlot(rule);
      const held = bySlot.get(slot);
      bySlot.set(slot, held
        ? {
            ...held,
            limit: Math.min(held.limit, rule.limit),
            chats: held.chats === "block" || rule.chats === "block" ? "block" : "warn",
            automations: held.automations === "block" || rule.automations === "block" ? "block" : "warn",
          }
        : { ...rule });
    }
    return bySlot;
  };
  const shape = (bySlot: Map<string, SpendCapRule>) =>
    [...bySlot].map(([slot, rule]) => [slot, rule.limit, rule.chats, rule.automations].join("\u0000")).sort().join("\n");
  const joined = join([...a.caps, ...b.caps]);
  // More slots than a row holds: rules for every chat and automation go
  // first, so a general cap is never the one left out.
  const ordered = [...joined.values()];
  if (ordered.length > SPEND_CAP_MAX_RULES) ordered.sort((x, y) => Number(Boolean(x.automationRuleId)) - Number(Boolean(y.automationRuleId)));
  return {
    settings: { ...a, caps: ordered.slice(0, SPEND_CAP_MAX_RULES) },
    dropped: Math.max(0, ordered.length - SPEND_CAP_MAX_RULES),
    // Changed: the join differs from `a`, or `a` has a rule `b` lacks (the two disagreed).
    changed: a.caps.length !== joined.size
      || shape(join(a.caps)) !== shape(joined)
      || a.caps.some((rule) => !b.caps.some((other) => ruleSlot(other) === ruleSlot(rule))),
  };
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

export function formatUsd(value: number): string {
  if (value >= 100) return `$${Math.round(value)}`;
  return `$${value.toFixed(2)}`;
}

export function spendCapKindLabel(kind: SpendCapKind): string {
  switch (kind) {
    case "usd-per-day": return "Dollars a day";
    case "usd-per-week": return "Dollars a week";
    case "five-hour-percent": return "% of 5-hour window";
    case "weekly-percent": return "% of weekly window";
    case "monthly-percent": return "% of monthly window";
    case "usd-per-run": return "Dollars a run";
  }
}

export function spendCapProviderLabel(provider: string): string {
  if (provider === "any") return "Any provider";
  return spendCapProviderRow(provider)?.label ?? provider;
}
