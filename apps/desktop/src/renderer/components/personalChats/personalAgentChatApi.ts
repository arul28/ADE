import type {
  AgentChatEventEnvelope,
  AgentChatRespondToInputArgs,
  AgentChatSessionSummary,
  PersonalChatAction,
  PersonalChatCallArgs,
  PersonalChatCallResponse,
  PersonalChatStreamEventsArgs,
  PersonalChatStreamEventsResult,
} from "../../../shared/types";
import type { MachineBoundAgentChatApi } from "../chat/agentChatApi";
import { CONSERVATIVE_ATTACHMENT_STAGING_MODE } from "../chat/chatAttachmentStaging";
import { boundChatRefusal, boundChatRefusals, sessionFromSummary, type PartialAgentChatApi } from "../chat/boundAgentChatApi";

/**
 * `window.ade.agentChat`, re-pointed at the machine's personal-chat scope.
 *
 * This is the one place a chat pane's calls are translated for a chat with no
 * project. Every method maps to a `personalChats.*` action and ignores the
 * project pin a pane passes, because a personal chat lives on the window's
 * machine, not on a project. Methods personal chats have no backend action for
 * (fork, rewind, compact, goals, handoff, import, Codex goal/voice, lane
 * naming, mention search, file search, prompt stashes) are absent, and the
 * pane hides what would call them. Nothing here falls back to the project API.
 */

export type PersonalChatsBridge = {
  call(request: PersonalChatCallArgs): Promise<PersonalChatCallResponse>;
  streamEvents(request?: PersonalChatStreamEventsArgs): Promise<PersonalChatStreamEventsResult>;
};

const EVENT_POLL_MS = 700;

const ASSISTANT_CLAIM = { personalProfile: "assistant" } as const;

/** A `personalChats.call` answer's payload, whether or not the host wrapped it in `{ result }`. */
export function personalCallResult<T>(response: PersonalChatCallResponse | T): T {
  if (response && typeof response === "object" && "result" in response) {
    return (response as PersonalChatCallResponse).result as T;
  }
  return response as T;
}

/** A chat event envelope out of one buffered runtime event, whatever it is wrapped in. */
export function personalEnvelopeFromPayload(payload: Record<string, unknown>): AgentChatEventEnvelope | null {
  const candidates = [payload.envelope, payload.chatEvent, payload.event, payload];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const record = candidate as Record<string, unknown>;
    if (
      typeof record.sessionId === "string"
      && typeof record.timestamp === "string"
      && record.event
      && typeof record.event === "object"
    ) {
      return record as unknown as AgentChatEventEnvelope;
    }
  }
  return null;
}

/**
 * The buffered event drain a bound chat adapter reads its live events from
 * (a machine's personal chats, a scout's chat): one reader for every
 * subscriber, started by the first and stopped by the last, reading the
 * runtime's event buffer by cursor. It never reads while the window is
 * hidden; becoming visible reads again at once from where it stopped, so
 * nothing is missed. Each event's `payload` is the chat envelope itself (or
 * wraps it: `personalEnvelopeFromPayload`).
 */
export function createChatEventDrain(
  streamEvents: (cursor: number) => Promise<PersonalChatStreamEventsResult>,
): { subscribe: (listener: (event: AgentChatEventEnvelope) => void) => () => void } {
  const listeners = new Set<(event: AgentChatEventEnvelope) => void>();
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  const onVisibility = () => {
    if (!hidden() && listeners.size && timer == null && !polling) void poll();
  };
  const poll = async () => {
    timer = null;
    if (!listeners.size || polling || hidden()) return;
    polling = true;
    try {
      const result = await streamEvents(cursor);
      cursor = result.nextCursor ?? cursor;
      for (const entry of result.events ?? []) {
        const envelope = personalEnvelopeFromPayload((entry.payload ?? {}) as Record<string, unknown>);
        if (!envelope) continue;
        for (const listener of [...listeners]) {
          try { listener(envelope); } catch { /* a listener's failure is its own */ }
        }
      }
    } catch {
      // Transient: the next tick retries. The pane's own recovery re-reads history.
    } finally {
      polling = false;
      if (listeners.size && !hidden()) timer = setTimeout(() => void poll(), EVENT_POLL_MS);
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
        if (timer == null && !polling) void poll();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
        if (timer != null) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },
  };
}

/** The personal adapter's shape (kept for its callers). */
export type PersonalAgentChatApi = PartialAgentChatApi;

export function createPersonalAgentChatApi(bridge: PersonalChatsBridge): MachineBoundAgentChatApi {
  const call = async <T>(action: PersonalChatAction, args?: unknown): Promise<T> => {
    const request = (args === undefined ? { action } : { action, args }) as PersonalChatCallArgs;
    return personalCallResult<T>(await bridge.call(request));
  };

  const drain = createChatEventDrain((cursor) => bridge.streamEvents({ cursor, limit: 200 }));

  const where = "in a chat without a project";
  const unavailable = (name: string) => boundChatRefusal(name, where);

  // Typed against the real API: every method here must match the project
  // API's signature, and a method absent here is absent at runtime too (the
  // pane checks for it before offering the control that would call it).
  const api = {
    ...boundChatRefusals(where),
    dismissPendingInput: unavailable("Dismissing a question"),
    list:(args?: { includeArchived?: boolean }) =>
      call<AgentChatSessionSummary[]>("list", { includeArchived: args?.includeArchived === true })
        .then((rows) => (Array.isArray(rows) ? rows : [])),
    // This adapter is ADE's own Chats surface (desktop and web), so the calls
    // that open or use a chat carry the assistant claim: a chat written before
    // profiles existed becomes an assistant chat here. See
    // `PersonalChatAssistantClaim`.
    getSummary: (args: { sessionId: string }) =>
      call<AgentChatSessionSummary | null>("getSummary", { sessionId: args.sessionId, ...ASSISTANT_CLAIM }),
    create: async (args: Record<string, unknown>) => {
      // The lane is the pane's business, not a personal chat's: the scope
      // places the chat on its own internal lane.
      const { laneId: _laneId, ...rest } = args;
      return sessionFromSummary(await call<AgentChatSessionSummary>("create", { ...rest, personalProfile: "assistant" }));
    },
    send: (args: Record<string, unknown>) => call<void>("send", { ...args, ...ASSISTANT_CLAIM }),
    steer: (args: Record<string, unknown>) => call("steer", { ...args, ...ASSISTANT_CLAIM }),
    cancelSteer: (args: unknown) => call<void>("cancelSteer", args),
    editSteer: (args: unknown) => call<void>("editSteer", args),
    moveSteer: (args: unknown) => call<void>("moveSteer", args),
    dispatchSteer: (args: unknown) => call("dispatchSteer", args),
    cancelDispatchedSteer: (args: unknown) => call("cancelDispatchedSteer", args),
    interrupt: (args: unknown) => call("interrupt", args),
    stopTask: (args: unknown) => call("stopTask", args),
    restoreCancelledQueue: (args: unknown) => call("restoreCancelledQueue", args),
    recoverTurn: (args: unknown) => call("recoverTurn", args),
    resolveUnprocessedMessage: (args: unknown) => call("resolveUnprocessedMessage", args),
    respondToInput: (args: AgentChatRespondToInputArgs) => args.planAction === "new_chat"
      ? boundChatRefusal("Implementing a plan in a new chat", "in a personal chat")()
      : call<void>("respondToInput", args),
    approve: (args: unknown) => call<void>("approve", args),
    updateSession: async (args: { sessionId: string }) =>
      sessionFromSummary(await call<AgentChatSessionSummary>("updateSession", args)),
    archive: (args: { sessionId: string }) => call<void>("archive", { sessionId: args.sessionId }),
    unarchive: (args: { sessionId: string }) => call<void>("unarchive", { sessionId: args.sessionId }),
    delete: async (args: { sessionId: string }) => {
      await call<void>("delete", { sessionId: args.sessionId });
      return null;
    },
    createScheduledWork: (args: unknown) => call("createScheduledWork", args),
    cancelScheduledWork: (args: unknown) => call("cancelScheduledWork", args),
    setScheduledWorkPaused: (args: unknown) => call("setScheduledWorkPaused", args),
    resumeUsageLimitNow: (args: unknown) => call("resumeUsageLimitNow", args),
    continueUsageLimitOnAlternate: (args: unknown) => call("continueUsageLimitOnAlternate", args),
    models: (args: unknown) => call("models", args),
    modelCatalog: (args?: unknown) => call("modelCatalog", args),
    slashCommands: (args: { sessionId?: string; provider?: string | null }) =>
      call("slashCommands", {
        ...(args.sessionId ? { sessionId: args.sessionId } : {}),
        ...(args.provider ? { provider: args.provider } : {}),
        ...ASSISTANT_CLAIM,
      }).then((rows) => (Array.isArray(rows) ? rows : [])),
    getEventHistory: (args: unknown) => call("getEventHistory", args),
    getEventHistoryPage: (args: unknown) => call("getEventHistoryPage", args),
    // Personal attachments are saved into the scope's own store as bytes (any
    // file type, up to the legacy cap); there is no path route into it, so the
    // composer is told to send bytes.
    getAttachmentStagingMode: async () => CONSERVATIVE_ATTACHMENT_STAGING_MODE,
    saveTempAttachment: (args: { data: string; filename: string }) =>
      call<{ path: string }>("saveTempAttachment", { base64: args.data, filename: args.filename }),
    getImageDataUrl: (path: string) => call<{ dataUrl: string }>("getImageDataUrl", { path }),
    onEvent: (listener: (event: AgentChatEventEnvelope) => void) => drain.subscribe(listener),
  } satisfies PersonalAgentChatApi;
  // The one widening: callers see the full project shape, and treat the
  // methods this adapter leaves out as optional by checking for them.
  return api as PersonalAgentChatApi as unknown as MachineBoundAgentChatApi;
}
