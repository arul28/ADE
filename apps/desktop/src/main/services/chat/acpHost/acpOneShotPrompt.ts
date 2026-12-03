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
import type { AcpChatProvider } from "../../../../shared/types/chat";
import { ACP_TERMINATE_GRACE_MS, createAcpConnection, initializeAcpConnection } from "./acpConnection";
import { acpDialectFor } from "./acpDialects";
import { behaviorOf, type AcpDialect } from "./acpHostTypes";
import { buildAcpPromptBlocks, type AcpResolvedAttachment } from "./acpPromptBlocks";
import { ACP_METHOD, normalizeAcpConfigOptions, type AcpContentBlock, type AcpSessionConfigOption } from "./acpProtocolTypes";
import { resolveAcpConfigValue } from "./acpRuntimeCoordinator";

export type AcpOneShotPromptResult = { text: string; sessionId: string | null };

function updateOneShotConfigOptions(
  current: AcpSessionConfigOption[],
  response: unknown,
  configId: string,
  value: string,
): AcpSessionConfigOption[] {
  const reported = response && typeof response === "object"
    ? normalizeAcpConfigOptions((response as Record<string, unknown>).configOptions)
    : [];
  if (reported.length) return reported;
  return current.map((option) => (option.id === configId ? { ...option, value } : option));
}

function resolveOneShotReasoningEffort(
  configOptions: readonly AcpSessionConfigOption[],
  option: NonNullable<AcpDialect["reasoningEffortOption"]>,
  args: { reasoningEffort?: string | null; lowestReasoningEffort?: boolean },
): { value: string; current: boolean } | null {
  if (args.lowestReasoningEffort) {
    for (const tier of REASONING_TIERS_LOW_TO_HIGH) {
      const wire = option.toAgentValue(tier);
      if (!wire) continue;
      const resolved = resolveAcpConfigValue(configOptions, option.configId, wire);
      if (resolved.kind === "advertised") return { value: resolved.value, current: resolved.current };
    }
  }
  const explicit = args.reasoningEffort?.trim();
  if (explicit) {
    const wire = option.toAgentValue(explicit);
    if (!wire) return null;
    const resolved = resolveAcpConfigValue(configOptions, option.configId, wire);
    return resolved.kind === "advertised" ? { value: resolved.value, current: resolved.current } : null;
  }
  return null;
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
      let text = "";
      connection.onSessionUpdate((notification) => {
        if (notification.sessionId !== sessionId) return;
        const update = notification.update;
        if (update.sessionUpdate === "config_option_update") {
          const reported = normalizeAcpConfigOptions(update.configOptions);
          if (reported.length) configOptions = reported;
          return;
        }
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
          text += update.content.text;
        }
      });

      // The agent's ask-first mode, whatever mode a session opens in. agy's
      // terminal default became Auto in 1.5.7, where nothing asks; its ACP
      // sessions still open in `default` (verified 1.5.19), so this is a guard.
      // Devin's `default` maps to Code, which edits; its read-only mode is Ask.
      // (Devin's own one-shots run `devin -p` today; this keeps this path safe.)
      const askMode = dialect.nativeModeValue?.(args.provider === "devin" ? "ask" : "default") ?? null;
      const setConfig = behaviorOf(dialect.sessionConfig);
      if (askMode && setConfig) {
        const mode = resolveAcpConfigValue(configOptions, "mode", askMode);
        if (mode.kind === "advertised" && !mode.current) {
          const call = setConfig({ sessionId, configId: "mode", value: mode.value });
          const updated = await connection.request(call.method, call.params);
          configOptions = updateOneShotConfigOptions(configOptions, updated, "mode", mode.value);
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
          const updated = await connection.request(call.method, call.params);
          configOptions = updateOneShotConfigOptions(configOptions, updated, optionId, resolution.value);
        }
      }

      // Background helpers run at the active model's lowest advertised reasoning
      // effort (`thought_level` for Antigravity). Read from the live session
      // options after model selection so models whose tiers are not cached yet
      // still step down to their lowest level.
      if (dialect.reasoningEffortOption && setConfig) {
        const effort = resolveOneShotReasoningEffort(configOptions, dialect.reasoningEffortOption, args);
        if (effort && !effort.current) {
          const call = setConfig({ sessionId, configId: dialect.reasoningEffortOption.configId, value: effort.value });
          const updated = await connection.request(call.method, call.params);
          configOptions = updateOneShotConfigOptions(configOptions, updated, dialect.reasoningEffortOption.configId, effort.value);
        }
      }

      const imagePaths = (args.imagePaths ?? []).map((entry) => entry.trim()).filter(Boolean);
      const promptBlocks: AcpContentBlock[] = imagePaths.length
        ? await buildAcpPromptBlocks({
          promptText: args.prompt,
          attachments: imagePaths.map((imagePath): AcpResolvedAttachment => ({
            type: "image",
            path: imagePath,
            _resolvedPath: imagePath,
            _rootPath: path.dirname(imagePath),
          })),
          agentSupportsImages,
          imagePrompt: behaviorOf(dialect.imagePrompts),
          readAttachmentBytes: (attachment) => fs.promises.readFile(attachment._resolvedPath),
        })
        : [{ type: "text", text: args.prompt }];

      await connection.request(
        ACP_METHOD.sessionPrompt,
        { sessionId, prompt: promptBlocks },
        { timeoutMs: args.timeoutMs },
      );
      return { text: text.trim(), sessionId };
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
