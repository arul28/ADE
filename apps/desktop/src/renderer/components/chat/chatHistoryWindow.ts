import type {
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
} from "../../../shared/types";
import {
  agentChatEventIdentityKey,
  agentChatEventPrecedes,
  foldedOverAppends,
  foldRepeatedAgentChatToolCalls,
  logicalToolItemKey,
  mergeAgentChatHistorySnapshot,
  mergeAgentChatLiveEvents,
  reconcileAgentChatSavedCopies,
  recordAgentChatLiveAppend,
} from "../../../shared/chatHistoryMerge";
import { retainUnresolvedApprovalRequests } from "../../../shared/chatPendingInputRetention";
import { steerNoticeResolvesSteer } from "../../../shared/steerOrder";
import { isSteerDeliveringNotice } from "../../../shared/chatTranscript";
import { isQueuedSteer } from "../../../shared/chatUserMessageStatus";
import type { DerivedRuntimeState } from "./chatRuntimeState";

const chatEventResidentSizeCache = new WeakMap<AgentChatEventEnvelope, number>();

export const INITIAL_SELECTED_CHAT_HISTORY_EVENTS = 1_000;
export const CHAT_HISTORY_PAGE_MAX_BYTES = 256 * 1024;
/**
 * Page size for the background fill. Every page re-runs the row pipeline over
 * the whole resident transcript, so fewer, larger pages cost less in total; a
 * reader waiting at the top still gets the smaller page above.
 */
export const CHAT_HISTORY_BACKFILL_PAGE_MAX_BYTES = 512 * 1024;
export const MAX_SELECTED_CHAT_SESSION_RESIDENT_EVENTS = 60_000;
export const MAX_SELECTED_CHAT_SESSION_RESIDENT_BYTES = 32 * 1024 * 1024;
export const MAX_BACKGROUND_CHAT_SESSION_EVENTS = 1_000;
export const MAX_BACKGROUND_CHAT_SESSION_RESIDENT_BYTES = 2 * 1024 * 1024;

/**
 * Zero-allocation estimate of `JSON.stringify(value).length * 2` (UTF-16 bytes).
 * Matches JSON serialization scale without allocating megabytes of temporary
 * strings when a large transcript first enters the resident window.
 */
function estimateJsonUtf16Bytes(value: unknown, depth = 0, seen?: Set<object>): number {
  if (value === null || value === undefined) return 8;
  switch (typeof value) {
    case "string":
      return value.length * 2 + 4;
    case "boolean":
      return value ? 8 : 10;
    case "number":
      return Number.isFinite(value) ? 16 : 8;
    case "bigint":
      return Number.POSITIVE_INFINITY;
    case "object": {
      const obj = value as object;
      let activeSeen = seen;
      if (depth >= 8) {
        if (!activeSeen) activeSeen = new Set();
        if (activeSeen.has(obj)) return Number.POSITIVE_INFINITY;
        activeSeen.add(obj);
      }
      let bytes = 4;
      if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i += 1) {
          const item = obj[i];
          const itemBytes = item === undefined ? 8 : estimateJsonUtf16Bytes(item, depth + 1, activeSeen);
          if (!Number.isFinite(itemBytes)) {
            if (activeSeen && depth >= 8) activeSeen.delete(obj);
            return Number.POSITIVE_INFINITY;
          }
          bytes += itemBytes + (i > 0 ? 2 : 0);
        }
      } else {
        let first = true;
        for (const key in obj) {
          if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
          const field = (obj as Record<string, unknown>)[key];
          if (field === undefined || typeof field === "function" || typeof field === "symbol") continue;
          const fieldBytes = estimateJsonUtf16Bytes(field, depth + 1, activeSeen);
          if (!Number.isFinite(fieldBytes)) {
            if (activeSeen && depth >= 8) activeSeen.delete(obj);
            return Number.POSITIVE_INFINITY;
          }
          // `"key":` plus optional `,`
          bytes += (key.length + 3) * 2 + fieldBytes + (first ? 0 : 2);
          first = false;
        }
      }
      if (activeSeen && depth >= 8) activeSeen.delete(obj);
      return bytes;
    }
    default:
      return 0;
  }
}

export function estimatedChatEventResidentBytes(event: AgentChatEventEnvelope): number {
  const cached = chatEventResidentSizeCache.get(event);
  if (cached !== undefined) return cached;
  const eventBytes = estimateJsonUtf16Bytes(event);
  chatEventResidentSizeCache.set(event, eventBytes);
  return eventBytes;
}

/**
 * The share of a budget a window gives up in one trim.
 *
 * A trim hands on a NEW list, and a new list takes the full path everywhere it
 * is read: the live merge rebuilds its identity index over the transcript, the
 * display filter refilters it, and the row builder rebuilds every row. Dropping
 * one event per flush — what a window that has reached its cap used to do — is
 * therefore the whole transcript, three times, per streamed event.
 *
 * So a window that has filled its budget gives up a step of it instead. The
 * list is new once per step; the flushes in between are appends, which all
 * three of those paths carry forward. The window is only ever shorter than its
 * cap by at most one step, and only in the region it was already dropping.
 */
const CHAT_RESIDENT_TRIM_STEP_DIVISOR = 16;

function residentTrimStep(budget: number): number {
  return Math.max(1, Math.floor(budget / CHAT_RESIDENT_TRIM_STEP_DIVISOR));
}

const residentChatEventBytesByEvents = new WeakMap<
  readonly AgentChatEventEnvelope[],
  { value: number }
>();

/**
 * The resident size of a list, carried forward from the list the live merge
 * appended to, so a streamed event costs that event and not a walk of the
 * transcript. The merge can replace a repeated tool call in place (Claude
 * sends each call twice); a replaced entry keeps its position, so the carry
 * swaps the old entry's size for the new one's and the answer stays exact.
 *
 * The trim and the pane's view cache both read it, so after a trim the cache
 * write finds the answer for its list already computed.
 */
export function residentChatEventBytes(events: AgentChatEventEnvelope[]): number {
  return foldedOverAppends(
    residentChatEventBytesByEvents,
    events,
    (before, append) => {
      let total = before;
      for (const index of append.replacedIndexes) {
        const previous = append.base[index];
        const next = events[index];
        if (!previous || !next) return null;
        total += estimatedChatEventResidentBytes(next) - estimatedChatEventResidentBytes(previous);
      }
      for (let index = append.appendedFrom; index < events.length; index += 1) {
        total += estimatedChatEventResidentBytes(events[index]!);
      }
      return { value: total };
    },
    () => {
      let total = 0;
      for (const event of events) total += estimatedChatEventResidentBytes(event);
      return total;
    },
  );
}

/**
 * Keep the newest `maxEvents` (and at most `maxBytes`) — plus every
 * `approval_request` that has no receipt yet, wherever it falls.
 *
 * The carve-out is the same rule the host applies in `getChatEventHistory`, and
 * it is shared rather than re-derived: a card aged out of the renderer's window
 * is a card the user cannot answer while the backend still refuses their next
 * send. Every renderer path — desktop and the hosted web client, which share
 * this module — goes through here.
 *
 * A window inside its budgets comes back as the same list, which is what lets
 * the live merge, the display filter and the row builder carry their work
 * forward across a turn. A window over one gives up a step of it (see
 * {@link CHAT_RESIDENT_TRIM_STEP_DIVISOR}), so that is a per-step cost and not
 * a per-event one.
 */
export function trimChatEventHistory(
  events: AgentChatEventEnvelope[],
  maxEvents: number,
  maxBytes = Number.POSITIVE_INFINITY,
): AgentChatEventEnvelope[] {
  const overCount = events.length > maxEvents;
  const totalBytes = Number.isFinite(maxBytes) ? residentChatEventBytes(events) : 0;
  const overBytes = Number.isFinite(maxBytes) && totalBytes > maxBytes;
  if (!overCount && !overBytes) return events;
  const countStart = overCount
    ? Math.max(0, events.length - Math.max(1, maxEvents - residentTrimStep(maxEvents)))
    : 0;
  let byteStart = 0;
  let keptBytesAtByteStart = 0;
  if (overBytes) {
    const byteBudget = Math.max(1, maxBytes - residentTrimStep(maxBytes));
    let estimatedBytes = 0;
    byteStart = events.length;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const eventBytes = estimatedChatEventResidentBytes(events[index]!);
      if (byteStart < events.length && estimatedBytes + eventBytes > byteBudget) break;
      estimatedBytes += eventBytes;
      byteStart = index;
    }
    keptBytesAtByteStart = estimatedBytes;
  }
  const start = Math.max(countStart, byteStart);
  if (start <= 0) return events;
  const sliced = events.slice(start);
  const result = retainUnresolvedApprovalRequests(events, sliced);
  // Seed the resident byte cache for the trimmed list so the next flush or
  // view-cache write does not re-walk the entire kept window.
  if (Number.isFinite(maxBytes)) {
    const extraPinned = result.length - sliced.length;
    let resultBytes: number | null = null;
    if (overBytes && start === byteStart) {
      resultBytes = Number.isFinite(keptBytesAtByteStart) ? keptBytesAtByteStart : null;
    } else if (Number.isFinite(totalBytes)) {
      let droppedBytes = 0;
      for (let index = 0; index < start; index += 1) {
        droppedBytes += estimatedChatEventResidentBytes(events[index]!);
      }
      if (Number.isFinite(droppedBytes)) {
        resultBytes = Math.max(0, totalBytes - droppedBytes);
      }
    }
    if (resultBytes !== null && extraPinned > 0) {
      for (let index = 0; index < extraPinned; index += 1) {
        resultBytes += estimatedChatEventResidentBytes(result[index]!);
      }
    }
    if (resultBytes !== null && Number.isFinite(resultBytes)) {
      residentChatEventBytesByEvents.set(result, { value: resultBytes });
    }
  }
  return result;
}

/**
 * The older-history cursor once a resident trim ({@link trimChatEventHistory})
 * turned `untrimmed` into `trimmed`. A cursor names the transcript position
 * just above the oldest row held. A trim that dropped rows from the head left
 * them below that position, so paging on from it skipped every one (thousands,
 * once a long chat was cut to the background window), and a 0 ("the whole
 * transcript is held") showed no earlier messages at all. The position is then
 * unknown (null): the pane reads the newest window again to find one
 * (`loadOlderHistory`), and the page merge drops what that re-read finds
 * already on screen ({@link prependOlderChatHistoryPage}).
 */
export function olderHistoryCursorAfterTrim(
  untrimmed: readonly AgentChatEventEnvelope[],
  trimmed: readonly AgentChatEventEnvelope[],
  cursor: number | null,
): number | null {
  // The trim only removes rows, so a shorter list is a dropped head.
  return trimmed.length < untrimmed.length ? null : cursor;
}

function trimChatEventHistoryFromStart(
  events: AgentChatEventEnvelope[],
  maxEvents: number,
  maxBytes = Number.POSITIVE_INFINITY,
): AgentChatEventEnvelope[] {
  const countEnd = Math.min(events.length, maxEvents);
  if (!Number.isFinite(maxBytes)) {
    return countEnd < events.length ? retainUnresolvedApprovalRequests(events, events.slice(0, countEnd)) : events;
  }
  let estimatedBytes = 0;
  let byteEnd = 0;
  for (let index = 0; index < countEnd; index += 1) {
    const eventBytes = estimatedChatEventResidentBytes(events[index]!);
    if (byteEnd > 0 && estimatedBytes + eventBytes > maxBytes) break;
    estimatedBytes += eventBytes;
    byteEnd = index + 1;
  }
  const end = Math.min(countEnd, byteEnd);
  return end < events.length ? retainUnresolvedApprovalRequests(events, events.slice(0, end)) : events;
}

/**
 * The oldest event on screen is not the chat's first, by its sequence number.
 * Says nothing when the events carry no sequence (older transcripts).
 */
export function residentHeadHasOlderEvents(events: readonly AgentChatEventEnvelope[] | undefined): boolean {
  const head = events?.[0];
  if (!head) return false;
  const first = head.sequenceStart ?? head.sequence;
  return typeof first === "number" && first > 1;
}

export function chatEventDedupKey(entry: AgentChatEventEnvelope): string {
  return agentChatEventIdentityKey(entry);
}

/**
 * A chat on an ADE Cloud computer has two histories: the computer's own
 * transcript while it is awake (its cursors are byte offsets) and the
 * account's saved copy while it rests (its cursors are part numbers). A
 * saved copy's cursor is this base plus the part number, above every byte
 * offset, so a pane never reads one history at the other's position.
 */
const SAVED_COPY_HISTORY_CURSOR_BASE = 2 ** 50;

/** The history cursor that names a saved copy's part. */
export function savedCopyHistoryCursor(part: number): number {
  return SAVED_COPY_HISTORY_CURSOR_BASE + part;
}

/** The saved copy's part a history cursor names, or null for a byte offset (and for 0, the head). */
export function savedCopyPartOf(cursor: number | null | undefined): number | null {
  return typeof cursor === "number" && cursor > SAVED_COPY_HISTORY_CURSOR_BASE ? cursor - SAVED_COPY_HISTORY_CURSOR_BASE : null;
}


function eventTimeOrder(left: AgentChatEventEnvelope, right: AgentChatEventEnvelope): number {
  const leftTime = Date.parse(left.timestamp);
  const rightTime = Date.parse(right.timestamp);
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return leftTime - rightTime;
  return left.timestamp.localeCompare(right.timestamp);
}

/**
 * The row an older page must end before: the oldest held row, past the
 * unresolved approvals a trim keeps ahead of the window
 * (`retainUnresolvedApprovalRequests`), which can be far older than it.
 */
function olderPageBound(held: readonly AgentChatEventEnvelope[]): AgentChatEventEnvelope | null {
  return held[olderPageBoundIndex(held)] ?? null;
}

/** Where {@link olderPageBound} sits: the count of approvals pinned ahead of it. */
function olderPageBoundIndex(held: readonly AgentChatEventEnvelope[]): number {
  let index = 0;
  while (index < held.length && held[index]!.event.type === "approval_request") index += 1;
  return index;
}

/**
 * The tool calls in `rows` from `from` on, by logical item, each the earliest
 * one. The live merge keeps one row for a call the provider sent twice, with
 * the first send's time and the newest send's payload
 * (`foldRepeatedAgentChatToolCalls`), so neither send read back from disk has
 * that row's identity.
 */
function toolCallsByLogicalKey(
  rows: readonly AgentChatEventEnvelope[],
  from = 0,
): Map<string, AgentChatEventEnvelope> {
  const calls = new Map<string, AgentChatEventEnvelope>();
  for (let index = from; index < rows.length; index += 1) {
    const entry = rows[index]!;
    if (entry.event.type !== "tool_call") continue;
    const key = logicalToolItemKey(entry);
    if (!key) continue;
    const known = calls.get(key);
    if (!known || eventTimeOrder(entry, known) < 0) calls.set(key, entry);
  }
  return calls;
}

/**
 * A send of a tool call `calls` already holds: same item, at or after the
 * held row's time (which is its first send's). A send older than the held row
 * is that call's real first send, above a window that starts at the resend;
 * it stays, and the live merge folds the two at its place.
 */
function isSendOfHeldToolCall(
  entry: AgentChatEventEnvelope,
  calls: ReadonlyMap<string, AgentChatEventEnvelope>,
): boolean {
  if (entry.event.type !== "tool_call") return false;
  const key = logicalToolItemKey(entry);
  const held = key ? calls.get(key) : undefined;
  return held != null && eventTimeOrder(entry, held) >= 0;
}

/**
 * A page row at or after `bound` is already on screen (or belongs below it),
 * never above it. With both durable sequences it must be at or after by
 * sequence AND time, so a legacy file whose numbering restarted (older rows
 * with larger numbers) still pages back. Without them, time alone decides,
 * and only a row strictly after: same-millisecond fragments stay.
 */
function isAtOrAfterOlderPageBound(entry: AgentChatEventEnvelope, bound: AgentChatEventEnvelope): boolean {
  const order = eventTimeOrder(entry, bound);
  if (typeof entry.sequence === "number" && typeof bound.sequence === "number") {
    return entry.sequence >= bound.sequence && order >= 0;
  }
  return order > 0;
}

/**
 * Put an older page above the held rows. Only rows older than the oldest held
 * row go in: a cursor can name a position newer than it (a refresh whose
 * resident trim dropped the held head falls back to the snapshot's start
 * while paged-back rows stay; the host's degraded cursor pages from the end).
 * Such a page re-reads rows from deep in the list, past the seam checked
 * below, and placing them on top showed newer turns above day-old ones, gave
 * the real rows new row keys (so the scroll anchor and measured heights went
 * to the copy) and duplicated a whole stretch of the chat. Cost: one compare
 * per page row; nothing on the streamed path.
 *
 * `dedupeAll`: drop every event already on screen, not only those at the
 * seam (`readOlderHistoryBatch`'s `dedupeAll`). A saved copy's page can
 * repeat events from anywhere on screen: the computer showed its own newest
 * window, and maybe older pages, while it was awake. So can a batch read from
 * a recovered position: in a legacy file whose numbering restarted, rows
 * newer than the oldest held row carry smaller numbers and pass the bound
 * check above. Such a batch also drops a send of a tool call already on
 * screen (see {@link isSendOfHeldToolCall}), and folds a call it holds twice
 * as the live merge does; a page read back from disk has both sends.
 *
 * Unanswered approvals a trim kept ahead of the held rows are older than
 * those rows but can be newer than the page: each goes above the page rows
 * newer than it, not below the whole page.
 */
export function prependOlderChatHistoryPage(
  olderRead: AgentChatEventEnvelope[],
  held: AgentChatEventEnvelope[],
  dedupeAll = false,
): AgentChatEventEnvelope[] {
  if (!olderRead.length) return held;
  // A saved copy's row and the live row it was copied from are one event,
  // wherever on screen the other one sits.
  const reconciled = reconcileAgentChatSavedCopies(held, olderRead);
  const existing = reconciled.held;
  const { matchedIncoming } = reconciled;
  // A call sent twice across the bound keeps its first send's place with the
  // resend's payload, as the live merge does: fold before the bound drops the
  // resend. (Positions in `matchedIncoming` need the rows unfolded.)
  const incoming = matchedIncoming.size ? reconciled.incoming : foldRepeatedAgentChatToolCalls(reconciled.incoming);
  const boundIndex = olderPageBoundIndex(existing);
  const bound = existing[boundIndex] ?? null;
  const older = incoming.filter((entry, index) => (
    !matchedIncoming.has(index) && !(bound && isAtOrAfterOlderPageBound(entry, bound))
  ));
  if (!older.length) return existing;
  const seamWindow = dedupeAll ? existing.length : Math.min(existing.length, older.length + 64);
  const seamKeys = new Set<string>();
  for (let index = 0; index < seamWindow; index += 1) {
    seamKeys.add(chatEventDedupKey(existing[index]!));
  }
  let heldToolCalls: Map<string, AgentChatEventEnvelope> | null = null;
  // Held call rows that sit at a later send's place (a window that started at
  // the resend), each by the page's send of the same call that comes first.
  const movedUp = new Map<AgentChatEventEnvelope, AgentChatEventEnvelope>();
  // One batch can hold an event twice: a computer's page, then the saved
  // copy's newest page once the computer went to sleep mid-batch.
  const unseen = older.filter((entry) => {
    const key = chatEventDedupKey(entry);
    if (seamKeys.has(key)) return false;
    if (dedupeAll && entry.event.type === "tool_call") {
      heldToolCalls ??= toolCallsByLogicalKey(existing);
      const key = logicalToolItemKey(entry);
      const held = key ? heldToolCalls.get(key) : undefined;
      // A held row read from the resend alone carries the resend's time, so
      // an earlier send of it is older than the row, yet the same call.
      const later = held != null && sitsAtLaterSend(held, entry);
      if (later && !movedUp.has(held!)) movedUp.set(held!, entry);
      else if (later || isSendOfHeldToolCall(entry, heldToolCalls)) return false;
    }
    seamKeys.add(key);
    return true;
  });
  if (!unseen.length) return existing;
  let base = existing;
  let rows = unseen;
  if (movedUp.size) {
    // The call's row goes up to its first send's place, as the live merge
    // keeps it, with the payload the held row shows.
    const byFirstSend = new Map<AgentChatEventEnvelope, AgentChatEventEnvelope>();
    for (const [held, send] of movedUp) byFirstSend.set(send, held);
    rows = unseen.map((entry) => {
      const held = byFirstSend.get(entry);
      return held ? { ...entry, event: held.event } : entry;
    });
    base = existing.filter((entry) => !movedUp.has(entry));
  }
  const fresh = dedupeAll ? foldRepeatedAgentChatToolCalls(rows) : rows;
  if (boundIndex === 0) return [...fresh, ...base];
  const merged: AgentChatEventEnvelope[] = [];
  let pinned = 0;
  for (const entry of fresh) {
    while (pinned < boundIndex && agentChatEventPrecedes(base[pinned]!, entry)) merged.push(base[pinned++]!);
    merged.push(entry);
  }
  for (let index = pinned; index < base.length; index += 1) merged.push(base[index]!);
  return merged;
}

/**
 * The held row of a call sits at a later send's place than `send`: its own
 * number is that later send's (a window that started at the resend). The
 * numbers tell, with `send` not after the row in time: the row carries the
 * first send's time, or the resend's when it was read from the resend alone.
 */
function sitsAtLaterSend(held: AgentChatEventEnvelope, send: AgentChatEventEnvelope): boolean {
  return typeof held.sequence === "number"
    && typeof send.sequence === "number"
    && send.sequence < held.sequence
    && eventTimeOrder(send, held) <= 0;
}

export function mergeOlderChatHistoryPageWithCap(args: {
  older: AgentChatEventEnvelope[];
  existing: AgentChatEventEnvelope[];
  maxEvents: number;
  maxBytes?: number;
  dedupeAll?: boolean;
}): {
  events: AgentChatEventEnvelope[];
  hitResidentCap: boolean;
  /**
   * After a capped merge: where the newest rows it dropped start in the
   * transcript (`newerHistoryCursorAfterTailTrim`), so a detached window can
   * page back down to them; null when that is not known.
   */
  droppedNewerCursor: number | null;
} {
  const merged = prependOlderChatHistoryPage(args.older, args.existing, args.dedupeAll);
  const events = trimChatEventHistoryFromStart(merged, args.maxEvents, args.maxBytes);
  const hitResidentCap = events.length < merged.length;
  return {
    events,
    hitResidentCap,
    droppedNewerCursor: hitResidentCap ? newerHistoryCursorAfterTailTrim(merged, events) : null,
  };
}

/**
 * The transcript byte offset of each row a window or newer page brought in
 * (the host's `envelopeStartOffsets`). A window detached from the live tail
 * keeps its cursors exact across trims with them: a trim that drops rows
 * moves the cursor to the first dropped row, never past a row nobody saw.
 */
const chatHistoryRowOffsets = new WeakMap<AgentChatEventEnvelope, number>();

/** Note where each of `events` starts in the transcript (aligned arrays only). */
export function noteChatHistoryRowOffsets(
  events: readonly AgentChatEventEnvelope[],
  offsets: readonly number[] | undefined,
): void {
  if (!offsets || offsets.length !== events.length) return;
  for (let index = 0; index < events.length; index += 1) {
    const offset = offsets[index];
    if (typeof offset === "number" && Number.isFinite(offset)) chatHistoryRowOffsets.set(events[index]!, offset);
  }
}

/** The older-history cursor of a window whose head a trim dropped: its oldest row's offset, or null when unknown. */
function olderCursorForWindowHead(events: readonly AgentChatEventEnvelope[]): number | null {
  const head = olderPageBound(events);
  if (!head) return null;
  return chatHistoryRowOffsets.get(head) ?? null;
}

/**
 * The newer-history cursor of a window whose newest rows a trim dropped
 * (`trimmed` keeps the row objects of `untrimmed` it held): the first
 * dropped row's offset. When that row has no known offset (a live-tail row),
 * the offset of the last kept row before it: a newer page from there reads
 * kept rows again (the merge dedupes them), but it never skips a dropped row.
 * Null when nothing was dropped or no position is known.
 * Approvals the trim kept are not dropped rows.
 */
export function newerHistoryCursorAfterTailTrim(
  untrimmed: readonly AgentChatEventEnvelope[],
  trimmed: readonly AgentChatEventEnvelope[],
): number | null {
  const kept = new Set(trimmed);
  let lastKnown: number | null = null;
  for (const entry of untrimmed) {
    const offset = chatHistoryRowOffsets.get(entry);
    if (!kept.has(entry)) return offset ?? lastKnown;
    if (offset !== undefined) lastKnown = offset;
  }
  return null;
}

/** A host's answer to `aroundSequence` or `afterOffset`. */
export type ChatHistoryWindowPage = Pick<
  AgentChatEventHistoryPage,
  "events" | "startOffset" | "hasMore" | "envelopeStartOffsets"
> & { endOffset: number; hasNewer: boolean };

/** The page answers the window or newer request it was sent for (a host before them omits `endOffset`). */
export function isChatHistoryWindowPage(page: AgentChatEventHistoryPage): page is AgentChatEventHistoryPage & ChatHistoryWindowPage {
  return typeof page.endOffset === "number" && Number.isFinite(page.endOffset) && page.savedCopy !== true;
}

/**
 * What a jump to an event outside the held rows leaves the pane with, from
 * the host's window around it (`aroundSequence`).
 *
 * - `join`: the window reaches the held rows, so it goes above them as an
 *   older page (`mergeOlderChatHistoryPageWithCap`, every row deduped), and
 *   the view stays on the live tail. A window that reached the transcript's
 *   end always joins: everything between it and the held rows is in it.
 * - `rejoin`: the view was already detached, and the window reaches the end
 *   of the transcript. It replaces the slice, and the live rows buffered
 *   meanwhile go below it (the live merge dedupes the rows both hold).
 * - `detach`: the window ends before the held rows. It replaces them, with a
 *   gap below it to the live tail; `newerCursor` pages across that gap.
 *
 * `heldOlderCursor` is where the held rows start in the transcript (the
 * pane's older-history cursor); null when unknown, which never joins.
 */
export function planChatHistoryWindowJump(args: {
  window: ChatHistoryWindowPage;
  held: AgentChatEventEnvelope[];
  heldOlderCursor: number | null | undefined;
  /** The held rows are a detached slice, not the live tail. */
  heldDetached: boolean;
  buffered?: readonly AgentChatEventEnvelope[];
  maxEvents: number;
  maxBytes: number;
}): {
  kind: "join" | "rejoin" | "detach";
  events: AgentChatEventEnvelope[];
  olderCursor: number;
  newerCursor: number | null;
  /** A join that went over the resident cap kept its oldest rows (see `mergeOlderChatHistoryPageWithCap`). */
  hitResidentCap: boolean;
} {
  const { window, held } = args;
  noteChatHistoryRowOffsets(window.events, window.envelopeStartOffsets);
  const windowOlderCursor = window.hasMore && window.startOffset > 0 ? window.startOffset : 0;
  const heldCursor = args.heldOlderCursor;
  const heldByteCursor = typeof heldCursor === "number" && heldCursor > 0 && savedCopyPartOf(heldCursor) == null
    ? heldCursor
    : null;
  const reachesHeld = !window.hasNewer || (heldByteCursor != null && window.endOffset >= heldByteCursor);
  if (!args.heldDetached && held.length > 0 && reachesHeld) {
    const { events, hitResidentCap, droppedNewerCursor } = mergeOlderChatHistoryPageWithCap({
      older: window.events,
      existing: held,
      maxEvents: args.maxEvents,
      maxBytes: args.maxBytes,
      dedupeAll: true,
    });
    // Never a newer position than the one held: a window that is not older
    // than the held rows (no sequences to find) only re-read them.
    const olderCursor = windowOlderCursor > 0 && heldByteCursor != null
      ? Math.min(windowOlderCursor, heldByteCursor)
      : windowOlderCursor;
    return {
      kind: "join",
      events,
      olderCursor,
      // A capped join dropped the newest rows: the view leaves the tail as an
      // older page at the cap does, and pages down to them from here.
      newerCursor: hitResidentCap ? (droppedNewerCursor ?? olderCursor) : null,
      hitResidentCap,
    };
  }
  if (!window.hasNewer) {
    const buffered = args.heldDetached ? (args.buffered ?? []) : held;
    const merged = buffered.length ? mergeAgentChatLiveEvents(window.events, buffered) : window.events;
    const events = trimChatEventHistory(merged, args.maxEvents, args.maxBytes);
    return {
      kind: "rejoin",
      events,
      olderCursor: events.length < merged.length ? (olderCursorForWindowHead(events) ?? windowOlderCursor) : windowOlderCursor,
      newerCursor: null,
      hitResidentCap: false,
    };
  }
  const events = trimChatEventHistoryFromStart(window.events, args.maxEvents, args.maxBytes);
  return {
    kind: "detach",
    events,
    olderCursor: windowOlderCursor,
    // A window over the caps keeps its oldest rows; newer paging starts at
    // the first row it dropped, not past them.
    newerCursor: events.length < window.events.length
      ? (newerHistoryCursorAfterTailTrim(window.events, events) ?? window.startOffset)
      : window.endOffset,
    hitResidentCap: false,
  };
}

/**
 * A newer page appended below a detached window (`afterOffset`). The live
 * merge places it, so a tool call sent twice across the seam folds as it does
 * live. While more is left, the window keeps its newest rows within the caps
 * and its older cursor moves to the oldest row it still holds. The page that
 * reaches the transcript's end rejoins the live tail: the live rows buffered
 * while the window was detached go below it, and the window is the live tail
 * again (`rejoined`).
 */
export function appendNewerChatHistoryPage(args: {
  page: ChatHistoryWindowPage;
  held: AgentChatEventEnvelope[];
  buffered?: readonly AgentChatEventEnvelope[];
  heldOlderCursor: number | null | undefined;
  maxEvents: number;
  maxBytes: number;
}): {
  events: AgentChatEventEnvelope[];
  rejoined: boolean;
  newerCursor: number | null;
  olderCursor: number | null;
  trimmedHead: boolean;
} {
  const { page } = args;
  noteChatHistoryRowOffsets(page.events, page.envelopeStartOffsets);
  const appended = mergeAgentChatLiveEvents(args.held, page.events);
  const rejoined = !page.hasNewer;
  const merged = rejoined && args.buffered?.length ? mergeAgentChatLiveEvents(appended, args.buffered) : appended;
  const events = trimChatEventHistory(merged, args.maxEvents, args.maxBytes);
  const trimmedHead = events.length < merged.length;
  return {
    events,
    rejoined,
    newerCursor: rejoined ? null : page.endOffset,
    olderCursor: trimmedHead ? olderCursorForWindowHead(events) : (args.heldOlderCursor ?? null),
    trimmedHead,
  };
}

/**
 * The rows of the live window `held` that its open state needs, in order: the
 * last turn status, the requests nobody answered yet (with the rows that
 * swept them), and the queued steers (with the queue rows that order or
 * restore them). A view that detaches from the tail starts its live buffer
 * with these rows, so the composer keeps the cards and the steer queue while
 * the reader is in old history. On rejoin they dedupe against the transcript.
 */
export function detachedLiveBufferSeed(
  held: readonly AgentChatEventEnvelope[],
  state: Pick<DerivedRuntimeState, "pendingInputs" | "pendingSteers">,
): AgentChatEventEnvelope[] {
  const pendingItemIds = new Set(state.pendingInputs.map((entry) => entry.itemId));
  const pendingTurnIds = new Set(state.pendingInputs.map((entry) => entry.request.turnId ?? null));
  const steerIds = new Set(state.pendingSteers.map((entry) => entry.steerId));
  let lastTurnStatusIndex = -1;
  let lastReorderIndex = -1;
  const recoveryIndexes: number[] = [];
  held.forEach(({ event }, index) => {
    if (event.type === "status" || event.type === "done") lastTurnStatusIndex = index;
    else if (event.type === "queue_reordered") lastReorderIndex = index;
    else if (event.type === "queue_recovery" && event.state === "restored") {
      const restored = event.restoredSteers ?? [];
      if (!restored.some((steer) => steerIds.has(steer.steerId))) return;
      recoveryIndexes.push(index);
      // A steer this row restores that later settled needs its settling rows.
      for (const steer of restored) steerIds.add(steer.steerId);
    }
  });
  if (!steerIds.size) lastReorderIndex = -1;
  const keep = new Set<number>(recoveryIndexes);
  if (lastTurnStatusIndex >= 0) keep.add(lastTurnStatusIndex);
  if (lastReorderIndex >= 0) keep.add(lastReorderIndex);
  held.forEach(({ event }, index) => {
    switch (event.type) {
      case "approval_request":
      case "structured_question":
      case "tool_result":
      case "command":
      case "file_change":
        if (pendingItemIds.has(event.itemId)) keep.add(index);
        break;
      case "done":
        // A done row can sweep a request: it stays so the card's state holds.
        if (pendingItemIds.size && (event.status !== "completed" || pendingTurnIds.has(event.turnId))) keep.add(index);
        break;
      case "user_message":
      case "system_notice":
      case "command_lifecycle":
        if (event.steerId && steerIds.has(event.steerId)) keep.add(index);
        break;
      default:
        break;
    }
  });
  return held.filter((_, index) => keep.has(index));
}

export function resolveSnapshotHistoryCursor(snapshot: {
  hasOlderHistory?: boolean | null;
  tailStartOffset?: number | null;
}): number {
  if (snapshot.hasOlderHistory === false) return 0;
  return typeof snapshot.tailStartOffset === "number" && snapshot.tailStartOffset > 0
    ? snapshot.tailStartOffset
    : 0;
}

export function advanceOlderHistoryCursor(
  beforeOffset: number,
  page: Pick<AgentChatEventHistoryPage, "startOffset" | "hasMore" | "savedCopy">,
): number | null {
  if (!page.hasMore) return 0;
  if (!Number.isFinite(page.startOffset) || page.startOffset <= 0) return null;
  // A byte cursor that the saved copy answered (the computer went to sleep)
  // comes back as a part cursor: that one move is forward, whatever the two
  // numbers are. A part cursor never pages the computer.
  const toSavedCopy = page.savedCopy === true && savedCopyPartOf(beforeOffset) == null;
  if (!toSavedCopy && page.startOffset >= beforeOffset) return null;
  return page.startOffset;
}

function isTurnBoundaryEvent(entry: AgentChatEventEnvelope): boolean {
  return entry.event.type === "user_message";
}

/**
 * Reads one "load earlier" batch, anchored on a turn boundary.
 *
 * A page that starts mid-turn is the reason "load earlier" often appears to do
 * nothing: pages are cut by BYTES, so one page of a long streamed reply can be
 * 200 superseded `text` delta rows that fold to a single rendered line. The
 * reader scrolls up, waits, and gets no new content.
 *
 * So keep pulling pages until the accumulated span reaches a `user_message` —
 * the start of a turn — and the newly-loaded region always contains at least one
 * whole turn and renders as real content.
 *
 * `fromSavedCopy`: a page came from an ADE Cloud chat's saved copy; merge the
 * batch with `dedupeAll`.
 */
export async function readOlderHistoryBatch(args: {
  sessionId: string;
  beforeOffset: number;
  readPage: (beforeOffset: number) => Promise<AgentChatEventHistoryPage>;
  isCurrent: () => boolean;
  /**
   * Upper bound on pages pulled per trigger, covering BOTH empty pages (a page
   * spanning one oversized JSONL line) and the turn-anchoring extension. Keeps a
   * pathological transcript — no user turn for thousands of events — from
   * turning one scroll into an unbounded read; the next scroll re-triggers.
   */
  maxPages?: number;
  /**
   * Stop extending once this many events are loaded even if no turn boundary
   * was reached. A single turn can legitimately span several pages; past this
   * point the reader has plenty of real content and the next scroll continues.
   */
  maxAnchorEvents?: number;
  /**
   * The rows on screen, read again after every page. A page of nothing but
   * rows already held (a position recovered after a head trim starts at the
   * newest window, see `olderHistoryCursorAfterTrim`) is read past without
   * counting against `maxPages`, up to `maxRereadPages`, so one trigger
   * reaches the rows that are missing instead of showing nothing for every
   * page in between.
   *
   * A row is held when its identity is in this list (from the oldest held row
   * on, past pinned approvals), when it is a send of a tool call the list
   * holds (the live merge keeps one row for two sends), or when it is at or
   * after the oldest held row by sequence and time; a tool call there only
   * when the list holds that call (a resend of a call whose first send sits
   * above the oldest held row carries the payload that row lacks). The identity check is
   * what catches a legacy file whose numbering restarted: its newer rows have
   * smaller numbers than the oldest held row. The key set is built once per
   * batch (again only if the held head moves), never per streamed event.
   *
   * A head trim during the walk (the list's oldest row changed) keeps the walk
   * while it has only read past held rows and the lowest of them is still
   * held (before it read past any: while the page in hand is all held), and
   * so is every tool call it read past (the trim can drop the row a call's
   * sends folded into). Every row newer than that one still is, and the rows
   * the trim dropped are now below the walk, where it reads them as older
   * rows. Otherwise, and after rows were collected, it ends the batch (null):
   * they would sit above a gap.
   */
  held?: () => readonly AgentChatEventEnvelope[] | undefined;
  /**
   * Upper bound on such re-read pages per trigger (a 32 MB window in 256 KB
   * pages). Once used up the batch ends with no rows and the cursor where the
   * walk stopped, so the next trigger walks on from there.
   */
  maxRereadPages?: number;
}): Promise<{
  events: AgentChatEventEnvelope[];
  nextCursor: number;
  fromSavedCopy: boolean;
  /**
   * Merge with `dedupeAll` (see {@link prependOlderChatHistoryPage}): a saved
   * copy's page, or a batch that read past held rows or carries one. Its rows
   * can repeat rows from anywhere on screen, not only at the seam.
   */
  dedupeAll: boolean;
} | null> {
  let currentOffset = args.beforeOffset;
  let fromSavedCopy = false;
  let nextCursor = args.beforeOffset;
  const maxPages = args.maxPages ?? 8;
  const maxAnchorEvents = args.maxAnchorEvents ?? 400;
  let heldList = args.held?.() ?? null;
  let heldBound = heldList ? olderPageBound(heldList) : null;
  // Built on first use from the bound on: an approval pinned ahead of it is
  // not part of the contiguous held rows, so a walk must not join it.
  let heldKeys: Set<string> | null = null;
  let heldToolCalls: Map<string, AgentChatEventEnvelope> | null = null;
  const isHeld = (entry: AgentChatEventEnvelope): boolean => {
    if (!heldList || !heldBound) return false;
    const atOrAfterBound = isAtOrAfterOlderPageBound(entry, heldBound);
    if (atOrAfterBound && entry.event.type !== "tool_call") return true;
    if (!heldKeys || !heldToolCalls) {
      const from = Math.max(0, heldList.indexOf(heldBound));
      heldKeys = new Set();
      for (let index = from; index < heldList.length; index += 1) heldKeys.add(chatEventDedupKey(heldList[index]!));
      heldToolCalls = toolCallsByLogicalKey(heldList, from);
    }
    if (heldKeys.has(chatEventDedupKey(entry))) return true;
    if (atOrAfterBound) {
      const key = logicalToolItemKey(entry);
      return key != null && heldToolCalls.has(key);
    }
    return isSendOfHeldToolCall(entry, heldToolCalls);
  };
  let rereadPagesLeft = heldBound ? (args.maxRereadPages ?? 128) : 0;
  let lowestReadPast: AgentChatEventEnvelope | null = null;
  // Tool calls read past as held: a trim can drop the row a call's sends
  // folded into, and the walk does not read them again.
  const readPastToolCalls: AgentChatEventEnvelope[] = [];
  let overlapsHeld = false;
  const collected: AgentChatEventEnvelope[][] = [];
  let collectedCount = 0;
  // The batch holds a resend at or after the oldest held row whose call the
  // held rows lack: its first send sits above, maybe in the next page. Read
  // on (within `maxPages`), so the merge gets both sends and folds them at the
  // first send's place; ended here, the merge drops the resend (it is past
  // the oldest held row) and the next batch shows the call without its payload.
  const awaitsFirstSend = (): boolean => {
    if (!heldBound) return false;
    const sentAbove = new Map<string, boolean>();
    for (const page of collected) {
      for (const entry of page) {
        if (entry.event.type !== "tool_call") continue;
        const key = logicalToolItemKey(entry);
        if (!key || sentAbove.get(key)) continue;
        if (!isAtOrAfterOlderPageBound(entry, heldBound)) sentAbove.set(key, true);
        else if (!isHeld(entry)) sentAbove.set(key, false);
      }
    }
    for (const above of sentAbove.values()) if (!above) return true;
    return false;
  };
  const batch = (cursor: number) => ({
    events: collected.flat(),
    nextCursor: cursor,
    fromSavedCopy,
    dedupeAll: fromSavedCopy || lowestReadPast != null || overlapsHeld,
  });
  for (let attempt = 0; attempt < maxPages; attempt += 1) {
    const page = await args.readPage(currentOffset);
    if (!args.isCurrent()) return null;
    if (page.unavailable === true) {
      throw new Error("Chat runtime is temporarily unavailable.");
    }
    if (page.sessionId !== args.sessionId) {
      throw new Error("Earlier-message page did not match this chat.");
    }
    if (page.sessionFound === false) {
      // Pages already pulled in this batch are real transcript content, and
      // `nextCursor: 0` latches "no older history" — dropping them here would
      // lose them until a reload.
      return batch(0);
    }
    if (page.savedCopy === true) fromSavedCopy = true;
    const advancedCursor = advanceOlderHistoryCursor(currentOffset, page);
    if (advancedCursor == null) {
      throw new Error("Earlier-message cursor did not advance.");
    }
    nextCursor = advancedCursor;

    const pageEvents = (page.events ?? []).filter((event) => event.sessionId === args.sessionId);
    if (args.held) {
      const latest = args.held() ?? null;
      if (latest !== heldList) {
        const latestBound = latest ? olderPageBound(latest) : null;
        // Only appended (the same oldest row): the key set stays, since
        // streamed rows are newer than any page before the cursor.
        heldList = latest;
        if (latestBound !== heldBound) {
          // A head trim (or a refresh) during the walk; see `held`. The walk
          // still joins the held rows when the lowest row it read past is
          // held, or, before it read past any, when this whole page is.
          if (collected.length) return null;
          heldBound = latestBound;
          heldKeys = null;
          heldToolCalls = null;
          const joins = (lowestReadPast
            ? isHeld(lowestReadPast)
            : pageEvents.length > 0 && pageEvents.every(isHeld))
            && readPastToolCalls.every(isHeld);
          if (!joins) return null;
        }
      }
    }

    if (
      heldBound
      && nextCursor > 0
      && !collected.length
      && pageEvents.length
      && pageEvents.every(isHeld)
    ) {
      // Rows already on screen; the merge would drop every one of them.
      lowestReadPast = pageEvents[0]!;
      for (const entry of pageEvents) if (entry.event.type === "tool_call") readPastToolCalls.push(entry);
      if (rereadPagesLeft <= 0) {
        // This trigger's share of the walk is used up: the next one walks on from here.
        return batch(nextCursor);
      }
      rereadPagesLeft -= 1;
      attempt -= 1;
      currentOffset = nextCursor;
      continue;
    }
    if (pageEvents.length) {
      if (heldBound && !overlapsHeld) overlapsHeld = pageEvents.some(isHeld);
      collected.unshift(pageEvents);
      collectedCount += pageEvents.length;
    }

    // Head of the transcript reached — nothing left to anchor to.
    if (nextCursor <= 0) break;
    if (!awaitsFirstSend()) {
      // Stop as soon as the loaded span starts on a turn boundary.
      if (collected.length && collected[0]!.some(isTurnBoundaryEvent)) break;
      if (collectedCount >= maxAnchorEvents) break;
    }
    currentOffset = nextCursor;
  }
  return batch(nextCursor);
}

/** The merged window still holds the snapshot's oldest row (past pinned approvals). */
function mergedHoldsSnapshotStart(
  snapshotEvents: AgentChatEventEnvelope[],
  mergedEvents: AgentChatEventEnvelope[],
): boolean {
  const start = olderPageBound(snapshotEvents);
  if (!start) return false;
  const reconciled = reconcileAgentChatSavedCopies(mergedEvents, [start]);
  if (reconciled.matchedIncoming.size) return true;
  return holdsRow(mergedEvents, start);
}

/** `events` hold `entry`: the same event, or the row a send of that tool call folded into. */
function holdsRow(events: readonly AgentChatEventEnvelope[], entry: AgentChatEventEnvelope): boolean {
  const key = chatEventDedupKey(entry);
  if (events.some((event) => chatEventDedupKey(event) === key)) return true;
  return entry.event.type === "tool_call" && isSendOfHeldToolCall(entry, toolCallsByLogicalKey(events));
}

/**
 * The older-history cursor after a history read merged `snapshotEvents` into
 * the held rows. Null when no position fits: the resident trim
 * (`trimmedHead`) dropped the row the chosen cursor sits above, so paging
 * from it would skip the rows in between (see {@link olderHistoryCursorAfterTrim}).
 */
export function resolveMergedSnapshotHistoryCursor(args: {
  snapshotCursor: number;
  currentCursor: number | null | undefined;
  snapshotEvents: AgentChatEventEnvelope[];
  existingEvents: AgentChatEventEnvelope[];
  mergedEvents: AgentChatEventEnvelope[];
  detached: boolean;
  /** The resident trim dropped rows from the merged window's head. */
  trimmedHead?: boolean;
}): number | null {
  // Only checked after a trim, so a refresh inside its budgets pays nothing.
  const fromSnapshot = (): number | null => (
    args.trimmedHead && !mergedHoldsSnapshotStart(args.snapshotEvents, args.mergedEvents)
      ? null
      : args.snapshotCursor
  );
  // A refresh that kept the resident history keeps its paging position too.
  // Resetting a partly paged-back view to the snapshot's own start pointed the
  // next "load earlier" at pages already on screen, and the page merge (which
  // only dedupes at the seam) prepended them again: every refresh during a long
  // live turn grew the transcript by another copy of its older rows.
  if (
    args.snapshotCursor <= 0
    || args.currentCursor == null
    || args.currentCursor < 0
    || args.detached
    || !args.snapshotEvents.length
    || !args.existingEvents.length
    || !args.mergedEvents.length
  ) {
    return fromSnapshot();
  }
  // The merge paired each saved row with its live row (`reconcileAgentChatSavedCopies`).
  const { held: existingEvents, incoming: snapshotEvents } = reconcileAgentChatSavedCopies(args.existingEvents, args.snapshotEvents);
  const snapshotKeys = new Set(snapshotEvents.map(chatEventDedupKey));
  const snapshotOverlaps = existingEvents.some((event) => snapshotKeys.has(chatEventDedupKey(event)));
  // The row the held cursor sits above: past the unanswered approvals a trim
  // keeps ahead of the window, which survive every trim and so prove nothing.
  const oldestExisting = olderPageBound(existingEvents);
  if (!oldestExisting) return fromSnapshot();
  const oldestExistingKey = chatEventDedupKey(oldestExisting);
  const keptOldestExisting = holdsRow(args.mergedEvents, oldestExisting);
  if (!snapshotOverlaps || !keptOldestExisting) return fromSnapshot();
  // From here the oldest held row is still held, so the held cursor fits.
  if ((savedCopyPartOf(args.currentCursor) == null) === (savedCopyPartOf(args.snapshotCursor) == null)) {
    if (args.currentCursor <= args.snapshotCursor) return args.currentCursor;
    // A host from before the window-start cursor names an approval it put
    // back ahead of the window as the window's start: an offset far above the
    // oldest row held, and paging from it skipped every row between. Keep the
    // held cursor when the snapshot starts with such a card, the oldest row
    // held is still the oldest row (past the cards), and it is at or before the
    // snapshot's own first row.
    if (snapshotEvents[0]!.event.type === "approval_request") {
      const mergedBound = olderPageBound(args.mergedEvents);
      const snapshotBound = olderPageBound(snapshotEvents);
      if (
        mergedBound
        && snapshotBound
        && holdsRow([mergedBound], oldestExisting)
        && !agentChatEventPrecedes(snapshotBound, oldestExisting)
      ) {
        return args.currentCursor;
      }
    }
    return fromSnapshot() ?? args.currentCursor;
  }
  // The two cursors are of different histories (an ADE Cloud computer woke or
  // slept with the chat open): keep the one whose history starts at the
  // oldest event on screen. The smaller number is not the older position.
  const mergedBound = olderPageBound(args.mergedEvents);
  return mergedBound && chatEventDedupKey(mergedBound) === oldestExistingKey ? args.currentCursor : fromSnapshot();
}

/**
 * What a history read leaves the pane with, once its rows were merged into
 * the held ones (`mergeAgentChatHistorySnapshot`): the window after the
 * resident trim, whether that trim dropped the head, the older-history cursor,
 * and whether the window is full (no backfill page may re-read it).
 *
 * The cursor: a resumed read is only the newest events, so the cursor the pane
 * holds is still right while the oldest row held is. After a head trim no
 * position is known (a delta does not hold the window start its reply
 * reports), and a scroll up re-reads in full. A snapshot read takes
 * {@link resolveMergedSnapshotHistoryCursor}. The transcript-tail fallback
 * (`snapshot: null`) knows no position: the held one still fits while the
 * oldest row on screen is the same; past a trimmed head it would page over a
 * gap, so then it is dropped.
 *
 * Full: a selected window this read trimmed is full, and so is one the
 * backfill already found full whose head this read kept (it only grew): a
 * backfill page there could only re-read rows on screen or hit the cap.
 */
export function settleChatHistoryRead(args: {
  existing: AgentChatEventEnvelope[];
  /** The read's rows merged into `existing`, before the resident trim. */
  untrimmed: AgentChatEventEnvelope[];
  maxEvents: number;
  maxBytes: number;
  /** The host answered with only the events after the pane's last read. */
  resumed: boolean;
  /** The snapshot read's own cursor and rows; null for the transcript-tail fallback. */
  snapshot: { cursor: number; events: AgentChatEventEnvelope[] } | null;
  currentCursor: number | null | undefined;
  detached: boolean;
  /** The window takes the selected-chat caps. */
  selected: boolean;
  /** The backfill had already found this window full. */
  windowFull: boolean;
}): {
  events: AgentChatEventEnvelope[];
  trimmedHead: boolean;
  historyCursor: number | null;
  windowFull: boolean;
} {
  const { existing } = args;
  const events = trimChatEventHistory(args.untrimmed, args.maxEvents, args.maxBytes);
  // The trim only removes rows: a shorter list dropped the head.
  const trimmedHead = events.length < args.untrimmed.length;
  // The oldest real rows, past the unanswered cards every trim keeps ahead
  // of them (a card kept at [0] says nothing about the rows after it).
  const existingBound = olderPageBound(existing);
  const eventsBound = olderPageBound(events);
  const keptHeldHead = !trimmedHead
    && existing.length > 0
    && events.length > 0
    && (existingBound && eventsBound
      ? holdsRow([eventsBound], existingBound)
      : chatEventDedupKey(events[0]!) === chatEventDedupKey(existing[0]!));
  const historyCursor = args.resumed && keptHeldHead
    ? (args.currentCursor ?? null)
    : args.resumed && trimmedHead
    ? null
    : args.snapshot
    ? resolveMergedSnapshotHistoryCursor({
      snapshotCursor: args.snapshot.cursor,
      currentCursor: args.currentCursor,
      snapshotEvents: args.snapshot.events,
      existingEvents: existing,
      mergedEvents: events,
      detached: args.detached,
      trimmedHead,
    })
    : keptHeldHead
      ? (args.currentCursor ?? null)
      : null;
  const windowFull = args.selected
    && (trimmedHead || (keptHeldHead && events.length >= existing.length && args.windowFull));
  return { events, trimmedHead, historyCursor, windowFull };
}

/**
 * A history read's rows merged into the held ones
 * ({@link mergeAgentChatHistorySnapshot}).
 *
 * A detached view shows older history (scrollback) and keeps its live rows in
 * a buffer; the read is its jump to the newest window, and ends the
 * detachment. The scrollback is not joined: it can hold unanswered cards
 * newer than its last row (every trim keeps them), and a window that starts
 * at one joined through it, leaving the rows between missing for good. The
 * newest window replaces it (paging brings it back). Every row that came in
 * while the read was out (not in `bufferedAtReadStart`, the buffer's
 * identities when the read began) is newer than what the host read: it goes
 * in as the live merge places it. Letting the buffer go lost it, a new card
 * included. Rows buffered earlier are in the window the host read.
 */
export function mergeChatHistoryRead(args: {
  read: AgentChatEventEnvelope[];
  existing: AgentChatEventEnvelope[];
  arrivalWatermark: ReadonlySet<string>;
  /** The host answered with only the events after the last read. */
  resumed: boolean;
  detached: boolean;
  /** The detached view's live rows. */
  buffered?: readonly AgentChatEventEnvelope[];
  bufferedAtReadStart?: ReadonlySet<string>;
}): AgentChatEventEnvelope[] {
  if (!args.detached) {
    return mergeAgentChatHistorySnapshot(args.read, args.existing, {
      arrivalWatermark: args.arrivalWatermark,
      resumed: args.resumed,
    });
  }
  const merged = mergeAgentChatHistorySnapshot(args.read, []);
  const atStart = args.bufferedAtReadStart;
  const arrived = (args.buffered ?? []).filter((entry) => !atStart?.has(chatEventDedupKey(entry)));
  return arrived.length ? mergeAgentChatLiveEvents(merged, arrived) : merged;
}

type ChatDisplayFilter = {
  display: AgentChatEventEnvelope[];
  /** Positions in the source list of the events left out, ascending. */
  droppedIndexes: readonly number[];
};

const chatDisplayFilterByEvents = new WeakMap<readonly AgentChatEventEnvelope[], { value: ChatDisplayFilter }>();

/** How many of the sorted `indexes` are below `index`. */
function countBelow(indexes: readonly number[], index: number): number {
  let low = 0;
  let high = indexes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (indexes[middle]! < index) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** A dotted `subagent.*` event; the transcript shows its plain twin. */
function isSubagentTwin(envelope: AgentChatEventEnvelope): boolean {
  return envelope.event.type.startsWith("subagent.");
}

/**
 * An event that can settle or hide a steer notice. Any user message counts: a
 * host older than the steer-stamped delivery writes the delivered message with
 * no steer id, and that row is what settles its "Delivering…" notice.
 */
function touchesSteerState(envelope: AgentChatEventEnvelope): boolean {
  const event = envelope.event;
  return event.type === "user_message" || (event.type === "system_notice" && Boolean(event.steerId));
}

/**
 * Steer ids whose "Delivering your queued message…" notice an older host's
 * delivery answered. A current host writes the delivered message on the
 * steer's id, and the rows drop that notice (`dropDeliveredSteerNotices`). An
 * older one wrote it with no steer id, as the next user message after the
 * notice that opened its own turn (no steer id, or Muse's turn id); a turn
 * end or another message first means that delivery failed, and the notice
 * stays. iOS does both in `workDeliveredQueueNoticeIds`.
 */
function idlessDeliveredNoticeSteerIds(events: readonly AgentChatEventEnvelope[]): Set<string> {
  const delivered = new Set<string>();
  let echoFor: string | null = null;
  for (const { event } of events) {
    if (isSteerDeliveringNotice(event)) {
      echoFor = event.steerId.trim();
    } else if (event.type === "user_message") {
      if (event.steerId && event.deliveryState === "queued") continue;
      if (echoFor && !isQueuedSteer(event)) delivered.add(echoFor);
      echoFor = null;
    } else if (event.type === "done" || event.type === "error") {
      echoFor = null;
    }
  }
  return delivered;
}

function filterChatDisplayEvents(events: AgentChatEventEnvelope[]): ChatDisplayFilter {
  let settledSteerIds: Set<string> | null = null;
  let hasSteerSystemNotice = false;
  let firstHiddenIndex = -1;
  for (let index = 0; index < events.length; index += 1) {
    const envelope = events[index]!;
    const event = envelope.event;
    if (event.type === "user_message" && event.steerId && event.deliveryState !== "queued") {
      if (!settledSteerIds) settledSteerIds = new Set<string>();
      settledSteerIds.add(event.steerId);
    } else if (event.type === "system_notice" && event.steerId) {
      hasSteerSystemNotice = true;
      if (steerNoticeResolvesSteer(event.message)) {
        if (!settledSteerIds) settledSteerIds = new Set<string>();
        settledSteerIds.add(event.steerId);
      }
    } else if (firstHiddenIndex < 0 && isSubagentTwin(envelope)) {
      firstHiddenIndex = index;
    }
  }
  if (!hasSteerSystemNotice && firstHiddenIndex < 0) {
    return { display: events, droppedIndexes: [] };
  }
  const deliveredSteerIds = hasSteerSystemNotice ? idlessDeliveredNoticeSteerIds(events) : null;
  const droppedIndexes: number[] = [];
  let display: AgentChatEventEnvelope[] | null = null;
  for (let index = 0; index < events.length; index += 1) {
    const envelope = events[index]!;
    const event = envelope.event;
    const hidden = isSubagentTwin(envelope)
      || (
        hasSteerSystemNotice
        && event.type === "system_notice"
        && Boolean(event.steerId)
        && (
          // Historical immediate sends were first persisted as queued and then
          // resolved under the same steer id. Once resolved, hide the obsolete
          // queue notice so the transcript cannot contradict the delivered bubble.
          (settledSteerIds?.has(event.steerId!) && /^Message queued\b/i.test(event.message))
          || (deliveredSteerIds?.has(event.steerId!) && isSteerDeliveringNotice(event))
        )
      );
    if (hidden) {
      if (!display) display = events.slice(0, index);
      droppedIndexes.push(index);
    } else if (display) {
      display.push(envelope);
    }
  }
  return display ? { display, droppedIndexes } : { display: events, droppedIndexes };
}

/**
 * The events a transcript shows: everything except the dotted `subagent.*`
 * twins and queue notices a later delivery made obsolete.
 *
 * A list the live merge appended to extends the previous answer instead of
 * filtering the whole transcript again, and the view keeps that relation, so
 * what is folded from it carries forward as well. When nothing new is shown
 * (a batch of `subagent.*` twins) the previous list itself comes back and the
 * transcript does not render. A steer event or any user message (an older
 * host writes a delivered message with no steer id) can hide an older notice,
 * so it takes the full filter.
 */
export function chatDisplayEvents(events: AgentChatEventEnvelope[]): AgentChatEventEnvelope[] {
  return foldedOverAppends(
    chatDisplayFilterByEvents,
    events,
    (before, append) => {
      const shown: AgentChatEventEnvelope[] = [];
      const dropped: number[] = [];
      for (let index = append.appendedFrom; index < events.length; index += 1) {
        const envelope = events[index]!;
        if (touchesSteerState(envelope)) return null;
        if (isSubagentTwin(envelope)) dropped.push(index);
        else shown.push(envelope);
      }
      const droppedIndexes = dropped.length ? [...before.droppedIndexes, ...dropped] : before.droppedIndexes;
      if (!droppedIndexes.length) return { value: { display: events, droppedIndexes } };
      if (!shown.length && !append.replacedIndexes.length) return { value: { display: before.display, droppedIndexes } };
      const display = before.display.slice();
      const replacedIndexes = append.replacedIndexes.map((index) => index - countBelow(before.droppedIndexes, index));
      append.replacedIndexes.forEach((index, at) => {
        display[replacedIndexes[at]!] = events[index]!;
      });
      for (const envelope of shown) display.push(envelope);
      recordAgentChatLiveAppend(display, {
        base: before.display,
        appendedFrom: before.display.length,
        replacedIndexes,
      });
      return { value: { display, droppedIndexes } };
    },
    () => filterChatDisplayEvents(events),
  ).display;
}
