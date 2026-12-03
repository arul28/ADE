/**
 * One prompt through a short-lived ACP agent, for an ADE background job (a
 * chat title, a summary) on a provider with no print mode (Antigravity).
 *
 * The agent starts for the call and is gone when it returns: `initialize`,
 * `session/new`, the chat's model, one `session/prompt`, then the process
 * tree is killed (the dialect's spawn plan and `createAcpConnection` give it
 * the same environment and per-launch scratch directory a chat gets, and the
 * scratch directory goes when the process exits). The session runs in the
 * agent's ask-first mode and a permission request is always refused: nobody
 * watches a background job, and everything it needs is in the prompt.
 */

import fs from "node:fs";
import path from "node:path";
import { REASONING_TIERS_LOW_TO_HIGH } from "../../../../shared/backgroundUtilityModel";
import { isAcpAuthError, acpProbeConfigHome } from "../../ai/acpAuthProbe";
import type { AcpExecutableResolution } from "../../ai/acpExecutables";
import { ONE_SHOT_IMAGE_MAX_BYTES } from "../../ai/providerTaskCommon";
import { getMachineMainLogger } from "../../logging/machineLogger";
import type { AcpChatProvider } from "../../../../shared/types/chat";
import { ACP_TERMINATE_GRACE_MS, createAcpConnection, initializeAcpConnection } from "./acpConnection";
import { acpDialectFor } from "./acpDialects";
import { behaviorOf, type AcpDialect } from "./acpHostTypes";
import { buildAcpPromptBlocks, type AcpResolvedAttachment } from "./acpPromptBlocks";
import { ACP_METHOD, normalizeAcpConfigOptions, type AcpContentBlock, type AcpSessionConfigOption } from "./acpProtocolTypes";
import { resolveAcpConfigValue } from "./acpRuntimeCoordinator";

export type AcpOneShotPromptResult = { text: string; sessionId: string | null; imagesSent?: boolean };

function updateOneShotConfigOptions(
  current: AcpSessionConfigOption[],
  response: unknown,
  configId: string,
  value: string,
  dropConfigIdIfUnreported?: string | null,
): AcpSessionConfigOption[] {
  const reported = response && typeof response === "object" && "configOptions" in response
    ? normalizeAcpConfigOptions(response.configOptions)
    : [];
  if (reported.length) return reported;
  return current
    .filter((option) => !dropConfigIdIfUnreported || option.id !== dropConfigIdIfUnreported)
    .map((option) => (option.id === configId ? { ...option, value } : option));
}

function resolveOneShotReasoningEffort(
  configOptions: readonly AcpSessionConfigOption[],
  option: NonNullable<AcpDialect["reasoningEffortOption"]>,
  args: { reasoningEffort?: string | null; lowestReasoningEffort?: boolean },
): { value: string; current: boolean } | null {
  const explicit = args.reasoningEffort?.trim();
  const candidates = [
    ...(args.lowestReasoningEffort ? REASONING_TIERS_LOW_TO_HIGH : []),
    ...(explicit ? [explicit] : []),
  ];
  for (const tier of candidates) {
    const wire = option.toAgentValue(tier);
    if (!wire) continue;
    const resolved = resolveAcpConfigValue(configOptions, option.configId, wire);
    if (resolved.kind === "advertised") return { value: resolved.value, current: resolved.current };
  }
  return null;
}

async function readOneShotImageBytes(filePath: string): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > ONE_SHOT_IMAGE_MAX_BYTES) {
      throw new Error("Image attachment is not a readable file within the size limit.");
    }
    const maxRead = ONE_SHOT_IMAGE_MAX_BYTES + 1;
    const chunks: Buffer[] = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(Math.min(64 * 1024, maxRead));
    while (total < maxRead) {
      const toRead = Math.min(scratch.length, maxRead - total);
      const { bytesRead } = await handle.read(scratch, 0, toRead, total);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
      total += bytesRead;
      if (total > ONE_SHOT_IMAGE_MAX_BYTES) {
        throw new Error("Image attachment is not a readable file within the size limit.");
      }
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}

export async function runAcpOneShotPrompt(args: {
  provider: AcpChatProvider;
  executable: AcpExecutableResolution;
  /** Process and session cwd. A throwaway directory keeps the session out of the project's history. */
  cwd: string;
  baseEnv: NodeJS.ProcessEnv;
  /** The provider's own model token; null keeps the agent's default. */
  modelToken: string | null;
  prompt: string;
  imagePaths?: readonly string[];
  /** Reject before prompting when imagePaths were supplied but cannot be sent (non-background tasks). */
  requireImages?: boolean;
  /** Explicit reasoning effort for the session, when advertised for the active model. */
  reasoningEffort?: string | null;
  /** Pick the lowest advertised effort tier on the active model (for background utility helpers). */
  lowestReasoningEffort?: boolean;
  timeoutMs: number;
}): Promise<AcpOneShotPromptResult> {
  const dialect = acpDialectFor(args.provider);
  const spawnPlan = dialect.buildSpawnPlan({
    binaryPath: args.executable.path,
    ...(args.executable.args?.length ? { binaryArgs: args.executable.args } : {}),
    ...(args.executable.files ? { binaryFiles: args.executable.files } : {}),
    cwd: args.cwd,
    baseEnv: args.baseEnv,
    modelId: args.modelToken,
    configHome: acpProbeConfigHome(args.provider, args.baseEnv),
  });
  const connection = createAcpConnection({ dialect, spawnPlan });
  let timer: NodeJS.Timeout | null = null;
  try {
    connection.onRequest(ACP_METHOD.sessionRequestPermission, async () => ({ outcome: { outcome: "cancelled" } }));
    const run = async (): Promise<AcpOneShotPromptResult> => {
      const init = await initializeAcpConnection({ connection, dialect });
      const agentSupportsImages = init.agentCapabilities?.promptCapabilities?.image === true;
      const imagePaths = (args.imagePaths ?? []).map((entry) => entry.trim()).filter(Boolean);
      const imagePrompt = behaviorOf(dialect.imagePrompts);
      if (args.requireImages && imagePaths.length && (!agentSupportsImages || !imagePrompt)) {
        throw new Error(
          `Image input is not supported with ${dialect.displayName} native metadata tasks; retry with a provider that supports image input.`,
        );
      }
      let created: Record<string, unknown> | null;
      try {
        created = await connection.request<Record<string, unknown>>(ACP_METHOD.sessionNew, { cwd: args.cwd, mcpServers: [] });
      } catch (error) {
        if (!isAcpAuthError(error)) throw error;
        throw new Error([`${dialect.displayName} is not signed in on this machine.`, dialect.authProbe.signInHint].filter(Boolean).join(" "));
      }
      const sessionId = typeof created?.sessionId === "string" ? created.sessionId : null;
      if (!sessionId) throw new Error(`${dialect.displayName} opened no session.`);

      let configOptions = normalizeAcpConfigOptions(created?.configOptions);
      let configOptionUpdates = 0;
      let text = "";
      connection.onSessionUpdate((notification) => {
        if (notification.sessionId !== sessionId) return;
        const update = notification.update;
        if (update.sessionUpdate === "config_option_update") {
          const reported = normalizeAcpConfigOptions(update.configOptions);
          if (reported.length) {
            configOptions = reported;
            configOptionUpdates += 1;
          }
          return;
        }
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
          text += update.content.text;
        }
      });

      const setConfig = behaviorOf(dialect.sessionConfig);
      const applyConfigOption = async (
        call: { method: string; params: Record<string, unknown> },
        configId: string,
        value: string,
        dropConfigIdIfUnreported?: string | null,
      ): Promise<void> => {
        const updatesBefore = configOptionUpdates;
        const updated = await connection.request(call.method, call.params);
        configOptions = updateOneShotConfigOptions(
          configOptions,
          updated,
          configId,
          value,
          configOptionUpdates === updatesBefore ? dropConfigIdIfUnreported : null,
        );
      };

      // The agent's ask-first mode, whatever mode a session opens in. agy's
      // terminal default became Auto in 1.5.7, where nothing asks; its ACP
      // sessions still open in `default` (verified 1.5.19), so this is a guard.
      // Devin's `default` maps to Code, which edits; its read-only mode is Ask.
      // (Devin's own one-shots run `devin -p` today; this keeps this path safe.)
      const askMode = dialect.nativeModeValue?.(args.provider === "devin" ? "ask" : "default") ?? null;
      if (askMode && setConfig) {
        const mode = resolveAcpConfigValue(configOptions, "mode", askMode);
        if (mode.kind === "advertised" && !mode.current) {
          await applyConfigOption(setConfig({ sessionId, configId: "mode", value: mode.value }), "mode", mode.value);
        }
      }

      if (args.modelToken) {
        const optionId = dialect.modelConfigOptionId ?? "model";
        const resolution = resolveAcpConfigValue(configOptions, optionId, args.modelToken, dialect.modelIdFromAgent);
        // Never answer on a model the chat did not pick.
        if (resolution.kind === "not_offered") {
          throw new Error(`${dialect.displayName} does not offer model '${args.modelToken}' to this account.`);
        }
        if (resolution.kind === "unadvertised" || !resolution.current) {
          const setModel = behaviorOf(dialect.modelSelection);
          const call = setModel
            ? setModel({ sessionId, modelId: resolution.value })
            : setConfig?.({ sessionId, configId: optionId, value: resolution.value });
          if (!call) throw new Error(`${dialect.displayName} cannot switch its model over ACP.`);
          // If switching models returns no refreshed configOptions, drop the
          // previous model's reasoning option so we never send stale effort
          // values to a model that does not support reasoning effort.
          await applyConfigOption(call, optionId, resolution.value, dialect.reasoningEffortOption?.configId ?? null);
        }
      }

      // Background helpers run at the active model's lowest advertised reasoning
      // effort (`thought_level` for Antigravity). Read from the live session
      // options after model selection so models whose tiers are not cached yet
      // still step down to their lowest level. Non-fatal on rejection so a
      // model quirk never aborts the one-shot prompt.
      if (dialect.reasoningEffortOption && setConfig) {
        const effort = resolveOneShotReasoningEffort(configOptions, dialect.reasoningEffortOption, args);
        if (effort && !effort.current) {
          try {
            await applyConfigOption(
              setConfig({ sessionId, configId: dialect.reasoningEffortOption.configId, value: effort.value }),
              dialect.reasoningEffortOption.configId,
              effort.value,
            );
          } catch (error) {
            getMachineMainLogger().warn("agent_chat.acp_oneshot_reasoning_effort_failed", {
              provider: args.provider,
              modelToken: args.modelToken,
              configId: dialect.reasoningEffortOption.configId,
              value: effort.value,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      const promptBlocks: AcpContentBlock[] = imagePaths.length && agentSupportsImages && imagePrompt
        ? await buildAcpPromptBlocks({
          promptText: args.prompt,
          attachments: imagePaths.map((imagePath): AcpResolvedAttachment => ({
            type: "image",
            path: imagePath,
            _resolvedPath: imagePath,
            _rootPath: path.dirname(imagePath),
          })),
          agentSupportsImages,
          imagePrompt,
          readAttachmentBytes: (attachment) => readOneShotImageBytes(attachment._resolvedPath),
        })
        : [{ type: "text", text: args.prompt }];

      const imagesSent = promptBlocks.some((block) => block.type === "image");
      if (args.requireImages && imagePaths.length && !imagesSent) {
        throw new Error(
          `Image input could not be attached for ${dialect.displayName} native metadata tasks; verify the image files exist and are within the size limit.`,
        );
      }
      await connection.request(
        ACP_METHOD.sessionPrompt,
        { sessionId, prompt: promptBlocks },
        { timeoutMs: args.timeoutMs },
      );
      return { text: text.trim(), sessionId, imagesSent };
    };
    return await Promise.race([
      run(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${dialect.displayName} task timed out after ${args.timeoutMs}ms.`)),
          args.timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    connection.dispose("one-shot task finished");
    // Return only once the agent is gone (dispose escalates to SIGKILL after
    // the grace period), so a caller never leaves a process behind.
    await Promise.race([
      connection.waitForExit(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, ACP_TERMINATE_GRACE_MS + 1_000).unref?.();
      }),
    ]);
  }
}
