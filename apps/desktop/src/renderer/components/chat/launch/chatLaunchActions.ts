import type { AgentChatContextAttachment, AgentChatFileRef, ChatLaunchSnapshot, OpenProjectBinding } from "../../../../shared/types";
import {
  appendOptimisticQueuedMessage,
  applyChatLaunchSnapshot,
  chatLaunchStore,
  forgetChatLaunchLocalRecord,
  getChatLaunchEntry,
  getChatLaunchLocalRecord,
  markChatLaunchStartFailed,
  noteChatLaunchCancelHere,
  removeChatLaunch,
  removeOptimisticQueuedMessage,
  resetChatLaunchStartFailure,
  setChatLaunchWakeWait,
} from "../../../state/chatLaunchStore";
import {
  isUnavailableOnConnectedHostMessage,
  isUnknownAdeActionMessage,
  isUnsupportedAdeActionError,
  parseCodedErrorMessage,
} from "../../../../shared/codedError";
import { toQueuedMessage } from "../../../../shared/chatLaunch";
import { newClientSendId } from "../../../../shared/adeCloud/chatQueue";
import { showToast } from "../../app/toast/toastStore";
import { forgetCloudLaneComputer } from "../../../state/adeCloudLaneIndex";
import { extractError } from "../../../lib/format";
import {
  announceChatLaunchClosed,
  consumeChatLaunchDraftRestore,
  queueChatLaunchDraftRestore,
  type ChatLaunchClosedNotice,
  type ChatLaunchDraftRestoreRequest,
} from "./chatLaunchDraftRestore";
import { requireChatPin } from "../chatMachinePin";
import { CLOUD_COMPUTER_SLEEPING_CODE } from "../../../../../../account-directory/src/cloud/contract";
import { CLOUD_WAKE_WAIT_MS } from "../../../../shared/adeCloud";
import { BRAND } from "../../../../shared/brand";
import type { ChatLaunchLocalRecord } from "../../../state/chatLaunchStore";

/**
 * Every button a launch surface offers (thread card, slide-out, sidebar) goes
 * through here, so each action behaves identically wherever it is pressed and
 * always targets the machine that owns the launch.
 */

function pinFor(launchId: string): OpenProjectBinding | null {
  return getChatLaunchEntry(launchId)?.binding ?? getChatLaunchLocalRecord(launchId)?.pin ?? null;
}

function applyResult(launchId: string, snapshot: ChatLaunchSnapshot | null | undefined): void {
  if (!snapshot || snapshot.launchId !== launchId) return;
  applyChatLaunchSnapshot(pinFor(launchId), snapshot);
}

/** Codes a runtime (or the web client's command layer) uses for "I don't serve that action". */
const UNSUPPORTED_ACTION_CODES = new Set(["unsupported_action", "unknown_action"]);

/**
 * True when a runtime rejected `chat.startLaunch` because it predates it (an
 * older paired machine). The launching composer then runs its own legacy
 * create-lane chain for that one launch instead of showing a failed card.
 *
 * Only "the action does not exist" counts: a brain's coded
 * `action_not_callable` / `action_not_exposed` (behind the runtime RPC
 * wrapper), a JSON-RPC `Unknown ADE action`, or the web client finding no
 * command descriptor. Any other rejection is a real failure of a launch the
 * host does support, and shows on the card.
 */
export function isChatLaunchUnsupportedError(error: unknown): boolean {
  if (isUnsupportedAdeActionError(error)) return true;
  const parsed = parseCodedErrorMessage(error);
  if (parsed.code && UNSUPPORTED_ACTION_CODES.has(parsed.code)) return true;
  return isUnknownAdeActionMessage(parsed.message) || isUnavailableOnConnectedHostMessage(parsed.message);
}

export type StartChatLaunchOutcome = "started" | "failed" | "unsupported";

/** The computer refused the start because it is going to sleep (`computer_sleeping`): nothing was made there. */
function refusedForSleep(error: unknown): boolean {
  return parseCodedErrorMessage(error).code === CLOUD_COMPUTER_SLEEPING_CODE;
}

const SLEEPING_LAUNCH_RETRY_MS = 4_000;
/**
 * How long a start refused for the sleep keeps trying. A Linux computer wakes
 * in seconds once it slept; a DAEX Cloud Mac first saves its drive and ends its
 * session, then starts a new one ("in a minute or two"), so the wait covers that.
 */
const SLEEPING_LAUNCH_WAIT_MS = Math.max(CLOUD_WAKE_WAIT_MS, 5 * 60_000);

/**
 * A start a DAEX Cloud computer refused because it is going to sleep: wait for
 * the sleep (on a Mac, the stop) to end and the computer to wake through the
 * account, which the reconnect asks for, then send the same start again,
 * until it lands or `SLEEPING_LAUNCH_WAIT_MS` runs out. The wake does not stop
 * the sleep that is under way: the server sleeps the computer, and the start
 * lands after its wake. Out of time, the launch fails with a sentence that says
 * so, and its card keeps Retry. The launch id is the same in every start,
 * and the computer answers a start whose launch it already holds with that
 * launch (`chatLaunchService.start`): a start that did land, a Retry, or
 * another window's start never makes a second chat or lane.
 */
async function startAfterCloudWake(
  launchId: string,
  record: ChatLaunchLocalRecord,
  api: NonNullable<typeof window.ade.chatLaunch>,
  firstError: unknown,
): Promise<ChatLaunchSnapshot> {
  // Loaded on use: a static import closes an import cycle through the saved chats.
  const [{ isCloudPin, cloudConnectionMachineKey }, { projectPinOnMachine }] = await Promise.all([
    import("../../../state/cloudSavedChats"),
    import("../../../lib/machineConnect"),
  ]);
  const pin = record.pin;
  const machineKey = isCloudPin(pin) ? cloudConnectionMachineKey(pin.targetId) : null;
  if (!isCloudPin(pin) || !machineKey) throw firstError;
  const name = pin.runtimeName || BRAND.CLOUD_NAME;
  showToast({ title: `Waking ${name}…`, message: "It was going to sleep. The launch starts once it is awake. Cancel the launch to stop waiting.", tone: "info" });
  // The card says so too, and its Cancel stops this wait (`cancelChatLaunch`).
  setChatLaunchWakeWait(launchId, `Waking ${name}…`);
  const cancelled = (): boolean => {
    const entry = getChatLaunchEntry(launchId);
    return !entry || entry.snapshot.phase === "cancelled";
  };
  const deadline = Date.now() + SLEEPING_LAUNCH_WAIT_MS;
  let lastError = firstError;
  try {
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, SLEEPING_LAUNCH_RETRY_MS));
      if (cancelled()) throw new Error("The launch was cancelled.");
      let woken: OpenProjectBinding | null;
      try {
        woken = (await projectPinOnMachine(machineKey, { projectId: pin.projectId, rootPath: pin.rootPath, originUrl: pin.gitOriginUrl ?? null })).pin;
      } catch (error) {
        // Still going to sleep, or waking: the link is closed meanwhile.
        lastError = error;
        continue;
      }
      if (!woken) throw firstError;
      // Cancelled while the computer woke: nothing goes to it.
      if (cancelled()) throw new Error("The launch was cancelled.");
      let started: ChatLaunchSnapshot;
      try {
        started = await api.start(record.args, woken);
      } catch (error) {
        // A start that failed may still have landed (a timeout): a cancel meanwhile goes to the woken computer too.
        if (cancelled()) await api.cancel({ launchId }, woken).catch(() => undefined);
        if (!refusedForSleep(error)) throw error;
        lastError = error;
        continue;
      }
      // Cancelled while the start was out: the card's cancel went to the sleeping computer,
      // so the woken one, which took the start, gets it now (the same launch id).
      if (cancelled()) {
        await api.cancel({ launchId }, woken).catch(() => undefined);
        throw new Error("The launch was cancelled.");
      }
      return started;
    }
  } finally {
    setChatLaunchWakeWait(launchId, null);
  }
  const reason = lastError instanceof Error && lastError.message && !refusedForSleep(lastError) ? ` (${lastError.message})` : "";
  throw new Error(`${name} went to sleep before this launch could start, and it is not awake yet${reason}. Nothing was started. Retry once it is awake.`);
}

/**
 * Send (or re-send) this window's `start` for a launch it registered. Never
 * awaited by the launching composer: the UI has already moved on. With
 * `onUnsupported`, a runtime that does not know the action drops the launch
 * (card and sidebar row) and hands it back to the caller instead of failing.
 */
export function startChatLaunch(
  launchId: string,
  options: { onUnsupported?: (() => void) | null } = {},
): Promise<StartChatLaunchOutcome> {
  const record = getChatLaunchLocalRecord(launchId);
  if (!record) return Promise.resolve("failed");
  const api = window.ade?.chatLaunch;
  const fail = (error: unknown): StartChatLaunchOutcome => {
    if (options.onUnsupported && (!api || isChatLaunchUnsupportedError(error))) {
      const snapshot = getChatLaunchEntry(launchId)?.snapshot ?? null;
      removeChatLaunch(launchId);
      forgetChatLaunchLocalRecord(launchId);
      if (snapshot) announceChatLaunchClosed(closedNoticeFor(snapshot));
      options.onUnsupported();
      return "unsupported";
    }
    markChatLaunchStartFailed(launchId, error);
    return "failed";
  };
  if (!api) return Promise.resolve(fail(new Error("New-lane launches are not available in this window.")));
  let request: Promise<ChatLaunchSnapshot>;
  try {
    request = api.start(record.args, requireChatPin(record.pin));
  } catch (error) {
    return Promise.resolve(fail(error));
  }
  return Promise.resolve(request)
    // Refused by a computer going to sleep: the launch waits for its wake, it does not fail.
    .catch((error: unknown) => (refusedForSleep(error) ? startAfterCloudWake(launchId, record, api, error) : Promise.reject(error)))
    .then(
      (snapshot): StartChatLaunchOutcome => {
        applyResult(launchId, snapshot);
        return "started";
      },
      fail,
    );
}

export async function retryChatLaunch(launchId: string): Promise<void> {
  const entry = getChatLaunchEntry(launchId);
  if (!entry) return;
  if (entry.startError != null && !entry.hostSeen) {
    resetChatLaunchStartFailure(launchId);
    await startChatLaunch(launchId);
    return;
  }
  applyResult(launchId, await window.ade.chatLaunch.retry({ launchId }, requireChatPin(pinFor(launchId))));
}

/** Start the agent now; also "Start anyway" after an environment failure. */
export async function startChatLaunchNow(launchId: string): Promise<void> {
  applyResult(launchId, await window.ade.chatLaunch.startNow({ launchId }, requireChatPin(pinFor(launchId))));
}

function closedNoticeFor(snapshot: ChatLaunchSnapshot): ChatLaunchClosedNotice {
  return { launchId: snapshot.launchId, sessionId: snapshot.sessionId, kind: snapshot.kind };
}

function restoreRequestFor(launchId: string, snapshot: ChatLaunchSnapshot): ChatLaunchDraftRestoreRequest {
  return {
    launchId,
    kind: snapshot.kind,
    draftSnapshot: getChatLaunchLocalRecord(launchId)?.draftSnapshot ?? null,
    prompt: {
      text: snapshot.prompt.text,
      attachments: snapshot.prompt.attachments,
    },
  };
}

/** The host refuses because the agent is already running. The launch stays. */
function cancelWasRefused(error: unknown): boolean {
  return /already started/i.test(extractError(error));
}

/**
 * Cancel (while running) or Delete (after a failure): the host removes the
 * lane it made — worktree, local and remote branch — and the chat. The tab
 * closes, Work shows the draft again, and the prompt goes back into it.
 */
export async function cancelChatLaunch(launchId: string, options: { restorePrompt?: boolean; deleteComputer?: boolean } = {}): Promise<void> {
  const entry = getChatLaunchEntry(launchId);
  if (!entry) return;
  const snapshot = entry.snapshot;
  const restorePrompt = options.restorePrompt ?? true;
  const restore = restorePrompt ? restoreRequestFor(launchId, snapshot) : null;
  // The prompt goes back now. The host cancel waits out an in-flight fetch,
  // and the composer must not stay empty for that. The tab stays until the
  // host accepts: a refusal means the agent is already running, and closing
  // its tab would leave that prompt free to send a second time.
  if (restore) queueChatLaunchDraftRestore(restore);
  const closeTab = () => announceChatLaunchClosed(closedNoticeFor(snapshot), restore);
  try {
    // Waiting here for a sleeping DAEX Cloud computer (`startAfterCloudWake`): the host never took it either.
    if (!entry.hostSeen && (entry.startError != null || entry.waitingForWake)) {
      // The host never accepted it. Cancel anyway in case a timed-out start did
      // land, but never let that block removing the card.
      if (entry.binding) void window.ade?.chatLaunch?.cancel({ launchId }, entry.binding).catch(() => undefined);
      removeChatLaunch(launchId);
      closeTab();
      return;
    }
    // The host's cancelled snapshot can land before this call answers: it is this window's cancel, not another device's.
    noteChatLaunchCancelHere(launchId);
    // `deleteComputer` only after the person saw that someone used its DAEX Cloud computer: without it, such a computer stays.
    const cancelled = await window.ade.chatLaunch.cancel({ launchId, ...(options.deleteComputer ? { deleteComputer: true } : {}) }, requireChatPin(entry.binding));
    applyResult(launchId, cancelled);
    closeTab();
    // Its DAEX Cloud computer is deleted with it: the machine lists stop naming it now. One the cancel kept
    // (someone used it) is still named on the answer, and stays listed.
    if (snapshot.cloud?.instanceId && !cancelled?.cloud?.instanceId) forgetCloudLaneComputer(snapshot.cloud.instanceId, snapshot.cloud.machineKey ?? null);
    // The card goes with the cancel: what a sign-in wait cost (the server's end note) shows here instead.
    const endNote = cancelled?.cloud?.endNote?.trim();
    if (endNote) showToast({ title: snapshot.kind === "lane" ? "Lane cancelled" : "Chat cancelled", message: endNote, tone: "info" });
  } catch (error) {
    noteChatLaunchCancelHere(launchId, true);
    if (cancelWasRefused(error)) consumeChatLaunchDraftRestore(launchId);
    throw error;
  } finally {
    // Drop the local record only after the host has been told. Forgetting it
    // first would strand a CLI launch whose cancel never landed: the driver
    // would no longer have the command to start.
    if (!getChatLaunchEntry(launchId) || getChatLaunchEntry(launchId)?.snapshot.phase === "cancelled") {
      forgetChatLaunchLocalRecord(launchId);
    }
  }
}

/* ── Queued messages ──────────────────────────────────────────────────────
   A message typed into a launching chat. The host cannot take it before it
   has accepted the launch (`queueMessage` answers "Launch not found"), so
   until the entry is host-seen it waits here — its bubble already in the
   thread — and goes out right after `start` lands. Every message of a launch
   goes through one chain, so they reach the host in the order they were
   typed whether or not they had to wait. */

const LAUNCH_GONE_MESSAGE = "This launch was cancelled before the message could be sent.";
const LAUNCH_NOT_FOUND_MESSAGE = "Launch not found.";

/** Tail of each launch's send chain. */
const queueChains = new Map<string, Promise<unknown>>();

/** Resolves once the host has accepted the launch; rejects if the launch goes away first. */
function whenHostAccepted(launchId: string): Promise<void> {
  const settled = (): boolean | null => {
    const entry = chatLaunchStore.getState().entries[launchId];
    if (!entry || entry.snapshot.phase === "cancelled") return false;
    return entry.hostSeen ? true : null;
  };
  const now = settled();
  if (now === true) return Promise.resolve();
  if (now === false) return Promise.reject(new Error(LAUNCH_GONE_MESSAGE));
  return new Promise((resolve, reject) => {
    const unsubscribe = chatLaunchStore.subscribe(() => {
      const next = settled();
      if (next == null) return;
      unsubscribe();
      if (next) resolve();
      else reject(new Error(LAUNCH_GONE_MESSAGE));
    });
  });
}

/**
 * Whether the host kept the issues a queued message carried. A current host
 * says so on every snapshot (`keepsIssueContext`) and forwards them on every
 * path, queued or sent straight to the chat. An older host drops them and
 * still takes the words, so the caller keeps the issues in the composer.
 */
export function hostKeptQueuedIssueContext(
  snapshot: Pick<ChatLaunchSnapshot, "keepsIssueContext">,
  sent: { contextAttachments?: AgentChatContextAttachment[] },
): boolean {
  return !sent.contextAttachments?.length || snapshot.keepsIssueContext === true;
}

/**
 * A message typed while the lane is still being set up (or while earlier
 * queued messages still wait for delivery); the host sends them in order once
 * the agent runs. Resolves when the host has the message, with whether it
 * kept the message's issues (`hostKeptQueuedIssueContext`). On rejection the
 * bubble is gone and the caller puts the text back in the composer.
 */
export function queueChatLaunchMessage(
  launchId: string,
  message: {
    text: string;
    displayText?: string | null;
    attachments?: AgentChatFileRef[];
    contextAttachments?: AgentChatContextAttachment[];
  },
): Promise<{ issueContextKept: boolean }> {
  const clientSendId = newClientSendId();
  const optimisticId = `local:${clientSendId}`;
  const queued = toQueuedMessage(message, { id: optimisticId, createdAt: new Date().toISOString() });
  appendOptimisticQueuedMessage(launchId, queued);
  const send = async (): Promise<{ issueContextKept: boolean }> => {
    await whenHostAccepted(launchId);
    const { id: _id, createdAt: _createdAt, ...fields } = queued;
    const snapshot = await window.ade.chatLaunch.queueMessage({ launchId, ...fields, clientSendId }, requireChatPin(pinFor(launchId)));
    // An older host answers an unknown launch with null instead of throwing.
    if (!snapshot) throw new Error(LAUNCH_NOT_FOUND_MESSAGE);
    // The host's copy (its own id) replaces the stand-in.
    removeOptimisticQueuedMessage(launchId, optimisticId);
    applyResult(launchId, snapshot);
    return { issueContextKept: hostKeptQueuedIssueContext(snapshot, message) };
  };
  const previous = queueChains.get(launchId) ?? Promise.resolve();
  // An earlier message failing must not stop this one from being tried.
  const delivery = previous.catch(() => undefined).then(send);
  const tail = delivery.catch(() => undefined);
  queueChains.set(launchId, tail);
  void tail.then(() => {
    if (queueChains.get(launchId) === tail) queueChains.delete(launchId);
  });
  return delivery.catch((error: unknown) => {
    removeOptimisticQueuedMessage(launchId, optimisticId);
    throw error;
  });
}
