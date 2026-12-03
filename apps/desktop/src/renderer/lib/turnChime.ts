/**
 * When a finished turn plays the completion chime, and how one window asks the
 * app before it plays (desktop main's `turnChimeArbiter`: one sound across
 * windows, the debounce app-wide, "Only in the background" against every
 * window's focus).
 *
 * Two callers hear a turn end:
 * - the chat pane, for the chat it shows (any machine, by the pane's pin);
 * - the app-wide chat listeners, for chats the person is not looking at: the
 *   tab copy's chats and the CTO on its home machine. Nothing new subscribes;
 *   they ride `useAppWideSessionAttention` and `useCtoAttention`.
 * Both ask with the same `sessionId:turnId`, so a turn chimes once.
 */
import type { AgentChatEvent, AgentChatEventEnvelope } from "../../shared/types/chat";
import { useAppStore } from "../state/appStore";
import { playAgentTurnCompletionSound } from "./agentTurnCompletionSound";
import { isWebClientMode } from "./webClientMode";

type DoneEvent = Extract<AgentChatEvent, { type: "done" }>;

/**
 * A finished turn chimes when it completed, or failed (Activity alerts on a
 * failure by default). Never a turn the person stopped, a quiet CTO ending
 * (`noReply`, a reaction only, the hidden review), or a subagent's turn the
 * person does not have open.
 */
export function doneEventChimes(event: DoneEvent, options: { open: boolean }): boolean {
  if (event.status !== "completed" && event.status !== "failed") return false;
  if (event.quiet) return false;
  if (event.subagent && !options.open) return false;
  return true;
}

/** Ask the app, then play in this window when it says so. */
export function chimeForEndedTurn(sessionId: string, turnId: string): void {
  const state = useAppStore.getState();
  const sound = state.agentTurnCompletionSound;
  if (sound === "off") return;
  const volume = state.agentTurnCompletionSoundVolume;
  const onlyInBackground = state.agentTurnCompletionSoundQuietWhenFocused;
  const claim = window.ade?.app?.claimTurnChime;
  if (!claim) {
    // The web client and the browser preview: this tab decides alone, as before.
    playAgentTurnCompletionSound(sound, { volume, skipWhenFocused: onlyInBackground });
    return;
  }
  void claim({ key: `${sessionId}:${turnId}`, onlyInBackground })
    .then((answer) => {
      if (answer?.play) playAgentTurnCompletionSound(sound, { volume });
    })
    .catch(() => {});
}

/**
 * The app-wide listeners' hook: a live `done` for a chat the person is not
 * looking at. Desktop only: the web client keeps its pane-only chime.
 */
export function chimeForBackgroundChatEvent(envelope: AgentChatEventEnvelope): void {
  const event = envelope.event;
  if (event.type !== "done" || isWebClientMode()) return;
  if (useAppStore.getState().agentTurnCompletionSound === "off") return;
  const sessionId = envelope.sessionId?.trim();
  const turnId = event.turnId?.trim();
  if (!sessionId || !turnId || !doneEventChimes(event, { open: false })) return;
  chimeForEndedTurn(sessionId, turnId);
}
