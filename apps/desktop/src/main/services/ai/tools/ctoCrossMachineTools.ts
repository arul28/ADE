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
import { spawnedChatAccess } from "../../../../shared/permissionLadder";
import type { CtoRemoteChildNote } from "../../cto/ctoRemoteChildren";
import { isSecretBearingAdeAction } from "../../adeActions/actionPolicy";
import { captureError } from "../../../../shared/sentry/capture";
import { getErrorMessage } from "../../shared/utils";
import { accountRepoScopeKey } from "../../../../shared/accountSettingsScope";
import { sameProvedRepositoryHere } from "../../../../../../ade-cli/src/services/projects/accountProjectAliases";
import {
  clampActionListForModel,
  clampMachineResultForModel,
  classifyAdeActionForScout,
  type CtoCrossMachineDeps,
  type CtoMachineTarget,
  type CtoProjectTarget,
  type CtoRemoteActionCall,
} from "./ctoCrossMachine";
import { BRAND } from "../../../../shared/brand";
import { CLOUD_SELF_APPROVED_ACTIONS } from "../../../../shared/adeCloud";
import { CLOUD_PHONE_SPEND_ACTIONS } from "../../../../shared/cloudPhone";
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

/** "To restart it." as it reads after "wants to": no "to", capital or full stop of its own. */
function plainPurpose(purpose: string): string {
  const text = purpose.trim().replace(/^to\s+/i, "").replace(/[.\s]+$/, "");
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** `lane_launch_cancel` and `setAutoMerge` as words. */
function actionWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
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
  /**
   * DAEX Scouts: false when the runtime serves no project (the bots scope):
   * every lane and chat tool then needs a project, from its `project`
   * argument or the scout's project note. Absent or true: a project runtime.
   */
  hasRuntimeProject?: boolean;
  /** The runtime's own project origin, so a `project` naming it runs here directly. */
  runtimeProjectOrigin?: (() => string | null) | null;
  /** The scout's project note: where its lane and chat tools work when no project is named. */
  scoutProject?: (() => { origin: string | null; name: string } | null) | null;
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
  noteRemoteChild?: (child: CtoRemoteChildNote) => void;
  /** The CTO's destructive-action gate: an error result when the user declines, else null. */
  confirmDestructive: (args: {
    title: string;
    description: string;
    /** A quiet second line on the card. */
    note?: string;
    detail?: Record<string, unknown>;
  }) => Promise<{ success: false; error: string } | null>;
  /** The scout's name, as the person knows it. */
  scoutName?: (() => string) | null;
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

/** What a scout with no project note is told when a lane or chat tool names no project. */
export const SCOUT_NO_PROJECT_MESSAGE =
  "You have no project, so name one: pass project (the repository, e.g. github.com/owner/repo, or the project's name on this machine). "
  + "The machine must have that project open in DAEX; listMachines shows which machines have which projects.";

/** Same repository, in any spelling (SSH, HTTPS, `.git`, case) or rename alias. Plain text compare for a name. */
function sameProjectText(left: string, right: string): boolean {
  const a = accountRepoScopeKey(left);
  const b = accountRepoScopeKey(right);
  if (a && b) return a === b || sameProvedRepositoryHere(a, b);
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function createCtoCrossMachineToolKit(deps: CtoCrossMachineToolDeps) {
  /**
   * Resolves a typed tool's `machine` argument. `null` means run here, on the
   * home machine: the argument was omitted, or it names this machine. Throws a
   * message the model can act on for anything else that cannot be reached.
   */
  const remoteMachine = async (machine: string | undefined, project?: string | null): Promise<CtoMachineTarget | null> => {
    const query = machine?.trim();
    // DAEX Scouts: the project to work in. Named, or the scout's note when
    // this runtime has no project of its own; refused when there is neither.
    let wanted: CtoProjectTarget | null = project?.trim() ? { origin: project.trim() } : null;
    if (!wanted && deps.hasRuntimeProject === false) {
      const note = deps.scoutProject?.() ?? null;
      const where = note?.origin?.trim() || note?.name?.trim() || "";
      if (!where) throw new Error(SCOUT_NO_PROJECT_MESSAGE);
      wanted = note?.origin?.trim() ? { origin: note.origin.trim(), name: note.name } : { origin: null, name: note?.name ?? where };
    }
    const own = deps.runtimeProjectOrigin?.() ?? null;
    const wantedText = wanted ? (wanted.origin ?? wanted.name ?? "") : "";
    const isOwnProject = !wanted || (deps.hasRuntimeProject !== false && Boolean(own) && sameProjectText(wantedText, own!));
    if (isOwnProject) {
      if (!query) return null;
      if (!deps.crossMachine) throw new Error(`${NOT_REACHABLE} Omit machine to work on the home machine.`);
      const target = await deps.crossMachine.resolveMachine(query);
      return target.isThisMachine ? null : target;
    }
    if (!deps.crossMachine) {
      throw new Error(`Another project is not reachable from this runtime. Work in it from that project's own CTO, or omit project.`);
    }
    const base = query ? await deps.crossMachine.resolveMachine(query) : deps.crossMachine.homeMachine();
    return { ...base, project: wanted };
  };

  const onMachine = (target: CtoMachineTarget) => ({
    machineId: target.machineId,
    machineName: target.name,
    ...(target.project ? { project: target.project.origin ?? target.project.name ?? null } : {}),
  });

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
    if (!remoteLaneId && args.permissionMode === "plan") {
      try {
        const lanes = asRemoteLanes(await runRemote(target, {
          domain: "lane",
          action: "list",
          args: { includeArchived: false },
        }));
        const primary = lanes.find((lane) => lane.laneType === "primary");
        if (primary) remoteLaneId = primary.id;
      } catch (error: unknown) {
        captureError(error, {
          tags: { area: "cto.spawn_plan_primary_lane" },
          fingerprint: ["cto", "spawn_plan_primary_lane_unreadable"],
          handled: true,
        });
      }
    }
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
      + "returned verbatim. Reads run straight away; anything else asks the user to confirm first, with your `purpose` as the "
      + "question, so pass it for anything that changes something. Actions that return secrets or tokens are refused. Use it to answer questions about another machine "
      + "directly; prefer the typed tools (listLanes, spawnChat, …) when one fits. Call listMachineActions to find the action "
      + "and its input.",
    inputSchema: z.object({
      machine: machineArg,
      domain: z.string().trim().min(1).describe("DAEX action domain, e.g. 'lane', 'chat', 'git', 'pr'."),
      action: z.string().trim().min(1).describe("Action name in that domain, e.g. 'list', 'getStatus'."),
      args: z.record(z.string(), z.unknown()).optional().describe("Object arguments (what --input-json would carry)."),
      arg: z.union([z.string(), z.number(), z.boolean()]).optional().describe("A single scalar argument, for actions that take one instead of args."),
      purpose: z.string().trim().min(1).max(240).optional().describe(
        "For a change: what it does and why, for the user, in plain words with no action names or ids. It completes "
        + "\"<your name> wants to …\", e.g. \"stop the cloud lane that is stuck, so it stops using credits\".",
      ),
      timeoutSeconds: z.number().int().positive().max(180).optional().describe("Wait this long for the answer. Default 30."),
    }),
    // The machine's own timeout plus connecting; the approval card, when one
    // is raised, does not count.
    budgetMs: ({ timeoutSeconds }) =>
      Math.max(
        DEFAULT_ADE_TOOL_BUDGET_MS,
        (timeoutSeconds ?? RUN_MACHINE_ACTION_DEFAULT_TIMEOUT_SECONDS) * 1000 + REMOTE_CALL_ALLOWANCE_MS,
      ),
    execute: async ({ machine, domain, action, args, arg, purpose, timeoutSeconds }) => {
      if (!deps.crossMachine) return { success: false, error: NOT_REACHABLE };
      // Before anything connects: the result would put a secret in the transcript.
      if (isSecretBearingAdeAction(domain, action)) {
        return {
          success: false,
          error: `${domain}.${action} returns secrets, so the CTO can't run it. Ask the user to read it in Settings.`,
        };
      }
      try {
        const actionKind = classifyAdeActionForScout(domain, action);
        const normalizedDomain = domain.trim();
        const normalizedAction = action.trim();
        const isMachineLocalCloudAction =
          (normalizedDomain === "cloud" && (normalizedAction === "clear_caches" || normalizedAction === "grow_disk"))
          || (normalizedDomain === "cloud_phone" && (normalizedAction === "installApp" || normalizedAction === "launch" || normalizedAction === "runTests"));
        // Cloud and Cloud iPhone spend/delete actions run their own approval
        // gate (saved always-allow rules, limits, or one rich card in this
        // scout's chat), so skip `confirmDestructive` to avoid double-asking.
        const isCloudSelfApprovedAction =
          (normalizedDomain === "cloud" && CLOUD_SELF_APPROVED_ACTIONS.has(normalizedAction))
          || (normalizedDomain === "cloud_phone" && (CLOUD_PHONE_SPEND_ACTIONS as readonly string[]).includes(normalizedAction));
        const definitelyNeedsApproval = actionKind !== "read" && !isCloudSelfApprovedAction;
        const readOnly = actionKind !== "write";
        // A person can't decide on an action's name, so the card needs the reason.
        if (definitelyNeedsApproval && !purpose) {
          return {
            success: false,
            error: actionKind === "sensitive_read"
              ? `${domain}.${action} reads your personal data, so the user is asked first. Call again with purpose: what it reads and why, in plain words.`
              : `${domain}.${action} changes something, so the user is asked first. Call again with purpose: what it does and why, in plain words.`,
          };
        }
        const resolvedTarget = await targetFor(deps.crossMachine, machine);
        // Account-wide cloud/cloud_phone actions run on the home brain so the
        // scout's chat receives the approval card; machine-local actions
        // (`cloud.clear_caches`, `cloud.grow_disk`, and file-based
        // `cloud_phone` calls `installApp`/`launch`/`runTests`) stay on the
        // selected computer so they read that computer's files and caches. A
        // remote computer cannot post a card in this scout's home chat, so
        // remote machine-local calls confirm once at home via `confirmDestructive`.
        const delegatesApprovalToCloud = isCloudSelfApprovedAction && (!isMachineLocalCloudAction || resolvedTarget.isThisMachine);
        const needsApproval = actionKind !== "read" && !delegatesApprovalToCloud;
        if (needsApproval && !purpose) {
          return {
            success: false,
            error: `${domain}.${action} changes something, so the user is asked first. Call again with purpose: what it does and why, in plain words.`,
          };
        }
        const target = delegatesApprovalToCloud && !isMachineLocalCloudAction && !resolvedTarget.isThisMachine
          ? deps.crossMachine.homeMachine()
          : resolvedTarget;
        if (needsApproval && purpose) {
          const declined = await deps.confirmDestructive({
            title: actionKind === "sensitive_read" ? `Access on ${target.name}` : `A change on ${target.name}`,
            description: `${deps.scoutName?.() ?? `Your ${BRAND.BOT_NOUN}`} wants to ${plainPurpose(purpose)}.`,
            // The scout's words say why; this line is the app's own, so they can't hide what runs.
            note: `On ${target.name}: ${actionWords(domain)}, “${actionWords(action)}”.`,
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
          ...(deps.currentSessionId ? { callerChatSessionId: deps.currentSessionId } : {}),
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
