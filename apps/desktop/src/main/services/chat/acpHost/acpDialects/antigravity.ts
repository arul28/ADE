/**
 * Antigravity dialect. Google's Antigravity CLI (`agy`) run as an ACP agent
 * (`agy acp`), from ADE's pinned copy (tools cache `antigravity`, version in
 * the manifest). The pin is one binary: `antigravity` (`antigravity.exe` on
 * Windows). Google stopped the standalone `agy-acp-server` at 1.4.5 and moved
 * ACP into this CLI at 1.5.0; the same binary is the Antigravity terminal.
 *
 * Sign-in belongs to the CLI and is the user's own `agy` login: the default
 * `~/.gemini/antigravity-cli` folder and the OS keyring (Credential Manager,
 * Keychain, Secret Service; a file where none works). ADE never passes
 * `--gemini-dir`, so a sign-in in the user's terminal and in ADE is one login.
 * The Google-account sign-in is `agy acp --login` (`ai/antigravitySignIn.ts`).
 *
 * ## Spawn
 *
 * - `agy acp --disable-telemetry`.
 * - `AGY_CLI_DISABLE_AUTO_UPDATE=true` (from `pinnedToolSpawnEnv.ts`, through
 *   the chat runtime env): the CLI must not replace ADE's pinned bytes. Only
 *   the TUI runs the updater; `agy acp` does not.
 * - TMPDIR (TEMP and TMP on Windows) = an ADE-owned per-launch directory, so
 *   anything the CLI unpacks is removed on exit (`acpScratchDirs.ts`).
 * - BROWSER = a command that exits 0 and opens nothing, so a sign-in the
 *   agent starts by itself never opens a browser on a machine with no user.
 * - Google credential variables are removed and only the recorded method's
 *   are put back (`antigravityCredentialEnv`).
 *
 * ## Verified (2026-11-11, agy 1.5.6, Windows x64; re-checked 2026-11-28 on 1.5.19)
 *
 * `fixtures/antigravity.initialize.json` holds the captured `initialize`
 * (1.5.20, 2026-11-29; the same as 1.5.6 and 1.5.19 apart from the version).
 *
 * 1.5.20 (checked 2026-11-29 without a sign-in: `initialize`, `--help`, and
 * `session/resume` and `session/load` of an unknown id): `session/load` and
 * `session/resume` refuse a session another app saved (the Antigravity
 * desktop app, a different `--app-data-dir`) with -32002 "Session not found:
 * … belongs to another app (app data dir …)". DAEX never passes
 * `--app-data-dir`, so the sessions its chats open are the CLI's own and
 * resume as before. A resume of a session agy cannot read (gone, or never
 * saved) is -32603 "Failed to read session …; retry, or load it with
 * session/load" (1.5.19 too); `acpSession.ts` then tries `session/load`,
 * whose -32002 or -32603, or agy exiting during it, opens a new session
 * (on a fresh process after an exit) with the earlier turns summarized; the
 * last two only because this dialect sets `loadFailureOpensNewSession`. New:
 * `agy conversations compact` dedupes idle conversations' repeated turn
 * metadata and keeps the originals in `conversations_precompact/`. The
 * session log reader reads only `steps` and `trajectory_metadata_blob`; a
 * compacted log is not verified yet (copies of real logs had nothing to
 * reclaim).
 *
 * 1. ACP v1. `authMethods`: oauth-personal, oauth-business, gemini-api-key,
 *    agent-platform. `authenticate` opens the OS browser by itself and waits
 *    on a `localhost` listener without printing the link, so ADE does not use
 *    it for the Google account.
 * 2. `sessionCapabilities`: resume, close, load, list, additionalDirectories.
 *    With `session/close`, chats in one lane share one process.
 * 3. No `mcpCapabilities`: MCP servers reach it over stdio only (1.5.19: a
 *    stdio server's tool ran; output over about 10 KB is cut to a note that
 *    names the file holding all of it). DAEX's web servers go in the lane's
 *    `.agents/mcp_config.json` instead (`mcp/antigravityWorkspaceMcp.ts`).
 * 4. Session modes `default`, `accept-edits`, `plan`, and `auto` (1.5.4+,
 *    not for Gemini Enterprise accounts). There is no full-access mode: a
 *    Full access chat runs in `default` and ADE answers each request. A new
 *    ACP session opens in `default` even where the terminal's default is Auto
 *    (1.5.7+) and with `agentMode: "auto"` saved (1.5.19).
 * 5. Unauthenticated `session/new` is -32000 "Authentication required" (1.5.6).
 * 6. 1.5.1+ offers every model on the account to every ACP client.
 *
 * Signed in (Google account):
 *
 * 7. Config options `model` (Gemini, Claude and GPT-OSS models on the
 *    account), `thought_level` (1.5.19: low, medium, high, xhigh) and `mode`.
 *    `thought_level` lists the current model's levels and is absent for a
 *    model with none (Claude, GPT-OSS). `session/new` also lists every full
 *    id under `models` (`gemini-3.8-flash-low`), which is where each model's
 *    levels come from (`antigravityModelEfforts`).
 * 8. `_meta.antigravity.systemPrompt.append` reaches the model (1.5.6).
 * 9. The prompt result carries `usage`; `inputTokens` leaves out the cached
 *    tokens (`antigravityUsage`; 1.5.19 the same). Since 1.5.8 `usage_update`
 *    (`used`, `size`) also comes, at session start and after each model call,
 *    the last one before the prompt result (so `usageUpdateAfterTurn` is false).
 * 10. `plan` does not edit (1.5.6); `default` asks before an edit and a
 *     command (1.5.19).
 * 11. A quota or Google API error ends the turn as `end_turn` with the error
 *     as text (1.5.19: empty text); the session log's last step is the error
 *     (`antigravityTurnOutcome.ts`). An exhausted quota is `refusal` (1.5.6).
 * 12. Tool calls: the permission options are only `allow` (allow_once) and
 *     `deny` (reject_once) (1.5.19). Edit and command quirks are corrected in
 *     `antigravitySessionUpdates.ts`. `ask_question` ends the turn with the
 *     question and its options as text; the next message is the answer.
 * 13. `invoke_subagent` returns at once, but since 1.5.15 the turn stays open
 *     until non-daemon subagents and background tasks finish, and agy's reply
 *     to a result streams in that turn. Work after a turn (a daemon task
 *     waking the agent) comes over ACP as it happens (1.5.10). A subagent's
 *     own steps never reach ACP, only its tool calls that need approval, on
 *     the parent's session; subagent cards and their transcripts come from
 *     the logs (`antigravityChildWork.ts`, `antigravitySubagentTranscript.ts`).
 */

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpAccountReader,
  type AcpAsyncQuestion,
  type AcpSpawnContext,
  type AcpUsageBehavior,
  type AcpSpawnPlan,
} from "../acpHostTypes";
import {
  ACP_EFFORT_LADDER,
  ADE_CLIENT_INFO,
  inlineImagePrompt,
  readAcpPromptUsage,
  standardAcpUsage,
  standardClose,
  standardLoad,
  standardResume,
  standardSetConfigOption,
  transportGatedMcpInjection,
} from "./shared";
import { allocateAcpScratchDir } from "../acpScratchDirs";
import { watchAntigravityTurnOutcome } from "./antigravityTurnOutcome";
import { normalizeAntigravitySessionUpdate } from "./antigravitySessionUpdates";
import { createAntigravityBackgroundWork } from "./antigravityChildWork";
import { antigravityStoredSubagentTranscript } from "./antigravitySubagentTranscript";
import { antigravityCredentialEnv, readAntigravitySettings } from "../../../ai/antigravityAuth";
import type { AntigravityAuthMethod } from "../../../../../shared/types/config";

/** Config option ids the agent implements (`set_config_option`). */
export const ANTIGRAVITY_CONFIG_OPTION_IDS = ["mode", "model", "thought_level"] as const;

/**
 * Each model's effort levels, from the full ids `session/new` lists under
 * `models.availableModels`: `gemini-3.8-flash` takes the levels whose
 * `gemini-3.8-flash-<level>` is listed, and a model with none listed (Claude,
 * GPT-OSS) takes no effort. That matters: `agy --effort` on such a model makes
 * agy drop the model and run the account's default (1.5.6 and 1.5.19). Empty
 * when the field is missing, so the caller keeps what it knew.
 */
export function antigravityModelEfforts(models: readonly string[], availableModels: unknown): Map<string, string[]> {
  const fullIds = new Set<string>();
  if (Array.isArray(availableModels)) {
    for (const entry of availableModels) {
      const id = (entry as { modelId?: unknown } | null)?.modelId;
      if (typeof id === "string" && id.trim()) fullIds.add(id.trim());
    }
  }
  const efforts = new Map<string, string[]>();
  if (!fullIds.size) return efforts;
  for (const model of models) {
    efforts.set(model, ACP_EFFORT_LADDER.filter((level) => fullIds.has(`${model}-${level}`)));
  }
  return efforts;
}

/**
 * agy reports `inputTokens` without the cached part (1.5.6 and 1.5.19:
 * `totalTokens` = input + cachedRead + output), while ADE's reader takes the
 * ACP reading, in which the cached tokens are part of the input. Add them
 * back first. A `usage_update` carries only the context size and is read as is.
 */
const antigravityUsage: AcpUsageBehavior = ({ usageUpdate, promptUsage }) => {
  if (usageUpdate || !promptUsage) return standardAcpUsage({ usageUpdate, promptUsage });
  const input = promptUsage.inputTokens;
  if (typeof input !== "number" || !Number.isFinite(input)) return readAcpPromptUsage(promptUsage);
  const cached = (promptUsage.cachedReadTokens ?? 0) + (promptUsage.cachedWriteTokens ?? 0);
  return readAcpPromptUsage({ ...promptUsage, inputTokens: input + cached });
};

/**
 * How agy says a `/goal` ended. Its goal prompt (1.5.20 binary) tells the
 * model: "Once complete, include <!-- GOAL_COMPLETE --> in your response. If
 * the user explicitly asked to stop or cancel this goal, include
 * <!-- GOAL_CANCELLED --> in your response to cancel the goal", and a stop
 * hook keeps the turn going until one appears. The reply text reaches DAEX
 * over ACP, so the last marker in a turn's reply is agy's own goal status.
 * Null when the text carries neither.
 */
export function antigravityGoalOutcome(text: string | null | undefined): "reached" | "cancelled" | null {
  if (!text) return null;
  let outcome: "reached" | "cancelled" | null = null;
  for (const match of text.matchAll(ANTIGRAVITY_GOAL_MARKER)) {
    outcome = match[1] === "COMPLETE" ? "reached" : "cancelled";
  }
  return outcome;
}

const ANTIGRAVITY_GOAL_MARKER = /[ \t]*<!--\s*GOAL_(COMPLETE|CANCELLED)\s*-->[ \t]*/g;
const ANTIGRAVITY_GOAL_MARKER_FORMS = ["<!--GOAL_COMPLETE-->", "<!--GOAL_CANCELLED-->"] as const;

/**
 * One streamed reply chunk with agy's goal markers taken out: the markers are
 * agy's bookkeeping, not words for the person. `carry` is the end of the
 * chunks so far that may be the start of a marker split across chunks; it is
 * held and joined to the next chunk (shown as is when no chunk follows).
 * `outcome` is the last marker found, as `antigravityGoalOutcome` reads it.
 */
export function takeAntigravityGoalMarkers(
  carry: string,
  text: string,
): { text: string; carry: string; outcome: "reached" | "cancelled" | null } {
  let outcome: "reached" | "cancelled" | null = null;
  let shown = `${carry}${text}`.replace(ANTIGRAVITY_GOAL_MARKER, (_match, kind: string) => {
    outcome = kind === "COMPLETE" ? "reached" : "cancelled";
    return "";
  });
  let nextCarry = "";
  const open = shown.lastIndexOf("<");
  if (open >= 0 && shown.length - open <= 48) {
    const tail = shown.slice(open);
    const squeezed = tail.replace(/\s+/g, "");
    if (ANTIGRAVITY_GOAL_MARKER_FORMS.some((form) => form !== squeezed && form.startsWith(squeezed))) {
      nextCarry = tail;
      shown = shown.slice(0, open);
    }
  }
  return { text: shown, carry: nextCarry, outcome };
}

/**
 * What asks agy to drop its goal. agy's `/goal` has no clear form (a `/goal
 * clear` would set the goal "clear"); its docs say to ask the agent to stop
 * ("Stop the current goal. I'll take it from here."), and the agent then
 * answers with `<!-- GOAL_CANCELLED -->`.
 */
export const ANTIGRAVITY_GOAL_STOP_MESSAGE = "Stop the current goal. I'll take it from here.";

/** The flags every `agy acp` launch takes. */
export const ANTIGRAVITY_ACP_ARGS: readonly string[] = ["acp", "--disable-telemetry"];

/**
 * A BROWSER entry that succeeds and opens nothing. Python splits BROWSER on
 * the path separator and runs the entry with the URL only where `%s` appears,
 * so neither entry receives the URL.
 */
export function antigravityNoopBrowser(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === "win32") {
    const systemRoot = (env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows").replace(/\\/g, "/");
    return `${systemRoot}/System32/cmd.exe /d /c exit 0`;
  }
  return "/usr/bin/true";
}

/** The agent's own environment for one launch. Exported for the sign-in runner. */
export function antigravitySpawnEnv(args: {
  baseEnv: NodeJS.ProcessEnv;
  scratchDir: string;
  method: AntigravityAuthMethod | null;
  platform?: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const platform = args.platform ?? process.platform;
  const env = antigravityCredentialEnv(args.baseEnv, args.method);
  // An inherited browser, temp dir or 1.4.x harness path must not win.
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "ANTIGRAVITY_HARNESS_PATH" || upper === "BROWSER") delete env[key];
    if (platform === "win32" && (upper === "TEMP" || upper === "TMP")) delete env[key];
    if (platform !== "win32" && upper === "TMPDIR") delete env[key];
  }
  return {
    ...env,
    BROWSER: antigravityNoopBrowser(platform, args.baseEnv),
    ...(platform === "win32" ? { TEMP: args.scratchDir, TMP: args.scratchDir } : { TMPDIR: args.scratchDir }),
  };
}

/**
 * The spawn plan. `method` is the sign-in method whose credentials the agent
 * may see; a chat uses the one the CLI recorded, and the sign-in runner passes
 * the method the user is signing in with.
 */
export function buildAntigravitySpawnPlan(
  context: AcpSpawnContext,
  method: AntigravityAuthMethod | null = readAntigravitySettings(context.baseEnv).method,
  extraArgs: readonly string[] = [],
): AcpSpawnPlan {
  const scratchDir = allocateAcpScratchDir("antigravity");
  return {
    command: context.binaryPath,
    args: [...(context.binaryArgs ?? []), ...ANTIGRAVITY_ACP_ARGS, ...extraArgs],
    cwd: context.cwd,
    scratchDir,
    env: antigravitySpawnEnv({ baseEnv: context.baseEnv, scratchDir, method }),
  };
}

function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  return buildAntigravitySpawnPlan(context);
}

/** Who pays, from the recorded method only (no token read, no network). */
/**
 * The account tier `session/new` names in `_meta.antigravity.tier`
 * (`{ name, id, upgradeUri }`, e.g. "Antigravity Starter Quota" on a Google
 * account, verified 1.5.6). Only the display name is kept.
 */
function antigravityTierName(sessionMeta: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const antigravity = sessionMeta?.antigravity;
  if (!antigravity || typeof antigravity !== "object") return null;
  const tier = (antigravity as Record<string, unknown>).tier;
  if (!tier || typeof tier !== "object") return null;
  const name = (tier as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : null;
}

const readAntigravityAccount: AcpAccountReader = ({ env, sessionMeta }) => {
  const method = readAntigravitySettings(env).method;
  const plan = antigravityTierName(sessionMeta);
  if (method === "gemini-api-key" || method === "agent-platform") return { provider: "antigravity", kind: "api_key" };
  if (method === "oauth-personal" || method === "oauth-business" || plan) {
    return { provider: "antigravity", kind: "subscription", ...(plan ? { plan } : {}) };
  }
  return { provider: "antigravity", kind: "unknown" };
};

/**
 * `ask_question` arguments (verified 1.5.6): `{ questions: [{ question,
 * options: string[], is_multi_select }] }`. The agent marks its pick with a
 * "(Recommended) " prefix on the option. Every question is kept, in the
 * array's order: the answer is the next message, and a question left off the
 * card would go unanswered with no sign it was asked. Only a runaway payload
 * is cut, at `ASK_QUESTION_LIMIT`, far past any real ask. A multi-select's own
 * answer ("Other") is the card's free text on the same step.
 */
const ASK_QUESTION_LIMIT = 50;

function antigravityAskQuestions(toolName: string, args: unknown): AcpAsyncQuestion[] | null {
  if (toolName !== "ask_question" || !args || typeof args !== "object") return null;
  const raw = (args as Record<string, unknown>).questions;
  if (!Array.isArray(raw)) return null;
  const questions = raw.flatMap((entry): AcpAsyncQuestion[] => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.trim() : "";
    if (!question) return [];
    const options = (Array.isArray(record.options) ? record.options : []).flatMap((option) => {
      if (typeof option !== "string" || !option.trim()) return [];
      const label = option.trim();
      const recommended = /^\(recommended\)\s*/i.exec(label);
      return [recommended
        ? { label: label.slice(recommended[0].length) || label, recommended: true }
        : { label }];
    });
    return [{ question: question.slice(0, 2_000), options: options.slice(0, 20), multiSelect: record.is_multi_select === true }];
  });
  return questions.length ? questions.slice(0, ASK_QUESTION_LIMIT) : null;
}

export const antigravityDialect = defineAcpDialect({
  providerId: "antigravity",
  displayName: "Antigravity",
  tier: "preview",
  binaryNames: ["agy", "antigravity"],
  buildSpawnPlan,

  // The CLI's modes are `default`, `accept-edits`, `plan` and `auto`. It has
  // no full-access mode, so Full access opens in `default` and ADE answers
  // every request (`hostAnswersFullAccess`). A mode the account does not
  // offer (`auto` on Gemini Enterprise) is refused and the chat stays in
  // `default`, which asks: never a broader posture than the user picked.
  // Plan is the exception: `default` lets edits through once approved, so a
  // refused Plan stops the chat instead of falling back.
  modeSetupRequired: (nativeMode) => nativeMode === "plan",
  nativeModeValue: (mode) => {
    switch (mode) {
      case "plan":
        return "plan";
      case "auto-edit":
        return "accept-edits";
      case "auto":
        return "auto";
      default:
        return "default";
    }
  },
  hostAnswersFullAccess: true,
  // `_meta.antigravity.systemPrompt.append` (advertised in `initialize`).
  systemPromptMeta: (append) => ({ antigravity: { systemPrompt: { append } } }),
  // A quota or API error arrives as `end_turn`; the session log says it failed.
  turnOutcome: watchAntigravityTurnOutcome,
  // Edit paths, a new file's text and command output (antigravitySessionUpdates.ts).
  normalizeSessionUpdate: normalizeAntigravitySessionUpdate,
  // A PDF sent as a resource (link or blob) never reaches the model; its
  // `read_file` reads one from a path (verified with a PDF, 1.5.6).
  readsBinaryAttachments: true,
  // A session agy cannot read fails every `session/load` with -32603, and one
  // that takes agy down does so on every try: either opens a new session.
  loadFailureOpensNewSession: true,
  // `ask_question` ends the turn; the answer is the next message.
  asyncQuestions: antigravityAskQuestions,
  // Subagent cards, read from agy's session logs (antigravityChildWork.ts).
  backgroundWork: createAntigravityBackgroundWork,
  // A child's thinking, replies and tools, from its own log (antigravitySubagentTranscript.ts).
  storedSubagentTranscript: antigravityStoredSubagentTranscript,
  // A message typed during a turn steers it: agy's 1.5.0 release added
  // "steering a running turn by sending another prompt" to `agy acp`, and
  // 1.5.20 refuses that second prompt only while the running one waits on
  // an answer ("the running prompt is waiting for a permission or question
  // answer; answer it or send session/cancel, then send this prompt
  // again"). It advertises nothing for it at `initialize`, so it is always
  // offered; a refusal stages the message for after the turn and stops the
  // tries for the session (`AcpSession.sendMidTurn`). Checked live on
  // 1.5.20: the steer takes the turn over, so the running prompt answers
  // `end_turn` at once and the steer's answer ends the turn (`followSteers`).
  midTurnMessage: {
    style: "prompt",
    advertised: () => true,
  },
  // DAEX's bundled skills as agy workspace skills. agy scans
  // `<folder>/.agents/skills` in "the folder where you start `agy`, plus any
  // folder that you add with `--add-dir` or `/add-dir`", walking up to the
  // folder's repository root (antigravity.google/docs/customization-discovery);
  // `agy acp` takes such folders as `session/new` `additionalDirectories`
  // (advertised in `sessionCapabilities`). The folder is the lane's skill
  // shim (`cursorAgentSkillShim.ts`), and agy lists its skills in the ACP `/`
  // menu, so `/daex-*` runs as agy's own skill. Sent on `session/new` only,
  // as for Kimi; whether a resumed conversation keeps the folder is not
  // checked. 1.5.20 also logs "Backend already running with other MCP servers
  // or project directories; this session's are not added to its
  // configuration", so a chat that joins a lane process started without the
  // folder (a personal chat first) may not get it. Not yet checked live.
  nativeSkillDirs: {
    mechanism: "antigravity-additional-directories",
    params: (dirs) => ({ additionalDirectories: [...dirs] }),
  },

  cancelStyle: "notification",
  // The recorded method is read at spawn, so two chats share a process only
  // when they would start it with the same credentials.
  poolEnvKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION"],
  oneProcessPerSession: false,
  advertiseFsCapability: false,
  advertiseTerminalCapability: false,
  initializeMeta: null,
  clientInfo: ADE_CLIENT_INFO,
  postSessionNewNotifications: () => [],
  // `/logout` signs the shared login out for every client on the machine;
  // Settings owns sign-in and sign-out, so the chat picker does not offer it.
  includeSlashCommand: (command) => command.name !== "logout",

  sessionIdPersistence: {
    assignableAtLaunch: false,
    sessionsDirName: null,
    idShape: "opaque",
  },

  authProbe: {
    // `authenticate` would open a browser sign-in. The probe only checks
    // `session/new` (see acpAuthProbe.ts); sign-in is the Settings action.
    methodId: null,
    loginCommand: null,
    signInHint: "Sign in from Settings > Providers > Antigravity",
    probeMayAuthenticate: false,
    // Ambient keys are removed from the agent's environment (the recorded
    // method decides), so none is offered as a way to sign in.
    apiKeyEnvVars: [],
  },

  degradationNotes: [
    "Antigravity cannot rewind or edit earlier turns. Undo on a message restores the files only; Antigravity still remembers what came after it.",
  ],

  extensionNotifications: {},
  usage: capability(antigravityUsage),
  localUsage: capabilityAbsent,
  readAccount: readAntigravityAccount,
  inferCompaction: true,
  usageUpdateAfterTurn: false,

  closeStyle: "close_request",
  closeSession: capability(standardClose),

  // `sessionCapabilities.resume` and `loadSession` are both advertised.
  loadPolicy: "resume_preferred",
  resumeSession: capability(standardResume),
  loadSession: capability(standardLoad),

  sessionConfig: capability(standardSetConfigOption),
  // The model is the `model` config option.
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: ANTIGRAVITY_CONFIG_OPTION_IDS,
  // `thought_level` lists the model's levels (1.5.19: low, medium, high, xhigh); only a level the session
  // offers is sent, and ADE's `none` has no equivalent.
  reasoningEffortOption: {
    configId: "thought_level",
    toAgentValue: (effort) => (effort === "none" ? null : effort),
  },
});
