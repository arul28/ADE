/**
 * The parts of a scout's account copy that screens show while its DAEX Cloud
 * computer rests (`shared/botRestingCopy.ts`): the tools its chat had open at
 * this save, and its home's model list for the Brain picker.
 *
 * Only a DAEX Cloud home adds them: a scout on one of the person's own
 * computers is read live when that computer is on, and its copy stays as it
 * was. The model list is the chat service's catalog in `cached` mode, read at
 * most once per `MODELS_EVERY_MS` per scout and never waited on past
 * `MODELS_WAIT_MS`: a copy is saved after each turn, and a catalog build
 * starts provider processes.
 */
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import type { AgentChatService } from "../../../../desktop/src/main/services/chat/agentChatService";
import type { CtoAccountCopySources } from "../../../../desktop/src/main/services/cto/ctoAccountCopyService";
import { modelsForCopy, normalizeCopyToolUse, type BotCopyModels } from "../../../../desktop/src/shared/botRestingCopy";
import { getModelById, resolveChatProviderForDescriptor } from "../../../../desktop/src/shared/modelRegistry";
import { providerSupportsLiveRedirect } from "../../../../desktop/src/shared/types/chat";
import type { SessionToolUse } from "../../../../desktop/src/shared/sessionToolUse";

const MODELS_EVERY_MS = 30 * 60_000;
const MODELS_WAIT_MS = 15_000;

type ToolUseReader = {
  forSession(session: { id: string; runtimeState: string | null; currentTurnStartedAt: string | null }): SessionToolUse[] | null | undefined;
} | null | undefined;

type Logger = { warn: (event: string, meta?: Record<string, unknown>) => void };

/** Same rule as the Brain picker: a model whose provider takes a new message mid-turn. */
function keepsLiveRedirect(model: { id: string; provider: string }): boolean {
  const descriptor = getModelById(model.id);
  if (descriptor) return providerSupportsLiveRedirect(resolveChatProviderForDescriptor(descriptor).provider);
  return providerSupportsLiveRedirect(model.provider as Parameters<typeof providerSupportsLiveRedirect>[0]);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    promise.then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
  });
}

/**
 * Wraps a copy's `readSources` for one scout. `sessionId` names the scout's
 * chat (null before it has one).
 */
export function withRestingCopySources(input: {
  readSources: () => Promise<CtoAccountCopySources>;
  chat: () => Pick<AgentChatService, "getSessionSummary" | "getModelCatalog"> | null;
  toolUse: () => ToolUseReader;
  sessionId: () => Promise<string | null>;
  logger: Logger;
  isCloudHome?: () => boolean;
  now?: () => number;
}): () => Promise<CtoAccountCopySources> {
  const isCloudHome = input.isCloudHome ?? (() => isAdeCloudComputer());
  const now = input.now ?? (() => Date.now());
  let models: { at: number; value: BotCopyModels | null } | null = null;
  return async () => {
    const sources = await input.readSources();
    if (!isCloudHome()) return sources;
    const chat = input.chat();
    if (!chat) return sources;
    let toolUse: SessionToolUse[] = [];
    try {
      const sessionId = await input.sessionId();
      const summary = sessionId ? await chat.getSessionSummary(sessionId) : null;
      const reader = input.toolUse();
      if (summary && reader) {
        toolUse = normalizeCopyToolUse(reader.forSession({
          id: summary.sessionId,
          runtimeState: (summary as { runtimeState?: string | null }).runtimeState ?? null,
          currentTurnStartedAt: summary.currentTurnStartedAt ?? null,
        }) ?? []);
      }
    } catch (error) {
      input.logger.warn("bots.copy_tool_use_failed", { error: error instanceof Error ? error.message : String(error) });
    }
    if (!models || now() - models.at > MODELS_EVERY_MS) {
      const catalog = await withTimeout(chat.getModelCatalog({ mode: "cached" }), MODELS_WAIT_MS);
      // A catalog that did not come in time keeps the last list this brain read.
      if (catalog) models = { at: now(), value: modelsForCopy(catalog, keepsLiveRedirect, new Date(now()).toISOString()) };
    }
    return {
      ...sources,
      toolUse,
      ...(models?.value ? { models: models.value } : {}),
    };
  };
}
