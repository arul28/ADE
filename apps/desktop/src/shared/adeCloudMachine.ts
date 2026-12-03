import { BRAND } from "./brand";
/**
 * ADE Cloud is one machine that every account always has. Each cloud lane has
 * its own computer underneath, but the person sees one machine, "ADE Cloud",
 * in every machine list and Run on menu, on the desktop, the web and the
 * iPhone. These constants name that one machine.
 *
 * Every action on a cloud lane still goes to that lane's own computer (its
 * pin). Only the label and the grouping are shared.
 */

/** The machine id of ADE Cloud in machine lists and the Run on menu. */
export const ADE_CLOUD_MACHINE_ID = "__ade_cloud__";

/** The name a person sees for ADE Cloud, everywhere. */
export const ADE_CLOUD_NAME = `${BRAND.CLOUD_NAME}`;

/**
 * What a window knows about ADE Cloud for the signed-in account:
 * - `on`: it can read and do.
 * - `blocked`: it can read its saved work, but not wake or start anything
 *   (out of the server's allow list). `reason` holds the server's sentence.
 * - `signed_out`: no ADE account here, so nothing to show.
 * - `unknown`: no answer yet. ADE Cloud still shows; the server refuses an
 *   action it can't do, with its sentence.
 */
export type AdeCloudAccessState = "on" | "blocked" | "signed_out" | "unknown";

/**
 * `window.ade.cloudAccess.read()`'s answer. `enabled` is what old renderers
 * read. `state`, `reason` and `account` are added; an old main process or a
 * web adapter that sends only `enabled` reads as on or blocked.
 */
export type CloudAccessIpcAnswer = {
  enabled: boolean;
  state?: AdeCloudAccessState;
  reason?: string | null;
  /** The account the answer is for. */
  account?: string | null;
  signInEnd?: import("./cloudSignIns").CloudSignInEnd | null;
};

/** The sentence when ADE is signed out here. */
export const ADE_CLOUD_SIGNED_OUT_SENTENCE = `Sign in to ${BRAND.NAME} to use ${BRAND.CLOUD_NAME}.`;

/** The sentence for a blocked account when the server sent none (an old server). */
export const ADE_CLOUD_BLOCKED_SENTENCE = `${BRAND.CLOUD_NAME} is turned off for this account. Contact ${BRAND.NAME} support if you think this is a mistake.`;

/** `window.ade.cloud.sendChatMessage`'s request: a message for one existing ADE Cloud chat. */
export type CloudChatSendRequest = {
  /** The chat's computer's account key (a deleted computer's key too). */
  machineKey: string;
  chatId: string;
  /** The client's send id (1 to 64 of `A-Za-z0-9_-`): the same id again is the same message. */
  messageId: string;
  text: string;
  provider?: string | null;
  modelId?: string | null;
  /** The chat settings picked before this send; the computer applies them before it sends. */
  settings?: import("../../../account-directory/src/cloud/contract").CloudChatMessageSettings | null;
  /** The size the person picked for the new computer, when the chat's computer was deleted. Left out: ADE's size. */
  sizeId?: import("./cloudTiers").CloudTierId | null;
};

/**
 * Its answer. `sent`: queued, and `wake` says what the server did to the
 * computer (`launching` with `launchId`: the computer was gone, and a new one
 * continues this chat in the same row; `moving`: a move of the computer runs,
 * and the server holds the message for the new one). `refused`: the server's
 * code and sentence; nothing was stored. `unsupported`: a server without the
 * queue (404) or an image that can't drain it (`update_needed`): use wake,
 * then send.
 */
export type CloudChatSendAnswer =
  | { state: "sent"; messageId: string; wake: { state: "awake" | "waking" | "launching" | "moving"; launchId?: string | null } }
  | { state: "refused"; code: string | null; message: string }
  | { state: "unsupported" };

/** The send id pattern the server takes. */
export const CLOUD_CHAT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A queued send's code when its access level didn't go with it and the message couldn't be taken back. */
export const CLOUD_CHAT_CONTROLS_NOT_KEPT_CODE = "controls_not_kept";

/**
 * A queued send whose required controls (`settings.controlsRequired`: they
 * change the chat's access level) the server did not keep: an older server
 * drops them and names no `controlsKept`. The message is taken back while it
 * is still queued (its computer is asleep, so it almost always is), so it
 * never runs at the access level the person changed, and the answer is
 * `unsupported`: the app wakes the computer and sends it itself. When it
 * can't be taken back (the computer claimed it first), it may still run
 * without the pick: `refused` says so, and nothing is sent again by itself.
 * Null when nothing was dropped: the send stands.
 */
export async function droppedControlsAnswer(
  api: { cancelChatMessage: (machineKey: string, chatId: string, messageId: string) => Promise<unknown> },
  sent: { machineKey: string; chatId: string; messageId: string; settings: { controlsRequired?: boolean } | null },
  answer: { controlsKept?: boolean },
  warn: (event: string, meta: Record<string, unknown>) => void,
): Promise<CloudChatSendAnswer | null> {
  if (sent.settings?.controlsRequired !== true || answer.controlsKept === true) return null;
  try {
    await api.cancelChatMessage(sent.machineKey, sent.chatId, sent.messageId);
    warn("cloud.chat_message_controls_dropped", { takenBack: true });
    return { state: "unsupported" };
  } catch (error) {
    warn("cloud.chat_message_controls_dropped", { takenBack: false, error: error instanceof Error ? error.name : "unknown" });
    return {
      state: "refused",
      code: CLOUD_CHAT_CONTROLS_NOT_KEPT_CODE,
      message: `${BRAND.CLOUD_NAME} kept this message but not the access level you picked, and couldn't take it back. It may still run at the chat's current level: check the chat before you send it again.`,
    };
  }
}
