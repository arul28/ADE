/**
 * Saved chats (ADE Cloud): the copy of a chat the server holds, read while the
 * chat's computer is asleep, stopped, out of hours, or deleted. Machines other
 * than ADE Cloud computers never appear here.
 *
 * Reads only. A person's send still goes to the real machine, whose own path
 * wakes it; a saved copy never wakes anything.
 */

import {
  CLOUD_CHAT_MESSAGE_CONTROL_TEXT,
  CLOUD_COMPUTER_MOVING_CODE,
  CLOUD_COMPUTER_SLEEPING_CODE,
  type CloudChatMessageControls,
  type CloudChatMessageSettings,
} from "../../../../account-directory/src/cloud/contract";
import { parseAgentChatTranscript } from "../../shared/chatTranscript";
import { codedError, parseCodedErrorMessage } from "../../shared/codedError";
import type {
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
  AgentChatEventHistorySnapshot,
  AgentChatSession,
  AgentChatSessionSummary,
  AgentChatUpdateSessionArgs,
} from "../../shared/types/chat";
import { SAVED_CHAT_STOPPED_STATUS, SAVED_CHAT_WAITING_STATUS, cloudLaneColorOf, savedChatSettingsSummaryFields, savedChatsMachineKey, type CloudSavedChatPage, type CloudSavedChatRow } from "../../shared/cloudSavedChats";
import { REMOTE_TARGET_NOT_FOUND_MESSAGE } from "../../shared/types/remoteRuntime";
import { isRemoteCallNotSentError, isRemoteMachineAwayError } from "../../shared/runtimeErrors";
import type { LaneSummary } from "../../shared/types/lanes";
import type { OpenProjectBinding } from "../../shared/types/core";
import type { TerminalSessionSummary } from "../../shared/types/sessions";
import type { AgentChatApi } from "../components/chat/agentChatApi";
import { savedCopyHistoryCursor, savedCopyPartOf } from "../components/chat/chatHistoryWindow";
import { personErrorText } from "../lib/format";
import { getModelById, resolveProviderGroupForModel } from "../../shared/modelRegistry";
import { capPermissionsForProviderSwitch, sessionPermissionLevel, SESSION_PERMISSION_FIELDS, type SessionPermissionFields } from "../../shared/permissionLadder";
import { resolveModelDescriptorWithRuntimeCatalog } from "../components/shared/ModelPicker/modelCatalog";

/** Whether a store machine id is a saved chat's computer this window has no connection to. */
export function isSavedChatsMachineId(machineId: string): boolean {
  return savedChatsMachineKey(machineId) != null;
}

/** What a chat on a deleted cloud computer says when something is sent or asked of it. */
export const SAVED_CHAT_COMPUTER_GONE_MESSAGE = "This computer was deleted. Its chats are saved here, but it can't answer anymore.";

/**
 * A send with files, context or thread comments while a move holds the chat's
 * computer: the account's queue takes text only, so they stay in the box. The
 * chat pane says it before the send (`chatAccountQueueRoute`); a send the
 * computer refused for its move says it after (`withSavedChatReads`).
 */
export const CHAT_MOVE_HOLDS_FILES_MESSAGE = "Files and comments can't go while this chat's computer moves. They stay here; send them once the move is done.";

export type SavedChatLocation = {
  /** The machine the chat lives on now: a send goes there. */
  machineKey: string;
  /**
   * The machine whose saved copy is read: `machineKey`, except for a lane that
   * moved to a new computer, whose chats are read from the old computer's copy
   * until the new one saves its own (contract C3).
   */
  readMachineKey: string;
  chatId: string;
  /** Store machine id, to check whether the machine came back. */
  machineId: string;
  /** True when no connection target exists any more: nothing can be sent there. */
  computerGone: boolean;
  row: CloudSavedChatRow;
};

/**
 * Connections whose computer is an ADE Cloud computer that still exists: the
 * saved chats list holds chats under their keys. Filled by the same list read.
 * A connection target is a browser environment id on ADE Web, so this is how a
 * list knows such a connection is a cloud computer the moment its rows dim,
 * before its saved copies are read in.
 */
let cloudConnectionKeys: ReadonlyMap<string, string> = new Map();

/** Each cloud computer's connection target id, with that computer's account key. */
export function replaceCloudConnectionTargets(targets: Iterable<readonly [targetId: string, machineKey: string]>): void {
  const next = new Map(targets);
  // Each saved chats read sends the whole list again: only a change is news,
  // or every list that folds ADE Cloud into one machine renders again for nothing.
  if (next.size === cloudConnectionKeys.size && [...next].every(([targetId, machineKey]) => cloudConnectionKeys.get(targetId) === machineKey)) return;
  cloudConnectionKeys = next;
  for (const listener of cloudConnectionListeners) listener();
}

/**
 * Registers one newly reached cloud computer connection immediately (before the
 * next 30 s saved-chats refresh), so follow-up writes and `wakeOnRefusal` know
 * its pin targets a DAEX Cloud computer right away.
 */
export function rememberCloudConnectionTarget(targetId: string, machineKey: string): void {
  if (!targetId || !machineKey || cloudConnectionKeys.get(targetId) === machineKey) return;
  const next = new Map(cloudConnectionKeys);
  next.set(targetId, machineKey);
  cloudConnectionKeys = next;
  for (const listener of cloudConnectionListeners) listener();
}

const cloudConnectionListeners = new Set<() => void>();

/** Calls the listener after each change of the cloud connections list. */
export function subscribeCloudConnectionTargets(listener: () => void): () => void {
  cloudConnectionListeners.add(listener);
  return () => cloudConnectionListeners.delete(listener);
}

export function isCloudConnectionTarget(machineId: string): boolean {
  return cloudConnectionKeys.has(machineId);
}

/** Whether a pin names a connection to an ADE Cloud computer. */
export function isCloudPin(pin: OpenProjectBinding | null | undefined): pin is Extract<OpenProjectBinding, { kind: "remote" }> {
  return pin?.kind === "remote" && isCloudConnectionTarget(pin.targetId);
}

/** Whether a pin targets a synthetic saved-chats slice (`cloud-saved:<machineKey>`). */
export function isSavedChatsPin(pin: OpenProjectBinding | null | undefined): boolean {
  return pin?.kind === "remote" && isSavedChatsMachineId(pin.targetId);
}

/** Whether a pin targets a DAEX Cloud chat (either a live cloud connection or a saved-chats slice). */
export function isCloudChatPin(pin: OpenProjectBinding | null | undefined): boolean {
  return isSavedChatsPin(pin) || isCloudPin(pin);
}

/**
 * The account key of the cloud computer behind a connection, or null. A
 * connection's own fields may not carry it (ADE Web's target has none, and
 * its host name is the box's OS name), so a wake reads it here.
 */
export function cloudConnectionMachineKey(machineId: string): string | null {
  return cloudConnectionKeys.get(machineId) ?? null;
}

/** `pinKey\0sessionId` → the saved copy, filled by the sidebar's list read. */
const locations = new Map<string, SavedChatLocation>();
const locationKey = (pinKey: string, sessionId: string) => `${pinKey}\0${sessionId}`;

export function replaceSavedChatLocations(next: Array<{ pinKey: string; location: SavedChatLocation }>): void {
  locations.clear();
  for (const { pinKey, location } of next) locations.set(locationKey(pinKey, location.chatId), location);
}

/** The saved copy for this chat on this pin, while its machine isn't connected. */
export function savedChatLocation(
  pin: OpenProjectBinding | null | undefined,
  sessionId: string,
  machineOnline: (machineId: string) => boolean,
): SavedChatLocation | null {
  if (!pin) return null;
  const location = locations.get(locationKey(pin.key, sessionId));
  if (!location) return null;
  return location.computerGone || !machineOnline(location.machineId) ? location : null;
}

/**
 * The saved copy that last answered each chat's history read, by chat id. A
 * saved copy's history cursor still pages it after the computer wakes, and
 * the sidebar's list then leaves that chat out (the live list owns an awake
 * computer), so the list can't be the only place to find it.
 */
const answeredSavedCopies = new Map<string, SavedChatLocation>();
const MAX_ANSWERED_SAVED_COPIES = 200;

function noteSavedCopyAnswered(location: SavedChatLocation): void {
  answeredSavedCopies.delete(location.chatId);
  answeredSavedCopies.set(location.chatId, location);
  if (answeredSavedCopies.size > MAX_ANSWERED_SAVED_COPIES) {
    answeredSavedCopies.delete(answeredSavedCopies.keys().next().value!);
  }
}

/**
 * The saved copy of a chat by its id alone, whatever pin asked. For a read
 * whose pin names a connection this window no longer has ("Remote target was
 * not found"): the chat is the same on any machine that saved it.
 */
export function savedChatLocationForSession(sessionId: string): SavedChatLocation | null {
  for (const location of locations.values()) {
    if (location.chatId === sessionId) return location;
  }
  return null;
}

/** The main process's refusal for a pin whose connection this window no longer has. */
function goneConnection(error: unknown): boolean {
  const message = REMOTE_TARGET_NOT_FOUND_MESSAGE.replace(/\.$/, "");
  return (error instanceof Error ? error.message : String(error)).includes(message);
}

/** Whether the chat's computer was deleted (its chats live on as saved copies). */
export function savedChatComputerGone(pin: OpenProjectBinding | null | undefined, sessionId: string): boolean {
  return savedChatLocation(pin, sessionId, () => false)?.computerGone === true;
}

/** The synthetic row for a chat on a computer not currently connected. */
export function savedChatSession(row: CloudSavedChatRow, computerGone = false): TerminalSessionSummary {
  const activity = row.lastActivityAt ?? new Date(row.updatedAt).toISOString();
  // A deleted computer took its card with it: that turn was stopped.
  const waiting = row.status === SAVED_CHAT_WAITING_STATUS;
  const stopped = row.status === SAVED_CHAT_STOPPED_STATUS || (waiting && computerGone);
  return {
    id: row.chatId,
    laneId: row.laneId ?? "unknown",
    laneName: row.laneName ?? "Saved chats",
    ptyId: null,
    tracked: true,
    pinned: false,
    goal: null,
    toolType: (row.toolType ?? "claude-chat") as TerminalSessionSummary["toolType"],
    title: row.title ?? "Saved chat",
    // Its computer stopped the running turn to sleep, stop or be deleted: the
    // row reads Stopped (the stopped phase), as that turn reads in the chat,
    // not Done.
    status: stopped ? "disposed" : "completed",
    startedAt: activity,
    endedAt: activity,
    exitCode: null,
    transcriptPath: "",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: null,
    lastActivityAt: activity,
    summary: null,
    resumeCommand: null,
    runtimeState: "idle",
    cloudSavedCopy: true,
    ...(row.settledAt ? { settledAt: row.settledAt } : {}),
    // It waits on the person's answer, which wakes its computer: Needs you, as live.
    ...(waiting && !computerGone ? { attentionSource: "provider_structured" as const } : {}),
    // Its computer saved it after a turn that died on an error: Failed, as live.
    ...(row.status === "failed" ? { lastTurnFailedAt: activity } : {}),
    // A chat another chat started nests under it in Work, as it does live.
    ...(row.parentChatId && row.parentChatId !== row.chatId ? { orchestrationParentSessionId: row.parentChatId } : {}),
    ...(row.spawnKind === "subagent" || row.spawnKind === "peer" ? { spawnKind: row.spawnKind } : {}),
  };
}

/** The lane row for a lane only known from saved chats. */
export function savedChatLane(row: CloudSavedChatRow): LaneSummary {
  return {
    id: row.laneId ?? "unknown",
    name: row.laneName ?? "Saved chats",
    laneType: "worktree",
    baseRef: "",
    branchRef: "",
    worktreePath: "",
    isEditProtected: false,
    status: { dirty: false, ahead: 0, behind: 0, remoteBehind: -1, rebaseInProgress: false },
    // The color its computer saved with the chat; null from an older computer.
    color: cloudLaneColorOf(row.laneColor),
    icon: null,
    tags: [],
    createdAt: row.lastActivityAt ?? new Date(row.updatedAt).toISOString(),
  };
}

function eventsFromPage(page: CloudSavedChatPage, sessionId: string): AgentChatEventEnvelope[] {
  // Parts come newest first; a transcript reads oldest first.
  const text = [...page.parts].reverse().map((part) => part.text).join("");
  // Marked as saved rows, so the live rows they were copied from replace them.
  return parseAgentChatTranscript(text)
    .filter((event) => event.sessionId === sessionId)
    .map((event): AgentChatEventEnvelope => ({ ...event, savedCopy: true }));
}

/** The history cursor of the parts before a page; 0 when it reached the first part. */
function olderPartsCursor(page: CloudSavedChatPage): number {
  return page.hasMore && page.nextBefore != null ? savedCopyHistoryCursor(page.nextBefore) : 0;
}

/** A saved chat's newest page, as the live history read answers it. */
export function savedChatSnapshot(page: CloudSavedChatPage, sessionId: string): AgentChatEventHistorySnapshot {
  // No `maxEvents` window: a part can't be paged into, so the whole page shows.
  return {
    sessionId,
    events: eventsFromPage(page, sessionId),
    truncated: page.hasMore,
    sessionFound: true,
    hasOlderHistory: page.hasMore,
    tailStartOffset: olderPartsCursor(page),
  };
}

/** An older page, read before a part cursor (`savedCopyHistoryCursor`), or the newest page for a byte cursor. */
export function savedChatHistoryPage(page: CloudSavedChatPage, sessionId: string): AgentChatEventHistoryPage {
  return {
    sessionId,
    events: eventsFromPage(page, sessionId),
    startOffset: olderPartsCursor(page),
    hasMore: page.hasMore,
    sessionFound: true,
    savedCopy: true,
  };
}

/**
 * The chat as its saved copy knows it, with the settings the computer saved
 * (thinking level, Fast, preset, access mode) and the picks this window made
 * since, so the composer shows the chat's own settings while it rests.
 */
export function savedChatSummary(location: SavedChatLocation): AgentChatSessionSummary {
  const row = location.row;
  const picks = shownChatPicks(location);
  const fields: Partial<AgentChatSessionSummary> = { ...savedChatSettingsSummaryFields(row) };
  if (picks.modelId) fields.modelId = picks.modelId;
  // A null preset pick leaves the preset: the saved one must not show beside the new model.
  if (typeof picks.presetId === "string") fields.presetId = picks.presetId;
  else if (picks.presetId === null) delete fields.presetId;
  if (picks.reasoningEffort !== undefined) fields.reasoningEffort = picks.reasoningEffort;
  if (picks.fastMode !== undefined) fields.fastMode = picks.fastMode;
  if (picks.fastTier !== undefined) fields.fastTier = picks.fastTier;
  Object.assign(fields, controlPicksOf(picks));
  return {
    ...fields,
    sessionId: location.chatId,
    laneId: row.laneId ?? "unknown",
    // A picked model of another agent moves the chat there (the computer
    // switches it before the message), so the chat reads as that agent.
    provider: pickedChatProvider(row, picks) ?? "claude",
    model: picks.modelId ?? row.model ?? "",
    title: row.title,
    status: "idle",
    startedAt: row.lastActivityAt ?? "",
    lastActivityAt: row.lastActivityAt ?? "",
    endedAt: null,
    lastOutputPreview: null,
    summary: null,
    nextWakeAt: null,
  };
}

/** The agent controls a pick carries (`CloudChatMessageControls`): its access fields and the rest the composer sets. */
type ControlField = (typeof CLOUD_CHAT_MESSAGE_CONTROL_TEXT)[number] | "cursorConfigValues";
const CONTROL_FIELDS: readonly ControlField[] = [...CLOUD_CHAT_MESSAGE_CONTROL_TEXT, "cursorConfigValues"];
/** The controls that set a chat's access. Every one is a control the queue carries: this fails to compile otherwise. */
const ACCESS_CONTROL_FIELDS: readonly ControlField[] = SESSION_PERMISSION_FIELDS;

/**
 * The settings a person picked for a resting ADE Cloud chat; each key only
 * when picked: the model, preset, thinking level and Fast, and the agent's
 * controls (its access level among them), which the queue carries as
 * `settings.controls`.
 */
export type QueuedChatPicks = Pick<AgentChatUpdateSessionArgs, "modelId" | "presetId" | "reasoningEffort" | "fastMode" | "fastTier" | ControlField>;

function controlPicksOf(picks: Partial<Pick<AgentChatUpdateSessionArgs, ControlField>>): Pick<QueuedChatPicks, ControlField> {
  const controls: Record<string, unknown> = {};
  for (const key of CONTROL_FIELDS) {
    if (picks[key] !== undefined) controls[key] = picks[key];
  }
  return controls as Pick<QueuedChatPicks, ControlField>;
}

/** The agent a model runs on (`claude`, `codex`, ...), or null for a model this window doesn't know. */
function chatProviderForModel(modelId: string): string | null {
  const descriptor = resolveModelDescriptorWithRuntimeCatalog(modelId) ?? getModelById(modelId);
  return descriptor ? resolveProviderGroupForModel(descriptor) : null;
}

/** The chat's agent once the picks apply: a picked model's own, else the saved row's. Null when neither is known. */
export function pickedChatProvider(row: Pick<CloudSavedChatRow, "provider">, picks: { modelId?: string | null } | null): string | null {
  return (picks?.modelId ? chatProviderForModel(picks.modelId) : null) ?? row.provider ?? null;
}

/**
 * The settings a person picked for a resting ADE Cloud chat, by chat id,
 * until its next send. A queued send carries them to the computer, which
 * applies them before the message (`peekQueuedChatPicks`, then
 * `clearQueuedChatPicks`). A direct send applies them first
 * (`takeQueuedChatPicks`). So a pick never wakes the computer on its own.
 */
const queuedChatPicks = new Map<string, QueuedChatPicks>();

/** This chat's picks since its last send, or null. They stay until a send carries them. */
export function peekQueuedChatPicks(chatId: string): QueuedChatPicks | null {
  return queuedChatPicks.get(chatId) ?? null;
}

/**
 * The picks the composer shows for a resting chat: those earlier queued sends
 * carried that its computer has not saved yet (each shows until the computer
 * saves a newer row, which has them applied), then the picks since. Every
 * queued send carries all of them, so a message runs at the settings the
 * person sees or not at all: one sent after a message whose access level was
 * refused is refused the same way, never sent at the older level.
 */
export function shownChatPicks(location: ChatPicksPlace): QueuedChatPicks {
  return Object.assign({}, ...unsavedSentPicks(location), queuedChatPicks.get(location.chatId));
}

/** A chat by id, with its saved row as far as this window has one. */
type ChatPicksPlace = { chatId: string; row: Pick<CloudSavedChatRow, "provider"> & { settings?: CloudSavedChatRow["settings"]; updatedAt?: number } };

/** The picks earlier queued sends carried that the chat's computer has not saved a newer row for yet, oldest first. */
function unsavedSentPicks(location: ChatPicksPlace): QueuedChatPicks[] {
  const nowMs = Date.now();
  // With no saved row here, every send's picks still count.
  const savedAt = location.row.updatedAt ?? 0;
  return (sentChatPicks.get(location.chatId) ?? [])
    .filter((sent) => savedAt < sent.sentAtMs && nowMs - sent.sentAtMs < SENT_PICKS_MAX_MS)
    .map((sent) => sent.picks);
}

/** A send carried the picks: drop them. */
export function clearQueuedChatPicks(chatId: string): void {
  queuedChatPicks.delete(chatId);
}

/**
 * The picks each queued send carried, by chat id, in the order the sends
 * read them (so the latest pick wins when they overlap), with when the queue
 * took each (`savedChatSummary` shows them). One entry per send: a saved row newer
 * than a send replaces that send's picks, never a later send's.
 */
const sentChatPicks = new Map<string, Array<{ picks: QueuedChatPicks; sentAtMs: number; pickedAtMs: number }>>();
/** A computer that never saved a newer row: its sent picks stop showing after a day. */
const SENT_PICKS_MAX_MS = 24 * 60 * 60 * 1000;
/** The sends kept apart per chat: as many as a chat's queue holds open (`CLOUD_CHAT_MESSAGES_OPEN_PER_CHAT`). */
const SENT_PICKS_MAX_SENDS = 20;

/**
 * The account's queue took a send that carried `sent` (the chat's picks as
 * the send read them, at `pickedAtMs`). Those picks show until the computer saves a newer row,
 * which has them applied; without this the composer goes back to the older
 * saved settings meanwhile. All of `sent` is kept, even a key picked again
 * while the send was out: the computer may apply it, so a later send must
 * know that access pick is unsaved (`queuedSendSettings`). The waiting picks
 * it carried go; one picked while the send was out (another value, or a new
 * key) stays for the next send, and shows over the sent one.
 */
export function noteQueuedChatPicksSent(chatId: string, sent: QueuedChatPicks | null, pickedAtMs: number): void {
  if (!sent || Object.keys(sent).length === 0) return;
  const current = queuedChatPicks.get(chatId);
  if (current) {
    const left: QueuedChatPicks = {};
    for (const [key, value] of Object.entries(current)) {
      if (!Object.is(value, sent[key as keyof QueuedChatPicks])) Object.assign(left, { [key]: value });
    }
    if (Object.keys(left).length > 0) queuedChatPicks.set(chatId, left);
    else queuedChatPicks.delete(chatId);
  }
  const nowMs = Date.now();
  const sends = (sentChatPicks.get(chatId) ?? []).filter((entry) => nowMs - entry.sentAtMs < SENT_PICKS_MAX_MS);
  // Two sends can overlap and answer out of order: each goes where its picks were read.
  const at = sends.findIndex((entry) => entry.pickedAtMs > pickedAtMs);
  sends.splice(at < 0 ? sends.length : at, 0, { picks: { ...sent }, sentAtMs: nowMs, pickedAtMs });
  // Past the cap, the oldest send folds into the next one, so each field keeps its latest choice.
  while (sends.length > SENT_PICKS_MAX_SENDS) {
    const oldest = sends.shift();
    const next = sends[0];
    if (oldest && next) next.picks = { ...oldest.picks, ...next.picks };
  }
  sentChatPicks.set(chatId, sends);
}

/** This chat's picks, once (a direct send applies them); null when none. */
export function takeQueuedChatPicks(chatId: string): QueuedChatPicks | null {
  const picks = peekQueuedChatPicks(chatId);
  clearQueuedChatPicks(chatId);
  return picks;
}

/** A send's settings that the account's queue carries, and nothing a computer must store now. */
const QUEUE_CARRIED_UPDATE_KEYS: ReadonlySet<string> = new Set(["sessionId", "modelId", "presetId", "reasoningEffort", "fastMode", "fastTier", ...CONTROL_FIELDS]);

function updateCarriedByQueue(args: AgentChatUpdateSessionArgs): boolean {
  return Object.entries(args).every(([key, value]) => QUEUE_CARRIED_UPDATE_KEYS.has(key) || value === undefined);
}

/**
 * Whether the picks change the chat's access level. A model switch alone
 * keeps it: the computer moves each agent's own fields to at most the level
 * the chat had (`capPermissionsForProviderSwitch`). So picks that grant that
 * same level keep it, and any computer may send their message, applying the
 * controls or not. Any other answer, or one this window can't work out (an
 * unknown model, a level the ladder can't read), changes it: only a computer
 * that applies the controls may send it (`controlsRequired`).
 */
export function picksChangeAccessLevel(
  row: Pick<CloudSavedChatRow, "provider"> & { settings?: CloudSavedChatRow["settings"] },
  picks: QueuedChatPicks,
): boolean {
  const controls = controlPicksOf(picks);
  if (!ACCESS_CONTROL_FIELDS.some((key) => controls[key] !== undefined)) return false;
  const from = row.provider ?? null;
  const to = picks.modelId ? chatProviderForModel(picks.modelId) : from;
  if (!from || !to) return true;
  const switched: SessionPermissionFields = { ...(savedChatSettingsSummaryFields({ settings: row.settings ?? null }) as SessionPermissionFields), provider: to };
  if (to !== from) capPermissionsForProviderSwitch(switched, from);
  // The same fields as the chat's own (after a switch's cap): nothing changes, whatever the ladder can read.
  const own = switched as Record<string, unknown>;
  if (ACCESS_CONTROL_FIELDS.every((key) => controls[key] === undefined || controls[key] === (own[key] ?? null))) return false;
  const picked: SessionPermissionFields = { ...switched, ...(controls as SessionPermissionFields) };
  const before = readableLevel(switched);
  const after = readableLevel(picked);
  return before === null || after === null || before !== after;
}

/** A chat's access level, or null when the ladder can't read its posture (its answer is the fallback it was given). */
function readableLevel(fields: SessionPermissionFields): ReturnType<typeof sessionPermissionLevel> | null {
  const level = sessionPermissionLevel(fields, "plan");
  return level === sessionPermissionLevel(fields, "full-auto") ? level : null;
}

/**
 * What a queued send to a chat carries: the picks its composer shows
 * (`shownChatPicks`), then `extra` (the box's own, on the composer's send),
 * as the model and the settings (`CloudChatMessageSettings`), with the
 * controls and whether they are required. They are when the picks change
 * the saved access level, and also while an earlier send's pick that changes
 * it is not saved yet: the chat may run at that one by now. `carried` is
 * what the send carries, as picks. `compactFirst` is the
 * message's own choice.
 */
export function queuedSendSettings(
  location: ChatPicksPlace,
  extra: QueuedChatPicks | null,
  compactFirst?: boolean,
): { modelId: string | null; settings: CloudChatMessageSettings | null; carried: QueuedChatPicks } {
  const picks: QueuedChatPicks = { ...shownChatPicks(location), ...extra };
  const { modelId, presetId, reasoningEffort, fastMode, fastTier } = picks;
  const controls = controlPicksOf(picks);
  const hasControls = Object.keys(controls).length > 0;
  const accessUnsaved = unsavedSentPicks(location).some((sent) => picksChangeAccessLevel(location.row, sent));
  const settings: CloudChatMessageSettings = {
    ...(presetId !== undefined ? { presetId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(fastTier !== undefined ? { fastTier } : {}),
    ...(hasControls ? { controls } : {}),
    ...(hasControls && (accessUnsaved || picksChangeAccessLevel(location.row, picks)) ? { controlsRequired: true } : {}),
    ...(typeof compactFirst === "boolean" ? { compactFirst } : {}),
  };
  // The picks this send carries, as picks (`noteQueuedChatPicksSent` keeps them until the computer saves them).
  const carried: QueuedChatPicks = {
    ...(modelId ? { modelId } : {}),
    ...(presetId !== undefined ? { presetId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(fastTier !== undefined ? { fastTier } : {}),
    ...controls,
  };
  return { modelId: modelId ?? null, settings: Object.keys(settings).length > 0 ? settings : null, carried };
}

/** An update that goes to the computer now: the waiting picks of the same keys are older, so they go. */
function dropPicksSetBy(chatId: string, args: AgentChatUpdateSessionArgs): void {
  const picks = queuedChatPicks.get(chatId);
  if (!picks) return;
  const next: QueuedChatPicks = { ...picks };
  for (const key of Object.keys(next) as Array<keyof QueuedChatPicks>) {
    if (args[key] !== undefined) delete next[key];
  }
  if (Object.keys(next).length > 0) queuedChatPicks.set(chatId, next);
  else queuedChatPicks.delete(chatId);
}

/** Adds the picked keys of one update to the chat's picks. */
function notePicks(chatId: string, args: AgentChatUpdateSessionArgs): QueuedChatPicks {
  const next: QueuedChatPicks = { ...queuedChatPicks.get(chatId) };
  const modelId = typeof args.modelId === "string" ? args.modelId.trim() : "";
  if (modelId) next.modelId = modelId;
  if (args.presetId !== undefined) next.presetId = args.presetId;
  if (args.reasoningEffort !== undefined) next.reasoningEffort = args.reasoningEffort;
  if (args.fastMode !== undefined) next.fastMode = args.fastMode;
  if (args.fastTier !== undefined) next.fastTier = args.fastTier;
  Object.assign(next, controlPicksOf(args));
  if (Object.keys(next).length > 0) queuedChatPicks.set(chatId, next);
  return next;
}

/** Picked controls as a chat's fields: a session has no Cursor values rather than null ones. */
function sessionControlsOf(controls: Pick<QueuedChatPicks, ControlField>): Omit<Pick<QueuedChatPicks, ControlField>, "cursorConfigValues"> & { cursorConfigValues?: NonNullable<QueuedChatPicks["cursorConfigValues"]> } {
  const { cursorConfigValues, ...rest } = controls;
  return { ...rest, ...(cursorConfigValues ? { cursorConfigValues } : {}) };
}

/** The chat as its saved copy knows it, with the picks the next send carries (`notePicks` stored them). */
function savedChatSessionAfterPick(location: SavedChatLocation): AgentChatSession {
  const summary = savedChatSummary(location);
  return {
    id: summary.sessionId,
    laneId: summary.laneId,
    provider: summary.provider,
    model: summary.model,
    ...(summary.modelId ? { modelId: summary.modelId } : {}),
    ...(typeof summary.presetId === "string" ? { presetId: summary.presetId } : {}),
    ...(summary.reasoningEffort !== undefined ? { reasoningEffort: summary.reasoningEffort } : {}),
    ...(summary.fastMode !== undefined ? { fastMode: summary.fastMode } : {}),
    ...(summary.fastTier !== undefined ? { fastTier: summary.fastTier } : {}),
    // The picked controls too: a pane that reads the answer shows what the next send carries.
    ...sessionControlsOf(controlPicksOf(summary as Partial<Pick<AgentChatUpdateSessionArgs, ControlField>>)),
    status: "idle",
    createdAt: summary.startedAt,
    lastActivityAt: summary.lastActivityAt,
  };
}

/** The chat shows as unavailable; this says why. */
function logSavedChatReadFailure(error: unknown): null {
  console.warn("[cloud] saved chat read failed", error instanceof Error ? error.message : String(error));
  return null;
}

type SavedChatsBridge = NonNullable<NonNullable<Window["ade"]["cloud"]>["savedChats"]>;

/**
 * Reaches the computer of a saved chat that this window has no connection to
 * (contract C2): the pin to send with, or null to send with the pin as it is.
 * `reached` runs after a send that went through it, so the window can follow
 * the chat to its live machine.
 */
export type SavedChatReach = {
  pinFor: (location: SavedChatLocation) => Promise<OpenProjectBinding | null>;
  reached: (location: SavedChatLocation) => void;
  /**
   * Wakes the ADE Cloud computer behind a pin whose connection refused a call
   * before it was sent, and returns the pin to call with. Null when the pin is
   * not such a computer.
   */
  wakeForSend?: (pin: Extract<OpenProjectBinding, { kind: "remote" }>, sessionId: string) => Promise<OpenProjectBinding | null>;
  /**
   * Sends to a chat whose cloud computer is asleep through the account's
   * queue, which wakes it: the send returns at once (`sent`). `unsupported`
   * (an older server, files with the message): wake, then send, as before.
   */
  queueSend?: (target: SavedChatQueueTarget, args: Parameters<AgentChatApi["send"]>[0]) => Promise<"sent" | "unsupported">;
};

/**
 * Where the account's queue sends a message: the chat on its computer, by
 * machine key. A saved copy's location is one; so is a live chat on an ADE
 * Cloud connection, which the saved list leaves out while it reads live.
 */
export type SavedChatQueueTarget = Pick<SavedChatLocation, "machineKey" | "chatId"> & {
  /**
   * Its saved settings tell whether picked controls change the access level (`picksChangeAccessLevel`), and
   * when it was saved, which earlier sends' picks it has applied (`shownChatPicks`).
   */
  row: Pick<CloudSavedChatRow, "provider" | "model"> & { settings?: CloudSavedChatRow["settings"]; updatedAt?: number };
};

/**
 * How long a send to an ADE Cloud computer waits for its answer before the
 * account's queue takes it. A computer that went to sleep a moment ago still
 * reads connected until its link goes stale (75 s on ADE Web), and the call
 * itself gives up only after 65 s: without this, the send sat on the dead
 * link for a minute and the computer stayed asleep.
 */
export const CLOUD_SEND_ANSWER_WAIT_MS = 10_000;

/**
 * The account key the queue addresses a chat by: the computer its saved copy
 * names (`saved`, the caller's `savedChatLocation` from an earlier read), else
 * the ADE Cloud computer behind its connection (`pin`). Null for a chat on no
 * ADE Cloud computer this window knows.
 */
export function chatQueueMachineKey(pin: OpenProjectBinding | null | undefined, saved: SavedChatLocation | null): string | null {
  if (saved && !saved.computerGone) return saved.machineKey;
  return pin?.kind === "remote" ? cloudConnectionMachineKey(pin.targetId) : null;
}

/** The queue target for a send to a chat on an ADE Cloud connection, or null. */
function cloudConnectionQueueTarget(pin: OpenProjectBinding | null | undefined, sessionId: string): SavedChatQueueTarget | null {
  if (!isCloudPin(pin)) return null;
  const saved = savedChatLocation(pin, sessionId, () => false);
  // A deleted computer's chat takes no send (`send` says so before this).
  if (saved?.computerGone) return null;
  const machineKey = chatQueueMachineKey(pin, saved);
  // With no saved copy here, the server reads the chat's agent and model from its own.
  return machineKey ? { machineKey, chatId: sessionId, row: saved?.row ?? { provider: null, model: null } } : null;
}

/** Files, context or thread comments ride this send: the account's queue takes text only. */
function sendCarriesFiles(args: Parameters<AgentChatApi["send"]>[0]): boolean {
  return (args.attachments?.length ?? 0) > 0 || (args.contextAttachments?.length ?? 0) > 0 || args.includeThreadComments === true;
}

/**
 * ADE Web's refusals before a command leaves: while a connection comes back,
 * and while it has no command list yet (it is dialing). Nothing was sent, so
 * one more call is safe.
 */
const RECONNECTING_REFUSAL = "Reconnecting to this computer. Try again when connected.";
const NOT_LISTED_REFUSAL = "UnsupportedRemoteCommandError";

function refusedBeforeSend(error: unknown): boolean {
  return (error instanceof Error && (error.message === RECONNECTING_REFUSAL || error.name === NOT_LISTED_REFUSAL))
    // The desktop's refusal while its connect to that computer backs off.
    || isRemoteCallNotSentError(error);
}

/**
 * The chat's computer refused the send because a move to a new computer holds
 * it (`computer_moving`), wherever that move was started: the account's queue
 * takes the message, holds it and hands it to the new computer.
 */
function refusedForMove(error: unknown): boolean {
  return parseCodedErrorMessage(error).code === CLOUD_COMPUTER_MOVING_CODE;
}

/**
 * The chat's computer refused the send because it is going to sleep
 * (`computer_sleeping`, from its last save to the sleep): nothing ran there.
 * The account's queue takes the message with the same `clientSendId` and
 * wakes the computer for it.
 */
function refusedForSleep(error: unknown): boolean {
  return parseCodedErrorMessage(error).code === CLOUD_COMPUTER_SLEEPING_CODE;
}

/**
 * A move refusal as the person reads it, for callers that show a send's
 * `error.message` as it is (the chat pane): `message` (the computer's
 * sentence from `personErrorText`, or a line of ADE's own), with its code
 * kept on the error, not in the text, so it still classifies as an expected
 * outcome.
 */
function moveRefusal(message: string): Error {
  return codedError(message, CLOUD_COMPUTER_MOVING_CODE);
}

/**
 * The chat API, with reads answered from the saved copy while the chat's
 * machine isn't connected (or its connection is gone). A send to a computer
 * this window never connected to reaches it by its machine key (`reach`); a
 * send to a computer that no longer exists says so plainly. A chat whose
 * computer was deleted never sends here: the chat pane hands the message to
 * the account's queue, and a new computer continues the chat.
 */
export function withSavedChatReads(
  api: AgentChatApi,
  bridge: SavedChatsBridge | null | undefined,
  machineOnline: (machineId: string) => boolean,
  reach?: SavedChatReach | null,
): AgentChatApi {
  if (!bridge) return api;
  const locate = (sessionId: string, pin?: OpenProjectBinding | null) => savedChatLocation(pin, sessionId, machineOnline);
  /**
   * Short-lived cache of the live pin just returned by `reach.pinFor`, keyed by
   * machine key. A comment/file hand-over (`forSend`) and the `send` that
   * immediately follows it share the freshly woken pin instead of paying a
   * second connect roundtrip.
   */
  const RECENT_REACHED_PIN_TTL_MS = 15_000;
  /** Grace window right after a fresh reach before `machineOnline` has caught up in the store. */
  const RECENT_REACHED_PIN_GRACE_MS = 5_000;
  const recentReachedPins = new Map<string, { pin: OpenProjectBinding; at: number }>();
  const pinCacheKey = (location: SavedChatLocation): string => [
    location.machineKey.trim().toLowerCase(),
    location.row.projectKey?.trim().toLowerCase() ?? "",
    location.row.projectId?.trim() ?? "",
    location.row.projectRoot?.trim() ?? "",
  ].join("\u0000");
  const rememberReachedPin = (location: SavedChatLocation, reachedPin: OpenProjectBinding): void => {
    if (reachedPin.kind === "remote") rememberCloudConnectionTarget(reachedPin.targetId, location.machineKey);
    recentReachedPins.set(pinCacheKey(location), { pin: reachedPin, at: Date.now() });
  };
  const mayWakeAndRetry = (error: unknown, repeatable: boolean): boolean => (
    refusedBeforeSend(error)
    || refusedForSleep(error)
    || (repeatable && isRemoteMachineAwayError(error))
  );
  const reachPinFor = async (
    location: SavedChatLocation,
    options?: { fresh?: boolean },
  ): Promise<OpenProjectBinding | null> => {
    if (!reach) return null;
    const key = pinCacheKey(location);
    if (!options?.fresh) {
      const cached = recentReachedPins.get(key);
      const ageMs = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY;
      if (cached && ageMs < RECENT_REACHED_PIN_TTL_MS) {
        if (cached.pin.kind !== "remote" || machineOnline(cached.pin.targetId) || ageMs < RECENT_REACHED_PIN_GRACE_MS) {
          return cached.pin;
        }
      }
    }
    const reachedPin = await reach.pinFor(location);
    if (reachedPin) rememberReachedPin(location, reachedPin);
    return reachedPin;
  };
  const wakeRetryOnReachedPin = async <T>(
    location: SavedChatLocation,
    sessionId: string,
    reachedPin: OpenProjectBinding,
    run: (pin: OpenProjectBinding) => Promise<T>,
    repeatable: boolean,
  ): Promise<T> => {
    try {
      return await run(reachedPin);
    } catch (error) {
      if (!mayWakeAndRetry(error, repeatable) || !reach) throw error;
      recentReachedPins.delete(pinCacheKey(location));
      const wokenPin = reachedPin.kind === "remote" && reach.wakeForSend
        ? await reach.wakeForSend(reachedPin, sessionId)
        : await reachPinFor(location, { fresh: true });
      if (!wokenPin) throw error;
      rememberReachedPin(location, wokenPin);
      return run(wokenPin);
    }
  };
  /** A read through `live`, answered from the saved copy when its connection is gone. */
  const readOr = async <T>(sessionId: string, live: () => Promise<T>, saved: (location: SavedChatLocation) => Promise<T>): Promise<T> => {
    try {
      return await live();
    } catch (error) {
      const location = goneConnection(error) ? savedChatLocationForSession(sessionId) : null;
      if (!location) throw error;
      return saved(location);
    }
  };
  /**
   * A call to a chat on an ADE Cloud computer that went to sleep before the
   * chat said so: ADE Web refuses it before it leaves (the connection dials
   * again), or the computer itself refuses with `computer_sleeping` before
   * running it. Wake the computer through the account and call once more, so a
   * send wakes it also before the chat shows it asleep.
   * `repeatable`: running the call twice leaves what running it once leaves
   * (settings, a comment by its client id, a file copy). Such a call also goes
   * once more when its answer was lost: the link still looked open to a
   * computer that had just gone to sleep. A message never does.
   */
  const wakeOnRefusal = async <P extends OpenProjectBinding | null | undefined, T>(
    pin: P,
    sessionId: string,
    run: (pin: P) => Promise<T>,
    repeatable = false,
  ): Promise<T> => {
    try {
      return await run(pin);
    } catch (error) {
      if (!mayWakeAndRetry(error, repeatable) || !reach?.wakeForSend || !isCloudPin(pin)) throw error;
      const wokenPin = await reach.wakeForSend(pin, sessionId);
      if (!wokenPin) throw error;
      // The woken computer's pin: the same kind of value the caller passed.
      return run(wokenPin as P);
    }
  };
  /**
   * A send to a chat on an ADE Cloud connection. Its computer may have gone to
   * sleep a moment ago with the link still reading connected. A send with no
   * answer after `CLOUD_SEND_ANSWER_WAIT_MS`, refused before it left, or whose
   * answer was lost goes to the account's queue, which wakes the computer.
   * The queue sends the same id (`clientSendId`) and the computer answers a
   * repeated id without sending again, so a direct copy that did arrive never
   * runs twice; the direct call then ends on its own. What the queue can't
   * take (`unsupported`: an older server or image, files) goes as before.
   * A send the computer refused because a move holds it (`refusedForMove`)
   * or it is going to sleep (`refusedForSleep`) goes to the queue too; what the queue can't take stays with the person,
   * with the computer's sentence.
   */
  const sendToCloudComputer = async (
    target: SavedChatQueueTarget,
    queueSend: NonNullable<SavedChatReach["queueSend"]>,
    args: Parameters<AgentChatApi["send"]>[0],
    pin: Parameters<AgentChatApi["send"]>[1],
  ): Promise<Awaited<ReturnType<AgentChatApi["send"]>>> => {
    type Outcome = { ok: true; value: Awaited<ReturnType<AgentChatApi["send"]>> } | { ok: false; error: unknown };
    const direct: Promise<Outcome> = api.send(args, pin).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([
      direct,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLOUD_SEND_ANSWER_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (first?.ok) return first.value;
    // Refused for a reason of its own (a turn already running, a bad argument): the queue changes nothing.
    if (first && !refusedBeforeSend(first.error) && !isRemoteMachineAwayError(first.error) && !refusedForMove(first.error) && !refusedForSleep(first.error)) throw first.error;
    let queued: "sent" | "unsupported";
    try {
      queued = await queueSend(target, args);
    } catch (queueError) {
      // The queue refused it (hours, a block) or could not be asked. A direct
      // call still out may yet be answered, and then its answer stands.
      const late = first ?? await direct;
      if (late.ok) return late.value;
      throw queueError;
    }
    if (queued === "sent") return;
    // No queue for this chat: wait for the direct call, as before. Only a
    // call refused before it left wakes the computer and goes again.
    const settled = first ?? await direct;
    if (settled.ok) return settled.value;
    // Nothing was sent: the computer's own sentence, without its code. Files
    // and comments read the line the pane shows for them during a move.
    if (refusedForMove(settled.error)) {
      throw moveRefusal(sendCarriesFiles(args) ? CHAT_MOVE_HOLDS_FILES_MESSAGE : personErrorText(settled.error));
    }
    // Refused before leaving, or explicitly refused while going to sleep
    // (`refusedForSleep`) when the queue can't take this send (thread comments,
    // files, an older server): wake the computer and retry once; if wake fails
    // or is unavailable, `withMoveSentence` still turns `refusedForSleep` into
    // the coded sleeping sentence.
    let refused = true;
    return wakeOnRefusal(pin, args.sessionId, (callPin) => {
      if (!refused) return api.send(args, callPin);
      refused = false;
      return Promise.reject(settled.error);
    });
  };
  /**
   * A send whose computer a move holds, on any path (no queue here, a computer
   * reached by its key): it fails with the computer's sentence, never its code.
   */
  const withMoveSentence = async <T>(send: () => Promise<T>): Promise<T> => {
    try {
      return await send();
    } catch (error) {
      if (refusedForSleep(error)) throw codedError(personErrorText(error), CLOUD_COMPUTER_SLEEPING_CODE);
      throw refusedForMove(error) ? moveRefusal(personErrorText(error)) : error;
    }
  };
  /**
   * Applies, before a direct send's message, the picks a queued send would
   * have carried (`queuedSendSettings`): those earlier queued sends carried
   * that the chat's saved row does not have yet, then the ones it takes
   * (`takeQueuedChatPicks`). A failed apply keeps the taken ones for the next
   * send (a newer pick of the same key wins). It stops the message on the
   * queue's own rule: when the picks change the chat's access level
   * (`picksChangeAccessLevel`), or an earlier send's pick that changes it is not saved
   * yet. A message must never run at a level other than the one the person
   * picked. Anything else goes on the chat's current settings. With no saved
   * row known, earlier sends' picks are left out (a live chat has them) and
   * any access pick counts as a change.
   */
  const applyDirectSendPicks = async (
    chatId: string,
    location: ChatPicksPlace | null,
    apply: (picks: QueuedChatPicks) => Promise<unknown>,
  ): Promise<void> => {
    const taken = takeQueuedChatPicks(chatId);
    const unsaved = location ? unsavedSentPicks(location) : [];
    if (!taken && unsaved.length === 0) return;
    const picks: QueuedChatPicks = Object.assign({}, ...unsaved, taken);
    try {
      await apply(picks);
    } catch (error) {
      if (taken) queuedChatPicks.set(chatId, { ...taken, ...queuedChatPicks.get(chatId) });
      console.warn("[cloud] the picked chat settings were not applied", error instanceof Error ? error.message : String(error));
      const accessUnsaved = unsaved.some((sent) => picksChangeAccessLevel(location?.row ?? { provider: null }, sent));
      if (accessUnsaved || picksChangeAccessLevel(location?.row ?? { provider: null }, picks)) throw error;
    }
  };
  const savedReads: Pick<AgentChatApi, "getEventHistory" | "getEventHistoryPage" | "openBundle" | "getSummary" | "send" | "steer" | "respondToInput" | "updateSession" | "delete"> = {
    openBundle: async (args, pin) => {
      // Never dial or wake a resting/sleeping DAEX Cloud computer for a read.
      if (locate(args.sessionId, pin)) return null;
      if (typeof api.openBundle !== "function") return null;
      return api.openBundle(args, pin);
    },
    getEventHistory: async (args, pin) => {
      const saved = async (location: SavedChatLocation) => {
        const page = await bridge.read({ machineKey: location.readMachineKey, chatId: location.chatId }).catch(logSavedChatReadFailure);
        if (!page) return { sessionId: args.sessionId, events: [], truncated: false, sessionFound: true, hasOlderHistory: false, unavailable: true } satisfies AgentChatEventHistorySnapshot;
        noteSavedCopyAnswered(location);
        return savedChatSnapshot(page, args.sessionId);
      };
      const location = locate(args.sessionId, pin);
      return location ? saved(location) : readOr(args.sessionId, () => api.getEventHistory(args, pin), saved);
    },
    getEventHistoryPage: async (args, pin) => {
      // A part cursor came from the saved copy. It pages the saved copy also
      // once the computer is awake again: the computer's transcript has no
      // such position, and reading it there ended the chat's older history.
      // A byte cursor came from the computer; while the computer rests, the
      // saved copy answers from its newest part instead.
      const part = savedCopyPartOf(args.beforeOffset);
      const unavailable = { sessionId: args.sessionId, events: [], startOffset: args.beforeOffset, hasMore: false, sessionFound: true, unavailable: true } satisfies AgentChatEventHistoryPage;
      const saved = async (location: SavedChatLocation) => {
        const page = await bridge.read({ machineKey: location.readMachineKey, chatId: location.chatId, ...(part != null ? { before: part } : {}) }).catch(logSavedChatReadFailure);
        if (!page) return unavailable;
        noteSavedCopyAnswered(location);
        return savedChatHistoryPage(page, args.sessionId);
      };
      if (part != null) {
        const location = savedChatLocation(pin, args.sessionId, () => false)
          ?? savedChatLocationForSession(args.sessionId)
          ?? answeredSavedCopies.get(args.sessionId)
          ?? null;
        if (location) return saved(location);
        console.warn("[cloud] no saved copy to page this chat's older history from", { chatId: args.sessionId });
        return unavailable;
      }
      const location = locate(args.sessionId, pin);
      return location ? saved(location) : readOr(args.sessionId, () => api.getEventHistoryPage(args, pin), saved);
    },
    getSummary: async (args, pin) => {
      const location = locate(args.sessionId, pin);
      return location
        ? savedChatSummary(location)
        : readOr(args.sessionId, () => api.getSummary(args, pin), async (gone) => savedChatSummary(gone));
    },
    send: (args, pin) => withMoveSentence(async () => {
      const location = locate(args.sessionId, pin);
      if (location?.computerGone) throw new Error(SAVED_CHAT_COMPUTER_GONE_MESSAGE);
      // A computer this window never connected to (another desktop made it):
      // reach it by its machine key, which wakes it, then send there.
      // So is an ADE Cloud computer this window has a connection to that went
      // to sleep: a plain send through the connection only dials, which an
      // asleep computer does not answer.
      if (!location || !reach || !(isSavedChatsMachineId(location.machineId) || isCloudConnectionTarget(location.machineId))) {
        // Picks made while the chat rested reach it before this send.
        await applyDirectSendPicks(args.sessionId, location, (picks) => wakeOnRefusal(pin, args.sessionId, (callPin) => api.updateSession({ sessionId: args.sessionId, ...picks }, callPin), true));
        const target = args.clientSendId && reach?.queueSend ? cloudConnectionQueueTarget(pin, args.sessionId) : null;
        if (!target || !reach?.queueSend) return wakeOnRefusal(pin, args.sessionId, (callPin) => api.send(args, callPin));
        return sendToCloudComputer(target, reach.queueSend, args, pin);
      }
      // The account's queue keeps the message and wakes the computer; the
      // send never waits for the computer to come up.
      if (reach.queueSend && await reach.queueSend(location, args) === "sent") return;
      // A direct send (thread comments, files, an older server): the picks the
      // queue would have carried reach the chat first. Reuse a pin just woken
      // for this send's hand-over, and retry once if the computer refused
      // before sending or while transitioning to sleep.
      const reachedPin = await reachPinFor(location);
      const sendPin = reachedPin ?? pin;
      await applyDirectSendPicks(location.chatId, location, (picks) => (
        reachedPin
          ? wakeRetryOnReachedPin(location, args.sessionId, reachedPin, (callPin) => api.updateSession({ sessionId: args.sessionId, ...picks }, callPin), true)
          : api.updateSession({ sessionId: args.sessionId, ...picks }, sendPin)
      ));
      if (!reachedPin) return api.send(args, pin);
      const result = await wakeRetryOnReachedPin(location, args.sessionId, reachedPin, (callPin) => api.send(args, callPin), false);
      reach.reached(location);
      return result;
    }),
    // The chat's settings go with a send (the model, the mode): the first call
    // of a send that a sleeping computer refuses. A saved chat on a computer
    // this window never connected to has no connection to refuse it: its
    // computer is reached by its machine key first, as a send does.
    updateSession: async (args, pin) => {
      const location = locate(args.sessionId, pin);
      if (location?.computerGone) throw new Error(SAVED_CHAT_COMPUTER_GONE_MESSAGE);
      // Settings that go with a send to a resting ADE Cloud chat (the model,
      // the effort, Fast, a preset, the agent's controls and access level):
      // the next send from this window carries them, so this call never wakes
      // the computer and the send never waits for it. Until then they live in
      // this window only; another device shows and sends at the saved
      // settings. Other changes still reach the computer.
      if (location && reach?.queueSend && updateCarriedByQueue(args)
        && (isSavedChatsMachineId(location.machineId) || isCloudConnectionTarget(location.machineId))) {
        notePicks(location.chatId, args);
        return savedChatSessionAfterPick(location);
      }
      // This change reaches the computer now: older waiting picks of the same keys must not follow it.
      dropPicksSetBy(args.sessionId, args);
      if (location && reach && isSavedChatsMachineId(location.machineId)) {
        const reachedPin = await reach.pinFor(location);
        if (reachedPin) return api.updateSession(args, reachedPin);
      }
      return wakeOnRefusal(pin, args.sessionId, (callPin) => api.updateSession(args, callPin), true);
    },
    // A message typed while a turn reads running. It names the turn it may
    // join, so after the wake it goes in once or is refused, never twice.
    steer: async (args, pin) => wakeOnRefusal(pin, args.sessionId, (callPin) => api.steer(args, callPin)),
    // An answer to a card in a saved copy wakes the chat's computer, which
    // kept the card. It goes once: a second answer finds no card.
    respondToInput: async (args, pin) => forSend(args.sessionId, pin, (callPin) => api.respondToInput(args, callPin), false),
    delete: async (args, pin) => {
      const location = locate(args.sessionId, pin);
      if (location?.computerGone) {
        await bridge.delete({ machineKey: location.readMachineKey, chatId: location.chatId });
        return null;
      }
      return api.delete(args, pin);
    },
  };
  /**
   * A write that goes with a send (`ChatSendReach`): to a resting ADE Cloud
   * chat's computer by its machine key, as `send` goes there, else with the
   * pin as it is, a computer that refused it or lost its answer woken first.
   */
  const forSend = async <P extends OpenProjectBinding | null | undefined, T>(
    sessionId: string,
    pin: P,
    run: (pin: P | OpenProjectBinding) => Promise<T>,
    repeatable = true,
  ): Promise<T> => {
    const location = locate(sessionId, pin);
    if (location?.computerGone) throw new Error(SAVED_CHAT_COMPUTER_GONE_MESSAGE);
    if (location && reach && (isSavedChatsMachineId(location.machineId) || isCloudConnectionTarget(location.machineId))) {
      const reachedPin = await reachPinFor(location);
      if (reachedPin) return wakeRetryOnReachedPin(location, sessionId, reachedPin, run, repeatable);
    }
    return wakeOnRefusal(pin, sessionId, run, repeatable);
  };
  // Not `{ ...api, ...savedReads }`: the web client's chat API is a Proxy with
  // no own keys (`webclient/adapter/federated.ts`), so a spread copied nothing
  // and every other method, `onEvent` first, was undefined there. The chat
  // pane crashed on mount in the web client (ADE-WEB-7). The target is an
  // empty object, not `api`: the desktop's API is frozen by the context
  // bridge, and a Proxy may not answer a frozen target's property with
  // another value.
  const wrappedApi = new Proxy({} as AgentChatApi, {
    get: (_target, property) =>
      (Object.hasOwn(savedReads, property)
        ? savedReads[property as keyof typeof savedReads]
        : Reflect.get(api, property)),
    has: (_target, property) => Object.hasOwn(savedReads, property) || Reflect.has(api, property),
  });
  sendReaches.set(wrappedApi, forSend);
  return wrappedApi;
}

/**
 * Runs a write that goes with a send on the machine the send goes to. For a
 * chat whose ADE Cloud computer rests, that is its computer reached by its
 * machine key (the send wakes it anyway); for any other chat, the pin as it
 * is. What this device kept while the computer rested goes there this way
 * right before the message (`prepareDeviceHeldForSend`): each file copied
 * (`stageHeldAttachments`), each comment and comment change handed over
 * (`handOverHeldThreadComments`). `run` can run twice, so it must be
 * repeatable (`wakeOnRefusal`).
 */
export type ChatSendReach = <T>(
  sessionId: string,
  pin: OpenProjectBinding,
  run: (pin: OpenProjectBinding) => Promise<T>,
) => Promise<T>;

const sendReaches = new WeakMap<object, ChatSendReach>();

/** The send reach of a pane's chat API (`withSavedChatReads`), or null for an API without one. */
export function chatSendReach(api: AgentChatApi | null | undefined): ChatSendReach | null {
  return api ? sendReaches.get(api) ?? null : null;
}
