/**
 * Shell password prompts on a Copilot chat (SDK `onShellAuthenticationRequest`).
 *
 * A command the agent runs (`sudo -A`, `ssh`, `git` over HTTPS) asks for a
 * password, passphrase, user name or yes/no. Copilot hands the prompt to DAEX
 * and gives the answer only to that program: the model never sees it and
 * Copilot records it in no session event.
 *
 * DAEX keeps the same promise. The prompt lives in the chat machine's memory
 * while it is open and reaches clients only as live state (a
 * `session_meta_updated` envelope that is never written to a transcript and
 * never sent to sync clients). The answer travels once, from the person's
 * window to the chat's machine by the chat's pin, straight to the worker that
 * holds Copilot's handler. It is never logged, stored or put in an event.
 */
import { isSessionMetaOnly } from "./sessionMetaEvents";

/** Both actions are for the person at the chat; an agent caller is refused. `adeActionAccess.ts` declares each one too. */
export const COPILOT_SHELL_AUTH_ACTION_NAMES = [
  "getCopilotShellAuthPrompts",
  "answerCopilotShellAuthPrompt",
] as const;

export type CopilotShellAuthInputKind = "secret" | "text" | "confirm";

/** One open prompt: what asked, never an answer. */
export type CopilotShellAuthPrompt = {
  /** DAEX's id for this prompt (not Copilot's request id). */
  promptId: string;
  /** `sudo`, `ssh` or `git`. */
  program: string;
  /** The program's own prompt text, e.g. "Password for 'https://github.com':". */
  prompt: string;
  inputKind: CopilotShellAuthInputKind;
  command: string;
  cwd: string;
  createdAt: string;
};

export type CopilotShellAuthGetArgs = { sessionId: string };

export type CopilotShellAuthAnswerArgs =
  | { sessionId: string; promptId: string; action: "accept"; value: string }
  | { sessionId: string; promptId: string; action: "cancel" };

export type CopilotShellAuthAnswerResult = { delivered: boolean };

/** A `session_meta_updated` that carries only the open prompts: live state, not chat activity. */
export function isCopilotShellAuthOnlyMetaEvent(event: { type: string }): boolean {
  return isSessionMetaOnly(event, "copilotShellAuth");
}
