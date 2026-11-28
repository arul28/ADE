import type { WebSocket } from "ws";
import type {
  LaneShareTerminalInputRefusalCode,
  SyncCommandAckPayload,
  SyncCommandPayload,
  SyncCommandResultPayload,
  SyncTerminalInputAckPayload,
} from "../../../../desktop/src/shared/types";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import type { createAgentChatService } from "../../../../desktop/src/main/services/chat/agentChatService";
import type { LaneShareMessageClaim, LaneShareRightsStore } from "../../../../desktop/src/main/services/lanes/laneShareRightsStore";
import { toOptionalString } from "../../../../desktop/src/main/services/shared/utils";
import type { LaneShareEvent } from "../../../../desktop/src/shared/types/laneShare";
import {
  laneShareCliTypingFor,
  laneShareRightsEnded,
  laneShareRightsForHost,
  type LaneShareGuestPresence,
  type LaneShareGuestState,
} from "../../../../desktop/src/shared/laneShareRights";
import {
  evaluateLaneShareGuestCommand,
  filterLaneShareGuestCommandResult,
  LANE_SHARE_GUEST_HOST_COMMANDS,
  LANE_SHARE_GUEST_INBOUND,
  laneShareGuestFileRequest,
  laneShareGuestMayReceive,
  laneShareGuestMaySeeSession,
  laneShareGuestSessionInfo,
  laneShareGuestTakeRate,
  type LaneShareGuestRefusal,
  type LaneShareGuestRole,
  type LaneShareGuestSessionInfo,
} from "./laneShareGuestPolicy";
import {
  filterLaneShareActionHistory,
  filterLaneShareHistory,
  laneShareEventBeforeCutoff,
  laneShareHideMachines,
  laneShareHideModels,
  laneShareScrubEmbeddedHistory,
  laneShareScrubFileResponse,
  laneShareScrubOwnerOnlyCards,
} from "./laneShareGuestScrub";
import { createLaneShareGuestCommandPrep } from "./laneShareGuestCommandPrep";
import { LaneShareMoveError, type LaneShareMoveService } from "./laneShareMoveService";
import type { ParsedSyncEnvelope } from "./syncProtocol";
import type { ChatScopeRequest, LaneShareGuestPeer, LaneShareGuestSyncHostDeps, LaneShareTurnOwner, LaneShareWorktreeLookup } from "./laneShareGuestTypes";
import {
  commandErrorResult,
  evaluateRemoteCommandPolicy,
  type SyncRemoteCommandExecutionContext,
} from "./syncRemoteCommandService";

/**
 * The lane share guest gates of the sync host (`laneShareGuestHost.ts` owns
 * the connection and the grants): the outbound gate in the host's `send*`,
 * the queued and unqueued inbound gates, and the guest command path. Every
 * gate is default refuse.
 */

/** A guest command's budget, set by the sync host's envelope timer (`handleCommandEnvelope`). */
export type LaneShareGuestCommandBudget = {
  read: boolean;
  budgetMs: number;
  /** Set here: answers a read that ran out of budget. */
  onExpired: (() => void) | null;
};

export type LaneShareGuestGatesDeps = LaneShareGuestSyncHostDeps & {
  args: {
    logger: Logger;
    projectId?: string | null;
    agentChatService?: ReturnType<typeof createAgentChatService>;
    laneShareMoves?: LaneShareMoveService | null;
    /** The owner's share events (a counted guest message moves the usage). */
    onLaneShareEvent?: (event: LaneShareEvent) => void;
    /** This machine's `process.platform` (the default): a Windows host takes no guest CLI typing. */
    platform?: NodeJS.Platform;
    /** The project folder (staged chat attachments live in its `.ade/attachments`). */
    projectRoot?: string | null;
    /** Where a lane's worktree is on this host (guest image and turn diff reads). */
    laneService?: LaneShareWorktreeLookup | null;
  };
  /** The guest host's state and rules. */
  host: {
    laneShareRights: LaneShareRightsStore | null;
    laneShareGuestPeersBySocket: ReadonlyMap<WebSocket, LaneShareGuestPeer>;
    laneShareTurnOwners: Map<string, LaneShareTurnOwner>;
    laneShareRunningTurns: Map<string, string | null>;
    resolveLaneShareSession(sessionId: string): LaneShareGuestSessionInfo | null;
    laneShareHistoryCutoffFor(role: LaneShareGuestRole): number | null;
    laneShareLaneState(laneId: string | null | undefined): "active" | "archived" | "missing";
    connectedLaneShareGuests(): LaneShareGuestPeer[];
    endLaneShareGuest(peer: LaneShareGuestPeer, role: LaneShareGuestRole, reason: string): void;
    earliestLaneShareEnd(a: number | null, b: number | null): number | null;
  };
};

/** How often a guest's counted messages refresh the owner's usage line at most. */
const LANE_SHARE_USAGE_NOTICE_MS = 5_000;

export function createLaneShareGuestGates(deps: LaneShareGuestGatesDeps) {
  const {
    args,
    sendRequired,
    remoteCommandService,
    readBrainMetadata,
    getLocalActiveLaneIds,
    hostProjectIdAliases,
    projectIdMatchesHost,
    safeObjectValue,
    requestedProjectChatScope,
    normalizeTerminalInputId,
  } = deps;
  const {
    laneShareRights,
    laneShareGuestPeersBySocket,
    laneShareTurnOwners,
    laneShareRunningTurns,
    resolveLaneShareSession,
    laneShareHistoryCutoffFor,
    laneShareLaneState,
    connectedLaneShareGuests,
    endLaneShareGuest,
    earliestLaneShareEnd,
  } = deps.host;

  /** Usage notices to the owner: one per grant at most every few seconds, so a busy guest costs few list reads. */
  const pendingUsageNotices = new Map<string, ReturnType<typeof setTimeout>>();
  /** Guest sends running per grant and chat: a failed send keeps a turn record another send still needs. */
  const turnSendsInFlight = new Map<string, number>();
  function noteLaneShareUsageChanged(role: LaneShareGuestRole): void {
    if (!args.onLaneShareEvent || pendingUsageNotices.has(role.grantId)) return;
    const grantId = role.grantId;
    const laneId = role.grants[0]?.laneId ?? null;
    const timer = setTimeout(() => {
      pendingUsageNotices.delete(grantId);
      args.onLaneShareEvent?.({ type: "lane_share_changed", grantId, laneId });
    }, LANE_SHARE_USAGE_NOTICE_MS);
    timer.unref?.();
    pendingUsageNotices.set(grantId, timer);
  }

  /**
   * Default refuse for everything that leaves this host toward a guest.
   * Returns the payload to send (history from before the share removed when
   * the rights hide it), or null to send nothing. Other peers pay one map
   * lookup.
   */
  function laneShareGuestOutboundPayload<TPayload>(ws: WebSocket, type: string, payload: TPayload): { payload: TPayload } | null {
    const role = laneShareGuestPeersBySocket.get(ws)?.laneShareGuest;
    if (!role) return { payload };
    const blocked = (): null => {
      args.logger.debug("sync_host.lane_share_guest_outbound_blocked", { type, guestUserId: role.userId });
      return null;
    };
    if (!laneShareGuestMayReceive(role, type, payload, resolveLaneShareSession)) return blocked();
    // A file read runs after its admission: an owner who turned the file
    // switch off meanwhile gets no answer sent.
    if (type === "file_response" && !role.rights.tools.file) return blocked();
    const out = (value: TPayload) => {
      const scrubbed = laneShareHideModels(
        laneShareScrubOwnerOnlyCards(type === "file_response" ? laneShareScrubFileResponse(value) : value),
        role.rights,
      );
      // The hello reply carries the id made for this share (`laneShareOpaqueHostId`).
      return { payload: type === "hello_ok" ? scrubbed : laneShareHideMachines(scrubbed, role.rights) };
    };
    const cutoff = laneShareHistoryCutoffFor(role);
    if (cutoff == null) return out(payload);
    if (type === "chat_event") {
      if (laneShareEventBeforeCutoff(payload, cutoff)) return blocked();
      // A fresh event can carry a whole stored list: each item by its own time.
      return out(laneShareScrubEmbeddedHistory(payload, cutoff) as TPayload);
    }
    // A tool result can belong to a turn from before the share; it carries no time.
    if (type === "chat_tool_result") return blocked();
    if (type === "chat_subscribe" || type === "chat_history") {
      return out(filterLaneShareHistory(payload, cutoff) as TPayload);
    }
    if (type === "terminal_snapshot" || type === "terminal_history") {
      // Terminal output carries no time per line: a session that started
      // before the share shows its live output only.
      const sessionId = payload && typeof payload === "object" ? (payload as { sessionId?: unknown }).sessionId : null;
      const info = typeof sessionId === "string" ? laneShareGuestSessionInfo(role, sessionId, resolveLaneShareSession) : null;
      if (!info || info.startedAtMs == null || info.startedAtMs < cutoff) return blocked();
    }
    return out(payload);
  }

  /** A typing refusal's code on the wire: `lane_share_*` or `forbidden_command`, and nothing else. */
  function laneShareTerminalRefusalCode(code: string): LaneShareTerminalInputRefusalCode {
    return code.startsWith("lane_share_") ? code as `lane_share_${string}` : "forbidden_command";
  }

  /**
   * Queued inbound gate for a guest. Unlisted types are refused; a type that
   * names a session needs that session to be in a granted lane on this host.
   * A refused envelope gets no reply, so a guest cannot tell whether a
   * session of another lane exists.
   */
  function admitLaneShareGuestEnvelope(peer: LaneShareGuestPeer, role: LaneShareGuestRole, envelope: ParsedSyncEnvelope): boolean {
    const rule = LANE_SHARE_GUEST_INBOUND.get(envelope.type);
    const payload = safeObjectValue(envelope.payload);
    let admitted = false;
    if (!laneShareGuestTakeRate(role)) {
      admitted = false;
    } else if (rule === "none" || rule === "command") {
      admitted = true;
    } else if (rule === "session") {
      // Only the active project's chats: never a personal or another project's chat.
      const projectScoped = envelope.type.startsWith("chat_")
        ? payload?.chatScope == null && requestedProjectChatScope(payload as ChatScopeRequest | null) === "project"
        : true;
      // A tool result can belong to a turn from before the share, and it has no time.
      const historyHidden = envelope.type === "chat_tool_result" && laneShareHistoryCutoffFor(role) != null;
      admitted = projectScoped
        && !historyHidden
        && laneShareGuestMaySeeSession(role, payload?.sessionId, resolveLaneShareSession);
    } else if (rule === "file") {
      // Rebuilt from the listed read arguments, in the granted lane's worktree.
      const rebuilt = laneShareGuestFileRequest(role, envelope.payload);
      if (rebuilt && laneShareLaneState(String(rebuilt.args.workspaceId)) === "active") {
        envelope.payload = rebuilt;
        admitted = true;
      }
    }
    if (!admitted) {
      args.logger.warn("sync_host.lane_share_guest_refused_envelope", {
        type: envelope.type,
        guestUserId: role.userId,
      });
    }
    return admitted;
  }

  /**
   * The whole command path for a guest. Never the command cache, never another
   * project. Every command gets exactly one result: its own, the timeout of a
   * read past its budget (a late result after it is not sent), or the error of
   * a step that threw before the command ran.
   */
  async function handleLaneShareGuestCommand(
    peer: LaneShareGuestPeer,
    role: LaneShareGuestRole,
    requestId: string | null,
    payload: SyncCommandPayload,
    signal: AbortSignal,
    budget: LaneShareGuestCommandBudget | null,
  ): Promise<void> {
    const commandId = toOptionalString(payload.commandId) ?? requestId ?? `cmd-${Date.now()}`;
    const action = typeof payload.action === "string" ? payload.action : "";
    let answered = false;
    const sendResult = (result: SyncCommandResultPayload): void => {
      if (answered) return;
      answered = true;
      sendRequired(peer, "command_result", result, requestId, { action });
    };
    if (budget?.read) {
      budget.onExpired = () => sendResult({
        commandId,
        ok: false,
        error: {
          code: "command_timeout",
          message: `${action} took longer than ${Math.round(budget.budgetMs / 1000)} s on this computer. Try again.`,
        },
      });
    }
    try {
      await runLaneShareGuestCommand(peer, role, requestId, payload, signal, commandId, action, sendResult);
    } catch (error) {
      sendResult(commandErrorResult(commandId, error));
      throw error;
    }
  }

  async function runLaneShareGuestCommand(
    peer: LaneShareGuestPeer,
    role: LaneShareGuestRole,
    requestId: string | null,
    payload: SyncCommandPayload,
    signal: AbortSignal,
    commandId: string,
    action: string,
    sendResult: (result: SyncCommandResultPayload) => void,
  ): Promise<void> {
    const reply = (result: SyncCommandResultPayload, ack: SyncCommandAckPayload): void => {
      sendRequired(peer, "command_ack", ack, requestId, { action });
      sendResult(result);
    };
    const reject = (message: string, code = "forbidden_command", resetAt?: number | null): void => {
      args.logger.warn("sync_host.lane_share_guest_refused_command", { action, code, guestUserId: role.userId });
      reply(
        { commandId, ok: false, error: { code, message, ...(resetAt != null ? { resetAt } : {}) } },
        { commandId, accepted: false, status: "rejected", message },
      );
    };
    const requestedProjectId = toOptionalString(payload.projectId);
    const hostProjectId = toOptionalString(args.projectId);
    if (requestedProjectId && !projectIdMatchesHost(requestedProjectId, hostProjectId, hostProjectIdAliases)) {
      reject("This is not available on a shared lane.");
      return;
    }
    const rawArgs = payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
      ? payload.args as Record<string, unknown>
      : {};
    if (action === "laneShare.move" || !LANE_SHARE_GUEST_HOST_COMMANDS.has(action)) {
      if (laneShareRightsEnded(role.rights, Date.now())) {
        reject("This share has ended.", "lane_share_ended");
        endLaneShareGuest(peer, role, "Lane share ended");
        return;
      }
    }
    if (action === "laneShare.move") {
      await handleLaneShareGuestMove(peer, role, commandId, rawArgs, reply, reject);
      return;
    }
    if (LANE_SHARE_GUEST_HOST_COMMANDS.has(action)) {
      reply(
        { commandId, ok: true, result: laneShareGuestState(role) },
        { commandId, accepted: true, status: "accepted", message: `Executing ${action}.` },
      );
      return;
    }
    const policyRejection = evaluateRemoteCommandPolicy({
      action,
      descriptor: remoteCommandService.getDescriptor(action as SyncCommandPayload["action"]),
      peer,
      requestedProjectId: hostProjectId,
      hostProjectId,
    });
    if (policyRejection) {
      reject(policyRejection.message, policyRejection.code);
      return;
    }
    // The rights the gate and the preparation check: an owner's edit puts a
    // new object on the role (`applyLaneShareRights`), so a change during the
    // preparation's awaits is seen below, whatever the command chose.
    const rightsAtStart = role.rights;
    const gate = evaluateLaneShareGuestCommand({ action, args: rawArgs, role, resolveSession: resolveLaneShareSession });
    if (!gate.ok) {
      reject(gate.refusal.message, gate.refusal.code);
      return;
    }
    const laneId = gate.session?.laneId ?? toOptionalString(gate.args.laneId) ?? role.grants[0]?.laneId ?? null;
    if (laneShareLaneState(laneId) !== "active") {
      reject("The owner paused this shared lane.", "lane_share_paused");
      return;
    }
    // Every guest command runs read only: a handler that would write on a
    // read (resume targets) skips that write.
    const context: SyncRemoteCommandExecutionContext = { signal, readOnly: true };
    const run = (runAction: string, runArgs: Record<string, unknown>) => remoteCommandService.execute({
      ...payload,
      action: runAction as SyncCommandPayload["action"],
      args: runArgs,
      ...(hostProjectId ? { projectId: hostProjectId } : {}),
    }, context);
    const prepared = await prepareLaneShareGuestCommand(action, gate.args, role, context, run);
    if (!prepared.ok) {
      reject(prepared.refusal.message, prepared.refusal.code, prepared.refusal.resetAt);
      return;
    }
    const undoPrepared = (): void => {
      if (prepared.claim) laneShareRights?.refundMessage(prepared.claim);
      if (prepared.hold) laneShareRights?.settleItem(role.grantId, prepared.hold.kind, prepared.hold.holdId, null);
    };
    // The checks above awaited: the guest may have been closed, or its rights
    // changed, meanwhile. Checked again right before the action, with no
    // await in between. Rights that changed at all refuse: the prepared
    // model, mode, reasoning level and limits were checked against the old ones.
    const stillAllowed = peer.authenticated
      && peer.laneShareGuest === role
      && role.rights === rightsAtStart
      && !laneShareRightsEnded(role.rights, Date.now())
      && evaluateLaneShareGuestCommand({ action, args: rawArgs, role, resolveSession: resolveLaneShareSession }).ok;
    if (!stillAllowed) {
      undoPrepared();
      reject("Your access to this shared lane changed. Try again.", "lane_share_rights_changed");
      return;
    }
    sendRequired(peer, "command_ack", {
      commandId,
      accepted: true,
      status: "accepted",
      message: `Executing ${action}.`,
    } satisfies SyncCommandAckPayload, requestId, { action });
    // A send can answer only when its turn ends: the turn is recorded first,
    // so a revoke during it finds it and tells the owner it keeps running.
    // A failed send removes a record it added; a failed write only loses the notice.
    const turnSessionId = (action === "chat.send" || action === "chat.steer") ? toOptionalString(prepared.args.sessionId) : null;
    // A counted message moved the usage the owner's share window shows; a
    // send answers only when its turn ends, so the owner hears now.
    if (prepared.claim) noteLaneShareUsageChanged(role);
    let turnRecorded = false;
    if (turnSessionId && laneShareRights) {
      try {
        turnRecorded = !laneShareRights.hasItem(role.grantId, "turn", turnSessionId);
        laneShareRights.addItem(role.grantId, "turn", turnSessionId, turnSessionId);
      } catch (error) {
        turnRecorded = false;
        args.logger.warn("sync_host.lane_share_record_failed", { action, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const turnKey = turnSessionId ? `${role.grantId}\u0000${turnSessionId}` : null;
    if (turnKey) turnSendsInFlight.set(turnKey, (turnSendsInFlight.get(turnKey) ?? 0) + 1);
    try {
      const created = await run(action, prepared.args);
      if (prepared.hold) {
        const id = created && typeof created === "object" ? toOptionalString((created as { id?: unknown }).id) : null;
        laneShareRights?.settleItem(role.grantId, prepared.hold.kind, prepared.hold.holdId, id ?? null);
      }
      recordLaneShareGuestResult(action, prepared.args, role, created);
      const cutoff = laneShareHistoryCutoffFor(role);
      sendResult({
        commandId,
        ok: true,
        result: filterLaneShareActionHistory(
          action,
          filterLaneShareHistory(
            filterLaneShareGuestOwnItems(action, filterLaneShareGuestCommandResult(action, created, role, resolveLaneShareSession), role),
            cutoff,
          ),
          cutoff,
        ),
      });
    } catch (error) {
      undoPrepared();
      // The refund moved the usage back.
      if (prepared.claim) noteLaneShareUsageChanged(role);
      if (turnRecorded && turnSessionId && (turnKey ? turnSendsInFlight.get(turnKey) ?? 0 : 0) <= 1) {
        try {
          laneShareRights?.removeItem(role.grantId, "turn", turnSessionId);
        } catch (removeError) {
          args.logger.warn("sync_host.lane_share_record_failed", { action, error: removeError instanceof Error ? removeError.message : String(removeError) });
        }
      }
      sendResult(commandErrorResult(commandId, error));
    } finally {
      if (turnKey) {
        const left = (turnSendsInFlight.get(turnKey) ?? 1) - 1;
        if (left > 0) turnSendsInFlight.set(turnKey, left);
        else turnSendsInFlight.delete(turnKey);
      }
    }
  }

  /**
   * `laneShare.move`: one step of a move to or from this guest
   * (`laneShareMoveService.ts`). The grant, lane, user id, name and rights
   * come from the host's role, never from the client; the move service binds
   * each step to the move id and the consent state. A share that ended
   * closes the guest here, as for every other command.
   */
  async function handleLaneShareGuestMove(
    peer: LaneShareGuestPeer,
    role: LaneShareGuestRole,
    commandId: string,
    rawArgs: Record<string, unknown>,
    reply: (result: SyncCommandResultPayload, ack: SyncCommandAckPayload) => void,
    reject: (message: string, code?: string) => void,
  ): Promise<void> {
    const moves = args.laneShareMoves;
    if (!moves) {
      reject("This computer cannot move chats on a shared lane.", "lane_share_unavailable");
      return;
    }
    const grant = role.grants[0];
    if (!grant) {
      reject("This share has ended.", "lane_share_ended");
      return;
    }
    try {
      const result = await moves.guestCommand(
        {
          grantId: role.grantId,
          laneId: grant.laneId,
          userId: role.userId,
          name: role.name,
          // Read on each check: an owner's change during the move's awaits counts at once.
          get rights() { return role.rights; },
        },
        rawArgs,
      );
      // The guest may have been closed while the step awaited.
      if (!peer.authenticated || peer.laneShareGuest !== role) return;
      reply(
        { commandId, ok: true, result },
        { commandId, accepted: true, status: "accepted", message: "Executing laneShare.move." },
      );
    } catch (error) {
      const code = error instanceof LaneShareMoveError ? error.code : "lane_share_move_failed";
      reject(error instanceof Error ? error.message.slice(0, 300) : "The move failed.", code);
    }
  }

  // Whether a guest may type into a CLI on this machine at all (not on Windows).
  const cliTyping = laneShareCliTypingFor(args.platform ?? process.platform);
  const laneShareGuestCommandPrep = createLaneShareGuestCommandPrep({
    cliTyping,
    chat: () => args.agentChatService,
    laneShareRights,
    logger: args.logger,
    runningTurns: laneShareRunningTurns,
    turnOwners: laneShareTurnOwners,
    resolveSession: resolveLaneShareSession,
    laneState: laneShareLaneState,
    projectRoot: () => toOptionalString(args.projectRoot) ?? null,
    laneWorktreePath: (laneId) => {
      try {
        return toOptionalString(args.laneService?.getLaneBaseAndBranch(laneId)?.worktreePath) ?? null;
      } catch (error) {
        args.logger.warn("sync_host.lane_share_worktree_lookup_failed", { laneId, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },
    historyCutoff: laneShareHistoryCutoffFor,
  });
  const {
    prepareLaneShareGuestCommand,
    recordLaneShareGuestResult,
    filterLaneShareGuestOwnItems,
    laneShareGuestTypingRefusal,
  } = laneShareGuestCommandPrep;

  /** The lane's name and branch as a guest sees them (nothing else of the host's row). */
  function guestLaneView(info: { name: string; branch: string } | null): { name: string; branch: string } | null {
    return info ? { name: info.name, branch: info.branch } : null;
  }

  /** What the guest may know of its own share: rights, limits, locks, presence, pause. */
  function laneShareGuestState(role: LaneShareGuestRole): LaneShareGuestState {
    const grant = role.grants[0];
    const laneId = grant?.laneId ?? "";
    const usage = laneShareRights?.usage(role.grantId) ?? null;
    const brain = readBrainMetadata();
    const hide = role.rights.privacy.hideMachines;
    const present: LaneShareGuestPresence[] = [];
    if (getLocalActiveLaneIds().has(laneId)) present.push({ kind: "owner", name: hide ? null : brain.deviceName });
    for (const peer of connectedLaneShareGuests()) {
      const other = peer.laneShareGuest!;
      if (other.grantId !== role.grantId) continue;
      present.push({ kind: "guest", name: other.name, ...(other === role ? { self: true } : {}) });
    }
    return {
      grantId: role.grantId,
      laneId,
      state: laneShareLaneState(laneId) === "archived" ? "paused" : "active",
      lane: guestLaneView(laneId ? laneShareRights?.laneInfo(laneId) ?? null : null),
      endsAt: earliestLaneShareEnd(grant?.endsAtMs ?? null, role.rights.limits.endsAt),
      // As this host enforces them: CLI typing off where it is not available.
      rights: laneShareRightsForHost(role.rights, cliTyping),
      models: [...role.rights.run.models],
      limits: {
        messagesPerDay: role.rights.limits.messagesPerDay,
        messagesTotal: role.rights.limits.messagesTotal,
        messagesLeftToday: usage?.messagesLeftToday ?? null,
        messagesLeftTotal: usage?.messagesLeftTotal ?? null,
        dailyResetAt: usage?.dailyResetAt ?? null,
      },
      machine: hide ? null : { name: brain.deviceName, platform: String(brain.platform ?? "") },
      cliTyping,
      present,
      move: args.laneShareMoves?.guestView({ grantId: role.grantId }) ?? null,
    };
  }

  /**
   * Unqueued inbound gate for a guest: the top of the host's
   * `handleImmediateControlEnvelope`. True: refused here; false: not an
   * immediate envelope (the queued path and its guest gate take it); null:
   * not a guest's, or a typing line the gate allows: the host goes on.
   */
  /**
   * Typed lines admitted below that wait in the peer's input queue: the
   * guest, the rights they were admitted with, and the message they counted.
   */
  const admittedLaneShareTypedLines = new WeakMap<ParsedSyncEnvelope, {
    role: LaneShareGuestRole;
    rights: LaneShareGuestRole["rights"];
    claim: LaneShareMessageClaim;
  }>();

  /** A refused typed line gets its reason, through the outbound gate (only for a session the guest sees). */
  function sendLaneShareTypingRefusal(peer: LaneShareGuestPeer, envelope: ParsedSyncEnvelope, refusal: LaneShareGuestRefusal): void {
    const typingPayload = safeObjectValue(envelope.payload);
    const sessionId = toOptionalString(typingPayload?.sessionId);
    const inputId = normalizeTerminalInputId(typingPayload?.inputId);
    if (!sessionId || !inputId) return;
    sendRequired(peer, "terminal_input_ack", {
      sessionId,
      inputId,
      ok: false,
      duplicate: false,
      error: { code: laneShareTerminalRefusalCode(refusal.code), message: refusal.message, retryable: false },
    } satisfies SyncTerminalInputAckPayload, envelope.requestId);
  }

  /**
   * Right before an admitted guest line is written, after the input queue's
   * waits, with no await in between: the same guest with the same rights,
   * or the line is dropped, its message given back, with its reason.
   */
  function laneShareGuestTypedLineStillAllowed(peer: LaneShareGuestPeer, envelope: ParsedSyncEnvelope): boolean {
    const admitted = admittedLaneShareTypedLines.get(envelope);
    admittedLaneShareTypedLines.delete(envelope);
    if (!peer.laneShareGuest && !admitted) return true;
    if (
      admitted
      && peer.laneShareGuest === admitted.role
      && admitted.role.rights === admitted.rights
      && !laneShareRightsEnded(admitted.rights, Date.now())
    ) {
      return true;
    }
    if (admitted) laneShareRights?.refundMessage(admitted.claim);
    args.logger.warn("sync_host.lane_share_guest_refused_envelope", {
      type: envelope.type,
      guestUserId: peer.laneShareGuest?.userId ?? admitted?.role.userId ?? null,
      code: "lane_share_rights_changed",
    });
    if (peer.laneShareGuest) {
      sendLaneShareTypingRefusal(peer, envelope, { code: "lane_share_rights_changed", message: "Your access to this shared lane changed. Try again." });
    }
    return false;
  }

  function admitLaneShareGuestImmediateEnvelope(peer: LaneShareGuestPeer, envelope: ParsedSyncEnvelope): boolean | null {
    if (!peer.laneShareGuest || envelope.type === "relay_reauthorize") return null;
    // Changeset acks never come from a guest. Terminal input does only into
    // a CLI session of the granted lane, with the typing right: never into
    // a shell. Everything else takes the queued path and its guest gate.
    const role = peer.laneShareGuest;
    const refuseEnvelope = (code: string) => {
      args.logger.warn("sync_host.lane_share_guest_refused_envelope", { type: envelope.type, guestUserId: role.userId, code });
    };
    if (envelope.type === "changeset_ack") {
      refuseEnvelope("forbidden_command");
      return true;
    }
    if (envelope.type !== "terminal_input") return false;
    const typed = laneShareGuestTypingRefusal(role, safeObjectValue(envelope.payload));
    if ("refusal" in typed) {
      refuseEnvelope(typed.refusal.code);
      sendLaneShareTypingRefusal(peer, envelope, typed.refusal);
      return true;
    }
    admittedLaneShareTypedLines.set(envelope, { role, rights: role.rights, claim: typed.claim });
    return null;
  }

  /** The host stopped: pending usage notices go with it. */
  function disposeLaneShareGates(): void {
    for (const timer of pendingUsageNotices.values()) clearTimeout(timer);
    pendingUsageNotices.clear();
  }

  return {
    laneShareGuestOutboundPayload,
    admitLaneShareGuestEnvelope,
    admitLaneShareGuestImmediateEnvelope,
    laneShareGuestTypedLineStillAllowed,
    handleLaneShareGuestCommand,
    disposeLaneShareGates,
  };
}
