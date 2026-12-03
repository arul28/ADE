import type { AgentChatEvent, AgentChatEventEnvelope, AgentChatProvider } from "../../../shared/types/chat";
import { claudePromptCacheTtlOfWrites, CLAUDE_PROMPT_CACHE_TTL_MS, type ClaudePromptCacheTtl } from "../../../shared/claudePromptCache";
import { compactFirstIdleMs } from "../../../shared/compactFirst";
import { persistedPointerState } from "./providerThreadContinuity";

/**
 * Provider threads a chat left behind when it moved to another provider, kept
 * so a move BACK resumes the thread instead of starting over.
 *
 * A chat that runs Codex for turns 1-3, Claude for 4-5 and Codex again from 6
 * resumes the Codex thread at 6 and sends it only turns 4-5: the thread still
 * holds turns 1-3 natively (its own tool calls, file reads and reasoning), and
 * its prompt cache still covers them while the cache is warm. Starting a new
 * Codex thread instead replays the whole chat at full price and loses that
 * native memory. T3 Code ships the same two-layer model (an app thread plus a
 * native thread per provider with a sync point).
 *
 * This module is the pure half: what a kept thread records, which fields name
 * it, and whether one may be resumed. `agentChatService` does the moves.
 */

/** Context size above which a cold thread is cheaper to start over than to re-read. */
const PARKED_THREAD_COLD_LARGE_CONTEXT_TOKENS = 100_000;

/** Largest share of a model's context window a resumed thread may already fill. */
const RESUMED_THREAD_MAX_WINDOW_FRACTION = 0.8;

/**
 * Can a thread holding `contextTokens` go on under a model with
 * `contextWindowTokens`? A thread that already fills most of a smaller
 * model's window would overflow on its next turn. Unknown either way: yes,
 * as a resume with no window known has always been.
 */
function threadFitsModel(
  contextTokens: number | null | undefined,
  contextWindowTokens: number | null | undefined,
): boolean {
  if (contextTokens == null || !Number.isFinite(contextTokens)) return true;
  if (contextWindowTokens == null || !Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return true;
  return contextTokens <= contextWindowTokens * RESUMED_THREAD_MAX_WINDOW_FRACTION;
}

/**
 * The room a resumed thread has for the turns it missed: the window less what
 * the thread already holds. A thread of unknown size is taken to hold as much
 * as a resume allows (80% of the window), so missed turns that fit only an
 * empty thread are not sent to one that may be nearly full.
 */
export function parkedThreadRoomLeft(
  contextTokens: number | null | undefined,
  contextWindowTokens: number | null | undefined,
): number | null {
  if (contextWindowTokens == null || !Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return null;
  const held = contextTokens != null && Number.isFinite(contextTokens)
    ? contextTokens
    : contextWindowTokens * RESUMED_THREAD_MAX_WINDOW_FRACTION;
  return Math.max(0, Math.floor(contextWindowTokens - held));
}

/** The fields that name one provider's thread, as the chat's saved state holds them. */
export type ParkedThreadPointer = {
  threadId?: string;
  sdkSessionId?: string;
  providerSessionId?: string;
  droidSdkSessionId?: string;
  copilotSdkSessionId?: string;
  piSessionId?: string;
  piSessionFile?: string;
  museSessionId?: string;
  cursorSdkAgentId?: string;
  cursorSdkAgentProtocolVersion?: number;
  acpSessionId?: string;
};

const POINTER_STRING_FIELDS = [
  "threadId",
  "sdkSessionId",
  "providerSessionId",
  "droidSdkSessionId",
  "copilotSdkSessionId",
  "piSessionId",
  "piSessionFile",
  "museSessionId",
  "cursorSdkAgentId",
  "acpSessionId",
] as const satisfies readonly (keyof ParkedThreadPointer)[];

export type ParkedProviderThread = {
  /** The provider exactly as the chat ran it; each ACP dialect is its own. */
  provider: AgentChatProvider;
  pointer: ParkedThreadPointer;
  /** The one id `persistedPointerState` reads from `pointer`: what a resume must land on. */
  ref: string;
  /** The account the thread belongs to: its config home holds it. Null is the provider's default. */
  instanceId: string | null;
  /** A preset or stored key carries its own endpoint and config home. */
  presetId: string | null;
  credentialId: string | null;
  /** Anything else that picks the provider's config home (a Pi profile). */
  routeKey: string | null;
  /** The worktree the thread ran in. A thread is filed under its folder. */
  laneWorktreePath: string | null;
  /**
   * Transcript sequence of the last event the thread is known to have heard:
   * the end of its last completed turn. Everything after is what it missed.
   */
  heardThroughSequence: number;
  /** The chat's history generation when it was kept; a rewrite since means it heard turns that are gone. */
  historyGeneration: number;
  /** Context the thread held after its last turn, when the provider reported it. */
  contextTokens: number | null;
  /** When the thread's last model request ran: the prompt cache's clock. */
  lastActiveAt: string;
  /** How long its prompt cache stays warm. Null: it does not expire. */
  cacheTtlMs: number | null;
  parkedAt: string;
};

export type ParkedProviderThreads = Partial<Record<AgentChatProvider, ParkedProviderThread>>;

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length ? value.trim() : undefined;
}

/**
 * The fields of `source` that name `provider`'s thread, or null when it has
 * none. Only that provider's own fields, so a restore can never seed another
 * provider's pointer.
 */
export function parkedThreadPointerFor(
  provider: AgentChatProvider,
  source: Partial<Record<keyof ParkedThreadPointer, unknown>>,
): { pointer: ParkedThreadPointer; ref: string } | null {
  const pick = (...keys: (typeof POINTER_STRING_FIELDS)[number][]): ParkedThreadPointer => {
    const out: ParkedThreadPointer = {};
    for (const key of keys) {
      const value = nonEmptyString(source[key]);
      if (value) out[key] = value;
    }
    return out;
  };
  let pointer: ParkedThreadPointer;
  switch (provider) {
    case "codex": pointer = pick("threadId"); break;
    case "claude": pointer = pick("sdkSessionId"); break;
    case "opencode":
    case "unified": pointer = pick("providerSessionId"); break;
    case "droid": pointer = pick("droidSdkSessionId"); break;
    case "copilot": pointer = pick("copilotSdkSessionId"); break;
    case "pi": pointer = pick("piSessionId", "piSessionFile"); break;
    case "muse": pointer = pick("museSessionId"); break;
    case "cursor": {
      pointer = pick("cursorSdkAgentId");
      const version = source.cursorSdkAgentProtocolVersion;
      if (pointer.cursorSdkAgentId && typeof version === "number" && Number.isFinite(version)) {
        pointer.cursorSdkAgentProtocolVersion = version;
      }
      break;
    }
    default: pointer = pick("acpSessionId"); break;
  }
  const ref = persistedPointerState({ provider, ...pointer }).pointer;
  return ref ? { pointer, ref } : null;
}

/** The newest context meter reading in `envelopes`, in tokens. */
/**
 * The end of the last turn this chat's current provider completed, and what
 * its last turn said about the thread: when its prompt cache was last used
 * and how much context it held.
 *
 * Only a completed turn proves the provider heard it. A turn a usage limit or
 * an error ended may never have reached the thread, so it stays in what the
 * thread missed: the thread hearing one message twice costs little, missing
 * one costs the answer.
 */
export function lastHeardTurn(envelopes: readonly AgentChatEventEnvelope[]): {
  heardThroughSequence: number;
  lastActiveAt: string;
  contextTokens: number | null;
  lastDone: Extract<AgentChatEvent, { type: "done" }>;
} | null {
  let heard: { envelope: AgentChatEventEnvelope; event: Extract<AgentChatEvent, { type: "done" }> } | null = null;
  // What the thread looks like now comes from the newest turn that reported
  // it: a later turn an error or a stop ended often reports no usage at all,
  // and reading its silence as "unknown size, just used" would wave a large,
  // cold thread through.
  let reported: Extract<AgentChatEvent, { type: "done" }> | null = null;
  let contextTokens: number | null = null;
  let requestStartedAt: string | null = null;
  for (let index = envelopes.length - 1; index >= 0; index -= 1) {
    const envelope = envelopes[index]!;
    const event = envelope.event;
    // The size is the newest reading of either kind: not every provider puts
    // it on its `done` (Codex reports a separate context meter), and a turn
    // that streamed a larger meter and then failed outdates an older `done`.
    if (event?.type === "context_usage") {
      const total = event.usage?.totalTokens;
      if (contextTokens === null && typeof total === "number" && Number.isFinite(total) && total > 0) contextTokens = total;
      continue;
    }
    if (event?.type !== "done") continue;
    const usage = event.usage;
    if (usage && !reported) reported = event;
    if (contextTokens === null && typeof usage?.contextTokens === "number" && Number.isFinite(usage.contextTokens)) {
      contextTokens = usage.contextTokens;
    }
    const started = nonEmptyString(usage?.lastRequestStartedAt);
    if (!requestStartedAt && started && Number.isFinite(Date.parse(started))) requestStartedAt = started;
    if (!heard && event.status === "completed" && typeof envelope.sequence === "number") heard = { envelope, event };
  }
  if (!heard) return null;
  return {
    heardThroughSequence: heard.envelope.sequence!,
    lastActiveAt: requestStartedAt ?? heard.envelope.timestamp,
    contextTokens,
    lastDone: reported ?? heard.event,
  };
}

/**
 * How long a kept thread's prompt cache stays warm.
 *
 * - Codex signed in with ChatGPT: never expires. OpenAI's Codex lead,
 *   2026-10-21: "for logged in users across Codex & Work we keep cache forever
 *   ... guaranteed to hit the cache". Not in the API docs; the API's own
 *   default is 30 minutes, which an API-key Codex keeps.
 * - Claude: the lifetime its last turn's cache writes used (1 hour on a
 *   subscription, 5 minutes on an API key). A turn that only read the cache
 *   kept the lifetime the chat already knew (`knownClaudeTtl`); else 1 hour.
 * - Everyone else: the vendor window `compactFirstIdleMs` already knows.
 */
export function parkedThreadCacheTtlMs(args: {
  provider: AgentChatProvider;
  model?: string | null;
  codexAuthMode?: string | null;
  lastDone?: Extract<AgentChatEvent, { type: "done" }> | null;
  knownClaudeTtl?: ClaudePromptCacheTtl | null;
}): number | null {
  if (args.provider === "codex" && args.codexAuthMode === "chatgpt") return null;
  if (args.provider === "claude") {
    const usage = args.lastDone?.usage;
    const ttl = claudePromptCacheTtlOfWrites(usage?.cacheCreationTokens, usage?.cacheWrite1hTokens);
    return CLAUDE_PROMPT_CACHE_TTL_MS[ttl ?? args.knownClaudeTtl ?? "1h"];
  }
  return compactFirstIdleMs({ provider: args.provider, model: args.model ?? null });
}

export type ParkedThreadTarget = {
  provider: AgentChatProvider;
  instanceId: string | null;
  presetId: string | null;
  credentialId: string | null;
  routeKey: string | null;
  laneWorktreePath: string | null;
  historyGeneration: number;
  /** The context window of the model the chat moves to, when known. */
  contextWindowTokens: number | null;
};

/** The part of a chat's route that picks a provider's config home beyond its account and preset. */
export function parkedThreadRouteKey(
  provider: AgentChatProvider,
  session: { piProfileId?: string | null },
): string | null {
  return provider === "pi" ? session.piProfileId?.trim() || "default" : null;
}

export type ParkedThreadReuse =
  | { reuse: true }
  | {
    reuse: false;
    reason: "provider" | "account" | "route" | "worktree" | "history_rewritten" | "too_large_for_model" | "cold_and_large";
  };

function sameNullable(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a?.trim() || null) === (b?.trim() || null);
}

/**
 * May the chat resume `parked` now that it moves back to `target`?
 *
 * Refused when the thread would not be the same conversation (another
 * account's config home, another preset or key, another worktree, a history
 * rewritten since), and when it is cold AND large: re-reading a big thread at
 * full price costs more than a compact replay of the chat (the owner's rule,
 * 2026-12-02). A warm thread, or a small one, is always resumed.
 */
export function decideParkedThreadReuse(
  parked: ParkedProviderThread,
  target: ParkedThreadTarget,
  nowMs: number,
): ParkedThreadReuse {
  if (parked.provider !== target.provider) return { reuse: false, reason: "provider" };
  if (!sameNullable(parked.instanceId, target.instanceId)) return { reuse: false, reason: "account" };
  if (
    !sameNullable(parked.presetId, target.presetId)
    || !sameNullable(parked.credentialId, target.credentialId)
    || !sameNullable(parked.routeKey, target.routeKey)
  ) {
    return { reuse: false, reason: "route" };
  }
  if (!sameNullable(parked.laneWorktreePath, target.laneWorktreePath)) return { reuse: false, reason: "worktree" };
  if (parked.historyGeneration !== target.historyGeneration) return { reuse: false, reason: "history_rewritten" };
  if (!threadFitsModel(parked.contextTokens, target.contextWindowTokens)) return { reuse: false, reason: "too_large_for_model" };
  const lastActiveMs = Date.parse(parked.lastActiveAt);
  const cold = parked.cacheTtlMs !== null
    && (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs > parked.cacheTtlMs);
  const large = parked.contextTokens !== null && parked.contextTokens > PARKED_THREAD_COLD_LARGE_CONTEXT_TOKENS;
  if (cold && large) return { reuse: false, reason: "cold_and_large" };
  return { reuse: true };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Reads one kept thread back from disk, or null when the record is not one. */
function normalizeParkedProviderThread(value: unknown): ParkedProviderThread | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.provider !== "string" || !record.provider.trim()) return null;
  const provider = record.provider as AgentChatProvider;
  if (!record.pointer || typeof record.pointer !== "object") return null;
  const named = parkedThreadPointerFor(provider, record.pointer as Record<string, unknown>);
  if (!named || named.ref !== record.ref) return null;
  if (
    !nullableString(record.instanceId)
    || !nullableString(record.presetId)
    || !nullableString(record.credentialId)
    || !nullableString(record.routeKey)
    || !nullableString(record.laneWorktreePath)
    || !isFiniteNumber(record.heardThroughSequence)
    || !isFiniteNumber(record.historyGeneration)
    || !(record.contextTokens === null || isFiniteNumber(record.contextTokens))
    || typeof record.lastActiveAt !== "string"
    || !(record.cacheTtlMs === null || isFiniteNumber(record.cacheTtlMs))
    || typeof record.parkedAt !== "string"
  ) {
    return null;
  }
  return {
    provider,
    pointer: named.pointer,
    ref: named.ref,
    instanceId: record.instanceId,
    presetId: record.presetId,
    credentialId: record.credentialId,
    routeKey: record.routeKey,
    laneWorktreePath: record.laneWorktreePath,
    heardThroughSequence: record.heardThroughSequence,
    historyGeneration: record.historyGeneration,
    contextTokens: record.contextTokens as number | null,
    lastActiveAt: record.lastActiveAt,
    cacheTtlMs: record.cacheTtlMs as number | null,
    parkedAt: record.parkedAt,
  };
}

/** Reads the kept threads back from disk, dropping any record that is not one or is filed under the wrong provider. */
export function normalizeParkedProviderThreads(value: unknown): ParkedProviderThreads | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: ParkedProviderThreads = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const parked = normalizeParkedProviderThread(entry);
    if (parked && parked.provider === key) out[parked.provider] = parked;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * What a resume of a kept thread must prove before it sends only the turns the
 * thread missed: that the provider really reopened that thread. Several
 * providers open an empty session when a resume fails (OpenCode, Droid, the
 * ACP agents), and the missed turns alone would leave the model without the
 * conversation. Kept until the next send checks it.
 */
export type ParkedThreadResume = {
  provider: AgentChatProvider;
  ref: string;
  /** The chat's newest transcript sequence when the switch staged the missed turns: a fallback replay stops here. */
  throughSequence: number;
};

export function normalizeParkedThreadResume(value: unknown): ParkedThreadResume | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.provider !== "string" || !record.provider.trim()) return null;
  if (typeof record.ref !== "string" || !record.ref.trim()) return null;
  if (!isFiniteNumber(record.throughSequence)) return null;
  return { provider: record.provider as AgentChatProvider, ref: record.ref, throughSequence: record.throughSequence };
}

/**
 * The transcript range a staged missed-turns replay covers, so a provider
 * that can add history natively (Codex `thread/inject_items`) appends those
 * turns as real messages instead of sending the text. Trusted only while the
 * staged replay is still a missed-turns replay for the same provider.
 */
export type PendingMissedTurnsRange = {
  provider: AgentChatProvider;
  /** The kept thread's last heard sequence: the missed turns start after it. */
  afterSequence: number;
  /** The newest sequence when they were staged. */
  throughSequence: number;
};

export function normalizePendingMissedTurnsRange(value: unknown): PendingMissedTurnsRange | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.provider !== "string" || !record.provider.trim()) return null;
  if (!isFiniteNumber(record.afterSequence) || !isFiniteNumber(record.throughSequence)) return null;
  if (record.throughSequence < record.afterSequence) return null;
  return {
    provider: record.provider as AgentChatProvider,
    afterSequence: record.afterSequence,
    throughSequence: record.throughSequence,
  };
}

/** Providers whose thread a failed resume replaces loudly (an error, a recovery notice), never with an empty session. */
export function parkedResumeFailsLoudly(provider: AgentChatProvider): boolean {
  return provider === "codex" || provider === "claude" || provider === "pi";
}
