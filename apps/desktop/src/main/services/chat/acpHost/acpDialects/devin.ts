/**
 * Devin dialect. `devin acp` — Cognition's Devin CLI speaking Agent Client
 * Protocol over stdio. Native Rust binary (brew `devin-cli`, install.sh);
 * Windows x86 and arm64 builds exist.
 *
 * Auth: `devin auth login` stores account credentials (browser OAuth, any
 * Devin account — no org required). The only auth method the 3000.11.3 and
 * 3000.15.14 handshakes advertise is `devin-browser`, the browser OAuth flow. ADE still
 * exports the `WINDSURF_API_KEY` a user saved on the Devin provider page, and
 * `devin acp` accepts the ACP `authenticate` request at runtime, so an
 * in-process sign-in path exists — but neither was exercised here.
 *
 * Session ids are the short opaque ids `devin list` shows (e.g.
 * `cliff-watcher`); there is no flag to mint one at launch, and `devin -r <id>`
 * / `devin -c` cover CLI resume. The ACP server reports the id on the wire.
 *
 * Devin's `/handoff` escalates a local chat into a cloud session; ADE's own
 * cloud surface covers that path natively, so no dialect wiring is needed
 * for it here.
 *
 * ## Verified (CLI 3000.15.14, Windows x64, 2026-11-28; first on 3000.11.3, macOS arm64)
 *
 * Handshake and methods that need no prompt; `authenticate` was not called.
 * `--version` is `devin 3000.15.14 (cfa79668e1a5)` and `initialize`
 * `agentInfo` is `affogato` 3000.15.14 (3000.11.3 said `0.0.0-dev`).
 * `fixtures/devin.initialize.json` holds the 3000.15.14 handshake.
 *
 * 1. `session/cancel` as a REQUEST answers -32601. The notification form is
 *    the only one accepted, exactly like Grok, Qwen, and Kimi.
 * 2. `session/close` exists from 3000.13 (advertised under
 *    `sessionCapabilities.close`, with `_meta["cognition.ai/force"]`; 3000.11.3
 *    answered -32601). One process holds several sessions: closing one leaves
 *    the others working, the closed one then answers -32002, and
 *    `session/load` reopens it. So chats in one lane share a process.
 * 3. There is no `session/resume` (-32601). `session/load` exists and returns
 *    the session's modes and config options, and `loadSession` is true, so
 *    rejoin is `load_only`.
 * 4. There is no `session/set_model` (-32601). The model is the `model`
 *    session config option; `session/new` advertises it with a `currentValue`
 *    and, without a login, an empty choice list. ADE sets it through
 *    `session/set_config_option`, like Grok, Qwen, and Kimi.
 * 5. `session/new` succeeds with no login and advertises `mode`
 *    (`accept-edits` "Code", `smart`, `ask`, `plan`, `bypass`) and `model`
 *    config options. An unknown config id is -32002 and an unknown `model`
 *    value is -32602, but an unknown `mode` value is accepted and leaves the
 *    session in `accept-edits` (3000.11.3 and 3000.15.14; `normal` and
 *    `dangerous`, the terminal's words, land there too), so a chat sends only
 *    these five (`nativeModeValue`). Signed in on 3000.15.14, each of the five
 *    reports itself back after it is set, and Ask declined a file edit.
 *    `session/set_mode` returns `{}`.
 * 6. An unauthenticated `session/prompt` is -32000 "Please log in to use
 *    Devin. Use `/login` to authenticate again." `isAcpAuthError` reads that
 *    as auth; the literal `notAuthErrorPatterns` regexes did not, so the
 *    registry carries a pattern for it and for `devin acp --cloud`'s
 *    "Not logged in. Please run `auth login` first.".
 * 7. Image prompts are advertised (`promptCapabilities.image: true`); audio is
 *    not. MCP http and sse are advertised, and the handshake's
 *    `_meta.mcpConfigPath` lands inside Devin's config dir (`%APPDATA%\devin`
 *    on Windows, `$XDG_CONFIG_HOME/devin` elsewhere).
 * 8. 3000.13+ can run sessions in a shared background daemon instead
 *    (`--process-model daemon|in-process`; the default comes from the
 *    account). A daemon ignores the launching process's settings and outlives
 *    it, so ADE passes `--process-model in-process` (`DEVIN_IN_PROCESS_ARGS`).
 *    A signed-in account here defaulted to in-process; with the flag no
 *    daemon started either.
 *
 * Re-checked 2026-11-28 on 3000.15.14 (the pin after Devin deleted 3000.11.3
 * from its CDN), through ADE's host with no login: the same handshake,
 * `session/new` with `mode` and `model`, set mode, and the same -32000 login
 * error on a prompt. New: it advertises and answers `session/close`, which ADE
 * now uses (`closeStyle: "close_request"`, rule 2).
 *
 * Unverified and left alone: `session/prompt` beyond the auth error, usage,
 * compaction, closing a busy session, and `authenticate`.
 */

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpSpawnContext,
  type AcpSpawnPlan,
} from "../acpHostTypes";
import type { AcpSessionUpdate } from "../acpProtocolTypes";
import {
  ADE_CLIENT_INFO,
  inlineImagePrompt,
  standardAcpUsage,
  standardClose,
  standardLoad,
  standardSetConfigOption,
  transportGatedMcpInjection,
  withOptionalEnv,
} from "./shared";
import { readDevinAccount } from "./acpAccounts";
import { getApiCredentialKey } from "../../../ai/apiKeyStore";
import { DEVIN_IN_PROCESS_ARGS, resolveDevinCliModelForLaunch } from "../../../../../shared/cliLaunch";
import { isAgentChatDevinPermissionMode } from "../../../../../shared/types/chat";
import { devinChatPermissionMode, devinPermissionModeFromAcpPermissionMode } from "../../../../../shared/modelPermissions";

/**
 * A Windsurf API key saved on the Devin provider page files under the
 * `devin-cli` credential id — the spawn has to export it or the key a user
 * saved never reaches the CLI. An explicit env var wins over the store.
 */
function storedDevinCliApiKey(baseEnv: NodeJS.ProcessEnv): string | null {
  if (baseEnv.WINDSURF_API_KEY?.trim()) return null;
  try {
    return getApiCredentialKey("devin-cli")?.trim() || null;
  } catch {
    // The store is Electron-main scoped; spawns elsewhere keep env-only auth.
    return null;
  }
}

/**
 * A command's output arrives twice on 3000.15.14: a running update marked
 * `_meta["cognition.ai/terminalPreview"]`, then one with the same text and
 * `_meta.terminal_exit` (verified 2026-11-28, `echo probe-devin`). ADE appends
 * each update's text, so the row printed it twice. The preview's text is
 * dropped, and the exit code goes where the row reads it. The opening
 * `tool_call` also carries the command itself as a resource marked
 * `cognition.ai/preview_is_shell_command`; the row already shows the command,
 * so that block is dropped too.
 */
function normalizeDevinSessionUpdate(update: AcpSessionUpdate): AcpSessionUpdate {
  if (update.sessionUpdate === "tool_call" && update.content?.length) {
    const content = update.content.filter((item) => {
      if (item.type !== "content" || item.content.type !== "resource") return true;
      const blockMeta = item.content._meta as Record<string, unknown> | null | undefined;
      return blockMeta?.["cognition.ai/preview_is_shell_command"] !== true;
    });
    return content.length === update.content.length ? update : { ...update, content };
  }
  if (update.sessionUpdate !== "tool_call_update") return update;
  const meta = update._meta && typeof update._meta === "object" ? update._meta as Record<string, unknown> : null;
  if (!meta) return update;
  if (meta["cognition.ai/terminalPreview"] === true && update.content?.length) {
    return { ...update, content: [] };
  }
  const exit = meta.terminal_exit && typeof meta.terminal_exit === "object" ? meta.terminal_exit as Record<string, unknown> : null;
  if (exit && typeof exit.exit_code === "number" && update.rawOutput === undefined) {
    return { ...update, rawOutput: { exit_code: exit.exit_code } };
  }
  return update;
}

function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  // `devin acp --model <name>` sets the default model for every ACP session the
  // server opens; the per-session `model` config option still overrides it. The
  // CLI accepts the same fuzzy family names ADE's registry rows carry.
  const model = resolveDevinCliModelForLaunch(context.modelId);
  // In-process, so this spawn's key and model apply and closing it ends its sessions (rule 8).
  const args = ["acp", ...DEVIN_IN_PROCESS_ARGS, ...(model ? ["--model", model] : [])];
  return {
    command: context.binaryPath,
    args,
    cwd: context.cwd,
    env: withOptionalEnv(context.baseEnv, {
      WINDSURF_API_KEY: storedDevinCliApiKey(context.baseEnv),
    }),
  };
}

export const devinDialect = defineAcpDialect({
  providerId: "devin",
  displayName: "Devin",
  tier: "preview",
  binaryNames: ["devin"],
  buildSpawnPlan,

  // A chat picks one of Devin's own modes (`devinPermissionMode`) and ADE
  // sends it as is. Devin takes any `mode` value and stays in `accept-edits`
  // for one it does not know (rule 5), so a chat saved before that, which
  // holds only ADE's ladder word, is mapped to the mode it ran as.
  nativeModeValue: (mode) => {
    if (isAgentChatDevinPermissionMode(mode)) return devinChatPermissionMode(mode);
    return devinPermissionModeFromAcpPermissionMode(mode) ?? "accept-edits";
  },
  // A refused Plan or Ask would leave the session in `accept-edits`, which edits.
  modeSetupRequired: (nativeMode) => nativeMode === "plan" || nativeMode === "ask",

  // `session/cancel` as a request answers -32601; only the notification form
  // is accepted (verified 3000.11.3 and 3000.15.14, like the other four CLIs).
  cancelStyle: "notification",
  // 3000.15.14 advertises `_meta["cognition.ai/midTurnPrompts"]: true` at
  // initialize (3000.11.3 did not). Devin's own SDK sends a message typed
  // during a turn as a concurrent `session/prompt` that "folds the message
  // into the running turn" and settles with that turn (`AcpSession.postMessage`,
  // docs.devin.ai/sdk). Not yet checked against a signed-in live turn.
  midTurnMessage: {
    style: "prompt",
    advertised: (initialize) => initialize?.agentCapabilities?._meta?.["cognition.ai/midTurnPrompts"] === true,
  },
  poolEnvKeys: ["WINDSURF_API_KEY"],
  // `session/close` ends one session and leaves the process's others
  // running (rule 2), so chats share a process.
  oneProcessPerSession: false,
  advertiseFsCapability: false,
  advertiseTerminalCapability: false,
  initializeMeta: null,
  clientInfo: ADE_CLIENT_INFO,
  postSessionNewNotifications: () => [],
  includeSlashCommand: () => true,

  sessionIdPersistence: {
    assignableAtLaunch: false,
    sessionsDirName: null,
    idShape: "opaque",
  },

  authProbe: {
    // `devin acp` advertises its own authenticate methods; defer to them.
    methodId: null,
    loginCommand: "devin auth login",
    apiKeyEnvVars: ["WINDSURF_API_KEY"],
  },

  normalizeSessionUpdate: normalizeDevinSessionUpdate,

  degradationNotes: [
    "Devin CLI does not yet expose account Knowledge, Playbooks, or Secrets to local sessions.",
  ],

  extensionNotifications: {},
  usage: capability(standardAcpUsage),
  // Devin keeps no local usage ledger of its own.
  localUsage: capabilityAbsent,
  readAccount: readDevinAccount,
  // Unverified without a login: Devin is expected to report context size via
  // `usage_update` and never a compaction itself, so the host infers one from a
  // sharp drop in `used`.
  inferCompaction: true,
  usageUpdateAfterTurn: false,

  // `session/close` (3000.13+, rule 2).
  closeStyle: "close_request",
  closeSession: capability(standardClose),

  // `session/resume` is -32601 and absent from the handshake; `session/load`
  // works and `loadSession` is true.
  loadPolicy: "load_only",
  resumeSession: capabilityAbsent,
  loadSession: capability(standardLoad),

  sessionConfig: capability(standardSetConfigOption),
  // The model is the `model` config option; `session/set_model` is -32601.
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: ["mode", "model"],
});
