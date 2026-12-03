import type { AgentChatFileRef, OpenProjectBinding } from "../../../shared/types";
import { stripElectronErrorWrapper } from "../../../shared/codedError";
import { chatSendReach, isCloudPin, isSavedChatsMachineId, SAVED_CHAT_COMPUTER_GONE_MESSAGE } from "../../state/cloudSavedChats";
import type { AgentChatApi } from "./agentChatApi";
import { withChatPin } from "./chatMachinePin";
import { attachmentMachine } from "./draftAttachmentSources";
import { copyDraftAttachmentsToMachine } from "./draftAttachmentTransfer";
import { hasHeldAttachments, isHeldAttachmentPath, stageHeldAttachments } from "./heldChatAttachments";
import { threadCommentsHeldOnDevice } from "./threadCommentsHeldOnDevice";
import { handOverHeldThreadComments } from "./threadCommentsStore";
import { BRAND } from "../../../shared/brand";

/**
 * The sentence a send shows when what this device kept could not go: what
 * happened, on which machine, and that everything is still here to try again.
 * The transport's own reason goes to the log, not to the person: it named a
 * connection, not something they can act on. A deleted computer says so:
 * trying again would never work.
 */
function notReached(what: "files" | "comments", machineName: string | null | undefined, error: unknown): Error {
  const reason = stripElectronErrorWrapper(error instanceof Error ? error.message : String(error));
  console.warn(`[chat] ${what} for a send did not reach the chat's machine`, reason);
  if (reason.includes(SAVED_CHAT_COMPUTER_GONE_MESSAGE)) return new Error(`Not sent. ${SAVED_CHAT_COMPUTER_GONE_MESSAGE}`);
  const machine = machineName?.trim() || "the chat's computer";
  return new Error(what === "files"
    ? `Not sent. ${BRAND.NAME} couldn't copy your files to ${machine}. Your message and files are still in the box, so press Send to try again.`
    : `Not sent. ${BRAND.NAME} couldn't hand your comments to ${machine}. Your message and comments are still here, so press Send to try again.`);
}

/**
 * Files saved on another machine that a send copied to the chat's machine, by
 * the chat's machine, the machine it was saved on and its path there. When
 * one file of a send can't be copied the send goes nowhere and the box keeps
 * the old paths, so the next try finds the copies that went (or are still
 * going) here. Bounded:
 * a forgotten entry only means one more copy.
 */
const copiedForSend = new Map<string, Promise<string>>();
const MAX_COPIES_KEPT = 200;

function rememberCopyForSend(key: string, copy: Promise<string>): void {
  copiedForSend.delete(key);
  copiedForSend.set(key, copy);
  for (const oldest of copiedForSend.keys()) {
    if (copiedForSend.size <= MAX_COPIES_KEPT) break;
    copiedForSend.delete(oldest);
  }
}

/**
 * What a send carries that this device kept while the chat's ADE Cloud
 * computer rested goes to that computer now, right before the message (the
 * send wakes it anyway), the way a send reaches an ADE Cloud computer
 * (`chatSendReach`), and straight through the chat's own pin on any other
 * machine:
 *
 * - Files kept here (`heldChatAttachments.ts`) are copied there, in order,
 *   and come back named by their paths there. A file already copied for an
 *   earlier try of this send is not copied again.
 * - Comments kept here, and edits, ticks and deletes of the host's comments
 *   (`threadCommentsHeldOnDevice.ts`), are handed to its host, so it builds
 *   the same review block as for any comment, before the send's exclusion
 *   list is read, which names what stays here. A send that carries the
 *   chat's comments always hands them over. Any other send does too while
 *   the computer is awake, so a delete or untick of the last comment reaches
 *   the host and every other device; while it rests such a send goes to the
 *   account's queue without waiting for the wake, and they go with the first
 *   send once it is awake.
 *
 * Throws a sentence when either can't reach the machine: nothing is sent,
 * and each file and comment that did not go stays here. `stagedHeldPaths`
 * are the stand-in paths of the files copied (empty when none was held), for
 * `releaseSentHeldAttachments`. `pin` is where those writes landed (the
 * send's pin when nothing was written): the message must go there too. A
 * resting chat's pin can stop naming its computer once that is awake.
 */
export async function prepareDeviceHeldForSend(args: {
  api: AgentChatApi;
  /** The chat the send goes to; null for a draft's first send. */
  sessionId: string | null;
  /** The send's pin: the chat's, or the draft's machine. */
  pin: OpenProjectBinding | null;
  attachments: AgentChatFileRef[];
  /** The send carries the chat's thread comments. */
  carriesComments: boolean;
  /** The chat's ADE Cloud computer rests now (`ChatRuntimeScope.machineRests`). */
  machineRests: boolean;
  /** The chat's machine as the pane names it, for the sentence a failure shows. */
  machineName?: string | null;
}): Promise<{
  attachments: AgentChatFileRef[];
  stagedHeldPaths: string[];
  pin: OpenProjectBinding | null;
}> {
  const { api, sessionId, pin } = args;
  // Only an ADE Cloud computer is reached another way (its machine key, a
  // wake when it refused because it just slept, the sentence for a deleted
  // one). A chat on any other machine gets what was kept here straight
  // through its own pin: nothing may send it elsewhere.
  const isCloudTarget = args.machineRests
    || (pin?.kind === "remote" && isSavedChatsMachineId(pin.targetId))
    || isCloudPin(pin);
  const reach = sessionId && isCloudTarget ? chatSendReach(api) : null;
  let landedPin = pin;
  let reachedLivePin: OpenProjectBinding | null = null;
  const onSendMachine = <T>(write: (pin: OpenProjectBinding) => Promise<T>): Promise<T> => {
    const writeThere = async (callPin: OpenProjectBinding): Promise<T> => {
      const result = await write(callPin);
      landedPin = callPin;
      if (callPin.kind !== "remote" || !isSavedChatsMachineId(callPin.targetId)) reachedLivePin = callPin;
      return result;
    };
    if (reach && sessionId && reachedLivePin) {
      const cachedPin = reachedLivePin;
      return writeThere(cachedPin).catch(() => {
        reachedLivePin = null;
        return withChatPin(pin, (chatPin) => reach(sessionId, chatPin, writeThere));
      });
    }
    return withChatPin(pin, (chatPin) => (reach && sessionId ? reach(sessionId, chatPin, writeThere) : writeThere(chatPin)));
  };

  let attachments = args.attachments;
  let stagedHeldPaths: string[] = [];
  // Files the composer saved on another machine (the chat's machine was not
  // known yet, as while a new ADE Cloud lane is set up) are copied to the
  // chat's machine, because a path on one machine names nothing on another.
  // Only for a chat: a draft's files follow its machine as it changes
  // (`useDraftAttachmentTransfer`).
  if (sessionId && pin) {
    const savedElsewhere = (attachment: AgentChatFileRef): OpenProjectBinding | null => {
      if (attachment.type === "image-url" || isHeldAttachmentPath(attachment.path)) return null;
      const machine = attachmentMachine(attachment.path);
      return machine && machine.key !== pin.key ? machine : null;
    };
    if (attachments.some(savedElsewhere)) {
      try {
        attachments = await Promise.all(attachments.map(async (attachment) => {
          const from = savedElsewhere(attachment);
          if (!from || attachment.type === "image-url") return attachment;
          // A file copied for an earlier try of this send is not copied again.
          const copyKey = `${pin.key}\u0000${from.key}\u0000${attachment.path}`;
          let copy = copiedForSend.get(copyKey);
          if (!copy) {
            const started = copyDraftAttachmentsToMachine({
              attachments: [attachment],
              sourceBinding: from,
              targetBinding: pin,
              api,
              onTarget: onSendMachine,
            }).then(([copied]) => copied!.path);
            copy = started;
            rememberCopyForSend(copyKey, started);
            // A copy that failed is tried again on the next send.
            started.catch(() => {
              if (copiedForSend.get(copyKey) === started) copiedForSend.delete(copyKey);
            });
          }
          return { ...attachment, path: await copy };
        }));
      } catch (error) {
        throw notReached("files", args.machineName, error);
      }
    }
  }
  if (hasHeldAttachments(attachments)) {
    try {
      ({ attachments, stagedHeldPaths } = await stageHeldAttachments(attachments, {
        machineKey: pin?.key ?? "",
        save: (file) => onSendMachine((callPin) => api.saveTempAttachment(file, callPin)),
      }));
    } catch (error) {
      throw notReached("files", args.machineName, error);
    }
  }

  if (sessionId && (args.carriesComments || !args.machineRests) && threadCommentsHeldOnDevice(sessionId)) {
    try {
      await handOverHeldThreadComments(sessionId, pin, api.threadComments, onSendMachine);
    } catch (error) {
      throw notReached("comments", args.machineName, error);
    }
  }
  return { attachments, stagedHeldPaths, pin: landedPin };
}
