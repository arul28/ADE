import { BRAND } from "./brand";
import type { CloudSavedChatList, CloudSavedChatsListArgs } from "./cloudSavedChats";
import { AdeExpectedError } from "./expectedError";

/** A chat's saved copy on the account, enough to open it with its resting banner. */
export type SavedChatCopy = {
  machineKey: string;
  chatId: string;
  laneId: string | null;
  projectKey: string | null;
};

/**
 * What the account says about a chat whose computer may be gone (reads only,
 * no wake). `computerDeleted` is true only on a confirmed answer: the saved
 * chats' own `deleted` state, or the computer's own read (404 or `deleted`).
 * A machine list that leaves the computer out is never one: a list can be
 * capped or late, and a live computer missing from it still pairs.
 */
export type SavedChatAccountRead = {
  copy: SavedChatCopy | null;
  computerDeleted: boolean | null;
};

export type SavedChatAccountReadDependencies = {
  listSavedChats(args: CloudSavedChatsListArgs): Promise<CloudSavedChatList | null>;
  /** A computer list read lately names a live computer with this machine key (a move keeps the key). */
  liveComputerListed(machineKey: string): boolean;
  /** The computer id this machine's saved CLI and shell copies name; null when none. */
  savedSessionInstanceId(machineKey: string): Promise<string | null>;
  /** The computer's own read: its status, null when it answers 404, undefined when it couldn't ask. */
  ownRead(instanceId: string): Promise<{ status: string } | null | undefined>;
};

/** A machine's saved chats are read in pages of this many, at most this many pages, to find one chat. */
const SAVED_CHAT_PAGE_SIZE = 200;
const SAVED_CHAT_PAGES = 3;

/**
 * What the account says about a chat whose computer may be gone (reads, no
 * wake): its saved copy, and whether its ADE Cloud computer is confirmed
 * deleted. The saved chats answer first: the server marks each row with its
 * computer's state, and a live computer with the same machine key wins there.
 * With no row that says, a live computer on a recent list answers "not
 * deleted", else the computer's own read by an id its saved chats or CLI
 * copies name (404 or `deleted`). A machine list that leaves the computer out
 * is never asked.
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
  let instanceId: string | null = null;
  let cursor: string | null = null;
  for (let page = 0; page < SAVED_CHAT_PAGES; page += 1) {
    const list = await deps.listSavedChats({ machineKey, limit: SAVED_CHAT_PAGE_SIZE, cursor });
    for (const row of list?.chats ?? []) {
      if (state === undefined && row.computer !== undefined) state = row.computer?.state ?? null;
      instanceId ??= row.instanceId ?? null;
      if (chatId && row.chatId === chatId) {
        copy = { machineKey: row.machineKey, chatId: row.chatId, laneId: row.laneId ?? null, projectKey: row.projectKey ?? null };
      }
    }
    if (copy || !chatId || !list?.nextCursor) break;
    cursor = list.nextCursor;
  }
  if (state !== undefined) return { copy, computerDeleted: state === "deleted" };
  if (deps.liveComputerListed(machineKey)) return { copy, computerDeleted: false };
  instanceId ??= await deps.savedSessionInstanceId(machineKey);
  if (!instanceId) return { copy, computerDeleted: null };
  const found = await deps.ownRead(instanceId);
  return { copy, computerDeleted: found === undefined ? null : found === null || found.status === "deleted" };
}

export type SavedChatRouteDependencies = {
  readAccount(machineKey: string, chatId: string | null): Promise<SavedChatAccountRead>;
  openOnMachine(): Promise<void>;
  openSavedChat(copy: SavedChatCopy): Promise<void>;
  /** The repository on its ADE Cloud tab when the copy's computer is asleep; true when it opened. */
  openAsleepOnAdeCloud?(error: unknown): Promise<boolean>;
};

export const SAVED_CHAT_MACHINE_GONE_MESSAGE = `The computer this ran on is no longer on your ${BRAND.NAME} account, so it can't be opened.`;
export const SAVED_CHAT_NO_REPOSITORY_MESSAGE = `${BRAND.NAME} couldn't find this chat's repository in your account, so it can't show the saved chat.`;
export const SAVED_CHAT_OPEN_FAILED_MESSAGE = `${BRAND.NAME} couldn't open the saved chat. Try again in a moment.`;

const NO_ANSWER: SavedChatAccountRead = { copy: null, computerDeleted: null };

/**
 * Open a chat on its machine, or from its saved copy when the machine can't
 * answer. One rule for the desktop's Activity, its deeplinks and the web:
 *
 * - `checkFirst` (the machine is not connected): when the account confirms
 *   its computer deleted, the chat opens from its saved copy and nothing
 *   pairs; with no saved copy the open ends in a plain "gone" answer.
 * - Otherwise it pairs as before. A failed pair opens the saved copy when
 *   there is one (an asleep or unreachable computer: the resting banner),
 *   else the asleep repository on ADE Cloud, else it throws the pair's error.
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
    if (read.computerDeleted === true) {
      if (read.copy) return deps.openSavedChat(read.copy);
      // An answer, not a defect: Sentry keeps it out of issues.
      throw new AdeExpectedError(SAVED_CHAT_MACHINE_GONE_MESSAGE, "user");
    }
  }
  try {
    await deps.openOnMachine();
  } catch (error) {
    read ??= await readAccount();
    if (read.copy) return deps.openSavedChat(read.copy);
    if (read.computerDeleted === true) throw new AdeExpectedError(SAVED_CHAT_MACHINE_GONE_MESSAGE, "user");
    if (await deps.openAsleepOnAdeCloud?.(error)) return;
    throw error;
  }
}
