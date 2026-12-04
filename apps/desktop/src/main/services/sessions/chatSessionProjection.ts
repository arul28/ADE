import type {
  AgentChatCrossMachineHandoffRecord,
  AgentChatIdentityKey,
  AgentChatSessionSummary,
  ListSessionsArgs,
  SessionActiveGoal,
  TerminalSessionDetail,
  TerminalSessionSummary,
} from "../../../shared/types";
import { isTrackedAgentCliToolType } from "../../../shared/types/sessions";
import { chatGoalFromSnapshot } from "../../../shared/chatGoals";
import { sanitizeResumeTargetId } from "../../utils/terminalSessionSignals";
import { getErrorMessage } from "../shared/utils";
import { chatRuntimeStatusFields } from "../../../shared/chatSessionRuntimeProjection";
import type { SessionToolUseRecord } from "./sessionToolUseRecord";

type ChatProjectionServices = {
  sessionService: {
    list(args?: ListSessionsArgs): TerminalSessionSummary[];
    get(sessionId: string): TerminalSessionSummary | null;
  };
  ptyService?: {
    enrichSessions(sessions: TerminalSessionSummary[]): TerminalSessionSummary[];
    ensureResumeTargets?(sessionIds: string[]): Promise<void>;
    listAdditionalLiveSessionsForLane?(laneId: string): TerminalSessionSummary[];
  } | null;
  agentChatService?: {
    listSessions(
      laneId?: string,
      options?: { includeIdentity?: boolean; includeAutomation?: boolean; includeSideChats?: boolean; sessionIds?: readonly string[]; openOnly?: boolean },
    ): Promise<AgentChatSessionSummary[]>;
    getSessionSummary(sessionId: string): Promise<AgentChatSessionSummary | null>;
    getSessionIdentityKey(sessionId: string): Promise<AgentChatIdentityKey | null>;
    getSessionSideChatParentId(sessionId: string): Promise<string | null>;
    isSessionHiddenFromList?(sessionId: string): Promise<boolean>;
    listArchivedWorkingChats?(laneId: string): TerminalSessionSummary[];
    /** Each tracked agent CLI row's latest move to another machine (a chat's rides its summary). */
    getCliCrossMachineMoves?(sessionIds: readonly string[]): Map<string, AgentChatCrossMachineHandoffRecord>;
  } | null;
  /** The tools each session uses now (`sessionToolUseRecord.ts`); absent on a host without one. */
  sessionToolUse?: Pick<SessionToolUseRecord, "withToolUse"> | null;
  logger: {
    warn(event: string, data: Record<string, unknown>): void;
  };
};

/**
 * Every row with the tools it uses now (`toolUse`): chat and CLI rows alike,
 * after their own projection. A row whose marks name other machines (a shell
 * there, or a device, screen or App Control there) also carries
 * `remoteWorkActiveMachineKeys`, the field apps older than the record read for
 * their other-machine badge.
 */
function withSessionToolUse<T extends TerminalSessionSummary>(services: ChatProjectionServices, rows: T[]): T[] {
  if (!services.sessionToolUse) return rows;
  return services.sessionToolUse.withToolUse(rows).map((row) => {
    const machineKeys = [...new Set((row.toolUse ?? []).flatMap((use) => (use.machineKey ? [use.machineKey] : [])))];
    if (!machineKeys.length) return row;
    return { ...row, remoteWorkActiveMachineKeys: machineKeys };
  });
}

function sessionNeedsResumeTargetHydration(session: TerminalSessionSummary): boolean {
  if (!session.tracked || session.status === "running") return false;
  if (sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) return false;
  return (
    session.toolType === "claude"
    || session.toolType === "codex"
    || session.toolType === "claude-orchestrated"
    || session.toolType === "codex-orchestrated"
  );
}

export function isChatToolType(toolType: string | null | undefined): boolean {
  if (!toolType) return false;
  const normalized = toolType.trim().toLowerCase();
  return normalized === "cursor" || normalized.endsWith("-chat");
}

const COPILOT_PLAN_MODE_ID = "https://agentclientprotocol.com/protocol/session-modes#plan";

function acpCurrentModeId(chat: AgentChatSessionSummary): string | null {
  const value = chat.acpConfigSnapshot?.currentModeId
    ?? chat.acpConfigSnapshot?.configOptions?.find((option) => option.id === "mode")?.currentValue;
  // ACP config values can also be booleans or numbers; only strings are mode ids.
  return typeof value === "string" ? value : null;
}

/**
 * Read Planning only from the provider's current structured mode. Permission
 * labels and prompt text are not evidence that a provider is in plan mode.
 */
function chatIsPlanning(chat: AgentChatSessionSummary): boolean {
  switch (chat.provider) {
    case "claude":
      return chat.interactionMode === "plan";
    case "codex":
      // Permission policy does not prove Plan. The Codex turn path stamps the
      // collaboration mode only after the app-server accepts turn/start.
      return chat.codexEffectiveCollaborationMode === "plan";
    case "cursor": {
      // A provider mode snapshot can lag the explicit session mode during a
      // transition. Only fall back to it when the host has not reported an id.
      if (chat.cursorModeIdWasCleared || chat.cursorModeId !== undefined) {
        return chat.cursorModeId === "plan";
      }
      return chat.cursorModeSnapshot?.currentModeId === "plan";
    }
    case "droid":
      // read-only is Droid's permission posture. The SDK's native Spec mode is
      // represented by the explicit interactionMode ADE sends to the SDK.
      return chat.interactionMode === "plan";
    case "opencode":
      return chat.opencodePermissionMode === "plan";
    case "qwen":
    case "kimi": {
      return acpCurrentModeId(chat) === "plan";
    }
    case "copilot":
      return acpCurrentModeId(chat) === COPILOT_PLAN_MODE_ID;
    // Grok launches with native plan mode disabled because that mode hangs
    // external hosts. Pi has no provider-native current-mode signal.
    case "grok":
    case "pi":
    default:
      return false;
  }
}

/**
 * Persisted chat rows stay "running" so they remain resumable across provider
 * restarts. If chat-state projection is unavailable, treat that storage state
 * as quiet rather than presenting a false live/green session.
 */
export function fallbackUnprojectedChatSession(
  session: TerminalSessionSummary,
): TerminalSessionSummary {
  if (!isChatToolType(session.toolType) || session.status !== "running") return session;
  return {
    ...session,
    runtimeState: session.pendingInputItemId ? "waiting-input" : "idle",
    currentTurnStartedAt: null,
    chatIdleSinceAt: session.chatIdleSinceAt ?? null,
  };
}

/** A goal still in play (not reached, cleared, or cancelled), or null. Every provider's record (`chatGoalFromSnapshot`). */
export function projectActiveGoal(chat: AgentChatSessionSummary): SessionActiveGoal | null {
  const goal = chatGoalFromSnapshot(chat);
  if (!goal || goal.status === "reached") return null;
  return { provider: chat.provider, objective: goal.objective, status: goal.status };
}

/**
 * Project chat runtime state and spawn lineage onto its terminal row.
 * All desktop surfaces use this mapping so list, detail, and lane summaries do
 * not disagree about whether an agent is running or waiting.
 */
export function projectChatOntoSession(
  session: TerminalSessionSummary,
  chat: AgentChatSessionSummary,
  /**
   * Identity key of this chat's spawn parent, when the parent IS an
   * identity session (today: the CTO). Resolved by the caller from HOST state —
   * the same `listSessions` answer this projection is built from — because the
   * parent's identity is a fact about the parent row, and a renderer-side cache
   * of it would go stale the moment a chat is reparented or the CTO thread is
   * recreated.
   *
   * Passed in rather than read off `chat` for the same reason
   * `orchestrationParentSessionId` is: a summary describes ITSELF, and asking
   * one row to carry a claim about a different row is how the two drift.
   */
  parentIdentityKey?: string | null,
  parentBotId?: string | null,
): TerminalSessionSummary {
  const base: TerminalSessionSummary = {
    ...session,
    currentTurnStartedAt: chat.currentTurnStartedAt ?? null,
    nextWakeAt: chat.nextWakeAt,
    ...(chat.activePrWatch ? { activePrWatch: chat.activePrWatch } : {}),
    ...(chat.awaitingOwnWorkAt ? { awaitingOwnWorkAt: chat.awaitingOwnWorkAt } : {}),
    usageLimitParkedUntil: chat.usageLimitParkedUntil ?? null,
    usageLimitResume: chat.usageLimitResume ?? null,
    chatActivityMode: chatIsPlanning(chat) ? "planning" : null,
    activeBackgroundTaskCount: chat.activeBackgroundTaskCount ?? 0,
    ...(chat.turnOpenWorkCount != null ? { turnOpenWorkCount: chat.turnOpenWorkCount } : {}),
    ...(projectActiveGoal(chat) ? { activeGoal: projectActiveGoal(chat) } : {}),
    ...(chat.backgroundWork ? { backgroundWork: chat.backgroundWork } : {}),
    ...(chat.backgroundWorkSince ? { backgroundWorkSince: chat.backgroundWorkSince } : {}),
    ...(chat.runtimeProcesses?.length ? { runtimeProcesses: chat.runtimeProcesses } : {}),
    ...(chat.modelHandoffHistory?.length
      ? { modelHandoffHistory: chat.modelHandoffHistory }
      : {}),
    ...(chat.crossMachineHandoff ? { crossMachineHandoff: chat.crossMachineHandoff } : {}),
    ...(chat.crossMachineBatchApproval ? { crossMachineBatchApproval: chat.crossMachineBatchApproval } : {}),
    // Whatever the provider actually reported, and nothing more. A blank or
    // absent model must stay absent on the row: the card renders the chip only
    // when there is a real answer, so "we do not know" and "no model" have to
    // be the same value here rather than an empty string the UI has to re-test.
    ...(chat.model?.trim() ? { model: chat.model.trim() } : {}),
    ...(chat.modelId?.trim() ? { modelId: chat.modelId.trim() } : {}),
    ...(chat.claudeTag !== undefined ? { claudeTag: chat.claudeTag } : {}),
    // Absent stays absent: a chat on the provider's default account has no id
    // to report, and writing an explicit null would make every row carry the
    // field so "default account" and "unknown" read the same.
    ...(chat.instanceId?.trim() ? { instanceId: chat.instanceId.trim() } : {}),
    // Same rule for the brain a preset named: absent stays absent, so a row
    // with no preset and a row whose preset could not be read are not made to
    // look alike by an explicit null.
    ...(chat.presetId?.trim() ? { presetId: chat.presetId.trim() } : {}),
    ...(chat.credentialId?.trim() ? { credentialId: chat.credentialId.trim() } : {}),
    ...(chat.orchestrationParentSessionId
      ? { orchestrationParentSessionId: chat.orchestrationParentSessionId }
      : {}),
    ...(chat.launchedBySessionId ? { launchedBySessionId: chat.launchedBySessionId } : {}),
    // Only stamped when there genuinely is an identity parent. Writing an
    // explicit `null` would make every ordinary spawned chat carry the field,
    // and "present but null" and "absent" would then have to mean the same
    // thing at every read site — one more invariant for no gain.
    // The caller's resolution wins, and the chat service's own field is the
    // fallback — either side may be the one that knows, and both read the same
    // host state, so they cannot disagree about a parent that exists.
    ...(chat.orchestrationParentSessionId && (parentIdentityKey ?? chat.parentIdentityKey)
      ? { parentIdentityKey: parentIdentityKey ?? chat.parentIdentityKey }
      : {}),
    ...(chat.orchestrationParentSessionId && parentBotId ? { parentBotId } : {}),
    ...(chat.spawnKind ? { spawnKind: chat.spawnKind } : {}),
    ...(chat.sideChatSessionId ? { sideChatSessionId: chat.sideChatSessionId } : {}),
    // Recent commands on other machines (their shells). Which of them the
    // chat uses now is a `toolUse` mark (`sessionToolUseRecord.ts`).
    ...(chat.remoteWork?.length ? { remoteWork: chat.remoteWork } : {}),
    ...(chat.steeringInput ? { steeringInput: true } : {}),
    ...(chat.asyncQuestion ? { asyncQuestion: true } : {}),
    ...(chat.promptCache ? { chatPromptCache: chat.promptCache } : {}),
    lastActivityAt: chat.lastActivityAt ?? session.lastActivityAt ?? null,
    ...(chat.cursorCloudAgentId ? { cursorCloudAgentId: chat.cursorCloudAgentId } : {}),
    ...(chat.cursorRuntime ? { cursorRuntime: chat.cursorRuntime } : {}),
  };
  // The shared mapping (`chatRuntimeStatusFields`), so the Lanes overview reads
  // a chat it only has the summary of the same way.
  const runtime = chatRuntimeStatusFields(session, chat);
  return runtime ? { ...base, ...runtime } : fallbackUnprojectedChatSession(base);
}

export function projectChatSummariesOntoSessions(
  sessions: TerminalSessionSummary[],
  allChats: AgentChatSessionSummary[],
  includeSideChats = false,
): TerminalSessionSummary[] {
  const hiddenSessionIds = new Set<string>();
  /**
   * Identity sessions, by id, so a CHILD can be told who its parent is.
   *
   * The identity rows are in `allChats` (the caller asks for the window's with
   * `includeIdentity: true`, and reads the page's others by id) and are indexed
   * here to be filtered OUT of the roster — the CTO thread is hidden from every session list. Keying their
   * identity here costs one map and makes the lineage stamp a pure function of
   * host state: no extra fetch, no renderer cache, and nothing to go stale.
   */
  const identityBySessionId = new Map<string, Pick<AgentChatSessionSummary, "identityKey" | "botId">>();
  const chatSummaryBySessionId = new Map<string, AgentChatSessionSummary>();
  for (const chat of allChats) {
    // Side chats are absent from Work but count when checking a lane's open work.
    if (chat.sideChatParentSessionId && !includeSideChats) {
      hiddenSessionIds.add(chat.sessionId);
      continue;
    }
    if (chat.identityKey) {
      hiddenSessionIds.add(chat.sessionId);
      identityBySessionId.set(chat.sessionId, chat);
    } else {
      chatSummaryBySessionId.set(chat.sessionId, chat);
    }
  }

  return sessions
    .filter((session) => !hiddenSessionIds.has(session.id))
    .map((session) => {
      if (!isChatToolType(session.toolType)) return session;
      const chat = chatSummaryBySessionId.get(session.id);
      if (!chat) return fallbackUnprojectedChatSession(session);
      const parent = chat.orchestrationParentSessionId
        ? identityBySessionId.get(chat.orchestrationParentSessionId)
        : undefined;
      return projectChatOntoSession(session, chat, parent?.identityKey ?? null, parent?.botId);
    });
}

/**
 * The chat rows a list must still hide when its chat summary read failed: the
 * CTO thread (it has its own page) and side chats (each lives inside its main
 * chat). Each row is checked by id. A row whose own check also fails stays
 * listed, as it did before, and the failures are logged once.
 */
export async function chatRowsHiddenAfterFailedRead(
  agentChatService: Pick<
    NonNullable<ChatProjectionServices["agentChatService"]>,
    "getSessionIdentityKey" | "getSessionSideChatParentId"
  >,
  sessions: readonly TerminalSessionSummary[],
  logger: ChatProjectionServices["logger"],
): Promise<Set<string>> {
  const hidden = new Set<string>();
  let unchecked = 0;
  let firstError: string | null = null;
  for (const session of sessions) {
    if (!isChatToolType(session.toolType)) continue;
    try {
      if (
        await agentChatService.getSessionIdentityKey(session.id)
        || await agentChatService.getSessionSideChatParentId(session.id)
      ) hidden.add(session.id);
    } catch (error) {
      unchecked += 1;
      firstError ??= getErrorMessage(error);
    }
  }
  if (unchecked) logger.warn("sessions.chat_visibility_check_failed", { uncheckedRows: unchecked, error: firstError });
  return hidden;
}

export async function listSessionsWithChatProjection(
  services: ChatProjectionServices,
  args: ListSessionsArgs = {},
): Promise<TerminalSessionSummary[]> {
  const filterLiveStatus = Boolean(args.openOnly && args.status);
  let listedSessions = services.sessionService.list(filterLiveStatus
    ? { ...args, status: undefined, limit: null }
    : args);
  const missingResumeTargetIds = listedSessions
    .filter(sessionNeedsResumeTargetHydration)
    .slice(0, 10)
    .map((session) => session.id);
  if (!args.openOnly && missingResumeTargetIds.length > 0 && services.ptyService?.ensureResumeTargets) {
    try {
      await services.ptyService.ensureResumeTargets(missingResumeTargetIds);
      listedSessions = services.sessionService.list(args);
    } catch (error) {
      services.logger.warn("sessions.resume_target_hydration_failed", {
        sessionIds: missingResumeTargetIds,
        err: String(error),
      });
    }
  }
  let sessions = services.ptyService
    ? services.ptyService.enrichSessions(listedSessions)
    : listedSessions;
  const laneId = typeof args.laneId === "string" ? args.laneId.trim() : "";
  let allChats: AgentChatSessionSummary[] = [];
  if (services.agentChatService) {
    try {
      // Only the chats this page lists are summarized. The list reads only the
      // newest chats (of the lane, when one is given). A page chat it did not return
      // and a spawn parent it did not return (outside the page, in another lane, or
      // older than that window) are checked by id. Only an identity row or a side
      // chat is then summarized and kept: it is hidden from the roster (and an
      // identity row indexed as a parent).
      // Any other chat outside the window keeps its unprojected row, as on main.
      const shownChatIds = sessions
        .filter((session) => isChatToolType(session.toolType))
        .map((session) => session.id);
      if (shownChatIds.length > 0) {
        allChats = await services.agentChatService.listSessions(laneId || undefined, {
          includeIdentity: true,
          includeAutomation: true,
          includeSideChats: true,
          sessionIds: shownChatIds,
          ...(args.openOnly ? { openOnly: true } : {}),
        });
        const summarized = new Set(allChats.map((chat) => chat.sessionId));
        const readIds = new Set<string>(shownChatIds.filter((id) => !summarized.has(id)));
        for (const chat of allChats) {
          const parentId = chat.orchestrationParentSessionId;
          if (parentId && !summarized.has(parentId)) readIds.add(parentId);
        }
        for (const id of readIds) {
          const hidden = services.agentChatService.isSessionHiddenFromList
            ? await services.agentChatService.isSessionHiddenFromList(id)
            : Boolean(await services.agentChatService.getSessionIdentityKey(id))
              || Boolean(await services.agentChatService.getSessionSideChatParentId(id));
          if (!hidden) continue;
          const chat = await services.agentChatService.getSessionSummary(id);
          if (chat) allChats.push(chat);
        }
      }
    } catch (error) {
      services.logger.warn("sessions.chat_projection_failed", {
        laneId: laneId || null,
        error: getErrorMessage(error),
      });
      if (args.openOnly) throw error;
      // The read failed, so nothing above hid the CTO thread or a side chat.
      // Check those rows one by one instead of listing them as Work chats.
      const summarized = new Set(allChats.map((chat) => chat.sessionId));
      const hidden = await chatRowsHiddenAfterFailedRead(
        services.agentChatService,
        sessions.filter((session) => !summarized.has(session.id)),
        services.logger,
      );
      if (hidden.size) sessions = sessions.filter((session) => !hidden.has(session.id));
    }
  }
  const projected = projectChatSummariesOntoSessions(sessions, allChats, args.openOnly);
  if (!args.openOnly) return withSessionToolUse(services, withCliCrossMachineMoves(services, projected));
  const matches = (row: TerminalSessionSummary) =>
    (!args.status || row.status === args.status)
    && (!args.toolTypes?.length || (row.toolType != null && args.toolTypes.includes(row.toolType)))
    && (!args.chatSessionId?.trim() || row.chatSessionId === args.chatSessionId.trim());
  const live = laneId ? [
    ...(services.ptyService?.listAdditionalLiveSessionsForLane?.(laneId) ?? []),
    ...(services.agentChatService?.listArchivedWorkingChats?.(laneId) ?? []),
  ] : [];
  if (!live.length && !filterLiveStatus) return withSessionToolUse(services, projected);
  // A chat may be archived or a PTY detached while the roster is being projected.
  const liveIds = new Set(live.map((session) => session.id));
  const combined = [...projected.filter((session) => !liveIds.has(session.id)), ...live].filter(matches);
  const limit = args.limit === null ? -1 : args.limit ?? 200;
  if (limit < 0) return withSessionToolUse(services, combined);
  return withSessionToolUse(
    services,
    combined.sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt)).slice(0, limit),
  );
}

/**
 * A tracked agent CLI row carries its latest move to another machine the way
 * a chat's row does (`crossMachineHandoff`): the Work menu, the row's chip
 * and its moved-away state read it.
 */
function withCliCrossMachineMoves(
  services: ChatProjectionServices,
  sessions: TerminalSessionSummary[],
): TerminalSessionSummary[] {
  const read = services.agentChatService?.getCliCrossMachineMoves;
  if (!read) return sessions;
  const cliIds = sessions
    .filter((session) => session.tracked && isTrackedAgentCliToolType(session.toolType ?? null))
    .map((session) => session.id);
  if (!cliIds.length) return sessions;
  let moves: Map<string, AgentChatCrossMachineHandoffRecord>;
  try {
    moves = read.call(services.agentChatService, cliIds);
  } catch (error) {
    services.logger.warn("sessions.cli_move_projection_failed", { error: getErrorMessage(error) });
    return sessions;
  }
  if (!moves.size) return sessions;
  return sessions.map((session) => {
    const record = moves.get(session.id);
    return record ? { ...session, crossMachineHandoff: record } : session;
  });
}

export async function getSessionWithChatProjection(
  services: ChatProjectionServices,
  sessionId: string,
): Promise<TerminalSessionDetail | null> {
  let persisted = services.sessionService.get(sessionId);
  if (!persisted) return null;
  if (sessionNeedsResumeTargetHydration(persisted) && services.ptyService?.ensureResumeTargets) {
    try {
      await services.ptyService.ensureResumeTargets([sessionId]);
      persisted = services.sessionService.get(sessionId) ?? persisted;
    } catch (error) {
      services.logger.warn("sessions.resume_target_hydration_failed", {
        sessionIds: [sessionId],
        err: String(error),
      });
    }
  }
  const session = services.ptyService?.enrichSessions([persisted])[0] ?? persisted;
  const one = (row: TerminalSessionDetail): TerminalSessionDetail => withSessionToolUse(services, [row])[0] ?? row;
  if (!isChatToolType(session.toolType)) return one(withCliCrossMachineMoves(services, [session])[0] ?? session);
  try {
    const chat = await services.agentChatService?.getSessionSummary(sessionId);
    if (!chat) return one(fallbackUnprojectedChatSession(session));
    // Same fact, same source, one row at a time: the detail path has no roster
    // to index, so it asks the host for the parent directly rather than letting
    // the caller supply an answer the list path derived.
    let parent: AgentChatSessionSummary | null = null;
    if (chat.orchestrationParentSessionId && services.agentChatService) {
      parent = await services.agentChatService.getSessionSummary(
        chat.orchestrationParentSessionId,
      );
    }
    return one(projectChatOntoSession(session, chat, parent?.identityKey ?? null, parent?.botId));
  } catch (error) {
    services.logger.warn("sessions.chat_projection_failed", {
      sessionId,
      error: getErrorMessage(error),
    });
    return one(fallbackUnprojectedChatSession(session));
  }
}
