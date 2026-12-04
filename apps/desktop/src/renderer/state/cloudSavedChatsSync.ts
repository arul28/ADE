/**
 * Puts a window's saved chats (see `cloudSavedChats.ts`) into the Work list: one
 * read of the account's list on a connection change or window focus, at most
 * every 30 s, never a poll. Transcripts are read only when a chat is opened.
 */

import { ADE_CLOUD_NAME } from "../../shared/adeCloudMachine";
import { findMachineProject, remoteProjectBindingKey } from "../../shared/projectIdentity";
import type { CloudSavedChatRow } from "../../shared/cloudSavedChats";
import type { CloudProjectOverview } from "../../../../account-directory/src/cloud/contract";
import type { OpenProjectBinding } from "../../shared/types/core";
import type { LaneSummary } from "../../shared/types/lanes";
import type { RemoteRuntimeConnectionStatus } from "../../shared/types/remoteRuntime";
import type { AgentChatApi } from "../components/chat/agentChatApi";
import { isRuntimeTransportTimeoutError } from "../../shared/runtimeErrors";
import { sessionTurnLive } from "../../shared/sessionStatusPresentation";
import { wokenMachineConnectWaitMs } from "../../shared/wokenMachine";
import { isCloudMacInstanceId } from "../../shared/cloudMac";
import { rootAppStoreApi } from "./appStore";
import { adeCloudLaneComputerForMachine, adeCloudLaneComputersNow, cloudLaneIndexFresh } from "./adeCloudLaneIndex";
import { sameMachineKey } from "../../shared/machineAddress";
import { readWebAccountMachineKeys } from "./webAccountMachineKeys";
import { sameRepositoryNow } from "./accountProjectListStore";
import { projectPinOnMachine } from "../lib/machineConnect";
import { MachineConnectError } from "../../shared/machineAddress";
import { adeCloudEnabled } from "./cloudAccess";
import { cloudBoxForMachine } from "../components/remoteTargets/cloudMachineModel";
import { watchedCloudMachines } from "../components/remoteTargets/useCloudMachines";
import { SAVED_CHATS_MACHINE_PREFIX, cloudLaneColorOf, savedChatsMachineKey } from "../../shared/cloudSavedChats";
import { isAdeAvailable } from "../lib/adeAvailability";
import {
  cloudConnectionMachineKey,
  isCloudPin,
  isSavedChatsMachineId,
  isSavedChatsPin,
  rememberCloudConnectionTarget,
  replaceCloudConnectionTargets,
  replaceSavedChatLocations,
  savedChatLane,
  savedChatLocation,
  savedChatSession,
  withSavedChatReads,
  SAVED_CHAT_COMPUTER_GONE_MESSAGE,
  type SavedChatLocation,
  type SavedChatReach,
} from "./cloudSavedChats";
import { sendThroughAdeCloudQueue } from "./adeCloudChatQueue";
import { startAdeCloudRestingReads } from "./adeCloudRestingReads";
import { isSavedTerminalSession, savedTerminalSession } from "./cloudSavedTerminals";
import { BRAND } from "../../shared/brand";

/** Computers a reach found off the account (contract C2 `not_in_account`): gone, whatever the lists say. */
const goneMachineKeys = new Set<string>();

const REFRESH_DEBOUNCE_MS = 500;
const MIN_REFRESH_INTERVAL_MS = 30_000;
/** `POST /cloud/chats/:m/settle` takes at most 200 ids; a group of rows can be larger. */
const SAVED_CHATS_SETTLE_BATCH = 200;

export type SavedChatsContext = {
  connections: readonly RemoteRuntimeConnectionStatus[];
  /** The tab's repo identity; null means no way to tell which chats belong here. */
  projectKey: string | null;
  /** False once the window hid, or moved to another project: an answer for this read is then dropped. */
  isActive: () => boolean;
};

let timer: ReturnType<typeof setTimeout> | null = null;
let lastReadAtMs = 0;
/** The project that read was for: another project's tab reads at once. */
let lastReadProjectKey: string | null = null;
let inFlight = false;
/** A forced read is waiting in the debounce. */
let forcePending = false;
/** A read asked for while one was running (a project switch); it runs next. */
let queuedContext: SavedChatsContext | null = null;

/**
 * Lanes and chats this window deleted, each with the tick of its delete. A
 * read that started before a delete still carries what it deleted and would
 * list it again: it leaves those out. A read that started after it is the
 * server's answer and decides; once one finishes, the mark goes.
 */
let deleteTick = 0;
const deletedSince = new Map<string, number>();
const deletedLaneKey = (laneId: string) => `lane\u0000${laneId}`;
const deletedChatKey = (chatId: string) => `chat\u0000${chatId}`;

/** The server confirmed these deletes: a read that started before them can't list them again. */
export function noteCloudSavedChatsDeleted(deleted: { laneIds?: readonly string[]; chatIds?: Iterable<string> }): void {
  const tick = ++deleteTick;
  for (const laneId of deleted.laneIds ?? []) deletedSince.set(deletedLaneKey(laneId), tick);
  for (const chatId of deleted.chatIds ?? []) deletedSince.set(deletedChatKey(chatId), tick);
}

/** Whether a read that started at `startTick` predates the delete of this lane or chat. */
function deletedAfter(startTick: number, laneId: string | null | undefined, chatId?: string | null): boolean {
  const lane = laneId ? deletedSince.get(deletedLaneKey(laneId)) : undefined;
  const chat = chatId ? deletedSince.get(deletedChatKey(chatId)) : undefined;
  return (lane != null && lane > startTick) || (chat != null && chat > startTick);
}

/** A read that started at `startTick` finished: the deletes it saw are the server's now. */
function forgetDeletesBefore(startTick: number): void {
  for (const [key, tick] of deletedSince) if (tick <= startTick) deletedSince.delete(key);
}

/** Reads the list soon, unless it was read in the last 30 seconds. `force` skips that wait. */
export function scheduleCloudSavedChatsRefresh(context: () => SavedChatsContext, options?: { force?: boolean }): void {
  if (!window.ade?.cloud?.savedChats) return;
  if (timer) clearTimeout(timer);
  // A plain request that replaces a forced one inside the debounce keeps it forced.
  forcePending ||= options?.force === true;
  timer = setTimeout(() => {
    timer = null;
    const force = forcePending;
    forcePending = false;
    // Inside the debounce, so a window just opened has its access answer by now.
    if (!adeCloudEnabled()) return;
    const next = context();
    if (!force && next.projectKey === lastReadProjectKey && Date.now() - lastReadAtMs < MIN_REFRESH_INTERVAL_MS) return;
    void refreshCloudSavedChats(next);
  }, REFRESH_DEBOUNCE_MS);
}

/**
 * The connection of the computer with this account key. ADE Web names its
 * connections by environment id and leaves `pairedMachine.machineKey` empty;
 * its key map says which account computer each one is.
 */
const connectionFor = (
  connections: readonly RemoteRuntimeConnectionStatus[],
  machineKey: string,
  instanceId: string | null,
): RemoteRuntimeConnectionStatus | null =>
  connections.find((connection) => sameMachineKey(connection.target.pairedMachine?.machineKey, machineKey))
  ?? connections.find((connection) => sameMachineKey(readWebAccountMachineKeys().get(connection.target.id), machineKey))
  ?? (instanceId
    ? connections.find((connection) => connection.target.hostname?.trim().toLowerCase() === instanceId.toLowerCase())
    : undefined)
  ?? null;

/**
 * The project's name for a binding made from saved data: the folder's name,
 * else the repository's name from its origin. Never the computer's name: a
 * row's line names the project (rule A), and the binding's `displayName` is
 * the project's.
 */
function savedProjectName(rootPath: string | null | undefined, origin: string | null | undefined): string {
  const last = (value: string | null | undefined) =>
    (value ?? "").trim().replace(/[\\/]+$/, "").split(/[\\/:]/).pop()?.replace(/\.git$/i, "") ?? "";
  return last(rootPath) || last(origin) || "Project";
}

const savedBinding = (machineId: string, row: CloudSavedChatRow, runtimeName: string): OpenProjectBinding => ({
  kind: "remote",
  key: `${machineId}:${row.projectKey ?? ""}`,
  targetId: machineId,
  runtimeName,
  transport: "paired",
  // The computer's ADE Cloud id: the chat's chip names the lane, not the computer.
  ...(row.instanceId ? { hostname: row.instanceId } : {}),
  projectId: row.projectId ?? row.projectKey ?? row.machineKey,
  rootPath: row.projectRoot ?? "",
  displayName: savedProjectName(row.projectRoot, row.projectKey),
  // The repository address: an account read of this pin (files, History) needs it.
  ...(row.projectKey ? { gitOriginUrl: row.projectKey } : {}),
});

const realBinding = (
  connection: RemoteRuntimeConnectionStatus,
  row: CloudSavedChatRow,
): OpenProjectBinding | null => {
  // By id, then by folder (older rows carry the project's database id, not the
  // id the machine routes by), then the machine's only project. Never a guess
  // among several: the row's own id goes, and the machine answers for it.
  const projects = connection.projects ?? [];
  const project = findMachineProject(projects, { projectId: row.projectId, rootPath: row.projectRoot })
    ?? (projects.length === 1 ? projects[0] : undefined);
  const projectId = project?.projectId ?? row.projectId;
  if (!projectId) return null;
  return {
    kind: "remote",
    key: remoteProjectBindingKey(connection.target.id, projectId),
    targetId: connection.target.id,
    runtimeName: connection.target.name,
    transport: "paired",
    ...(connection.target.hostname ? { hostname: connection.target.hostname } : {}),
    projectId,
    rootPath: project?.rootPath ?? row.projectRoot ?? "",
    displayName: project?.displayName ?? savedProjectName(row.projectRoot, row.projectKey),
  };
};

/** A saved chat row, listed under the machine its lane is on now (`savedOnMachineKey`: where its copy was saved). */
type RoutedSavedChatRow = CloudSavedChatRow & { savedOnMachineKey?: string };

/**
 * Contract C3 for saved chats: a chat whose lane moved to a new computer is
 * listed under that computer, from the old computer's saved copy until the new
 * one saves its own. One row per chat and machine: the newest copy.
 */
function routeSavedChatsToLaneComputers(rows: readonly CloudSavedChatRow[]): RoutedSavedChatRow[] {
  const lanes = adeCloudLaneComputersNow();
  const kept = new Map<string, RoutedSavedChatRow>();
  for (const row of rows) {
    const lane = row.laneId ? lanes.find((computer) => computer.laneId === row.laneId) : undefined;
    // Only a copy from a computer that is no longer any lane's moves.
    const movedTo = lane?.machineKey && !sameMachineKey(lane.machineKey, row.machineKey)
      && !lanes.some((computer) => sameMachineKey(computer.machineKey, row.machineKey))
      ? { machineKey: lane.machineKey, instanceId: lane.instanceId }
      : null;
    const routed: RoutedSavedChatRow = movedTo
      ? { ...row, machineKey: movedTo.machineKey, instanceId: movedTo.instanceId, savedOnMachineKey: row.machineKey }
      : row;
    const key = `${routed.machineKey.toLowerCase()}\u0000${routed.chatId}`;
    const current = kept.get(key);
    if (!current || routed.updatedAt > current.updatedAt) kept.set(key, routed);
  }
  return [...kept.values()];
}

/** Chats the server answers per page (its most), and how many pages one read takes. */
const SAVED_CHATS_PAGE = 500;
const SAVED_CHATS_MAX_PAGES = 10;

/**
 * Every saved chat of the project, page by page (newest activity first), so a
 * project with more than one page of chats lists them all. A page that fails
 * after the first keeps what the earlier pages read; a failed first page is
 * "couldn't read" (null), never an empty list.
 */
async function listAllSavedChats(
  bridge: NonNullable<NonNullable<Window["ade"]["cloud"]>["savedChats"]>,
  context: SavedChatsContext,
): Promise<{ chats: CloudSavedChatRow[]; nextCursor: string | null } | null> {
  const first = await bridge.list({ projectKey: context.projectKey, limit: SAVED_CHATS_PAGE });
  if (!first) return null;
  const chats = [...first.chats];
  let cursor = first.nextCursor;
  for (let page = 1; cursor && page < SAVED_CHATS_MAX_PAGES && context.isActive(); page += 1) {
    const next = await bridge.list({ projectKey: context.projectKey, limit: SAVED_CHATS_PAGE, cursor }).catch((error: unknown) => {
      console.warn("[cloud] a later saved chats page failed; the list keeps the pages read", error instanceof Error ? error.message : String(error));
      return null;
    });
    if (!next) break;
    chats.push(...next.chats);
    cursor = next.nextCursor;
  }
  return { chats, nextCursor: cursor };
}

export async function refreshCloudSavedChats(context: SavedChatsContext): Promise<void> {
  const bridge = window.ade?.cloud?.savedChats;
  if (inFlight) {
    queuedContext = context;
    return;
  }
  startAdeCloudRestingReads();
  if (!bridge || !context.isActive() || !context.projectKey) return;
  inFlight = true;
  lastReadAtMs = Date.now();
  lastReadProjectKey = context.projectKey;
  // Deletes confirmed after this tick are newer than this read's answer.
  const startTick = deleteTick;
  try {
    // The project's ADE Cloud lanes from the account, read with the chats:
    // a lane with no chat, or with no computer, lists from it (null from an
    // older server or ADE: those lanes then show as before).
    const [list, overview] = await Promise.all([
      listAllSavedChats(bridge, context),
      readProjectOverview(context.projectKey),
    ]);
    if (!list || !context.isActive()) return;
    const store = rootAppStoreApi.getState();
    // Live here: connected, and its rows not dimmed. A connection can stay up
    // after its computer stopped answering (ADE Web's relay holds it), and the
    // list hides a dimmed live slice: its saved copies show instead.
    const liveHere = (connection: RemoteRuntimeConnectionStatus | null) =>
      connection?.state === "connected" && store.crossMachineLanesByMachineId[connection.target.id]?.online !== false;
    const byMachine = new Map<string, RoutedSavedChatRow[]>();
    // Only this project's chats, as the server filters them: a row that names
    // another project never lists in this tab. A repository renamed on GitHub
    // keeps its chats under each address it had (a computer cloned after the
    // rename saves under the new one), and the server answers every address of
    // it, so the check joins addresses the same way.
    const projectChats = list.chats.filter((row) => (!row.projectKey || !context.projectKey || sameRepositoryNow(row.projectKey, context.projectKey))
      && !deletedAfter(startTick, row.laneId, row.chatId));
    for (const row of routeSavedChatsToLaneComputers(projectChats)) {
      const rows = byMachine.get(row.machineKey);
      if (rows) rows.push(row);
      else byMachine.set(row.machineKey, [row]);
    }
    const nextLocations: Array<{ pinKey: string; location: SavedChatLocation }> = [];
    const keptSyntheticIds = new Set<string>();
    // Slices that hold a lane computer of this project: they stay for their lane.
    const laneSliceIds = new Set<string>();
    // Slices this read put this project's saved copies on.
    const savedSliceIds = new Set<string>();
    // Slices this read put saved chats on (distinguished from terminal-only slices).
    const chatSliceIds = new Set<string>();
    // The account's cloud computers, when a surface keeps that list current.
    // A computer missing from it was deleted, even while this desktop still
    // holds a saved connection to it (a move made on another desktop).
    const cloud = watchedCloudMachines();
    // A list whose computers the server did not give (`computersUnread`) says nothing about them.
    const cloudBoxes = cloud?.state === "ok" && !cloud.computersUnread ? cloud.machines : null;
    const machineFacts = new Map<string, { connection: RemoteRuntimeConnectionStatus | null; gone: boolean; name: string | null; laneComputer: boolean }>();
    // Machines whose copies moved there with their lane (lowercase keys): no
    // ADE Cloud computer, so their saved CLI copies list nowhere either.
    const notCloudMachineKeys = new Set<string>();
    for (const [machineKey, rows] of byMachine) {
      const connection = connectionFor(context.connections, machineKey, rows[0]!.instanceId);
      const box = cloudBoxes ? cloudBoxForMachine(cloudBoxes, { machineKey, hostname: rows[0]!.instanceId }) : null;
      const laneComputer = adeCloudLaneComputerForMachine({ machineKey, hostname: rows[0]!.instanceId });
      // Copies the server says no ADE Cloud computer ever saved (`computer:
      // null`): they moved to one of the person's own machines with its lane.
      // That machine lists its own chats, and one removed from the account is
      // not a deleted ADE Cloud computer, so they list nowhere. An older
      // server sends no field (undefined) and decides nothing here.
      if (!box && !laneComputer && rows.every((row) => !row.savedOnMachineKey && row.computer === null)) {
        byMachine.delete(machineKey);
        notCloudMachineKeys.add(machineKey.toLowerCase());
        continue;
      }
      // Gone only when the account says so: the list's own answer for the
      // computer that saved the chats (a row moved to its lane's new computer
      // speaks for the old one, so it doesn't count), the live computer list,
      // or a reach that found it off the account. With no answer from the
      // list (an older server), a lane index read in the last few minutes
      // decides. No connection on THIS desktop is not gone: another desktop
      // made it, and a send reaches it by its key. One row that says the
      // computer exists, or a live entry in the computer list, outweighs a delete.
      const answers = rows.flatMap((row) => (!row.savedOnMachineKey && row.computer ? [row.computer] : []));
      const told = answers.find((answer) => answer.state === "exists") ?? answers[0] ?? null;
      // A row that says the computer exists outweighs a computer list that lacks it: one short or
      // kept list read must never send a stopped computer's next message to a new computer.
      const gone = goneMachineKeys.has(machineKey.toLowerCase())
        || (told?.state === "deleted" && !box)
        || (told?.state !== "exists" && (cloudBoxes != null ? !box : !told && !connection && cloudLaneIndexFresh() && !laneComputer));
      // A lane's own computer reads as ADE Cloud, asleep or awake, as the live
      // list names it; its connection keeps the lane name it was made with.
      machineFacts.set(machineKey, { connection, gone, name: laneComputer ? ADE_CLOUD_NAME : box?.name ?? null, laneComputer: laneComputer != null });
    }
    const cloudTargets = new Map<string, string>();
    for (const [machineKey, facts] of machineFacts) {
      if (facts.connection && !facts.gone) cloudTargets.set(facts.connection.target.id, machineKey);
    }
    // A cloud computer with no saved chat of this project yet (its first chat
    // runs now) is a cloud connection too: its sleep shows, and a send wakes it.
    const knownCloudComputers: Array<{ machineKey: string | null; instanceId: string | null }> = [
      ...(cloudBoxes ?? []),
      ...adeCloudLaneComputersNow(),
    ];
    for (const computer of knownCloudComputers) {
      const machineKey = computer.machineKey;
      if (!machineKey || machineFacts.has(machineKey) || goneMachineKeys.has(machineKey.toLowerCase())) continue;
      const connection = connectionFor(context.connections, machineKey, computer.instanceId);
      if (connection && !cloudTargets.has(connection.target.id)) cloudTargets.set(connection.target.id, machineKey);
    }
    replaceCloudConnectionTargets(cloudTargets);
    // One computer shows each chat. After a move, the new computer saves the
    // same chats (same ids) as the old one. A computer that still exists wins
    // over a deleted one; between two that exist, a connected one, then the
    // newer copy. Object order never decides.
    const ownerByChatId = new Map<string, { machineKey: string; connected: boolean; updatedAt: number }>();
    for (const [machineKey, rows] of byMachine) {
      const facts = machineFacts.get(machineKey)!;
      if (facts.gone) continue;
      const connected = liveHere(facts.connection);
      for (const row of rows) {
        const current = ownerByChatId.get(row.chatId);
        if (
          !current
          || (connected && !current.connected)
          || (connected === current.connected && row.updatedAt > current.updatedAt)
        ) ownerByChatId.set(row.chatId, { machineKey, connected, updatedAt: row.updatedAt });
      }
    }
    // Machines whose own saved chats show (the lane fallback below is for the rest).
    const showsSavedChats = new Set<string>();
    // Each slice's lane colors from its saved chats, for the terminal pass below.
    const chatLaneColorsByMachineId = new Map<string, Map<string, SavedLaneColor>>();
    for (const [machineKey, machineRows] of byMachine) {
      const { connection, gone, name, laneComputer } = machineFacts.get(machineKey)!;
      const rows = machineRows.filter((row) => {
        const owner = ownerByChatId.get(row.chatId);
        return owner ? owner.machineKey === machineKey : gone;
      });
      if (rows.length === 0) {
        // Every chat it saved shows from another computer now: drop the saved
        // copies an earlier read put on its connection's slice.
        const stale = connection && !liveHere(connection)
          ? store.crossMachineLanesByMachineId[connection.target.id] ?? null
          : null;
        if (stale?.sessions.some((session) => session.cloudSavedCopy)) {
          store.mergeCrossMachineLanes({
            machineId: stale.machineId,
            machineName: stale.machineName,
            targetId: stale.targetId,
            projectId: stale.projectId,
            binding: stale.binding,
            online: stale.online,
            lanes: stale.lanes,
            sessions: stale.sessions.filter((session) => !session.cloudSavedCopy),
            error: stale.error ?? null,
          });
        }
        continue;
      }
      showsSavedChats.add(machineKey);
      const first = rows[0]!;
      // Live: the live list owns this machine. Nothing saved shows.
      if (liveHere(connection)) continue;
      const machineId = connection?.target.id ?? `${SAVED_CHATS_MACHINE_PREFIX}${machineKey}`;
      const previous = store.crossMachineLanesByMachineId[machineId] ?? null;
      if (!connection) keptSyntheticIds.add(machineId);
      const machineName = (laneComputer ? name : null) ?? connection?.target.name ?? name ?? (gone ? null : previous?.machineName) ?? ADE_CLOUD_NAME;
      const binding = previous?.binding
        ?? (connection ? realBinding(connection, first) : null)
        ?? savedBinding(machineId, first, machineName);
      // A chat saves its lane's name as it was when the chat started. A lane
      // renamed since (the launch names it first, the person later) shows by
      // the name the account's lane index has now.
      const laneNow = new Map(adeCloudLaneComputersNow().map((computer) => [computer.laneId, computer.laneName] as const));
      const current = (row: RoutedSavedChatRow): RoutedSavedChatRow => {
        const name = row.laneId ? laneNow.get(row.laneId)?.trim() : null;
        return name && name !== row.laneName ? { ...row, laneName: name } : row;
      };
      const sessions = rows.map((row) => savedChatSession(current(row), gone));
      const retained = (previous?.sessions ?? []).filter((session) => !session.cloudSavedCopy && !rows.some((row) => row.chatId === session.id));
      // A deleted computer's lanes are only its chats: a lane none of them is on
      // any more (its chats were deleted) leaves, instead of staying for good.
      const listedLaneIds = gone
        ? new Set([...rows.map((row) => row.laneId ?? "unknown"), ...retained.map((session) => session.laneId)])
        : null;
      const kept = (previous?.lanes ?? []).filter((lane) => !listedLaneIds || listedLaneIds.has(lane.id));
      const known = new Set(kept.map((lane) => lane.id));
      // A lane listed before its rows carried a color (or before a recolor) takes the newest saved one.
      const savedColor = savedLaneColors(rows);
      chatLaneColorsByMachineId.set(machineId, savedColor);
      const lanes = kept.map((lane) => {
        const name = laneNow.get(lane.id)?.trim();
        const color = savedColor.get(lane.id)?.color;
        const renamed = name && name !== lane.name ? { ...lane, name } : lane;
        return color && color !== renamed.color ? { ...renamed, color } : renamed;
      });
      for (const row of rows.map(current)) {
        const lane = savedChatLane(row);
        if (!known.has(lane.id)) {
          known.add(lane.id);
          // The lane's color from any of its rows, not only this first one.
          const color = savedColor.get(lane.id)?.color;
          lanes.push(color && color !== lane.color ? { ...lane, color } : lane);
        }
      }
      savedSliceIds.add(machineId);
      chatSliceIds.add(machineId);
      store.mergeCrossMachineLanes({
        machineId,
        machineName,
        targetId: connection?.target.id ?? null,
        projectId: binding.kind === "remote" ? binding.projectId : null,
        binding,
        online: false,
        computerGone: gone,
        lanes,
        sessions: [...retained, ...sessions],
        error: null,
      });
      for (const row of rows) {
        nextLocations.push({
          pinKey: binding.key,
          location: {
            machineKey,
            readMachineKey: row.savedOnMachineKey ?? row.machineKey,
            chatId: row.chatId,
            machineId,
            computerGone: gone,
            row,
          },
        });
      }
    }
    // A lane computer of this project that is asleep or not connected here,
    // with no saved chat: its lane still belongs in the list, as a normal row.
    // Opening it reaches the computer by its key, which wakes it.
    for (const computer of adeCloudLaneComputersNow()) {
      const machineKey = computer.machineKey;
      // A machine whose every saved chat now shows from another computer
      // still gets its lane row here.
      if (!machineKey || showsSavedChats.has(machineKey) || goneMachineKeys.has(machineKey.toLowerCase())) continue;
      if (!computer.projectOrigin || !sameRepositoryNow(computer.projectOrigin, context.projectKey)) continue;
      const connection = connectionFor(context.connections, machineKey, computer.instanceId);
      if (liveHere(connection)) continue;
      const machineId = connection?.target.id ?? `${SAVED_CHATS_MACHINE_PREFIX}${machineKey}`;
      const previous = store.crossMachineLanesByMachineId[machineId] ?? null;
      laneSliceIds.add(machineId);
      // A connection's slice from its live reads keeps its own lanes.
      if (previous && previous.lanes.length > 0 && !isSavedChatsMachineId(machineId)) continue;
      if (!connection) keptSyntheticIds.add(machineId);
      const machineName = connection?.target.name ?? computer.laneName;
      const binding: OpenProjectBinding = previous?.binding ?? {
        kind: "remote",
        key: `${machineId}:${computer.projectOrigin}`,
        targetId: machineId,
        runtimeName: machineName,
        transport: "paired",
        hostname: computer.instanceId,
        projectId: computer.projectOrigin,
        rootPath: "",
        displayName: savedProjectName(null, computer.projectOrigin),
        gitOriginUrl: computer.projectOrigin,
      };
      store.mergeCrossMachineLanes({
        machineId,
        machineName,
        targetId: connection?.target.id ?? null,
        projectId: binding.kind === "remote" ? binding.projectId : null,
        binding,
        online: false,
        lanes: [laneComputerLane(
          { ...computer, laneColor: overview?.lanes.find((lane) => lane.laneId === computer.laneId)?.laneColor ?? null },
          previous?.lanes.find((lane) => lane.id === computer.laneId),
        )],
        // This computer shows no saved chat of its own (they moved to another
        // computer, or there were none): saved copies an earlier read left on
        // its slice are stale and would show as duplicates.
        sessions: (previous?.sessions ?? []).filter((session) => !session.cloudSavedCopy),
        error: null,
      });
    }
    // The project's lane computers the account knows that no slice lists yet
    // (no chat, and the lane index has not named them): each lists once, on
    // its computer's slice. A lane kept without a computer lists through
    // `useCloudLanesWithoutComputerRows` (Work and Lanes), never here.
    for (const lane of overview?.lanes ?? []) {
      if (deletedAfter(startTick, lane.laneId)) continue;
      const machineKey = lane.machineKey;
      if (!machineKey || !lane.computer || goneMachineKeys.has(machineKey.toLowerCase())) continue;
      const connection = connectionFor(context.connections, machineKey, lane.computer.instanceId);
      if (liveHere(connection)) continue;
      const machineId = connection?.target.id ?? `${SAVED_CHATS_MACHINE_PREFIX}${machineKey}`;
      const previous = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId] ?? null;
      if (previous?.lanes.some((entry) => entry.id === lane.laneId)) {
        if (savedSliceIds.has(machineId) || laneSliceIds.has(machineId)) continue;
      }
      // A connection's slice from its live reads keeps its own lanes.
      if (previous && previous.lanes.length > 0 && connection && !isSavedChatsMachineId(machineId) && !savedSliceIds.has(machineId)) continue;
      if (!connection) keptSyntheticIds.add(machineId);
      laneSliceIds.add(machineId);
      const machineName = connection?.target.name ?? previous?.machineName ?? BRAND.CLOUD_NAME;
      const binding: OpenProjectBinding = previous?.binding ?? {
        kind: "remote",
        key: `${machineId}:${context.projectKey}`,
        targetId: machineId,
        runtimeName: machineName,
        transport: "paired",
        hostname: lane.computer.instanceId,
        projectId: context.projectKey!,
        rootPath: "",
        displayName: savedProjectName(null, context.projectKey!),
        gitOriginUrl: context.projectKey,
      };
      const others = (previous?.lanes ?? []).filter((entry) => entry.id !== lane.laneId);
      const row = laneComputerLane({ laneId: lane.laneId, laneName: lane.laneName ?? lane.laneId, laneColor: lane.laneColor }, previous?.lanes.find((entry) => entry.id === lane.laneId));
      store.mergeCrossMachineLanes({
        machineId,
        machineName,
        targetId: connection?.target.id ?? null,
        projectId: binding.kind === "remote" ? binding.projectId : null,
        binding,
        online: false,
        lanes: [...others, { ...row, branchRef: lane.branch ? `refs/heads/${lane.branch}` : row.branchRef }],
        sessions: savedSliceIds.has(machineId) ? previous?.sessions ?? [] : (previous?.sessions ?? []).filter((session) => !session.cloudSavedCopy),
        error: null,
      });
    }
    // Saved CLI and shell copies (the overview's `sessions`; none from an
    // older server): read-only rows on their computer's slice, next to its
    // saved chats. A computer that is live here shows its live terminals.
    const overviewLiveMachineKeys = new Set<string>();
    const overviewKeptMachineKeys = new Set<string>();
    const overviewKeptLaneIds = new Set<string>();
    for (const lane of overview?.lanes ?? []) {
      if (lane.computer) {
        if (lane.machineKey) overviewLiveMachineKeys.add(lane.machineKey.toLowerCase());
      } else {
        overviewKeptLaneIds.add(lane.laneId);
        if (lane.machineKey) overviewKeptMachineKeys.add(lane.machineKey.toLowerCase());
      }
    }
    const terminalsByMachine = new Map<string, NonNullable<CloudProjectOverview["sessions"]>>();
    for (const row of overview?.sessions ?? []) {
      if (!row.machineKey || deletedAfter(startTick, row.laneId)) continue;
      // A copy that moved with its lane has no instance id; an ADE Cloud computer's copy always has one.
      if (!row.instanceId && notCloudMachineKeys.has(row.machineKey.toLowerCase())) continue;
      const rows = terminalsByMachine.get(row.machineKey);
      if (rows) rows.push(row);
      else terminalsByMachine.set(row.machineKey, [row]);
    }
    for (const [machineKey, rows] of terminalsByMachine) {
      const lowerKey = machineKey.toLowerCase();
      if (goneMachineKeys.has(lowerKey) || machineFacts.get(machineKey)?.gone) continue;
      const instanceId = rows[0]!.instanceId;
      const connection = connectionFor(context.connections, machineKey, instanceId);
      if (liveHere(connection)) continue;
      const box = cloudBoxes ? cloudBoxForMachine(cloudBoxes, { machineKey, hostname: instanceId }) : null;
      const isLiveLaneComputer = overviewLiveMachineKeys.has(lowerKey)
        || adeCloudLaneComputerForMachine({ machineKey, hostname: instanceId }) != null;
      const isKeptWithoutComputer = overviewKeptMachineKeys.has(lowerKey)
        || rows.some((row) => row.laneId != null && overviewKeptLaneIds.has(row.laneId));
      const isCloudComputer = rows.some((row) => row.instanceId != null);
      // Skip orphaned terminal copies left behind by a deleted, unkept cloud computer with no saved chats.
      if (
        isCloudComputer
        && !box
        && !isLiveLaneComputer
        && !isKeptWithoutComputer
        && !showsSavedChats.has(machineKey)
        && (cloudBoxes != null || (!connection && cloudLaneIndexFresh()))
      ) {
        continue;
      }
      const machineId = connection?.target.id ?? `${SAVED_CHATS_MACHINE_PREFIX}${machineKey}`;
      const previous = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId] ?? null;
      if (!connection) keptSyntheticIds.add(machineId);
      savedSliceIds.add(machineId);
      const machineName = connection?.target.name ?? previous?.machineName ?? BRAND.CLOUD_NAME;
      const binding: OpenProjectBinding = previous?.binding ?? {
        kind: "remote",
        key: `${machineId}:${context.projectKey}`,
        targetId: machineId,
        runtimeName: machineName,
        transport: "paired",
        ...(instanceId ? { hostname: instanceId } : {}),
        projectId: context.projectKey!,
        rootPath: "",
        displayName: savedProjectName(null, context.projectKey!),
        gitOriginUrl: context.projectKey,
      };
      // A listed lane takes the color its newest copy saved (a recolor too), chats on this
      // machine included, so an older terminal copy never undoes a chat's newer color.
      // With none saved it keeps its own.
      const savedColor = savedLaneColors(rows, chatLaneColorsByMachineId.get(machineId));
      const lanes = (previous?.lanes ?? []).map((lane) => {
        const color = savedColor.get(lane.id)?.color;
        return color && color !== lane.color ? { ...lane, color } : lane;
      });
      const known = new Set(lanes.map((lane) => lane.id));
      for (const row of rows) {
        if (!row.laneId || known.has(row.laneId)) continue;
        known.add(row.laneId);
        lanes.push(laneComputerLane({ laneId: row.laneId, laneName: row.laneName ?? row.laneId, laneColor: savedColor.get(row.laneId)?.color ?? null }, undefined));
      }
      const terminalComputerGone = (!box && !isLiveLaneComputer && isKeptWithoutComputer) || previous?.computerGone === true;
      const priorSessions = (previous?.sessions ?? []).filter((session) => {
        if (isSavedTerminalSession(session)) return false;
        if (!chatSliceIds.has(machineId) && session.cloudSavedCopy) return false;
        return true;
      });
      store.mergeCrossMachineLanes({
        machineId,
        machineName,
        targetId: connection?.target.id ?? null,
        projectId: binding.kind === "remote" ? binding.projectId : null,
        binding,
        online: false,
        ...(terminalComputerGone ? { computerGone: true } : {}),
        lanes,
        sessions: [...priorSessions, ...rows.map(savedTerminalSession)],
        error: null,
      });
    }
    replaceSavedChatLocations(nextLocations);
    const staleSynthetic = Object.keys(store.crossMachineLanesByMachineId)
      .filter((machineId) => isSavedChatsMachineId(machineId) && !keptSyntheticIds.has(machineId));
    if (staleSynthetic.length) store.dropCrossMachineLanes(staleSynthetic);
    // Saved copies this read did not return belong to another project (a tab
    // switch from atlas to orbit keeps the computer's slice) or were removed:
    // they leave. A slice that held only them, with its computer away, leaves too,
    // unless it holds a lane computer of this project: its lane stays listed.
    const current = rootAppStoreApi.getState().crossMachineLanesByMachineId;
    const emptied: string[] = [];
    for (const [machineId, slice] of Object.entries(current)) {
      if (savedSliceIds.has(machineId) || isSavedChatsMachineId(machineId)) continue;
      if (!slice.sessions.some((session) => session.cloudSavedCopy)) continue;
      const live = slice.sessions.filter((session) => !session.cloudSavedCopy);
      if (live.length === 0 && slice.online === false && !laneSliceIds.has(machineId)) {
        emptied.push(machineId);
        continue;
      }
      store.mergeCrossMachineLanes({
        machineId: slice.machineId,
        machineName: slice.machineName,
        targetId: slice.targetId,
        projectId: slice.projectId,
        binding: slice.binding,
        online: slice.online,
        lanes: slice.lanes,
        sessions: live,
        error: slice.error ?? null,
      });
    }
    if (emptied.length) store.dropCrossMachineLanes(emptied);
    forgetDeletesBefore(startTick);
  } catch (error) {
    // Keep what the list last showed; the next focus or connection change reads again.
    console.warn("[cloud] saved chats list failed", error instanceof Error ? error.message : String(error));
  } finally {
    inFlight = false;
    const next = queuedContext;
    queuedContext = null;
    if (next) void refreshCloudSavedChats(next);
  }
}

/** The project's ADE Cloud overview from the account, or null (an older server or ADE, or a failed read). */
async function readProjectOverview(projectKey: string | null): Promise<CloudProjectOverview | null> {
  const read = window.ade?.adeCloud?.projectOverview;
  if (!read || !projectKey) return null;
  try {
    return await read({ origin: projectKey });
  } catch (error) {
    console.warn("[cloud] the project overview read failed", error instanceof Error ? error.message : String(error));
    return null;
  }
}

type SavedLaneColor = { color: string; at: number };

/**
 * Each lane's color as its saved rows carry it: the newest valid one per lane,
 * also against `newerThan` (the machine's saved chats, for its terminal copies).
 */
function savedLaneColors(
  rows: readonly { laneId?: string | null; laneColor?: string | null; updatedAt: number }[],
  newerThan?: ReadonlyMap<string, SavedLaneColor>,
): Map<string, SavedLaneColor> {
  const colors = new Map<string, SavedLaneColor>(newerThan ?? []);
  for (const row of rows) {
    const color = cloudLaneColorOf(row.laneColor);
    if (!row.laneId || !color) continue;
    const kept = colors.get(row.laneId);
    if (!kept || row.updatedAt > kept.at) colors.set(row.laneId, { color, at: row.updatedAt });
  }
  return colors;
}

/**
 * The one lane an ADE Cloud lane computer holds, as a row while the computer
 * can't answer. Keeps the row's first-seen time so the list does not reorder.
 */
function laneComputerLane(computer: { laneId: string; laneName: string; laneColor?: string | null }, previous: LaneSummary | undefined): LaneSummary {
  return {
    id: computer.laneId,
    name: computer.laneName,
    laneType: "worktree",
    baseRef: "",
    branchRef: "",
    worktreePath: "",
    isEditProtected: false,
    status: { dirty: false, ahead: 0, behind: 0, remoteBehind: -1, rebaseInProgress: false },
    // The color its saved rows carry, else the one this list last showed.
    color: cloudLaneColorOf(computer.laneColor) ?? previous?.color ?? null,
    icon: null,
    tags: [],
    createdAt: previous?.createdAt ?? new Date().toISOString(),
  };
}

const machineOnline = (machineId: string): boolean =>
  rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId]?.online === true;

/** Whether the chat API answers this chat from its saved copy: its computer is not live in this window. */
export function chatReadsSavedCopy(pin: OpenProjectBinding | null, sessionId: string): boolean {
  return savedChatLocation(pin, sessionId, machineOnline) != null;
}

/** Sends in flight per chat that wake its computer; the mark ends with the last one. */
const wakeHolds = new Map<string, number>();
/** A send that never settles still ends its mark (and its store watch) after twice its computer's wake wait. */
const WAKE_MARK_BACKSTOP_WAITS = 2;

/** One send's part of a chat's waking mark (`markCloudWakeForSend`). */
export type CloudWakeSendMark = {
  /**
   * The send ended. The first call decides; later calls do nothing. A call
   * that gave up waiting (a transport timeout) after the message left keeps
   * the mark until the turn shows live, or for its computer's wake wait
   * (`wokenMachineConnectWaitMs`: a Mac's start takes minutes): the machine
   * usually still delivers it. Anything else (success, a refusal, a message
   * that never left) ends the mark now. A send that never settles ends it at
   * `WAKE_MARK_BACKSTOP_WAITS` of those waits.
   */
  settle: (failure?: unknown, messageLeft?: boolean) => void;
};

type MachineLanes = ReturnType<typeof rootAppStoreApi.getState>["crossMachineLanesByMachineId"];

/** Turn starts of this chat that its own machine shows live (never a saved copy). */
function liveTurnStarts(machines: MachineLanes, sessionId: string): string[] {
  const starts: string[] = [];
  for (const entry of Object.values(machines)) {
    for (const session of entry.sessions) {
      if (session.id === sessionId && sessionTurnLive(session)) starts.push(session.currentTurnStartedAt ?? "");
    }
  }
  return starts;
}

/**
 * Marks the chat as waking its computer when this send wakes one: the chat is
 * a saved copy, and its computer is not connected and still exists. Returns
 * the send's mark, or null when the send wakes nothing. Display only: the
 * send goes out unchanged. A new turn that the woken machine shows live ends
 * the mark at any point; this reads the store's own updates, no poll.
 */
export function markCloudWakeForSend(
  sessionId: string,
  pin: OpenProjectBinding | null | undefined,
): CloudWakeSendMark | null {
  const location = savedChatLocation(pin, sessionId, machineOnline);
  if (!location || location.computerGone) return null;
  // A DAEX Cloud Mac is known by its id, with no read.
  const waitMs = wokenMachineConnectWaitMs(location.row.instanceId != null && isCloudMacInstanceId(location.row.instanceId));
  const holds = wakeHolds.get(sessionId) ?? 0;
  wakeHolds.set(sessionId, holds + 1);
  if (holds === 0) rootAppStoreApi.getState().setCloudSessionWaking(sessionId, new Date().toISOString());
  let seen = rootAppStoreApi.getState().crossMachineLanesByMachineId;
  // A row kept from before the sleep can still show an old turn; only a new one counts.
  const earlierTurns = new Set(liveTurnStarts(seen, sessionId));
  let settled = false;
  let ended = false;
  let timer: number | null = null;
  const end = () => {
    if (ended) return;
    ended = true;
    unsubscribe();
    window.clearTimeout(backstop);
    if (timer != null) window.clearTimeout(timer);
    const left = (wakeHolds.get(sessionId) ?? 1) - 1;
    if (left > 0) {
      wakeHolds.set(sessionId, left);
      return;
    }
    wakeHolds.delete(sessionId);
    rootAppStoreApi.getState().setCloudSessionWaking(sessionId, null);
  };
  const backstop = window.setTimeout(end, WAKE_MARK_BACKSTOP_WAITS * waitMs);
  const unsubscribe = rootAppStoreApi.subscribe((state) => {
    if (state.crossMachineLanesByMachineId === seen) return;
    seen = state.crossMachineLanesByMachineId;
    if (liveTurnStarts(seen, sessionId).some((start) => !earlierTurns.has(start))) end();
  });
  return {
    settle: (failure, messageLeft = true) => {
      if (settled || ended) return;
      settled = true;
      if (failure != null && messageLeft && isRuntimeTransportTimeoutError(failure)) {
        timer = window.setTimeout(end, waitMs);
        return;
      }
      end();
    },
  };
}

/** The chat's waking mark for a wake that is not a saved chat's send; returns its end. */
function beginCloudWakeMark(sessionId: string): () => void {
  const holds = wakeHolds.get(sessionId) ?? 0;
  wakeHolds.set(sessionId, holds + 1);
  if (holds === 0) rootAppStoreApi.getState().setCloudSessionWaking(sessionId, new Date().toISOString());
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (wakeHolds.get(sessionId) ?? 1) - 1;
    if (left > 0) {
      wakeHolds.set(sessionId, left);
      return;
    }
    wakeHolds.delete(sessionId);
    rootAppStoreApi.getState().setCloudSessionWaking(sessionId, null);
  };
}

/**
 * Sends with the chat's waking mark around it: every send to a saved chat
 * (submit, retry, a command) says it is waking the computer the same way.
 */
export async function sendWithCloudWakeMark<T>(
  sessionId: string | null | undefined,
  pin: OpenProjectBinding | null | undefined,
  send: () => Promise<T>,
): Promise<T> {
  const mark = sessionId ? markCloudWakeForSend(sessionId, pin) : null;
  try {
    return await send();
  } catch (error) {
    mark?.settle(error);
    throw error;
  } finally {
    mark?.settle();
  }
}

const wrappedApis = new WeakMap<object, AgentChatApi>();

/**
 * `window.ade.agentChat` for a chat pane: reads a saved copy while the chat's
 * cloud computer isn't connected, and is otherwise the same API.
 */
export function savedChatAwareAgentChatApi(api: AgentChatApi): AgentChatApi {
  if (!api) return api;
  const cached = wrappedApis.get(api);
  if (cached) return cached;
  // A saved chat's computer this window never connected to is reached by its
  // machine key (contract C2), and the window follows the chat there.
  // Only the method is checked: ADE Web implements `machines.connect` (it
  // wakes an asleep ADE Cloud computer through the account) while its
  // `machines` namespace reads as a stand-in, and a window without it gets
  // the fallback proxy's stand-in method, which `isAdeAvailable` rejects.
  const reach: SavedChatReach | null = isAdeAvailable(window.ade?.machines?.connect)
    ? {
        pinFor: async (location) => {
          try {
            const { pin } = await projectPinOnMachine(location.machineKey, {
              projectId: location.row.projectId,
              rootPath: location.row.projectRoot,
              originUrl: location.row.projectKey,
            });
            if (pin?.kind === "remote") rememberCloudConnectionTarget(pin.targetId, location.machineKey);
            return pin;
          } catch (error) {
            if (error instanceof MachineConnectError && error.failure.reason === "not_in_account") {
              goneMachineKeys.add(location.machineKey.toLowerCase());
              throw new Error(SAVED_CHAT_COMPUTER_GONE_MESSAGE);
            }
            throw error;
          }
        },
        reached: (location) => {
          // Loaded on use: a static import closes an import cycle (navigation →
          // the app store → the saved chats) that the test runner deadlocks on.
          void import("../lib/otherMachineNavigation")
            .then(({ followSessionToMachine }) => followSessionToMachine(location.chatId, location.machineKey))
            .catch((error: unknown) => console.warn("[cloud] following a saved chat to its computer failed", error));
        },
        queueSend: sendThroughAdeCloudQueue,
        wakeForSend: async (pin, sessionId) => {
          const machineKey = cloudConnectionMachineKey(pin.targetId);
          if (!machineKey) return null;
          // The chat says it is waking the computer, as a send to a saved chat does.
          const mark = beginCloudWakeMark(sessionId);
          try {
            const { pin: woken } = await projectPinOnMachine(machineKey, {
              projectId: pin.projectId,
              rootPath: pin.rootPath,
              originUrl: pin.gitOriginUrl ?? null,
            }, { forceWakeCheck: true });
            if (woken?.kind === "remote") rememberCloudConnectionTarget(woken.targetId, machineKey);
            return woken;
          } finally {
            mark();
          }
        },
      }
    : null;
  const wrapped = withSavedChatReads(api, window.ade?.cloud?.savedChats, machineOnline, reach);
  wrappedApis.set(api, wrapped);
  return wrapped;
}

/**
 * The saved-chats machine key when a settle/unsettle for `pin` should go to
 * the account server instead of dialing a remote runtime (a deleted or resting
 * DAEX Cloud computer). Null when the machine is online or not a cloud copy.
 */
export function savedChatsSettleMachineKey(pin: OpenProjectBinding | null | undefined): string | null {
  if (pin?.kind !== "remote") return null;
  const fromSynthetic = savedChatsMachineKey(pin.targetId);
  if (fromSynthetic) return fromSynthetic;
  if (!machineOnline(pin.targetId)) {
    const fromConnection = cloudConnectionMachineKey(pin.targetId);
    if (fromConnection) return fromConnection;
  }
  return null;
}

/**
 * Some of a bulk settle's batches reached the account and a later one failed.
 * The changed ids stay settled (and keep their Undo); the caller reports the
 * ids the server did not change.
 */
export class PartialSavedChatsSettleError extends Error {
  readonly changed: readonly string[];
  readonly failed: readonly string[];

  constructor(changed: readonly string[], failed: readonly string[], cause?: unknown) {
    super("Some saved chats couldn't be settled.");
    this.name = "PartialSavedChatsSettleError";
    this.changed = changed;
    this.failed = failed;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * Settles or unsettles saved DAEX Cloud chats on the account server without
 * waking a computer (ADE-325), then patches the local saved slices immediately
 * so the row moves to/from the Settled shelf without waiting for the next poll.
 */
export async function settleSavedCloudChats(
  machineKey: string,
  chatIds: readonly string[],
  settled: boolean,
  pin?: OpenProjectBinding | null,
): Promise<string[]> {
  const api = window.ade?.cloud?.savedChats?.settle;
  if (!api) {
    throw new Error("Settling saved chats isn't available right now.");
  }
  const ids = [...new Set(chatIds.filter(Boolean))];
  if (ids.length === 0) return [];
  // A chat whose lane moved to a new computer is listed under that computer
  // but read from the old one's copy until the new one saves its own: settle
  // the copy that exists, grouping the ids by its machine key.
  const groups = new Map<string, { machineKey: string; ids: string[] }>();
  for (const id of ids) {
    const readKey = (pin ? savedChatLocation(pin, id, machineOnline)?.readMachineKey : null)?.trim() || machineKey;
    const groupKey = readKey.toLowerCase();
    const group = groups.get(groupKey) ?? { machineKey: readKey, ids: [] };
    group.ids.push(id);
    groups.set(groupKey, group);
  }
  // The server takes at most 200 ids a call; a whole computer's group can be
  // larger (a read keeps up to 5,000 saved rows), so send it in batches.
  const changedIds: string[] = [];
  const failedIds: string[] = [];
  let firstError: unknown = null;
  let settledAt: string | null = null;
  for (const group of groups.values()) {
    for (let start = 0; start < group.ids.length; start += SAVED_CHATS_SETTLE_BATCH) {
      const batch = group.ids.slice(start, start + SAVED_CHATS_SETTLE_BATCH);
      try {
        const result = await api({ machineKey: group.machineKey, chatIds: batch, settled });
        changedIds.push(...result.chatIds);
        settledAt = result.settledAt;
      } catch (error) {
        // A later batch failing leaves the earlier ones changed on the
        // server: keep those rows settled (and in Undo), and report the rest.
        failedIds.push(...batch);
        if (firstError === null) firstError = error;
      }
    }
  }
  const changed = new Set(changedIds);
  if (changed.size > 0) {
    const store = rootAppStoreApi.getState();
    const targetMachineKey = machineKey.toLowerCase();
    for (const [sliceId, entry] of Object.entries(store.crossMachineLanesByMachineId)) {
      const sliceKey = (savedChatsMachineKey(sliceId) ?? cloudConnectionMachineKey(sliceId))?.toLowerCase();
      if (sliceKey !== targetMachineKey) continue;
      let touched = false;
      const nextSessions = entry.sessions.map((session) => {
        if (!changed.has(session.id)) return session;
        touched = true;
        return {
          ...session,
          settledAt,
          ...(settled ? {} : { settleOverride: session.settleOverride === "settled" ? null : session.settleOverride }),
        };
      });
      if (touched) {
        store.mergeCrossMachineLanes({ ...entry, sessions: nextSessions });
      }
    }
  }
  if (failedIds.length > 0) {
    throw new PartialSavedChatsSettleError([...changed], failedIds, firstError);
  }
  return [...changed];
}

/**
 * Whether comment writes for this chat must stay on this device until Send
 * carries them: the chat's cloud computer is resting, uses a synthetic saved
 * copy pin (`cloud-saved:`), or points at an offline DAEX Cloud connection.
 * Holding comments here avoids waking a sleeping cloud computer before Send.
 */
export function shouldHoldThreadCommentOnDevice(
  machineRests: boolean,
  pin: OpenProjectBinding | null | undefined,
): boolean {
  if (machineRests) return true;
  if (isSavedChatsPin(pin)) return true;
  if (!isCloudPin(pin)) return false;
  const slice = rootAppStoreApi.getState().crossMachineLanesByMachineId[pin.targetId];
  return slice != null && !slice.online;
}
