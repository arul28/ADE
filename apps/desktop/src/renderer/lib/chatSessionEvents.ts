import type { AgentChatEventEnvelope, AgentChatSession, AgentChatSessionSummary } from "../../shared/types";
import { isClaudePluginUiOnlyMetaEvent } from "../../shared/claudePluginUi";
import { isCopilotShellAuthOnlyMetaEvent } from "../../shared/copilotShellAuth";
import { isThreadCommentsOnlyMetaEvent } from "../../shared/threadComments";
import { isPrWatchChangedOnlyMetaEvent } from "../../shared/prWatch";
import { isSessionModelOnlyMetaEvent } from "../../shared/sessionMetaEvents";
import { invalidateAgentChatSessionListCache } from "./agentChatSessionListCache";
import { invalidateSessionListCache } from "./sessionListCache";

const WORK_CHAT_SESSION_CREATED_EVENT = "ade:work:chat-session-created";

export type WorkChatSessionCreatedDetail = {
  projectRoot: string;
  session: AgentChatSession;
};

export function announceWorkChatSessionCreated(
  projectRoot: string,
  session: AgentChatSession,
): void {
  invalidateSessionListCache({ projectRoot });
  invalidateAgentChatSessionListCache({ projectRoot, laneId: session.laneId });
  window.dispatchEvent(new CustomEvent<WorkChatSessionCreatedDetail>(WORK_CHAT_SESSION_CREATED_EVENT, {
    detail: { projectRoot, session },
  }));
}

export function subscribeWorkChatSessionCreated(
  listener: (detail: WorkChatSessionCreatedDetail) => void,
): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<WorkChatSessionCreatedDetail>).detail;
    if (detail?.projectRoot && detail.session?.id && detail.session.laneId) listener(detail);
  };
  window.addEventListener(WORK_CHAT_SESSION_CREATED_EVENT, handler);
  return () => window.removeEventListener(WORK_CHAT_SESSION_CREATED_EVENT, handler);
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isLocalTouchMap(
  value: ReadonlyMap<string, string> | Record<string, string | null | undefined>,
): value is ReadonlyMap<string, string> {
  return value instanceof Map;
}

function readLocalTouchAt(
  localTouchBySession:
    | ReadonlyMap<string, string>
    | Record<string, string | null | undefined>
    | undefined,
  sessionId: string,
): string | null {
  if (!localTouchBySession) return null;
  if (isLocalTouchMap(localTouchBySession)) {
    return localTouchBySession.get(sessionId) ?? null;
  }
  return localTouchBySession[sessionId] ?? null;
}

export function getEffectiveChatSessionRecencyMs(
  session: Pick<AgentChatSessionSummary, "sessionId" | "lastActivityAt" | "startedAt">,
  localTouchAt?: string | null,
): number {
  return Math.max(
    parseTimestampMs(localTouchAt),
    parseTimestampMs(session.lastActivityAt),
    parseTimestampMs(session.startedAt),
  );
}

export function compareChatSessionsByEffectiveRecency(
  left: Pick<AgentChatSessionSummary, "sessionId" | "lastActivityAt" | "startedAt">,
  right: Pick<AgentChatSessionSummary, "sessionId" | "lastActivityAt" | "startedAt">,
  localTouchBySession?:
    | ReadonlyMap<string, string>
    | Record<string, string | null | undefined>,
): number {
  const recencyDelta = getEffectiveChatSessionRecencyMs(right, readLocalTouchAt(localTouchBySession, right.sessionId))
    - getEffectiveChatSessionRecencyMs(left, readLocalTouchAt(localTouchBySession, left.sessionId));
  if (recencyDelta !== 0) return recencyDelta;

  const activityDelta = parseTimestampMs(right.lastActivityAt) - parseTimestampMs(left.lastActivityAt);
  if (activityDelta !== 0) return activityDelta;

  const startedDelta = parseTimestampMs(right.startedAt) - parseTimestampMs(left.startedAt);
  if (startedDelta !== 0) return startedDelta;

  return left.sessionId.localeCompare(right.sessionId);
}

export function getChatSessionLocalTouchTimestampForEvent(
  envelope: AgentChatEventEnvelope,
): string | null {
  switch (envelope.event.type) {
    case "session_meta_updated":
      // A comment edit, or what a mod draws, is not chat activity: it must
      // not move the chat up the list or refetch it. Nor is a PR watch change
      // or a model change (an agent or a fallback can make one in many chats),
      // which still refetch (`shouldRefreshSessionListForChatEvent`).
      return isThreadCommentsOnlyMetaEvent(envelope.event)
        || isClaudePluginUiOnlyMetaEvent(envelope.event)
        || isCopilotShellAuthOnlyMetaEvent(envelope.event)
        || isPrWatchChangedOnlyMetaEvent(envelope.event)
        || isSessionModelOnlyMetaEvent(envelope.event)
        ? null
        : envelope.timestamp;
    case "approval_request":
    case "pending_input_resolved":
    case "done":
    case "error":
    case "user_message":
      return envelope.timestamp;
    case "scheduled_work_update":
      return envelope.event.kind === "background_task" ? null : envelope.timestamp;
    case "status":
      return (
        envelope.event.turnStatus === "started"
        || envelope.event.turnStatus === "failed"
        || envelope.event.turnStatus === "interrupted"
      )
        ? envelope.timestamp
        : null;
    default:
      return null;
  }
}

export function shouldRefreshSessionListForChatEvent(envelope: AgentChatEventEnvelope): boolean {
  return isPrWatchChangedOnlyMetaEvent(envelope.event)
    || isBackgroundTaskEdgeEvent(envelope.event)
    || isSessionModelOnlyMetaEvent(envelope.event)
    || getChatSessionLocalTouchTimestampForEvent(envelope) != null;
}

/**
 * A background task started or ended: the chat's background count changed
 * (the Stop menu's "Turn + background (N jobs)", the Work row's "Background
 * work"), so its summary is read again. Not chat activity: the chat does not
 * move up the list.
 */
function isBackgroundTaskEdgeEvent(event: AgentChatEventEnvelope["event"]): boolean {
  if (event.type === "subagent_started") return event.background === true || event.taskType === "background";
  if (event.type === "subagent_result") return event.taskType === "background";
  return false;
}

/**
 * Whether `envelope` (a text event already in `queued`) is the first text of
 * its chat's turn: no text since the turn's user message or start. The pane
 * that shows a new chat mounts after the send, so it reads the events it
 * holds instead of tracking the turn itself. `stores` are the chat's held
 * events, oldest store first (the resident window, then a detached view's
 * live events). A copy of `envelope` itself (same sequence, or a folded row
 * that covers it) is not earlier text. A chat with no known events counts as
 * a first text.
 */
export function isFirstTextOfTurn(
  envelope: AgentChatEventEnvelope,
  queued: readonly AgentChatEventEnvelope[],
  ...stores: ReadonlyArray<readonly AgentChatEventEnvelope[] | undefined>
): boolean {
  const sequence = envelope.sequence;
  const isSelf = (candidate: AgentChatEventEnvelope): boolean => candidate === envelope
    || (sequence != null
      && candidate.sequence != null
      && (candidate.sequenceStart ?? candidate.sequence) <= sequence
      && sequence <= candidate.sequence);
  const verdict = (candidate: AgentChatEventEnvelope): boolean | null => {
    if (candidate.sessionId !== envelope.sessionId || isSelf(candidate)) return null;
    const event = candidate.event;
    if (event.type === "text") return false;
    if (event.type === "user_message" || (event.type === "status" && event.turnStatus === "started")) return true;
    return null;
  };
  for (const events of [...stores, queued].reverse()) {
    for (let index = (events?.length ?? 0) - 1; index >= 0; index -= 1) {
      const found = verdict(events![index]!);
      if (found !== null) return found;
    }
  }
  return true;
}
