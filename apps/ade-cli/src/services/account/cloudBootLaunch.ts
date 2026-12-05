/**
 * A server launch, run by the new computer itself (docs/features/ade-cloud/
 * README.md, "A new lane with no computer of your own"). ADE's server made this computer for a caller with
 * no computer (the web, the phone, an automation) and put two values in its
 * env: the launch id and its join code. At brain start, with no account
 * session yet, this:
 *
 *   1. starts ADE's device sign-in (retried while the network comes up);
 *   2. joins: the server checks the code and answers a one-time sign-in link
 *      for the launch's account, which a headless Chromium here opens. When
 *      the page stops on something a person must confirm, it reports
 *      `needs_approval` and the caller shows one "Approve" tap. The whole
 *      wait stays inside the server's join window (`joinExpiresAt`); a brain
 *      that restarts inside it joins again with the same code. A join that
 *      lands while the server is still making this computer is asked again
 *      with a backoff (`join_not_ready`, up to 10 minutes);
 *   3. once signed in, reads the launch's facts, sets the repository up, and
 *      runs the launch through this brain's own launch pipeline
 *      (`chat.startLaunch`, parsed by `parseChatLaunchArgs` like every other
 *      entry) with the same launch id and lane id, so the lane is the same as
 *      one a desktop handed off;
 *   4. posts stage changes, one at a time and in order (a handful of writes
 *      per launch). The last one is retried with a backoff, and a later boot
 *      sends it when it still couldn't land.
 *
 * A chat whose provider isn't signed in here pauses before its start
 * (`waiting_for_sign_in`): this brain starts the provider's own sign-in for
 * a person on another screen (or names the key or ADE desktop step), reports
 * it, and goes on by itself once the provider can run. Messages the person
 * sent while the chat didn't exist are kept by the server; once the chat
 * started with the first one, each is claimed, sent once, and reported.
 *
 * Never a password and never a provider sign-in: the person's own account
 * approves the computer, and their providers come from the account vault.
 * The join code leaves this process's env as soon as it is read, so nothing
 * this brain starts inherits it. A server copy's fork, which can't be given
 * env, gets the two values in a one-time file instead (`takeCloudLaunch`).
 * A state file lets a restart go on where the last boot stopped.
 */

import fs from "node:fs";
import path from "node:path";
import type {
  CloudChatMessageSettings,
  CloudLaunchRecord,
  CloudLaunchStage,
  CloudLaunchStagesUpdate,
  CloudRemoteSignInStatus,
  CloudServerLaunchRequest,
} from "../../../../account-directory/src/cloud/contract";
import {
  cloudLaneColorOf,
  cloudSignInWaitMsFor,
  CLOUD_AUTOMATION_RUN_STAGE,
  CLOUD_LAUNCH_ENV,
  CLOUD_LAUNCH_JOIN_FILE,
  CLOUD_LAUNCH_MAX_STAGES,
} from "../../../../account-directory/src/cloud/contract";
import type { CloudProvider } from "../../../../desktop/src/main/services/adeCloud/cloudProvider";
import { parseChatLaunchArgs } from "../../../../desktop/src/main/services/chat/chatLaunchArgs";
import { HOST_INSTANCE_ENV } from "../sync/hostInstanceGuard";
import { saveCloudFiles, withAttachmentPaths } from "../cloudChats/cloudAttachmentFiles";
import type { ChatLaunchService } from "../../../../desktop/src/main/services/chat/chatLaunchService";
import { CloudApiError, type CloudApiClient } from "../../../../desktop/src/shared/cloudApiClient";
import type {
  ChatLaunchArgs,
  ChatLaunchEvent,
  ChatLaunchLaneConfig,
  ChatLaunchPhase,
  ChatLaunchSnapshot,
} from "../../../../desktop/src/shared/types";
import { isUuid } from "../../../../desktop/src/shared/uuid";
import type { ProjectRegistry } from "../projects/projectRegistry";
import type { AccountAuthService, AccountAuthStatus } from "./accountAuthService";
import type { HeadlessApprovalResult } from "./cloudHeadlessApproval";
import { deliverQueuedMessagesWithRetry, isFinalRefusal } from "./cloudLaunchMessages";
import { SIGN_IN_STAGE, waitForProviderSignIn, type ProviderReady } from "./cloudLaunchSignInWait";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { applyPickedChatSettings, type ApplyChatSettings } from "../cloudChats/queuedChatSettings";
import { resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import { isAdeCloudMac } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

export type CloudBootLaunchDeps = {
  launchId: string;
  joinCode: string | null;
  instanceId: string;
  stateFile: string;
  logger: Logger;
  /** The account server's typed client; its bearer is this brain's account token once signed in. */
  api: () => CloudApiClient | null;
  account: {
    isSignedIn: () => boolean;
    startDeviceLogin: () => Promise<{ sessionId: string; userCode: string; intervalSec: number; expiresAt: string }>;
    pollDeviceLogin: (sessionId: string) => Promise<{ status: "pending" | "slow_down" | "signed_in" | "expired" | "error"; intervalSec: number | null; message: string | null }>;
  };
  /** Opens the one-time link here; null when this computer has no headless browser. */
  approveHeadless: ((url: string, signal: AbortSignal) => Promise<HeadlessApprovalResult>) | null;
  /** Sets the GitHub repository up here with this computer's own Git sign-in (a partial clone where it can). */
  setUpProject: (originUrl: string) => Promise<{ projectId: string; rootPath: string }>;
  /**
   * Once the launch this boot set up has started its chat: fills the clone's
   * history in the background (`startPartialCloneBackfill`). Never awaited;
   * not run again after a restart. None on a DAEX Cloud Mac (`startCloudBootLaunch`).
   */
  fillCloneHistory?: (rootPath: string) => void;
  /** This brain's own launch pipeline in that project. */
  launches: (projectId: string) => Promise<{
    start: (args: ChatLaunchArgs) => Promise<ChatLaunchSnapshot>;
    get: (launchId: string) => Promise<ChatLaunchSnapshot | null>;
    subscribe: (listener: (event: ChatLaunchEvent) => void) => () => void;
  }>;
  /** Signed in: let ADE Cloud sleep this computer when idle (its brain keeps it awake while it works), and name this machine on the computer (`ade_machine_key`). */
  afterJoin?: () => Promise<void>;
  /** Holds the computer awake from the join to the hand-off (nothing on its busy list sees them). */
  hold?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Holds the computer awake for one named step, up to `ttlMs` (the provider sign-in wait outlasts `hold`'s limit). */
  holdFor?: <T>(reason: string, ttlMs: number, run: () => Promise<T>) => Promise<T>;
  /** Told when the provider sign-in wait begins and ends: the first remote work during it goes to the server at once. */
  onSignInWait?: (waiting: boolean) => void;
  /**
   * Resolves once the launch's chat ended its run (its turn finished, or it
   * stopped). For an automation's run (C9) the computer then reports the
   * `run` stage, and ADE Cloud saves its chats, pushes its work and frees it.
   */
  waitForChatEnd?: (projectId: string, sessionId: string) => Promise<{ ok: boolean; error?: string | null }>;
  /**
   * Whether the chat's provider can run here now: `missing` pauses the launch
   * for a sign-in; `unknown` goes on (the chat says so if it can't). Left
   * out, nothing pauses (`createProviderReady` builds it).
   */
  providerReady?: ProviderReady;
  /** The provider's own sign-in for a person on another screen (`ade providers sign-in --remote`). */
  remoteSignIn?: {
    /** `timeoutMs`: how long the provider's sign-in may run (the wait's own end), so its link holds for the whole wait. */
    start: (provider: string, options?: { timeoutMs?: number }) => Promise<CloudRemoteSignInStatus>;
    status: (jobId: string) => Promise<CloudRemoteSignInStatus>;
    /** Stops a sign-in the wait started, once the wait ends. Left out: it runs to its own timeout. */
    cancel?: (jobId: string) => Promise<void>;
  };
  /** Pulls the account vault now, so a key or a pass saved on another screen is read. */
  refreshVault?: () => Promise<void>;
  /** Sends one message to the launch's chat; `clientSendId` makes a retry a no-op. */
  sendChatMessage?: (
    projectId: string,
    sessionId: string,
    message: { text: string; clientSendId: string; attachments?: Array<{ path: string; type: "image" | "file" }>; compactFirst?: boolean },
  ) => Promise<void>;
  /**
   * Types a queued message at a restored CLI's prompt (`typeIntoAgentCliWhenFree`
   * with `holdUntilFree`): a CLI row takes no chat send.
   */
  typeIntoCli?: (projectId: string, sessionId: string, message: { text: string; clientMessageId: string }) => Promise<"delivered" | "held" | "deferred" | "ended">;
  /** Fork-continue: the person's picked settings, applied to the restored chat before its message (the queue's own apply). */
  applyChatSettings?: ApplyChatSettings;
  /**
   * Fork-continue (`continueChat`): restores the saved chat in its lane here,
   * with the same chat id (`cloudChatRestore.ts`). Left out, a continue
   * launch starts a new chat, as an older computer does.
   */
  continueChat?: (projectId: string, args: {
    fromMachineKey: string;
    chatId: string;
    laneId: string;
    modelId: string | null;
    /** The person's message; a restored CLI types it itself (`promptSent`). */
    prompt: string;
    clientMessageId: string;
    /** `cli`: the saved row is a CLI session copy. Left out (an older server): a chat, then a CLI. */
    kind?: "chat" | "cli";
  }) => Promise<{ sessionId: string; promptSent?: boolean }>;
  /**
   * A lane that comes back here (a new computer for a kept lane, or a continue)
   * gets its other saved chats back too (`restoreLaneChats`): their old computer
   * is gone, so they list under this one. Returns how many came back.
   */
  restoreLaneChats?: (projectId: string, args: { laneId: string; projectKey: string }) => Promise<number>;
  /**
   * Waits until the chat's running turn is over; false when it still runs at the
   * wait's limit. Claude takes a send during a turn and then fails that turn, so
   * a queued message goes only to an idle chat.
   */
  waitForChatIdle?: (projectId: string, sessionId: string) => Promise<boolean>;
  /**
   * Starts downloading the pinned tool of the agent the launch runs
   * (`launchAgentOf`) and returns at once, so it downloads while the
   * repository clones and the lane sets up. Never awaited.
   */
  prefetchAgentTools?: (agent: LaunchAgent) => void;
  sleep?: (ms: number) => Promise<void>;
};

/** The agent a server launch runs on this computer: a chat, or a CLI by its launch profile. */
export type LaunchAgent = { kind: "chat" | "cli"; provider: string };

/**
 * Which agent a server launch runs, from its facts: the chat's provider (a
 * continued CLI copy is that provider's CLI), or a CLI launch's profile from
 * the app's own args. Null for a lane alone (`ade lanes create --machine
 * cloud`) and a shell.
 */
export function launchAgentOf(request: CloudServerLaunchRequest): LaunchAgent | null {
  const provider = request.chat?.provider?.trim();
  if (provider) return { kind: request.continueChat?.kind === "cli" ? "cli" : "chat", provider };
  const base = request.launch && typeof request.launch === "object" ? request.launch : null;
  const profile = typeof base?.provider === "string" ? base.provider.trim() : "";
  if (request.kind === "lane" && base?.kind === "cli" && profile && profile !== "shell") return { kind: "cli", provider: profile };
  return null;
}

type BootState = {
  launchId: string;
  phase: "joining" | "handed_off" | "ended";
  projectId?: string | null;
  /** A setup failure's last report that never landed: a later boot sends it before anything else. */
  unsent?: CloudLaunchStagesUpdate | null;
  /**
   * The last report that landed, by its shape (phase, then each stage's id,
   * status and detail). A failed launch is followed across boots (a Retry on
   * this computer goes on after a restart its disk grow brings), and a boot
   * doesn't send the same failure again.
   */
  reported?: string | null;
  /** The chat whose queued messages aren't all sent yet: a later boot sends them. */
  messagesOwed?: { sessionId: string; kind?: "cli" } | null;
  /** Fork-continue: the restored chat, named in the launch's report once the lane is done. */
  continuedSessionId?: string | null;
  /** `cli`: the restored row is a CLI, so its queued messages are typed at its prompt. */
  continuedKind?: "cli" | null;
  /**
   * Fork-continue still to do: `follow` restores the chat once the lane's
   * launch completes, then sends the person's message. Kept until the restore
   * is done, so a restart does it then.
   */
  continueChat?: PendingContinue | null;
  /** A lane that came back: its other saved chats come back once it is ready. Kept until done, so a restart does it then. */
  laneChatsOwed?: { laneId: string; projectKey: string } | null;
};

/** A fork-continue `follow` runs when the lane is ready (`BootState.continueChat`). */
type PendingContinue = {
  fromMachineKey: string;
  chatId: string;
  /** The launch's lane id; the launch's own `laneId` wins when it has one. */
  laneId: string;
  modelId: string | null;
  kind: "chat" | "cli" | null;
  /** The person's message as typed. */
  text: string;
  /** The same id as the person's send, so a retry is the same message. */
  clientMessageId: string;
  attachments: Array<{ path: string; type: "image" | "file" }>;
  /** The person's picked settings (a chat only, never a CLI); applied once the chat is restored. */
  settings?: CloudChatMessageSettings;
};

/** A just-booted computer's device sign-in is tried this many times (each one retries the network itself). */
const JOIN_ATTEMPTS = 3;
/** A device sign-in a person still has to approve: asked again this often, each a fresh 10-minute code, never past the join window. */
const APPROVAL_ROUNDS = 6;
/** The join's refusals a fresh device sign-in can get past (the code was given back, or the server was busy). */
const JOIN_RETRY_CODES: ReadonlySet<string> = new Set(["expired", "not_found", "already_used", "unavailable", "network", "timeout"]);
/** The server is still making this computer (its create answer was lost): asked again with a backoff, this long at most. */
const JOIN_NOT_READY_CODE = "join_not_ready";
const JOIN_NOT_READY_MAX_MS = 10 * 60_000;
const JOIN_NOT_READY_FIRST_DELAY_MS = 5_000;
const JOIN_NOT_READY_MAX_DELAY_MS = 60_000;
/** A device sign-in with less time left than this is replaced before it is named in a join. */
const LOGIN_MIN_LEFT_MS = 2 * 60_000;
/** The last stage report (`done` or `failed`) is sent this many times before a later boot is left to send it. */
const TERMINAL_REPORT_ATTEMPTS = 4;
const TERMINAL_REPORT_FIRST_DELAY_MS = 2_000;
/** The needs-approval report's refusals that end the wait: the join window closed, or the launch did. */
const JOIN_OVER_CODES: ReadonlySet<string> = new Set(["join_expired", "launch_closed", "join_refused"]);
const TERMINAL: ReadonlySet<ChatLaunchPhase> = new Set(["completed", "failed", "cancelled"]);
/** What the server records for the brain's own phase; every other phase is `running`. */
const REPORTED_STATE: Partial<Record<ChatLaunchPhase, NonNullable<CloudLaunchStagesUpdate["state"]>>> = {
  completed: "done",
  failed: "failed",
  // A person stopped it in this computer's own ADE: the caller shows it ended.
  cancelled: "failed",
};
const STOPPED_ON_COMPUTER = "The launch was stopped on the computer.";

/** Sends one stage report; true once it is settled (stored, or refused for good), false when it couldn't reach the server. */
export type ReportStages = (update: CloudLaunchStagesUpdate) => Promise<boolean>;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function readState(file: string, logger: Logger): BootState | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    // No file yet is a first boot.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn("cloud_boot_launch.state_unreadable", { error: errorText(error) });
    return null;
  }
  try {
    const parsed = JSON.parse(text) as BootState;
    return parsed && typeof parsed.launchId === "string" ? parsed : null;
  } catch (error) {
    logger.warn("cloud_boot_launch.state_unreadable", { error: errorText(error) });
    return null;
  }
}

function writeState(file: string, state: BootState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state)}\n`, { mode: 0o600 });
}

/** The two env values, taken out of this process's env so nothing it starts inherits the code. */
function takeCloudLaunchEnv(env: NodeJS.ProcessEnv = process.env): { launchId: string; joinCode: string | null } | null {
  const launchId = env[CLOUD_LAUNCH_ENV.launchId]?.trim().toLowerCase() ?? "";
  const joinCode = env[CLOUD_LAUNCH_ENV.join]?.trim() || null;
  delete env[CLOUD_LAUNCH_ENV.join];
  delete env[CLOUD_LAUNCH_ENV.launchId];
  return isUuid(launchId) ? { launchId, joinCode } : null;
}

/** The env launch a join file replaced (`takeCloudLaunch`), under `$ADE_HOME`: left alone at every later start. */
const REPLACED_ENV_LAUNCH_FILE = "cloud/launch-env-replaced";

/** The join file's two values; the file is gone once this returns, read or not. */
function takeCloudLaunchJoinFile(adeDir: string, logger: Logger): { launchId: string; joinCode: string } | null {
  const file = path.join(adeDir, CLOUD_LAUNCH_JOIN_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn("cloud_boot_launch.join_file_unreadable", { error: errorText(error) });
    return null;
  }
  // Gone before anything else: the code lives on only in this process's memory.
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    logger.warn("cloud_boot_launch.join_file_left", { error: errorText(error) });
  }
  try {
    const parsed = JSON.parse(text) as { launchId?: unknown; join?: unknown };
    const launchId = typeof parsed.launchId === "string" ? parsed.launchId.trim().toLowerCase() : "";
    const joinCode = typeof parsed.join === "string" ? parsed.join.trim() : "";
    if (isUuid(launchId) && joinCode) return { launchId, joinCode };
  } catch {
    // Read as unreadable below; the text holds the code, so it is never logged.
  }
  logger.warn("cloud_boot_launch.join_file_unreadable", { error: "not a launch" });
  return null;
}

function readReplacedEnvLaunch(adeDir: string): string | null {
  try {
    return fs.readFileSync(path.join(adeDir, REPLACED_ENV_LAUNCH_FILE), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * The launch a join file named, kept (without its code) under `$ADE_HOME`
 * once the file is gone, with the host it was read on: a brain that restarts
 * before the launch ended goes on with it. A copy of this computer (another
 * host) never takes it up.
 */
const TAKEN_FILE_LAUNCH_FILE = "cloud/launch-join-taken.json";
/** `runCloudBootLaunch`'s state, under `$ADE_HOME` (`startCloudBootLaunch`). */
const BOOT_STATE_FILE = "cloud/boot-launch.json";

function noteTakenFileLaunch(adeDir: string, launchId: string, env: NodeJS.ProcessEnv, logger: Logger): void {
  const host = env[HOST_INSTANCE_ENV]?.trim();
  if (!host) return;
  try {
    const noted = path.join(adeDir, TAKEN_FILE_LAUNCH_FILE);
    fs.mkdirSync(path.dirname(noted), { recursive: true });
    fs.writeFileSync(noted, JSON.stringify({ launchId, host }), { mode: 0o600 });
  } catch (error) {
    logger.warn("cloud_boot_launch.file_launch_note_failed", { error: errorText(error) });
  }
}

/** The launch a join file named on this host, while its boot hasn't ended; the note goes once it has, or on another host. */
function takenFileLaunch(adeDir: string, env: NodeJS.ProcessEnv, logger: Logger): string | null {
  const noted = path.join(adeDir, TAKEN_FILE_LAUNCH_FILE);
  let parsed: { launchId?: unknown; host?: unknown };
  try {
    parsed = JSON.parse(fs.readFileSync(noted, "utf8")) as typeof parsed;
  } catch {
    return null;
  }
  const launchId = typeof parsed.launchId === "string" && isUuid(parsed.launchId) ? parsed.launchId : null;
  const host = env[HOST_INSTANCE_ENV]?.trim();
  const boot = launchId ? readState(path.join(adeDir, BOOT_STATE_FILE), logger) : null;
  const ended = boot?.launchId === launchId && boot?.phase === "ended";
  if (!launchId || !host || parsed.host !== host || ended) {
    fs.rmSync(noted, { force: true });
    return null;
  }
  return launchId;
}

/**
 * The server launch this computer runs at brain start: the join file a
 * server copy handed it (`CLOUD_LAUNCH_JOIN_FILE`), else its env's
 * (`takeCloudLaunchEnv`; those leave this process's env either way).
 *
 * - The file is deleted as it is read, so the code then lives only in this
 *   process's memory, as the env's does.
 * - The file wins over the env: a copy's fork can carry its original's env,
 *   whose launch is spent and names the original. That env launch is noted
 *   and left alone at every later start, so a restart after the join never
 *   takes it up (its code would be refused anyway: it names another computer).
 * - A restart after the file was read and before its launch ended goes on
 *   with that launch, with no code: signed in, it reports the launch done;
 *   not signed in, it can't join, and the server hands the file again.
 */
export function takeCloudLaunch(adeDir: string, logger: Logger, env: NodeJS.ProcessEnv = process.env): { launchId: string; joinCode: string | null } | null {
  const fromEnv = takeCloudLaunchEnv(env);
  const fromFile = takeCloudLaunchJoinFile(adeDir, logger);
  if (fromFile) {
    noteTakenFileLaunch(adeDir, fromFile.launchId, env, logger);
    if (fromEnv && fromEnv.launchId !== fromFile.launchId) {
      try {
        const noted = path.join(adeDir, REPLACED_ENV_LAUNCH_FILE);
        fs.mkdirSync(path.dirname(noted), { recursive: true });
        fs.writeFileSync(noted, `${fromEnv.launchId}\n`, { mode: 0o600 });
      } catch (error) {
        logger.warn("cloud_boot_launch.env_launch_note_failed", { error: errorText(error) });
      }
    }
    logger.info("cloud_boot_launch.join_file_read", { launchId: fromFile.launchId, replacedEnvLaunch: fromEnv?.launchId ?? null });
    return fromFile;
  }
  const envLaunch = fromEnv && readReplacedEnvLaunch(adeDir) === fromEnv.launchId ? null : fromEnv;
  if (fromEnv && !envLaunch) logger.info("cloud_boot_launch.env_launch_replaced", { launchId: fromEnv.launchId });
  if (envLaunch) return envLaunch;
  const taken = takenFileLaunch(adeDir, env, logger);
  if (taken) logger.info("cloud_boot_launch.file_launch_resumed", { launchId: taken });
  return taken ? { launchId: taken, joinCode: null } : null;
}

const doneStage = (id: string, detail: string | null = null): CloudLaunchStage => ({ id, status: "done", detail });

/** The brain's stage rows as the server keeps them. */
function stagesOf(snapshot: ChatLaunchSnapshot): CloudLaunchStage[] {
  return snapshot.stages.map((stage) => ({ id: stage.id, status: stage.status, detail: stage.detail, error: stage.error }));
}

/** A delivery round that couldn't reach the server is tried again this much later, at most this many times. */
const OWED_MESSAGE_ROUND_MS = 2 * 60_000;
const OWED_MESSAGE_ROUNDS = 15;

/**
 * What a report says, for "has it changed": the phase and each stage's id
 * and status, plus a running stage's detail (a disk grow says "growing it to
 * N GB" there, for the phone and MCP). Never progress: a detail changes only
 * when a stage's step does, a handful of writes per launch.
 */
function reportShapeOf(phase: ChatLaunchPhase, stages: CloudLaunchStage[]): string {
  return `${phase}|${stages.map((stage) => `${stage.id}:${stage.status}${stage.status === "running" ? `:${stage.detail ?? ""}` : ""}`).join(",")}`;
}

/**
 * The lane recipe: always from the pushed copy of its branch, as every ADE
 * Cloud lane starts. A name from the prompt (`autoName`) is renamed with the AI
 * name, the lane and its branch, as a lane on the person's own computer is.
 */
function laneConfigOf(request: CloudServerLaunchRequest): ChatLaunchLaneConfig {
  // The app's pick for the lane's color; none (an older app, the web): the lane service picks one from the lane id.
  const color = cloudLaneColorOf(request.lane.color);
  if (request.lane.existingBranch) return { mode: "existing", branchRef: request.lane.existingBranch, ...(color ? { color } : {}) };
  return {
    mode: "new",
    start: request.lane.from ? { from: "branch", branch: request.lane.from, on: "remote" } : { from: "default", on: "remote" },
    ...(request.lane.autoName === true ? { autoName: true } : {}),
    ...(color ? { color } : {}),
  };
}

/**
 * The launch as `chat.startLaunch`'s raw payload, before `parseChatLaunchArgs`
 * checks it as it checks every other entry's. A launch from an ADE app
 * carries its own args (`request.launch`): they are the base, so its plan
 * mode, permission modes, lane template and the rest carry. The facts win
 * over them where both say something: the ids, names and kind, the lane's
 * start (always the pushed copy), the files this computer downloaded, and the
 * stages and clock of this launch.
 */
function launchPayloadOf(
  launchId: string,
  record: Pick<CloudLaunchRecord, "createdAt">,
  request: CloudServerLaunchRequest,
  attachments: Array<{ path: string; type: "image" | "file" }>,
  priorStages: CloudLaunchStage[],
): Record<string, unknown> {
  const chat = request.chat;
  const endedAt = new Date().toISOString();
  const base = request.launch && typeof request.launch === "object" ? request.launch : null;
  const baseChat = base?.chat && typeof base.chat === "object" ? base.chat as Record<string, unknown> : null;
  const baseMessage = baseChat?.message && typeof baseChat.message === "object" ? baseChat.message as Record<string, unknown> : null;
  const baseLane = base?.laneConfig && typeof base.laneConfig === "object" ? base.laneConfig as Record<string, unknown> : null;
  // Links need no download: they stay as the app sent them, after the files.
  const links = (list: unknown) => (Array.isArray(list) ? list : []).filter((entry) => entry && typeof entry === "object" && (entry as { type?: unknown }).type === "image-url");
  const facts = laneConfigOf(request);
  const laneConfig: Record<string, unknown> = baseLane
    ? {
        ...baseLane,
        mode: facts.mode,
        ...(facts.mode === "existing"
          ? { branchRef: facts.branchRef, start: null }
          : { start: { ...(baseLane.start && typeof baseLane.start === "object" ? baseLane.start : {}), ...facts.start } }),
        ...(facts.autoName ? { autoName: true } : { autoName: undefined }),
        ...(facts.color ? { color: facts.color } : {}),
      }
    : facts;
  const chatPayload = chat
    ? {
        chat: {
          create: {
            ...(baseChat?.create && typeof baseChat.create === "object" ? baseChat.create as Record<string, unknown> : {}),
            provider: chat.provider,
            model: chat.modelId,
            modelId: chat.modelId,
            ...(chat.effort ? { reasoningEffort: chat.effort } : {}),
            permissionMode: chat.permissions,
            ...(chat.fast ? { fastMode: true } : {}),
          },
          message: {
            ...(baseMessage ?? {}),
            text: chat.prompt,
            attachments: [...attachments, ...links(baseMessage?.attachments)],
          },
        },
      }
    : {};
  return {
    ...(base ?? {}),
    // A CLI launch reaches the server as the lane, with `cli` kept in the app's own args.
    kind: request.kind === "lane" && base?.kind === "cli" ? "cli" : request.kind,
    mode: "background",
    launchId,
    // The server's launch start: the card's total counts making the computer, the join and the clone too.
    ...(Number.isFinite(record.createdAt) ? { setupStartedAt: new Date(record.createdAt).toISOString() } : {}),
    laneId: request.lane.id,
    laneName: request.lane.name,
    prompt: chat?.prompt ?? (typeof base?.prompt === "string" ? base.prompt : ""),
    attachments: [...attachments, ...links(base?.attachments)],
    laneConfig,
    ...(chat ? { provider: chat.provider, modelId: chat.modelId } : {}),
    ...chatPayload,
    // Never a target again: this computer is the launch's.
    cloud: null,
    priorStages: priorStages.map((stage) => ({ id: stage.id, status: "done", endedAt, detail: stage.detail ?? null })),
  };
}

export async function runCloudBootLaunch(deps: CloudBootLaunchDeps): Promise<void> {
  const { launchId, logger } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const state = readState(deps.stateFile, logger);
  const known = state?.launchId === launchId ? state : null;
  // Messages a chat was still owed when the last boot stopped go first.
  if (known?.messagesOwed && known.projectId) await deliverOwedMessages(deps, known.projectId, known.messagesOwed, sleep);
  if (known?.phase === "ended") {
    // A setup failure whose report never landed: the caller (and an automation's run) still waits for it.
    if (known.unsent) {
      if (await reportFinal(stageReporter(deps), known.unsent, sleep)) {
        writeState(deps.stateFile, { launchId, phase: "ended", projectId: known.projectId ?? null });
        logger.info("cloud_boot_launch.final_report_resent", { launchId });
      } else {
        logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "resend" });
      }
      return;
    }
    // A restart after the hand-off: an automation's run may still owe its end.
    if (known.projectId) await reportAutomationRunEnd(deps, known.projectId);
    return;
  }
  const hold = deps.hold ?? (<T>(run: () => Promise<T>) => run());
  const report = stageReporter(deps);

  if (known?.phase === "handed_off" && known.projectId) {
    await follow(deps, known.projectId, report, known.reported ?? "");
    await reportAutomationRunEnd(deps, known.projectId);
    return;
  }

  // The folder this boot cloned into, for the history fill after the launch is set up.
  // Set inside `hold`'s callback, which TypeScript's narrowing does not follow.
  let setUpRoot = null as string | null;
  await hold(async () => {
    // Before the join, so a restart mid-sign-in finds a launch in progress here.
    writeState(deps.stateFile, { launchId, phase: "joining" });
    if (!deps.account.isSignedIn()) {
      const joined = await join(deps, sleep);
      if (!joined) return;
    }
    // Start afterJoin (identify + sleep setup + machine-key recording) so it
    // overlaps with `launchStatus` and `git clone` for chat/lane launches,
    // while `machine`/`bot` launches await it before reporting `done`.
    const afterJoinDone = (deps.afterJoin?.() ?? Promise.resolve()).catch((error: unknown) => {
      logger.warn("cloud_boot_launch.after_join_failed", { launchId, error: errorText(error) });
    });

    const api = deps.api();
    if (!api) {
      logger.warn("cloud_boot_launch.no_account_server", { launchId });
      await afterJoinDone;
      return;
    }
    const record = await api.launchStatus(launchId);
    if (record.kind === "machine" || record.kind === "bot") {
      // A computer with nothing on it (a move's new computer, a new one from
      // the phone) or a scout's own computer (its brain restores the scout
      // from the account copy): signed in and named on the computer above, it
      // is done. The server takes it from here; a launch left joining would be
      // failed and its computer deleted by the minute cron.
      await afterJoinDone;
      if (record.state === "cancelled" || record.state === "done" || record.state === "failed") {
        writeState(deps.stateFile, { launchId, phase: "ended" });
        return;
      }
      const update: CloudLaunchStagesUpdate = { state: "done", stages: [doneStage("computer"), doneStage("join")] };
      const landed = await reportFinal(report, update, sleep);
      if (!landed) logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "machine" });
      writeState(deps.stateFile, { launchId, phase: "ended", ...(landed ? {} : { unsent: update }) });
      return;
    }
    if (record.state === "cancelled" || record.state === "done" || !record.request) {
      await afterJoinDone;
      writeState(deps.stateFile, { launchId, phase: "ended" });
      return;
    }
    const request = record.request;
    // A new computer has no agent tools yet: the launch's own downloads now,
    // beside the clone and the setup, not inside the first turn.
    const agent = launchAgentOf(request);
    if (agent && deps.prefetchAgentTools) {
      try {
        deps.prefetchAgentTools(agent);
      } catch (error) {
        logger.warn("cloud_boot_launch.tools_prefetch_failed", { launchId, error: errorText(error) });
      }
    }
    const computerStage = doneStage("computer");
    const joinStage = doneStage("join");
    const repository = request.project.origin.replace(/^github\.com\//, "");
    await report({ state: "joined", stages: [computerStage, joinStage, { id: "clone", status: "running", detail: repository }] });

    let project: { projectId: string; rootPath: string };
    try {
      project = await deps.setUpProject(`https://${request.project.origin}.git`);
    } catch (error) {
      const raw = errorText(error);
      const sentence = /repository not found|authentication failed|could not read username|permission denied|access denied|returned error: 40[34]/i.test(raw)
        ? `The new computer can't read this repository. Check that ${BRAND.CLOUD_NAME} can sign in to GitHub for it, then start again.`
        : `${BRAND.NAME} couldn't clone the repository on the new computer.`;
      logger.warn("cloud_boot_launch.clone_failed", { launchId, error: raw });
      const update: CloudLaunchStagesUpdate = { state: "failed", stages: [computerStage, joinStage, { id: "clone", status: "failed", error: sentence }], error: sentence };
      const landed = await reportFinal(report, update, sleep);
      if (!landed) logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "clone_failed" });
      writeState(deps.stateFile, { launchId, phase: "ended", ...(landed ? {} : { unsent: update }) });
      return;
    }
    const cloneStage = doneStage("clone", repository);
    setUpRoot = project.rootPath;

    // Past the clone, anything that stops the hand-off is the launch's failure, reported as one.
    let pendingContinue: PendingContinue | null = null;
    // A lane that comes back (its branch is kept, or a chat of it continues) brings its other chats.
    const laneChatsOwed = deps.restoreLaneChats && (request.continueChat || request.lane.existingBranch)
      ? { laneId: request.lane.id, projectKey: request.project.origin }
      : null;
    try {
      const attachments = await saveCloudFiles(
        path.join(resolveProjectAdeDir(project.rootPath), "attachments", `launch-${launchId}`),
        request.chat?.attachments ?? [],
        (file) => api.readLaunchFile(launchId, file.fileId),
        "launch",
      );
      // A chat whose provider isn't signed in here waits for the person's sign-in first.
      const startStages = [computerStage, joinStage, cloneStage];
      if (request.chat && deps.providerReady) {
        const provider = request.chat.provider;
        // The wait can outlast `hold`'s limit: its own hold keeps the computer awake through it.
        // The server sets the length in the request it wrote (a cloud Mac waits 10 minutes, others 30).
        const waitMs = cloudSignInWaitMsFor(request);
        const signIn = async () => {
          deps.onSignInWait?.(true);
          try {
            return await waitForProviderSignIn(deps, provider, report, startStages, sleep, request.chat?.modelId ?? null, waitMs);
          } finally {
            deps.onSignInWait?.(false);
          }
        };
        const waited = await (deps.holdFor?.("provider_sign_in", waitMs + 10 * 60_000, signIn) ?? signIn());
        if (waited.kind === "cancelled") {
          writeState(deps.stateFile, { launchId, phase: "ended", projectId: project.projectId });
          return;
        }
        if (waited.kind === "failed") {
          // No `agent` row: nothing of the agent ran, so a cancel still deletes the computer.
          const update: CloudLaunchStagesUpdate = {
            state: "failed",
            stages: [...startStages, { id: SIGN_IN_STAGE, status: "failed", error: waited.error }],
            error: waited.error,
          };
          const landed = await reportFinal(report, update, sleep);
          if (!landed) logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "sign_in_failed" });
          writeState(deps.stateFile, { launchId, phase: "ended", projectId: project.projectId, ...(landed ? {} : { unsent: update }) });
          return;
        }
        if (waited.kind === "switched") {
          // The person moved the chat to a DAEX Free Model from the step: the same first message starts on it, here.
          request.chat = { ...request.chat, provider: waited.provider, modelId: waited.model, effort: null, fast: false };
          startStages.push(doneStage(SIGN_IN_STAGE, waited.provider));
        } else if (waited.waited) startStages.push(doneStage(SIGN_IN_STAGE, request.chat.provider));
      }
      // Fork-continue: the launch makes the lane only; the chat is the restored one, not a new one.
      // `follow` restores it once the lane is ready, so the setup's stages are reported meanwhile.
      const continuing = request.continueChat && request.chat && deps.continueChat ? request.continueChat : null;
      const payloadRequest: CloudServerLaunchRequest = continuing ? { ...request, kind: "lane", chat: undefined } : request;
      const args = parseChatLaunchArgs(launchPayloadOf(launchId, record, payloadRequest, attachments, startStages));
      const launches = await deps.launches(project.projectId);
      await launches.start(args);
      if (continuing && request.chat) {
        pendingContinue = {
          fromMachineKey: continuing.machineKey,
          chatId: continuing.chatId,
          laneId: request.lane.id,
          modelId: request.chat.modelId || null,
          kind: continuing.kind === "cli" ? "cli" : null,
          text: request.chat.prompt,
          clientMessageId: request.chat.messageId ?? launchId,
          attachments,
          ...(continuing.settings ? { settings: continuing.settings } : {}),
        };
      }
    } catch (error) {
      const raw = errorText(error);
      logger.warn("cloud_boot_launch.start_failed", { launchId, error: raw });
      // No `agent` row: nothing of the agent ran, so a cancel still deletes the computer.
      const sentence = `${BRAND.NAME} couldn't start the lane on the new computer: ${raw}`.slice(0, 400);
      const update: CloudLaunchStagesUpdate = { state: "failed", stages: [computerStage, joinStage, cloneStage], error: sentence };
      const landed = await reportFinal(report, update, sleep);
      if (!landed) logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "start_failed" });
      writeState(deps.stateFile, { launchId, phase: "ended", projectId: project.projectId, ...(landed ? {} : { unsent: update }) });
      return;
    }
    writeState(deps.stateFile, {
      launchId,
      phase: "handed_off",
      projectId: project.projectId,
      ...(pendingContinue ? { continueChat: pendingContinue } : {}),
      ...(laneChatsOwed ? { laneChatsOwed } : {}),
    });
    logger.info("cloud_boot_launch.handed_off", { launchId, projectId: project.projectId });
    await afterJoinDone;
  });

  const after = readState(deps.stateFile, logger);
  if (after?.launchId === launchId && after.phase === "handed_off" && after.projectId) {
    await follow(deps, after.projectId, report, after.reported ?? "");
    // The lane is set up and its chat started, so the fill never slows the first turn's setup.
    if (setUpRoot) {
      try {
        deps.fillCloneHistory?.(setUpRoot);
      } catch (error) {
        logger.warn("cloud_boot_launch.clone_history_fill_failed", { launchId, error: errorText(error) });
      }
    }
    await reportAutomationRunEnd(deps, after.projectId);
  }
}

/** Sends one stage update; true when it landed, or the server refused it for good. */
function stageReporter(deps: CloudBootLaunchDeps): ReportStages {
  const { launchId, logger } = deps;
  return async (update) => {
    const api = deps.api();
    if (!api) {
      logger.warn("cloud_boot_launch.report_failed", { launchId, error: "no account server" });
      return false;
    }
    try {
      await api.reportLaunchStages(launchId, update);
      return true;
    } catch (error) {
      // The server's own no (a closed or finished launch) is final: sending it again changes nothing.
      const final = isFinalRefusal(error);
      logger.warn("cloud_boot_launch.report_failed", { launchId, final, error: errorText(error) });
      return final;
    }
  };
}

/**
 * An automation's run (C9): once its chat ends, the computer says so with the
 * `run` stage, one write. Nobody watches an automation's chat, so this is how
 * ADE Cloud knows to save its chats, push its work and free the computer.
 * Any other launch, or a run already reported, writes nothing.
 */
async function reportAutomationRunEnd(deps: CloudBootLaunchDeps, projectId: string): Promise<void> {
  const { launchId, logger } = deps;
  const api = deps.api();
  if (!api || !deps.waitForChatEnd) return;
  const record = await api.launchStatus(launchId).catch((error: unknown) => {
    // Unread, the run would hold its computer until the server's stop limit: say why.
    logger.warn("cloud_boot_launch.automation_run_status_failed", { launchId, error: errorText(error) });
    return null;
  });
  if (!record || record.request?.madeBy?.kind !== "automation" || record.state !== "done" || !record.sessionId) return;
  if (record.stages.some((stage) => stage.id === CLOUD_AUTOMATION_RUN_STAGE && (stage.status === "done" || stage.status === "failed"))) return;
  const end = await deps.waitForChatEnd(projectId, record.sessionId).catch((error: unknown) => ({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  }));
  const runStage: CloudLaunchStage = { id: CLOUD_AUTOMATION_RUN_STAGE, status: end.ok ? "done" : "failed", error: end.ok ? null : end.error ?? "The run's chat stopped with an error." };
  const stages = [...record.stages.filter((stage) => stage.id !== CLOUD_AUTOMATION_RUN_STAGE).slice(-(CLOUD_LAUNCH_MAX_STAGES - 1)), runStage];
  // The launch is `done`, and a `done` launch takes only `done` again (launches.ts `handleStages`).
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const landed = await reportFinal(stageReporter(deps), { state: "done", stages, ...(end.ok ? {} : { error: runStage.error }) }, sleep);
  if (landed) logger.info("cloud_boot_launch.automation_run_ended", { launchId, ok: end.ok });
  else logger.warn("cloud_boot_launch.automation_run_end_report_failed", { launchId });
}

/**
 * Signs this computer in with its join code. True once signed in; false
 * when it can't (a code that isn't valid any more, the join window closed,
 * or no account server).
 */
async function join(deps: CloudBootLaunchDeps, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const { launchId, instanceId, logger } = deps;
  const api = deps.api();
  const joinCode = deps.joinCode;
  if (!api || !joinCode) {
    logger.warn("cloud_boot_launch.cannot_join", { launchId, hasCode: Boolean(joinCode) });
    return false;
  }
  // The server's join window; unknown until its first answer.
  let joinEnds = Number.POSITIVE_INFINITY;
  const windowOpen = () => Date.now() < joinEnds;
  // Kept across a `join_not_ready` wait while it has time left, so the wait doesn't start a sign-in per ask.
  let pending: Awaited<ReturnType<CloudBootLaunchDeps["account"]["startDeviceLogin"]>> | null = null;
  let notReadySince: number | null = null;
  let notReadyDelay = JOIN_NOT_READY_FIRST_DELAY_MS;
  for (let attempt = 1; attempt <= JOIN_ATTEMPTS && windowOpen(); attempt += 1) {
    let login: Awaited<ReturnType<CloudBootLaunchDeps["account"]["startDeviceLogin"]>>;
    let url: string;
    try {
      login = pending && Date.parse(pending.expiresAt) - Date.now() > LOGIN_MIN_LEFT_MS ? pending : await deps.account.startDeviceLogin();
      pending = login;
      const answer = await api.joinLaunch(launchId, instanceId, { nonce: joinCode, userCode: login.userCode });
      if (typeof answer.joinExpiresAt === "number") joinEnds = answer.joinExpiresAt;
      if (!("url" in answer)) throw new Error("The account server answered the join without a link.");
      url = answer.url;
    } catch (error) {
      const code = error instanceof CloudApiError ? error.code : "unknown";
      if (code === JOIN_NOT_READY_CODE) {
        // The server is still making this computer: not a failed attempt, asked again with a backoff, for a bounded time.
        notReadySince ??= Date.now();
        if (Date.now() - notReadySince < JOIN_NOT_READY_MAX_MS) {
          logger.info("cloud_boot_launch.join_not_ready", { launchId, waitMs: notReadyDelay });
          await sleep(notReadyDelay);
          notReadyDelay = Math.min(notReadyDelay * 2, JOIN_NOT_READY_MAX_DELAY_MS);
          attempt -= 1;
          continue;
        }
        logger.warn("cloud_boot_launch.join_never_ready", { launchId, waitedMs: Date.now() - notReadySince });
        return false;
      }
      logger.warn("cloud_boot_launch.join_refused", { launchId, attempt, code, error: errorText(error) });
      // A refused join gets a fresh device sign-in next time (its code may have been given back or spent).
      pending = null;
      // A network still coming up (`unknown`: the device sign-in itself), or a link that couldn't be minted.
      if (code === "unknown" || JOIN_RETRY_CODES.has(code)) {
        await sleep(3_000);
        continue;
      }
      return false;
    }
    pending = null;
    const controller = new AbortController();
    const opened: HeadlessApprovalResult = deps.approveHeadless
      ? await deps.approveHeadless(url, controller.signal).catch((error: unknown) => {
          logger.warn("cloud_boot_launch.headless_approval_failed", { launchId, error: errorText(error) });
          return "closed" as const;
        })
      : "closed";
    logger.info("cloud_boot_launch.headless_approval", { launchId, result: opened });
    if (opened === "signed_in" && await waitSignedIn(deps, login, joinEnds, sleep, true)) return true;
    // A person has to confirm: one tap in their own browser, a fresh code each 10 minutes, inside the join window.
    // The join's own sign-in link claimed the first code, and an approval page refuses a claimed code ("Sign-in
    // already started"), so the person gets a fresh one from the first round on.
    let current = login;
    try {
      current = await deps.account.startDeviceLogin();
    } catch (error) {
      logger.warn("cloud_boot_launch.device_login_failed", { launchId, error: errorText(error) });
    }
    for (let round = 0; round < APPROVAL_ROUNDS && windowOpen(); round += 1) {
      try {
        const answer = await api.joinLaunch(launchId, instanceId, { nonce: joinCode, needsApproval: true, userCode: current.userCode });
        if (typeof answer.joinExpiresAt === "number") joinEnds = answer.joinExpiresAt;
      } catch (error) {
        const code = error instanceof CloudApiError ? error.code : "unknown";
        logger.warn("cloud_boot_launch.needs_approval_failed", { launchId, code, error: errorText(error) });
        if (JOIN_OVER_CODES.has(code)) return deps.account.isSignedIn();
      }
      if (await waitSignedIn(deps, current, joinEnds, sleep)) return true;
      if (deps.account.isSignedIn()) return true;
      if (!windowOpen()) break;
      try {
        current = await deps.account.startDeviceLogin();
      } catch (error) {
        logger.warn("cloud_boot_launch.device_login_failed", { launchId, error: errorText(error) });
        await sleep(3_000);
      }
    }
    return deps.account.isSignedIn();
  }
  if (!windowOpen()) logger.warn("cloud_boot_launch.join_window_closed", { launchId });
  return deps.account.isSignedIn();
}

/** Polls one device sign-in until it ends or the join window closes; true when this computer is signed in. */
async function waitSignedIn(
  deps: CloudBootLaunchDeps,
  login: { sessionId: string; intervalSec: number; expiresAt: string },
  joinEnds: number,
  sleep: (ms: number) => Promise<void>,
  immediate = false,
): Promise<boolean> {
  let interval = Math.max(2, login.intervalSec);
  const until = Math.min(Date.parse(login.expiresAt) || Date.now() + 10 * 60_000, joinEnds);
  let skipNextSleep = immediate;
  while (Date.now() < until) {
    if (skipNextSleep) skipNextSleep = false;
    else await sleep(interval * 1_000);
    let polled: Awaited<ReturnType<CloudBootLaunchDeps["account"]["pollDeviceLogin"]>>;
    try {
      polled = await deps.account.pollDeviceLogin(login.sessionId);
    } catch (error) {
      deps.logger.warn("cloud_boot_launch.poll_failed", { launchId: deps.launchId, error: errorText(error) });
      continue;
    }
    if (polled.status === "signed_in") return true;
    if (polled.status === "expired" || polled.status === "error") return deps.account.isSignedIn();
    if (polled.intervalSec) interval = Math.max(2, polled.intervalSec);
  }
  return deps.account.isSignedIn();
}

/**
 * A launch's last report (`done` or `failed`): nothing else writes the launch
 * after it, so a blip is retried with a backoff. True once it settled.
 */
async function reportFinal(report: ReportStages, update: CloudLaunchStagesUpdate, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  let delay = TERMINAL_REPORT_FIRST_DELAY_MS;
  for (let attempt = 1; attempt <= TERMINAL_REPORT_ATTEMPTS; attempt += 1) {
    if (await report(update)) return true;
    if (attempt < TERMINAL_REPORT_ATTEMPTS) {
      await sleep(delay);
      delay *= 2;
    }
  }
  return false;
}

/**
 * Sends a chat's queued messages, tried again with a backoff; once all are
 * sent, the state file stops naming them. True when nothing is left.
 */
async function deliverOwedMessages(deps: CloudBootLaunchDeps, projectId: string, owed: { sessionId: string; kind?: "cli" }, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const done = await deliverQueuedMessagesWithRetry(deps, projectId, owed, sleep).catch((error: unknown) => {
    deps.logger.warn("cloud_boot_launch.messages_failed", { launchId: deps.launchId, error: errorText(error) });
    return false;
  });
  if (!done) return false;
  const current = readState(deps.stateFile, deps.logger);
  if (current?.launchId === deps.launchId && current.messagesOwed) {
    const { messagesOwed: _sent, ...rest } = current;
    writeState(deps.stateFile, rest);
  }
  return true;
}

/**
 * Reports the brain's own launch until it ends: a write when a stage's status
 * (or a running stage's detail) changes or the launch ends, never on a timer,
 * one after another so a later write never lands before an earlier one. A
 * failed launch is followed on, here and after a restart (opening its
 * project at boot): a Retry on this computer, and the restart a disk grow
 * brings it, go on and are reported with nobody watching.
 */
async function follow(
  deps: CloudBootLaunchDeps,
  projectId: string,
  report: ReportStages,
  reported: string,
): Promise<void> {
  const { launchId, logger } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const launches = await deps.launches(projectId);
  let last = reported;
  // A failure's shape is saved so a restart doesn't report it twice; once a Retry reports a
  // new attempt it's cleared, or a restart that fails the same step again would match it
  // (the shape leaves out errors and times) and never be reported.
  let savedFailure = reported !== "";
  // The person's queued messages go once the server knows the chat (it then takes no more of them).
  // Until all are sent the state file names the chat, so a restart sends the rest.
  const followed = readState(deps.stateFile, logger);
  let owed = followed?.messagesOwed ?? null;
  // Fork-continue: the chat is the restored one, not one the launch made.
  const ours = followed?.launchId === launchId ? followed : null;
  let continued = ours?.continuedSessionId ?? null;
  let continuedKind = ours?.continuedKind ?? null;
  let pendingContinue = continued ? null : ours?.continueChat ?? null;
  let laneChatsOwed = ours?.laneChatsOwed ?? null;
  const chatOf = (snapshot: ChatLaunchSnapshot): string | null =>
    snapshot.sessionCreated && snapshot.sessionId ? snapshot.sessionId : snapshot.phase === "completed" ? continued : null;
  const save = (state: BootState) => writeState(deps.stateFile, {
    ...state,
    ...(owed ? { messagesOwed: owed } : {}),
    ...(continued ? { continuedSessionId: continued } : {}),
    ...(continued && continuedKind ? { continuedKind } : {}),
    ...(pendingContinue ? { continueChat: pendingContinue } : {}),
    ...(laneChatsOwed ? { laneChatsOwed } : {}),
  });
  /**
   * The lane is ready: restore the saved chat here with its own id, then send
   * the person's message. A restore that ran before (a restart after it) is
   * found again by the restore and the message's id, so nothing doubles.
   * Null when done; else the sentence the launch fails with.
   */
  const continueNow = async (snapshot: ChatLaunchSnapshot, pending: PendingContinue): Promise<string | null> => {
    if (!deps.continueChat) return `This computer's ${BRAND.NAME} can't continue a saved chat.`;
    try {
      const restored = await deps.continueChat(projectId, {
        fromMachineKey: pending.fromMachineKey,
        chatId: pending.chatId,
        laneId: snapshot.laneId || pending.laneId,
        modelId: pending.modelId,
        prompt: withAttachmentPaths(pending.text, pending.attachments),
        clientMessageId: pending.clientMessageId,
        ...(pending.kind === "cli" ? { kind: "cli" as const } : {}),
      });
      if (!restored.promptSent) {
        // "Compact first" goes with this send only; the rest are the chat's settings. A refused setting never
        // loses the message, unless it changed the chat's access level (`applyPickedChatSettings`): then the
        // continue fails with that sentence and the message is not sent.
        const { compactFirst } = pending.kind === "cli"
          ? {}
          : await applyPickedChatSettings({
            apply: deps.applyChatSettings,
            projectId,
            sessionId: restored.sessionId,
            settings: pending.settings,
            modelId: pending.modelId,
            modelAloneApplies: false,
            logger,
            logEvent: "cloud_boot_launch.continue_settings_failed",
            logMeta: { launchId },
          });
        await deps.sendChatMessage?.(projectId, restored.sessionId, {
          text: pending.text,
          clientSendId: pending.clientMessageId,
          ...(pending.attachments.length ? { attachments: pending.attachments } : {}),
          ...(compactFirst !== undefined ? { compactFirst } : {}),
        });
      }
      continued = restored.sessionId;
      continuedKind = pending.kind === "cli" ? "cli" : null;
      pendingContinue = null;
      save({ launchId, phase: "handed_off", projectId });
      logger.info("cloud_boot_launch.chat_continued", { launchId });
      return null;
    } catch (error) {
      const raw = errorText(error);
      logger.warn("cloud_boot_launch.continue_failed", { launchId, error: raw });
      return `${BRAND.NAME} couldn't continue the chat on the new computer: ${raw}`.slice(0, 400);
    }
  };
  let delivery: Promise<void> | null = null;
  let messagesSent = false;
  let deliveryRounds = 0;
  const sendQueued = (snapshot: ChatLaunchSnapshot): void => {
    // Only once the launch is done: the chat exists and has its opening message, so a queued one
    // can't go first (or meet the opening turn still starting).
    const sessionId = chatOf(snapshot);
    if (messagesSent || delivery || !sessionId || snapshot.phase !== "completed") return;
    // A restored CLI keeps its kind: its messages are typed, never sent as a chat's.
    owed = sessionId === continued && continuedKind === "cli" ? { sessionId, kind: "cli" } : { sessionId };
    const current = readState(deps.stateFile, logger);
    if (current?.launchId === launchId) save(current);
    delivery = deliverOwedMessages(deps, projectId, owed, sleep).then((done) => {
      delivery = null;
      if (done) {
        owed = null;
        messagesSent = true;
        return;
      }
      // Not all sent: tried again here a while later (also after the launch ended, so a
      // server that was down doesn't need another event), a few times; a later boot tries too.
      if (deliveryRounds >= OWED_MESSAGE_ROUNDS) return;
      deliveryRounds += 1;
      const timer = setTimeout(() => sendQueued(snapshot), OWED_MESSAGE_ROUND_MS);
      timer.unref?.();
    });
  };
  const send = async (snapshot: ChatLaunchSnapshot): Promise<boolean> => {
    const stages = stagesOf(snapshot);
    if (snapshot.phase === "completed" && pendingContinue) {
      const failure = await continueNow(snapshot, pendingContinue);
      if (failure) {
        // The lane is there, but the chat isn't: the launch failed, and the person sends again.
        pendingContinue = null;
        const update: CloudLaunchStagesUpdate = { state: "failed", stages, error: failure };
        const landed = await reportFinal(report, update, sleep);
        if (!landed) logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: "continue_failed" });
        save({ launchId, phase: "ended", projectId, ...(landed ? {} : { unsent: update }) });
        return true;
      }
    }
    // After the continued chat (its copy is here by then, so it isn't restored twice). A failure never fails the launch.
    if (snapshot.phase === "completed" && laneChatsOwed) {
      const owed = laneChatsOwed;
      try {
        const count = await deps.restoreLaneChats?.(projectId, { laneId: snapshot.laneId || owed.laneId, projectKey: owed.projectKey }) ?? 0;
        logger.info("cloud_boot_launch.lane_chats_restored", { launchId, count });
      } catch (error) {
        logger.warn("cloud_boot_launch.lane_chats_restore_failed", { launchId, error: errorText(error) });
      }
      laneChatsOwed = null;
      save({ launchId, phase: "handed_off", projectId });
    }
    const terminal = TERMINAL.has(snapshot.phase);
    // The chat's creation is part of the shape, so the report that names the chat goes even with no stage change.
    const chatId = chatOf(snapshot);
    const shape = `${reportShapeOf(snapshot.phase, stages)}${chatId ? "|chat" : ""}`;
    if (shape === last) return terminal;
    last = shape;
    const error = snapshot.phase === "cancelled" ? STOPPED_ON_COMPUTER : snapshot.phase === "failed" ? snapshot.error : null;
    const update: CloudLaunchStagesUpdate = {
      state: REPORTED_STATE[snapshot.phase] ?? "running",
      stages,
      // Named only once the chat exists: the server then marks the first message sent and takes no more.
      ...(chatId ? { sessionId: chatId } : {}),
      ...(error ? { error } : {}),
    };
    if (!terminal) {
      if (await report(update)) sendQueued(snapshot);
      if (savedFailure) {
        save({ launchId, phase: "handed_off", projectId });
        savedFailure = false;
      }
      return false;
    }
    if (await reportFinal(report, update, sleep)) {
      sendQueued(snapshot);
      // Failed: followed on after a restart too, for a Retry (one launch's state file, one write).
      save(snapshot.phase === "failed"
        ? { launchId, phase: "handed_off", projectId, reported: shape }
        : { launchId, phase: "ended", projectId });
      savedFailure = snapshot.phase === "failed";
      return true;
    }
    // Still unsent: the state stays `handed_off`, so the next boot follows the
    // launch again and sends it (and a later change here sends it too).
    last = "";
    logger.warn("cloud_boot_launch.final_report_unsent", { launchId, phase: snapshot.phase });
    save({ launchId, phase: "handed_off", projectId });
    savedFailure = false;
    return true;
  };
  await new Promise<void>((resolve) => {
    let ended = false;
    let unsubscribe: (() => void) | null = null;
    let queue: Promise<void> = Promise.resolve();
    const end = () => {
      if (ended) return;
      ended = true;
      unsubscribe?.();
      // Queued messages on their way finish first (the state file still names any left).
      void Promise.resolve(delivery).then(() => resolve());
    };
    /** The launch is gone here (removed, or expired after it failed): nothing more to follow at a later boot. */
    const gone = () => {
      if (ended) return;
      queue = queue.then(() => {
        const current = readState(deps.stateFile, logger);
        if (current?.launchId === launchId && current.phase === "handed_off" && !current.unsent) {
          save({ launchId, phase: "ended", projectId });
        }
      }).catch((error: unknown) => logger.warn("cloud_boot_launch.state_write_failed", { launchId, error: errorText(error) }));
      void queue.then(end);
    };
    // A failed launch waits for a retry on this computer; it is reported once and followed on.
    const onSnapshot = (snapshot: ChatLaunchSnapshot) => {
      queue = queue.then(() => send(snapshot)).then(
        (terminal) => {
          if (terminal && snapshot.phase !== "failed") end();
        },
        (error: unknown) => logger.warn("cloud_boot_launch.follow_report_failed", { launchId, error: errorText(error) }),
      );
    };
    unsubscribe = launches.subscribe((event) => {
      if (event.type === "launch-updated" && event.launch.launchId === launchId) onSnapshot(event.launch);
      if (event.type === "launch-removed" && event.launchId === launchId) gone();
    });
    launches.get(launchId).then(
      (snapshot) => {
        if (snapshot) onSnapshot(snapshot);
        else gone();
      },
      (error: unknown) => {
        logger.warn("cloud_boot_launch.follow_read_failed", { launchId, error: errorText(error) });
        end();
      },
    );
  });
}

type HoldCloudWork = <T>(reason: string, ttlMs: number, run: () => Promise<T>) => Promise<T>;

/** What the brain hands a server launch at start (`runServe`). */
export type CloudBootLaunchHost = {
  cloudInstanceId: string;
  /** `$ADE_HOME` and its secrets folder. */
  adeDir: string;
  secretsDir: string;
  logger: Logger;
  account: AccountAuthService;
  /**
   * The computer signed in during this launch. The brain identifies the
   * account at process start, which is before this sign-in, so without this
   * the computer stays an anonymous install until the next start.
   */
  onAccountSignedIn?: (status: AccountAuthStatus) => void;
  directoryBaseUrl: () => string | null;
  /** The Clerk issuer this machine signs in with (`CLERK_ISSUER`); its join link must be on its hosts. */
  clerkIssuer: () => string;
  projectRegistry: ProjectRegistry;
  /** The launch pipeline of one project's runtime, once its scope is open. */
  chatLaunchService: (projectId: string) => Promise<Pick<ChatLaunchService, "start" | "get" | "subscribe"> | null | undefined>;
  /** This brain's ADE Cloud client (`cloudBrainAccess`). */
  cloudClient: () => Promise<CloudProvider | null>;
  holdCloudWork: HoldCloudWork | null;
  /** Told when the provider sign-in wait begins and ends (`CloudComputerRest.noteSignInWait`). */
  onSignInWait?: (waiting: boolean) => void;
  /** An automation's run (C9): resolves when the run's chat ends (`CloudBootLaunchDeps.waitForChatEnd`). */
  waitForChatEnd?: CloudBootLaunchDeps["waitForChatEnd"];
  /** A chat whose provider isn't signed in waits for the person's sign-in (`CloudBootLaunchDeps`). */
  providerReady?: CloudBootLaunchDeps["providerReady"];
  remoteSignIn?: CloudBootLaunchDeps["remoteSignIn"];
  refreshVault?: CloudBootLaunchDeps["refreshVault"];
  /** The person's queued messages reach the chat through it. */
  sendChatMessage?: CloudBootLaunchDeps["sendChatMessage"];
  applyChatSettings?: CloudBootLaunchDeps["applyChatSettings"];
  waitForChatIdle?: CloudBootLaunchDeps["waitForChatIdle"];
  typeIntoCli?: CloudBootLaunchDeps["typeIntoCli"];
  /** Fork-continue: restores the saved chat here (`cloudChatRestore.ts`). */
  continueChat?: CloudBootLaunchDeps["continueChat"];
  /** A lane that came back: its other saved chats come back here (`restoreLaneChats`). */
  restoreLaneChats?: CloudBootLaunchDeps["restoreLaneChats"];
};

/**
 * Reads this machine's key from the relay identity file, or "" while there is
 * none yet. Read by hand on purpose, not through `createSyncCloudRelayStore`:
 * the store mints a key on its first read when the file is missing, and this
 * poll must only ever see the key the signed-in brain registers. The same
 * read as the desktop's join over exec (`cloudMachineCreator.ts`).
 */
function readRelayMachineKey(secretsDir: string, logger: Logger): string {
  let text: string;
  try {
    text = fs.readFileSync(path.join(secretsDir, "sync-cloud-relay.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn("cloud_boot_launch.machine_key_unreadable", { error: errorText(error) });
    return "";
  }
  try {
    const relay = JSON.parse(text) as { machineKey?: unknown; config?: { machineKey?: unknown } };
    const value = relay.config?.machineKey ?? relay.machineKey;
    return typeof value === "string" ? value.trim() : "";
  } catch (error) {
    // Mid-write: the next read gets it.
    logger.warn("cloud_boot_launch.machine_key_unreadable", { error: errorText(error) });
    return "";
  }
}

/**
 * A server launch on this cloud computer (C6): the launch the server named in
 * this computer's env, wired to the brain's own services. Runs in the
 * background; nothing awaits it, and a failure is logged.
 */
export function startCloudBootLaunch(launchEnv: { launchId: string; joinCode: string | null }, host: CloudBootLaunchHost): void {
  const { logger } = host;
  void (async () => {
    const [{ createCloudApiClient }, headless, { setUpRepositoryOnThisMachine }, { enableCloudSleep }, { recordCloudMachineKey }, { startPinnedToolsForLaunch }, { startPartialCloneBackfill }] = await Promise.all([
      import("../../../../desktop/src/shared/cloudApiClient"),
      import("./cloudHeadlessApproval"),
      import("../../multiProjectRpcServer"),
      import("../../../../desktop/src/main/services/adeCloud/cloudSleep"),
      import("../../../../desktop/src/main/services/adeCloud/cloudMachines"),
      import("../../../../desktop/src/main/services/ai/pinnedProviderTools"),
      import("../../../../desktop/src/main/services/projects/projectScaffoldService"),
    ]);
    const chromium = headless.findHeadlessChromium();
    const { account, cloudInstanceId } = host;
    await runCloudBootLaunch({
      launchId: launchEnv.launchId,
      joinCode: launchEnv.joinCode,
      instanceId: cloudInstanceId,
      stateFile: path.join(host.adeDir, BOOT_STATE_FILE),
      logger,
      api: () => {
        const base = host.directoryBaseUrl();
        return base
          ? createCloudApiClient({
              baseUrl: base,
              accessToken: async (options) => {
                if (!account.getStatus().signedIn) return null;
                return await account.getAccessToken(options).catch((error: unknown) => {
                  logger.warn("cloud_boot_launch.token_failed", { error: errorText(error) });
                  return null;
                });
              },
            })
          : null;
      },
      account: {
        isSignedIn: () => account.getStatus().signedIn,
        // A computer that just booted can start its sign-in before its network is up.
        startDeviceLogin: () => account.startDeviceLogin({ retryUnreachableForMs: 60_000 }),
        pollDeviceLogin: async (sessionId) => {
          const result = await account.pollDeviceLogin(sessionId);
          if (result.status === "signed_in") host.onAccountSignedIn?.(result.authStatus);
          return result;
        },
      },
      approveHeadless: (url, signal) => headless.approveSignInLink({
        url,
        signal,
        binary: chromium,
        trust: () => ({ clerkIssuer: host.clerkIssuer(), directoryBaseUrl: host.directoryBaseUrl() }),
        logger,
      }),
      setUpProject: async (originUrl) => await setUpRepositoryOnThisMachine(host.projectRegistry, originUrl, host.holdCloudWork, { partialClone: true }),
      // Not on a DAEX Cloud Mac: its drive is a fixed 20 GB, and the fill downloads the whole history the partial clone saved.
      ...(isAdeCloudMac() ? {} : { fillCloneHistory: (rootPath: string) => startPartialCloneBackfill(rootPath, logger) }),
      waitForChatEnd: host.waitForChatEnd,
      providerReady: host.providerReady,
      remoteSignIn: host.remoteSignIn,
      refreshVault: host.refreshVault,
      sendChatMessage: host.sendChatMessage,
      applyChatSettings: host.applyChatSettings,
      waitForChatIdle: host.waitForChatIdle,
      typeIntoCli: host.typeIntoCli,
      continueChat: host.continueChat,
      restoreLaneChats: host.restoreLaneChats,
      prefetchAgentTools: (agent) => {
        const tools = startPinnedToolsForLaunch(agent.kind, agent.provider);
        logger.info("cloud_boot_launch.tools_prefetch", {
          launchId: launchEnv.launchId,
          kind: agent.kind,
          provider: agent.provider,
          tools: tools.join(","),
        });
      },
      launches: async (projectId) => {
        const service = await host.chatLaunchService(projectId);
        if (!service) throw new Error(`This ${BRAND.NAME} runtime can't run a lane launch.`);
        return {
          start: (args) => service.start(args),
          get: async (launchId) => service.get({ launchId }),
          subscribe: (listener) => service.subscribe(listener),
        };
      },
      afterJoin: async () => {
        // The poll reports `signed_in` itself. A sign-in that landed another
        // way (the poll expired, or this computer was already signed in)
        // still has to identify, or the launch's first events stay anonymous.
        const status = account.getStatus();
        if (status.signedIn) host.onAccountSignedIn?.(status);
        const client = await host.cloudClient();
        if (!client) return;
        const sleepSetup = enableCloudSleep(client, cloudInstanceId, { logger }).catch((error: unknown) => {
          logger.warn("cloud_boot_launch.sleep_enable_failed", { error: errorText(error) });
        });
        const recordKey = (async () => {
          let machineKey = readRelayMachineKey(host.secretsDir, logger);
          const delays = [200, 400, 800, 1_500];
          for (let tries = 0; !machineKey && tries < 24; tries += 1) {
            await new Promise((resolve) => setTimeout(resolve, delays[tries] ?? 3_000));
            machineKey = readRelayMachineKey(host.secretsDir, logger);
          }
          if (machineKey) await recordCloudMachineKey(client, cloudInstanceId, machineKey, logger);
          else logger.warn("cloud_boot_launch.machine_key_missing", { launchId: launchEnv.launchId });
        })().catch((error: unknown) => {
          logger.warn("cloud_boot_launch.machine_key_record_failed", { error: errorText(error) });
        });
        await Promise.all([sleepSetup, recordKey]);
      },
      hold: host.holdCloudWork ? (run) => host.holdCloudWork!("lane_launch", 30 * 60_000, run) : undefined,
      holdFor: host.holdCloudWork ?? undefined,
      ...(host.onSignInWait ? { onSignInWait: host.onSignInWait } : {}),
    });
  })().catch((error: unknown) => {
    logger.warn("cloud_boot_launch.failed", { error: errorText(error) });
  });
}
