import type {
  AgentChatCompactDetection,
  AgentChatCompactProvider,
  AgentChatContextUsageState,
  AgentChatEvent,
  ContextCompactFailReason,
} from "./types";
import { chatProfileFor } from "./providerCapabilities";

export type { ContextCompactFailReason };


/** Matches the host `/compact` slash, including optional trailing instructions. */
export function isManualCompactCommand(text: string | null | undefined): boolean {
  if (!text) return false;
  return /^\/compact(?:\s|$)/i.test(text.trim());
}

/** What follows `/compact`; empty when the command stands alone. */
export function manualCompactInstructions(text: string): string {
  return text.trim().replace(/^\/compact(?:\s+|$)/i, "").trim();
}

/**
 * Providers whose `/compact` slash is a real compact action the context meter
 * offers, not a normal prompt: the profile's `compaction` row at `native` or
 * `daex`. A `partial` row reads false here.
 */
export function providerSupportsManualCompact(provider: string | null | undefined): boolean {
  const { compaction } = chatProfileFor(provider);
  return compaction.level === "native" || compaction.level === "daex";
}

/**
 * Providers whose `/compact` exists only on some chats, so each chat reports
 * whether it has one: Cursor runs it on local chats but not Cursor Cloud.
 * OpenCode is not one: its compaction is a server call every chat has.
 */
export function manualCompactDependsOnChat(provider: string | null | undefined): boolean {
  const { compaction } = chatProfileFor(provider);
  return compaction.level !== "none" && compaction.dependsOnChat;
}

export const COMPACT_BLOCKED_PENDING_INPUT =
  "Answer or decline the pending request before compacting.";
export const COMPACT_BLOCKED_TURN_ACTIVE =
  "Wait for this turn to finish before compacting.";

export type ContextCompactControl =
  | { status: "hidden" }
  | { status: "disabled"; reason: string }
  | { status: "ready" };

export const HIDDEN_CONTEXT_COMPACT: ContextCompactControl = { status: "hidden" };

export function resolveContextCompactControl(args: {
  provider?: string | null;
  state: AgentChatContextUsageState;
  enabled: boolean;
  compactAvailableOnChat?: boolean;
  turnActive?: boolean;
  busy?: boolean;
  pendingInput?: boolean;
  inputLocked?: boolean;
}): ContextCompactControl {
  if ((manualCompactDependsOnChat(args.provider) && !args.compactAvailableOnChat) || !args.enabled || args.inputLocked || !providerSupportsManualCompact(args.provider)) {
    return HIDDEN_CONTEXT_COMPACT;
  }
  switch (args.state) {
    case "compacting":
    case "recalculating":
    case "unknown":
      return HIDDEN_CONTEXT_COMPACT;
    case "measured":
      break;
    default: {
      const exhaustive: never = args.state;
      return exhaustive;
    }
  }
  if (args.pendingInput) {
    return { status: "disabled", reason: COMPACT_BLOCKED_PENDING_INPUT };
  }
  if (args.turnActive || args.busy) {
    return { status: "disabled", reason: COMPACT_BLOCKED_TURN_ACTIVE };
  }
  return { status: "ready" };
}

export type ContextCompactEvent = Extract<AgentChatEvent, { type: "context_compact" }>;

export type NormalizedContextCompact = {
  trigger: "manual" | "auto" | "ade_fallback";
  state: "started" | "completed" | "failed";
  failReason?: ContextCompactFailReason;
  failDetail?: string;
  summary?: string;
  accountLabel?: string;
  turnId?: string;
  compactionId?: string;
  preTokens?: number;
  postTokens?: number;
  tokensRemoved?: number;
  durationMs?: number;
  provider?: AgentChatCompactProvider;
  sessionCompactionCount?: number;
  detection?: AgentChatCompactDetection;
  fallback?: boolean;
};

const PROVIDER_TINTS: Record<AgentChatCompactProvider, { ring: string; border: string }> = {
  claude: { ring: "ring-amber-400/25", border: "border-amber-400/30" },
  codex: { ring: "ring-white/20", border: "border-white/25" },
  opencode: { ring: "ring-sky-400/25", border: "border-sky-400/30" },
  cursor: { ring: "ring-violet-400/25", border: "border-violet-400/30" },
  droid: { ring: "ring-orange-400/25", border: "border-orange-400/30" },
  pi: { ring: "ring-orange-500/25", border: "border-orange-500/30" },
  muse: { ring: "ring-blue-400/25", border: "border-blue-400/30" },
  qwen: { ring: "ring-indigo-400/25", border: "border-indigo-400/30" },
  kimi: { ring: "ring-teal-400/25", border: "border-teal-400/30" },
  grok: { ring: "ring-zinc-300/25", border: "border-zinc-300/30" },
  copilot: { ring: "ring-violet-400/25", border: "border-violet-400/30" },
  devin: { ring: "ring-purple-400/25", border: "border-purple-400/30" },
  antigravity: { ring: "ring-blue-400/25", border: "border-blue-400/30" },
};

export function isContextCompactionChatEvent(
  event: AgentChatEvent,
): event is ContextCompactEvent | Extract<AgentChatEvent, { type: "codex_context_compaction" }> {
  return event.type === "context_compact" || event.type === "codex_context_compaction";
}

export function normalizeContextCompactEvent(event: AgentChatEvent): NormalizedContextCompact | null {
  if (event.type === "context_compact") {
    return {
      trigger: event.trigger,
      state: event.state ?? "completed",
      failReason: event.failReason,
      failDetail: event.failDetail,
      summary: event.summary,
      accountLabel: event.accountLabel,
      turnId: event.turnId,
      compactionId: event.compactionId,
      preTokens: event.preTokens,
      postTokens: event.postTokens,
      tokensRemoved: event.tokensRemoved,
      durationMs: event.durationMs,
      provider: event.provider,
      sessionCompactionCount: event.sessionCompactionCount,
      ...(event.detection ? { detection: event.detection } : {}),
      ...(event.fallback ? { fallback: true } : {}),
    };
  }
  if (event.type === "codex_context_compaction") {
    return {
      trigger: event.trigger,
      state: event.state,
      failReason: event.failReason,
      failDetail: event.failDetail,
      summary: event.summary,
      accountLabel: event.accountLabel,
      turnId: event.turnId,
      compactionId: event.compactionId ?? event.turnId,
    };
  }
  return null;
}

export function contextCompactMergeKey(event: Pick<NormalizedContextCompact, "compactionId" | "turnId">): string {
  if (event.compactionId?.trim()) return event.compactionId.trim();
  if (event.turnId?.trim()) return event.turnId.trim();
  return "legacy";
}

/**
 * Short token count shared by the chat divider and the context dial:
 * 972 -> "972", 6279 -> "6.3k", 142_000 -> "142k", 1_000_000 -> "1M".
 * `Number(...)` drops a trailing ".0", so 1000 reads "1k", not "1.0k".
 */
/** "6.3k", "400k", "1M": one decimal at most, no trailing ".0". */
export function abbreviateTokenCount(n: number): string {
  // The thresholds are where rounding reaches the next unit: 999,950 reads
  // "1M", not "1000k"; 999.5 reads "1k", not "1000".
  if (n >= 999_950) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 999.5) return `${Number((n / 1_000).toFixed(1))}k`;
  return String(Math.round(n));
}

export function formatCompactTokenCount(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return abbreviateTokenCount(value);
}

export function formatCompactDuration(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds - minutes * 60);
  return rem ? `${minutes}m ${rem}s` : `${minutes}m`;
}

export function resolveProviderTint(provider?: AgentChatCompactProvider | string | null): {
  ring: string;
  border: string;
} {
  if (provider && Object.hasOwn(PROVIDER_TINTS, provider)) {
    return PROVIDER_TINTS[provider as AgentChatCompactProvider];
  }
  return PROVIDER_TINTS.claude;
}

export type ContextCompactMetadataChip = {
  key: string;
  label: string;
};

export function buildContextCompactMetadataChips(
  compact: NormalizedContextCompact,
): ContextCompactMetadataChip[] {
  const chips: ContextCompactMetadataChip[] = [];
  chips.push({
    key: "trigger",
    label: compact.trigger === "manual" ? "MANUAL" : "AUTO",
  });

  const pre = formatCompactTokenCount(compact.preTokens);
  const post = formatCompactTokenCount(compact.postTokens);
  if (pre && post) {
    chips.push({ key: "tokens", label: `${pre} → ${post}` });
  } else if (pre) {
    chips.push({ key: "tokens", label: `before ${pre}` });
  } else if (typeof compact.tokensRemoved === "number" && compact.tokensRemoved > 0) {
    const removed = formatCompactTokenCount(compact.tokensRemoved);
    if (removed) chips.push({ key: "removed", label: `${removed} freed` });
  }

  const duration = formatCompactDuration(compact.durationMs);
  if (duration) chips.push({ key: "duration", label: duration });

  return chips;
}

export function mergeNormalizedContextCompact(
  previous: NormalizedContextCompact,
  incoming: NormalizedContextCompact,
  options?: { durationMs?: number; sessionCompactionCount?: number },
): NormalizedContextCompact {
  return {
    ...previous,
    ...incoming,
    state: incoming.state,
    trigger: incoming.trigger ?? previous.trigger,
    turnId: incoming.turnId ?? previous.turnId,
    compactionId: incoming.compactionId ?? previous.compactionId,
    failReason: incoming.failReason ?? previous.failReason,
    failDetail: incoming.failDetail ?? previous.failDetail,
    summary: incoming.summary ?? previous.summary,
    accountLabel: incoming.accountLabel ?? previous.accountLabel,
    preTokens: incoming.preTokens ?? previous.preTokens,
    postTokens: incoming.postTokens ?? previous.postTokens,
    tokensRemoved: incoming.tokensRemoved ?? previous.tokensRemoved,
    durationMs: options?.durationMs ?? incoming.durationMs ?? previous.durationMs,
    provider: incoming.provider ?? previous.provider,
    sessionCompactionCount: options?.sessionCompactionCount ?? incoming.sessionCompactionCount ?? previous.sessionCompactionCount,
  };
}

export function toContextCompactChatEvent(
  compact: NormalizedContextCompact,
): ContextCompactEvent {
  return {
    type: "context_compact",
    trigger: compact.trigger,
    state: compact.state,
    ...(compact.turnId ? { turnId: compact.turnId } : {}),
    ...(compact.compactionId ? { compactionId: compact.compactionId } : {}),
    ...(compact.failReason ? { failReason: compact.failReason } : {}),
    ...(compact.failDetail ? { failDetail: compact.failDetail } : {}),
    ...(compact.summary ? { summary: compact.summary } : {}),
    ...(compact.accountLabel ? { accountLabel: compact.accountLabel } : {}),
    ...(compact.preTokens != null ? { preTokens: compact.preTokens } : {}),
    ...(compact.postTokens != null ? { postTokens: compact.postTokens } : {}),
    ...(compact.tokensRemoved != null ? { tokensRemoved: compact.tokensRemoved } : {}),
    ...(compact.durationMs != null ? { durationMs: compact.durationMs } : {}),
    ...(compact.provider ? { provider: compact.provider } : {}),
    ...(compact.sessionCompactionCount != null ? { sessionCompactionCount: compact.sessionCompactionCount } : {}),
    ...(compact.fallback ? { fallback: true } : {}),
  };
}

export function detectCompactionSignalText(text: string | null | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return /\b(compact(ing|ed|ion)?|summariz(e|ing|ed|ation)?|trim(ming|med)?\s+context|context\s+(window\s+)?(trim|compact|summar))\b/.test(lower);
}

/**
 * A compaction that did not happen for a reason that asks nothing of anyone:
 * the person's Stop, or nothing to compact yet. Not a failure on the row, and
 * no Retry.
 */
export function isQuietCompactionEnd(reason?: ContextCompactFailReason): boolean {
  return reason === "interrupted" || reason === "nothing_to_compact";
}

export function compactionFailLabel(reason?: ContextCompactFailReason): string {
  switch (reason) {
    case "timed_out":
      return "Compaction timed out";
    // An interrupted compaction was aborted, not broken: Claude Code's own
    // `/compact` says "Compaction canceled." when it aborts, and an ACP
    // provider's `cancelled` status maps to this same reason. Saying "failed"
    // spent the alarm on an outcome the model (or the person's Stop) chose.
    case "interrupted":
      return "Compaction cancelled";
    case "nothing_to_compact":
      return "Nothing to compact yet";
    case "teardown":
    case "provider_error":
    case "quota":
    case undefined:
      return "Compaction failed";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
