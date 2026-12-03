import {
  AGENT_CHAT_ACP_PERMISSION_MODE_VALUES,
  AGENT_CHAT_COPILOT_CONTEXT_TIER_VALUES,
  AGENT_CHAT_COPILOT_PERMISSION_MODE_VALUES,
  AGENT_CHAT_DEVIN_PERMISSION_MODE_VALUES,
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES,
} from "../../../shared/types";
import type {
  AgentChatCreateArgs,
  AgentChatFileRef,
  AgentChatSendArgs,
  AgentChatSentByMetadata,
  AgentChatUpdateSessionArgs,
  ChatLaunchArgs,
  ChatLaunchChatArgs,
  ChatLaunchCompleteClientArgs,
  ChatLaunchIdArgs,
  ChatLaunchLaneConfig,
  ChatLaunchQueueMessageArgs,
} from "../../../shared/types";
import { chatLaunchKindOf, normalizeChatLaunchPriorStages } from "../../../shared/chatLaunch";
import { normalizeChatContextAttachments } from "../../../shared/chatContextAttachments";
import { normalizeCopilotAutoTier } from "../../../shared/copilotAutoTier";
import { normalizeHarnessPreset } from "../../../shared/harnessPresets";
import { normalizeLaneCreator } from "../../../shared/laneCreator";
import { parseLaneGitHubIssueValue } from "../../../shared/laneGitHubIssue";
import { parseLaneJiraIssueValue } from "../../../shared/laneJiraIssue";
import { parseLaneLinearIssueValue } from "../../../shared/laneLinearIssue";
import { normalizeLaneBranchVarValues } from "../../../shared/laneBranchName";
import { normalizeLaneStart } from "../../../shared/laneStart";
import { parseGuestCommentSelections, parseThreadCommentClientIds, type ChatThreadCommentSelection } from "../../../shared/threadComments";
import { isRecord } from "../shared/utils";
import { normalizeClientSendId } from "./chatClientSendLedger";

/** `{ clientSendId }` when the value is a usable id (`normalizeClientSendId`), else nothing. */
function clientSendIdField(value: unknown): { clientSendId?: string } {
  const clientSendId = normalizeClientSendId(value);
  return clientSendId ? { clientSendId } : {};
}

/**
 * The one parser for untrusted chat-launch input. Both entry points — the
 * desktop action domain (`chat.startLaunch` … in adeActions/registry.ts) and
 * the sync host's phone commands (syncRemoteCommandService.ts) — turn their raw
 * payloads into typed args here, so a launch is validated the same way
 * whichever client started it. The `chat.create` / `chat.send` field parsers
 * live here too because the launch builds on them; the sync host reuses them
 * for its direct chat commands.
 */

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** `value` when it is one of `values`; anything else is left out. */
function oneOf<T extends string>(value: unknown, values: readonly T[]): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? value as T : undefined;
}

function requireString(value: unknown, message: string): string {
  const parsed = asTrimmedString(value);
  if (!parsed) throw new Error(message);
  return parsed;
}

function requireRecord(value: unknown, actionName: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${actionName} expects an object payload.`);
  return value;
}

export function parseAgentChatFileRefs(value: unknown): AgentChatFileRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const attachments: AgentChatFileRef[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (entry.type === "image-url") {
      // Pasted image links: the chat service fetches them itself.
      const url = asTrimmedString(entry.url);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      attachments.push({ path: asTrimmedString(entry.path) ?? url, type: "image-url", url });
      continue;
    }
    const path = asTrimmedString(entry.path);
    let type: "image" | "file" | null = null;
    if (entry.type === "image") type = "image";
    else if (entry.type === "file") type = "file";
    if (!path || !type) continue;
    attachments.push({
      path,
      type,
      ...(entry.intent === "user_prompt" ? { intent: "user_prompt" as const } : {}),
    });
  }
  return attachments;
}

export function parseCursorConfigValues(
  value: unknown,
): AgentChatUpdateSessionArgs["cursorConfigValues"] | AgentChatCreateArgs["cursorConfigValues"] {
  if (value == null) return null;
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string | boolean | number] => (
        typeof entry[1] === "string"
        || typeof entry[1] === "boolean"
        || (typeof entry[1] === "number" && Number.isFinite(entry[1]))
      ))
      .map(([key, entryValue]): [string, string | boolean | number] => [key.trim(), entryValue])
      .filter(([key]) => key.length > 0),
  );
}

/**
 * The `chat.create` fields except the lane (which a new-lane launch assigns
 * itself) and `title`. Only `parseChatLaunchChat` reads `title`: this parser
 * also serves the plain `chat.create` call that the web client, the phone and
 * lane-share guests use, and those do not name chats.
 */
export function parseAgentChatCreateFields(value: Record<string, unknown>): Omit<AgentChatCreateArgs, "laneId"> {
  const parsed: Omit<AgentChatCreateArgs, "laneId"> = {
    provider: (asTrimmedString(value.provider) ?? "codex") as AgentChatCreateArgs["provider"],
    model: asTrimmedString(value.model) ?? "",
    ...(asTrimmedString(value.modelId) ? { modelId: asTrimmedString(value.modelId)! } : {}),
    ...(asTrimmedString(value.reasoningEffort) ? { reasoningEffort: asTrimmedString(value.reasoningEffort)! } : {}),
  };

  // Stamped by the runtime's RPC layer on an agent's launch, so the launch
  // record creates its chat with the same permission ceiling a direct create
  // gets. Only a well-formed value is kept.
  const actor = value.runtimeActor as AgentChatCreateArgs["runtimeActor"] | undefined;
  if (actor?.kind === "cto") parsed.runtimeActor = { kind: "cto" };
  else if (actor?.kind === "agent") {
    parsed.runtimeActor = { kind: "agent", chatSessionId: asTrimmedString(actor.chatSessionId) ?? null };
  }
  if ("sessionProfile" in value) parsed.sessionProfile = value.sessionProfile == null ? undefined : asTrimmedString(value.sessionProfile) as AgentChatCreateArgs["sessionProfile"];
  if ("permissionMode" in value) parsed.permissionMode = value.permissionMode == null ? undefined : asTrimmedString(value.permissionMode) as AgentChatCreateArgs["permissionMode"];
  if ("interactionMode" in value) parsed.interactionMode = value.interactionMode == null ? null : asTrimmedString(value.interactionMode) as AgentChatCreateArgs["interactionMode"];
  if ("claudePermissionMode" in value) parsed.claudePermissionMode = value.claudePermissionMode == null ? undefined : asTrimmedString(value.claudePermissionMode) as AgentChatCreateArgs["claudePermissionMode"];
  if ("claudeOutputStyle" in value) parsed.claudeOutputStyle = value.claudeOutputStyle == null ? null : asTrimmedString(value.claudeOutputStyle) ?? null;
  if ("codexApprovalPolicy" in value) parsed.codexApprovalPolicy = value.codexApprovalPolicy == null ? undefined : asTrimmedString(value.codexApprovalPolicy) as AgentChatCreateArgs["codexApprovalPolicy"];
  if ("codexSandbox" in value) parsed.codexSandbox = value.codexSandbox == null ? undefined : asTrimmedString(value.codexSandbox) as AgentChatCreateArgs["codexSandbox"];
  if ("codexConfigSource" in value) parsed.codexConfigSource = value.codexConfigSource == null ? undefined : asTrimmedString(value.codexConfigSource) as AgentChatCreateArgs["codexConfigSource"];
  if ("fastMode" in value || "codexFastMode" in value) {
    parsed.fastMode = asOptionalBoolean(value.fastMode) ?? asOptionalBoolean(value.codexFastMode);
  }
  // Fast's tier: "ultrafast" or plain Fast. Anything else is not a tier.
  if (value.fastTier === "ultrafast") parsed.fastTier = "ultrafast";
  if ("opencodePermissionMode" in value) parsed.opencodePermissionMode = value.opencodePermissionMode == null ? undefined : asTrimmedString(value.opencodePermissionMode) as AgentChatCreateArgs["opencodePermissionMode"];
  // The provider account a launch runs on (Claude and Codex only). The id
  // travels; the machine that owns the lane resolves it against its own store.
  const instanceId = asTrimmedString(value.instanceId);
  if (instanceId) parsed.instanceId = instanceId;
  if ("piProfileId" in value) parsed.piProfileId = value.piProfileId == null ? null : asTrimmedString(value.piProfileId) ?? null;
  if ("piProviderId" in value) parsed.piProviderId = value.piProviderId == null ? null : asTrimmedString(value.piProviderId) ?? null;
  if ("piModelId" in value) parsed.piModelId = value.piModelId == null ? null : asTrimmedString(value.piModelId) ?? null;
  if ("piSessionId" in value) parsed.piSessionId = value.piSessionId == null ? null : asTrimmedString(value.piSessionId) ?? null;
  if ("piSessionFile" in value) parsed.piSessionFile = value.piSessionFile == null ? null : asTrimmedString(value.piSessionFile) ?? null;
  if ("droidPermissionMode" in value) parsed.droidPermissionMode = value.droidPermissionMode == null ? undefined : (asTrimmedString(value.droidPermissionMode) ?? undefined) as AgentChatCreateArgs["droidPermissionMode"];
  // Each provider's own mode and tiers, so a launch (the cloud computer's, a
  // phone's start through sync) gets what the person picked, not only the
  // generic word. A value outside the provider's list is left out; the chat
  // then reads its mode from the generic word as before. Only values are
  // checked here: `createSession` decides when a provider's own mode and the
  // word disagree (plan wins, `sessionPermissionControls.ts`) and applies the
  // agent's permission ceiling to all of them, on every create path.
  const musePermissionMode = oneOf(value.musePermissionMode, AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES);
  if (musePermissionMode) parsed.musePermissionMode = musePermissionMode;
  const copilotPermissionMode = oneOf(value.copilotPermissionMode, AGENT_CHAT_COPILOT_PERMISSION_MODE_VALUES);
  if (copilotPermissionMode) parsed.copilotPermissionMode = copilotPermissionMode;
  const copilotContextTier = oneOf(value.copilotContextTier, AGENT_CHAT_COPILOT_CONTEXT_TIER_VALUES);
  if (copilotContextTier) parsed.copilotContextTier = copilotContextTier;
  if (value.copilotAutoTier === null) parsed.copilotAutoTier = null;
  else {
    // Saved and older clients' tiers (`balance`, `efficiency`, the runtime's
    // `hydrafusion` names) normalize to DAEX's own (`copilotAutoTier.ts`).
    const copilotAutoTier = normalizeCopilotAutoTier(value.copilotAutoTier);
    if (copilotAutoTier) parsed.copilotAutoTier = copilotAutoTier;
  }
  const acpPermissionMode = oneOf(value.acpPermissionMode, AGENT_CHAT_ACP_PERMISSION_MODE_VALUES);
  if (acpPermissionMode) parsed.acpPermissionMode = acpPermissionMode;
  const devinPermissionMode = oneOf(value.devinPermissionMode, AGENT_CHAT_DEVIN_PERMISSION_MODE_VALUES);
  if (devinPermissionMode) parsed.devinPermissionMode = devinPermissionMode;
  if ("cursorModeId" in value) parsed.cursorModeId = value.cursorModeId == null ? null : asTrimmedString(value.cursorModeId) ?? null;
  if ("cursorConfigValues" in value) parsed.cursorConfigValues = parseCursorConfigValues(value.cursorConfigValues);
  if ("requestedCwd" in value) parsed.requestedCwd = value.requestedCwd == null ? undefined : requireString(value.requestedCwd, "chat.create requires a non-empty requestedCwd when provided.");
  // A saved harness preset the caller picked (the phone's Custom section). The
  // runtime resolves it against its own account-scoped list and machine stores;
  // an id that no longer names a preset fails the chat's turns, not the create.
  if (asTrimmedString(value.presetId)) parsed.presetId = asTrimmedString(value.presetId)!;
  // The launching machine's copy of that preset, for a list not synced here yet.
  const presetSnapshot = parsed.presetId ? normalizeHarnessPreset(value.presetSnapshot) : null;
  if (presetSnapshot && presetSnapshot.id === parsed.presetId) parsed.presetSnapshot = presetSnapshot;

  return parsed;
}

/** Every `chat.send` field except the session; `text` is only type-checked here. */
function parseAgentChatMessageFields(value: Record<string, unknown>): Omit<AgentChatSendArgs, "sessionId" | "text"> {
  const attachments = parseAgentChatFileRefs(value.attachments);
  return {
    ...(asTrimmedString(value.displayText) ? { displayText: asTrimmedString(value.displayText)! } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(asTrimmedString(value.reasoningEffort) ? { reasoningEffort: asTrimmedString(value.reasoningEffort)! } : {}),
    ...(asTrimmedString(value.executionMode) ? { executionMode: asTrimmedString(value.executionMode)! as AgentChatSendArgs["executionMode"] } : {}),
    ...(asTrimmedString(value.interactionMode) ? { interactionMode: asTrimmedString(value.interactionMode)! as AgentChatSendArgs["interactionMode"] } : {}),
    // Send timing only (`chatSendTiming.ts`): when the person pressed Enter.
    ...(typeof value.clientSubmittedAtMs === "number" && Number.isFinite(value.clientSubmittedAtMs)
      ? { clientSubmittedAtMs: value.clientSubmittedAtMs }
      : {}),
  };
}

/** The guest comments the owner named for this send; only with the chat's own comments. */
export function guestCommentsField(includeThreadComments: boolean, value: unknown): { includeGuestComments?: ChatThreadCommentSelection[] } {
  const selections = includeThreadComments ? parseGuestCommentSelections(value) : undefined;
  return selections ? { includeGuestComments: selections } : {};
}

/** The comments a send must leave pending (`excludeThreadCommentClientIds`); only with the chat's own comments. */
export function excludedThreadCommentsField(includeThreadComments: boolean, value: unknown): { excludeThreadCommentClientIds?: string[] } {
  const clientIds = includeThreadComments ? parseThreadCommentClientIds(value) : undefined;
  return clientIds ? { excludeThreadCommentClientIds: clientIds } : {};
}

export function parseAgentChatSendArgs(value: Record<string, unknown>): AgentChatSendArgs {
  const messageFields = parseAgentChatMessageFields(value);
  const text = typeof value.text === "string" ? asTrimmedString(value.text) ?? "" : null;
  // A send that carries the chat's pending thread comments may have no text of
  // its own: the host builds the message from the comments.
  const includeThreadComments = value.includeThreadComments === true;
  if (text === null || (!text && !messageFields.attachments?.length && !includeThreadComments)) {
    throw new Error("chat.send requires text.");
  }
  return {
    sessionId: requireString(value.sessionId, "chat.send requires sessionId."),
    text,
    ...messageFields,
    ...(typeof value.compactFirst === "boolean" ? { compactFirst: value.compactFirst } : {}),
    ...(includeThreadComments ? { includeThreadComments: true } : {}),
    ...guestCommentsField(includeThreadComments, value.includeGuestComments),
    ...excludedThreadCommentsField(includeThreadComments, value.excludeThreadCommentClientIds),
    // A phone's offline queue or a web retry resends with the same id.
    ...clientSendIdField(value.clientSendId),
  };
}

/**
 * A launch's chat: the `chat.create` fields plus the harness selection the
 * desktop composer names by id (the brain resolves it against its own preset
 * and key stores), and the opening message. Unlike `chat.send`, the opening
 * message may have empty text when it carries only attachments or context (a
 * file-only or visual-context launch), and it keeps its attachments and cursor
 * runtime.
 */
function parseChatLaunchChat(value: unknown): ChatLaunchChatArgs {
  const rawChat = isRecord(value) ? value : null;
  if (!rawChat || !isRecord(rawChat.create) || !isRecord(rawChat.message)) {
    throw new Error("chat.startLaunch requires chat.create and chat.message.");
  }
  const rawCreate = rawChat.create;
  const rawMessage = rawChat.message;
  requireString(rawCreate.provider, "chat.startLaunch requires chat.create.provider.");
  if (typeof rawMessage.text !== "string") throw new Error("chat.startLaunch requires chat.message.text.");
  // An empty model is fine: the launch service auto-picks one (same as chat.create).
  const create: ChatLaunchChatArgs["create"] = {
    ...parseAgentChatCreateFields(rawCreate),
    ...(asTrimmedString(rawCreate.credentialId) ? { credentialId: asTrimmedString(rawCreate.credentialId)! } : {}),
    // A title the caller chose for the chat (`daex chat launch --title`); the
    // chat keeps it instead of an AI title. The launch's own `title` is only its label.
    ...(asTrimmedString(rawCreate.title) ? { title: asTrimmedString(rawCreate.title)! } : {}),
  };
  const runtime = rawMessage.runtime === "local" || rawMessage.runtime === "cloud" ? rawMessage.runtime : null;
  const remoteMcp = parseRemoteMcpTurnLabel(rawMessage.metadata);
  const sentBy = parseSentByMetadata(rawMessage.metadata);
  // Validated here, not only at send: the launch shows them to every client
  // while the lane is set up, and a malformed issue would break that bubble.
  const contextAttachments = normalizeChatContextAttachments(rawMessage.contextAttachments);
  const message: ChatLaunchChatArgs["message"] = {
    text: rawMessage.text,
    ...parseAgentChatMessageFields(rawMessage),
    ...(contextAttachments.length ? { contextAttachments } : {}),
    ...(runtime ? { runtime } : {}),
    ...(remoteMcp || sentBy ? { metadata: { ...(remoteMcp ? { remoteMcp } : {}), ...(sentBy ? { sentBy } : {}) } } : {}),
  };
  return { create, message };
}

/**
 * The opening-message metadata a launch keeps. Both are claims that only lower
 * trust (the message stops counting as the person's own), so the caller may
 * set them: which DAEX MCP app sent it, so the chat can show "via <app>"
 * (`remoteMcp`), and the chat that sent it for the person, today the CTO
 * (`sentBy`). Every other key stays the host's.
 */
function parseRemoteMcpTurnLabel(value: unknown): { connectionId: string; label: string } | null {
  if (!isRecord(value) || !isRecord(value.remoteMcp)) return null;
  const connectionId = asTrimmedString(value.remoteMcp.connectionId);
  const label = asTrimmedString(value.remoteMcp.label);
  return connectionId && label ? { connectionId, label: label.slice(0, 80) } : null;
}

function parseSentByMetadata(value: unknown): AgentChatSentByMetadata | null {
  if (!isRecord(value) || !isRecord(value.sentBy) || value.sentBy.kind !== "cto") return null;
  const sessionId = asTrimmedString(value.sentBy.sessionId);
  return { kind: "cto", ...(sessionId ? { sessionId: sessionId.slice(0, 200) } : {}) };
}

/**
 * A launch's lane mode, including the names older clients and saved launch
 * records use: `import` is `existing`; `root` and `child` are `new`.
 */
export function normalizeChatLaunchLaneMode(mode: unknown): ChatLaunchLaneConfig["mode"] | null {
  if (mode === "new" || mode === "root" || mode === "child") return "new";
  if (mode === "existing" || mode === "import") return "existing";
  return null;
}

/**
 * The optional lane recipe a client may attach to a new-lane launch. Unknown
 * modes are dropped (the launch then uses the project's new-lane defaults); a
 * malformed `start` is refused. Every other field is optional and trimmed.
 */
export function parseChatLaunchLaneConfig(value: unknown): ChatLaunchLaneConfig | undefined {
  if (!isRecord(value)) return undefined;
  const mode = normalizeChatLaunchLaneMode(value.mode);
  if (!mode) return undefined;
  const start = mode === "new" && value.start != null ? normalizeLaneStart(value.start) : null;
  if (mode === "new" && value.start != null && !start) throw new Error("Invalid lane start.");
  const branchRef = asTrimmedString(value.branchRef);
  const branchName = mode === "new" ? asTrimmedString(value.branchName) : null;
  // Typed values for the branch pattern's variables; a typed branch name wins over them.
  const branchVars = mode === "new" && !branchName ? normalizeLaneBranchVarValues(value.branchVars) : null;
  const templateId = asTrimmedString(value.templateId);
  const color = asTrimmedString(value.color);
  // The canonical strict parser, so a malformed issue degrades to null instead
  // of reaching the lane service and throwing on a missing field.
  const linearIssue = parseLaneLinearIssueValue(value.linearIssue);
  const githubIssue = mode === "new" ? parseLaneGitHubIssueValue(value.githubIssue) : null;
  const jiraIssue = mode === "new" ? parseLaneJiraIssueValue(value.jiraIssue) : null;
  // Only a pull request page (`…/owner/repo/pull/N`): the link step looks the PR up by it.
  const pullRequestUrl = mode === "existing" ? asTrimmedString(value.pullRequestUrl) : null;
  return {
    mode,
    ...(start ? { start } : {}),
    ...(branchRef ? { branchRef } : {}),
    ...(branchName ? { branchName } : {}),
    ...(branchVars ? { branchVars } : {}),
    ...(templateId ? { templateId } : {}),
    ...(color ? { color } : {}),
    ...(linearIssue ? { linearIssue } : {}),
    ...(githubIssue ? { githubIssue } : {}),
    ...(jiraIssue ? { jiraIssue } : {}),
    ...(pullRequestUrl && /^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+\/?$/i.test(pullRequestUrl) ? { pullRequestUrl } : {}),
    ...(mode === "new" && value.autoName === true ? { autoName: true } : {}),
  };
}

/**
 * `chat.startLaunch`. The lane and session ids are the launch's to assign; the
 * launch service normalizes and checks the reserved ids and auto-picks an
 * empty model, shared by every entry point.
 */
export function parseChatLaunchArgs(value: unknown): ChatLaunchArgs {
  const record = requireRecord(value, "chat.startLaunch");
  const launchId = requireString(record.launchId, "chat.startLaunch requires launchId.");
  const kind = chatLaunchKindOf(record.kind);
  const attachments = parseAgentChatFileRefs(record.attachments);
  const chat = kind === "chat" ? parseChatLaunchChat(record.chat) : undefined;
  const laneConfig = parseChatLaunchLaneConfig(record.laneConfig);
  // An ADE Cloud launch's desktop stages, for any kind. A `cloud` target is
  // the desktop's to act on, so a brain never parses one.
  const priorStages = normalizeChatLaunchPriorStages(record.priorStages);
  const setupStartedAt = asTrimmedString(record.setupStartedAt);
  // Set by the runtime that took the call (`callerLaneCreator`), or the sync
  // host for a paired device; checked again as untrusted input.
  const createdBy = normalizeLaneCreator(record.createdBy);
  return {
    kind,
    mode: record.mode === "background" ? "background" : "foreground",
    launchId,
    ...(createdBy ? { createdBy } : {}),
    ...(asTrimmedString(record.laneId) ? { laneId: asTrimmedString(record.laneId) } : {}),
    ...(asTrimmedString(record.laneName) ? { laneName: asTrimmedString(record.laneName) } : {}),
    prompt: typeof record.prompt === "string" ? record.prompt : "",
    ...(asTrimmedString(record.displayPrompt) ? { displayPrompt: asTrimmedString(record.displayPrompt) } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(laneConfig ? { laneConfig } : {}),
    ...(asTrimmedString(record.modelId) ? { modelId: asTrimmedString(record.modelId) } : {}),
    ...(asTrimmedString(record.provider) ? { provider: asTrimmedString(record.provider) } : {}),
    ...(asTrimmedString(record.title) ? { title: asTrimmedString(record.title) } : {}),
    ...(asTrimmedString(record.originClientId) ? { originClientId: asTrimmedString(record.originClientId) } : {}),
    ...(chat ? { chat } : {}),
    ...(priorStages.length ? { priorStages } : {}),
    ...(setupStartedAt && Number.isFinite(Date.parse(setupStartedAt)) ? { setupStartedAt } : {}),
  };
}

/** `chat.getLaunch` / `cancelLaunch` / `retryLaunch` / `startLaunchNow`. */
export function parseChatLaunchIdArgs(value: unknown, actionName: string): ChatLaunchIdArgs {
  const record = requireRecord(value, actionName);
  return { launchId: requireString(record.launchId, `${actionName} requires launchId.`) };
}

export function parseChatLaunchQueueMessageArgs(value: unknown): ChatLaunchQueueMessageArgs {
  const record = requireRecord(value, "chat.queueLaunchMessage");
  const attachments = parseAgentChatFileRefs(record.attachments);
  const contextAttachments = normalizeChatContextAttachments(record.contextAttachments);
  return {
    launchId: requireString(record.launchId, "chat.queueLaunchMessage requires launchId."),
    text: typeof record.text === "string" ? record.text : "",
    ...(asTrimmedString(record.displayText) ? { displayText: asTrimmedString(record.displayText)! } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(contextAttachments.length ? { contextAttachments } : {}),
    ...clientSendIdField(record.clientSendId),
  };
}

export function parseChatLaunchCompleteClientArgs(value: unknown): ChatLaunchCompleteClientArgs {
  const record = requireRecord(value, "chat.completeLaunchClient");
  return {
    launchId: requireString(record.launchId, "chat.completeLaunchClient requires launchId."),
    ...(asTrimmedString(record.sessionId) ? { sessionId: asTrimmedString(record.sessionId)! } : {}),
    ...(asTrimmedString(record.error) ? { error: asTrimmedString(record.error)! } : {}),
  };
}
