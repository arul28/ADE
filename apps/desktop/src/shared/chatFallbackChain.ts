import { getModelById, resolveModelAlias } from "./modelRegistry";
import type { AgentChatProvider } from "./types/chat";
import { isProviderInstanceProvider } from "./types/providerInstances";
import { usageLimitResumeProviderLabel } from "./usageLimitResumePresentation";

/**
 * A chat's fallback chain: the backup models a chat moves down when its own
 * model stops at a usage limit. The chat's current model is the top and is
 * never stored here; the chain holds only what comes after it, in order.
 *
 * The host owns the chain and its live state (`AgentChatSession.fallbackChain`
 * and `.fallbackChainState`); clients read them from the session summary and
 * `session_meta_updated`, and change them only through `chat.setFallbackChain`.
 * A model change made by a person or an agent removes the chain
 * (`AgentChatUpdateSessionResult.fallbackChainRemoved`).
 */

/** The notice, and the CLI's line, when a model change removed a chat's chain. */
export const FALLBACK_CHAIN_REMOVED_MESSAGE = "This chat's fallback chain was removed because the model changed.";

/** At most this many steps after the chat's own model. */
export const FALLBACK_CHAIN_MAX_STEPS = 6;

/** Without a published reset, a model left at a limit counts as limited for this long (the CTO's rule too). */
export const FALLBACK_CHAIN_RETRY_MS = 30 * 60_000;

/**
 * Which account runs a step. Only for providers with several accounts in
 * DAEX (Claude and Codex, `providerInstances.ts`). Absent means the
 * provider's default account on the chat's machine.
 */
export type AgentChatFallbackAccountRule =
  | { kind: "account"; instanceId: string }
  | { kind: "most_room" };

export type AgentChatFallbackStep = {
  /** Model registry id (`getModelById`). */
  modelId: string;
  /** The provider that model runs on, filled by the host from the registry. */
  provider: AgentChatProvider;
  /** Reasoning effort for this step; absent keeps the provider's default. */
  reasoningEffort?: string | null;
  account?: AgentChatFallbackAccountRule | null;
  /**
   * The named account as people read it (its email, else its label; never
   * the raw id), filled by the host when the chain is saved or arrives from
   * another machine. Absent for `most_room` and for no account rule.
   */
  accountLabel?: string;
};

/** What happens when no step is left: wait for the reset (and auto-resume), or stop and wait for the person. */
export type AgentChatFallbackChainEnd = "wait" | "stop";

export type AgentChatFallbackChain = {
  steps: AgentChatFallbackStep[];
  end: AgentChatFallbackChainEnd;
  /** Go back to the model the chain left once its limit resets (between turns only). */
  returnWhenReset: boolean;
  updatedAt: string;
};

/**
 * One step as a caller sends it. `account` also takes a string: `auto` (or
 * `most_room`) for most room left, else an account id or its email.
 */
export type AgentChatFallbackStepInput = {
  modelId: string;
  reasoningEffort?: string | null;
  account?: AgentChatFallbackAccountRule | string | null;
};

export type AgentChatFallbackChainInput = {
  steps: AgentChatFallbackStepInput[];
  end?: AgentChatFallbackChainEnd;
  returnWhenReset?: boolean;
};

/** A model as the chain names it in its state: what it ran on, and a label for notices. */
export type AgentChatFallbackModelRef = {
  provider: AgentChatProvider;
  modelId: string | null;
  /** The session's `model` string (what a preset or a CLI-wrapped model launches). */
  model: string;
  reasoningEffort: string | null;
  /** Claude and Codex: the account it ran on; null elsewhere. */
  instanceId: string | null;
  label: string;
};

/** A provider account (or a whole provider, when it has one account) this chat left at a limit. */
export type AgentChatFallbackLimitedRun = {
  provider: AgentChatProvider;
  instanceId: string | null;
  /**
   * The model that hit the limit there (`fallbackModelKey`). Another model on
   * the same account is not blocked by it (Claude has per-model limits).
   * Absent on records from before this field: they block the whole account.
   */
  modelKey?: string | null;
  /** ISO instant it counts as limited until: the published reset, else 30 minutes after the limit. */
  until: string;
  resetKnown: boolean;
};

export type AgentChatFallbackSkipReason =
  | "unknown_model"
  | "unavailable"
  | "account_signed_out"
  | "no_account_with_room"
  | "same_account"
  | "still_limited"
  | "switch_refused";

export type AgentChatFallbackSkip = {
  stepIndex: number;
  label: string;
  reason: AgentChatFallbackSkipReason;
  /** One sentence for the notice and the UI. */
  detail: string;
};

export type AgentChatFallbackMove = {
  at: string;
  /** `moved` down a step, `returned` to the model the chain left, or the chain's end (`wait` / `stop`). */
  outcome: "moved" | "returned" | "wait" | "stop";
  from: string;
  /** The step moved to (null when the chain ended or the chat returned). */
  toStepIndex: number | null;
  to: string | null;
  skipped: AgentChatFallbackSkip[];
};

/**
 * The chain's live state. Persisted with the chat, so it survives a restart
 * and follows the chat.
 */
export type AgentChatFallbackChainState = {
  /** The step the chat runs on now; null while it is on its own model. */
  stepIndex: number | null;
  /** The model the chain first moved the chat away from; null while on it. */
  origin: AgentChatFallbackModelRef | null;
  /** When `returnWhenReset` is on and the chat is on a step: when it goes back to `origin` (between turns). */
  returnAt: string | null;
  /** Accounts and providers this chat left at a limit, and until when they count as limited. */
  limited: AgentChatFallbackLimitedRun[];
  lastMove: AgentChatFallbackMove | null;
  /** A move waiting for the limited turn to end. Kept so a restart still runs it. */
  pendingMove: { turnId: string | null; since: string; limitedModelKey: string } | null;
};

/** What `chat.getFallbackChain` and `chat.setFallbackChain` answer. */
export type AgentChatFallbackChainView = {
  sessionId: string;
  provider: AgentChatProvider;
  modelId: string | null;
  fallbackChain: AgentChatFallbackChain | null;
  fallbackChainState: AgentChatFallbackChainState | null;
  /** False on chats that cannot carry a chain (the CTO, subagents, side chats). */
  supported: boolean;
  unsupportedReason?: string;
  /** Whether the chat's current provider reports usage limits, so the chain can start from it. */
  canFallFromCurrent: boolean;
  /**
   * The chat's own model is stopped at a live usage limit now (its reset when
   * the provider published one); null while it runs. With no chain yet there
   * is no chain state to say so.
   */
  limitedNow?: { resetAt: string | null } | null;
  /** Plain sentences about the chain (steps that cannot fall further, a top that cannot fall). */
  notes: string[];
};

export type AgentChatSetFallbackChainArgs = {
  sessionId: string;
  /** `null` clears the chain. */
  chain: AgentChatFallbackChainInput | null;
};

export type AgentChatGetFallbackChainArgs = {
  sessionId: string;
};

/**
 * Providers whose chat runtime reports a usage limit as a structured signal
 * the host reads (`armUsageLimitAutoResume`), so a chain can start from them:
 * - Claude: `rate_limit_event` and result-frame usage errors.
 * - Codex: the app server's usage-limit error and `account/rateLimits`.
 * - Cursor: the SDK's rate-limit / out-of-usage errors (`cursorSdkErrors.ts`).
 * - OpenCode: typed usage limits (`openCodeUsageLimit`) and 429s.
 * - Copilot: the SDK's `rate_limit` error category.
 * - Droid: a thrown 429 / rate-limit error from its SDK (no reset time).
 * - Antigravity: the ACP dialect's turn outcome (`antigravityTurnOutcome.ts`).
 * The others (Pi, Muse, Qwen, Kimi, Grok, Devin) give no such signal, so a
 * chat on them cannot fall; they can still be steps to fall to.
 */
const PROVIDERS_REPORTING_USAGE_LIMIT: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "cursor",
  "opencode",
  "copilot",
  "droid",
  "antigravity",
]);

export function providerReportsUsageLimit(provider: string | null | undefined): boolean {
  return PROVIDERS_REPORTING_USAGE_LIMIT.has((provider ?? "").trim().toLowerCase());
}

/** Whether a step on this provider may carry an account rule. */
export function providerHasFallbackAccounts(provider: string | null | undefined): boolean {
  return isProviderInstanceProvider(provider);
}

/** One key per provider account (or per provider, when it has one account). */
export function fallbackRunKey(provider: string, instanceId: string | null | undefined): string {
  const account = isProviderInstanceProvider(provider) ? instanceId?.trim() ?? "" : "";
  return `${provider}@${account}`;
}

/** One key per model, the way a pending move remembers the model that hit the limit. */
export function fallbackModelKey(provider: string, modelId: string | null | undefined, model: string | null | undefined): string {
  return `${provider}/${(modelId?.trim() || model?.trim() || "").toLowerCase()}`;
}

/** "Claude", "Codex", ... */
export function fallbackProviderLabel(provider: string | null | undefined): string {
  return usageLimitResumeProviderLabel(provider);
}

/** "Codex GPT-6.2", or "Claude Opus 5" when the model's own name already says the provider. */
export function fallbackModelLabel(provider: string, modelId: string | null | undefined, model?: string | null): string {
  const descriptor = modelId ? getModelById(modelId) ?? resolveModelAlias(modelId) : undefined;
  const name = descriptor?.displayName?.trim() || model?.trim() || modelId?.trim() || "its model";
  const providerLabel = fallbackProviderLabel(provider);
  return name.toLowerCase().startsWith(providerLabel.toLowerCase()) ? name : `${providerLabel} ${name}`;
}

/** A step's label for notices and the CLI: the model, its effort and its account rule. */
export function fallbackStepLabel(
  step: Pick<AgentChatFallbackStep, "provider" | "modelId" | "reasoningEffort" | "account" | "accountLabel">,
  accountLabel?: (instanceId: string) => string | null,
): string {
  const parts = [fallbackModelLabel(step.provider, step.modelId)];
  if (step.reasoningEffort) parts.push(step.reasoningEffort);
  let label = parts.join(" ");
  if (step.account?.kind === "most_room") label += " · most room";
  else if (step.account?.kind === "account") {
    label += ` · ${step.accountLabel?.trim() || accountLabel?.(step.account.instanceId) || "a named account"}`;
  }
  return label;
}

/**
 * Whether two steps name the same backup: model, provider and account rule
 * (effort aside). Used to keep a chat's place when its chain is edited.
 */
export function sameFallbackStep(
  a: Pick<AgentChatFallbackStep, "modelId" | "provider" | "account">,
  b: Pick<AgentChatFallbackStep, "modelId" | "provider" | "account">,
): boolean {
  if (a.modelId.toLowerCase() !== b.modelId.toLowerCase() || a.provider !== b.provider) return false;
  const ruleA = a.account ?? null;
  const ruleB = b.account ?? null;
  if (!ruleA || !ruleB) return !ruleA && !ruleB;
  if (ruleA.kind !== ruleB.kind) return false;
  return ruleA.kind === "most_room" || (ruleB.kind === "account" && ruleA.instanceId === ruleB.instanceId);
}

const KNOWN_EFFORTS: ReadonlySet<string> = new Set([
  "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultracode", "default",
]);

/**
 * Parse one CLI step: `<model>[:effort][@account|@auto]`. The account is
 * everything after the first `@` (an email keeps its own `@`). The effort is
 * taken only when the text after the last `:` is an effort word, so a local
 * model such as `ollama/qwen2.5:7b` keeps its tag.
 */
export function parseFallbackStepSpec(spec: string): AgentChatFallbackStepInput {
  const trimmed = spec.trim();
  if (!trimmed) throw new Error("A fallback step needs a model id.");
  const at = trimmed.indexOf("@");
  const head = at >= 0 ? trimmed.slice(0, at).trim() : trimmed;
  const accountText = at >= 0 ? trimmed.slice(at + 1).trim() : "";
  if (at >= 0 && !accountText) throw new Error(`Step "${trimmed}" has an empty account after @.`);
  let modelId = head;
  let reasoningEffort: string | undefined;
  const colon = head.lastIndexOf(":");
  if (colon >= 0) {
    const suffix = head.slice(colon + 1).trim().toLowerCase();
    if (KNOWN_EFFORTS.has(suffix)) {
      modelId = head.slice(0, colon).trim();
      reasoningEffort = suffix;
    }
  }
  if (!modelId) throw new Error(`Step "${trimmed}" has no model id.`);
  return {
    modelId,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(accountText ? { account: accountText } : {}),
  };
}

/** A string account rule as callers write it: `auto` / `most_room` / `most-room`, else an account id or email. */
export function readFallbackAccountRule(
  value: AgentChatFallbackAccountRule | string | null | undefined,
): AgentChatFallbackAccountRule | { kind: "named"; value: string } | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    const lower = text.toLowerCase();
    if (lower === "auto" || lower === "most_room" || lower === "most-room" || lower === "most room") return { kind: "most_room" };
    return { kind: "named", value: text };
  }
  if (value.kind === "most_room") return { kind: "most_room" };
  if (value.kind === "account" && typeof value.instanceId === "string" && value.instanceId.trim()) {
    return { kind: "named", value: value.instanceId.trim() };
  }
  return null;
}

/**
 * Why a resolved step cannot take the chat now, from the facts the chain
 * keeps: the model on the account (or provider) that just hit the limit, and
 * the ones this chat already left at a limit whose reset has not passed. A
 * different model on the same account may run (Claude limits per model).
 * Null when it can.
 */
export function fallbackRunSkip(args: {
  provider: string;
  instanceId: string | null;
  /** The step's model (`fallbackModelKey`). */
  modelKey: string;
  limitedKey: string;
  /** The model that just hit the limit (`fallbackModelKey`). */
  limitedModelKey: string;
  limited: readonly AgentChatFallbackLimitedRun[];
  nowMs: number;
}): { reason: "same_account" | "still_limited"; detail: string } | null {
  const key = fallbackRunKey(args.provider, args.instanceId);
  const providerLabel = fallbackProviderLabel(args.provider);
  const hasAccounts = isProviderInstanceProvider(args.provider);
  if (key === args.limitedKey && args.modelKey === args.limitedModelKey) {
    return {
      reason: "same_account",
      detail: hasAccounts
        ? `it is the model that just hit the limit, on the same ${providerLabel} account`
        : `it is the ${providerLabel} model that just hit the limit`,
    };
  }
  const left = args.limited.find((run) => fallbackRunKey(run.provider, run.instanceId) === key
    && (!run.modelKey || run.modelKey === args.modelKey));
  const untilMs = left ? Date.parse(left.until) : Number.NaN;
  if (left && Number.isFinite(untilMs) && untilMs > args.nowMs) {
    return {
      reason: "still_limited",
      detail: hasAccounts
        ? `this chat left it on that ${providerLabel} account at a limit that has not reset yet`
        : `this chat left it on ${providerLabel} at a limit that has not reset yet`,
    };
  }
  return null;
}

/** Record (or refresh) a model on a provider account left at a limit, dropping entries whose time has passed. */
export function withLimitedRun(
  limited: readonly AgentChatFallbackLimitedRun[],
  run: AgentChatFallbackLimitedRun,
  nowMs: number,
): AgentChatFallbackLimitedRun[] {
  const key = `${fallbackRunKey(run.provider, run.instanceId)}/${run.modelKey ?? ""}`;
  return [
    ...limited.filter((entry) => {
      if (`${fallbackRunKey(entry.provider, entry.instanceId)}/${entry.modelKey ?? ""}` === key) return false;
      const untilMs = Date.parse(entry.until);
      return Number.isFinite(untilMs) && untilMs > nowMs;
    }),
    run,
  ];
}

export function emptyFallbackChainState(): AgentChatFallbackChainState {
  return { stepIndex: null, origin: null, returnAt: null, limited: [], lastMove: null, pendingMove: null };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function parseAccountRule(value: unknown): AgentChatFallbackAccountRule | null {
  if (!isRecord(value)) return null;
  if (value.kind === "most_room") return { kind: "most_room" };
  const instanceId = readString(value.instanceId);
  return value.kind === "account" && instanceId ? { kind: "account", instanceId } : null;
}

/** A stored chain, read back defensively. Null when nothing usable is left. */
export function parseFallbackChain(value: unknown): AgentChatFallbackChain | null {
  if (!isRecord(value) || !Array.isArray(value.steps)) return null;
  const steps: AgentChatFallbackStep[] = [];
  for (const raw of value.steps.slice(0, FALLBACK_CHAIN_MAX_STEPS)) {
    if (!isRecord(raw)) continue;
    const modelId = readString(raw.modelId);
    const provider = readString(raw.provider);
    if (!modelId || !provider) continue;
    const account = isProviderInstanceProvider(provider) ? parseAccountRule(raw.account) : null;
    const reasoningEffort = readString(raw.reasoningEffort);
    const accountLabel = account?.kind === "account" ? readString(raw.accountLabel)?.slice(0, 320) : null;
    steps.push({
      modelId,
      provider,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(account ? { account } : {}),
      ...(accountLabel ? { accountLabel } : {}),
    });
  }
  if (!steps.length) return null;
  return {
    steps,
    end: value.end === "stop" ? "stop" : "wait",
    returnWhenReset: value.returnWhenReset === true,
    updatedAt: readString(value.updatedAt) ?? new Date(0).toISOString(),
  };
}

function parseModelRef(value: unknown): AgentChatFallbackModelRef | null {
  if (!isRecord(value)) return null;
  const provider = readString(value.provider);
  const model = readString(value.model);
  if (!provider || !model) return null;
  return {
    provider,
    modelId: readString(value.modelId),
    model,
    reasoningEffort: readString(value.reasoningEffort),
    instanceId: readString(value.instanceId),
    label: readString(value.label) ?? fallbackModelLabel(provider, readString(value.modelId), model),
  };
}

/** A stored state, read back defensively. */
export function parseFallbackChainState(value: unknown): AgentChatFallbackChainState | null {
  if (!isRecord(value)) return null;
  const stepIndex = typeof value.stepIndex === "number" && Number.isInteger(value.stepIndex) && value.stepIndex >= 0
    ? value.stepIndex
    : null;
  const limited: AgentChatFallbackLimitedRun[] = Array.isArray(value.limited)
    ? value.limited.flatMap((raw): AgentChatFallbackLimitedRun[] => {
      if (!isRecord(raw)) return [];
      const provider = readString(raw.provider);
      const until = readString(raw.until);
      if (!provider || !until || !Number.isFinite(Date.parse(until))) return [];
      const modelKey = readString(raw.modelKey);
      return [{
        provider,
        instanceId: readString(raw.instanceId),
        ...(modelKey ? { modelKey } : {}),
        until,
        resetKnown: raw.resetKnown === true,
      }];
    })
    : [];
  const pending = isRecord(value.pendingMove) ? value.pendingMove : null;
  const pendingSince = pending ? readString(pending.since) : null;
  const pendingKey = pending ? readString(pending.limitedModelKey) : null;
  const lastMove = isRecord(value.lastMove) && typeof value.lastMove.at === "string"
    ? value.lastMove as AgentChatFallbackMove
    : null;
  return {
    stepIndex,
    origin: parseModelRef(value.origin),
    returnAt: readString(value.returnAt),
    limited,
    lastMove,
    pendingMove: pendingSince && pendingKey
      ? { turnId: readString(pending?.turnId), since: pendingSince, limitedModelKey: pendingKey }
      : null,
  };
}

/** True when the state carries nothing worth keeping. */
export function isEmptyFallbackChainState(state: AgentChatFallbackChainState | null | undefined): boolean {
  return !state || (
    state.stepIndex == null
    && !state.origin
    && !state.returnAt
    && !state.limited.length
    && !state.lastMove
    && !state.pendingMove
  );
}

/** Plain lines describing a chain, for `daex chat fallback show --text` and notices. */
export function describeFallbackChain(
  chain: AgentChatFallbackChain | null | undefined,
  state: AgentChatFallbackChainState | null | undefined,
  accountLabel?: (instanceId: string) => string | null,
): string[] {
  if (!chain?.steps.length) return ["No fallback chain. This chat waits at a usage limit as usual."];
  const lines = chain.steps.map((step, index) => {
    const here = state?.stepIndex === index ? "  <- on this step now" : "";
    const cannotFall = providerReportsUsageLimit(step.provider) ? "" : " (cannot fall further from here)";
    return `${index + 1}. ${fallbackStepLabel(step, accountLabel)}${cannotFall}${here}`;
  });
  lines.push(chain.end === "stop"
    ? "At the end: stop and wait for you."
    : "At the end: wait for the limit to reset, then continue.");
  if (chain.returnWhenReset) lines.push("Returns to the chat's own model once its limit resets.");
  if (state?.origin) {
    lines.push(state.returnAt && chain.returnWhenReset
      ? `Moved from ${state.origin.label}; goes back after ${state.returnAt}.`
      : `Moved from ${state.origin.label}.`);
  }
  return lines;
}
