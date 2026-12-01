import { BRAND } from "./brand";
import type { CloudSavedChatList, CloudSavedChatRow, CloudSavedChatsListArgs } from "./cloudSavedChats";
import { AdeExpectedError } from "./expectedError";
import { sameMachineKey } from "./machineAddress";

/** A chat's saved copy on the account, enough to open it with its resting banner. */
export type SavedChatCopy = {
  machineKey: string;
  chatId: string;
  laneId: string | null;
  projectKey: string | null;
};

/**
 * What a machine's saved chats say about a chat whose computer may be gone
 * (reads only, no wake). `computerDeleted` is the server's own answer on the
 * rows (it lets a live computer with the same machine key win): true deleted,
 * false when it exists or no ADE Cloud computer saved them, null when no row
 * says. A machine list that leaves the computer out is never asked: a list
 * can be capped or late, and a live computer missing from it still pairs.
 */
export type SavedChatAccountRead = {
  copy: SavedChatCopy | null;
  computerDeleted: boolean | null;
  /** The computer id the newest saved chat names, for the computer's own read after a failed pair. */
  instanceId: string | null;
};

export type SavedChatAccountReadDependencies = {
  listSavedChats(args: CloudSavedChatsListArgs): Promise<CloudSavedChatList | null>;
  /**
   * The chat itself (one part of its transcript), which follows a move: a
   * chat continued on a new computer answers under its new machine key.
   * Null when it isn't saved or couldn't be read.
   */
  readSavedChat?(machineKey: string, chatId: string): Promise<CloudSavedChatRow | null>;
};

export type ComputerOwnReadDependencies = {
  /** A computer list read lately names a live computer with this machine key (a move keeps the key). */
  liveComputerListed(machineKey: string): boolean;
  /** The computer id the newest of this machine's saved CLI and shell copies names; null when none. */
  savedSessionInstanceId(machineKey: string): Promise<string | null>;
  /** The computer's own read: its status, null when it answers 404, undefined when it couldn't ask. */
  ownRead(instanceId: string): Promise<{ status: string } | null | undefined>;
};

/** A machine's saved chats are read in pages of this many, at most this many pages, to find one chat. */
const SAVED_CHAT_PAGE_SIZE = 200;
const SAVED_CHAT_PAGES = 3;

/**
 * A machine's saved chats, read for one chat: its saved copy, the server's
 * own answer about the machine's computer, and the newest computer id they
 * name. One page when the chat is on it (or no chat is asked for).
 */
export async function readSavedChatAccount(
  machineKey: string,
  chatId: string | null,
  deps: SavedChatAccountReadDependencies,
): Promise<SavedChatAccountRead> {
  let copy: SavedChatCopy | null = null;
  // Undefined until a row says; null is "no ADE Cloud computer saved it" (a
  // lane that moved to one of the person's own machines): not a deleted one.
  let state: "exists" | "deleted" | null | undefined;
  let newest: { instanceId: string; updatedAt: number } | null = null;
  let cursor: string | null = null;
  for (let page = 0; page < SAVED_CHAT_PAGES; page += 1) {
    const list = await deps.listSavedChats({ machineKey, limit: SAVED_CHAT_PAGE_SIZE, cursor });
    for (const row of list?.chats ?? []) {
      if (state === undefined && row.computer !== undefined) state = row.computer?.state ?? null;
      if (row.instanceId && (!newest || row.updatedAt > newest.updatedAt)) newest = { instanceId: row.instanceId, updatedAt: row.updatedAt };
      if (chatId && row.chatId === chatId) {
        copy = { machineKey: row.machineKey, chatId: row.chatId, laneId: row.laneId ?? null, projectKey: row.projectKey ?? null };
      }
    }
    if (copy || !chatId || !list?.nextCursor) break;
    cursor = list.nextCursor;
  }
  // A chat continued on a new computer moved its saved copy to that
  // computer's machine key, and the list under the old key no longer has it.
  if (chatId && !copy && deps.readSavedChat) {
    const row = await deps.readSavedChat(machineKey, chatId).catch(() => null);
    if (row) copy = { machineKey: row.machineKey, chatId: row.chatId, laneId: row.laneId ?? null, projectKey: row.projectKey ?? null };
  }
  return { copy, computerDeleted: state === undefined ? null : state === "deleted", instanceId: newest?.instanceId ?? null };
}

/**
 * Whether the machine's computer answers its own read as gone (404 or
 * `deleted`), by the newest id its saved chats or CLI copies name; false when
 * a recent list names a live computer with the key, null when it can't say.
 * Only for the sentence after a failed pair, never to skip one: the id can be
 * an older computer's when a lane moved and kept its machine key.
 */
export async function computerGoneByOwnRead(
  machineKey: string,
  instanceId: string | null,
  deps: ComputerOwnReadDependencies,
): Promise<boolean | null> {
  if (deps.liveComputerListed(machineKey)) return false;
  const id = instanceId ?? await deps.savedSessionInstanceId(machineKey);
  if (!id) return null;
  const found = await deps.ownRead(id);
  return found === undefined ? null : found === null || found.status === "deleted";
}

export type SavedChatRouteDependencies = {
  readAccount(machineKey: string, chatId: string | null): Promise<SavedChatAccountRead>;
  /** `computerGoneByOwnRead`, after a failed pair when the saved chats didn't say. */
  computerGone(machineKey: string, instanceId: string | null): Promise<boolean | null>;
  openOnMachine(): Promise<void>;
  openSavedChat(copy: SavedChatCopy): Promise<void>;
  /** The repository on its ADE Cloud tab when the copy's computer is asleep; true when it opened. */
  openAsleepOnAdeCloud?(error: unknown): Promise<boolean>;
};

export const SAVED_CHAT_MACHINE_GONE_MESSAGE = `The computer this ran on is no longer on your ${BRAND.NAME} account, so it can't be opened.`;
export const SAVED_CHAT_NO_REPOSITORY_MESSAGE = `${BRAND.NAME} couldn't find this chat's repository in your account, so it can't show the saved chat.`;
export const SAVED_CHAT_OPEN_FAILED_MESSAGE = `${BRAND.NAME} couldn't open the saved chat. Try again in a moment.`;

const NO_ANSWER: SavedChatAccountRead = { copy: null, computerDeleted: null, instanceId: null };

/** An answer, not a defect: Sentry keeps it out of issues. */
const machineGone = () => new AdeExpectedError(SAVED_CHAT_MACHINE_GONE_MESSAGE, "user");

/**
 * Open a chat on its machine, or from its saved copy when the machine can't
 * answer. One rule for the desktop's Activity, its deeplinks and the web:
 *
 * - `checkFirst` (the machine is not connected): when the machine's saved
 *   chats name its computer deleted, the chat opens from its saved copy and
 *   nothing pairs; with no saved copy the open ends in a plain "gone" answer.
 * - Otherwise it pairs as before. A failed pair opens the saved copy when
 *   there is one (an asleep or unreachable computer: the resting banner),
 *   else the asleep repository on ADE Cloud. Else, when the computer's own
 *   read answers gone, the "gone" sentence; else the pair's own error.
 */
export async function openOnMachineOrSavedCopy(
  target: { machineKey: string | null; chatId: string | null; checkFirst: boolean },
  deps: SavedChatRouteDependencies,
): Promise<void> {
  const machineKey = target.machineKey?.trim() ?? "";
  const readAccount = (): Promise<SavedChatAccountRead> => (
    machineKey ? deps.readAccount(machineKey, target.chatId).catch(() => NO_ANSWER) : Promise.resolve(NO_ANSWER)
  );
  let read: SavedChatAccountRead | undefined;
  if (target.checkFirst && machineKey) {
    read = await readAccount();
    // The chat moved to a new computer: it opens where it lives now, and
    // nothing pairs with the computer it left.
    if (read.copy && !sameMachineKey(read.copy.machineKey, machineKey)) return deps.openSavedChat(read.copy);
    if (read.computerDeleted === true) {
      if (read.copy) return deps.openSavedChat(read.copy);
      throw machineGone();
    }
  }
  try {
    await deps.openOnMachine();
  } catch (error) {
    read ??= await readAccount();
    if (read.copy) return deps.openSavedChat(read.copy);
    if (read.computerDeleted === true) throw machineGone();
    if (await deps.openAsleepOnAdeCloud?.(error)) return;
    if (read.computerDeleted === null && machineKey
      && await deps.computerGone(machineKey, read.instanceId).catch(() => null) === true) throw machineGone();
    throw error;
  }
}

/** A window an open takes to show its result in; `opened` when the open made it. */
export type AttentionHostRef = { opened: boolean };

export type AttentionHostDependencies<H extends AttentionHostRef> = {
  /** An empty window to reuse, else a new one; null when none could be had. */
  acquire(): Promise<H | null>;
  alive(host: H): boolean;
  /** Closes a window this open made and never used. */
  close(host: H): void;
  /** The failure, in the window the open took: its sentence and a Retry that stay until closed. */
  showFailure(host: H, error: unknown): void;
};

/**
 * Runs one open of another machine's chat with the windows it takes. A
 * window it made and never used closes. When the open fails after it took a
 * window, that window stays and says why, with a Retry: no window closes by
 * itself on a failure, and the open resolves (the window has the sentence).
 * With no window taken, the failure goes back to the caller.
 */
export async function openInAttentionHost<H extends AttentionHostRef>(
  deps: AttentionHostDependencies<H>,
  run: (hosts: { take(): Promise<H | null>; keepSpare(host: H): void }) => Promise<void>,
): Promise<void> {
  let spare: H | null = null;
  let taken: H | null = null;
  const take = async (): Promise<H | null> => {
    const host = spare ?? await deps.acquire();
    spare = null;
    if (host) taken = host;
    return host;
  };
  // A window the open made but could not use waits for the next step.
  const keepSpare = (host: H) => {
    if (host.opened) spare = host;
  };
  try {
    await run({ take, keepSpare });
  } catch (error) {
    const host: H | null = taken;
    if (!host || !deps.alive(host)) throw error;
    if (spare === host) spare = null;
    deps.showFailure(host, error);
  } finally {
    const unused: H | null = spare;
    if (unused && deps.alive(unused)) deps.close(unused);
  }
}
