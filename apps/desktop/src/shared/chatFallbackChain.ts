import { BRAND } from "./brand";
import { AdeExpectedError } from "./expectedError";
import { unknownModelHint } from "./launchModelRule";
import { getModelById, resolveModelAlias, resolveProviderGroupForModel, type ModelDescriptor } from "./modelRegistry";
import {
  ctoProvidersFor,
  type AgentChatProvider,
  type AgentChatRuntimeActor,
  type AgentChatSpawnKind,
  type ChatProviderId,
} from "./types/chat";
import { isProviderInstanceProvider } from "./types/providerInstances";
import { usageLimitResumeProviderLabel } from "./usageLimitResumePresentation";

/**
 * A chat's fallback chain: the backup models a chat moves down when its own
 * model stops at a usage limit, or fails in another way the person turned on
 * for the chain (`triggers`). The chat's current model is the top and is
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

/** Without a published reset, a model left at a limit counts as limited for this long. */
export const FALLBACK_CHAIN_RETRY_MS = 30 * 60_000;

/** `FALLBACK_CHAIN_RETRY_MS` as notices and the CLI say it ("30 minutes"). */
export const FALLBACK_CHAIN_RETRY_TEXT = `${FALLBACK_CHAIN_RETRY_MS / 60_000} minutes`;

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

/**
 * A failure that moves a chat down its chain. `usage_limit` is always on;
 * the person turns the others on per chain. Each is read off the failed
 * turn's error (`fallbackTriggerOfFailure` in the chain engine).
 */
export type AgentChatFallbackTrigger =
  | "usage_limit"
  | "overloaded"
  | "model_unavailable"
  | "budget"
  | "access"
  | "cli_missing";

/** A trigger other than a usage limit: no reset is published, so it counts for `FALLBACK_CHAIN_RETRY_MS`. */
export type FallbackFailureTrigger = Exclude<AgentChatFallbackTrigger, "usage_limit">;

/** Every trigger, in the order the editor and the CLI list them. */
export const FALLBACK_CHAIN_TRIGGERS: readonly AgentChatFallbackTrigger[] = [
  "usage_limit", "overloaded", "model_unavailable", "budget", "access", "cli_missing",
];

/** A chain's triggers when it names none. */
export const DEFAULT_FALLBACK_CHAIN_TRIGGERS: readonly AgentChatFallbackTrigger[] = ["usage_limit"];

/**
 * What the editor, the CLI and notices call each trigger: the source of
 * every client's copy (the iPhone's labels match these).
 */
export const FALLBACK_TRIGGER_COPY: Readonly<Record<AgentChatFallbackTrigger, { label: string; line: string; reason: string }>> = {
  usage_limit: {
    label: "Usage limit",
    line: "The plan or rate limit ran out. Always on.",
    reason: "usage limit reached",
  },
  overloaded: {
    label: "Provider overloaded",
    line: "The provider's servers are busy or failing (overloaded, a 5xx error).",
    reason: "provider overloaded",
  },
  model_unavailable: {
    label: "Model unavailable",
    line: "The provider does not serve this model now, or not to this account.",
    reason: "model unavailable",
  },
  budget: {
    label: "Out of credits",
    line: "The account or API key has no money or credits left.",
    reason: "out of credits",
  },
  access: {
    label: "No access",
    line: "Signed out, or the account or plan does not allow this model.",
    reason: "no access on this account or plan",
  },
  cli_missing: {
    label: "CLI missing",
    line: "The provider's own program is not installed on this machine.",
    reason: "its CLI is not installed",
  },
};

const TRIGGER_SET: ReadonlySet<string> = new Set(FALLBACK_CHAIN_TRIGGERS);

/** A trigger other than a usage limit, by its stored name. */
export function isFallbackFailureTrigger(value: unknown): value is FallbackFailureTrigger {
  return typeof value === "string" && value !== "usage_limit" && TRIGGER_SET.has(value);
}

/**
 * Triggers read defensively: unknown values dropped, `usage_limit` always
 * first, the rest in `FALLBACK_CHAIN_TRIGGERS` order, no repeats. Anything
 * that is not a list reads as the default.
 */
export function parseFallbackTriggers(value: unknown): AgentChatFallbackTrigger[] {
  const given = new Set(Array.isArray(value)
    ? value.flatMap((entry) => (typeof entry === "string" && TRIGGER_SET.has(entry.trim().toLowerCase()) ? [entry.trim().toLowerCase()] : []))
    : []);
  return FALLBACK_CHAIN_TRIGGERS.filter((trigger) => trigger === "usage_limit" || given.has(trigger));
}

/** The triggers a chain moves on (absent: usage limits only). */
export function fallbackChainTriggers(chain: Pick<AgentChatFallbackChain, "triggers"> | null | undefined): AgentChatFallbackTrigger[] {
  return parseFallbackTriggers(chain?.triggers);
}

/**
 * Which failures each provider's chat gives DAEX a signal for, so a chain
 * can fall from it on that trigger. Every provider's failed turn reaches the
 * host as an error event that one classifier reads (`turnFailureKind`: the
 * runtime's category, then the error's own words), so the text-read triggers
 * hold for all of them when the provider's words say so; typed signals
 * (Codex's `codexErrorInfo`, Copilot's `errorType`, Cursor's error kinds)
 * sharpen some. `usage_limit` follows `reportsUsageLimit`, `cli_missing`
 * follows `hasOwnCli`.
 */
export function providerDetectsFallbackTrigger(provider: string | null | undefined, trigger: AgentChatFallbackTrigger): boolean {
  const id = fallbackChatProviderId(provider);
  if (!id) return false;
  if (trigger === "usage_limit") return FALLBACK_PROVIDER_TRAITS[id].reportsUsageLimit;
  if (trigger === "cli_missing") return FALLBACK_PROVIDER_TRAITS[id].hasOwnCli;
  return true;
}

/** The triggers at least one of these providers can detect, in list order. */
export function detectableFallbackTriggers(providers: ReadonlyArray<string | null | undefined>): AgentChatFallbackTrigger[] {
  return FALLBACK_CHAIN_TRIGGERS.filter((trigger) => providers.some((provider) => providerDetectsFallbackTrigger(provider, trigger)));
}

export type AgentChatFallbackChain = {
  steps: AgentChatFallbackStep[];
  end: AgentChatFallbackChainEnd;
  /** Go back to the model the chain left once its limit resets (between turns only). */
  returnWhenReset: boolean;
  /**
   * The failures that move the chat down (`AgentChatFallbackTrigger`).
   * Absent means `["usage_limit"]`; `usage_limit` is always implied. Stored
   * only when more than usage limits are on.
   */
  triggers?: AgentChatFallbackTrigger[];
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
  /**
   * The full list of triggers to move on. Absent keeps the chat's current
   * chain's triggers (usage limits only for a new chain); unknown values are
   * dropped and `usage_limit` is always added.
   */
  triggers?: string[];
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
  /** The Custom provider (harness preset) it ran through, so a return restores it. */
  presetId?: string | null;
  /** The stored API key it ran on (machine-local), so a return restores it. */
  credentialId?: string | null;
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
  /** Why the chat left it, when it was not a usage limit (always `FALLBACK_CHAIN_RETRY_MS` then). */
  failure?: FallbackFailureTrigger;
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
  /**
   * A move waiting for the limited turn to end. Kept so a restart still runs
   * it. `failure` names a trigger other than a usage limit.
   */
  pendingMove: {
    turnId: string | null;
    since: string;
    limitedModelKey: string;
    failure?: FallbackFailureTrigger;
  } | null;
};

/** What `chat.getFallbackChain` and `chat.setFallbackChain` answer. */
export type AgentChatFallbackChainView = {
  sessionId: string;
  provider: AgentChatProvider;
  modelId: string | null;
  fallbackChain: AgentChatFallbackChain | null;
  fallbackChainState: AgentChatFallbackChainState | null;
  /** False on chats that cannot carry a chain (subagents, side chats). */
  supported: boolean;
  unsupportedReason?: string;
  /**
   * The only providers a step may run on, when the chat limits them (the
   * CTO runs only where a message can join a running turn); absent means any.
   */
  allowedStepProviders?: AgentChatProvider[];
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
  /** The triggers this host understands (absent on an older host: usage limits only). */
  supportedTriggers?: AgentChatFallbackTrigger[];
  /**
   * The triggers at least one provider of this chat can detect: the chat's
   * own (or the model a chain moved it from) and every step's.
   */
  detectableTriggers?: AgentChatFallbackTrigger[];
};

export type AgentChatSetFallbackChainArgs = {
  sessionId: string;
  /** `null` clears the chain. */
  chain: AgentChatFallbackChainInput | null;
  /**
   * Who made the call, stamped by the runtime's RPC layer (see
   * `AgentChatRuntimeActor`). An agent's chain may not name a step the agent
   * could not switch the chat to itself. Absent means a person.
   */
  runtimeActor?: AgentChatRuntimeActor;
};

export type AgentChatGetFallbackChainArgs = {
  sessionId: string;
};

/**
 * What the chain needs to know about each provider. Keyed by every chat
 * provider, so a new one forces a decision here.
 *
 * `reportsUsageLimit`: its chat runtime reports a usage limit as a structured
 * signal the host reads (`armUsageLimitAutoResume`), so a chain can start
 * from it:
 * - Claude: `rate_limit_event` and result-frame usage errors.
 * - Codex: the app server's usage-limit error and `account/rateLimits`.
 * - Cursor: the SDK's rate-limit / out-of-usage errors (`cursorSdkErrors.ts`).
 * - OpenCode: typed usage limits (`openCodeUsageLimit`) and 429s.
 * - Copilot: the SDK's `rate_limit` error category.
 * - Droid: a thrown 429 / rate-limit error from its SDK (no reset time).
 * - Antigravity: the ACP dialect's turn outcome (`antigravityTurnOutcome.ts`).
 * The others (Pi, Muse, Qwen, Kimi, Grok, Devin) give no such signal, so a
 * chat on them cannot fall; they can still be steps to fall to.
 *
 * `needsOwnCli`: it runs only through its own CLI, so a machine without that
 * CLI signed in cannot take a step on it. Claude and Codex are checked by
 * account; Cursor, OpenCode and Pi can run on keys, and Devin can run in its
 * cloud, so only a failed sign-in rules them out.
 *
 * `hasOwnCli`: a program of the provider's own runs the chat, so "CLI
 * missing" is a failure DAEX can see for it. Cursor and Pi run inside
 * DAEX's SDK workers, so they have none to be missing.
 */
export const FALLBACK_PROVIDER_TRAITS: Readonly<Record<ChatProviderId, {
  reportsUsageLimit: boolean;
  needsOwnCli: boolean;
  hasOwnCli: boolean;
}>> = {
  claude: { reportsUsageLimit: true, needsOwnCli: false, hasOwnCli: true },
  codex: { reportsUsageLimit: true, needsOwnCli: false, hasOwnCli: true },
  cursor: { reportsUsageLimit: true, needsOwnCli: false, hasOwnCli: false },
  droid: { reportsUsageLimit: true, needsOwnCli: true, hasOwnCli: true },
  opencode: { reportsUsageLimit: true, needsOwnCli: false, hasOwnCli: true },
  pi: { reportsUsageLimit: false, needsOwnCli: false, hasOwnCli: false },
  muse: { reportsUsageLimit: false, needsOwnCli: true, hasOwnCli: true },
  qwen: { reportsUsageLimit: false, needsOwnCli: true, hasOwnCli: true },
  kimi: { reportsUsageLimit: false, needsOwnCli: true, hasOwnCli: true },
  grok: { reportsUsageLimit: false, needsOwnCli: true, hasOwnCli: true },
  copilot: { reportsUsageLimit: true, needsOwnCli: true, hasOwnCli: true },
  devin: { reportsUsageLimit: false, needsOwnCli: false, hasOwnCli: true },
  antigravity: { reportsUsageLimit: true, needsOwnCli: true, hasOwnCli: true },
};

/** The provider as a key of `FALLBACK_PROVIDER_TRAITS`, or null for one the chain does not know. */
export function fallbackChatProviderId(provider: string | null | undefined): ChatProviderId | null {
  const key = (provider ?? "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(FALLBACK_PROVIDER_TRAITS, key) ? key as ChatProviderId : null;
}

export function providerReportsUsageLimit(provider: string | null | undefined): boolean {
  const id = fallbackChatProviderId(provider);
  return id ? FALLBACK_PROVIDER_TRAITS[id].reportsUsageLimit : false;
}

/**
 * Why a chat cannot carry a fallback chain, or null when it can: a subagent
 * (its parent decides) and a side chat (it stays on its main chat's model).
 * The host, the chat view and the session menu all ask this one rule. A
 * provider CLI in a terminal is refused separately: it is not a chat.
 */
export function fallbackChainUnsupportedReason(session: {
  spawnKind?: AgentChatSpawnKind | null;
  sideChatParentSessionId?: string | null;
}): string | null {
  if (session.spawnKind === "subagent") {
    return "A subagent chat does not use a fallback chain; at a limit, its parent decides.";
  }
  if (session.sideChatParentSessionId) {
    return "A side chat stays on its main chat's model, so it cannot carry a fallback chain.";
  }
  return null;
}

/**
 * The only providers this chat's steps may run on, or null for any. The CTO
 * runs only on a provider whose chat takes a message mid-turn
 * (`CTO_LIVE_REDIRECT_PROVIDERS`), and a scout in its home's bots scope (its
 * chat carries its `botId`) on the narrower `ctoProvidersFor` list; the
 * switch itself refuses the others.
 */
export function fallbackAllowedStepProviders(session: { identityKey?: string | null; botId?: string | null }): AgentChatProvider[] | null {
  return session.identityKey === "cto" ? [...ctoProvidersFor(session)] : null;
}

/** Why `provider` cannot be one of this chat's steps (`fallbackAllowedStepProviders`), or null when it can. */
export function fallbackStepProviderRefusal(session: { identityKey?: string | null; botId?: string | null }, provider: string): string | null {
  const allowed: readonly string[] | null = fallbackAllowedStepProviders(session);
  if (!allowed || allowed.includes(provider.trim().toLowerCase())) return null;
  const who = session.botId?.trim() ? `this ${BRAND.BOT_NOUN}` : "the CTO";
  return `${who} runs only on ${fallbackProviderListText(allowed)}, so ${usageLimitResumeProviderLabel(provider)} cannot be one of its backups`;
}

/** "Claude, Codex, Cursor, OpenCode or Copilot". */
export function fallbackProviderListText(providers: readonly string[]): string {
  const labels = providers.map((id) => usageLimitResumeProviderLabel(id));
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}` : labels[0] ?? "";
}

/** What an older host says when it refuses a chain on the CTO (it kept its own backup list then). */
const OLDER_HOST_CTO_REFUSAL = /CTO has its own fallback models/i;

/**
 * A host's refusal of a chain, as a client shows it. An older CTO home
 * refuses any chain on the CTO with words about a list this build no longer
 * has; the fix is an update on that computer.
 */
export function fallbackChainRefusalText(message: string): string;
export function fallbackChainRefusalText(message: string | null | undefined): string | null;
export function fallbackChainRefusalText(message: string | null | undefined): string | null {
  if (!message) return null;
  return OLDER_HOST_CTO_REFUSAL.test(message)
    ? `Update ${BRAND.NAME} on the CTO's computer to edit its fallback chain.`
    : message;
}

/**
 * A named account this machine does not have (the chat came from another
 * machine with no login of that email here) is stored as
 * `missing:<email>`. It never resolves, so the step skips at run time, and a
 * save refuses it until another account is picked.
 */
const FALLBACK_MISSING_ACCOUNT_PREFIX = "missing:";

/** The account id a missing named account is stored under. */
export function missingFallbackAccountId(email: string | null | undefined): string {
  return `${FALLBACK_MISSING_ACCOUNT_PREFIX}${email?.trim() || "account"}`;
}

export function isMissingFallbackAccount(rule: AgentChatFallbackAccountRule | null | undefined): boolean {
  return rule?.kind === "account" && rule.instanceId.startsWith(FALLBACK_MISSING_ACCOUNT_PREFIX);
}

/** The email a missing named account was stored with, or null when the rule is not a missing account. */
export function missingFallbackAccountEmail(rule: AgentChatFallbackAccountRule | null | undefined): string | null {
  if (rule?.kind !== "account" || !isMissingFallbackAccount(rule)) return null;
  return rule.instanceId.slice(FALLBACK_MISSING_ACCOUNT_PREFIX.length).trim() || null;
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

/** "Codex GPT-6.2", or "Claude Opus 5" when the model's own name already says the provider. */
export function fallbackModelLabel(provider: string, modelId: string | null | undefined, model?: string | null): string {
  const descriptor = modelId ? getModelById(modelId) ?? resolveModelAlias(modelId) : undefined;
  const name = descriptor?.displayName?.trim() || model?.trim() || modelId?.trim() || "its model";
  const providerLabel = usageLimitResumeProviderLabel(provider);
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
  /** Why the chat is moving now, when it is not a usage limit. */
  failure?: FallbackFailureTrigger | null;
}): { reason: "same_account" | "still_limited"; detail: string } | null {
  const key = fallbackRunKey(args.provider, args.instanceId);
  const providerLabel = usageLimitResumeProviderLabel(args.provider);
  const hasAccounts = isProviderInstanceProvider(args.provider);
  if (key === args.limitedKey && args.modelKey === args.limitedModelKey) {
    const what = args.failure
      ? `just failed (${FALLBACK_TRIGGER_COPY[args.failure].reason})`
      : "just hit the limit";
    return {
      reason: "same_account",
      detail: hasAccounts
        ? `it is the model that ${what}, on the same ${providerLabel} account`
        : `it is the ${providerLabel} model that ${what}`,
    };
  }
  const left = args.limited.find((run) => fallbackRunKey(run.provider, run.instanceId) === key
    && (!run.modelKey || run.modelKey === args.modelKey));
  const untilMs = left ? Date.parse(left.until) : Number.NaN;
  if (left && Number.isFinite(untilMs) && untilMs > args.nowMs) {
    if (left.failure) {
      return {
        reason: "still_limited",
        detail: `this chat left it less than ${FALLBACK_CHAIN_RETRY_TEXT} ago (${FALLBACK_TRIGGER_COPY[left.failure].reason})`,
      };
    }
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
  const triggers = parseFallbackTriggers(value.triggers);
  return {
    steps,
    end: value.end === "stop" ? "stop" : "wait",
    returnWhenReset: value.returnWhenReset === true,
    ...(triggers.length > 1 ? { triggers } : {}),
    updatedAt: readString(value.updatedAt) ?? new Date(0).toISOString(),
  };
}

/** A failure a chain can move on other than a usage limit, read back defensively. */
function readFailure(value: unknown): FallbackFailureTrigger | null {
  return isFallbackFailureTrigger(value) ? value : null;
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
    presetId: readString(value.presetId),
    credentialId: readString(value.credentialId),
    label: readString(value.label) ?? fallbackModelLabel(provider, readString(value.modelId), model),
  };
}

const MOVE_OUTCOMES: ReadonlySet<string> = new Set(["moved", "returned", "wait", "stop"]);
const SKIP_REASONS: ReadonlySet<string> = new Set<AgentChatFallbackSkipReason>([
  "unknown_model", "unavailable", "account_signed_out", "no_account_with_room", "same_account", "still_limited", "switch_refused",
]);

function parseFallbackMove(value: unknown): AgentChatFallbackMove | null {
  if (!isRecord(value)) return null;
  const at = readString(value.at);
  const outcome = typeof value.outcome === "string" && MOVE_OUTCOMES.has(value.outcome)
    ? value.outcome as AgentChatFallbackMove["outcome"]
    : null;
  if (!at || !outcome) return null;
  const toStepIndex = typeof value.toStepIndex === "number" && Number.isInteger(value.toStepIndex) && value.toStepIndex >= 0
    ? value.toStepIndex
    : null;
  const skipped: AgentChatFallbackSkip[] = Array.isArray(value.skipped)
    ? value.skipped.flatMap((raw): AgentChatFallbackSkip[] => {
      if (!isRecord(raw)) return [];
      const stepIndex = typeof raw.stepIndex === "number" && Number.isInteger(raw.stepIndex) && raw.stepIndex >= 0 ? raw.stepIndex : null;
      const reason = typeof raw.reason === "string" && SKIP_REASONS.has(raw.reason)
        ? raw.reason as AgentChatFallbackSkipReason
        : null;
      if (stepIndex == null || !reason) return [];
      return [{ stepIndex, label: readString(raw.label) ?? "", reason, detail: readString(raw.detail) ?? "" }];
    })
    : [];
  return {
    at,
    outcome,
    from: readString(value.from) ?? "",
    toStepIndex,
    to: readString(value.to),
    skipped,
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
      const failure = readFailure(raw.failure);
      return [{
        provider,
        instanceId: readString(raw.instanceId),
        ...(modelKey ? { modelKey } : {}),
        until,
        resetKnown: raw.resetKnown === true,
        ...(failure ? { failure } : {}),
      }];
    })
    : [];
  const pending = isRecord(value.pendingMove) ? value.pendingMove : null;
  const pendingSince = pending ? readString(pending.since) : null;
  const pendingKey = pending ? readString(pending.limitedModelKey) : null;
  const pendingFailure = pending ? readFailure(pending.failure) : null;
  return {
    stepIndex,
    origin: parseModelRef(value.origin),
    returnAt: readString(value.returnAt),
    limited,
    lastMove: parseFallbackMove(value.lastMove),
    pendingMove: pendingSince && pendingKey
      ? {
        turnId: readString(pending?.turnId),
        since: pendingSince,
        limitedModelKey: pendingKey,
        ...(pendingFailure ? { failure: pendingFailure } : {}),
      }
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

/**
 * Where a chat on a backup stands, as it travels with a cross-machine move.
 * Account ids are per machine, so the model it left names its account by
 * email; the destination maps it back. The limits it saw stay behind (they
 * name the source's accounts).
 */
export type AgentChatPortableFallbackPlace = {
  stepIndex: number;
  origin: Omit<AgentChatFallbackModelRef, "instanceId"> & { accountEmail: string | null };
  returnAt: string | null;
};

/** A place that arrived with a moved chat, read back defensively against the chain that came with it. */
export function parsePortableFallbackPlace(
  value: unknown,
  chain: AgentChatFallbackChain,
): AgentChatPortableFallbackPlace | null {
  if (!isRecord(value)) return null;
  const stepIndex = typeof value.stepIndex === "number" && Number.isInteger(value.stepIndex) ? value.stepIndex : -1;
  if (stepIndex < 0 || stepIndex >= chain.steps.length) return null;
  const origin = parseModelRef(isRecord(value.origin) ? { ...value.origin, instanceId: null } : null);
  if (!origin) return null;
  const { instanceId: _none, ...rest } = origin;
  const accountEmail = isRecord(value.origin) ? readString(value.origin.accountEmail) : null;
  const returnAt = readString(value.returnAt);
  return {
    stepIndex,
    origin: { ...rest, accountEmail: accountEmail?.includes("@") ? accountEmail : null },
    returnAt: returnAt && Number.isFinite(Date.parse(returnAt)) ? returnAt : null,
  };
}

/** What a new chain starts from: where an old one moved the chat is forgotten; the limits it saw and a move waiting stay. */
export function fallbackStateForNewChain(previousState: AgentChatFallbackChainState | null): AgentChatFallbackChainState | null {
  return previousState
    ? { ...emptyFallbackChainState(), limited: previousState.limited, pendingMove: previousState.pendingMove }
    : null;
}

/**
 * The chain's state after an edit. A chat on a step the edited chain still
 * lists keeps its place (at the step's new position), the model it left and
 * its planned return (dropped when return is turned off, planned when it is
 * turned on). A chat on a step the edit removed starts over; a chat on its
 * own model keeps what it had (the limits it saw, its last move).
 */
export function fallbackStateForEditedChain(
  previousChain: AgentChatFallbackChain | null,
  next: AgentChatFallbackChain,
  previousState: AgentChatFallbackChainState | null,
  nowMs: number = Date.now(),
): AgentChatFallbackChainState | null {
  if (!previousState) return null;
  if (previousState.stepIndex == null) return previousState;
  const onStep = previousChain?.steps[previousState.stepIndex] ?? null;
  const newIndex = onStep ? next.steps.findIndex((step) => sameFallbackStep(step, onStep)) : -1;
  if (newIndex < 0) return fallbackStateForNewChain(previousState);
  let returnAt = next.returnWhenReset ? previousState.returnAt : null;
  const origin = previousState.origin;
  if (next.returnWhenReset && !returnAt && origin) {
    // Turned on while on a step: back when the left model's limit ends.
    const originKey = fallbackRunKey(origin.provider, origin.instanceId);
    const originModelKey = fallbackModelKey(origin.provider, origin.modelId, origin.model);
    const left = previousState.limited.find((run) => fallbackRunKey(run.provider, run.instanceId) === originKey
      && (!run.modelKey || run.modelKey === originModelKey));
    returnAt = left?.until ?? new Date(nowMs + FALLBACK_CHAIN_RETRY_MS).toISOString();
  }
  return { ...previousState, stepIndex: newIndex, returnAt };
}

/** What the host knows when it checks a chain a caller sent. */
export type FallbackChainInputContext = {
  /** The chat's provider now. */
  provider: AgentChatProvider;
  /**
   * The chain's top: the chat's own model, or the model a chain already moved
   * it away from while it runs on a step (that step may stay listed).
   */
  topModelId: string | null;
  topInstanceId: string | null;
  /** The account a step with no account rule runs on: the provider's default here (Claude and Codex). */
  defaultInstanceId: (provider: AgentChatProvider) => string | null;
  /** The step's effort checked against its model; throws a plain sentence when it does not fit. */
  validateEffort: (provider: AgentChatProvider, effort: string, descriptor: ModelDescriptor) => string | null;
  /**
   * A named account of `provider` on this machine (by id or email): its id
   * and the name people read for it, or null when there is none. May throw a
   * plain sentence (an email two accounts share).
   */
  resolveAccount: (provider: AgentChatProvider, value: string) => { instanceId: string; label: string } | null;
  /** Refuses a step this caller could not switch the chat to itself (an agent's permission ceiling). Throws a plain sentence. */
  assertStepAllowed?: (modelId: string) => void;
  /** Why a step's provider cannot run this chat (`fallbackStepProviderRefusal`), or null. */
  refuseStepProvider?: (provider: AgentChatProvider) => string | null;
  /**
   * Given, a step that fails a check is left out (and reported here) instead
   * of refusing the whole chain. For chains DAEX carries over by itself (the
   * CTO's backup list from before the chain), never for a caller's save.
   */
  onInvalidStep?: (index: number, message: string) => void;
  /**
   * `"default"`: a named account this machine does not have is left off its
   * step (reported to `onAccountDropped`), which then runs on the provider's
   * default account. Only for chains DAEX carries over by itself (the CTO's
   * old backup list, a CTO home move); a caller's save is refused instead.
   */
  onUnknownAccount?: "default";
  onAccountDropped?: (index: number) => void;
};

const plainMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Checks a chain a caller sent and fills what the host owns (each step's
 * provider and account name). Every step is checked here: the model exists,
 * its effort fits it, an account rule names an account of that step's own
 * provider, no step repeats another or the chain's top. Throws an expected
 * error naming the step; `notes` are plain sentences about steps that cannot
 * fall further.
 */
export function normalizeFallbackChainInput(
  chain: AgentChatFallbackChainInput,
  ctx: FallbackChainInputContext,
): {
  steps: AgentChatFallbackStep[];
  end: AgentChatFallbackChainEnd;
  returnWhenReset: boolean;
  /** Null when the caller sent none (the host keeps the chain's current ones). */
  triggers: AgentChatFallbackTrigger[] | null;
  notes: string[];
} {
  if (typeof chain !== "object" || !Array.isArray(chain.steps)) {
    throw new AdeExpectedError("chain needs { steps: [{ modelId, reasoningEffort?, account? }], end?, returnWhenReset?, triggers? }, or null to clear it.", "user");
  }
  if (chain.triggers !== undefined && chain.triggers !== null && !Array.isArray(chain.triggers)) {
    throw new AdeExpectedError(`triggers must be a list of: ${FALLBACK_CHAIN_TRIGGERS.join(", ")}.`, "user");
  }
  // A misspelt trigger would save as off; a caller hears it instead.
  const unknownTrigger = (chain.triggers ?? []).find((entry: unknown) => typeof entry !== "string" || !TRIGGER_SET.has(entry.trim().toLowerCase()));
  if (unknownTrigger !== undefined) {
    throw new AdeExpectedError(`Unknown trigger '${String(unknownTrigger)}'. Use: ${FALLBACK_CHAIN_TRIGGERS.join(", ")}.`, "user");
  }
  if (!chain.steps.length) throw new AdeExpectedError("Give at least one fallback step, or clear the chain.", "user");
  if (chain.steps.length > FALLBACK_CHAIN_MAX_STEPS) {
    throw new AdeExpectedError(`A fallback chain holds at most ${FALLBACK_CHAIN_MAX_STEPS} steps after the chat's own model.`, "user");
  }
  if (chain.end !== undefined && chain.end !== "wait" && chain.end !== "stop") {
    throw new AdeExpectedError("end must be \"wait\" or \"stop\".", "user");
  }
  const steps: AgentChatFallbackStep[] = [];
  const seen = new Set<string>();
  const notes: string[] = [];
  const checkStep = (input: AgentChatFallbackStepInput, index: number): void => {
    const position = `Step ${index + 1}`;
    const modelText = typeof input?.modelId === "string" ? input.modelId.trim() : "";
    if (!modelText) throw new AdeExpectedError(`${position} needs a modelId.`, "user");
    const descriptor = getModelById(modelText) ?? resolveModelAlias(modelText);
    if (!descriptor) throw new AdeExpectedError(`${position}: unknown model '${modelText}'. ${unknownModelHint()}`, "user");
    const provider = resolveProviderGroupForModel(descriptor);
    const providerLabel = usageLimitResumeProviderLabel(provider);
    const providerRefused = ctx.refuseStepProvider?.(provider);
    if (providerRefused) throw new AdeExpectedError(`${position}: ${providerRefused[0]!.toUpperCase()}${providerRefused.slice(1)}.`, "user");
    if (ctx.assertStepAllowed) {
      try {
        ctx.assertStepAllowed(descriptor.id);
      } catch (error) {
        throw new AdeExpectedError(`${position}: ${plainMessage(error)}`, "user");
      }
    }
    let reasoningEffort: string | null = null;
    if (input.reasoningEffort != null && String(input.reasoningEffort).trim()) {
      try {
        reasoningEffort = ctx.validateEffort(provider, String(input.reasoningEffort), descriptor);
      } catch (error) {
        throw new AdeExpectedError(`${position}: ${plainMessage(error)}`, "user");
      }
    }
    const rule = readFallbackAccountRule(input.account ?? null);
    let account: AgentChatFallbackStep["account"] = null;
    let accountLabel: string | null = null;
    if (rule && !isProviderInstanceProvider(provider)) {
      throw new AdeExpectedError(`${position}: ${providerLabel} has one account in ${BRAND.NAME}, so its step takes no account.`, "user");
    }
    if (rule?.kind === "most_room") account = { kind: "most_room" };
    else if (rule?.kind === "named") {
      let resolved: { instanceId: string; label: string } | null = null;
      try {
        resolved = ctx.resolveAccount(provider, rule.value);
      } catch (error) {
        if (ctx.onUnknownAccount !== "default") throw new AdeExpectedError(`${position}: ${plainMessage(error)}`, "user");
      }
      if (resolved) {
        account = { kind: "account", instanceId: resolved.instanceId };
        // What people read for it (never the raw id), so clients need no lookup.
        accountLabel = resolved.label;
      } else if (ctx.onUnknownAccount === "default") {
        ctx.onAccountDropped?.(index);
      } else {
        throw new AdeExpectedError(`${position}: no ${providerLabel} account '${rule.value}' on this machine. \`daex providers accounts list\` lists them.`, "user");
      }
    }
    const accountKey = account?.kind === "account" ? account.instanceId : account?.kind ?? "";
    const key = `${descriptor.id}@${accountKey}`;
    if (seen.has(key)) throw new AdeExpectedError(`${position} repeats an earlier step.`, "user");
    seen.add(key);
    // The same model on another account is another backup: a step with no
    // account rule runs on the provider's default, which is not the chat's
    // own account when the chat runs on another login.
    const stepInstanceId = account?.kind === "account" ? account.instanceId : !account ? ctx.defaultInstanceId(provider) : null;
    const sameAsTop = descriptor.id === ctx.topModelId
      && (!isProviderInstanceProvider(provider)
        || (account?.kind !== "most_room"
          && (stepInstanceId == null || stepInstanceId === (ctx.topInstanceId ?? ctx.defaultInstanceId(provider)))));
    if (sameAsTop) {
      throw new AdeExpectedError(`${position} is the chat's own model. The chain holds only the models that come after it.`, "user");
    }
    if (!providerReportsUsageLimit(provider) && index < chain.steps.length - 1) {
      notes.push(`${providerLabel} reports no usage limit to ${BRAND.NAME}, so the chain cannot fall past step ${index + 1} at a usage limit.`);
    }
    steps.push({
      modelId: descriptor.id,
      provider,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(account ? { account } : {}),
      ...(accountLabel ? { accountLabel } : {}),
    });
  };
  chain.steps.forEach((input, index) => {
    if (!ctx.onInvalidStep) {
      checkStep(input, index);
      return;
    }
    try {
      checkStep(input, index);
    } catch (error) {
      if (!(error instanceof AdeExpectedError)) throw error;
      ctx.onInvalidStep(index, plainMessage(error));
    }
  });
  if (!providerReportsUsageLimit(ctx.provider)) {
    notes.unshift(`${usageLimitResumeProviderLabel(ctx.provider)} reports no usage limit to ${BRAND.NAME}, so this chat cannot fall from its current model at a usage limit.`);
  }
  const triggers = Array.isArray(chain.triggers) ? parseFallbackTriggers(chain.triggers) : null;
  const detectable = new Set(detectableFallbackTriggers([ctx.provider, ...steps.map((step) => step.provider)]));
  for (const trigger of triggers ?? []) {
    if (trigger === "usage_limit" || detectable.has(trigger)) continue;
    notes.push(`No model in this chain tells ${BRAND.NAME} "${FALLBACK_TRIGGER_COPY[trigger].label}", so the chain never moves on it.`);
  }
  return { steps, end: chain.end === "stop" ? "stop" : "wait", returnWhenReset: chain.returnWhenReset === true, triggers, notes };
}

/**
 * A chain as a caller (or a CTO home move) sends it, read back defensively:
 * steps with a model id, each with an optional effort and an account as a
 * string (`auto`, an id or an email). No steps means "no chain". Null when
 * the value is not a chain at all.
 */
export function parseFallbackChainInput(value: unknown): AgentChatFallbackChainInput | null {
  if (!isRecord(value) || !Array.isArray(value.steps)) return null;
  const steps = value.steps.flatMap((raw): AgentChatFallbackStepInput[] => {
    if (!isRecord(raw)) return [];
    const modelId = readString(raw.modelId);
    if (!modelId) return [];
    const reasoningEffort = readString(raw.reasoningEffort);
    const account = readString(raw.account);
    return [{ modelId, ...(reasoningEffort ? { reasoningEffort } : {}), ...(account ? { account } : {}) }];
  });
  return {
    steps,
    end: value.end === "stop" ? "stop" : "wait",
    returnWhenReset: value.returnWhenReset === true,
    ...(Array.isArray(value.triggers) ? { triggers: parseFallbackTriggers(value.triggers) } : {}),
  };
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
    const cannotFall = providerReportsUsageLimit(step.provider) ? "" : " (cannot fall further at a usage limit)";
    return `${index + 1}. ${fallbackStepLabel(step, accountLabel)}${cannotFall}${here}`;
  });
  const triggers = fallbackChainTriggers(chain);
  lines.push(`Moves on: ${triggers.map((trigger) => FALLBACK_TRIGGER_COPY[trigger].label.toLowerCase()).join(", ")}.`);
  lines.push(chain.end === "stop"
    ? "At the end: stop and wait for you."
    : triggers.length > 1
      ? `At the end: wait for the limit to reset (after any other failure, try once more in ${FALLBACK_CHAIN_RETRY_TEXT}), then continue.`
      : "At the end: wait for the limit to reset, then continue.");
  if (chain.returnWhenReset) lines.push("Returns to the chat's own model once its limit resets.");
  if (state?.origin) {
    lines.push(state.returnAt && chain.returnWhenReset
      ? `Moved from ${state.origin.label}; goes back after ${state.returnAt}.`
      : `Moved from ${state.origin.label}.`);
  }
  return lines;
}
