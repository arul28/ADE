/**
 * The save an ADE Cloud computer makes before it rests (sleeps, stops or is
 * deleted), so every client can read the lane with no computer awake:
 *
 * 1. The saved chat copies get their last parts (`uploadPendingCloudChats`).
 * 2. Copies of shells and agent CLIs (`PUT /cloud/sessions/:m/:s`): a shell's
 *    last `CLOUD_SESSION_MAX_LINES` lines as text, a CLI's stored terminal
 *    screen (xterm), the `CLOUD_SESSION_MAX_PER_COMPUTER` newest. A copy
 *    whose terminal wrote nothing since the last save is not sent again.
 * 3. A Git summary per lane (`PUT /cloud/git/:m/:lane`), sent only when it
 *    changed.
 * 3b. The `@` menu per project (`PUT /cloud/mentions/:m`,
 *    `cloudMentionSnapshot.ts`): the rows the menu lists and each lane's file
 *    names, so a chat's menu reads the same while the computer sleeps. Sent
 *    only when it changed.
 * 0. A backup of each lane's work that is not on GitHub yet
 *    (`cloudLaneBackup.ts`), then a report of every lane's state, which a
 *    cleanup reads to delete the computer with no wake. Before the copies:
 *    code is what a person needs back most.
 * 4. A fork capsule per chat and agent CLI whose provider has its own
 *    history (Claude, Codex, OpenCode chats; Claude Code and Codex CLIs), at
 *    every save: a computer the idle cleanup deletes with no wake has only
 *    what its last save sent. The capsule holds only that history
 *    (`prepareCloudRestCapsule`): no Git check and no bundle, since the lane
 *    backup carries the code. A chat that did not change since its last
 *    capsule is not sent again. A new computer, or the person's own machine,
 *    restores the chat from it with the same chat id. Every other provider
 *    needs none: the restore replays the saved transcript.
 *
 * 4c. The proof each saved chat cites (`cloudProofSave.ts`): a picture as
 *    WebP, a video as one still, once per file, at most
 *    `PROOF_TRIES_PER_SAVE` a save (`buildChatProofTasks`). A client shows it with no wake.
 *
 * Only projects whose runtime is open count: a project nobody opened since
 * boot has no new terminal output and no new chat turns.
 *
 * Runs at the idle step (`cloudKeepAwake` `saveForRest`), in `prepare-stop`,
 * and as `ade cloud save-for-rest [--capsules] --json` (capsules are always
 * on; the flag only names the cleanup in the log).
 * Text is redacted (`redactSecrets`) before it leaves the computer, and no
 * log line names a chat's text, a lane name or a path.
 */

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  CloudGitChangedFile,
  CloudGitSummaryInput,
  CloudSaveForRestReport,
  CloudSessionRowInput,
} from "../../../../account-directory/src/cloud/contract";
import {
  CLOUD_CAPSULE_MAX_BYTES,
  CLOUD_CAPSULE_MAX_PART_BYTES,
  CLOUD_GIT_MAX_CHANGED,
  CLOUD_SESSION_MAX_BYTES,
  CLOUD_SESSION_MAX_LINES,
  CLOUD_SESSION_MAX_PER_COMPUTER,
  cloudLaneColorOf,
} from "../../../../account-directory/src/cloud/contract";
import type { CloudApiClient } from "../../../../desktop/src/shared/cloudApiClient";
import { buildCloudMentionSnapshot } from "../../../../desktop/src/shared/cloudMentionSnapshot";
import { normalizeGitRemoteIdentity } from "../../../../desktop/src/shared/crossMachineHandoff";
import type { FilesQuickOpenItem } from "../../../../desktop/src/shared/types/files";
import { isChatToolType } from "../../../../desktop/src/shared/sessionSpawnNesting";
import { isTrackedAgentCliToolType, type TerminalSessionSummary } from "../../../../desktop/src/shared/types/sessions";
import { readGitOriginUrl } from "../../../../desktop/src/main/services/projects/recentProjectSummary";
import { redactSecrets } from "../../../../desktop/src/main/services/shared/utils";
import type { AdeRuntime } from "../../bootstrap";
import { restPrWakeWatches } from "../power/cloudRestWake";
import { readRuntimePrWatchSnapshots } from "../runtime/runtimeWorkSummary";
import {
  CROSS_MACHINE_FORK_MAIN_MAX_UNCOMPRESSED,
  CROSS_MACHINE_FORK_SIDEFILES_MAX_UNCOMPRESSED,
  gunzipFromBase64,
  gzipToBase64,
} from "../../../../desktop/src/main/services/chat/crossMachineForkTransport";
import type { AgentChatCrossMachineForkTransport, AgentChatCrossMachineHandoffCapsule } from "../../../../desktop/src/shared/types/chat";
import { redactProviderHistoryFile, type CloudChatUploadPendingResult } from "./cloudChatUploader";
import { parseSavedTranscript, transcriptEndOf, type CapsuleTranscriptEnd } from "./cloudChatRestore";
import { runLaneBackups, type BackupLane } from "./cloudLaneBackup";
import { buildChatProofTasks, findProofFfmpeg, type ProofFfmpeg } from "./cloudProofSave";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

/** Uploads at once, across copies, summaries and capsule parts. */
const UPLOAD_PARALLEL = 4;
/** File names read per lane for the `@` menu's copy; the copy keeps what fits its size. */
const MENTION_FILES_READ = 30_000;
/** A shell's tail is read at most this large before it is cut to its last lines. */
const SHELL_TAIL_READ_BYTES = 4 * 1024 * 1024;
/** Chat providers whose own history travels in a capsule (CONTRACTS §8). */
const CAPSULE_CHAT_PROVIDERS: ReadonlySet<string> = new Set(["claude", "codex", "opencode"]);
/** CLI tool types whose conversation travels in a capsule. */
const CAPSULE_CLI_TOOLS: ReadonlySet<string> = new Set(["claude", "codex"]);
const GIT_TIMEOUT_MS = 15_000;
/** A capsule's preparation starts only with this much of the save's time left; it never runs past the save's end. */
const CAPSULE_PREPARE_MIN_MS = 2_000;
const STATE_FILE = "rest-save.json";
/**
 * Leads every capsule mark. A capsule saved under an older mark (before its
 * history was redacted) is sent again once, so the account keeps no
 * unredacted copy.
 */
const CAPSULE_MARK_VERSION = "redacted-1";

export type CloudRestSaveOptions = {
  /**
   * Time for the whole save, counted from the call: a save that waits behind
   * an earlier one has that much less. Work not started by then waits for the
   * next save.
   */
  budgetMs: number;
  reason: string;
  /** The idle step: false once someone used the computer, so the save stops early. */
  stillIdle?: () => boolean;
};

export type CloudRestSaveDeps = {
  adeHome: string;
  instanceId: string;
  logger: Logger;
  api: () => Promise<CloudApiClient | null>;
  machineKey: () => string | null;
  /** The runtimes open now, with the registry's project id; a project not open has nothing new to save. */
  openRuntimes: () => Promise<Array<{ projectId: string; runtime: AdeRuntime }>>;
  /** Every project's pending chat parts (`uploadPendingCloudChats`). */
  flushChats: (timeoutMs: number) => Promise<CloudChatUploadPendingResult>;
  /** The signed-in account's user id: an account topic names it. */
  accountUserId: () => string | null;
  /**
   * One native subagent's saved copy, as a chat row under its parent
   * (`uploadSubagentCloudCopy`). Left out, no subagent is saved.
   */
  uploadSubagentCopy?: (parentSessionId: string, copy: { chatId: string; text: string; title: string | null; lastActivityAt: string | null }) => Promise<boolean>;
  /** The chats with a saved copy on the account server, by the copy's generation (`savedCloudChats`). Left out, no proof is saved. */
  savedChats?: () => ReadonlyMap<string, number>;
  /** The ffmpeg that makes proof pictures (`findProofFfmpeg`); tests pass their own. */
  proofFfmpeg?: () => Promise<ProofFfmpeg | null>;
  /** Every lane on the computer for its backup (`cloudLaneBackup.ts`). Left out, no backup is made. */
  backupLanes?: () => Promise<{ complete: boolean; lanes: BackupLane[] }>;
  /**
   * After each save's PR wake step: whether the server watches this
   * computer's PRs while it rests. False (no GitHub App sign-in, an older
   * server, a failed send, or a watch list that could not be read) leaves the
   * computer to wake itself for them.
   */
  onPrWakesSynced?: (serverWatched: boolean) => void;
};

export type CloudRestSave = {
  /** One save. Saves run one after another, never two at once. */
  save: (options: CloudRestSaveOptions) => Promise<CloudSaveForRestReport>;
  /**
   * Only the proof these chats cite (step 4c), right after an answer cited
   * it, so a client reads the picture from the account and never wakes this
   * computer for it. In the same line as the saves, sharing their marks, so
   * the rest save sends nothing twice. Resolves with how many went up.
   */
  saveProof: (options: { chatIds: readonly string[]; budgetMs: number }) => Promise<number>;
};

type RestSaveState = {
  v: 1;
  machineKey: string | null;
  /** Session id → what was saved (the terminal's write offset, and the screen file's time for a CLI). */
  sessions: Record<string, string>;
  /** Lane id → hash of the summary saved. */
  git: Record<string, string>;
  /** Project key → hash of the `@` menu saved (its time left out). */
  mentions?: Record<string, string>;
  /** Chat or CLI id → the activity mark its capsule was made at. */
  capsules: Record<string, string>;
  /** The event-wake topics the server holds for this computer, sorted; null before the first write. */
  eventWakes?: string[] | null;
  /** How many PR watches the server holds for this computer, as last sent; null before the first send or after a failed one. */
  prWakes?: number | null;
  /** Subagent copy id → the mark of what was saved (message count and last message id). */
  subagents?: Record<string, string>;
  /** Parent chat id → the activity mark its subagents were last read at. */
  subagentScans?: Record<string, string>;
  /** Chat id → artifact id → the mark of the proof file saved, or found to have nothing to save. */
  proofs?: Record<string, Record<string, string>>;
  /** Chat id → the transcript mark its citations were last read at, with every one settled. */
  proofScans?: Record<string, string>;
};

const emptyState = (machineKey: string | null): RestSaveState => ({ v: 1, machineKey, sessions: {}, git: {}, capsules: {}, eventWakes: null, prWakes: null });

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One history file, redacted (`redactProviderHistoryFile`) and packed again with its new size. */
function redactHistoryFile<T extends { contentBase64Gzip: string; uncompressedBytes: number }>(file: T, maxBytes: number): T {
  const text = gunzipFromBase64(file.contentBase64Gzip, maxBytes).toString("utf8");
  return { ...file, ...gzipToBase64(redactProviderHistoryFile(text, (value) => redactSecrets(value))) };
}

/** A fork transport with every file redacted; null when the main file no longer fits its cap. */
function redactForkTransport(transport: AgentChatCrossMachineForkTransport): AgentChatCrossMachineForkTransport | null {
  const mainFile = redactHistoryFile(transport.mainFile, CROSS_MACHINE_FORK_MAIN_MAX_UNCOMPRESSED);
  if (mainFile.uncompressedBytes > CROSS_MACHINE_FORK_MAIN_MAX_UNCOMPRESSED) return null;
  const sideFiles = transport.sideFiles?.map((file) => redactHistoryFile(file, CROSS_MACHINE_FORK_SIDEFILES_MAX_UNCOMPRESSED));
  const sideBytes = (sideFiles ?? []).reduce((total, file) => total + file.uncompressedBytes, 0);
  const { sideFiles: _left, ...rest } = transport;
  // Side files past their cap are left out, the same as when the source packs them (the resume works without them).
  return { ...rest, mainFile, ...(sideFiles?.length && sideBytes <= CROSS_MACHINE_FORK_SIDEFILES_MAX_UNCOMPRESSED ? { sideFiles } : {}) };
}

/**
 * The capsule a rest save sends to the account server, with the provider's
 * own history (a chat's `forkTransport`, a CLI's `cli.conversation`) redacted
 * the same way as the saved transcript of that chat. The rest of the capsule
 * is redacted when it is made (`portableText`). A move between the person's
 * own computers is not redacted: it goes from computer to computer and the
 * account server never keeps it. Null when a redacted file no longer fits.
 */
function redactCapsuleHistory<T extends Omit<AgentChatCrossMachineHandoffCapsule, "transcriptEnvelopes">>(capsule: T): T | null {
  let next = capsule;
  if (capsule.forkTransport) {
    const forkTransport = redactForkTransport(capsule.forkTransport);
    if (!forkTransport) return null;
    next = { ...next, forkTransport };
  }
  if (capsule.cli?.conversation) {
    const conversation = redactForkTransport(capsule.cli.conversation);
    if (!conversation) return null;
    next = { ...next, cli: { ...capsule.cli, conversation } };
  }
  return next;
}

/**
 * Splits a capsule into its parts: each at most `partBytes`, in order, and
 * none empty. Null when the capsule is over `maxBytes` (it is not saved; the
 * restore replays the saved transcript).
 */
export function splitCapsule(bytes: Uint8Array, partBytes: number = CLOUD_CAPSULE_MAX_PART_BYTES, maxBytes: number = CLOUD_CAPSULE_MAX_BYTES): Uint8Array[] | null {
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes || partBytes <= 0) return null;
  const parts: Uint8Array[] = [];
  for (let start = 0; start < bytes.byteLength; start += partBytes) {
    parts.push(bytes.subarray(start, Math.min(bytes.byteLength, start + partBytes)));
  }
  return parts;
}

/**
 * Where the chat stood when its capsule was made (`transcriptEnd`), from the
 * capsule's own copy of ADE's transcript: its newest turn event. The restore
 * replays the saved transcript instead of a capsule older than it. A copy
 * that is missing or can't be read reads as "no turn yet": the restore then
 * replays whenever the saved transcript has a turn.
 */
export function capsuleTranscriptEnd(transcript: { contentBase64Gzip: string } | undefined): CapsuleTranscriptEnd {
  if (!transcript) return { at: null, sequence: null };
  try {
    return transcriptEndOf(parseSavedTranscript([gunzipSync(Buffer.from(transcript.contentBase64Gzip, "base64")).toString("utf8")]));
  } catch {
    return { at: null, sequence: null };
  }
}

/** `work`'s answer, or null when it does not settle within `ms` (it goes on unawaited; its failure is dropped). */
async function withinMs<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
    timer.unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    void work.catch(() => undefined);
  }
}

/** The last `maxLines` lines of `text`, then cut from the front to `maxBytes`. */
export function lastLines(text: string, maxLines: number, maxBytes: number): { text: string; lineCount: number } {
  let lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
  let out = lines.join("\n");
  while (Buffer.byteLength(out, "utf8") > maxBytes && lines.length > 1) {
    // Drop about the share of lines that is over, at least one.
    const over = Buffer.byteLength(out, "utf8") - maxBytes;
    const drop = Math.max(1, Math.floor((lines.length * over) / Buffer.byteLength(out, "utf8")));
    lines = lines.slice(drop);
    out = lines.join("\n");
  }
  if (Buffer.byteLength(out, "utf8") > maxBytes) {
    out = Buffer.from(out, "utf8").subarray(-maxBytes).toString("utf8");
  }
  return { text: out, lineCount: lines.length };
}

function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      // A status read takes no index lock, so it never blocks an agent's own git.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? "") }));
  });
}

/** One porcelain v2 status letter: the index's change, else the worktree's. */
function statusLetter(xy: string): string {
  const x = xy[0] ?? ".";
  const y = xy[1] ?? ".";
  return x !== "." ? x : y !== "." ? y : "M";
}

/** A lane's Git summary from `git status --porcelain=v2 --branch -z` and `git diff --numstat -z HEAD`. */
export async function readLaneGitSummary(worktreePath: string, now: number): Promise<CloudGitSummaryInput | null> {
  const status = await runGit(worktreePath, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal"]);
  if (!status.ok) return null;
  let branch: string | null = null;
  let upstream: string | null = null;
  let headSha: string | null = null;
  let ahead = 0;
  let behind = 0;
  const entries: Array<{ path: string; status: string }> = [];
  const fields = status.stdout.split("\0");
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (!field) continue;
    if (field.startsWith("# branch.oid ")) {
      const oid = field.slice("# branch.oid ".length).trim();
      headSha = /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
    } else if (field.startsWith("# branch.head ")) {
      const head = field.slice("# branch.head ".length).trim();
      branch = head && head !== "(detached)" ? head : null;
    } else if (field.startsWith("# branch.upstream ")) {
      upstream = field.slice("# branch.upstream ".length).trim() || null;
    } else if (field.startsWith("# branch.ab ")) {
      const match = /^\+(\d+) -(\d+)$/.exec(field.slice("# branch.ab ".length).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (field.startsWith("1 ")) {
      // 1 XY sub mH mI mW hH hI path
      const parts = field.split(" ");
      entries.push({ status: statusLetter(parts[1] ?? ""), path: parts.slice(8).join(" ") });
    } else if (field.startsWith("2 ")) {
      // 2 XY sub mH mI mW hH hI Xscore path, then the original path as the next field.
      const parts = field.split(" ");
      entries.push({ status: statusLetter(parts[1] ?? ""), path: parts.slice(9).join(" ") });
      index += 1;
    } else if (field.startsWith("u ")) {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      entries.push({ status: "U", path: field.split(" ").slice(10).join(" ") });
    } else if (field.startsWith("? ")) {
      entries.push({ status: "?", path: field.slice(2) });
    }
  }
  const counts = new Map<string, { added: number; removed: number }>();
  if (headSha && entries.length) {
    const numstat = await runGit(worktreePath, ["diff", "--numstat", "-z", "HEAD"]);
    if (numstat.ok) {
      const parts = numstat.stdout.split("\0");
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]!;
        const match = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(part);
        if (!match) continue;
        let file = match[3]!;
        // A rename: the old and the new path are the next two fields.
        if (!file) {
          file = parts[index + 2] ?? "";
          index += 2;
        }
        counts.set(file, { added: match[1] === "-" ? 0 : Number(match[1]), removed: match[2] === "-" ? 0 : Number(match[2]) });
      }
    }
  }
  const changed: CloudGitChangedFile[] = entries.slice(0, CLOUD_GIT_MAX_CHANGED).map((entry) => ({
    path: entry.path.slice(0, 1_000),
    status: entry.status,
    added: counts.get(entry.path)?.added ?? 0,
    removed: counts.get(entry.path)?.removed ?? 0,
  }));
  return {
    branch,
    upstream,
    ahead,
    behind,
    headSha,
    dirty: entries.length > 0,
    changed,
    truncated: entries.length > CLOUD_GIT_MAX_CHANGED,
    checkedAt: now,
  };
}

/** Chats whose own runtime keeps native subagent transcripts that `getSubagentTranscript` reads. */
const SUBAGENT_COPY_PROVIDERS = new Set(["claude", "muse", "opencode"]);
/** The newest subagents saved per chat. */
const SUBAGENTS_PER_CHAT = 20;
/** One subagent copy is one part: at most this much text (under `CLOUD_CHAT_MAX_PART_BYTES`). */
const SUBAGENT_COPY_MAX_BYTES = 4 * 1024 * 1024;
/** How much of the parent's transcript is read for its subagent starts. */
const SUBAGENT_SCAN_BYTES = 4 * 1024 * 1024;

/** A saved row id for one subagent (the server's `[A-Za-z0-9._:-]{1,160}`). */
export function subagentCopyId(parentSessionId: string, agentId: string): string {
  const clean = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "-");
  return `${clean(parentSessionId)}:sub:${clean(agentId)}`.slice(0, 160);
}

/**
 * The native subagents a chat started (`subagent_started` with no
 * `provider`: an ADE child chat has one, and is saved as its own chat), the
 * newest `SUBAGENTS_PER_CHAT`, oldest first.
 */
export function readNativeSubagents(transcriptPath: string): Array<{ agentId: string; taskId: string | null; description: string | null }> {
  let text = "";
  try {
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, SUBAGENT_SCAN_BYTES);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      text = buffer.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const byAgent = new Map<string, { agentId: string; taskId: string | null; description: string | null }>();
  for (const line of text.split("\n")) {
    if (!line.includes('"subagent_started"')) continue;
    try {
      const event = (JSON.parse(line) as { event?: Record<string, unknown> }).event;
      if (!event || event.type !== "subagent_started" || event.provider) continue;
      const agentId = typeof event.agentId === "string" && event.agentId.trim() ? event.agentId.trim() : null;
      if (!agentId) continue;
      // The newest start of an agent goes last.
      byAgent.delete(agentId);
      byAgent.set(agentId, {
        agentId,
        taskId: typeof event.taskId === "string" ? event.taskId : null,
        description: typeof event.description === "string" ? event.description.slice(0, 300) : null,
      });
    } catch {
      // A line cut by the read window, or not JSON.
    }
  }
  return [...byAgent.values()].slice(-SUBAGENTS_PER_CHAT);
}

/** A subagent message's words: its own text, else the text blocks of its content. */
function subagentMessageText(message: { text?: string | null; message: unknown }): string {
  if (typeof message.text === "string" && message.text.trim()) return message.text;
  const content = (message.message as { content?: unknown } | null)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && typeof block === "object" && (block as { type?: unknown }).type === "text" ? String((block as { text?: unknown }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * The subagent's messages as saved chat events (JSON lines): its prompts as
 * `user_message`, its answers as `text`, the newest that fit in one part.
 */
export function subagentCopyText(
  chatId: string,
  messages: ReadonlyArray<{ type: string; uuid: string; text?: string | null; message: unknown; timestamp?: string | null }>,
): { text: string; lastAt: string | null } {
  const lines: string[] = [];
  let bytes = 0;
  let lastAt: string | null = null;
  const now = new Date().toISOString();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.type !== "user" && message.type !== "assistant") continue;
    const words = subagentMessageText(message);
    if (!words.trim()) continue;
    const timestamp = message.timestamp || now;
    lastAt ??= message.timestamp ?? null;
    const line = JSON.stringify({
      sessionId: chatId,
      timestamp,
      sequence: index + 1,
      event: message.type === "user" ? { type: "user_message", text: words } : { type: "text", text: words, messageId: message.uuid },
    });
    const size = Buffer.byteLength(line, "utf8") + 1;
    if (bytes + size > SUBAGENT_COPY_MAX_BYTES) break;
    bytes += size;
    lines.push(line);
  }
  return { text: lines.reverse().join("\n"), lastAt };
}

/** At most this many topics (`CLOUD_EVENT_WAKE_MAX_TOPICS`). */
const MAX_EVENT_WAKE_TOPICS = 20;
const TOPIC_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * The event topics this computer acts on (CONTRACTS 3.3; topic names in
 * `CloudEventWakesRequest`): `linear-org:<id>` for a workspace a rule or the
 * Linear agent here wants events from, `linear-account:<user>` when the
 * Linear agent runs here, `hooks-account:<user>` when a webhook automation
 * here is registered with the relay. Sorted, with no repeats.
 */
export function eventWakeTopics(runtimes: readonly AdeRuntime[], userId: string | null): string[] {
  const topics = new Set<string>();
  const ownUser = userId && TOPIC_ID.test(userId) ? userId : null;
  for (const runtime of runtimes) {
    try {
      const linear = runtime.linearIngressService;
      const organizationId = linear?.getStatus().organizationId ?? null;
      if (linear && organizationId && TOPIC_ID.test(organizationId) && linear.wantsEvents()) {
        topics.add(`linear-org:${organizationId}`);
        if (ownUser && runtime.linearAgentRuntime) topics.add(`linear-account:${ownUser}`);
      }
    } catch {
      // A Linear status that can't be read asks for no wake.
    }
    try {
      const hook = ownUser
        ? runtime.db.get<{ found: number }>(
            "select 1 as found from automation_webhook_hooks where project_id = ? and relay_registered_at is not null limit 1",
            [runtime.projectId],
          )
        : null;
      if (hook) topics.add(`hooks-account:${ownUser}`);
    } catch {
      // No webhook table yet: no hook to wake for.
    }
  }
  return [...topics].sort().slice(0, MAX_EVENT_WAKE_TOPICS);
}

/** Runs `tasks` at most `limit` at a time; a task started after `deadline` is skipped. */
async function runLimited(tasks: Array<() => Promise<void>>, limit: number, deadline: number): Promise<number> {
  let next = 0;
  let skipped = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const task = tasks[next++]!;
      if (Date.now() >= deadline) {
        skipped += 1;
        continue;
      }
      await task();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return skipped;
}

export function createCloudRestSave(deps: CloudRestSaveDeps): CloudRestSave {
  const { logger, instanceId } = deps;
  const statePath = path.join(deps.adeHome, "cloud", STATE_FILE);
  let queue: Promise<unknown> = Promise.resolve();

  const readState = (machineKey: string): RestSaveState => {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<RestSaveState>;
      // A copy of the disk under a new machine key saves everything again.
      if (parsed?.v === 1 && parsed.machineKey === machineKey) {
        return {
          v: 1,
          machineKey,
          sessions: parsed.sessions ?? {},
          git: parsed.git ?? {},
          capsules: parsed.capsules ?? {},
          eventWakes: Array.isArray(parsed.eventWakes) ? parsed.eventWakes : null,
          prWakes: typeof parsed.prWakes === "number" ? parsed.prWakes : null,
          subagents: parsed.subagents ?? {},
          subagentScans: parsed.subagentScans ?? {},
          proofs: parsed.proofs ?? {},
          proofScans: parsed.proofScans ?? {},
          mentions: parsed.mentions ?? {},
        };
      }
    } catch {
      // Missing or unreadable: save everything.
    }
    return emptyState(machineKey);
  };
  const writeState = (state: RestSaveState): void => {
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const temp = `${statePath}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(temp, statePath);
    } catch (error) {
      logger.warn("cloud.rest_save_state_write_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  };

  const run = async (options: CloudRestSaveOptions, deadline: number): Promise<CloudSaveForRestReport> => {
    const started = Date.now();
    const idle = () => options.stillIdle?.() ?? true;
    const report: CloudSaveForRestReport = { ok: true, capsules: 0, sessions: 0, git: 0, skipped: 0 };
    const api = await deps.api().catch(() => null);
    const machineKey = deps.machineKey();
    if (!api || !machineKey || !instanceId) {
      return { ...report, ok: false, error: !api ? "not_signed_in" : "no_machine_key" };
    }
    const state = readState(machineKey);
    const open = await deps.openRuntimes();
    const runtimes = open.map((entry) => entry.runtime);
    const registryIdOf = new Map(open.map((entry) => [entry.runtime, entry.projectId]));

    // 1. The chats' last parts, before anything else: they are what a person reads first.
    const flushMs = Math.max(2_000, Math.min(45_000, Math.floor((deadline - Date.now()) / 3)));
    await deps.flushChats(flushMs).catch((error: unknown) => {
      logger.warn("cloud.rest_save_chats_failed", { error: errorText(error) });
    });

    // 0. Each lane's work not on GitHub, and the report a cleanup reads. A lane the time or a use cuts off counts as not saved.
    if (deps.backupLanes) {
      report.backups = await runLaneBackups({
        api,
        instanceId,
        machineKey,
        logger,
        lanes: deps.backupLanes,
        mayGoOn: () => idle() && Date.now() < deadline,
      }).catch((error: unknown) => {
        logger.warn("cloud.rest_save_backups_failed", { error: errorText(error) });
        return null;
      });
    }

    const projectKeyOf = new Map<AdeRuntime, string | null>();
    const projectKey = (runtime: AdeRuntime): string | null => {
      if (!projectKeyOf.has(runtime)) {
        let key: string | null = null;
        try {
          key = normalizeGitRemoteIdentity(readGitOriginUrl(runtime.projectRoot)) || null;
        } catch {
          key = null;
        }
        projectKeyOf.set(runtime, key);
      }
      return projectKeyOf.get(runtime) ?? null;
    };

    // Each project's open lanes, read once per save: the Git step walks them, and a copy's row carries its lane's color.
    // Null: the list could not be read.
    type RuntimeLanes = Awaited<ReturnType<AdeRuntime["laneService"]["list"]>>;
    const lanesOf = new Map<AdeRuntime, Promise<RuntimeLanes | null>>();
    const runtimeLanes = (runtime: AdeRuntime): Promise<RuntimeLanes | null> => {
      let lanes = lanesOf.get(runtime);
      if (!lanes) {
        lanes = Promise.resolve().then(() => runtime.laneService.list({ includeArchived: false, includeStatus: false })).catch((error: unknown) => {
          logger.warn("cloud.rest_save_lanes_read_failed", { error: errorText(error) });
          return null;
        });
        lanesOf.set(runtime, lanes);
      }
      return lanes;
    };
    // Undefined: unknown (the lane list could not be read), never "no color".
    const laneColorOf = async (runtime: AdeRuntime, laneId: string | null | undefined): Promise<string | null | undefined> => {
      if (!laneId) return null;
      const lanes = await runtimeLanes(runtime);
      return lanes ? cloudLaneColorOf(lanes.find((lane) => lane.id === laneId)?.color) : undefined;
    };

    // 2. Shell and CLI copies: the newest across every open project.
    const terminals: Array<{ runtime: AdeRuntime; row: TerminalSessionSummary }> = [];
    for (const runtime of runtimes) {
      let rows: TerminalSessionSummary[] = [];
      try {
        rows = runtime.sessionService.list({ limit: 200, includeArchived: false });
      } catch (error) {
        logger.warn("cloud.rest_save_sessions_read_failed", { error: errorText(error) });
      }
      for (const row of rows) {
        if (!row.tracked || !row.transcriptPath || isChatToolType(row.toolType)) continue;
        terminals.push({ runtime, row });
      }
    }
    const activity = (row: TerminalSessionSummary) => Date.parse(row.lastActivityAt ?? row.startedAt) || 0;
    terminals.sort((a, b) => activity(b.row) - activity(a.row));
    const sessionTasks = terminals.slice(0, CLOUD_SESSION_MAX_PER_COMPUTER).map(({ runtime, row }) => async () => {
      if (!idle()) return;
      try {
        const isCli = isTrackedAgentCliToolType(row.toolType);
        const window = runtime.ptyService.getTranscriptWindow(row.id);
        let snapshotMark = "";
        let snapshotFile: string | null = null;
        if (isCli) {
          const file = runtime.ptyService.terminalSnapshotPath(row.id);
          try {
            snapshotMark = String(fs.statSync(file).mtimeMs);
            snapshotFile = file;
          } catch {
            snapshotFile = null;
          }
        }
        // An unknown color keeps the one the copy was last saved with (the end of its mark): a lane list
        // that could not be read never clears a saved color. With no mark either (a lost state file), the copy
        // waits for a rest that can read the lanes, since the server replaces the summary it holds.
        const knownColor = await laneColorOf(runtime, row.laneId);
        const previousMark = state.sessions[row.id];
        if (knownColor === undefined && previousMark === undefined) return;
        const laneColor = knownColor !== undefined ? knownColor : /\|(#[0-9a-f]{6})$/.exec(previousMark ?? "")?.[1] ?? null;
        // The lane's color is in the mark: a lane recolored (or a copy saved before rows carried it) is sent again.
        const mark = `${window?.endOffset ?? "none"}|${snapshotMark}|${row.status}${laneColor ? `|${laneColor}` : ""}`;
        if (state.sessions[row.id] === mark) return;
        let snapshot: string | null = null;
        let snapshotReadFailed = false;
        if (snapshotFile) {
          try {
            const parsed = JSON.parse(fs.readFileSync(snapshotFile, "utf8")) as { serialized?: unknown };
            snapshot = typeof parsed.serialized === "string" && parsed.serialized ? parsed.serialized : null;
          } catch {
            snapshot = null;
            snapshotReadFailed = true;
          }
        }
        // If reading the snapshot failed (e.g., mid-write torn JSON), omit its mtime from the
        // stored mark so the next rest-save retries reading the snapshot once it settles.
        const storedMark = snapshotReadFailed
          ? `${window?.endOffset ?? "none"}||${row.status}${laneColor ? `|${laneColor}` : ""}`
          : mark;
        let format: "text" | "xterm" = "text";
        let text: string;
        let lineCount: number;
        const redactedScreen = snapshot ? redactSecrets(snapshot) : null;
        if (redactedScreen && Buffer.byteLength(redactedScreen, "utf8") <= CLOUD_SESSION_MAX_BYTES) {
          format = "xterm";
          text = redactedScreen;
          lineCount = redactedScreen.split("\n").length;
        } else {
          const tail = await runtime.ptyService.readTranscriptTail({ sessionId: row.id, maxBytes: SHELL_TAIL_READ_BYTES, alignToLineBoundary: true });
          ({ text, lineCount } = lastLines(redactSecrets(tail), CLOUD_SESSION_MAX_LINES, CLOUD_SESSION_MAX_BYTES));
        }
        if (!text.trim()) {
          state.sessions[row.id] = storedMark;
          return;
        }
        const rowInput: CloudSessionRowInput = {
          kind: isCli ? "cli" : "shell",
          title: redactSecrets(row.title ?? "").slice(0, 300) || null,
          laneId: row.laneId ?? null,
          laneName: redactSecrets(row.laneName ?? "").slice(0, 200) || null,
          toolType: isCli ? row.toolType ?? null : null,
          projectKey: projectKey(runtime),
          projectId: registryIdOf.get(runtime) ?? runtime.projectId,
          parentChatId: row.orchestrationParentSessionId ?? null,
          status: row.status ?? null,
          lastActivityAt: row.lastActivityAt ?? row.startedAt ?? null,
          laneColor,
        };
        await api.putSessionCopy(machineKey, row.id, { instanceId, row: rowInput, format, text, lineCount });
        state.sessions[row.id] = storedMark;
        report.sessions += 1;
      } catch (error) {
        logger.warn("cloud.rest_save_session_failed", { sessionId: row.id, error: errorText(error) });
      }
    });

    // 3. A Git summary per lane, when it changed.
    const gitTasks: Array<() => Promise<void>> = [];
    for (const runtime of runtimes) {
      const lanes = await runtimeLanes(runtime) ?? [];
      for (const lane of lanes) {
        if (!lane.worktreePath || !fs.existsSync(lane.worktreePath)) continue;
        gitTasks.push(async () => {
          if (!idle()) return;
          try {
            const summary = await readLaneGitSummary(lane.worktreePath, Date.now());
            if (!summary) return;
            const { checkedAt: _checkedAt, ...shape } = summary;
            const hash = createHash("sha256").update(JSON.stringify(shape)).digest("hex");
            if (state.git[lane.id] === hash) return;
            const answer = await api.putGitSummary(machineKey, lane.id, { instanceId, projectKey: projectKey(runtime), summary });
            state.git[lane.id] = hash;
            if (!answer.kept) report.git += 1;
          } catch (error) {
            logger.warn("cloud.rest_save_git_failed", { laneId: lane.id, error: errorText(error) });
          }
        });
      }
    }

    // 3b. The `@` menu per project, when it changed: its chats' menus read the same while it sleeps.
    const mentionTasks: Array<() => Promise<void>> = [];
    for (const runtime of runtimes) {
      const chat = runtime.agentChatService;
      const key = projectKey(runtime);
      if (!chat?.listMentionSnapshotRows || !key) continue;
      mentionTasks.push(async () => {
        // Every read waits no longer than the save's own end. A late or failed read
        // keeps the menu already saved, and the next save tries again.
        const timeLeft = () => deadline - Date.now();
        if (!idle() || timeLeft() <= 0) return;
        try {
          const read = await withinMs(chat.listMentionSnapshotRows(), timeLeft());
          // A kind that failed to read: only a first save goes out without it, marked
          // partial, and the server keeps a copy it already holds (this computer's record can be lost).
          if (!read || (!read.complete && state.mentions?.[key] != null)) return;
          const lanes = await runtimeLanes(runtime);
          if (!lanes) return;
          // The computer's lane; its main checkout only when it has no other (lane lists leave it out).
          const present = lanes.filter((lane) => lane.worktreePath && fs.existsSync(lane.worktreePath));
          const ownLanes = present.filter((lane) => lane.laneType !== "primary");
          const files: Record<string, FilesQuickOpenItem[]> = {};
          for (const lane of ownLanes.length ? ownLanes : present) {
            if (!idle() || timeLeft() <= 0) return;
            const listed = runtime.fileService
              ? await withinMs(runtime.fileService.listQuickOpenPaths({ workspaceId: lane.id, limit: MENTION_FILES_READ }), timeLeft())
              : [];
            if (!listed) return;
            files[lane.id] = listed;
          }
          const snapshot = buildCloudMentionSnapshot({ savedAt: Date.now(), rows: read.rows, files });
          const { savedAt: _savedAt, ...shape } = snapshot;
          const hash = createHash("sha256").update(JSON.stringify(shape)).digest("hex");
          if (state.mentions?.[key] === hash || !idle() || timeLeft() <= 0) return;
          const upload = { instanceId, projectKey: key, snapshot, ...(read.complete ? {} : { partial: true }) };
          const answer = await api.putMentionSnapshot(machineKey, upload, { timeoutMs: timeLeft() });
          // `kept`: the server holds a newer copy (this computer's clock went back) or a whole one, so this one is tried again.
          if (!answer.kept) (state.mentions ??= {})[key] = hash;
        } catch (error) {
          logger.warn("cloud.rest_save_mentions_failed", { error: errorText(error) });
        }
      });
    }

    // 4. Capsules, at every save: a chat's history only, when it changed since its last capsule.
    const capsuleTasks: Array<() => Promise<void>> = [];
    for (const runtime of runtimes) {
      const chat = runtime.agentChatService;
      if (!chat) continue;
      let rows: TerminalSessionSummary[] = [];
      try {
        rows = runtime.sessionService.list({ limit: 500, includeArchived: false });
      } catch (error) {
        logger.warn("cloud.rest_save_sessions_read_failed", { error: errorText(error) });
      }
      for (const row of rows) {
        const isChat = isChatToolType(row.toolType);
        const isCli = !isChat && Boolean(row.toolType && CAPSULE_CLI_TOOLS.has(row.toolType));
        if (!isChat && !isCli) continue;
        capsuleTasks.push(async () => {
          if (!idle()) return;
          try {
            let provider: string;
            let modelId: string;
            let mark: string;
            if (isChat) {
              const summary = await chat.getSessionSummary(row.id);
              if (!summary || (summary.surface ?? "work") !== "work") return;
              provider = summary.provider;
              if (!CAPSULE_CHAT_PROVIDERS.has(provider)) {
                // Replayed from the saved transcript: no capsule needed.
                report.skipped += 1;
                return;
              }
              modelId = summary.modelId ?? summary.model;
              mark = `${CAPSULE_MARK_VERSION}|${summary.lastActivityAt ?? ""}|${modelId}`;
            } else {
              provider = row.toolType === "codex" ? "codex" : "claude";
              modelId = "";
              mark = `${CAPSULE_MARK_VERSION}|${row.lastActivityAt ?? row.startedAt}|${row.status}`;
            }
            if (state.capsules[row.id] === mark) return;
            // The preparation can't be stopped once it runs, so it starts only with time left, and the
            // save waits for it no longer than its own end: a late one is tried again at the next save.
            const left = deadline - Date.now();
            if (left < CAPSULE_PREPARE_MIN_MS) return;
            // History only: the lane's code is in its backup, so unpushed or uncommitted work is fine here.
            const prepared = await withinMs(chat.prepareCloudRestCapsule({
              sourceSessionId: row.id,
              handoffId: `cloud-rest-${randomUUID()}`,
              targetModelId: modelId,
            }), left);
            if (!prepared) {
              report.skipped += 1;
              logger.warn("cloud.rest_capsule_prepare_late", { sessionId: row.id });
              return;
            }
            const capsule = prepared.capsule;
            const transportKind = isChat
              ? capsule.forkTransport?.kind ?? null
              : capsule.cli?.conversation?.kind ?? null;
            if (!transportKind) {
              // No native history to carry (a Codex `.zst` rollout, a CLI that starts fresh): the restore replays.
              report.skipped += 1;
              state.capsules[row.id] = mark;
              return;
            }
            // The restore reads the FULL saved transcript, so the capsule leaves out its own newest-3-MiB copy.
            // It keeps where that copy ends: a restore never resumes from a capsule older than the transcript.
            const { transcriptEnvelopes, ...raw } = capsule;
            const kept = redactCapsuleHistory(raw);
            if (!kept) {
              // Grew past its cap with the redaction: the restore replays the transcript.
              logger.warn("cloud.rest_capsule_over_cap", { sessionId: row.id, redacted: true });
              report.skipped += 1;
              state.capsules[row.id] = mark;
              return;
            }
            const transcriptEnd = isChat ? capsuleTranscriptEnd(transcriptEnvelopes) : null;
            const bytes = gzipSync(Buffer.from(JSON.stringify({ v: 1, capsule: kept, ...(transcriptEnd ? { transcriptEnd } : {}) }), "utf8"));
            const parts = splitCapsule(bytes);
            if (!parts) {
              logger.warn("cloud.rest_capsule_over_cap", { sessionId: row.id, bytes: bytes.byteLength });
              report.skipped += 1;
              state.capsules[row.id] = mark;
              return;
            }
            // The capsule saved before stays readable until this one commits (`forkCapsules.ts`), and a
            // restore reads it only when it is not older than the saved transcript. Every request ends by
            // the save's own end: an upload stopped there never commits, and the next save starts it again.
            if (!idle() || Date.now() >= deadline) return;
            const timeLeft = () => deadline - Date.now();
            // The upload part 1 started; an older server answers none and the parts go without it.
            let uploadId: string | null = null;
            for (let index = 0; index < parts.length; index += 1) {
              if (timeLeft() <= 0) throw new Error("The save ran out of time before this capsule was uploaded.");
              const put = await api.putCapsulePart(machineKey, row.id, index + 1, instanceId, parts[index]!, { uploadId, timeoutMs: timeLeft() });
              if (index === 0) uploadId = put.uploadId ?? null;
            }
            if (timeLeft() <= 0) throw new Error("The save ran out of time before this capsule was committed.");
            await api.commitCapsule(machineKey, row.id, {
              instanceId,
              ...(uploadId ? { uploadId } : {}),
              parts: parts.length,
              bytes: bytes.byteLength,
              provider,
              transportKind,
              laneId: row.laneId ?? null,
              sessionKind: isChat ? "chat" : "cli",
            }, { timeoutMs: timeLeft() });
            state.capsules[row.id] = mark;
            report.capsules += 1;
          } catch (error) {
            // A chat with a turn running, a server that refused: tried again at the next save.
            report.skipped += 1;
            logger.warn("cloud.rest_capsule_failed", { sessionId: row.id, error: errorText(error) });
          }
        });
      }
    }

    // 4b. Native subagents (Claude, Muse, OpenCode): each one's transcript as a saved chat under its parent.
    const subagentTasks: Array<() => Promise<void>> = [];
    if (deps.uploadSubagentCopy) {
      const upload = deps.uploadSubagentCopy;
      state.subagents ??= {};
      state.subagentScans ??= {};
      for (const runtime of runtimes) {
        const chat = runtime.agentChatService;
        if (!chat) continue;
        let rows: TerminalSessionSummary[] = [];
        try {
          rows = runtime.sessionService.list({ limit: 200, includeArchived: false });
        } catch (error) {
          logger.warn("cloud.rest_save_sessions_read_failed", { error: errorText(error) });
        }
        for (const row of rows) {
          if (!isChatToolType(row.toolType)) continue;
          subagentTasks.push(async () => {
            if (!idle()) return;
            try {
              const summary = await chat.getSessionSummary(row.id);
              if (!summary || !SUBAGENT_COPY_PROVIDERS.has(summary.provider)) return;
              // OpenCode's subagents are read through its server; the idle step never starts one.
              if (summary.provider === "opencode" && options.reason === "idle") return;
              const scanMark = summary.lastActivityAt ?? "";
              if (state.subagentScans![row.id] === scanMark) return;
              const spawned = readNativeSubagents(path.join(runtime.paths.chatTranscriptsDir, `${row.id}.jsonl`));
              let complete = true;
              for (const sub of spawned) {
                if (!idle() || Date.now() >= deadline) {
                  complete = false;
                  break;
                }
                const messages = await chat.getSubagentTranscript({ sessionId: row.id, agentId: sub.agentId, ...(sub.taskId ? { taskId: sub.taskId } : {}) }).catch(() => null);
                if (!messages?.length) continue;
                const chatId = subagentCopyId(row.id, sub.agentId);
                const mark = `${messages.length}|${messages[messages.length - 1]?.uuid ?? ""}`;
                if (state.subagents![chatId] === mark) continue;
                const copy = subagentCopyText(chatId, messages);
                if (!copy.text) continue;
                if (await upload(row.id, { chatId, text: copy.text, title: sub.description, lastActivityAt: copy.lastAt })) {
                  state.subagents![chatId] = mark;
                } else {
                  complete = false;
                }
              }
              if (complete) state.subagentScans![row.id] = scanMark;
            } catch (error) {
              logger.warn("cloud.rest_save_subagents_failed", { sessionId: row.id, error: errorText(error) });
            }
          });
        }
      }
    }

    // 4c. The proof each saved chat cites: once per file, a bounded number per save.
    const proof = buildChatProofTasks({
      runtimes,
      savedChats: deps.savedChats?.() ?? null,
      state,
      api,
      machineKey,
      instanceId,
      deadline,
      idle,
      findFfmpeg: deps.proofFfmpeg ?? findProofFfmpeg,
      logger,
    });

    // Git first (small), then capsules (what a continue needs), then the copies and subagents. The chats'
    // proof is optional: it gets only the time left after all of them, so a conversion never starves a save.
    const notStarted = await runLimited([...gitTasks, ...mentionTasks, ...capsuleTasks, ...sessionTasks, ...subagentTasks], UPLOAD_PARALLEL, deadline)
      + await runLimited(proof.tasks, UPLOAD_PARALLEL, deadline);
    if (proof.counts.sent > 0) report.proofs = proof.counts.sent;
    // 5. The events that wake this computer at rest: a Linear workspace or webhook a rule here acts on.
    if (idle()) {
      const topics = eventWakeTopics(runtimes, deps.accountUserId());
      const same = state.eventWakes != null && state.eventWakes.join("\n") === topics.join("\n");
      if (!same) {
        try {
          // An older server (null) has no event wakes: it is not asked again for the same list.
          await api.putEventWakes(instanceId, topics);
          state.eventWakes = topics;
        } catch (error) {
          // The server may have stored part of the list (a Linear workspace it couldn't match yet),
          // so no list counts as sent: the next rest sends this one, or an earlier one, again.
          state.eventWakes = null;
          logger.warn("cloud.rest_save_event_wakes_failed", { error: errorText(error) });
        }
      }
    }
    // 6. The open PRs this computer waits on (`daex prs watch`, `daex prs ship`): the server
    // watches them while it rests and wakes it on news. The whole list at every rest, so the
    // server's baseline (head, last change, CI pending) is what this computer saw last; an
    // empty list goes once, to clear the server's.
    if (idle()) {
      const reads = runtimes.map((runtime) => readRuntimePrWatchSnapshots(runtime, logger));
      const { watches, capped } = restPrWakeWatches(reads.flatMap((read) => read.watches));
      const timeLeft = () => deadline - Date.now();
      let serverWatched = false;
      if (reads.some((read) => read.failed)) {
        // A part of the list is unknown: sending the rest would drop the server's rows
        // for the PRs that could not be read. The server keeps its last list; the
        // computer wakes itself for what it can read until the next rest sends a whole one.
        logger.warn("cloud.rest_save_pr_wakes_skipped", { watches: watches.length, reason: "read_failed" });
      } else if ((watches.length > 0 || state.prWakes !== 0) && timeLeft() <= 0) {
        // Out of time: the server keeps its last list and the computer wakes itself.
        logger.warn("cloud.rest_save_pr_wakes_skipped", { watches: watches.length, reason: "out_of_time" });
      } else if (watches.length > 0 || state.prWakes !== 0) {
        try {
          // An older server (null) has no PR wakes: the computer keeps its own timed wake.
          const answer = await api.setPrWakes(instanceId, watches, { timeoutMs: timeLeft() });
          state.prWakes = watches.length;
          // Past the server's limit some PRs went unsent: the computer keeps its own wake for them.
          serverWatched = watches.length > 0 && !capped && answer?.serverWatched === true;
        } catch (error) {
          state.prWakes = null;
          logger.warn("cloud.rest_save_pr_wakes_failed", { watches: watches.length, error: errorText(error) });
        }
      }
      try {
        deps.onPrWakesSynced?.(serverWatched);
      } catch (error) {
        logger.warn("cloud.rest_save_pr_wakes_listener_failed", { error: errorText(error) });
      }
    }
    // A terminal gone from the list no longer needs its mark.
    const kept = new Set(terminals.map(({ row }) => row.id));
    for (const id of Object.keys(state.sessions)) if (!kept.has(id)) delete state.sessions[id];
    writeState(state);
    if (notStarted > 0) report.error = "The save ran out of time; the rest is saved next time.";
    logger.info("cloud.rest_save", {
      reason: options.reason,
      capsules: report.capsules,
      sessions: report.sessions,
      git: report.git,
      skipped: report.skipped,
      proofs: report.proofs ?? 0,
      notStarted,
      ms: Date.now() - started,
    });
    return report;
  };

  /** Saves asked for and not started: a cited-proof save stops for them between files. */
  let savesWaiting = 0;
  const runProof = async (chatIds: readonly string[], deadline: number): Promise<number> => {
    const api = await deps.api().catch(() => null);
    const machineKey = deps.machineKey();
    if (!api || !machineKey || !instanceId || chatIds.length === 0) return 0;
    const state = readState(machineKey);
    const open = await deps.openRuntimes();
    const proof = buildChatProofTasks({
      runtimes: open.map((entry) => entry.runtime),
      savedChats: deps.savedChats?.() ?? null,
      state,
      api,
      machineKey,
      instanceId,
      deadline,
      // A save before a rest or a stop never waits behind this one past the file in hand.
      idle: () => savesWaiting === 0,
      findFfmpeg: deps.proofFfmpeg ?? findProofFfmpeg,
      logger,
      onlyChats: new Set(chatIds),
    });
    if (proof.tasks.length === 0) return 0;
    await runLimited(proof.tasks, UPLOAD_PARALLEL, deadline);
    writeState(state);
    if (proof.counts.sent > 0) logger.info("cloud.cited_proof_save", { chats: chatIds.length, proofs: proof.counts.sent });
    return proof.counts.sent;
  };

  return {
    save: (options) => {
      // The caller's budget starts now, not when an earlier save ends (the server's exec has its own limit).
      const deadline = Date.now() + Math.max(5_000, options.budgetMs);
      savesWaiting += 1;
      const next = queue.catch(() => undefined).then(() => {
        savesWaiting -= 1;
        return run(options, deadline);
      });
      queue = next;
      return next;
    },
    saveProof: ({ chatIds, budgetMs }) => {
      const next = queue.catch(() => undefined).then(() => runProof(chatIds, Date.now() + Math.max(5_000, budgetMs)));
      queue = next;
      return next.catch((error: unknown) => {
        logger.warn("cloud.cited_proof_save_failed", { error: errorText(error) });
        return 0;
      });
    },
  };
}
