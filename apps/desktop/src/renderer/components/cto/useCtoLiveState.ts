import { useEffect, useReducer } from "react";
import type { AgentChatEventEnvelope, OpenProjectBinding } from "../../../shared/types";
import { ctoStepWords } from "../chat/cto/ctoToolWords";
import { useCtoHomeBridge, type CtoHomeBridge } from "./ctoHomeBridge";

export type CtoLiveState = {
  turnActive: boolean;
  streamingText: boolean;
  awaitingInput: boolean;
  lastTurnFailed: boolean;
  /** Bumped when a turn ends well; the avatar's happy blip keys on it. */
  finishedCount: number;
  /** The running step in plain words ("Checking PR #12"), while a turn runs. */
  step: string | null;
  /**
   * The running turn is a silent background wake (a settled reaction): the
   * avatar and the one status phrase stay asleep until it does something
   * visible or the host promotes it with a non-silent status.
   */
  silentTurn: boolean;
};

const IDLE: CtoLiveState = {
  turnActive: false,
  streamingText: false,
  awaitingInput: false,
  lastTurnFailed: false,
  finishedCount: 0,
  step: null,
  silentTurn: false,
};

type Action =
  | { type: "reset" }
  | { type: "summary"; turnActive: boolean; awaitingInput: boolean }
  | { type: "event"; envelope: AgentChatEventEnvelope };

function patch(state: CtoLiveState, next: Partial<CtoLiveState>): CtoLiveState {
  for (const key of Object.keys(next) as Array<keyof CtoLiveState>) {
    if (state[key] !== next[key]) return { ...state, ...next };
  }
  return state;
}

function reduce(state: CtoLiveState, action: Action): CtoLiveState {
  if (action.type === "reset") return IDLE;
  if (action.type === "summary") {
    return patch(state, { turnActive: action.turnActive, awaitingInput: action.awaitingInput });
  }
  const event = action.envelope.event;
  switch (event.type) {
    case "status":
      if (event.turnStatus === "started") {
        // A silent wake is a real turn the person should not see: the host
        // stamps it, then promotes it with a plain `started` once the scout
        // replies, runs real tool work, or asks the person something.
        if (event.silentTurn === true) {
          return patch(state, { turnActive: false, streamingText: false, lastTurnFailed: false, step: null, silentTurn: true });
        }
        return patch(state, { turnActive: true, streamingText: false, lastTurnFailed: false, step: null, silentTurn: false });
      }
      // A non-started status is not the end of the turn for the avatar: Cursor
      // sends `completed` before `done`, and `done` is what consumes the silent
      // flag (so a wake that produced nothing still gets no happy blip).
      return patch(state, { turnActive: false, streamingText: false, step: null });
    case "done":
      if (event.status === "completed") {
        return {
          ...state,
          turnActive: false,
          streamingText: false,
          step: null,
          lastTurnFailed: false,
          // A wake that ended with nothing visible gets no happy blip.
          finishedCount: state.silentTurn ? state.finishedCount : state.finishedCount + 1,
          silentTurn: false,
        };
      }
      return patch(state, { turnActive: false, streamingText: false, step: null, lastTurnFailed: event.status === "failed", silentTurn: false });
    case "text":
      return patch(state, { turnActive: true, streamingText: true, silentTurn: false });
    case "tool_call":
      return patch(state, {
        turnActive: true,
        streamingText: false,
        step: ctoStepWords(event.mcp?.tool ?? event.tool, event.args) ?? state.step,
        silentTurn: false,
      });
    case "activity":
      return event.activity === "thinking" ? state : patch(state, { turnActive: true, streamingText: false, silentTurn: false });
    case "approval_request":
    case "structured_question":
      return patch(state, { awaitingInput: true, silentTurn: false });
    case "pending_input_resolved":
      return patch(state, { awaitingInput: false });
    default:
      return state;
  }
}

/** The event kinds this hook reads; every streaming delta of another kind is skipped before dispatch. */
const LIVE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "status",
  "done",
  "text",
  "tool_call",
  "activity",
  "approval_request",
  "structured_question",
  "pending_input_resolved",
]);

/**
 * What the CTO is doing right now, for its avatar and the one status phrase.
 *
 * Seeded from the session summary on the CTO's home machine, then kept current
 * from that machine's chat events for this one session. Every call goes to
 * `pin` (the CTO's home), and the effect is keyed on `pin.key`, so a rebuilt
 * pin for the same machine does not resubscribe.
 */
export function useCtoLiveState(
  sessionId: string | null,
  pin: OpenProjectBinding | null,
  active: boolean,
  /** A scout page's bridge, for the page itself (its provider sits below it). */
  bridgeOverride?: CtoHomeBridge | null,
): CtoLiveState {
  const [state, dispatch] = useReducer(reduce, IDLE);
  // The home's bridge: the project CTO's pin, or a scout's home under a scout page.
  const contextHome = useCtoHomeBridge(pin);
  const home = bridgeOverride !== undefined ? bridgeOverride : contextHome;
  const homeKey = home?.key ?? null;

  useEffect(() => {
    dispatch({ type: "reset" });
    if (!active || !sessionId || !home) return;
    let cancelled = false;
    void home.getSummary({ sessionId })
      .then((summary) => {
        if (cancelled || !summary) return;
        dispatch({
          type: "summary",
          turnActive: summary.silentTurn !== true
            && (summary.status === "active" || Boolean(summary.currentTurnStartedAt)),
          awaitingInput: summary.awaitingInput === true,
        });
      })
      .catch(() => {});
    const unsubscribe = home.onEvent((envelope) => {
      if (envelope.sessionId !== sessionId || !LIVE_EVENT_TYPES.has(envelope.event.type)) return;
      dispatch({ type: "event", envelope });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // Keyed on the pin's key, not the object (a rebuilt pin restarts nothing).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, homeKey, sessionId]);

  return state;
}
