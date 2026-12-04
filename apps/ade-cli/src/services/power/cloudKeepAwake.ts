/**
 * Keeps a cloud machine awake exactly while ADE is doing something on it, and
 * puts it to sleep three minutes after that stops. At that idle moment it
 * first moves to its channel's newer image when it is behind (the server's
 * `updates.ts`), and each brain start reports in, which settles an update.
 *
 * The one busy list lives here (`decideCloudBusy`). Unknown is busy.
 *
 * the provider sleeps a machine with auto-sleep once nothing has moved through any
 * of its URLs for the idle timeout, 5 minutes at its shortest. It counts only that
 * traffic, so a brain working through its outbound relay connection looks idle to it.
 * While this brain has work (a chat turn, a running command, an agent CLI working,
 * setup, a scheduled wake-up due soon), it requests its own wake URL once a minute:
 * a public port ADE made for the machine, which counts as traffic. Measured on a
 * real box (2026-11-05): pings kept it awake past the timer, and it slept 312 s
 * after they stopped with a 300 s timeout. Sleep comes sooner, at three minutes
 * idle: this brain asks ADE's server to sleep it (`/cloud/instances/:id/idle`).
 *
 * The backstop sleeping is the provider's, so it happens even when every ADE window
 * on the account is closed and this brain can't reach the server. ADE writes the URL to `$ADE_HOME/cloud/wake.json`
 * when it makes the machine (with the machine's id: a copy of the disk on
 * another machine must not keep this one awake), and turns auto-sleep on only once this brain has
 * written `keep-awake.json`, so an older brain that never pings is never put
 * to sleep under its work.
 */

import fs from "node:fs";
import path from "node:path";
import { isAdeCloudComputer, isAdeCloudMac } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";
import { adeActionAccess, isBackgroundAdeWrite } from "../../../../desktop/src/shared/adeActionAccess";
import { CLOUD_MAC_WAKE_LEAD_MS, CLOUD_WAKE_LEAD_MS } from "../../../../account-directory/src/cloud/contract";
import { cloudFreezeRefusal, freezeCloudComputerForIdleSleep, liftCloudIdleSleepFreeze } from "./cloudDeleteFreeze";

/** One ping a minute: a 5-minute timeout (the provider's shortest) survives four missed pings. */
export const CLOUD_KEEP_AWAKE_INTERVAL_MS = 60_000;
/**
 * A timer (a scheduled wake-up, an automation) this close keeps the machine
 * awake. A later one is sent to ADE's account server, which wakes the machine
 * two minutes before it; while that can't be sent, the machine stays awake for
 * any timer within the hour instead.
 */
export const CLOUD_KEEP_AWAKE_SCHEDULE_WINDOW_MS = 5 * 60_000;
/**
 * The same window on a DAEX Cloud Mac, whose timed wake starts a new Mac
 * session `CLOUD_MAC_WAKE_LEAD_MS` before the timer. Two minutes more, so a
 * Mac never stops just before a timer only to start again for it.
 */
export const CLOUD_MAC_KEEP_AWAKE_SCHEDULE_WINDOW_MS = CLOUD_MAC_WAKE_LEAD_MS + 2 * 60_000;
export const CLOUD_KEEP_AWAKE_UNSENT_SCHEDULE_WINDOW_MS = 60 * 60_000;
/**
 * A timer this far past due is stuck (a send that keeps retrying, a wait on
 * a chat that moved away), not about to fire: it holds the machine awake no
 * more, or one such timer would keep a paid computer running for good.
 */
export const CLOUD_OVERDUE_TIMER_IGNORE_MS = 10 * 60_000;
const PING_TIMEOUT_MS = 10_000;

/**
 * The busy reason while a live cloud iPhone this brain drives runs: a
 * person's taps go to the phone, so the brain sees no use of its own. The
 * account server counts it as a person's use, not the agent's work.
 */
export const CLOUD_PHONE_BUSY_REASON = "cloud_phone";

/** Idle this long and the brain asks the server to sleep it; matches the chat process timer `SESSION_INACTIVITY_TIMEOUT_MS`. */
export const CLOUD_IDLE_SLEEP_AFTER_MS = 3 * 60_000;
/**
 * Typing keeps an awake machine awake only this long after its last real work
 * (a send, a turn, a command). A client that keeps sending typing pings (a
 * stuck key, a bug) can't hold a machine awake past it.
 */
export const CLOUD_TYPING_KEEPS_AWAKE_MS = 20 * 60_000;
/** A command or turn this silent, with nothing typed, counts as idle. */
export const CLOUD_UNTOUCHED_IDLE_MS = 60 * 60_000;
/**
 * The early disk grow (it restarts the computer) waits this long after
 * someone last used the computer, and for as long as a chat waits on them.
 */
export const CLOUD_EARLY_GROW_QUIET_MS = 5 * 60_000;
/** A gap this many intervals long between checks means the machine was asleep. */
const SLEEP_GAP_INTERVALS = 2.5;
/** The longest wait between boot report tries after failures. */
const BOOT_REPORT_RETRY_MAX_MS = 30 * 60_000;

/**
 * The idle sleep's freeze (`cloudDeleteFreeze.ts`), counted in time awake
 * from the ask on a Linux computer, which the server sleeps within seconds of
 * its yes. Still awake then: the brain asks the server (`readSleepState`) and
 * lifts only when it reads the computer running with no sleep under way.
 */
export const CLOUD_IDLE_SLEEP_FREEZE_LIMIT_MS = 90_000;
/**
 * The same on a DAEX Cloud Mac, whose idle "sleep" is a stop: NoMac ends the
 * session (saving its drive) and the brain answers, frozen, until then.
 */
export const CLOUD_MAC_IDLE_STOP_FREEZE_LIMIT_MS = 5 * 60_000;
/**
 * While frozen, a look every few seconds. Two signs say the brain was not
 * running between two looks, and either one makes the server say whether the
 * computer slept (`readSleepState`):
 * - a late look: the monotonic clock moved more than {@link FREEZE_WATCH_MS}
 *   plus {@link FREEZE_WAKE_DRIFT_MS} since the last one. The DAEX Cloud Linux
 *   provider pauses the VM with its clocks still counting: measured live
 *   (2026-11-29, a dev computer), a 34 s sleep read wallStep 33.964 s and
 *   monoStep 33.964 s, and a 92 s sleep wallStep 91.628 s and monoStep
 *   91.628 s. So the wall clock never runs ahead of the monotonic one at a
 *   real wake there; the late look is what shows it. A long stall of the
 *   event loop is late too, and costs one server read, never a lift into a stop.
 * - a drift: the wall clock ran ahead of the monotonic one by more than
 *   {@link FREEZE_WAKE_DRIFT_MS}, as a sleep that stops the monotonic clock
 *   or a step of the wall clock (a time correction) does.
 */
const FREEZE_WATCH_MS = 2_000;
const FREEZE_WAKE_DRIFT_MS = 2_000;
/** After the server's yes, a drift is asked about only after this long awake, or {@link FREEZE_DRIFT_SETTLE_WALL_MS} by the wall clock. */
const FREEZE_DRIFT_SETTLE_AWAKE_MS = 10_000;
const FREEZE_DRIFT_SETTLE_WALL_MS = 2 * 60_000;
/**
 * With the ask still open, a drift (or a late look) on a Linux computer is
 * asked about only after this long awake since the ask, or
 * {@link FREEZE_DRIFT_SETTLE_WALL_MS} by the wall clock since it. The server
 * can sleep the computer before its yes arrives: the answer is lost, and the
 * dead connection holds the ask open until its timeout (minutes after the
 * wake, with the relay link closed). The server takes seconds to sleep it, so
 * an ask open this long awake is one the sleep already cut off.
 */
const FREEZE_OPEN_ASK_SETTLE_AWAKE_MS = 30_000;
/** Past the limit, the server is asked again this often while it says the sleep is under way. */
const FREEZE_RECHECK_MS = 30_000;
/** The freeze's wall-clock end, past its limit: a backstop the watch never needs. */
const FREEZE_BACKSTOP_SLACK_MS = 60_000;
/** The longest the ask may stay open (the account client's lifecycle timeout): the backstop waits for its answer. */
const FREEZE_ASK_TIMEOUT_MS = 3 * 60_000;
/** The monotonic clock, in milliseconds. It moves while a DAEX Cloud Linux computer sleeps (see {@link FREEZE_WATCH_MS}). */
const monotonicNow = (): number => performance.now();
/**
 * A DAEX Cloud Mac's idle stop ends its session, and with it a chat's live
 * approval or question card. While a chat waits on the person, a Mac stays up
 * this long for their answer, then stops as usual so an abandoned card never
 * keeps it running overnight. A Linux computer's sleep keeps the card in
 * memory, so it needs no such hold.
 */
export const CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS = 15 * 60_000;
/** A busy Mac's use report goes this often (the server runs a command at most every 10 minutes; NoMac waits an hour). */
export const CLOUD_MAC_BUSY_REPORT_MS = 5 * 60_000;

/** What the busy list reads, per runtime on this brain. */
export type CloudBusyTerminal = {
  /** A tracked agent CLI session, or a terminal (a shell, or a command run in one). */
  kind: "agent_cli" | "shell";
  state: "running" | "idle" | "waiting-input" | string;
  /** The shell itself is in the foreground, so it sits at its prompt. Null when ADE can't tell. */
  atPrompt: boolean | null;
  /** The foreground process's name, or null. */
  foreground: string | null;
  /** The foreground process's command line, or null (an older brain, or `/proc` hides it). */
  foregroundArgs?: readonly string[] | null;
  lastOutputAt: number;
  lastInputAt: number;
};

export type CloudBusyChat = {
  /** The turn is stopped on a person's approval or question. */
  waitingOnPerson: boolean;
  /** An automation's chat (a scheduled, webhook or rule run): full-price work under Pricing v3. Older runtimes leave it out. */
  automation?: boolean;
  /** Last event, send or answer in the chat. */
  lastActivityAt: number;
};

export type CloudBusyFacts = {
  chats: CloudBusyChat[];
  terminals: CloudBusyTerminal[];
  setupRunning: boolean;
  /**
   * New-lane launches still setting up (fetch, checkout, environment). They
   * run git and setup commands outside any terminal or chat turn.
   */
  laneSetups?: number;
  /** A move, copy, resize or first clone in progress (`holdCloudBusy`). */
  holds: string[];
  /**
   * Live terminals a chat watches (`daex terminal watch`): the chat waits on
   * their output, at a prompt or quiet as they may be. The watch ends on its
   * own (2 hours by default, 24 at most), so this never holds a computer
   * awake past it.
   */
  watchedTerminals?: number;
};

/**
 * Personal-chat actions that change nothing (reads, a terminal's size) or are
 * the chat's own agent reporting its row: every other action is a write the
 * idle sleep's freeze refuses (`isPersonalChatWrite`), as the chat domain's are.
 */
const PERSONAL_CHAT_PASS: ReadonlySet<string> = new Set([
  "list", "getSummary", "read", "pendingInputs", "models", "modelCatalog", "slashCommands",
  "getEventHistory", "getEventHistoryPage", "getImageDataUrl", "streamEvents", "terminalResize",
  "setSessionActivity", "setSessionStatusNote", "requestSessionAttention", "clearAsk",
]);

/** A personal-chat action that changes something (a delete, a rename, an archive, an interrupt, a turn): behind the freeze's door. */
export function isPersonalChatWrite(action: string | null | undefined): boolean {
  return Boolean(action) && !PERSONAL_CHAT_PASS.has(action!);
}

/** Of those, a person's actions that start, steer or answer a turn, or run its terminal: use. */
const PERSONAL_CHAT_WORK: ReadonlySet<string> = new Set([
  "create", "send", "steer", "editSteer", "moveSteer", "dispatchSteer", "respondToInput", "approve",
  "rerunLastTurn", "recoverTurn", "resumeUsageLimitNow", "continueUsageLimitOnAlternate",
  "createScheduledWork", "terminalCreate", "terminalWrite",
]);

/** "Still watching": `work_tools` from a desktop, `workTools` from the phone or DAEX on the web. */
export function isStillWatchingCall(domain: unknown, action: unknown): boolean {
  return (domain === "work_tools" || domain === "workTools") && action === "noteWatching";
}

/**
 * What a call from another machine is to the keep-awake: `work` (a write a
 * person asked for), `typing` (a composer keystroke, `noteTyping`), or null
 * (a read, a status poll, a background write). Desktop's RPC and the phone's
 * sync commands use the same rule, so every client keeps a machine awake the
 * same way. Typing pings are background writes: they never wake a sleeping
 * computer, they only travel over a live link.
 */
export function cloudRemoteUseKind(domain: string | null | undefined, action: string | null | undefined, args?: unknown): "work" | "typing" | null {
  if (!domain || !action) return null;
  // A personal chat (`personalChats.call`, or the phone's `personalChats.<action>`): a turn,
  // a steer, an answer or its terminal is work; its reads and the agent's own reports are not.
  if (domain === "personalChats") return PERSONAL_CHAT_WORK.has(action) ? "work" : null;
  // A person watching a tool (Linux Desktop, a preview) keeps an awake computer awake.
  if (isStillWatchingCall(domain, action)) return "work";
  // A draft's keystrokes (`prewarmDraft`), or a keystroke in an open chat
  // (`warmupModel` with `sdkOnly`, which a composer repeats while the person
  // types). Any other warmup (Cursor's, when its tile is only viewed) is not use.
  if (domain === "chat" && action === "prewarmDraft") return "typing";
  if (domain === "chat" && action === "warmupModel") {
    return args && typeof args === "object" && (args as { sdkOnly?: unknown }).sdkOnly === true ? "typing" : null;
  }
  return adeActionAccess(domain, action) === "write" && !isBackgroundAdeWrite(domain, action) ? "work" : null;
}

/** Names an agent CLI runs under when someone starts it by hand in a shell. */
export const AGENT_CLI_PROCESS_NAMES: ReadonlySet<string> = new Set(["claude", "codex", "cursor-agent", "agent", "droid", "opencode", "muse"]);

/**
 * An `ade` command that grows the disk itself and waits on it: `ade cloud
 * resize --free|--disk`, or `ade android start` (its first boot grows a full
 * disk). The grow must not wait on the terminal that asked for it.
 */
function isAdeDiskGrowCommand(args: readonly string[] | null | undefined): boolean {
  if (!args?.length) return false;
  // Either name: `daex` is the command, `ade` its permanent alias.
  const at = args.findIndex((arg) => /(?:^|[\\/])(?:daex|ade|cli\.c?js)$/.test(arg));
  if (at < 0) return false;
  const rest = args.slice(at + 1);
  const has = (domain: string, verb: string) => rest.some((arg, index) => arg === domain && rest[index + 1] === verb);
  if (has("cloud", "resize")) return rest.some((arg) => /^--(?:free|need-free|disk)(?:=|$)/.test(arg));
  return has("android", "start");
}

function terminalBusyReason(terminal: CloudBusyTerminal, now: number): "agent_cli" | "shell_agent_cli" | "disk_grow_command" | "terminal" | null {
  const untouched = now - Math.max(terminal.lastOutputAt, terminal.lastInputAt) >= CLOUD_UNTOUCHED_IDLE_MS;
  if (terminal.kind === "agent_cli" || (terminal.foreground != null && AGENT_CLI_PROCESS_NAMES.has(terminal.foreground))) {
    // An agent CLI's own screen moves (a spinner, a timer) while it works, and
    // stops at its prompt. `waiting-input` is it asking the person: idle.
    if (terminal.state !== "running" || untouched) return null;
    // ADE reopens only the agent CLI sessions it tracks after a restart; one
    // started by hand in a shell is a command that a restart would cut.
    return terminal.kind === "agent_cli" ? "agent_cli" : "shell_agent_cli";
  }
  // A plain shell: its pty's output-based state reads idle under a quiet
  // command (`sleep 300`, a slow build), so what's in the foreground decides.
  // Not knowing is a command running; only 60 silent minutes make that idle.
  if (terminal.atPrompt === true) return null;
  if (untouched) return null;
  return isAdeDiskGrowCommand(terminal.foregroundArgs) ? "disk_grow_command" : "terminal";
}

/**
 * The busy list. Busy: a running chat turn, a real running command, an agent CLI
 * actually working, setup, a new lane setting up, first clone, move, copy, resize. Idle: a shell at its
 * prompt, an agent CLI at its prompt, a chat waiting on approval (answering wakes
 * it), and a command or turn with no output and no touch for an hour. A
 * terminal a chat watches is busy however quiet it is (`terminal_watch`). Someone
 * watching a tool (`noteUse`) and a timer due soon are added by the keep-awake.
 */
export function decideCloudBusy(
  facts: CloudBusyFacts,
  now: number,
): { busy: boolean; reasons: string[]; waitingOnPerson: boolean } {
  const reasons = new Set<string>();
  for (const chat of facts.chats) {
    if (!chat.waitingOnPerson && now - chat.lastActivityAt < CLOUD_UNTOUCHED_IDLE_MS) reasons.add("chat");
  }
  for (const terminal of facts.terminals) {
    const reason = terminalBusyReason(terminal, now);
    if (reason) reasons.add(reason);
  }
  if (facts.setupRunning) reasons.add("setup");
  if ((facts.laneSetups ?? 0) > 0) reasons.add("lane_setup");
  if ((facts.watchedTerminals ?? 0) > 0) reasons.add("terminal_watch");
  for (const hold of facts.holds) reasons.add(hold);
  return { busy: reasons.size > 0, reasons: [...reasons], waitingOnPerson: facts.chats.some((chat) => chat.waitingOnPerson) };
}

export type CloudKeepAwakeBusy = {
  busy: boolean;
  /** What is running, for the state file and logs: "chat", "terminal", "agent_cli", "shell_agent_cli" (one started by hand in a shell), "disk_grow_command" (an `ade` command waiting on its own disk grow), "terminal_watch" (a live terminal a chat watches), "waiting_on_person" (a DAEX Cloud Mac holding a chat's approval card, {@link CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS}), "setup", "lane_setup", "move", "copy", "first_clone", "lane_launch", "schedule", "in_use", "cloud_phone" (a live cloud iPhone this brain drives), "unknown" (a read that failed, or a project still opening at the brain's start). */
  reasons: string[];
  /** When the machine's next timer is due (a scheduled wake-up, an automation), or null. */
  nextWakeAt?: number | null;
  /** A chat's turn is stopped on the person's approval or question (idle, but they'd lose the card to a restart). */
  waitingOnPerson?: boolean;
};

/**
 * What the account server is asked to do: wake this machine at `at`, or
 * nothing. A Linux computer sends its wake URL; a DAEX Cloud Mac has none and
 * sends no `url` (the server starts a new Mac session for it instead).
 */
export type CloudTimedWake = { instanceId: string; url?: string; at: number } | { instanceId: string; clear: true };

/** The keep-awake's own idle clock after a check, for the status menu (`cloudActivityReporter.ts`). */
export type CloudIdleFacts = {
  /** What this check counted as work: the busy list, someone's use, a timer due soon. */
  busy: boolean;
  /** When the machine last had work, while it is idle; null while busy. */
  idleSince: number | null;
  /** The check that will ask the server to sleep it, unless work comes first; null while busy or with no sleep ask. */
  sleepsAt: number | null;
  /** The first check of this stretch awake (the brain's start, or the check after a wake). */
  awakeSince: number;
};

export type CloudKeepAwakeOptions = {
  env?: NodeJS.ProcessEnv;
  adeHome: string;
  readBusy: () => Promise<CloudKeepAwakeBusy>;
  /** Sends the next timer to ADE's account server (it wakes the machine then). Rejects when it couldn't. */
  sendTimedWake?: (wake: CloudTimedWake) => Promise<void>;
  /** Asks ADE's server to sleep this machine now (three minutes idle). Rejects when it couldn't; the provider's timer is the backstop. */
  /** `backupReportId`: the save just before said every lane is saved; the computer rests with it. */
  requestIdleSleep?: (instanceId: string, extras?: { backupReportId: string | null; signal?: AbortSignal }) => Promise<void>;
  /** Grows the disk if it's near full (it restarts the machine). True when it did, so sleep waits for the restart. */
  growDiskIfNeeded?: (stillIdle: () => boolean | Promise<boolean>) => Promise<boolean>;
  /**
   * The disk is close to the storage guard's stop line (a local read, no
   * server call): grow at the next check that finds nothing really running,
   * not at the three-minute idle point, so the grow comes before the guard
   * refuses a turn. Someone's use alone (`in_use`, a refused send, a watched
   * tool) doesn't keep it busy, but a use in the last
   * {@link CLOUD_EARLY_GROW_QUIET_MS} or a chat waiting on the person holds
   * the restart back.
   */
  diskGrowDueNow?: () => boolean;
  /**
   * Moves the machine to its channel's newer image when the server says it is
   * behind (it restarts the machine). True when an update started, so sleep
   * waits for the restart. Runs before the disk grow, at the same idle moment.
   */
  updateIfBehind?: (stillIdle: () => boolean) => Promise<boolean>;
  /**
   * Sends the server when the machine last had work and, now and then, what
   * uses its disk (the dashboard reads both without a wake). Runs at the idle
   * moment, after the disk grow and before the sleep; a failure never holds
   * the sleep back. `lastWorkAt` is null when nothing ran since this brain started.
   */
  reportUse?: (lastWorkAt: number | null, stillIdle: () => boolean) => Promise<void>;
  /**
   * Saves what a client reads while the machine rests (`cloudRestSave.ts`:
   * the lane backups, the chats' last parts, shell and CLI copies, Git
   * summaries). Runs at the idle moment, before `reportUse`; it stops early
   * once someone uses the machine, and a failure never holds the sleep back.
   * Answers the backup report id when every lane is saved, for the sleep.
   */
  saveForRest?: (stillIdle: () => boolean) => Promise<string | null | void>;
  /**
   * Read at the idle moment, right after `saveForRest`: how long after it
   * rests this computer should wake on its own, or null. For work nobody
   * else wakes it for (a PR watch the account server can't watch). Sent to
   * the server with the sleep, never as a timer: it keeps no awake computer
   * awake. A failed send holds this sleep back to the next idle check.
   */
  restWakeAfterMs?: () => Promise<number | null>;
  /**
   * The machine woke from a sleep (or the brain's checks stopped for a long
   * gap), or the idle sleep it asked for did not happen. Called once each
   * time, at the first check after it or when the idle sleep's freeze lifts.
   * Never throws.
   */
  onWoke?: () => void;
  /**
   * This computer's relay link (`syncTunnelClientService.ts`): closed once
   * the idle sleep's freeze holds and nothing came, just before the ask, so
   * other devices stop reaching it directly and use the account (its queue,
   * its wake); opened again when the freeze lifts.
   */
  relayLink?: { pause(reason: string): void; resume(reason: string): void };
  /**
   * The server's read of this computer, asked once the freeze passed its
   * limit after a yes: `running` when it reads this computer running with no
   * sleep (or stop) under way, so the sleep failed and the freeze lifts;
   * `sleeping` when the sleep is under way or done, so the freeze holds (on a
   * Mac, until NoMac ends the session). Rejects when it couldn't read: the
   * freeze holds and it asks again. Without it, the freeze lifts at the limit.
   */
  readSleepState?: () => Promise<"running" | "sleeping">;
  /**
   * Tells the server this brain started, which settles a waiting update.
   * `sleepWhenIdle`: the machine woke only for that update, so it sleeps at
   * its first idle check instead of after three minutes. \`idleMinutes\`: this
   * computer's own idle wait (a DAEX Cloud Mac's, 5 by default), in place of
   * the three minutes. Rejects to be tried again at the next check.
   */
  reportBooted?: () => Promise<{ sleepWhenIdle: boolean; idleMinutes?: number }>;
  /**
   * A DAEX Cloud Mac has no wake URL: while busy, the brain reports use to the
   * server every {@link CLOUD_MAC_BUSY_REPORT_MS} instead, and the server runs
   * a command NoMac's idle clock counts. Never awaited by a check.
   */
  reportBusy?: () => Promise<void>;
  /** The idle clock after each check (and after a boot report moves it). Never throws. */
  onIdleFacts?: (facts: CloudIdleFacts) => void;
  /** Each check's moment and busy reasons, for the sustained-CPU watch (`cloudSustainedCpu.ts`). Never throws. */
  sampleCpu?: (at: number, reasons: readonly string[]) => void;
  /**
   * A DAEX Cloud Mac's drive care (`cloudMacDriveCare.ts`): each check's busy
   * reasons, outside the idle sleep's freeze. It starts its own run when the
   * drive is low; the check never waits for it.
   */
  careForDrive?: (reasons: readonly string[]) => unknown;
  fetch?: (url: string, init: { method: string; signal: AbortSignal }) => Promise<{ status: number }>;
  logger?: {
    info(event: string, data?: unknown): void;
    warn(event: string, data?: unknown): void;
  };
  intervalMs?: number;
  now?: () => number;
};

export type CloudKeepAwake = {
  start(): void;
  dispose(): void;
  /**
   * Another machine just did work here (a command, a chat send, a file copied
   * in; never a read). Short commands finish between pings, so without this a
   * machine someone works on through the relay looked idle and slept under
   * them. Pings at once unless one went out within the interval.
   */
  noteUse(): Promise<void>;
  /**
   * Someone is typing in a chat of this machine. Counts as use (the machine
   * sleeps three minutes after the last keystroke) only within
   * {@link CLOUD_TYPING_KEEPS_AWAKE_MS} of the last real work. False when it
   * didn't count.
   */
  noteTyping(): boolean;
  /** One check now (tests, and a host that knows work just started). */
  tick(): Promise<void>;
};

/** The files this brain and ADE share under `$ADE_HOME/cloud`. */
export function cloudKeepAwakePaths(adeHome: string) {
  const dir = path.join(adeHome, "cloud");
  return { dir, wakeUrl: path.join(dir, "wake.json"), state: path.join(dir, "keep-awake.json") };
}

/** The machine's wake URL, only when it was written for this machine (a forked disk carries its source's). */
function readWakeUrl(file: string, instanceId: string): string | null {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as { instanceId?: unknown; url?: unknown };
    if (value?.instanceId !== instanceId || typeof value.url !== "string") return null;
    return /^https:\/\/[a-z0-9-]+\.agent37\.app\/?$/i.test(value.url) ? value.url : null;
  } catch {
    return null;
  }
}

export function createCloudKeepAwake(options: CloudKeepAwakeOptions): CloudKeepAwake {
  const env = options.env ?? process.env;
  const enabled = isAdeCloudComputer(env);
  const instanceId = env.ADE_CLOUD_INSTANCE_ID?.trim() ?? "";
  const paths = cloudKeepAwakePaths(options.adeHome);
  const intervalMs = Math.max(1_000, options.intervalMs ?? CLOUD_KEEP_AWAKE_INTERVAL_MS);
  const now = options.now ?? Date.now;
  const fetcher = options.fetch ?? ((url, init) => fetch(url, { ...init, redirect: "manual" }));
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;
  let disposed = false;
  /** busy, reasons and wake-URL presence as last written, so the file changes only when they do. */
  let lastState: string | null = null;
  let lastPingAt: number | null = null;
  /** Work noted since the last check took it. Kept until one does, however late it runs. */
  let usedSinceTick = false;
  /** Real use since the last check (`noteUse`), as opposed to typing alone (`noteTyping`). */
  let workedSinceTick = false;
  let lastPingOk: boolean | null = null;
  let warnedNoUrl = false;
  /** What the account server holds for this machine, as last sent: `none`, `<url>|<at>`, or null before the first send. */
  let sentWake: string | null = null;
  /** The last moment the machine had work. Starts at boot: a fresh machine gets the full three minutes. */
  let lastBusyAt = now();
  /** The last moment someone used the machine (`noteUse`), for the early grow. */
  let lastUseAt: number | null = null;
  /** The last moment real work ran (never the boot itself), for `reportUse`. */
  let lastWorkAt: number | null = null;
  /** The last work that wasn't typing (boot, a noted use, a busy check): the typing guard's start. */
  let lastNonTypingActivityAt = lastBusyAt;
  let lastTickAt: number | null = null;
  /** The timer the last check read (and sent, when it could). */
  let checkedWakeAt: number | null = null;
  /** The stuck timer `liveWakeAt` last logged, so each is logged once. */
  let loggedStuckWakeAt: number | null = null;
  /** The first check of this stretch awake, for `onIdleFacts`. */
  let awakeSince = lastBusyAt;
  /** The last check found work. */
  let wasBusy = false;
  /** Asked the server to sleep this machine; the next check runs after a wake, or a failed ask. */
  let askedToSleep = false;
  /** When the open idle-sleep ask went out; a wake long after it means the ask worked. */
  let sleepAskedAt: number | null = null;
  /** The boot report reached the server (or there is none to send); one in flight at a time. */
  let bootReported = !options.reportBooted;
  let bootReporting = false;
  /** After a failure the next try waits, doubling up to half an hour. */
  let bootReportFailures = 0;
  let bootReportRetryAt = 0;
  /** Idle this long and the brain asks for the sleep: three minutes, or the computer's own wait from its boot report. */
  let idleSleepAfterMs = CLOUD_IDLE_SLEEP_AFTER_MS;
  /** A DAEX Cloud Mac: no wake URL, a busy report to the server instead. */
  const onMac = isAdeCloudMac(env);
  let lastBusyReportAt: number | null = null;
  /** A Mac: when the current wait on the person began (null while none, or once real work ran since). */
  let waitingOnPersonSince: number | null = null;
  /** The idle sleep's freeze, while this brain holds it: when the ask went out (null before it), and its watch. */
  let freeze: {
    askedAt: number | null;
    /** The server answered the ask with a yes; when (wall clock), and the time awake then. */
    answered: boolean;
    answeredAt: number;
    answeredAwakeMs: number;
    relayPaused: boolean;
    watch: ReturnType<typeof setInterval> | null;
    lastLookAt: number;
    lastLookMono: number;
    awakeMs: number;
    /** When the server may be asked again, and whether a read is in flight. */
    nextReadAt: number;
    reading: boolean;
    /** A late look or a drift of the clocks (a wake, a stall, or a step of the wall clock): the server confirms which before the freeze lifts. */
    driftSeen: boolean;
    /** The ask still open, and the server read a drift as a sleep still coming: the time awake when it is asked again. */
    openAskRecheckAt: number | null;
    /** Stops the check's wait on the open ask when the freeze ends first (its answer lost to a sleep). */
    leaveAsk: (() => void) | null;
  } | null = null;
  const freezeLimitMs = onMac ? CLOUD_MAC_IDLE_STOP_FREEZE_LIMIT_MS : CLOUD_IDLE_SLEEP_FREEZE_LIMIT_MS;

  /**
   * A wake (or the end of an idle sleep that did not happen): a fresh stretch
   * awake with its full idle wait, and `onWoke` (messages queued meanwhile, timers).
   */
  const woke = (at: number): void => {
    lastBusyAt = at;
    awakeSince = at;
    askedToSleep = false;
    // This is the wake: the next check sees no gap and does not count it again.
    if (lastTickAt != null) lastTickAt = at;
    try {
      options.onWoke?.();
    } catch (error) {
      options.logger?.warn("cloud.on_woke_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /**
   * Ends the idle sleep's freeze, once: lifted, the relay link open again.
   * `came_work`: work came before the ask, which never went out. Every other
   * end is after the ask (refused, failed, did not sleep, woke) and counts
   * as a wake.
   */
  /**
   * Someone's use while the freeze holds and the ask has not gone out: the
   * last look would cancel the sleep for it anyway, so the freeze ends now,
   * before the door that runs right after the use is noted refuses that same
   * work. Once the ask went out, the door keeps refusing.
   */
  const useEndsFreezeBeforeAsk = (): void => {
    if (freeze && freeze.askedAt == null) endFreeze("came_work");
  };

  const endFreeze = (why: "came_work" | "refused" | "did_not_sleep" | "woke"): void => {
    const current = freeze;
    if (!current) return;
    freeze = null;
    if (current.watch) clearInterval(current.watch);
    // An ask still open (its answer lost to the sleep) no longer holds the checks back.
    current.leaveAsk?.();
    liftCloudIdleSleepFreeze(now());
    if (current.relayPaused) options.relayLink?.resume(why);
    const askedMsAgo = current.askedAt == null ? null : now() - current.askedAt;
    options.logger?.info("cloud.idle_sleep_freeze_lifted", { why, askedMsAgo });
    if (why === "did_not_sleep") options.logger?.warn("cloud.idle_sleep_did_not_happen", { askedMsAgo, askOpen: sleepAskedAt != null });
    if (why !== "came_work") woke(now());
  };

  /**
   * Asks the server whether this computer runs (`readSleepState`). Past the
   * limit after its yes: running means the sleep failed (lift), sleeping means
   * it is still coming (hold, and ask again). After a late look or a drift of
   * the clocks: running means it woke (lift), sleeping means the brain only
   * stalled or the wall clock only stepped (a time correction) and the sleep
   * is still coming (hold).
   */
  const askServer = (current: NonNullable<typeof freeze>, why: "limit" | "drift"): void => {
    if (current.reading) return;
    current.reading = true;
    if (why === "limit") current.nextReadAt = current.awakeMs + FREEZE_RECHECK_MS;
    // The door's wall-clock backstop must not open it while the answer is out or the sleep is coming.
    freezeCloudComputerForIdleSleep(now(), FREEZE_RECHECK_MS + FREEZE_BACKSTOP_SLACK_MS);
    void options.readSleepState!().then(
      (state) => {
        if (freeze !== current) return;
        if (state === "running") {
          endFreeze(why === "drift" ? "woke" : "did_not_sleep");
          return;
        }
        if (why === "drift") {
          current.driftSeen = false;
          // The ask still open: a provider that reads the wake late is asked again, until the ask ends.
          if (!current.answered) current.openAskRecheckAt = current.awakeMs + FREEZE_RECHECK_MS;
          options.logger?.info("cloud.idle_sleep_clock_step", { awakeMs: current.awakeMs, askOpen: !current.answered });
          return;
        }
        options.logger?.info("cloud.idle_sleep_still_coming", { awakeMs: current.awakeMs });
      },
      (error: unknown) => {
        if (freeze !== current) return;
        options.logger?.warn("cloud.idle_sleep_state_read_failed", { why, error: error instanceof Error ? error.message : String(error) });
      },
    ).finally(() => {
      current.reading = false;
    });
  };

  /**
   * From the ask on: a late look or the wall clock running ahead of the
   * monotonic one (see {@link FREEZE_WATCH_MS}) is a wake, confirmed by the
   * server, as a stalled event loop or a step of the wall clock alone would
   * read the same. Time awake past the
   * limit asks the server once the ask was answered: an open ask ends in its
   * own answer or timeout. Without a server read, each lifts at once.
   */
  const watchFreeze = (): void => {
    const current = freeze;
    if (!current || current.watch) return;
    current.askedAt = now();
    current.lastLookAt = current.askedAt;
    current.lastLookMono = monotonicNow();
    current.watch = setInterval(() => {
      if (freeze !== current) return;
      const at = now();
      const mono = monotonicNow();
      const monoStep = Math.max(0, mono - current.lastLookMono);
      const wallStep = at - current.lastLookAt;
      const drift = wallStep - monoStep;
      // A late look: the brain did not run for most of the step (a sleep with
      // the clocks counting, or a stalled event loop), so only one look's worth
      // counts as awake, and the settle rule below waits for real time awake.
      const late = monoStep > FREEZE_WATCH_MS + FREEZE_WAKE_DRIFT_MS;
      current.lastLookAt = at;
      current.lastLookMono = mono;
      current.awakeMs += late ? FREEZE_WATCH_MS : monoStep;
      if (late || drift > FREEZE_WAKE_DRIFT_MS) {
        options.logger?.info(late ? "cloud.idle_sleep_late_look" : "cloud.idle_sleep_clock_drift", { wallStepMs: wallStep, monoStepMs: monoStep });
        if (!options.readSleepState) {
          endFreeze("woke");
          return;
        }
        current.driftSeen = true;
      }
      // A drift is asked about at every look until the server answers.
      // Right after the yes the provider can still read running for a few seconds before
      // the computer freezes: a drift is asked about only after
      // {@link FREEZE_DRIFT_SETTLE_AWAKE_MS} awake since the yes (a short sleep, seen
      // within seconds of its wake), or after {@link FREEZE_DRIFT_SETTLE_WALL_MS} by the
      // wall clock (a long one, seen at once).
      // While the ask is open the server still reads the computer running until it sleeps
      // it, so the wait counts from the ask and is longer
      // ({@link FREEZE_OPEN_ASK_SETTLE_AWAKE_MS}). A Mac's idle stop ends this brain, so
      // a drift there with the ask open is a stall or a step: the ask's own end decides.
      if (current.driftSeen) {
        const settled = current.answered
          ? current.awakeMs - current.answeredAwakeMs >= FREEZE_DRIFT_SETTLE_AWAKE_MS
            || at - current.answeredAt >= FREEZE_DRIFT_SETTLE_WALL_MS
          : !onMac && current.askedAt != null && (
            current.awakeMs >= FREEZE_OPEN_ASK_SETTLE_AWAKE_MS
            || at - current.askedAt >= FREEZE_DRIFT_SETTLE_WALL_MS
          );
        if (settled) askServer(current, "drift");
        return;
      }
      if (!current.answered) {
        if (current.openAskRecheckAt != null && current.awakeMs >= current.openAskRecheckAt) askServer(current, "drift");
        return;
      }
      if (current.awakeMs < freezeLimitMs) return;
      if (!options.readSleepState) {
        endFreeze("did_not_sleep");
        return;
      }
      if (current.awakeMs >= current.nextReadAt) askServer(current, "limit");
    }, FREEZE_WATCH_MS);
    current.watch.unref?.();
  };

  /** Once per brain start, beside the checks: a slow server must not hold a busy machine's ping back. */
  const reportBoot = (): void => {
    if (bootReported || bootReporting || !options.reportBooted || now() < bootReportRetryAt) return;
    bootReporting = true;
    void options.reportBooted().then(
      ({ sleepWhenIdle, idleMinutes }) => {
        bootReported = true;
        // A whole number of minutes from 1 to 60; anything else keeps three minutes.
        if (typeof idleMinutes === "number" && Number.isInteger(idleMinutes) && idleMinutes >= 1 && idleMinutes <= 60) idleSleepAfterMs = idleMinutes * 60_000;
        options.logger?.info("cloud.boot_reported", { sleepWhenIdle, idleMinutes: idleSleepAfterMs / 60_000 });
        // Woken only for an update: the next idle check may sleep it at once.
        if (sleepWhenIdle && !wasBusy) {
          lastBusyAt = Math.min(lastBusyAt, now() - idleSleepAfterMs);
          emitIdleFacts();
        }
      },
      (error: unknown) => {
        // A server without the boot report (404) never gets one: stop for this brain's life.
        if ((error as { status?: unknown } | null)?.status === 404) {
          bootReported = true;
          options.logger?.info("cloud.boot_report_unsupported", {});
          return;
        }
        bootReportFailures += 1;
        bootReportRetryAt = now() + Math.min(BOOT_REPORT_RETRY_MAX_MS, intervalMs * 2 ** (bootReportFailures - 1));
        if (bootReportFailures === 1 || bootReportFailures % 10 === 0) {
          options.logger?.warn("cloud.boot_report_failed", { error: error instanceof Error ? error.message : String(error), failures: bootReportFailures });
        }
      },
    ).finally(() => {
      bootReporting = false;
    });
  };

  /**
   * The idle clock as `sleepIfIdleLongEnough` reads it: it asks for the sleep
   * at the first check (one every interval after the last) at least
   * {@link CLOUD_IDLE_SLEEP_AFTER_MS} (or the boot report's own wait, less its 5 s slack) after the last work.
   */
  const emitIdleFacts = (): void => {
    if (!options.onIdleFacts || lastTickAt == null) return;
    const idleSince = wasBusy ? null : lastBusyAt;
    let sleepsAt: number | null = null;
    if (idleSince != null && options.requestIdleSleep) {
      const due = idleSince + idleSleepAfterMs - 5_000;
      sleepsAt = lastTickAt + Math.max(0, Math.ceil((due - lastTickAt) / intervalMs)) * intervalMs;
      // Sent between checks (a boot report after one): a check that already
      // passed asks nothing more, so the next one is when it sleeps.
      const at = now();
      if (sleepsAt < at - 1_000) sleepsAt += Math.ceil((at - sleepsAt) / intervalMs) * intervalMs;
    }
    try {
      options.onIdleFacts({ busy: wasBusy, idleSince, sleepsAt, awakeSince });
    } catch (error) {
      options.logger?.warn("cloud.idle_facts_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /**
   * The next timer, or null when it is more than
   * {@link CLOUD_OVERDUE_TIMER_IGNORE_MS} past due: a timer that late keeps
   * failing to fire, and must not hold the machine awake. Logged once per timer.
   */
  const liveWakeAt = (at: number | null | undefined): number | null => {
    if (at == null) return null;
    if (at >= now() - CLOUD_OVERDUE_TIMER_IGNORE_MS) return at;
    if (at !== loggedStuckWakeAt) {
      loggedStuckWakeAt = at;
      options.logger?.warn("cloud.overdue_timer_ignored", { overdueMs: now() - at });
    }
    return null;
  };

  /**
   * Sends the next timer when it changed; true when the server holds it. A
   * Linux computer needs its wake URL; a Mac sends none, and the server
   * starts a new Mac session for it ahead of the timer.
   */
  const syncTimedWake = async (url: string | null, nextWakeAt: number | null): Promise<boolean> => {
    if (!options.sendTimedWake) return false;
    let wake: CloudTimedWake = { instanceId, clear: true };
    if (nextWakeAt != null && onMac) wake = { instanceId, at: nextWakeAt };
    else if (nextWakeAt != null && url != null) wake = { instanceId, url, at: nextWakeAt };
    const holds = !("clear" in wake);
    const wanted = "clear" in wake ? "none" : `${wake.url ?? "mac"}|${wake.at}`;
    if (wanted === sentWake) return holds;
    try {
      await options.sendTimedWake(wake);
      sentWake = wanted;
      return holds;
    } catch (error) {
      // Tried again next tick; meanwhile the machine stays awake for it (the hour window).
      options.logger?.warn("cloud.timed_wake_send_failed", { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  /**
   * The rest wake (`restWakeAfterMs`), sent so the computer wakes that long
   * after it rests: the server's lead is added, as it wakes a computer that
   * much before `at`. Kept when a timer the server holds comes sooner. False
   * only when the send failed: the sleep waits for the next idle check.
   */
  const sendRestWake = async (url: string | null): Promise<boolean> => {
    if (!options.restWakeAfterMs || !options.sendTimedWake || (!onMac && !url)) return true;
    let afterMs: number | null;
    try {
      afterMs = await options.restWakeAfterMs();
    } catch (error) {
      options.logger?.warn("cloud.rest_wake_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    if (afterMs == null || !Number.isFinite(afterMs) || afterMs < 0) return true;
    const restAt = now() + afterMs + (onMac ? CLOUD_MAC_WAKE_LEAD_MS : CLOUD_WAKE_LEAD_MS);
    if (checkedWakeAt != null && checkedWakeAt > now() && checkedWakeAt <= restAt) return true;
    // The next check (after a wake, or a refused sleep) sends its own timer again: `sentWake` no longer matches.
    const held = await syncTimedWake(url, restAt);
    if (held) options.logger?.info("cloud.rest_wake_sent", { afterMs });
    return held;
  };

  /** Written on every change, so ADE (and a person on the box) can read why it is awake. */
  const writeState = (busy: boolean, reasons: string[], hasWakeUrl: boolean) => {
    try {
      fs.mkdirSync(paths.dir, { recursive: true });
      const tmp = `${paths.state}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({
        v: 1,
        pid: process.pid,
        busy,
        reasons,
        hasWakeUrl,
        lastPingAt,
        lastPingOk,
        updatedAt: now(),
      })}\n`, { mode: 0o600 });
      fs.renameSync(tmp, paths.state);
    } catch (error) {
      options.logger?.warn("cloud.keep_awake_state_write_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const ping = async (url: string): Promise<boolean> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
    try {
      // Any answer counts: nothing listens on the port, so the provider's edge
      // answers 502, and the request still reaches the machine and resets its
      // idle timer.
      await fetcher(url, { method: "GET", signal: controller.signal });
      return true;
    } catch (error) {
      options.logger?.warn("cloud.keep_awake_ping_failed", { error: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      clearTimeout(timeout);
    }
  };

  /**
   * Three minutes with no work: an update or a grow if one is due, else ask
   * the server to sleep the machine. Both restart the machine, so neither
   * starts while a chat waits on the person (a restart would lose their
   * approval card or question); the sleep still goes ahead.
   */
  const sleepIfIdleLongEnough = async (at: number, waitingOnPerson: boolean, url: string | null): Promise<void> => {
    // Checks land a few milliseconds around each minute; that shouldn't cost a whole extra minute.
    if (!options.requestIdleSleep || at - lastBusyAt < idleSleepAfterMs - 5_000) return;
    askedToSleep = true;
    try {
      // An image behind its channel's goes first: the update restarts the
      // machine, and the new brain sleeps it once it is idle again. A failed
      // check (an older server) never stands in the way of the sleep.
      const updating = waitingOnPerson ? false : await options.updateIfBehind?.(() => !usedSinceTick).catch((error: unknown) => {
        options.logger?.warn("cloud.idle_update_check_failed", { error: error instanceof Error ? error.message : String(error) });
        return false;
      });
      if (updating) {
        options.logger?.info("cloud.idle_update_started", { idleMs: at - lastBusyAt });
        return;
      }
      if (!waitingOnPerson && await options.growDiskIfNeeded?.(() => !usedSinceTick)) return;
      const backupReportId = await options.saveForRest?.(() => !usedSinceTick).catch((error: unknown) => {
        options.logger?.warn("cloud.idle_rest_save_failed", { error: error instanceof Error ? error.message : String(error) });
        return null;
      }) ?? null;
      await options.reportUse?.(lastWorkAt, () => !usedSinceTick).catch((error: unknown) => {
        options.logger?.warn("cloud.idle_use_report_failed", { error: error instanceof Error ? error.message : String(error) });
      });
      // Work noted while the save ran wins: sleep waits for the next idle stretch.
      if (usedSinceTick) {
        askedToSleep = false;
        return;
      }
      // The freeze starts here, after the save (which can take minutes, and
      // stops early on use), and before the last look: work that came before
      // it is in what the look reads (a remote call notes its use before it
      // runs). Someone's work during the look ends the freeze at once
      // (`useEndsFreezeBeforeAsk`) and goes ahead; from the ask on, work is
      // refused at the door with `computer_sleeping`, before it changes anything.
      freeze = { askedAt: null, answered: false, answeredAt: 0, answeredAwakeMs: 0, relayPaused: false, watch: null, lastLookAt: now(), lastLookMono: monotonicNow(), awakeMs: 0, nextReadAt: freezeLimitMs, reading: false, driftSeen: false, openAskRecheckAt: null, leaveAsk: null };
      freezeCloudComputerForIdleSleep(now(), Math.max(freezeLimitMs, FREEZE_ASK_TIMEOUT_MS) + FREEZE_BACKSTOP_SLACK_MS);
      // Busy is read again too: work that started during the save may not be in it.
      // A timer that changed during the save (a project done opening) is
      // not on the server yet: no sleep now, the next check sends it first.
      const busyAfterSave = usedSinceTick ? true : await options.readBusy().then(
        (busy) => busy.busy || liveWakeAt(busy.nextWakeAt) !== checkedWakeAt,
        () => true,
      );
      if (usedSinceTick || busyAfterSave) {
        endFreeze("came_work");
        askedToSleep = false;
        return;
      }
      // Disposed during the look: the brain is stopping, nothing to ask.
      if (!freeze) return;
      // Its own wake for what nobody else wakes it for, unless a timer already wakes it sooner.
      if (!await sendRestWake(url)) {
        endFreeze("came_work");
        askedToSleep = false;
        // The sleep waits one idle stretch, as after work: the next check would
        // otherwise run the whole rest save again a minute from now.
        lastBusyAt = now();
        emitIdleFacts();
        return;
      }
      if (!freeze) return;
      // Nothing came: devices stop reaching it directly, and send through the account.
      options.relayLink?.pause("idle_sleep");
      freeze.relayPaused = options.relayLink != null;
      watchFreeze();
      // The report counts only for a sleep with no use since it: `usedSinceTick` is false here.
      sleepAskedAt = now();
      const asked = freeze;
      // The freeze can end with the ask still open: the sleep cut off its answer, and
      // the watch saw the wake. The check stops waiting then, so the checks after it
      // (pings, busy reads) run again, and the ask's late end is dropped.
      const askAbort = new AbortController();
      const left = new Promise<"left">((resolve) => {
        asked.leaveAsk = () => {
          // "left" settles first, so the abort's rejection can never win the race.
          resolve("left");
          askAbort.abort();
        };
      });
      // The abort makes the ask reject. That rejection means "left", never a
      // failed ask, and it must not reject unhandled after the race is over.
      const answered = options.requestIdleSleep(instanceId, { backupReportId, signal: askAbort.signal })
        .then(() => "answered" as const)
        .catch((error: unknown) => {
          if (askAbort.signal.aborted) return "left" as const;
          throw error;
        });
      const outcome = await Promise.race([answered, left]);
      if (outcome === "left") {
        options.logger?.info("cloud.idle_sleep_ask_left_open", { askedMsAgo: sleepAskedAt == null ? null : now() - sleepAskedAt });
        return;
      }
      // Answered and still awake past the limit: the watch asks the server before it lifts.
      if (freeze === asked) {
        asked.answered = true;
        asked.answeredAt = now();
        asked.answeredAwakeMs = asked.awakeMs;
      }
      options.logger?.info("cloud.idle_sleep_requested", { idleMs: at - lastBusyAt });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The server sleeps the machine while this ask is still open, so its
      // answer is lost and the ask times out seconds after the next wake. A
      // gap that long means the machine slept: the ask worked.
      if (sleepAskedAt != null && now() - sleepAskedAt > intervalMs * SLEEP_GAP_INTERVALS) {
        options.logger?.info("cloud.idle_sleep_answer_lost_to_sleep", { askedMsAgo: now() - sleepAskedAt });
        endFreeze("woke");
        return;
      }
      // Refused (work came on the server's side) or failed: the freeze lifts at once.
      endFreeze("refused");
      // The provider's own timer still sleeps it a couple of minutes later.
      options.logger?.warn("cloud.idle_sleep_failed", { error: message });
    } finally {
      sleepAskedAt = null;
    }
  };

  /**
   * The early grow (`diskGrowDueNow`): only when nothing but someone's use
   * keeps the machine busy, nobody used it in the last
   * {@link CLOUD_EARLY_GROW_QUIET_MS}, and no chat waits on the person (a
   * restart would lose their approval card or their shell), checked again
   * right before the grow. True when a grow started (the machine restarts).
   */
  const growDiskEarlyIfDue = async (state: CloudKeepAwakeBusy): Promise<boolean> => {
    if (!options.growDiskIfNeeded || !options.diskGrowDueNow?.()) return false;
    if (!state.reasons.every((reason) => reason === "in_use")) return false;
    const quiet = (): boolean => lastUseAt == null || now() - lastUseAt >= CLOUD_EARLY_GROW_QUIET_MS;
    if (state.waitingOnPerson || !quiet()) return false;
    const nothingRuns = async (): Promise<boolean> => {
      if (usedSinceTick || !quiet()) return false;
      try {
        const busy = await options.readBusy();
        return !busy.busy && !busy.waitingOnPerson;
      } catch (error) {
        options.logger?.warn("cloud.disk_grow_early_busy_read_failed", { error: error instanceof Error ? error.message : String(error) });
        return false;
      }
    };
    try {
      const grew = await options.growDiskIfNeeded(nothingRuns);
      if (grew) options.logger?.info("cloud.disk_grow_early", { reasons: state.reasons });
      return grew;
    } catch (error) {
      options.logger?.warn("cloud.disk_grow_early_failed", { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  /** A ping within the interval already holds the idle timer back. */
  const pingIsDue = (): boolean => lastPingAt == null || now() - lastPingAt >= intervalMs;

  const tick = async (): Promise<void> => {
    if (!enabled || ticking || disposed) return;
    ticking = true;
    reportBoot();
    try {
      const url = readWakeUrl(paths.wakeUrl, instanceId);
      let state: CloudKeepAwakeBusy;
      try {
        state = await options.readBusy();
      } catch (error) {
        // Unknown is busy: a failed read must never let the machine sleep under its work.
        options.logger?.warn("cloud.keep_awake_read_failed", { error: error instanceof Error ? error.message : String(error) });
        state = { busy: true, reasons: ["unknown"] };
      }
      // Used since the last check: the machine sleeps three minutes after the last use.
      if (usedSinceTick && !state.reasons.includes("in_use")) {
        state = { ...state, busy: true, reasons: [...state.reasons, "in_use"] };
      }
      usedSinceTick = false;
      const workedSinceLastTick = workedSinceTick;
      workedSinceTick = false;
      const nextWakeAt = liveWakeAt(state.nextWakeAt);
      checkedWakeAt = nextWakeAt;
      // An overdue timer fires on this awake machine on its own; only a future one is sent.
      // While the idle sleep's freeze holds, the rest wake booked before the ask
      // stays on the server: a clear (or another timer) here would drop it right
      // before the computer stops. The first check after the freeze sends again.
      const serverHolds = freeze
        ? sentWake != null && sentWake !== "none"
        : await syncTimedWake(url, nextWakeAt != null && nextWakeAt > now() ? nextWakeAt : null);
      if (nextWakeAt != null) {
        const heldWindow = onMac ? CLOUD_MAC_KEEP_AWAKE_SCHEDULE_WINDOW_MS : CLOUD_KEEP_AWAKE_SCHEDULE_WINDOW_MS;
        const window = serverHolds ? heldWindow : CLOUD_KEEP_AWAKE_UNSENT_SCHEDULE_WINDOW_MS;
        if (nextWakeAt - now() < window && !state.reasons.includes("schedule")) {
          state = { ...state, busy: true, reasons: [...state.reasons, "schedule"] };
        }
      }
      // A Mac's idle stop would end a chat's live approval card: it waits a
      // while for the person's answer, from the start of the wait (real work
      // since starts it over), then stops as usual.
      if (onMac && state.waitingOnPerson === true) {
        if (state.busy || waitingOnPersonSince == null) waitingOnPersonSince = now();
        if (!state.busy && now() - waitingOnPersonSince < CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS) {
          state = { ...state, busy: true, reasons: [...state.reasons, "waiting_on_person"] };
        }
      } else {
        waitingOnPersonSince = null;
      }
      if (state.busy && url) {
        lastPingOk = await ping(url);
        lastPingAt = now();
      }
      if (state.busy && onMac && options.reportBusy && (lastBusyReportAt == null || now() - lastBusyReportAt >= CLOUD_MAC_BUSY_REPORT_MS)) {
        lastBusyReportAt = now();
        void options.reportBusy().catch((error: unknown) => {
          // The next check tries again.
          lastBusyReportAt = null;
          options.logger?.warn("cloud.mac_busy_report_failed", { error: error instanceof Error ? error.message : String(error) });
        });
      }
      const at = now();
      // Time spent asleep doesn't count: woken, the machine gets its full three
      // minutes. A short sleep leaves no gap, so a check after an ask counts too.
      const gapWake = lastTickAt != null && at - lastTickAt > intervalMs * SLEEP_GAP_INTERVALS;
      // While the idle sleep's freeze holds, the server said yes and the sleep
      // (on a Mac, the stop) is still coming: only a gap is a wake. It ends
      // the freeze, if its watch has not seen the wake yet.
      if (freeze) {
        // From the ask on, the freeze's watch reads the clocks and asks the server (a step of the wall clock reads the same).
        if (gapWake && !(freeze.watch && options.readSleepState)) endFreeze("woke");
      } else if (askedToSleep || gapWake) {
        // A wake: messages queued while it slept go now (`cloudChatMessageQueue.ts`).
        woke(at);
      }
      lastTickAt = at;
      // Work ends between checks. The first idle check still counts it, so a
      // machine sleeps at least three minutes after its last work, never less.
      if (state.busy || wasBusy) lastBusyAt = at;
      // Real work (a turn, a command, setup, a timer, a person's action) is
      // work: it moves the server's idle clock and restarts the typing guard.
      // "in_use" alone may be only typing, which is neither; a Mac waiting on
      // the person's answer is no work either.
      const realWork = workedSinceLastTick || state.reasons.some((reason) => reason !== "in_use" && reason !== "waiting_on_person");
      if (state.busy && realWork) lastWorkAt = at;
      if (realWork) lastNonTypingActivityAt = at;
      wasBusy = state.busy;
      try {
        options.sampleCpu?.(at, state.reasons);
      } catch (error) {
        options.logger?.warn("cloud.cpu_sample_failed", { error: error instanceof Error ? error.message : String(error) });
      }
      if (!freeze) {
        try {
          void options.careForDrive?.(state.reasons);
        } catch (error) {
          options.logger?.warn("cloud.mac_drive_care_call_failed", { error: error instanceof Error ? error.message : String(error) });
        }
      }
      emitIdleFacts();
      if (!freeze && await growDiskEarlyIfDue(state)) {
        lastBusyAt = now();
        emitIdleFacts();
      } else if (!state.busy && !freeze) {
        await sleepIfIdleLongEnough(at, state.waitingOnPerson === true, url);
      }
      if (!url && state.busy && !warnedNoUrl) {
        warnedNoUrl = true;
        options.logger?.info("cloud.keep_awake_no_wake_url", {});
      }
      const key = `${state.busy}|${state.reasons.join(",")}|${url != null}`;
      if (key !== lastState) {
        options.logger?.info("cloud.keep_awake_state", { busy: state.busy, reasons: state.reasons, hasWakeUrl: url != null });
        lastState = key;
        writeState(state.busy, state.reasons, url != null);
      }
    } finally {
      ticking = false;
    }
    // Work noted while this check ran, and no ping for it yet.
    if (usedSinceTick && pingIsDue()) await tick();
  };

  return {
    start() {
      if (!enabled || timer || disposed) return;
      // Written at once: ADE reads this file to know the brain keeps the machine
      // awake, and only then lets the provider sleep it.
      writeState(false, [], readWakeUrl(paths.wakeUrl, instanceId) != null);
      void tick();
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
    },
    dispose() {
      disposed = true;
      if (freeze?.watch) clearInterval(freeze.watch);
      freeze?.leaveAsk?.();
      if (freeze) liftCloudIdleSleepFreeze(now());
      freeze = null;
      if (timer) clearInterval(timer);
      timer = null;
    },
    async noteUse() {
      if (!enabled) return;
      // Synchronous, before the first await: the caller's door runs next.
      useEndsFreezeBeforeAsk();
      // Past the ask (or under a delete's or the person's Sleep freeze) the door refuses this
      // work: refused work is not use. No idle clock, no use report, no ping into the sleep.
      if (freeze || cloudFreezeRefusal(now())) return;
      usedSinceTick = true;
      workedSinceTick = true;
      lastBusyAt = now();
      lastWorkAt = lastBusyAt;
      lastUseAt = lastBusyAt;
      lastNonTypingActivityAt = lastBusyAt;
      if (pingIsDue()) await tick();
    },
    noteTyping() {
      if (!enabled) return false;
      const at = now();
      if (at - lastNonTypingActivityAt > CLOUD_TYPING_KEEPS_AWAKE_MS) return false;
      // Use, not work: the idle clock and the early grow wait for it, but
      // `reportUse` (the server's idle cleanup) counts only real work.
      // The next check (at most a minute away) pings: a machine is never idle
      // past three minutes awake, well inside the provider's five.
      useEndsFreezeBeforeAsk();
      // Refused by the freeze: not use (see `noteUse`).
      if (freeze || cloudFreezeRefusal(at)) return false;
      usedSinceTick = true;
      lastBusyAt = at;
      lastUseAt = at;
      return true;
    },
    tick,
  };
}

/** One hold on sleep, `$ADE_HOME/cloud/holds/<reason>.json`: `{ reason, until }`. */
function holdFile(adeHome: string, reason: string): string {
  return path.join(cloudKeepAwakePaths(adeHome).dir, "holds", `${reason}.json`);
}

/**
 * Keeps this machine from sleeping for something the brain's own lists don't see
 * (a first clone; the desktop writes the same file over exec for a move or copy).
 * Expires on its own so a crashed caller never keeps a machine awake.
 */
export function holdCloudBusy(adeHome: string, reason: string, ttlMs: number): () => void {
  const file = holdFile(adeHome, reason);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ reason, until: Date.now() + ttlMs }), { mode: 0o600 });
  } catch {
    // Without the hold the machine may sleep early; the clone still works when it wakes.
  }
  return () => {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Expires on its own.
    }
  };
}

/** Holds still in force; a stale one is removed so it can't keep the machine awake. */
export function cloudBusyHolds(adeHome: string, now: number = Date.now()): string[] {
  const dir = path.join(cloudKeepAwakePaths(adeHome).dir, "holds");
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const reasons: string[] = [];
  for (const name of names) {
    try {
      const hold = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as { reason?: unknown; until?: unknown };
      if (typeof hold.reason === "string" && typeof hold.until === "number" && hold.until > now) {
        reasons.push(hold.reason);
        continue;
      }
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      // A hold ADE can't read is left for its own expiry.
    }
  }
  return reasons;
}

/**
 * The template's setup job is running (`$ADE_HOME/ready/job.sh`, which the entrypoint runs). Only an older
 * ADE's ready machines wrote one; ADE no longer does, so on a new computer this is false.
 * Remove after 2026-12-31, with the template's `ready/job.sh` hook
 * (`infra/ade-cloud/template/ade-entrypoint.sh`): by then no computer an older ADE prepared is left.
 */
export function cloudReadySetupRunning(adeHome: string): boolean {
  const dir = path.join(adeHome, "ready");
  return fs.existsSync(path.join(dir, "job.started")) && !fs.existsSync(path.join(dir, "job.exit"));
}
