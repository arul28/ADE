import type {
  AgentChatEventHistorySnapshot,
  AgentChatOpenBundleArgs,
  AgentChatOpenBundleResult,
  OpenProjectBinding,
} from "../../../shared/types";
import { peekAgentChatSlashCommandsCache, seedAgentChatSlashCommandsCache } from "../../lib/agentChatSlashCommandsCache";
import { peekAiStatusCached, seedAiStatusCache } from "../../lib/aiDiscoveryCache";
import { peekProjectConfigCached, seedProjectConfigCache } from "../../lib/projectConfigCache";
import { isAccountAnsweredPin } from "../../../shared/adeCloud/binding";
import { isReadStillOwned, registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import { accountReadStamp } from "../../state/accountScopedStorage";

// Remote pins whose host brain rejected `chat.openBundle` as an unknown/unexposed
// action. Cleared on sign-out / account switch so a reconnected or upgraded brain
// is probed fresh.
const openBundleUnsupportedPinKeys = new Set<string>();

registerAccountOwnedCache("remoteChatOpenBundle", () => {
  openBundleUnsupportedPinKeys.clear();
});

const UNSUPPORTED_OPEN_BUNDLE_RE =
  /not callable|not exposed|not available|unsupported|unknown action/i;

export function isOpenBundleUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return UNSUPPORTED_OPEN_BUNDLE_RE.test(message);
}

export function resetOpenBundleUnsupportedPinsForTests(): void {
  openBundleUnsupportedPinKeys.clear();
}

export type RemoteChatOpenBundleApi = {
  openBundle?: (
    args: AgentChatOpenBundleArgs,
    pin: OpenProjectBinding,
  ) => Promise<AgentChatOpenBundleResult | null>;
  getEventHistory: (
    args: {
      sessionId: string;
      maxEvents: number;
      maxBytes: number;
      afterOffset?: number;
      historyGeneration?: number;
    },
    pin: OpenProjectBinding,
  ) => Promise<AgentChatEventHistorySnapshot>;
};

export async function readChatHistoryWithRemoteOpenBundle(args: {
  api: RemoteChatOpenBundleApi;
  chatPin: OpenProjectBinding;
  sessionId: string;
  laneId?: string | null;
  projectRoot?: string | null;
  maxEvents: number;
  maxBytes: number;
  resumeFrom: { offset: number; generation?: number } | null;
}): Promise<AgentChatEventHistorySnapshot> {
  const { api, chatPin, sessionId, laneId, projectRoot, maxEvents, maxBytes, resumeFrom } = args;
  // On a live remote/awake-cloud pin, try the single-RTT `chat.openBundle` on
  // non-resume opens to fetch history + AI status + project config + slash
  // commands together; older brains fall back to `getEventHistory`.
  if (
    !resumeFrom
    && chatPin?.kind === "remote"
    && !isAccountAnsweredPin(chatPin)
    && typeof api.openBundle === "function"
    && !openBundleUnsupportedPinKeys.has(chatPin.key)
  ) {
    const accountStamp = accountReadStamp();
    // Match `resolveAiStatusRuntimeScope`: foreign chats key AI status by the
    // remote pin's own rootPath rather than the local tab's projectRoot.
    const aiStatusProjectRoot = chatPin.rootPath || projectRoot;
    try {
      const bundle = await api.openBundle({
        sessionId,
        ...(laneId ? { laneId } : {}),
        maxEvents,
        maxBytes,
        includeAiStatus: !peekAiStatusCached(aiStatusProjectRoot, chatPin),
        includeProjectConfig: Boolean(projectRoot) && !peekProjectConfigCached(projectRoot, chatPin),
        includeSlashCommands: !peekAgentChatSlashCommandsCache({
          projectRoot,
          sessionId,
        }, chatPin),
      }, chatPin);
      if (bundle?.history) {
        if (isReadStillOwned(chatPin.key, accountStamp)) {
          if (bundle.aiStatus) {
            seedAiStatusCache({
              projectRoot: aiStatusProjectRoot,
              pin: chatPin,
              status: bundle.aiStatus,
            });
          }
          if (bundle.projectConfig && projectRoot) {
            seedProjectConfigCache({
              projectRoot,
              pin: chatPin,
              value: bundle.projectConfig,
            });
          }
          if (bundle.slashCommands) {
            seedAgentChatSlashCommandsCache(
              {
                projectRoot,
                sessionId,
              },
              chatPin,
              bundle.slashCommands,
            );
          }
        }
        return bundle.history;
      }
    } catch (bundleError) {
      if (isOpenBundleUnsupportedError(bundleError)) {
        openBundleUnsupportedPinKeys.add(chatPin.key);
      }
    }
  }
  return api.getEventHistory({
    sessionId,
    maxEvents,
    maxBytes,
    ...(resumeFrom ? { afterOffset: resumeFrom.offset, historyGeneration: resumeFrom.generation } : {}),
  }, chatPin);
}
