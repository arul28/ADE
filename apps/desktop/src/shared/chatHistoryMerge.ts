import type { AgentChatEventEnvelope } from "./types/chat";
import { unresolvedApprovalRequestEnvelopes } from "./chatPendingInputRetention";

export type AgentChatEventIdentity = (entry: AgentChatEventEnvelope) => string;

export interface AgentChatHistorySnapshotMergeOptions {
  /**
   * Identity keys already resident when the asynchronous history read began.
   * Existing entries absent from this watermark arrived while hydration was in
   * flight and must survive even when their timestamp sorts inside the
   * authoritative snapshot range.
   */
  arrivalWatermark?: ReadonlySet<string>;
  identityKey?: AgentChatEventIdentity;
  /**
   * The host answered with only the events after the pane's last read
   * (`resumedFromOffset`). Its first row is that read's last one, the seam the
   * delta joins on, and it puts no approval back ahead of it: a seam that is an
   * approval is a held card, not one re-admitted ahead of a window.
   */
  resumed?: boolean;
}

const agentChatEventIdentityCache = new WeakMap<AgentChatEventEnvelope, string>();

/**
 * Cross-run event identity. Provider sequence numbers restart, so an event is
 * only a duplicate when its timestamp, type, and payload all match.
 */
export function agentChatEventIdentityKey(entry: AgentChatEventEnvelope): string {
  const cached = agentChatEventIdentityCache.get(entry);
  if (cached !== undefined) return cached;
  const key = `${entry.timestamp}#${entry.event.type}#${JSON.stringify(entry.event)}`;
  agentChatEventIdentityCache.set(entry, key);
  return key;
}

/** A row read from an ADE Cloud chat's saved copy (`savedCopy`). */
function isSavedCopyRow(entry: AgentChatEventEnvelope): boolean {
  return entry.savedCopy === true;
}

/** The parts of a row the saved copy never changes: its chat, time, kind and number. */
function savedCopyKey(entry: AgentChatEventEnvelope): string {
  return `${entry.sessionId}\u0000${entry.timestamp}\u0000${entry.event.type}\u0000${entry.sequence ?? ""}\u0000${entry.sequenceStart ?? ""}`;
}

function isSavedCopyMarkedString(value: string): boolean {
  return value.includes("[REDACTED]") || value.endsWith("\n[truncated]");
}

/**
 * Whether a saved row's `copy` is `original` as the saved copy wrote it
 * (`redactValue` in `cloudChatUploader`): the same in every value, except a
 * string with `[REDACTED]` or ending in `\n[truncated]` (it stands for any
 * string) and a `[truncated]` that stands for a deep object or array. Any
 * other difference is a different event. Undefined fields don't survive
 * JSON, so they count as absent.
 */
function savedCopyValueMatches(copy: unknown, original: unknown): boolean {
  if (copy === original) return true;
  if (typeof copy === "string") {
    if (copy === "[truncated]" && original !== null && typeof original === "object") return true;
    return typeof original === "string" && isSavedCopyMarkedString(copy);
  }
  if (Array.isArray(copy)) {
    if (!Array.isArray(original) || copy.length !== original.length) return false;
    return copy.every((value, index) => savedCopyValueMatches(value, original[index] ?? null));
  }
  if (!copy || typeof copy !== "object" || !original || typeof original !== "object" || Array.isArray(original)) {
    return false;
  }
  const copyRecord = copy as Record<string, unknown>;
  const originalRecord = original as Record<string, unknown>;
  for (const [key, value] of Object.entries(originalRecord)) {
    if (value !== undefined && !savedCopyValueMatches(copyRecord[key], value)) return false;
  }
  for (const [key, value] of Object.entries(copyRecord)) {
    if (value !== undefined && originalRecord[key] === undefined) return false;
  }
  return true;
}

/** Only a saved row is ever the copy, so a live row is never replaced by saved text. */
function isSavedCopyOf(copy: AgentChatEventEnvelope, original: AgentChatEventEnvelope): boolean {
  return isSavedCopyRow(copy)
    && !isSavedCopyRow(original)
    && savedCopyKey(copy) === savedCopyKey(original)
    && savedCopyValueMatches(copy.event, original.event);
}

/** Where each saved row of a list sits, by `savedCopyKey`. */
function savedCopyIndexOf(events: readonly AgentChatEventEnvelope[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let position = 0; position < events.length; position += 1) {
    const entry = events[position]!;
    if (!isSavedCopyRow(entry)) continue;
    const key = savedCopyKey(entry);
    if (!index.has(key)) index.set(key, position);
  }
  return index;
}

export type AgentChatSavedCopyReconciliation = {
  /** The held rows, each saved copy whose original `incoming` has replaced by that original, in place. */
  held: AgentChatEventEnvelope[];
  /** The incoming rows, each saved copy of a held original replaced by the held envelope. */
  incoming: AgentChatEventEnvelope[];
  /** Positions in `incoming` of rows `held` now holds the same envelope for. */
  matchedIncoming: ReadonlySet<number>;
};

const NO_MATCHED_INCOMING: ReadonlySet<number> = new Set();

/**
 * One event read twice, from an ADE Cloud chat's saved copy and from its
 * computer, is two different payloads: the saved copy redacts and cuts what
 * it stores. The content identity then sees two events and the pane showed
 * both. Pair each saved row with the live row it was copied from (same chat,
 * time, kind and number; equal but for what the saved copy marked) and keep
 * the live one: it is what the computer wrote, and nothing is lost. Only a
 * saved row (`savedCopy`) gives way, so live text is never replaced. A live
 * row that differs in anything else stays a separate event. Lists with no
 * saved row come back as they are.
 */
export function reconcileAgentChatSavedCopies(
  held: AgentChatEventEnvelope[],
  incoming: AgentChatEventEnvelope[],
): AgentChatSavedCopyReconciliation {
  const unchanged = { held, incoming, matchedIncoming: NO_MATCHED_INCOMING };
  if (!held.length || !incoming.length) return unchanged;
  const heldCopies = savedCopyIndexOf(held);
  if (!heldCopies.size && !incoming.some(isSavedCopyRow)) return unchanged;
  let nextHeld = held;
  let nextIncoming = incoming;
  const matched = new Set<number>();
  let heldByKey: Map<string, number> | null = null;
  for (let position = 0; position < incoming.length; position += 1) {
    const entry = incoming[position]!;
    const key = savedCopyKey(entry);
    const copyAt = heldCopies.get(key);
    if (copyAt !== undefined && isSavedCopyOf(nextHeld[copyAt]!, entry)) {
      if (nextHeld === held) nextHeld = [...held];
      nextHeld[copyAt] = entry;
      heldCopies.delete(key);
      matched.add(position);
      continue;
    }
    if (!isSavedCopyRow(entry)) continue;
    if (!heldByKey) {
      heldByKey = new Map();
      for (let index = 0; index < nextHeld.length; index += 1) {
        const heldKey = savedCopyKey(nextHeld[index]!);
        if (!heldByKey.has(heldKey)) heldByKey.set(heldKey, index);
      }
    }
    const originalAt = heldByKey.get(key);
    if (originalAt !== undefined && isSavedCopyOf(entry, nextHeld[originalAt]!)) {
      if (nextIncoming === incoming) nextIncoming = [...incoming];
      nextIncoming[position] = nextHeld[originalAt]!;
      matched.add(position);
    }
  }
  return matched.size ? { held: nextHeld, incoming: nextIncoming, matchedIncoming: matched } : unchanged;
}

/**
 * Capture the identities already resident at the start of an asynchronous
 * history read so reconciliation can distinguish stale pre-read replay rows
 * from events received while that read was in flight.
 */
export function captureAgentChatHistoryArrivalWatermark(
  events: readonly AgentChatEventEnvelope[],
  identityKey: AgentChatEventIdentity = agentChatEventIdentityKey,
): ReadonlySet<string> {
  return new Set(events.map(identityKey));
}

const parsedEventTimeCache = new WeakMap<AgentChatEventEnvelope, number>();

function cachedEventTimeMs(entry: AgentChatEventEnvelope): number {
  const cached = parsedEventTimeCache.get(entry);
  if (cached !== undefined) return cached;
  const parsed = Date.parse(entry.timestamp);
  parsedEventTimeCache.set(entry, parsed);
  return parsed;
}

function isAtOrAfter(
  candidate: AgentChatEventEnvelope,
  anchor: AgentChatEventEnvelope,
): boolean {
  if (candidate.timestamp === anchor.timestamp) return true;
  const candidateTime = cachedEventTimeMs(candidate);
  const anchorTime = cachedEventTimeMs(anchor);
  if (Number.isFinite(candidateTime) && Number.isFinite(anchorTime)) {
    return candidateTime >= anchorTime;
  }
  return candidate.timestamp >= anchor.timestamp;
}

function isAfter(
  candidate: AgentChatEventEnvelope,
  anchor: AgentChatEventEnvelope,
): boolean {
  if (candidate.timestamp === anchor.timestamp) return false;
  const candidateTime = cachedEventTimeMs(candidate);
  const anchorTime = cachedEventTimeMs(anchor);
  if (Number.isFinite(candidateTime) && Number.isFinite(anchorTime)) {
    return candidateTime > anchorTime;
  }
  return candidate.timestamp > anchor.timestamp;
}

function compareAgentChatEventTime(
  left: AgentChatEventEnvelope,
  right: AgentChatEventEnvelope,
): number {
  if (left.timestamp === right.timestamp) return 0;
  const leftTime = cachedEventTimeMs(left);
  const rightTime = cachedEventTimeMs(right);
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) {
    return leftTime - rightTime;
  }
  return left.timestamp.localeCompare(right.timestamp);
}

/**
 * `left` belongs before `right`: older, or the same millisecond with the lower
 * sequence number. Without both numbers a same-millisecond pair has no order.
 */
export function agentChatEventPrecedes(
  left: AgentChatEventEnvelope,
  right: AgentChatEventEnvelope,
): boolean {
  const order = compareAgentChatEventTime(left, right);
  if (order !== 0) return order < 0;
  return typeof left.sequence === "number" && typeof right.sequence === "number" && left.sequence < right.sequence;
}

/** A tool call's or result's item across its sends (turn + item id), or null. */
export function logicalToolItemKey(entry: AgentChatEventEnvelope): string | null {
  const event = entry.event;
  if (event.type !== "tool_call" && event.type !== "tool_result") return null;
  const itemId = event.logicalItemId?.trim() || event.itemId?.trim();
  return itemId ? `${event.turnId ?? ""}\u0000${itemId}` : null;
}

/**
 * Lists this module produced through {@link upsertRepeatedToolCalls}, or a
 * copy of one with the same tool calls: no two tool calls in them share a
 * logical item key. Appending events that are not
 * tool calls or results to such a list cannot create a duplicate, so the live
 * merge skips the full-history pass for them (two scans of the whole transcript
 * per streamed event otherwise).
 */
const toolCallDedupedLists = new WeakSet<readonly AgentChatEventEnvelope[]>();

/**
 * The sequence numbers of the other sends a tool call's row stands for: each
 * resend the live merge folded into its first send's row, and the first send
 * when a row was rebuilt from a resend. They are rows the list holds no row
 * for, so a held list may skip those numbers without missing anything.
 */
const foldedSendSequences = new WeakMap<AgentChatEventEnvelope, ReadonlySet<number>>();

/** `target` stands for its own sends and every send `sources` stand for (their own numbers included). */
function noteFoldedSends(target: AgentChatEventEnvelope, ...sources: AgentChatEventEnvelope[]): void {
  let folded: Set<number> | null = null;
  const add = (sequence: number | undefined) => {
    if (typeof sequence !== "number" || sequence === target.sequence) return;
    folded ??= new Set(foldedSendSequences.get(target));
    folded.add(sequence);
  };
  for (const source of sources) {
    if (source === target) continue;
    add(source.sequence);
    for (const sequence of foldedSendSequences.get(source) ?? []) add(sequence);
  }
  if (folded) foldedSendSequences.set(target, folded);
}

function isToolEvent(entry: AgentChatEventEnvelope): boolean {
  return entry.event.type === "tool_call" || entry.event.type === "tool_result";
}

/** Replace streamed tool-call payloads in place, retaining their original order and results. */
function upsertRepeatedToolCalls(
  events: AgentChatEventEnvelope[],
  previous: readonly AgentChatEventEnvelope[] = [],
  shouldRetainPreviousResult: (entry: AgentChatEventEnvelope) => boolean = () => true,
): AgentChatEventEnvelope[] {
  const result = upsertRepeatedToolCallsUnmarked(events, previous, shouldRetainPreviousResult);
  toolCallDedupedLists.add(result);
  return result;
}

/**
 * One row per tool call in `events`, as the live merge keeps it: a call sent
 * again folds into its first send's row (that row's position and time, the
 * newest send's payload). The same list comes back when no call repeats.
 */
export function foldRepeatedAgentChatToolCalls(events: AgentChatEventEnvelope[]): AgentChatEventEnvelope[] {
  return upsertRepeatedToolCalls(events);
}

function upsertRepeatedToolCallsUnmarked(
  events: AgentChatEventEnvelope[],
  previous: readonly AgentChatEventEnvelope[],
  shouldRetainPreviousResult: (entry: AgentChatEventEnvelope) => boolean,
): AgentChatEventEnvelope[] {
  let result = events;
  const callIndexes = new Map<string, number>();
  const callSources = new Map<string, AgentChatEventEnvelope>();
  const duplicateIndexes = new Set<number>();
  const previousCalls = new Map<string, AgentChatEventEnvelope>();
  for (const entry of previous) {
    if (entry.event.type !== "tool_call") continue;
    const key = logicalToolItemKey(entry);
    if (!key) continue;
    const previousCall = previousCalls.get(key);
    if (!previousCall || compareAgentChatEventTime(previousCall, entry) <= 0) previousCalls.set(key, entry);
  }
  for (let index = 0; index < events.length; index += 1) {
    const entry = events[index]!;
    if (entry.event.type !== "tool_call") continue;
    const key = logicalToolItemKey(entry);
    if (!key) continue;
    const earlier = callIndexes.get(key);
    if (earlier === undefined) {
      callIndexes.set(key, index);
      const previousCall = previousCalls.get(key);
      let selectedSource = entry;
      let timestamp = entry.timestamp;
      if (previousCall) {
        const comparison = compareAgentChatEventTime(previousCall, entry);
        if (comparison < 0) timestamp = previousCall.timestamp;
        // Existing live history wins an equal-millisecond tie: the incoming
        // snapshot can be stale even when both envelopes share one timestamp.
        if (comparison >= 0) selectedSource = previousCall;
      }
      callSources.set(key, selectedSource);
      if (selectedSource !== entry || timestamp !== entry.timestamp) {
        if (result === events) result = [...events];
        const rebuilt = { ...entry, event: selectedSource.event, timestamp };
        if (previousCall) noteFoldedSends(rebuilt, entry, previousCall);
        result[index] = rebuilt;
      }
      continue;
    }
    if (result === events) result = [...events];
    const kept = result[earlier]!;
    const resend = applyToolCallResend(kept, callSources.get(key)!, entry);
    if (resend) {
      result[earlier] = resend.call;
      if (resend.tookPayload) callSources.set(key, entry);
    }
    duplicateIndexes.add(index);
  }
  if (duplicateIndexes.size > 0) result = result.filter((_entry, index) => !duplicateIndexes.has(index));

  if (callIndexes.size === 0) return result;
  const resultKeys = new Set(result
    .filter((entry) => entry.event.type === "tool_result")
    .map(logicalToolItemKey)
    .filter((key): key is string => key !== null));
  const previousResults = previous.filter((entry) => entry.event.type === "tool_result");
  const missingResults = previousResults.filter((entry) => {
    const key = logicalToolItemKey(entry);
    if (!shouldRetainPreviousResult(entry) || !key || !callIndexes.has(key) || resultKeys.has(key)) return false;
    resultKeys.add(key);
    return true;
  });
  return missingResults.length ? orderAgentChatEventsChronologically([...result, ...missingResults]) : result;
}

/**
 * Keep physical event order chronological without allocating on the common
 * already-ordered path. JavaScript's stable sort preserves arrival order for
 * same-timestamp provider fragments.
 */
export function orderAgentChatEventsChronologically(
  events: AgentChatEventEnvelope[],
): AgentChatEventEnvelope[] {
  for (let index = 1; index < events.length; index += 1) {
    if (compareAgentChatEventTime(events[index]!, events[index - 1]!) < 0) {
      return [...events].sort(compareAgentChatEventTime);
    }
  }
  return events;
}

/**
 * Lazy exact-identity membership index keyed directly by `entry.timestamp`
 * (reusing the existing timestamp string with zero allocations). Most events
 * have a unique timestamp, so building the index from a large transcript skips
 * both string allocation and `JSON.stringify(entry.event)`, only computing
 * full identity keys on same-timestamp + same-type collisions.
 */
class LiveIdentityIndex {
  private readonly buckets = new Map<string, AgentChatEventEnvelope | AgentChatEventEnvelope[]>();

  constructor(existing: readonly AgentChatEventEnvelope[]) {
    for (let i = 0; i < existing.length; i += 1) {
      this.insertRaw(existing[i]!);
    }
  }

  insertRaw(entry: AgentChatEventEnvelope): void {
    const bKey = entry.timestamp;
    const current = this.buckets.get(bKey);
    if (current === undefined) {
      this.buckets.set(bKey, entry);
    } else if (Array.isArray(current)) {
      current.push(entry);
    } else {
      this.buckets.set(bKey, [current, entry]);
    }
  }

  has(entry: AgentChatEventEnvelope): boolean {
    const current = this.buckets.get(entry.timestamp);
    if (current === undefined) return false;
    const type = entry.event.type;
    if (!Array.isArray(current)) {
      if (current === entry) return true;
      if (current.event.type !== type) return false;
      return agentChatEventIdentityKey(current) === agentChatEventIdentityKey(entry);
    }
    let target: string | null = null;
    for (let i = 0; i < current.length; i += 1) {
      const candidate = current[i]!;
      if (candidate === entry) return true;
      if (candidate.event.type !== type) continue;
      target ??= agentChatEventIdentityKey(entry);
      if (agentChatEventIdentityKey(candidate) === target) return true;
    }
    return false;
  }

  add(entry: AgentChatEventEnvelope): void {
    if (this.has(entry)) return;
    this.insertRaw(entry);
  }

  delete(entry: AgentChatEventEnvelope): void {
    const bKey = entry.timestamp;
    const current = this.buckets.get(bKey);
    if (current === undefined) return;
    const type = entry.event.type;
    if (!Array.isArray(current)) {
      if (
        current === entry
        || (current.event.type === type && agentChatEventIdentityKey(current) === agentChatEventIdentityKey(entry))
      ) {
        this.buckets.delete(bKey);
      }
      return;
    }
    let target: string | null = null;
    let remaining: AgentChatEventEnvelope[] | null = null;
    for (let i = 0; i < current.length; i += 1) {
      const candidate = current[i]!;
      let matches = candidate === entry;
      if (!matches && candidate.event.type === type) {
        target ??= agentChatEventIdentityKey(entry);
        matches = agentChatEventIdentityKey(candidate) === target;
      }
      if (matches) {
        if (remaining === null) remaining = current.slice(0, i);
      } else if (remaining !== null) {
        remaining.push(candidate);
      }
    }
    if (remaining === null) return;
    if (remaining.length === 0) this.buckets.delete(bKey);
    else if (remaining.length === 1) this.buckets.set(bKey, remaining[0]!);
    else this.buckets.set(bKey, remaining);
  }
}

/**
 * What the live merge knows about a list it produced, so the next merge costs
 * the new events and not the whole transcript: an exact-identity index of the
 * list, and where each tool call sits by logical item key. A list hands this on
 * to the list made from it and gives it up (the maps then describe the longer
 * list), so a list merged a second time rebuilds from scratch.
 */
type LiveMergeIndex = {
  identityIndex: LiveIdentityIndex;
  /** Null until a tool event first needs it. */
  toolCallIndexByKey: Map<string, number> | null;
  /** Where each saved row sits (`savedCopyIndexOf`); empty unless the chat showed its saved copy. */
  savedCopies: Map<string, number>;
};

const liveMergeIndexByList = new WeakMap<readonly AgentChatEventEnvelope[], LiveMergeIndex>();

/**
 * How a list the live merge produced relates to the list it was made from:
 * the same events up to `appendedFrom` and new ones after it. The one
 * exception is a tool call a resend updated in place; `replacedIndexes` are
 * their positions (the same in both lists).
 */
export type AgentChatLiveAppend = {
  base: readonly AgentChatEventEnvelope[];
  appendedFrom: number;
  replacedIndexes: readonly number[];
};

const NO_REPLACED_INDEXES: readonly number[] = [];
const liveAppendByList = new WeakMap<readonly AgentChatEventEnvelope[], AgentChatLiveAppend>();

/**
 * Record `append` for `list`, and forget the relation its base had.
 *
 * A relation is one hop. Its value holds `base` strongly, so a base that kept
 * its own relation would keep the list before it, and so on: the newest list
 * then held every earlier copy of the transcript alive (and, through the
 * per-list caches in {@link foldedOverAppends}, everything folded from each
 * copy). On a long streamed chat that was gigabytes of event arrays and the
 * renderer died out of memory (ADE-DESKTOP-7A/64/68/6M/72/77). A list asked
 * about after a newer one was made from it just folds again.
 */
function setLiveAppend(list: readonly AgentChatEventEnvelope[], append: AgentChatLiveAppend): void {
  liveAppendByList.delete(append.base);
  liveAppendByList.set(list, append);
}

/**
 * The append that produced `events`, or null when the list came from anywhere
 * else (a history snapshot, a trim, an out-of-order arrival). A value derived
 * from the base list can be carried forward by looking at the appended events
 * alone, instead of folding the whole transcript again on every streamed event.
 */
export function agentChatLiveAppendOf(events: readonly AgentChatEventEnvelope[]): AgentChatLiveAppend | null {
  return liveAppendByList.get(events) ?? null;
}

/**
 * Declare the same relation for a list derived from a merged one (a filtered
 * view of it), so what is folded from the view carries forward too.
 */
export function recordAgentChatLiveAppend(
  events: readonly AgentChatEventEnvelope[],
  append: AgentChatLiveAppend,
): void {
  setLiveAppend(events, append);
}

/**
 * A value folded from a whole transcript, kept per event list. A list the live
 * merge appended to asks `carry` first: given the answer for the list before
 * it and the append, either the new answer or null for "fold again". One
 * streamed event then costs that event, not the transcript.
 */
export function foldedOverAppends<T>(
  cache: WeakMap<readonly AgentChatEventEnvelope[], { value: T }>,
  events: AgentChatEventEnvelope[],
  carry: (before: T, append: AgentChatLiveAppend) => { value: T } | null,
  fold: () => T,
): T {
  const known = cache.get(events);
  if (known) return known.value;
  const append = agentChatLiveAppendOf(events);
  const before = append ? cache.get(append.base) : undefined;
  const next = (append && before ? carry(before.value, append) : null) ?? { value: fold() };
  cache.set(events, next);
  return next.value;
}

/**
 * A tool call sent again for a call already held. `source` is the envelope
 * whose payload the held call shows now. Returns the updated call, or null
 * when the resend changes nothing. The held call keeps its row either way.
 */
function applyToolCallResend(
  kept: AgentChatEventEnvelope,
  source: AgentChatEventEnvelope,
  entry: AgentChatEventEnvelope,
): { call: AgentChatEventEnvelope; tookPayload: boolean } | null {
  // For equal millisecond stamps, array order is the available arrival order.
  const tookPayload = compareAgentChatEventTime(source, entry) <= 0;
  const timestamp = compareAgentChatEventTime(kept, entry) <= 0 ? kept.timestamp : entry.timestamp;
  if (!tookPayload && timestamp === kept.timestamp) {
    noteFoldedSends(kept, entry);
    return null;
  }
  const call = { ...kept, ...(tookPayload ? { event: entry.event } : {}), timestamp };
  noteFoldedSends(call, kept, entry);
  return { call, tookPayload };
}

function toolCallIndexFor(events: readonly AgentChatEventEnvelope[]): Map<string, number> {
  const indexByKey = new Map<string, number>();
  for (let index = 0; index < events.length; index += 1) {
    const entry = events[index]!;
    if (entry.event.type !== "tool_call") continue;
    const key = logicalToolItemKey(entry);
    if (key && !indexByKey.has(key)) indexByKey.set(key, index);
  }
  return indexByKey;
}

/**
 * {@link upsertRepeatedToolCalls} for events appended to a list that already
 * holds one tool call per logical item: only the appended events can repeat
 * one, so only they are visited. Same result as the full pass over
 * `[...existing, ...fresh]` with `existing` as the previous list; that pass
 * also restores results the new list lost, and an append loses none.
 */
function appendToToolCallDedupedList(
  existing: AgentChatEventEnvelope[],
  fresh: readonly AgentChatEventEnvelope[],
  index: LiveMergeIndex,
): AgentChatEventEnvelope[] {
  const toolCallIndexByKey = index.toolCallIndexByKey ??= toolCallIndexFor(existing);
  const result = existing.slice();
  const replacedIndexes: number[] = [];
  // The envelope whose payload a call currently shows; the stored one until a
  // resend in this batch replaces it.
  const sources = new Map<string, AgentChatEventEnvelope>();
  for (const entry of fresh) {
    const key = entry.event.type === "tool_call" ? logicalToolItemKey(entry) : null;
    const earlier = key ? toolCallIndexByKey.get(key) : undefined;
    if (!key || earlier === undefined) {
      if (key) toolCallIndexByKey.set(key, result.length);
      result.push(entry);
      continue;
    }
    // A resend: it updates the stored call and takes no row of its own.
    const kept = result[earlier]!;
    const resend = applyToolCallResend(kept, sources.get(key) ?? kept, entry);
    index.identityIndex.delete(entry);
    if (resend) {
      index.identityIndex.delete(kept);
      index.identityIndex.add(resend.call);
      result[earlier] = resend.call;
      // A call first seen in this same batch sits in the appended part.
      if (earlier < existing.length && !replacedIndexes.includes(earlier)) replacedIndexes.push(earlier);
      if (resend.tookPayload) sources.set(key, entry);
    }
  }
  setLiveAppend(result, { base: existing, appendedFrom: existing.length, replacedIndexes });
  return result;
}

/**
 * Merge genuinely live envelopes into their chronological position. The common
 * append-only path costs the new events (plus one array copy) and avoids
 * sorting; only a delayed or replayed envelope pays for a stable sort.
 */
export function mergeAgentChatLiveEvents(
  existing: AgentChatEventEnvelope[],
  incoming: readonly AgentChatEventEnvelope[],
): AgentChatEventEnvelope[] {
  if (!incoming.length) return existing;

  const carried = liveMergeIndexByList.get(existing);
  const seen = carried?.identityIndex ?? new LiveIdentityIndex(existing);
  const savedCopies = carried?.savedCopies ?? savedCopyIndexOf(existing);
  const fresh: AgentChatEventEnvelope[] = [];
  // The held list with each saved copy whose live row just arrived replaced
  // by that row (an ADE Cloud computer woke and sent what its saved copy holds).
  let held = existing;
  for (const entry of incoming) {
    const copyAt = savedCopies.size ? savedCopies.get(savedCopyKey(entry)) : undefined;
    if (copyAt !== undefined && isSavedCopyOf(held[copyAt]!, entry)) {
      if (held === existing) held = [...existing];
      seen.delete(held[copyAt]!);
      savedCopies.delete(savedCopyKey(entry));
      held[copyAt] = entry;
      seen.add(entry);
      continue;
    }
    if (seen.has(entry)) continue;
    seen.insertRaw(entry);
    fresh.push(entry);
  }
  if (!fresh.length && held === existing) return existing;
  // `seen` now also holds the new events: it describes the merged list, so the
  // old list must not keep it.
  liveMergeIndexByList.delete(existing);
  // Rare (right after a wake), so it takes the full path: the carried values
  // only know appends and tool-call resends.
  if (held !== existing) return upsertRepeatedToolCalls(orderAgentChatEventsChronologically([...held, ...fresh]), held);
  const index: LiveMergeIndex = { identityIndex: seen, toolCallIndexByKey: carried?.toolCallIndexByKey ?? null, savedCopies };

  let appendAnchor = existing[existing.length - 1];
  let appendOnly = true;
  for (const entry of fresh) {
    if (appendAnchor && compareAgentChatEventTime(entry, appendAnchor) < 0) {
      appendOnly = false;
      break;
    }
    appendAnchor = entry;
  }
  if (appendOnly && toolCallDedupedLists.has(existing)) {
    let appended: AgentChatEventEnvelope[];
    if (fresh.some(isToolEvent)) {
      appended = appendToToolCallDedupedList(existing, fresh, index);
    } else {
      // New entries sit after every stored tool call, so its positions hold.
      appended = [...existing, ...fresh];
      setLiveAppend(appended, {
        base: existing,
        appendedFrom: existing.length,
        replacedIndexes: NO_REPLACED_INDEXES,
      });
    }
    toolCallDedupedLists.add(appended);
    liveMergeIndexByList.set(appended, index);
    return appended;
  }
  if (appendOnly) return upsertRepeatedToolCalls([...existing, ...fresh], existing);

  return upsertRepeatedToolCalls(orderAgentChatEventsChronologically([...existing, ...fresh]), existing);
}

/**
 * The snapshot head is a tool call the time check cannot place. A call sent
 * twice keeps one row in the held list, with its first send's time (see
 * {@link upsertRepeatedToolCalls}), so a head that is its resend sorts after
 * that row and the time check misses the join. The prefix joins when:
 * - the row before the first overlap is the head's call (the resend kept at
 *   its own position);
 * - the row before the first overlap is the head's predecessor in the same
 *   stream ({@link headFollowsBySequence}). The head's own call need not be
 *   held: a trim can drop the row its first send folded into.
 * Without that contiguity a prefix that merely holds the first send could
 * still end at a hole (rows the pane missed), which is what the time check
 * guards: kept, the hole stays for good, since the cursor stays too.
 */
function prefixJoinsAtResentToolCall(
  existing: readonly AgentChatEventEnvelope[],
  firstOverlapIndex: number,
  head: AgentChatEventEnvelope,
): boolean {
  if (head.event.type !== "tool_call") return false;
  const key = logicalToolItemKey(head);
  if (key === null) return false;
  const seam = existing[firstOverlapIndex - 1]!;
  if (seam.event.type === "tool_call" && logicalToolItemKey(seam) === key) return true;
  return headFollowsBySequence(existing, firstOverlapIndex, head);
}

/**
 * `head` comes right after `existing[end - 1]` (the seam) in one stream: its
 * number is the seam's + 1, or each number between is a send a held call
 * folded in ({@link foldedSendSequences}), and it is not older. Any other
 * number between is a row the pane never had. Numbers restart with a new run,
 * so only within reach, and never against time.
 */
function headFollowsBySequence(
  existing: readonly AgentChatEventEnvelope[],
  end: number,
  head: AgentChatEventEnvelope,
): boolean {
  const seam = existing[end - 1];
  const headStart = head.sequenceStart ?? head.sequence;
  if (!seam || typeof seam.sequence !== "number" || typeof headStart !== "number") return false;
  if (compareAgentChatEventTime(seam, head) > 0) return false;
  const between = headStart - seam.sequence - 1;
  if (between < 0 || between > TOOL_CALL_RESEND_REACH) return false;
  if (between === 0) return true;
  const folded = new Set<number>();
  for (let index = 0; index < end; index += 1) {
    const entry = existing[index]!;
    if (entry.event.type !== "tool_call") continue;
    for (const sequence of foldedSendSequences.get(entry) ?? []) folded.add(sequence);
  }
  for (let sequence = seam.sequence + 1; sequence < headStart; sequence += 1) {
    if (!folded.has(sequence)) return false;
  }
  return true;
}

/** How many events after its first send a provider's resend of a tool call can come (a batch of parallel calls). */
const TOOL_CALL_RESEND_REACH = 32;

/**
 * The snapshot shows a row the held list never had before the first row both
 * share: the held prefix ends at a gap. A tool call or result counts as held
 * when the held list has its logical item, since the live merge keeps one row
 * for a call the provider sent twice.
 */
function snapshotShowsGapBeforeOverlap(
  snapshot: readonly AgentChatEventEnvelope[],
  existing: readonly AgentChatEventEnvelope[],
  firstOverlapIndex: number,
  identityKey: AgentChatEventIdentity,
  existingIndexByKey: ReadonlyMap<string, number>,
): boolean {
  const overlapKey = identityKey(existing[firstOverlapIndex]!);
  let heldToolKeys: Set<string> | null = null;
  for (const entry of snapshot) {
    const key = identityKey(entry);
    if (key === overlapKey) return false;
    if (existingIndexByKey.has(key)) continue;
    const toolKey = logicalToolItemKey(entry);
    if (toolKey !== null) {
      heldToolKeys ??= new Set(existing.map(logicalToolItemKey).filter((value): value is string => value !== null));
      if (heldToolKeys.has(toolKey)) continue;
    }
    return true;
  }
  return false;
}

/**
 * Put the approvals a snapshot carried ahead of its window into `merged`: each
 * one `merged` does not hold yet goes before the first row it precedes
 * ({@link agentChatEventPrecedes}). A saved copy and its live row are one card.
 */
function restorePinnedApprovals(
  merged: AgentChatEventEnvelope[],
  approvals: AgentChatEventEnvelope[],
  identityKey: AgentChatEventIdentity,
): AgentChatEventEnvelope[] {
  const { held: base, incoming, matchedIncoming } = reconcileAgentChatSavedCopies(merged, approvals);
  const keys = new Set(base.map(identityKey));
  const missing = incoming.filter((entry, index) => !matchedIncoming.has(index) && !keys.has(identityKey(entry)));
  if (!missing.length && base === merged) return merged;
  const result = base.slice();
  for (const approval of missing) {
    const at = result.findIndex((entry) => agentChatEventPrecedes(approval, entry));
    result.splice(at < 0 ? result.length : at, 0, approval);
  }
  // Approvals are not tool calls, so the list stays free of repeated calls if it was.
  if (toolCallDedupedLists.has(merged)) toolCallDedupedLists.add(result);
  return result;
}

/**
 * Reconcile an authoritative ordered history snapshot with an already-rendered
 * window without disturbing either side's physical row order.
 *
 * The snapshot owns its covered range. Existing rows before its first overlap
 * are paged scrollback; rows after its last overlap are retained only when they
 * are chronologically at or after the snapshot tail. That final check is
 * load-bearing: runtime subscription replay can otherwise append an old turn
 * after a completed latest turn and make the composer look active again.
 * Entries absent from an optional arrival watermark are the explicit exception:
 * they arrived during hydration and must not be discarded by the stale snapshot.
 */
export function mergeAgentChatHistorySnapshot(
  snapshotRead: AgentChatEventEnvelope[],
  held: AgentChatEventEnvelope[],
  options: AgentChatHistorySnapshotMergeOptions = {},
): AgentChatEventEnvelope[] {
  const merged = mergeSnapshotIntoHeld(snapshotRead, held, options);
  // An unanswered approval the resident trim kept ahead of the held rows can
  // be older than everything the host read, so the snapshot lacks it and the
  // merge let it go with the prefix. It is the card the user must answer.
  let pinnedCount = 0;
  while (pinnedCount < held.length && held[pinnedCount]!.event.type === "approval_request") pinnedCount += 1;
  if (!pinnedCount || merged === held) return merged;
  // Only when the merge kept the oldest held row past the cards: the held rows
  // then run on into the read, and a receipt for the card is in one or the
  // other. Across a gap (a jump to the newest window, rows missed while
  // asleep) the receipt can sit in rows neither side has, and the card would
  // come back after its answer, at the head, on every later read.
  if (pinnedCount === held.length) return merged;
  const identityKey = options.identityKey ?? agentChatEventIdentityKey;
  if (!listHoldsRow(merged, held[pinnedCount]!, identityKey)) return merged;
  const pinned = held.slice(0, pinnedCount);
  const unresolvedInHeld = new Set(unresolvedApprovalRequestEnvelopes(held));
  const unresolved = new Set(unresolvedApprovalRequestEnvelopes([...pinned, ...merged]));
  const keep = pinned.filter((entry) => unresolvedInHeld.has(entry) && unresolved.has(entry));
  return keep.length ? restorePinnedApprovals(merged, keep, identityKey) : merged;
}

/** `events` hold `row`: the same event, its live row for a saved copy, or the row a send of that tool call folded into. */
function listHoldsRow(
  events: readonly AgentChatEventEnvelope[],
  row: AgentChatEventEnvelope,
  identityKey: AgentChatEventIdentity,
): boolean {
  const key = identityKey(row);
  const toolKey = row.event.type === "tool_call" ? logicalToolItemKey(row) : null;
  return events.some((entry) => (
    identityKey(entry) === key
    || (toolKey !== null && entry.event.type === "tool_call" && logicalToolItemKey(entry) === toolKey)
    || isSavedCopyOf(row, entry)
  ));
}

function mergeSnapshotIntoHeld(
  snapshotRead: AgentChatEventEnvelope[],
  held: AgentChatEventEnvelope[],
  options: AgentChatHistorySnapshotMergeOptions,
): AgentChatEventEnvelope[] {
  if (!held.length) return upsertRepeatedToolCalls(snapshotRead);
  if (!snapshotRead.length) return held;

  // The host puts each unanswered approval older than its window ahead of the
  // window (`retainUnresolvedApprovalRequests`). Such a card is not where the
  // window starts: joined on it, every held row between the card and the
  // window's first row was dropped, and paging never brought them back (they
  // sit after the oldest row held). Join on the first real row, then put back
  // each card not already held, in time order.
  // A resumed read starts at its seam, a held row, card or not.
  let pinnedCount = 0;
  while (
    !options.resumed
    && pinnedCount < snapshotRead.length - 1
    && snapshotRead[pinnedCount]!.event.type === "approval_request"
  ) {
    pinnedCount += 1;
  }
  if (pinnedCount > 0) {
    // The rest starts with a row that is not an approval, so this recursion ends there.
    const merged = mergeSnapshotIntoHeld(snapshotRead.slice(pinnedCount), held, options);
    return restorePinnedApprovals(merged, snapshotRead.slice(0, pinnedCount), options.identityKey ?? agentChatEventIdentityKey);
  }

  // A saved copy's row and the live row it was copied from are one event.
  const { held: existing, incoming: snapshot } = reconcileAgentChatSavedCopies(held, snapshotRead);
  const identityKey = options.identityKey ?? agentChatEventIdentityKey;
  const existingByKey = new Map<string, AgentChatEventEnvelope>();
  const existingIndexByKey = new Map<string, number>();
  for (let index = 0; index < existing.length; index += 1) {
    const entry = existing[index]!;
    const key = identityKey(entry);
    if (!existingByKey.has(key)) existingByKey.set(key, entry);
    if (!existingIndexByKey.has(key)) existingIndexByKey.set(key, index);
  }

  // The envelope already held for an identity, so that an event the pane has
  // keeps its object. Safe because the identity covers the whole payload: the
  // two envelopes differ in nothing a reader can see.
  const heldOrSelf = (entry: AgentChatEventEnvelope): AgentChatEventEnvelope => (
    existingByKey.get(identityKey(entry)) ?? entry
  );
  const snapshotKeys = new Set<string>();
  const normalizedSnapshot = snapshot.map((entry) => {
    snapshotKeys.add(identityKey(entry));
    return heldOrSelf(entry);
  });

  let firstOverlapIndex = -1;
  for (const entry of snapshot) {
    const index = existingIndexByKey.get(identityKey(entry)) ?? -1;
    if (index >= 0 && (firstOverlapIndex < 0 || index < firstOverlapIndex)) {
      firstOverlapIndex = index;
    }
  }

  const snapshotTail = snapshot[snapshot.length - 1]!;
  const lastSnapshotKey = identityKey(snapshotTail);
  let lastOverlapIndex = -1;
  for (let index = existing.length - 1; index >= 0; index -= 1) {
    if (identityKey(existing[index]!) === lastSnapshotKey) {
      lastOverlapIndex = index;
      break;
    }
  }

  const tailCandidates = lastOverlapIndex >= 0
    ? existing.slice(lastOverlapIndex + 1)
    : existing;
  const liveTail = tailCandidates.filter((entry) => (
    !snapshotKeys.has(identityKey(entry))
    && (
      lastOverlapIndex >= 0
        ? isAtOrAfter(entry, snapshotTail)
        : isAfter(entry, snapshotTail)
    )
  ));
  // The prefix is scrollback only when it joins the snapshot: the snapshot's
  // first event is already on screen, or the prefix reaches into the
  // snapshot's span. A prefix that ends before a snapshot head it never saw
  // (a stale cached view that then took live events) ends at a hole. Keeping
  // it would pin that hole, and every agent whose result fell in it would
  // read "running" forever.
  //
  // "Reaches into the span" alone is not proof: after a stretch the pane
  // missed, the first live row it took can be a tool call the live merge
  // already folded with its resend, so it matches no snapshot row while its
  // time sits inside the snapshot. The snapshot then shows rows the pane never
  // had before the first row both share, and the prefix ends at that gap.
  const snapshotHead = snapshot[0]!;
  // The snapshot starts right after the newest held row before it, by number
  // (headFollowsBySequence): the pane missed only rows the snapshot holds (a
  // link drop the read covers), so the held rows stay above it, with or
  // without a row in common. Rows that came in while the read was out sort
  // after the head and are not the seam; they stay through the arrival
  // watermark or the live tail.
  let seamEnd = firstOverlapIndex < 0 ? existing.length : firstOverlapIndex;
  while (seamEnd > 0 && !agentChatEventPrecedes(existing[seamEnd - 1]!, snapshotHead)) seamEnd -= 1;
  const followsHeld = headFollowsBySequence(existing, seamEnd, snapshotHead);
  const prefixEnd = firstOverlapIndex < 0 ? (followsHeld ? seamEnd : 0) : firstOverlapIndex;
  const prefixJoinsSnapshot = prefixEnd > 0 && (
    followsHeld
    || existingIndexByKey.has(identityKey(snapshotHead))
    || (
      isAtOrAfter(existing[firstOverlapIndex - 1]!, snapshotHead)
      && !snapshotShowsGapBeforeOverlap(snapshot, existing, firstOverlapIndex, identityKey, existingIndexByKey)
    )
    || prefixJoinsAtResentToolCall(existing, firstOverlapIndex, snapshotHead)
  );
  // Scrollback is what sorts at or before the snapshot head. A held row after
  // the head sits in the range the snapshot owns: put ahead of the snapshot it
  // would show a later turn above earlier ones (and a person's message under
  // the reply to it). One that arrived during the read comes back through the
  // arrival watermark below, in time order.
  const olderPrefix = prefixJoinsSnapshot
    ? existing
      .slice(0, prefixEnd)
      .filter((entry) => !snapshotKeys.has(identityKey(entry)) && !isAfter(entry, snapshotHead))
    : [];
  const baseMerged = olderPrefix.length || liveTail.length
    ? [...olderPrefix, ...normalizedSnapshot, ...liveTail]
    : normalizedSnapshot;
  const baseKeys = new Set(baseMerged.map(identityKey));
  const arrivalWatermark = options.arrivalWatermark;
  // A row older than the snapshot head belongs to the prefix: when the prefix
  // went (it ends at a gap), such a row would sit alone above the gap, and an
  // older page then stops at it and never reads the rows between. It need not
  // be new either: the live merge folds a call's two sends a page left apart
  // into a row of a new identity. Paging brings it back in its place.
  const inFlightEvents = arrivalWatermark
    ? existing.filter((entry) => {
      const key = identityKey(entry);
      return (
        !snapshotKeys.has(key)
        && !baseKeys.has(key)
        && !arrivalWatermark.has(key)
        && (prefixJoinsSnapshot || !isAfter(snapshotHead, entry))
      );
    })
    : [];
  const merged = inFlightEvents.length
    ? orderAgentChatEventsChronologically([...baseMerged, ...inFlightEvents])
    : baseMerged;
  // A snapshot that shares no row with the rows held replaces those before
  // its head: a call it holds from the resend alone keeps the resend's time,
  // not that of a first send now gone from the screen (an older page puts it
  // back in its place). Placed at the earlier time, it sat after rows newer
  // than it.
  const replaced = firstOverlapIndex < 0 && !prefixJoinsSnapshot;
  const upserted = upsertRepeatedToolCalls(
    merged,
    replaced ? existing.filter((entry) => !isAfter(snapshotHead, entry)) : existing,
    (entry) => arrivalWatermark !== undefined && !arrivalWatermark.has(identityKey(entry)),
  );
  // A tool call that a resend updated has the first send's time and the
  // resend's payload, so neither snapshot row has its identity and the pass
  // above builds it again as a new envelope. Hand back the envelope already
  // held for it. Without this an unchanged transcript is a new list on every
  // read, and each chat switch renders the transcript a second time.
  let reconciled = upserted;
  for (let index = 0; index < upserted.length; index += 1) {
    const entry = upserted[index]!;
    // Already the held envelope, in place: the common case, with no key to build.
    if (entry === existing[index]) continue;
    const held = heldOrSelf(entry);
    if (held === entry) continue;
    if (reconciled === upserted) reconciled = [...upserted];
    reconciled[index] = held;
  }
  if (reconciled !== upserted) toolCallDedupedLists.add(reconciled);

  if (
    reconciled.length === existing.length
    && reconciled.every((entry, index) => entry === existing[index])
  ) {
    return existing;
  }
  return reconciled;
}
