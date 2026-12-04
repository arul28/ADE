import type { AgentChatEvent, AgentChatEventEnvelope, AgentChatUserMessageDeliveryState } from "./types";

const MATERIAL_WORKER_EVENT_TYPES = new Set<AgentChatEvent["type"]>([
  "text",
  "reasoning",
  "tool_call",
  "tool_result",
  "command",
  "file_change",
]);

function compactText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function readSummaryCandidate(event: AgentChatEvent): string | null {
  switch (event.type) {
    case "text":
    case "reasoning":
      return typeof event.text === "string" ? event.text : null;
    case "error":
      return typeof event.message === "string" ? event.message : null;
    case "status":
      return typeof event.message === "string" ? event.message : null;
    default:
      return null;
  }
}

function parseTranscriptLineEnvelope(
  trimmed: string,
  sessionIdFilter?: string,
): AgentChatEventEnvelope | null {
  try {
    const parsed = JSON.parse(trimmed) as Partial<AgentChatEventEnvelope>;
    const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
    if (!sessionId || (sessionIdFilter !== undefined && sessionId !== sessionIdFilter)) return null;
    const event = parsed.event;
    if (!event || typeof event !== "object") return null;
    const timestamp = typeof parsed.timestamp === "string" && parsed.timestamp.trim().length > 0
      ? parsed.timestamp
      : new Date().toISOString();
    return {
      sessionId,
      timestamp,
      event: event as AgentChatEvent,
      ...(typeof parsed.sequence === "number" && Number.isFinite(parsed.sequence)
        ? { sequence: parsed.sequence }
        : {}),
      provenance:
        parsed.provenance && typeof parsed.provenance === "object" && !Array.isArray(parsed.provenance)
          ? parsed.provenance as AgentChatEventEnvelope["provenance"]
          : undefined,
    };
  } catch {
    // Ignore malformed transcript lines.
    return null;
  }
}

export function parseAgentChatTranscript(raw: string): AgentChatEventEnvelope[] {
  const events: AgentChatEventEnvelope[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.length) continue;
    const envelope = parseTranscriptLineEnvelope(trimmed);
    if (envelope) events.push(envelope);
  }
  return events;
}

/**
 * Single-pass JSONL parser that captures each parsed envelope AND its UTF-8
 * byte start offset in the source string without splitting or calling
 * `JSON.parse` twice per row.
 */
export function parseAgentChatTranscriptWithOffsets(
  raw: string,
  startOffset: number,
  sessionIdFilter?: string,
): { envelopes: AgentChatEventEnvelope[]; envelopeStartOffsets: number[] } {
  const envelopes: AgentChatEventEnvelope[] = [];
  const envelopeStartOffsets: number[] = [];
  let lineStart = 0;
  let rawByteOffset = 0;
  const len = raw.length;
  while (lineStart < len) {
    const nl = raw.indexOf("\n", lineStart);
    const lineEndWithNl = nl >= 0 ? nl + 1 : len;
    const rawLine = raw.slice(lineStart, lineEndWithNl);
    const trimmed = rawLine.trim();
    if (trimmed.length > 0) {
      const envelope = parseTranscriptLineEnvelope(trimmed, sessionIdFilter);
      if (envelope) {
        envelopes.push(envelope);
        envelopeStartOffsets.push(startOffset + rawByteOffset);
      }
    }
    rawByteOffset += Buffer.byteLength(rawLine, "utf8");
    lineStart = lineEndWithNl;
  }
  return { envelopes, envelopeStartOffsets };
}

/**
 * Single-pass JSONL parser over a UTF-8 `Buffer` slice: finds `0x0a`
 * boundaries directly in the buffer, decodes each line once, and runs
 * `JSON.parse` once while recording exact byte start offsets.
 */
export function parseAgentChatTranscriptBufferWithOffsets(
  slice: Buffer,
  sliceStart: number,
  sessionIdFilter?: string,
): { envelopes: AgentChatEventEnvelope[]; envelopeStartOffsets: number[] } {
  const envelopes: AgentChatEventEnvelope[] = [];
  const envelopeStartOffsets: number[] = [];
  let lineStart = 0;
  const len = slice.length;
  while (lineStart < len) {
    const newline = slice.indexOf(0x0a, lineStart);
    const lineEnd = newline >= 0 ? newline : len;
    const rawLine = slice.subarray(lineStart, lineEnd).toString("utf8").trim();
    if (rawLine.length > 0) {
      const envelope = parseTranscriptLineEnvelope(rawLine, sessionIdFilter);
      if (envelope) {
        envelopes.push(envelope);
        envelopeStartOffsets.push(sliceStart + lineStart);
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return { envelopes, envelopeStartOffsets };
}

export function hasMaterialWorkerChatEvent(events: AgentChatEventEnvelope[]): boolean {
  return events.some((entry) => MATERIAL_WORKER_EVENT_TYPES.has(entry.event.type));
}

export function hasWorkerChatLifecycleEvent(events: AgentChatEventEnvelope[]): boolean {
  return events.some((entry) => entry.event.type !== "user_message");
}

export function deriveAgentChatTranscriptSummary(
  events: AgentChatEventEnvelope[],
  maxChars = 280,
): string | null {
  const candidates = events
    .map((entry) => readSummaryCandidate(entry.event))
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
  if (!candidates.length) return null;
  return compactText(candidates[candidates.length - 1]!, maxChars);
}

/**
 * True when a steer row is final. Only `queued` and `accepted` can still move:
 * a Cursor or OpenCode turn can refuse an inline steer it was offered, and the
 * same steerId comes back as `queued`. A row with no state is a plain message.
 *
 * iOS keeps a copy in `WorkErrorAndMessageHelpers.swift`.
 */
export function isSettledSteerDeliveryState(
  state: AgentChatUserMessageDeliveryState | undefined,
): boolean {
  switch (state) {
    case "queued":
    case "accepted":
      return false;
    case "inline":
    case "delivered":
    case "processed":
    case "unprocessed":
    case "failed":
    case undefined:
      return true;
    default: {
      const _exhaustive: never = state;
      void _exhaustive;
      return true;
    }
  }
}

/**
 * True when a steer settled without the model ever reading it: `failed` went
 * nowhere, and Codex's `unprocessed` ended its turn unread.
 */
export function isDroppedSteerDeliveryState(
  state: AgentChatUserMessageDeliveryState | undefined,
): boolean {
  switch (state) {
    case "failed":
    case "unprocessed":
      return true;
    case "queued":
    case "accepted":
    case "inline":
    case "delivered":
    case "processed":
    case undefined:
      return false;
    default: {
      const _exhaustive: never = state;
      void _exhaustive;
      return false;
    }
  }
}

/**
 * True when a steer row never started a turn of its own: the live turn took
 * it in (`accepted`, then `inline` / `processed`, or Codex's `unprocessed`
 * when the turn ended first), or it went nowhere (`failed`). A `delivered`
 * steer ran as its own turn, and a `queued` one is still staging.
 */
function steerStayedInLiveTurn(
  state: AgentChatUserMessageDeliveryState | undefined,
): boolean {
  switch (state) {
    case "accepted":
    case "inline":
    case "processed":
    case "unprocessed":
    case "failed":
      return true;
    case "queued":
    case "delivered":
    case undefined:
      return false;
    default: {
      const _exhaustive: never = state;
      void _exhaustive;
      return false;
    }
  }
}

/**
 * `system_notice.status` of "Getting <agent> ready": the turn waits for ADE to
 * download the agent on this machine. The working line says that while it is
 * the newest thing the turn did (`deriveAgentSetupWait` in the renderer).
 */
export const AGENT_DOWNLOAD_NOTICE_STATUS = "agent_download";

/**
 * Whether a sent user message starts a new turn for tool activity: the line
 * that says what a live turn is running, and the turn's tool list. A message
 * that carries the open turn's id ran inside it: Codex writes a `!` shell
 * command sent mid-turn that way, as a plain message or a `delivered` steer.
 * Otherwise a plain message starts a turn, and a steer does only when it ran
 * as its own turn. A steer the live turn took in (or one that went nowhere)
 * lands mid-turn, and cutting the activity there hid every tool the turn ran
 * before it. Desktop's transcript groups by this.
 *
 * @param openTurnId the turn id of the newest work since the last boundary.
 */
export function userMessageStartsTurn(
  message: { steerId?: string; deliveryState?: AgentChatUserMessageDeliveryState; turnId?: string },
  openTurnId: string | null,
): boolean {
  if (openTurnId && message.turnId === openTurnId) return false;
  if (!message.steerId) return true;
  return !steerStayedInLiveTurn(message.deliveryState);
}

/**
 * Whether the user message at `index` opened a turn of its own. A plain send
 * does. A steer does only when it was delivered as its own turn (`delivered`,
 * or a durable `messageId` as Claude's and Copilot's delivered turns carry)
 * and one of these holds: it has no turn id (Codex writes the person's message
 * before its turn has one); it waited in a queue first (an earlier `queued`
 * row on its steer id; Codex's own queue writes it after its turn started);
 * or nothing earlier carries its turn id. A steer row inside a turn opened
 * earlier rode in that turn: a mid-turn command (Codex's `!` shell, which a
 * CTO chat also gives a `messageId`) or one the live turn took in. One still
 * queued never does.
 */
export function userMessageOpensOwnTurn(
  envelopes: readonly AgentChatEventEnvelope[],
  index: number,
): boolean {
  const event = envelopes[index]?.event;
  if (event?.type !== "user_message") return false;
  const steerId = event.steerId?.trim();
  if (!steerId) return true;
  if (event.deliveryState !== "delivered" && !event.messageId?.trim()) return false;
  const turnId = event.turnId?.trim();
  if (!turnId) return true;
  let turnSeenEarlier = false;
  for (let earlier = 0; earlier < index; earlier += 1) {
    const other = envelopes[earlier]!.event;
    if (other.type === "user_message" && other.steerId?.trim() === steerId && other.deliveryState === "queued") return true;
    const otherTurnId = (other as { turnId?: unknown }).turnId;
    if (typeof otherTurnId === "string" && otherTurnId.trim() === turnId) turnSeenEarlier = true;
  }
  return !turnSeenEarlier;
}

/**
 * True when a steer settled on a row the model read: settled, and not
 * dropped. An `accepted` row alone never counts — the live turn may still
 * refuse it.
 */
export function steerReachedModel(
  state: AgentChatUserMessageDeliveryState | undefined,
): boolean {
  return isSettledSteerDeliveryState(state) && !isDroppedSteerDeliveryState(state);
}

export type UserMessageChatEvent = Extract<AgentChatEvent, { type: "user_message" }>;

/**
 * What to emit at a steer's place: the canonical row's event, stamped with
 * the time of the row it is emitted at.
 */
type CanonicalSteerRow = { event: UserMessageChatEvent; timestamp: string };

type SteerDeliveringNotice = Extract<AgentChatEvent, { type: "system_notice" }> & { steerId: string };

/**
 * "Delivering your queued message...": a staged message, named by its steer
 * id, left DAEX's queue for the provider. The one test every reader uses.
 * The notice carries no marker of its own (and saved transcripts have none),
 * so it is told apart by its word. Takes any chat event, the renderer's row
 * events too.
 */
export function isSteerDeliveringNotice(
  event: { type: string; steerId?: string; message?: unknown } | null | undefined,
): event is SteerDeliveringNotice {
  if (event?.type !== "system_notice") return false;
  return Boolean(event.steerId?.trim()) && typeof event.message === "string" && /\bdelivering\b/i.test(event.message);
}

/**
 * One steer is one message, but the host writes its row once per lifecycle
 * state on the same steerId (`queued` then `delivered`, `accepted` then
 * `inline`, Codex's `accepted` then `processed`). This picks the one row that
 * stands for each steer:
 *
 * - Content (turnId, messageId, text, state) comes from the last settled row,
 *   else the latest row: that is where the message actually landed.
 * - Position is the first row on that row's turn, so an in-turn steer keeps
 *   the place it was shown at. `queued` rows are skipped once the steer left
 *   the queue — staging is not where the model saw it. A steer the live turn
 *   refused and then sent as its own turn sits at that turn, not where it was
 *   first offered.
 * - The timestamp is the placement row's own, so entry times stay in order
 *   and a `--since` read does not return the same steer twice.
 *
 * Returns, for every steer row index, what to emit at that index, or `null`
 * when the row folds into its steer's canonical row. Rows without a steerId
 * (and, with `sessionId`, rows of other sessions) are not in the map.
 */
export function canonicalSteerRows(
  envelopes: readonly AgentChatEventEnvelope[],
  options?: { sessionId?: string },
): Map<number, CanonicalSteerRow | null> {
  const rowsBySteerId = new Map<string, Array<{ index: number; event: UserMessageChatEvent }>>();
  /** Where each steer was last announced as on its way ("Delivering your queued message..."). */
  const deliveringAtBySteerId = new Map<string, number>();
  for (let index = 0; index < envelopes.length; index += 1) {
    const envelope = envelopes[index]!;
    const event = envelope.event;
    if (options?.sessionId != null && envelope.sessionId !== options.sessionId) continue;
    if (isSteerDeliveringNotice(event)) {
      deliveringAtBySteerId.set(event.steerId.trim(), index);
      continue;
    }
    if (event?.type !== "user_message") continue;
    const steerId = event.steerId?.trim();
    if (!steerId) continue;
    const rows = rowsBySteerId.get(steerId);
    if (rows) rows.push({ index, event });
    else rowsBySteerId.set(steerId, [{ index, event }]);
  }
  const plan = new Map<number, CanonicalSteerRow | null>();
  for (const [steerId, rows] of rowsBySteerId) {
    let canonical = rows[rows.length - 1]!;
    for (let k = rows.length - 1; k >= 0; k -= 1) {
      if (isSettledSteerDeliveryState(rows[k]!.event.deliveryState)) {
        canonical = rows[k]!;
        break;
      }
    }
    const stillQueued = canonical.event.deliveryState === "queued";
    // Left the queue as a turn of its own after its last queued row: that
    // turn writes the message as a plain row (Codex, Droid, Copilot, ...), so
    // the staged row would be the same message twice.
    if (stillQueued && (deliveringAtBySteerId.get(steerId) ?? -1) > rows[rows.length - 1]!.index) {
      for (const row of rows) plan.set(row.index, null);
      continue;
    }
    const turnId = canonical.event.turnId?.trim() ?? "";
    const position = rows.find((row) => {
      if (!stillQueued && row.event.deliveryState === "queued") return false;
      return (row.event.turnId?.trim() ?? "") === turnId;
    }) ?? canonical;
    for (const row of rows) {
      plan.set(
        row.index,
        row === position ? { event: canonical.event, timestamp: envelopes[row.index]!.timestamp } : null,
      );
    }
  }
  return plan;
}
