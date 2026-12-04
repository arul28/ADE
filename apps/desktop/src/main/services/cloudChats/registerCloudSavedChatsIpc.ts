/**
 * Saved chats (ADE Cloud), reading a computer's copy from the account server
 * while the computer can't answer. Account-level, so no pin; `null` is "couldn't
 * ask", which a caller treats as "keep what you have".
 */

import { ipcMain } from "electron";

import { IPC } from "../../../shared/ipc";
import type {
  CloudSavedChatDeleteArgs,
  CloudSavedChatList,
  CloudSavedChatPage,
  CloudSavedChatReadArgs,
  CloudSavedChatRow,
  CloudSavedChatsListArgs,
  CloudSavedChatProofArgs,
  CloudSavedChatProofResult,
  CloudSavedLaneDeleteArgs,
  CloudSavedChatsSettleArgs,
  CloudSavedChatsSettleResult,
} from "../../../shared/cloudSavedChats";
import { savedChatProofResultOf } from "../../../shared/cloudSavedChats";
import { createCloudApiClient } from "../../../shared/cloudApiClient";
import { getSharedAccountAuthService, getSharedAccountDirectoryBaseUrl } from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import { cloudAccessDepsFor, cloudServerFor, DESKTOP_CLOUD_TOKEN_WAIT_MS } from "../adeCloud/cloudAccess";
import { CloudProviderError } from "../adeCloud/cloudProvider";
import { isTrustedAdeRendererSenderOrWarn } from "../ipc/trustedRendererSender";
import type { Logger } from "../logging/logger";
import { BRAND } from "../../../shared/brand";

/** The account reads main itself makes (an Activity row whose computer can't answer). */
export type CloudSavedChatsReader = {
  listSavedChats(args: CloudSavedChatsListArgs): Promise<CloudSavedChatList | null>;
  /** One saved chat's row, read through the chat itself (it follows a move); null when not saved or no answer. */
  readSavedChatRow(machineKey: string, chatId: string): Promise<CloudSavedChatRow | null>;
  /** The computer id the newest of this machine's saved CLI and shell copies names (a read, no wake); null when none or no answer. */
  savedSessionInstanceId(machineKey: string): Promise<string | null>;
};

export function registerCloudSavedChatsIpc(args: { logger: Logger }): CloudSavedChatsReader {
  const { logger } = args;
  const credentials = cloudAccessDepsFor({
    account: () => getSharedAccountAuthService(),
    directoryBaseUrl: () => getSharedAccountDirectoryBaseUrl(),
    logger,
    onDirectoryUnavailable: (error) => logger.warn("cloud.saved_chats_directory_unavailable", { error: error instanceof Error ? error.name : "unknown" }),
    tokenWaitMs: DESKTOP_CLOUD_TOKEN_WAIT_MS,
  });

  /** Runs one saved-chat read; null when it couldn't be asked. */
  const read = async <T>(run: (server: NonNullable<ReturnType<typeof cloudServerFor>>) => Promise<T>): Promise<T | null> => {
    const server = cloudServerFor(credentials);
    if (!server) return null;
    try {
      return await run(server);
    } catch (error) {
      logger.warn("cloud.saved_chats_request_failed", { error: error instanceof Error ? error.name : "unknown" });
      return null;
    }
  };

  ipcMain.handle(IPC.cloudSavedChatsList, async (event, arg: CloudSavedChatsListArgs): Promise<CloudSavedChatList | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsList)) return null;
    return await read((server) => server.listSavedChats(arg ?? {}));
  });

  ipcMain.handle(IPC.cloudSavedChatsRead, async (event, arg: CloudSavedChatReadArgs): Promise<CloudSavedChatPage | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsRead)) return null;
    if (!arg?.machineKey || !arg.chatId) return null;
    return await read((server) => server.readSavedChat(arg));
  });

  // One picture a saved chat cited, from the account with no wake. The renderer names the chat by its own
  // saved copy (`savedChatLocation`), never the tab's machine; an account read, so no pin.
  ipcMain.handle(IPC.cloudSavedChatsReadProof, async (event, arg: CloudSavedChatProofArgs): Promise<CloudSavedChatProofResult | null> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsReadProof)) return null;
    if (typeof arg?.machineKey !== "string" || typeof arg.chatId !== "string" || typeof arg.artifactId !== "string") return null;
    if (!arg.machineKey || !arg.chatId || !arg.artifactId) return null;
    const baseUrl = credentials.signedIn() ? credentials.directoryBaseUrl() : null;
    if (!baseUrl) return null;
    try {
      const proof = await createCloudApiClient({ baseUrl, accessToken: credentials.accessToken })
        .savedChatProof(arg.machineKey, arg.chatId, arg.artifactId);
      return proof ? savedChatProofResultOf(proof) : null;
    } catch (error) {
      // Thrown, not null: "none saved" is remembered, a failed read is not.
      logger.warn("cloud.saved_chat_proof_read_failed", { error: error instanceof Error ? error.name : "unknown" });
      throw new Error(`${BRAND.NAME} couldn't read the saved proof.`);
    }
  });

  ipcMain.handle(IPC.cloudSavedChatsDelete, async (event, arg: CloudSavedChatDeleteArgs): Promise<void> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsDelete)) return;
    const deleted = arg?.machineKey && arg.chatId
      ? await read(async (server) => { await server.deleteSavedChat(arg); return true; })
      : null;
    if (!deleted) throw new Error("This saved chat can't be deleted right now.");
  });

  ipcMain.handle(IPC.cloudSavedChatsDeleteLane, async (event, arg: CloudSavedLaneDeleteArgs): Promise<void> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsDeleteLane)) return;
    if (!arg?.machineKey || !arg.laneId) throw new Error("This lane's saved data can't be deleted right now.");
    const server = cloudServerFor(credentials);
    if (!server) throw new Error("This lane's saved data can't be deleted right now.");
    try {
      await server.deleteSavedChatsForLane(arg);
    } catch (error) {
      if (error instanceof CloudProviderError && error.status === 404) {
        throw new Error("Saved lane delete route not found (404).");
      }
      logger.warn("cloud.saved_chats_delete_lane_failed", { error: error instanceof Error ? error.name : "unknown" });
      throw new Error("This lane's saved data can't be deleted right now.");
    }
  });

  ipcMain.handle(IPC.cloudSavedChatsSettle, async (event, arg: CloudSavedChatsSettleArgs): Promise<CloudSavedChatsSettleResult> => {
    if (!isTrustedAdeRendererSenderOrWarn(event, logger, IPC.cloudSavedChatsSettle)) {
      throw new Error("Untrusted renderer.");
    }
    if (!arg?.machineKey || !Array.isArray(arg.chatIds) || typeof arg.settled !== "boolean") {
      throw new Error("These saved chats can't be updated right now.");
    }
    const server = cloudServerFor(credentials);
    if (!server) throw new Error("These saved chats can't be updated right now.");
    try {
      return await server.settleSavedChats(arg);
    } catch (error) {
      logger.warn("cloud.saved_chats_settle_failed", { error: error instanceof Error ? error.name : "unknown" });
      throw new Error(error instanceof CloudProviderError && error.message ? error.message : "These saved chats can't be updated right now.");
    }
  });

  return {
    listSavedChats: (listArgs) => read((server) => server.listSavedChats(listArgs)),
    // One part is enough: only the row is wanted.
    readSavedChatRow: async (machineKey, chatId) => (await read((server) => server.readSavedChat({ machineKey, chatId, limit: 1 })))?.chat ?? null,
    savedSessionInstanceId: async (machineKey) => {
      const baseUrl = credentials.signedIn() ? credentials.directoryBaseUrl() : null;
      if (!baseUrl) return null;
      try {
        const list = await createCloudApiClient({ baseUrl, accessToken: credentials.accessToken }).savedSessions({ machineKey });
        // The newest copy's computer: a lane that moved keeps its machine key.
        const named = (list?.sessions ?? []).filter((row) => row.instanceId);
        named.sort((a, b) => b.updatedAt - a.updatedAt);
        return named[0]?.instanceId ?? null;
      } catch (error) {
        logger.warn("cloud.saved_sessions_request_failed", { error: error instanceof Error ? error.name : "unknown" });
        return null;
      }
    },
  };
}
