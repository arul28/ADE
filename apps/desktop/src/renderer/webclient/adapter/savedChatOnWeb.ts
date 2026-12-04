import { accountProjectOrigins } from "../../../shared/accountProject";
import { CloudApiError } from "../../../shared/cloudApiClient";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import { AdeExpectedError } from "../../../shared/expectedError";
import {
  computerGoneByOwnRead,
  readSavedChatAccount,
  SAVED_CHAT_NO_REPOSITORY_MESSAGE,
  SAVED_CHAT_OPEN_FAILED_MESSAGE,
  type SavedChatCopy,
  type SavedChatRouteDependencies,
} from "../../../shared/savedChatRoute";
import type { BrowserAccountClient } from "../account/client";
import { webAccountCloudApi } from "../account/cloudApi";
import { requestWebAppNavigation } from "./appNavigation";

/**
 * ADE Web's half of the shared saved-chat route (`openOnMachineOrSavedCopy`),
 * for its Activity rows and for a chat link: the account reads, and the open
 * from a saved copy. Reads only; nothing pairs or wakes.
 */

/**
 * The route's account reads: a machine's saved chats, then the computer's own
 * read. `onReadFailed` hears a saved chats read that could not answer, which
 * the route itself takes as "no answer".
 */
export function webSavedChatReads(
  accountClient: BrowserAccountClient,
  onReadFailed?: () => void,
): Pick<SavedChatRouteDependencies, "readAccount" | "computerGone"> {
  return {
    // The account client only when a read runs: an online machine that pairs needs none.
    readAccount: (machineKey, chatId) => {
      const api = webAccountCloudApi(accountClient);
      return api
        ? readSavedChatAccount(machineKey, chatId, {
          listSavedChats: (args) => api.savedChats(args).catch(() => {
            onReadFailed?.();
            return null;
          }),
          // The chat itself follows a move to a new computer; one part is enough.
          readSavedChat: async (key, id) => (await api.savedChat({ machineKey: key, chatId: id, limit: 1 }).catch(() => {
            onReadFailed?.();
            return null;
          }))?.chat ?? null,
        })
        : Promise.resolve({ copy: null, computerDeleted: null, instanceId: null });
    },
    computerGone: (machineKey, instanceId) => {
      const api = webAccountCloudApi(accountClient);
      return api ? computerGoneByOwnRead(machineKey, instanceId, {
        // The web keeps no computer list: the computer's own read answers.
        liveComputerListed: () => false,
        savedSessionInstanceId: async (key) => {
          const named = ((await api.savedSessions({ machineKey: key }).catch(() => null))?.sessions ?? []).filter((row) => row.instanceId);
          named.sort((a, b) => b.updatedAt - a.updatedAt);
          return named[0]?.instanceId ?? null;
        },
        ownRead: async (instanceId) => {
          try {
            return await api.computer(instanceId);
          } catch (error) {
            return error instanceof CloudApiError && error.status === 404 ? null : undefined;
          }
        },
      }) : Promise.resolve(null);
    },
  };
}

/**
 * Open a chat from its saved copy, with its resting banner, by the app's own
 * account-project route (the desktop's too): the repository's ADE Cloud tab
 * opens (in place when the tab shows it already), the chat opens once its
 * copy lists, and a copy that never lists says so, with Retry.
 */
export async function openSavedChatOnWeb(
  accountClient: BrowserAccountClient,
  copy: SavedChatCopy,
  options: { laneId?: string | null; source: string },
): Promise<void> {
  const projectKey = normalizeGitRemoteIdentity(copy.projectKey);
  const list = await accountClient.readAccountProjects().catch(() => null);
  const project = list?.state === "ready" && projectKey
    ? list.projects.find((entry) => accountProjectOrigins(entry).includes(projectKey)) ?? null
    : null;
  if (!project) {
    // Only a list the account answered can say the repository isn't there.
    throw list?.state === "ready"
      ? new AdeExpectedError(SAVED_CHAT_NO_REPOSITORY_MESSAGE, "user")
      : new Error(SAVED_CHAT_OPEN_FAILED_MESSAGE);
  }
  requestWebAppNavigation({
    target: {
      kind: "account-project",
      accountProjectId: project.id,
      name: project.name,
      reason: "no-copy",
      sessionId: copy.chatId,
      laneId: copy.laneId ?? options.laneId ?? null,
      savedCopy: true,
      projectKey,
    },
    source: options.source,
  });
}
