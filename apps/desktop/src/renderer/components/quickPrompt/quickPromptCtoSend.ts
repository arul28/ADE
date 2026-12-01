import type { AgentChatFileRef, AgentChatSendArgs, AgentChatSteerArgs, AgentChatSteerResult, OpenProjectBinding } from "../../../shared/types";
import { DEFAULT_ATTACHMENT_ONLY_PROMPT } from "../../../shared/types/chat";
import { isAdeFreeModelId } from "../../../shared/adeFreeModels";
import { isNoActiveTurnToSteerError, isTurnAlreadyActiveError } from "../../../shared/codedError";
import {
  QUICK_PROMPT_COPY,
  type QuickPromptError,
  type QuickPromptResult,
  type QuickPromptSentTo,
  type QuickPromptSubmit,
} from "../../../shared/quickPrompt";
import { plainErrorText } from "../../lib/plainError";

/**
 * Sending a quick prompt to the CTO, from the project window the box went
 * through.
 *
 * The CTO lives on its home machine, which is often not the machine the
 * project tab is bound to. Every call here goes to the home's own pin, as the
 * account confirmed it for this send (`QuickPromptHost.tsx`). The tab's
 * binding only says whether a project is open; it is never used to reach a
 * machine, because a call on it would wake or create a CTO on the wrong
 * computer.
 *
 * The send matches the Work composer: `agentChat.send` with the box's send id
 * (a retry of a send that landed is a no-op), and, when a turn is already
 * running, `agentChat.steer` with `sentByUser` (the CTO answers that as a
 * quick reply while it keeps working). A steer has no send id, so the id is
 * remembered (`unconfirmedSteers`) before the steer is made, and a retry is
 * refused instead of steering the same words again; it is forgotten only when
 * the steer was certainly not delivered (queue full, no turn to steer). A
 * message still being sent from this window is refused too (`inFlight`). The
 * box keeps its own rule on top (`quickPromptMaySendAgain`), which holds
 * whichever window sends next.
 *
 * Whether a failure is "not sent" or "couldn't confirm" follows one line:
 * anything before `agentChat.send` was called is not sent; anything after it
 * may have reached the CTO (`quickPromptSendUnconfirmed`).
 */

export type CtoHomeAnswer =
  | { status: "ready"; pin: OpenProjectBinding; machineName: string | null }
  | { status: "choose" }
  | { status: "offline"; machineName: string | null; reason: string | null }
  /** The account's answer about where the CTO lives didn't arrive (failed, or not in time). */
  | { status: "unconfirmed" }
  /** The person switched projects while the send waited: the answer is another project's. */
  | { status: "project-changed" };

/**
 * The answer a send may use, from `useCtoHome`'s state, or null while it must
 * keep waiting. This computer's own record shows first (`accountRead:
 * "pending"`) and can be stale: the home may have moved on another device. So
 * nothing counts until the account's read is done; a read that broke is
 * "unconfirmed", never the local record. With no account to ask (no origin,
 * signed out) the local record is all there is, as on the CTO page.
 */
export function ctoHomeAnswerFromState(home: {
  status: "loading" | "choose" | "ready" | "offline";
  accountRead: "pending" | "confirmed" | "none" | "failed";
  pin: OpenProjectBinding | null;
  homeName: string | null;
  offlineReason: string | null;
}): CtoHomeAnswer | null {
  if (home.accountRead === "pending") return null;
  if (home.accountRead === "failed") return { status: "unconfirmed" };
  switch (home.status) {
    case "loading":
      return null;
    case "ready":
      return home.pin ? { status: "ready", pin: home.pin, machineName: home.homeName } : null;
    case "choose":
      return { status: "choose" };
    case "offline":
      return { status: "offline", machineName: home.homeName, reason: home.offlineReason };
  }
}

/**
 * The answer one waiting send may take. The probe answers for the project in
 * front when it answers; a send made in another project (the person switched
 * tabs while it waited) never takes it, or the message would reach the other
 * project's CTO.
 */
export function ctoHomeAnswerForSend(answer: CtoHomeAnswer, sentFrom: string | null, answeredFor: string | null): CtoHomeAnswer {
  return sentFrom === answeredFor ? answer : { status: "project-changed" };
}

export type QuickPromptCtoDeps = {
  /**
   * The project open in this window, or null, with its key
   * (`QuickPromptContext.projectKey`). Only checked, never used as a pin.
   */
  project: { name: string; key: string; binding: OpenProjectBinding } | null;
  /** True while the window is switching projects. */
  projectOpening: boolean;
  /** Where the CTO lives, as the account confirms it now: never a cached answer. */
  resolveCtoHome: () => Promise<CtoHomeAnswer>;
  api: {
    ensureSession: (pin: OpenProjectBinding) => Promise<{ id: string; modelId?: string | null } | null>;
    saveTempAttachment: (args: { data: string; filename: string }, pin: OpenProjectBinding) => Promise<{ path: string }>;
    send: (args: AgentChatSendArgs, pin: OpenProjectBinding) => Promise<void>;
    steer: (args: AgentChatSteerArgs, pin: OpenProjectBinding) => Promise<AgentChatSteerResult>;
  };
  /** Send ids that went, or may have gone, to the CTO as a steer (this window's memory). */
  unconfirmedSteers: { has: (clientSendId: string) => boolean; add: (clientSendId: string) => void; delete: (clientSendId: string) => void };
  /** Send ids this window is sending right now. */
  inFlight: Set<string>;
};

function failed(error: QuickPromptError): QuickPromptResult {
  return { ok: false, error };
}

/** An unconfirmed plain send, with the CTO home and chat it went to: a retry can only go there. */
function unconfirmedAt(sentTo: QuickPromptSentTo): QuickPromptError {
  return { kind: "send-unconfirmed", message: QUICK_PROMPT_COPY.unconfirmed, action: "open-cto", sentTo };
}
const CTO_MOVED: QuickPromptError = { kind: "cto-moved", message: QUICK_PROMPT_COPY.ctoMoved, action: "open-cto" };
const STEER_UNCONFIRMED: QuickPromptError = { kind: "steer-unconfirmed", message: QUICK_PROMPT_COPY.steerUnconfirmed, action: "open-cto", steerAttempted: true };
const IN_FLIGHT: QuickPromptError = { kind: "send-in-flight", message: QUICK_PROMPT_COPY.inFlight, action: "open-cto", steerAttempted: true };

/** The errors the box shows before anything reaches a machine. */
function ctoHomeError(home: Exclude<CtoHomeAnswer, { status: "ready" }>, projectName: string): QuickPromptError {
  switch (home.status) {
    case "choose":
      return { kind: "cto-not-set-up", message: QUICK_PROMPT_COPY.ctoNotSetUp(projectName), action: "open-cto" };
    case "offline":
      return { kind: "cto-offline", message: QUICK_PROMPT_COPY.ctoOffline(home.machineName), action: "open-cto" };
    case "unconfirmed":
      return { kind: "cto-home-unconfirmed", message: QUICK_PROMPT_COPY.ctoHomeUnconfirmed, action: "retry" };
    case "project-changed":
      return { kind: "project-changed", message: QUICK_PROMPT_COPY.projectChanged, action: "retry" };
  }
}

export async function sendQuickPromptToCto(submit: QuickPromptSubmit, deps: QuickPromptCtoDeps): Promise<QuickPromptResult> {
  // The same message is still on its way from this window (main gave up waiting, the box asked again).
  if (deps.inFlight.has(submit.clientSendId)) return failed(IN_FLIGHT);
  deps.inFlight.add(submit.clientSendId);
  try {
    return await sendOnce(submit, deps);
  } finally {
    deps.inFlight.delete(submit.clientSendId);
  }
}

async function sendOnce(submit: QuickPromptSubmit, deps: QuickPromptCtoDeps): Promise<QuickPromptResult> {
  const project = deps.project;
  if (!project) return failed({ kind: "no-project", message: QUICK_PROMPT_COPY.noProject, action: "open-daex" });
  if (deps.projectOpening) {
    return failed({ kind: "project-opening", message: QUICK_PROMPT_COPY.projectOpening, action: "retry" });
  }
  // The message is for the project the box showed (and, on a retry, the one
  // its first attempt went to). Another project's CTO never gets it.
  if (submit.projectKey !== project.key) {
    return failed({ kind: "project-changed", message: QUICK_PROMPT_COPY.projectChanged, action: "retry" });
  }

  const home = await deps.resolveCtoHome();
  if (home.status !== "ready") return failed(ctoHomeError(home, project.name));
  const pin = home.pin;
  // This message already went to a working CTO and nobody knows if it landed.
  if (deps.unconfirmedSteers.has(submit.clientSendId)) return failed(STEER_UNCONFIRMED);
  // A retry goes only to the CTO home its first attempt may have reached: the
  // send id dedupes within one chat, not across homes or chats.
  const sentBefore = submit.sentTo ?? null;
  if (sentBefore && sentBefore.homeKey !== pin.key) return failed(CTO_MOVED);

  let session: { id: string; modelId?: string | null } | null = null;
  try {
    session = await deps.api.ensureSession(pin);
  } catch {
    session = null;
  }
  if (!session?.id) {
    return failed({ kind: "cto-waking", message: QUICK_PROMPT_COPY.ctoWaking, action: "retry" });
  }
  // ...and only to the same chat there (a new CTO chat would not know the id).
  if (sentBefore && sentBefore.sessionId !== session.id) return failed(CTO_MOVED);
  const sentTo: QuickPromptSentTo = { homeKey: pin.key, sessionId: session.id, machineName: home.machineName };
  // DAEX Free Models answer only while someone has the chat open; the box is
  // not the chat, so it does not say it is.
  if (isAdeFreeModelId(session.modelId ?? null)) {
    return failed({ kind: "cto-free-models", message: QUICK_PROMPT_COPY.ctoFreeModels, action: "open-cto" });
  }

  const attachments: AgentChatFileRef[] = [];
  for (const file of submit.files) {
    try {
      const saved = await deps.api.saveTempAttachment({ data: file.dataBase64, filename: file.name }, pin);
      attachments.push({ path: saved.path, type: file.mimeType.startsWith("image/") ? "image" : "file" });
    } catch (error) {
      const reason = plainErrorText(error, QUICK_PROMPT_COPY.attachmentRefusedFallback, home.machineName);
      return failed({ kind: "attachment-failed", message: QUICK_PROMPT_COPY.attachmentFailed(file.name, reason), action: "retry" });
    }
  }

  const text = submit.text.trim() ? submit.text : DEFAULT_ATTACHMENT_ONLY_PROMPT;
  const message = { sessionId: session.id, text, displayText: text, ...(attachments.length ? { attachments } : {}) };
  const sent: QuickPromptResult = {
    ok: true,
    sent: { target: { kind: "cto" }, sessionId: session.id, projectName: project.name, machineName: home.machineName },
  };
  const send = () => deps.api.send({ ...message, clientSendId: submit.clientSendId }, pin);

  try {
    await send();
    return sent;
  } catch (error) {
    if (!isTurnAlreadyActiveError(error)) return failed(unconfirmedAt(sentTo));
  }
  // A turn is running: the send was refused, so the message goes as a steer.
  // Marked first: from here on, a retry of this id never steers again.
  deps.unconfirmedSteers.add(submit.clientSendId);
  let steered: AgentChatSteerResult;
  try {
    steered = await deps.api.steer({ ...message, sentByUser: true }, pin);
  } catch (steerError) {
    if (!isNoActiveTurnToSteerError(steerError)) return failed(STEER_UNCONFIRMED);
    // The turn ended between the send and the steer, so nothing was steered:
    // send once more, same id (the brain dedupes a plain send).
    deps.unconfirmedSteers.delete(submit.clientSendId);
    try {
      await send();
      return sent;
    } catch {
      return failed(unconfirmedAt(sentTo));
    }
  }
  if (steered.reason === "queue_full") {
    // Dropped, not delivered: this message may go again.
    deps.unconfirmedSteers.delete(submit.clientSendId);
    return failed({ kind: "queue-full", message: QUICK_PROMPT_COPY.queueFull, action: "retry" });
  }
  return sent;
}
