/**
 * The CTO tools that reach the account's other machines, and the helpers the
 * typed tools in `ctoOperatorTools.ts` use for their `machine` branch.
 *
 * Everything here goes through `CtoCrossMachineDeps` (the brain's bridge). The
 * bridge owns the account, the toggle, pairing and the transport; this file
 * owns what the model sees: argument handling, confirmation, the secret
 * refusal, and the size clamp.
 */
import { z } from "zod";
import type { AgentChatSession, AgentChatSessionSummary, LaneSummary } from "../../../../shared/types";
import { ctoSentByMetadata } from "../../../../shared/types/chat";
import { sessionPermissionLevel, type PermissionLevel, type SessionPermissionFields } from "../../../../shared/permissionLadder";
import { isSecretBearingAdeAction } from "../../adeActions/actionPolicy";
import { captureError } from "../../../../shared/sentry/capture";
import { getErrorMessage } from "../../shared/utils";
import {
  clampActionListForModel,
  clampMachineResultForModel,
  isReadOnlyAdeActionName,
  type CtoCrossMachineDeps,
  type CtoMachineTarget,
  type CtoRemoteActionCall,
} from "./ctoCrossMachine";
import { executableTool } from "./executableTool";
import { DEFAULT_ADE_TOOL_BUDGET_MS, REMOTE_CALL_ALLOWANCE_MS } from "./toolDeadline";

/** Creating a worktree on a large repository takes a while. */
export const REMOTE_LANE_CREATE_TIMEOUT_MS = 120_000;
const REMOTE_CHAT_CREATE_TIMEOUT_MS = 60_000;
/** The bridge's default per-call timeout, for the calls that pass none. */
const REMOTE_DEFAULT_CALL_TIMEOUT_MS = 30_000;
/** A `runMachineAction` call that names no timeout waits this long. */
const RUN_MACHINE_ACTION_DEFAULT_TIMEOUT_SECONDS = 30;

/**
 * Everything `spawnRemoteChat` can wait on in sequence: the lane, the chat,
 * the named lane's other chats, its title, its first message and the check-in,
 * plus one connect allowance (the bridge keeps the connection for the later
 * calls).
 */
export const SPAWN_REMOTE_CHAT_BUDGET_MS =
  REMOTE_LANE_CREATE_TIMEOUT_MS
  + REMOTE_CHAT_CREATE_TIMEOUT_MS
  + 4 * REMOTE_DEFAULT_CALL_TIMEOUT_MS
  + REMOTE_CALL_ALLOWANCE_MS;

/** A remote lane create: its call timeout plus the connect allowance. */
export const CREATE_REMOTE_LANE_BUDGET_MS = REMOTE_LANE_CREATE_TIMEOUT_MS + REMOTE_CALL_ALLOWANCE_MS;

/** A lane row from another machine's `lane.list`: its `LaneSummary`, as JSON. */
export type CtoRemoteLane = Partial<LaneSummary> & { id: string };
/** A chat row from another machine's `chat.listSessions` / `getSessionSummary`. */
export type CtoRemoteChat = Partial<AgentChatSessionSummary> & { sessionId: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function asRemoteLanes(raw: unknown): CtoRemoteLane[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is CtoRemoteLane => isRecord(row) && typeof row.id === "string");
}

export function asRemoteChats(raw: unknown): CtoRemoteChat[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is CtoRemoteChat => isRecord(row) && typeof row.sessionId === "string");
}

export function asRemoteChat(raw: unknown): CtoRemoteChat | null {
  return isRecord(raw) && typeof raw.sessionId === "string" ? raw as CtoRemoteChat : null;
}

/** The lane fields `listLanes` reports, the same for this machine and another. */
export function summarizeLane(lane: CtoRemoteLane | LaneSummary) {
  return {
    id: lane.id,
    name: lane.name,
    branchRef: lane.branchRef,
    worktreePath: lane.worktreePath,
    status: lane.status,
  };
}

/**
 * What a new chat's spawn result should warn about. The host lowers a requested
 * permission mode on purpose (a chat never gets more access than the chat or
 * agent that starts it) and says nothing, so the CTO compares what it asked
 * for with what it got. A lane that already has a chat at work, or one waiting
 * on the owner, is the other warning: two chats then share one worktree.
 */
export function spawnWarnings(args: {
  requestedPermissionMode?: string | null;
  session: { permissionMode?: string | null };
  laneChats?: Array<Partial<AgentChatSessionSummary> & { sessionId: string }>;
  newSessionId?: string;
}): string[] {
  const warnings: string[] = [];
  const requested = args.requestedPermissionMode ?? null;
  const applied = args.session.permissionMode ?? null;
  if (requested && applied && requested !== applied) {
    warnings.push(
      `DAEX started this chat at permission mode '${applied}', not '${requested}': a chat never gets more access `
      + "than the chat that starts it. Tell the user if the work needs more; only they can raise it.",
    );
  }
  const busy = (args.laneChats ?? []).filter((chat) =>
    chat.sessionId !== args.newSessionId
    && !chat.archivedAt
    && chat.status !== "ended"
    && (chat.status === "active" || chat.awaitingInput === true || Boolean(chat.pendingInputItemId)));
  for (const chat of busy.slice(0, 3)) {
    const title = chat.title?.trim() || chat.sessionId;
    const state = chat.pendingInputUserOnly
      ? "is waiting on the user (only they can answer its request)"
      : chat.awaitingInput || chat.pendingInputItemId
        ? "is waiting for an answer"
        : "is working";
    warnings.push(`Lane already has chat ${chat.sessionId} ("${title}") that ${state}. Both chats now share one worktree.`);
  }
  return warnings;
}

const CURSOR_MODE_IDS: ReadonlySet<string> = new Set(["agent", "default", "ask", "plan", "full-auto"]);

/**
 * Whether the session carries the field its provider's runtime picks its mode
 * from. Where it does not (a session from an older brain, a mode left to a
 * config file), the ladder would read a default `ask` the chat may not run.
 */
function runtimePermissionFieldsPresent(session: SessionPermissionFields): boolean {
  switch (session.provider) {
    case "claude": return Boolean(session.claudePermissionMode);
    case "codex": return Boolean(session.codexSandbox && session.codexApprovalPolicy);
    case "cursor": {
      // With no mode of its own, Cursor reads the generic word, else the OpenCode one.
      const mode = session.cursorModeId?.trim().toLowerCase();
      return mode ? CURSOR_MODE_IDS.has(mode) : session.permissionMode != null;
    }
    case "droid": return Boolean(session.droidPermissionMode);
    case "copilot": return Boolean(session.copilotPermissionMode);
    case "opencode": return Boolean(session.opencodePermissionMode) && session.opencodePermissionMode !== "config-toml";
    case "muse": return Boolean(session.musePermissionMode);
    case "pi": return session.permissionMode != null;
    case "devin": return Boolean(session.devinPermissionMode || session.acpPermissionMode || session.permissionMode);
    default:
      // ACP chats: their own mode, else the generic word. Kimi runs `edit` as
      // its default mode, which the ladder would read as auto-edit.
      if (session.acpPermissionMode) return true;
      return session.permissionMode != null && !(session.provider === "kimi" && session.permissionMode === "edit");
  }
}

/**
 * The access a new chat really runs with, read from its native permission
 * fields by the same ladder the permission ceiling uses. "unknown" when the
 * answer depends on something DAEX cannot read (a Codex config.toml, an
 * OpenCode config, Droid's settings, a provider the ladder does not know) or
 * the session lacks the field its runtime reads.
 */
export function spawnedChatAccess(session: SessionPermissionFields): PermissionLevel | "unknown" {
  if (!runtimePermissionFieldsPresent(session)) return "unknown";
  const level = sessionPermissionLevel(session, "plan");
  return level === sessionPermissionLevel(session, "full-auto") ? level : "unknown";
}

/**
 * How a new chat's account was chosen: the one the CTO named, or the machine's
 * own pick (smart balance or its default; the host does not say which). Null
 * for a chat with no account (every provider but Claude and Codex).
 */
export function spawnedChatAccountChoice(
  requestedInstanceId: string | null | undefined,
  appliedInstanceId: string | null | undefined,
): "requested" | "machine_pick" | null {
  if (!appliedInstanceId?.trim()) return null;
  return requestedInstanceId?.trim() ? "requested" : "machine_pick";
}

/** Spreads `{ warnings }` into a tool result only when there are some. */
export function withSpawnWarnings(warnings: string[]): { warnings?: string[] } {
  return warnings.length ? { warnings } : {};
}

/**
 * A read the caller can live without, reported instead of thrown: the spawn is
 * already made and this read only supplies a warning, so a failure must not
 * fail the tool, and must not be invisible either.
 */
export function readOrReport<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  return read().catch((error: unknown) => {
    captureError(error, {
      tags: { area: "cto.spawn_lane_chats" },
      fingerprint: ["cto", "spawn_lane_chats_unreadable"],
      handled: true,
    });
    return fallback;
  });
}

export type CtoCrossMachineToolDeps = {
  crossMachine?: CtoCrossMachineDeps | null;
  currentSessionId: string;
  laneService: { list: (args: { includeArchived?: boolean }) => Promise<LaneSummary[]> };
  listChats: (
    laneId?: string,
    options?: { includeIdentity?: boolean; includeAutomation?: boolean },
  ) => Promise<AgentChatSessionSummary[]>;
  scheduledWorkService?: {
    create: (args: {
      sessionId: string;
      prompt: string;
      delaySeconds?: number;
      recurring?: boolean;
      reason?: string;
    }) => Promise<unknown>;
  } | null;
  /** Records a chat the CTO started on another machine (`ctoRemoteChildren.ts`), so `setNeed` can prove it. */
  noteRemoteChild?: (child: { childSessionId: string; machineId: string | null; machineName: string | null; title: string | null }) => void;
  /** The CTO's destructive-action gate: an error result when the user declines, else null. */
  confirmDestructive: (args: {
    title: string;
    description: string;
    detail?: Record<string, unknown>;
  }) => Promise<{ success: false; error: string } | null>;
};

export type CtoRemoteChatSpawn = {
  laneId?: string;
  title?: string;
  initialPrompt?: string;
  provider: AgentChatSession["provider"];
  model: string;
  modelId: string | null;
  reasoningEffort: string | null;
  permissionMode?: AgentChatSession["permissionMode"];
  droidPermissionMode?: AgentChatSession["droidPermissionMode"];
  /** The account to run on there; omitted, that machine picks its own. */
  instanceId?: string;
  credentialId?: string;
  checkBackMinutes?: number;
};

const NOT_REACHABLE = "Other machines are not reachable from this runtime.";

export function createCtoCrossMachineToolKit(deps: CtoCrossMachineToolDeps) {
  /**
   * Resolves a typed tool's `machine` argument. `null` means run here, on the
   * home machine: the argument was omitted, or it names this machine. Throws a
   * message the model can act on for anything else that cannot be reached.
   */
  const remoteMachine = async (machine: string | undefined): Promise<CtoMachineTarget | null> => {
    const query = machine?.trim();
    if (!query) return null;
    if (!deps.crossMachine) throw new Error(`${NOT_REACHABLE} Omit machine to work on the home machine.`);
    const target = await deps.crossMachine.resolveMachine(query);
    return target.isThisMachine ? null : target;
  };

  const onMachine = (target: CtoMachineTarget) => ({ machineId: target.machineId, machineName: target.name });

  const runRemote = async (target: CtoMachineTarget, call: CtoRemoteActionCall): Promise<unknown> => {
    if (!deps.crossMachine) throw new Error(NOT_REACHABLE);
    return await deps.crossMachine.runAction(target, call);
  };

  /**
   * A chat on another machine cannot wake the CTO, so the CTO's own thread
   * wakes itself: one durable check-in through the same scheduled-work path
   * the `scheduleWork` tool uses.
   */
  const scheduleRemoteCheckIn = async (args: {
    target: CtoMachineTarget;
    sessionId: string;
    title: string;
    minutes: number;
  }): Promise<{ scheduled: boolean; minutes: number; scheduleId?: string | null; reason?: string }> => {
    if (args.minutes <= 0) return { scheduled: false, minutes: 0, reason: "checkBackMinutes was 0" };
    if (!deps.scheduledWorkService) return { scheduled: false, minutes: args.minutes, reason: "scheduled work is not available here" };
    try {
      const created = await deps.scheduledWorkService.create({
        sessionId: deps.currentSessionId,
        delaySeconds: args.minutes * 60,
        recurring: false,
        reason: `Check on "${args.title.slice(0, 60)}" on ${args.target.name}`,
        prompt: [
          `Scheduled check-in: the chat ${args.sessionId} you started on ${args.target.name} ("${args.title.slice(0, 80)}").`,
          `Call getChatStatus({ sessionId: "${args.sessionId}", machine: "${args.target.machineId}" }), and getChatTranscript with the same machine if you need detail.`,
          "Tell the user only when it finished and you have not told them yet (the result, in a line) or when they must act (what it needs from them).",
          "Otherwise end with noReply: if it is still working, schedule another check with scheduleWork first; if it waits on a question the user already settled, answer it there yourself.",
        ].join(" "),
      });
      // `create` answers `{ item, timeZone }`; the id is the item's.
      const record = isRecord(created) ? created : {};
      const item = isRecord(record.item) ? record.item : {};
      const scheduleId = item.id ?? record.scheduleId ?? record.id;
      return { scheduled: true, minutes: args.minutes, scheduleId: typeof scheduleId === "string" ? scheduleId : null };
    } catch (error) {
      return { scheduled: false, minutes: args.minutes, reason: getErrorMessage(error) };
    }
  };

  /**
   * `spawnChat` on another machine. Work runs on the machine that owns the
   * lane: the lane is created there when none is named, and a named lane must
   * already be there. No orchestration parent: lineage is a same-machine
   * relationship, and the child's host has no CTO session to report to.
   */
  const spawnRemoteChat = async (target: CtoMachineTarget, args: CtoRemoteChatSpawn) => {
    let remoteLaneId = args.laneId?.trim() || "";
    if (!remoteLaneId) {
      const lane = await runRemote(target, {
        domain: "lane",
        action: "create",
        args: {
          name: args.title?.trim() || "implementation chat",
          description: "Dedicated implementation lane launched from the CTO coordinator chat.",
        },
        timeoutMs: REMOTE_LANE_CREATE_TIMEOUT_MS,
      });
      remoteLaneId = isRecord(lane) && typeof lane.id === "string" ? lane.id : "";
      if (!remoteLaneId) throw new Error(`${target.name} created a lane but did not return its id.`);
    }
    const createdRaw = await runRemote(target, {
      domain: "chat",
      action: "createSession",
      args: {
        laneId: remoteLaneId,
        provider: args.provider,
        model: args.model,
        ...(args.modelId ? { modelId: args.modelId } : {}),
        reasoningEffort: args.reasoningEffort,
        ...(args.permissionMode !== undefined ? { permissionMode: args.permissionMode } : {}),
        ...(args.droidPermissionMode !== undefined ? { droidPermissionMode: args.droidPermissionMode } : {}),
        ...(args.instanceId ? { instanceId: args.instanceId } : {}),
        ...(args.credentialId ? { credentialId: args.credentialId } : {}),
        surface: "work",
        sessionProfile: "workflow",
      },
      timeoutMs: REMOTE_CHAT_CREATE_TIMEOUT_MS,
    });
    const created: Partial<AgentChatSession> = isRecord(createdRaw) ? createdRaw : {};
    const remoteSessionId = typeof created.id === "string" ? created.id : "";
    if (!remoteSessionId) throw new Error(`${target.name} did not return the new chat's id.`);
    // Recorded as soon as the chat exists: the CTO started it, even if its
    // first message fails below.
    deps.noteRemoteChild?.({
      childSessionId: remoteSessionId,
      machineId: target.machineId,
      machineName: target.name,
      title: args.title?.trim() || null,
    });
    const warnings: string[] = [];
    // A named lane can already hold a chat at work. Read before the first
    // message, so the new chat is not yet "working" itself; a failed read only
    // loses the warning.
    if (args.laneId?.trim()) {
      const laneChats = asRemoteChats(await readOrReport(() => runRemote(target, {
        domain: "chat",
        action: "listSessions",
        args: { laneId: remoteLaneId, includeIdentity: false, includeAutomation: false, includeArchived: false },
      }), []));
      warnings.push(...spawnWarnings({ session: {}, laneChats, newSessionId: remoteSessionId }));
    }
    warnings.push(...spawnWarnings({ requestedPermissionMode: args.permissionMode ?? null, session: created }));
    const title = args.title?.trim() || "";
    const initialPrompt = args.initialPrompt?.trim() || "";
    if (title) {
      await runRemote(target, {
        domain: "chat",
        action: "updateSession",
        args: { sessionId: remoteSessionId, title },
      }).catch((error) => warnings.push(`Title not set: ${getErrorMessage(error)}`));
    }
    if (initialPrompt) {
      try {
        await runRemote(target, {
          domain: "chat",
          action: "sendMessage",
          // The chat there tells its agent the CTO sent it, not the person.
          args: { sessionId: remoteSessionId, text: initialPrompt, metadata: ctoSentByMetadata(deps.currentSessionId) },
        });
      } catch (error) {
        // The chat exists; say so, so the CTO sends the prompt again instead
        // of starting a second chat.
        return {
          success: false,
          ...onMachine(target),
          sessionId: remoteSessionId,
          laneId: remoteLaneId,
          error: `The chat was created on ${target.name}, but its first message failed: ${getErrorMessage(error)}`,
        };
      }
    }
    const followUp = await scheduleRemoteCheckIn({
      target,
      sessionId: remoteSessionId,
      title: title || initialPrompt || "remote chat",
      minutes: args.checkBackMinutes ?? 15,
    });
    return {
      success: true,
      ...onMachine(target),
      openInUi: false,
      sessionId: remoteSessionId,
      laneId: typeof created.laneId === "string" ? created.laneId : remoteLaneId,
      requestedTitle: title || null,
      provider: created.provider ?? args.provider,
      model: created.model ?? args.model,
      modelId: created.modelId ?? args.modelId ?? null,
      permissionMode: created.permissionMode ?? null,
      droidPermissionMode: created.droidPermissionMode ?? null,
      access: spawnedChatAccess({ ...created, provider: created.provider ?? args.provider }),
      instanceId: created.instanceId ?? null,
      accountChosenBy: spawnedChatAccountChoice(args.instanceId, created.instanceId),
      spawnKind: null,
      followUp,
      note: followUp.scheduled
        ? `Runs on ${target.name}. It cannot wake you; a check-in is scheduled on your thread in ${followUp.minutes} min. Check it sooner with getChatStatus({ sessionId, machine: "${target.machineId}" }).`
        : `Runs on ${target.name}. It cannot wake you and no check-in was scheduled${followUp.reason ? ` (${followUp.reason})` : ""}: use scheduleWork to check back, or getChatStatus({ sessionId, machine: "${target.machineId}" }).`,
      ...(warnings.length ? { warnings } : {}),
    };
  };

  /** The machine a generic action tool targets: the named one, or home. */
  const targetFor = async (crossMachine: CtoCrossMachineDeps, machine: string | undefined): Promise<CtoMachineTarget> =>
    machine?.trim() ? await crossMachine.resolveMachine(machine) : crossMachine.homeMachine();

  const machineArg = z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Machine id or name from listMachines (case-insensitive). Omit for your home machine.");

  const listMachines = executableTool({
    description:
      "List the machines on this DAEX account: which one is your home machine, which are online, and which have this "
      + "project's repository. Call it before passing `machine` to any other tool. Set includeWork to also read each "
      + "machine's lane count and running chats for this project (slower: it asks every online machine).",
    inputSchema: z.object({
      includeWork: z.boolean().optional().default(false),
    }),
    execute: async ({ includeWork }) => {
      if (!deps.crossMachine) return { success: false, error: NOT_REACHABLE };
      try {
        const listed = await deps.crossMachine.listMachines({ includeWork });
        if (listed.state !== "ok") return { success: false, state: listed.state, error: listed.message };
        const machines = await Promise.all(listed.machines.map(async (machine) => {
          if (!machine.isThisMachine || !includeWork) return machine;
          // The home machine answers from its own services, not over the wire.
          const [lanes, chats] = await Promise.all([
            deps.laneService.list({ includeArchived: false }).catch(() => null),
            deps.listChats(undefined, { includeIdentity: false, includeAutomation: false }).catch(() => null),
          ]);
          return {
            ...machine,
            laneCount: lanes ? lanes.length : null,
            runningChatCount: chats ? chats.filter((chat) => chat.status === "active").length : null,
          };
        }));
        return { success: true, projectOrigin: listed.projectOrigin, count: machines.length, machines };
      } catch (error) {
        return { success: false, error: getErrorMessage(error) };
      }
    },
  });

  const listMachineActions = executableTool({
    description:
      "List the DAEX actions a machine will run for you — the same surface as `daex actions run <domain>.<action>`, "
      + "filtered by THAT machine's policy for your role. Pass domain (e.g. 'lane', 'chat', 'git', 'pr', 'files') to also get "
      + "each action's input contract. Omit machine for your home machine. Use it before runMachineAction instead of guessing names.",
    inputSchema: z.object({
      machine: machineArg,
      domain: z.string().trim().min(1).optional().describe("One DAEX action domain. Omit to list every domain's action names."),
    }),
    execute: async ({ machine, domain }) => {
      if (!deps.crossMachine) return { success: false, error: NOT_REACHABLE };
      try {
        const target = await targetFor(deps.crossMachine, machine);
        const listed = await deps.crossMachine.listActions(target, domain ?? null);
        const clamped = clampActionListForModel(listed.actions);
        const truncated = clamped.truncated || listed.actions.length < listed.count;
        return {
          success: true,
          machineId: target.machineId,
          machineName: target.name,
          isThisMachine: target.isThisMachine,
          count: listed.count,
          actions: clamped.actions,
          ...(truncated
            ? { truncated: true, note: "More actions than fit. Pass domain to list one domain at a time." }
            : {}),
        };
      } catch (error) {
        return { success: false, error: getErrorMessage(error) };
      }
    },
  });

  const runMachineAction = executableTool({
    description:
      "Run one DAEX action on any machine on the account (your full remote surface: everything `daex actions run` exposes), "
      + "in this project's checkout on that machine. The machine's own policy decides what is allowed and its refusal is "
      + "returned verbatim. Reads (get*/list*/read*/search*/preview*…) run straight away; anything else asks the user to "
      + "confirm first. Actions that return secrets or tokens are refused. Use it to answer questions about another machine "
      + "directly; prefer the typed tools (listLanes, spawnChat, …) when one fits. Call listMachineActions to find the action "
      + "and its input.",
    inputSchema: z.object({
      machine: machineArg,
      domain: z.string().trim().min(1).describe("DAEX action domain, e.g. 'lane', 'chat', 'git', 'pr'."),
      action: z.string().trim().min(1).describe("Action name in that domain, e.g. 'list', 'getStatus'."),
      args: z.record(z.string(), z.unknown()).optional().describe("Object arguments (what --input-json would carry)."),
      arg: z.union([z.string(), z.number(), z.boolean()]).optional().describe("A single scalar argument, for actions that take one instead of args."),
      timeoutSeconds: z.number().int().positive().max(180).optional().describe("Wait this long for the answer. Default 30."),
    }),
    // The machine's own timeout plus connecting; the approval card, when one
    // is raised, does not count.
    budgetMs: ({ timeoutSeconds }) =>
      Math.max(
        DEFAULT_ADE_TOOL_BUDGET_MS,
        (timeoutSeconds ?? RUN_MACHINE_ACTION_DEFAULT_TIMEOUT_SECONDS) * 1000 + REMOTE_CALL_ALLOWANCE_MS,
      ),
    execute: async ({ machine, domain, action, args, arg, timeoutSeconds }) => {
      if (!deps.crossMachine) return { success: false, error: NOT_REACHABLE };
      // Before anything connects: the result would put a secret in the transcript.
      if (isSecretBearingAdeAction(domain, action)) {
        return {
          success: false,
          error: `${domain}.${action} returns secrets, so the CTO can't run it. Ask the user to read it in Settings.`,
        };
      }
      try {
        const target = await targetFor(deps.crossMachine, machine);
        const readOnly = isReadOnlyAdeActionName(action);
        if (!readOnly) {
          const declined = await deps.confirmDestructive({
            title: `Run ${domain}.${action} on ${target.name}`,
            description: `The CTO wants to run ${domain}.${action} on ${target.name}${target.isThisMachine ? " (this machine)" : ""}. This can change things there.`,
            detail: {
              machine: target.name,
              domain,
              action,
              ...(args ? { args } : {}),
              ...(arg !== undefined ? { arg } : {}),
            },
          });
          if (declined) return declined;
        }
        const result = await deps.crossMachine.runAction(target, {
          domain,
          action,
          ...(args ? { args } : {}),
          ...(arg !== undefined ? { arg } : {}),
          ...(timeoutSeconds ? { timeoutMs: timeoutSeconds * 1000 } : {}),
        });
        return {
          success: true,
          machineId: target.machineId,
          machineName: target.name,
          isThisMachine: target.isThisMachine,
          readOnly,
          ...clampMachineResultForModel(result),
        };
      } catch (error) {
        return { success: false, error: getErrorMessage(error) };
      }
    },
  });

  return {
    remoteMachine,
    onMachine,
    runRemote,
    spawnRemoteChat,
    tools: { listMachines, listMachineActions, runMachineAction },
  };
}
