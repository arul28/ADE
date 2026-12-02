/**
 * Which tools a session (an agent chat or a CLI session) is using: the one
 * record every surface draws its "tool in use" marks from (the Work row, the
 * chat header, the CLI header, other machines' rows, the web client and the
 * phone).
 *
 * The brain that runs the session keeps it (`sessionToolUseRecord.ts`) and
 * projects it onto the session's summary (`TerminalSessionSummary.toolUse`,
 * `AgentChatSessionSummary.toolUse`). Nothing else decides it.
 *
 * A mark is live while the session holds the tool (a device lease, the screen's
 * input lease, the cloud iPhone) or, with no hold, while the turn that used it
 * runs. There is no timer: the rule is applied when a summary is built, and a
 * client applies the same rule again to a row it already has, so a turn that
 * ends darkens the marks of that turn with the row's own state.
 */

export const SESSION_TOOL_USE_TOOLS = [
  "ios-simulator",
  "android-emulator",
  "desktop",
  "app-control",
  "browser",
  "cloud-iphone",
  "machine",
] as const;

export type SessionToolUseTool = (typeof SESSION_TOOL_USE_TOOLS)[number];

/** The screen a `desktop` use drove: the host's kind of desktop. */
export type SessionToolUseDesktopKind = "mac" | "windows" | "linux";

export type SessionToolUse = {
  tool: SessionToolUseTool;
  /**
   * Another machine the tool ran on (`--machine`): its key, name and the
   * account directory's platform. Absent for a tool on the session's own
   * machine. A `machine` use always names one.
   */
  machineKey?: string | null;
  machineName?: string | null;
  machinePlatform?: string | null;
  /** `desktop` only: which desktop it was. */
  desktopKind?: SessionToolUseDesktopKind | null;
  /** The device a held lease is on, as people name it ("iPhone 17 Pro"); absent when not known. */
  target?: string | null;
  /** First use in this record (ISO). */
  since: string;
  /** Latest use (ISO). */
  lastUsedAt: string;
  /** The session holds the tool right now (a lease), so the mark stays past the turn. */
  held: boolean;
};

/** One entry per tool and machine: a second use of the same tool there only moves `lastUsedAt`. */
export function sessionToolUseKey(use: Pick<SessionToolUse, "tool" | "machineKey">): string {
  return `${use.tool}\u0000${use.machineKey ?? ""}`;
}

/** What the liveness rule reads of the session: its row's turn state. */
export type SessionToolUseTurn = {
  /**
   * `TerminalSessionSummary.runtimeState`: "running" while a turn runs, and
   * "waiting-input" while it waits on the person mid-turn (an approval).
   */
  runtimeState?: string | null;
  /** When the running turn began; null when unknown. */
  currentTurnStartedAt?: string | null;
};

/**
 * A chat summary's turn, as its Work row states it: an active chat runs, and
 * a turn the brain accepted but has not started yet runs from its acceptance.
 */
export function chatToolUseTurn(chat: {
  status: string;
  currentTurnStartedAt?: string | null;
  turnAcceptedAt?: string | null;
}): SessionToolUseTurn {
  if (chat.status === "active") return { runtimeState: "running", currentTurnStartedAt: chat.currentTurnStartedAt ?? null };
  if (chat.status === "idle" && chat.turnAcceptedAt) return { runtimeState: "running", currentTurnStartedAt: chat.turnAcceptedAt };
  return { runtimeState: "idle", currentTurnStartedAt: null };
}

/**
 * Live: held, or used in the turn that runs now. A turn whose start is not
 * known counts every use while it runs.
 */
export function isSessionToolUseLive(use: SessionToolUse, turn: SessionToolUseTurn): boolean {
  if (use.held) return true;
  if (turn.runtimeState !== "running" && turn.runtimeState !== "waiting-input") return false;
  const turnStart = Date.parse(turn.currentTurnStartedAt ?? "");
  if (!Number.isFinite(turnStart)) return true;
  return Date.parse(use.lastUsedAt) >= turnStart;
}

const TOOL_ORDER = new Map<SessionToolUseTool, number>(SESSION_TOOL_USE_TOOLS.map((tool, index) => [tool, index]));

/**
 * The live uses, in one fixed order (tool, then machine), so a mark never
 * moves when another one comes or goes. Returns the same empty array when
 * there are none, and the input array itself when every use is live and
 * already ordered (no new identity for an unchanged row).
 */
export function liveSessionToolUse(
  uses: readonly SessionToolUse[] | null | undefined,
  turn: SessionToolUseTurn,
): readonly SessionToolUse[] {
  if (!uses?.length) return NO_TOOL_USE;
  const live = uses.filter((use) => isSessionToolUseLive(use, turn));
  if (!live.length) return NO_TOOL_USE;
  live.sort(compareSessionToolUse);
  if (live.length === uses.length && live.every((use, index) => use === uses[index])) return uses;
  return live;
}

const NO_TOOL_USE: readonly SessionToolUse[] = Object.freeze([]) as readonly SessionToolUse[];

export function compareSessionToolUse(a: SessionToolUse, b: SessionToolUse): number {
  const byTool = (TOOL_ORDER.get(a.tool) ?? 99) - (TOOL_ORDER.get(b.tool) ?? 99);
  if (byTool) return byTool;
  return (a.machineName ?? a.machineKey ?? "").localeCompare(b.machineName ?? b.machineKey ?? "");
}
