import type { AgentChatFileRef, AgentChatSendArgs, AgentChatSteerArgs, AgentChatSteerResult, OpenProjectBinding } from "../../../shared/types";
import { DEFAULT_ATTACHMENT_ONLY_PROMPT } from "../../../shared/types/chat";
import { isAdeFreeModelId } from "../../../shared/adeFreeModels";
import { BRAND } from "../../../shared/brand";
import type { QuickPromptError, QuickPromptResult, QuickPromptSubmit } from "../../../shared/quickPrompt";

/**
 * Sending a quick prompt to the CTO, from the project window the box went
 * through.
 *
 * The CTO lives on its home machine, which is often not the machine the
 * project tab is bound to. Every call here goes to the home's own pin (the
 * same answer the CTO page uses, `useCtoHome`). The tab's binding only says
 * whether a project is open; it is never used to reach a machine, because a
 * call on it would wake or create a CTO on the wrong computer.
 *
 * The send matches the CTO page's composer: `agentChat.send` with a send id,
 * and, when a turn is already running, `agentChat.steer` with `sentByUser`
 * (the CTO answers that as a quick reply while it keeps working).
 */

export type CtoHomeAnswer =
  | { status: "ready"; pin: OpenProjectBinding; machineName: string | null }
  | { status: "choose" }
  | { status: "offline"; machineName: string | null; reason: string | null }
  | { status: "timeout" };

export type QuickPromptCtoDeps = {
  /** The project open in this window, or null. Only checked, never used as a pin. */
  project: { name: string; binding: OpenProjectBinding } | null;
  /** True while the window is switching projects. */
  projectOpening: boolean;
  resolveCtoHome: () => Promise<CtoHomeAnswer>;
  api: {
    ensureSession: (pin: OpenProjectBinding) => Promise<{ id: string; modelId?: string | null } | null>;
    saveTempAttachment: (args: { data: string; filename: string }, pin: OpenProjectBinding) => Promise<{ path: string }>;
    send: (args: AgentChatSendArgs, pin: OpenProjectBinding) => Promise<void>;
    steer: (args: AgentChatSteerArgs, pin: OpenProjectBinding) => Promise<AgentChatSteerResult>;
  };
  newClientSendId: () => string;
};

function plain(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  // A pinned call's failure arrives inside Electron's "Error invoking remote method '…': Error:" wrapper.
  const stripped = raw.replace(/^Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/i, "").trim();
  return stripped || fallback;
}

function isTurnAlreadyActive(error: unknown): boolean {
  return /turn is already active|already active/i.test(error instanceof Error ? error.message : String(error));
}

function failed(error: QuickPromptError): QuickPromptResult {
  return { ok: false, error };
}

/** The errors the box shows before anything reaches a machine. */
export function ctoHomeError(home: Exclude<CtoHomeAnswer, { status: "ready" }>, projectName: string): QuickPromptError {
  switch (home.status) {
    case "choose":
      return { kind: "cto-not-set-up", message: `The CTO isn't set up for ${projectName} yet.`, action: "open-cto" };
    case "offline":
      return {
        kind: "cto-offline",
        message: `The CTO runs on ${home.machineName || "another computer"}, which can't be reached right now.`,
        action: "open-cto",
      };
    case "timeout":
      return { kind: "cto-not-ready", message: "The CTO is still opening. Try again in a moment.", action: "retry" };
  }
}

export async function sendQuickPromptToCto(submit: QuickPromptSubmit, deps: QuickPromptCtoDeps): Promise<QuickPromptResult> {
  const project = deps.project;
  if (!project) return failed({ kind: "no-project", message: `Open a project in ${BRAND.NAME} first.`, action: "open-daex" });
  if (deps.projectOpening) {
    return failed({ kind: "project-opening", message: `${BRAND.NAME} is still opening this project. Try again in a moment.`, action: "retry" });
  }

  const home = await deps.resolveCtoHome();
  if (home.status !== "ready") return failed(ctoHomeError(home, project.name));
  const pin = home.pin;

  let session: { id: string; modelId?: string | null } | null = null;
  try {
    session = await deps.api.ensureSession(pin);
  } catch {
    session = null;
  }
  if (!session?.id) {
    return failed({ kind: "cto-waking", message: "The CTO chat is still waking up. Try again in a moment.", action: "retry" });
  }
  // DAEX Free Models answer only while someone has the chat open; the box is
  // not the chat, so it does not say it is.
  if (isAdeFreeModelId(session.modelId ?? null)) {
    return failed({
      kind: "cto-free-models",
      message: `The CTO runs on ${BRAND.NAME} Free Models, which answer only while the chat is open. Open the CTO to send this.`,
      action: "open-cto",
    });
  }

  const attachments: AgentChatFileRef[] = [];
  for (const file of submit.files) {
    try {
      const saved = await deps.api.saveTempAttachment({ data: file.dataBase64, filename: file.name }, pin);
      attachments.push({ path: saved.path, type: file.mimeType.startsWith("image/") ? "image" : "file" });
    } catch (error) {
      return failed({ kind: "attachment-failed", message: `${file.name} couldn't be attached: ${plain(error, "the CTO's computer refused it")}.`, action: "retry" });
    }
  }

  const text = submit.text.trim() ? submit.text : DEFAULT_ATTACHMENT_ONLY_PROMPT;
  const clientSendId = deps.newClientSendId();
  try {
    try {
      await deps.api.send({
        sessionId: session.id,
        clientSendId,
        text,
        displayText: text,
        ...(attachments.length ? { attachments } : {}),
      }, pin);
    } catch (error) {
      if (!isTurnAlreadyActive(error)) throw error;
      const steered = await deps.api.steer({
        sessionId: session.id,
        text,
        displayText: text,
        ...(attachments.length ? { attachments } : {}),
        sentByUser: true,
      }, pin);
      if (steered.reason === "queue_full") {
        return failed({
          kind: "queue-full",
          message: "The CTO has too many messages waiting. Wait for its current turn to finish, then send again.",
          action: "retry",
        });
      }
    }
  } catch (error) {
    return failed({ kind: "send-failed", message: `The message didn't go out: ${plain(error, "the CTO's computer didn't answer")}.`, action: "retry" });
  }

  return {
    ok: true,
    sent: { target: { kind: "cto" }, sessionId: session.id, projectName: project.name, machineName: home.machineName },
  };
}
