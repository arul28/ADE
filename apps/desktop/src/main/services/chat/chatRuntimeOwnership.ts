import { markExpected } from "../../../shared/expectedError";
import os from "node:os";
import path from "node:path";
import { pathsEqual } from "../shared/pathCompare";
import { BRAND } from "../../../shared/brand";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

/**
 * Which brain instance owns a chat's provider runtime.
 *
 * Two ADE brains can legitimately run against ONE ADE home at the same time —
 * `ade serve --socket /tmp/... --no-sync` next to the desktop app is the normal
 * way to poke at a live install. They share `ade.db`, so the second brain sees
 * every chat row the first one is driving, including the `active` ones. Without
 * an owner stamp it reads "an active chat with no runtime attached to ME" as
 * "a chat orphaned by a crash", relaunches the provider process, and then
 * terminalizes the FIRST brain's in-flight turn as interrupted — which is
 * exactly what happened to chat 67757bac on 2026-09-18.
 *
 * `pid` alone is not identity (pids are reused, and a synced row can carry
 * another machine's pid), so ownership is the triple the runtime process
 * registry already heartbeats — `pid` + process `startedAt` — plus a
 * per-process `brainId` and the ADE home the brain was started against.
 */
/**
 * Per-brain-process identity, minted without the crypto RNG.
 *
 * `pid` + this process's wall-clock start instant is already unique on a
 * machine (a reused pid belongs to a later start), and the counter separates
 * two services constructed inside one process, which only happens in tests.
 */
let brainInstanceSeq = 0;
export function nextBrainInstanceId(now: () => number = Date.now, uptimeSeconds: () => number = () => process.uptime()): string {
  brainInstanceSeq += 1;
  const processStartedAtMs = Math.round(now() - uptimeSeconds() * 1_000);
  return `brain-${process.pid}-${processStartedAtMs}-${brainInstanceSeq}`;
}

export type ChatRuntimeOwner = {
  /** Stable for the lifetime of one brain process; survives pid reuse. */
  brainId: string;
  pid: number;
  /**
   * The owning process's incarnation stamp, as `runtime_processes.started_at`
   * records it. Null only for a stamp written before the registry was wired.
   */
  startedAt: string | null;
  /** ADE home the owner ran against — the shared-`ade.db` boundary. */
  adeHome: string | null;
  /** Control socket the owner listens on, when it has one. */
  socketPath?: string | null;
  claimedAt: string;
};

export type ChatRuntimeOwnershipVerdict =
  /** Nothing has ever claimed this chat's runtime (includes pre-upgrade rows). */
  | "legacy"
  /** This very brain process holds it. */
  | "self"
  /** Claimed against a different ADE home by a brain no longer heartbeating here. */
  | "foreign-home"
  /** Claimed by a brain instance this machine can no longer find. */
  | "dead-owner"
  /** Claimed by a brain instance that is still heartbeating. Hands off. */
  | "live-foreign-brain";

/** What a brain answers when the machine brain asks for one of its chats back. */
export type ChatRuntimeReleaseResult =
  /** `not_held`: that brain never held the chat, so there was nothing to stop. */
  | { released: true; reason?: "not_held" }
  /** A turn, an accepted send or background work is running there. */
  | { released: false; reason: "busy" };

export function isChatRuntimeReleaseResult(value: unknown): value is ChatRuntimeReleaseResult {
  if (!value || typeof value !== "object") return false;
  const record = value as { released?: unknown; reason?: unknown };
  if (record.released === true) return record.reason === undefined || record.reason === "not_held";
  return record.released === false && record.reason === "busy";
}

export type ChatRuntimeOwnershipDecision = {
  /** May this brain adopt, relaunch, interrupt, or terminalize the session? */
  adoptable: boolean;
  verdict: ChatRuntimeOwnershipVerdict;
};

export type ChatRuntimeOwnerSelf = {
  brainId: string;
  pid: number;
  startedAt: string | null;
  adeHome: string | null;
  socketPath?: string | null;
};

function trimmedOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length ? value.trim() : null;
}

/** The ADE home this process runs against — the same rule `crsqliteExtension` uses. */
export function resolveAdeHomeForOwnership(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = trimmedOrNull(env.ADE_HOME);
  return path.resolve(fromEnv ?? resolveDefaultAdeHome(null));
}

/**
 * Re-read a persisted owner stamp, dropping anything that cannot identify a
 * process. Unparseable ownership is treated as absent (→ `legacy` → adoptable)
 * rather than as a lock: a corrupt field must never strand a real chat.
 */
export function normalizeChatRuntimeOwner(value: unknown): ChatRuntimeOwner | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<ChatRuntimeOwner>;
  const brainId = trimmedOrNull(record.brainId);
  const pid = typeof record.pid === "number" && Number.isInteger(record.pid) && record.pid > 0 ? record.pid : null;
  if (!brainId || pid == null) return null;
  return {
    brainId,
    pid,
    startedAt: trimmedOrNull(record.startedAt),
    adeHome: trimmedOrNull(record.adeHome),
    ...(trimmedOrNull(record.socketPath) ? { socketPath: trimmedOrNull(record.socketPath) } : {}),
    claimedAt: trimmedOrNull(record.claimedAt) ?? new Date().toISOString(),
  };
}

/**
 * The one ownership rule: a brain only owns and relaunches chats whose runtime
 * it owns.
 *
 * `isProcessIdentityLive` is deliberately injected rather than computed here —
 * it is the process registry's heartbeat-plus-liveness check, which is the only
 * pid probe in this codebase that is correct on Windows as well as POSIX. This
 * module never calls `process.kill` itself.
 */
export function decideChatRuntimeOwnership(args: {
  owner: ChatRuntimeOwner | null | undefined;
  self: ChatRuntimeOwnerSelf;
  isProcessIdentityLive: (pid: number, startedAt: string | null) => boolean;
  platform?: NodeJS.Platform;
}): ChatRuntimeOwnershipDecision {
  const owner = args.owner ?? null;
  // Missing ownership is a legacy record, not a claim. Every chat written
  // before this field existed has to stay recoverable.
  if (!owner) return { adoptable: true, verdict: "legacy" };
  if (owner.brainId === args.self.brainId) return { adoptable: true, verdict: "self" };
  // Same process, earlier chat service (a project reopened inside one brain):
  // a new brainId, but no other brain can be running the chat.
  if (
    owner.pid === args.self.pid
    && (owner.startedAt == null || args.self.startedAt == null || owner.startedAt === args.self.startedAt)
    && (!owner.adeHome || !args.self.adeHome || pathsEqual(owner.adeHome, args.self.adeHome, args.platform))
  ) {
    return { adoptable: true, verdict: "self" };
  }
  // Another brain: adoptable only once its process is gone. This holds across
  // ADE homes too. The process registry lives in the PROJECT database, so a
  // brain under another home that opened this project heartbeats into the same
  // registry. On 2026-10-20 a brain on a scratch home skipped this probe,
  // adopted five chats the installed brain was running, and resumed them on an
  // account it did not have.
  if (args.isProcessIdentityLive(owner.pid, owner.startedAt ?? null)) {
    return { adoptable: false, verdict: "live-foreign-brain" };
  }
  if (owner.adeHome && args.self.adeHome && !pathsEqual(owner.adeHome, args.self.adeHome, args.platform)) {
    return { adoptable: true, verdict: "foreign-home" };
  }
  return { adoptable: true, verdict: "dead-owner" };
}

/**
 * Why this brain refuses to drive a chat a live sibling brain owns.
 *
 * Sending, steering, interrupting or resuming a chat starts (or talks to) its
 * provider process. On a brain that does not hold that process, every one of
 * those used to start a SECOND one for the same chat: both then wrote into one
 * transcript, and killing the duplicate surfaced as a failed turn (lane
 * 9ec98328, 2026-10-09). There is no brain-to-brain proxy, so the honest
 * answer is to name the owner and the socket that reaches it. `ade --socket`
 * is the one form that works for a Unix socket and a Windows named pipe alike.
 */
export class ChatRuntimeOwnedElsewhereError extends Error {
  readonly code = "chat_runtime_owned_elsewhere";
  readonly owner: ChatRuntimeOwner;

  constructor(
    args:
      | {
        sessionId: string;
        owner: ChatRuntimeOwner;
        self: Pick<ChatRuntimeOwnerSelf, "pid" | "socketPath">;
        /** What was refused, as a verb phrase: "send to", "interrupt". */
        action: string;
      }
      | { owner: ChatRuntimeOwner; message: string },
  ) {
    super("message" in args ? args.message : describeChatRuntimeOwnedElsewhere(args));
    this.name = "ChatRuntimeOwnedElsewhereError";
    this.owner = args.owner;
    // Another ADE brain on this computer runs the chat (a lane's test brain,
    // or one still finishing a turn); the message names it. A refusal that
    // protects the chat, not a defect.
    markExpected(this, "environment");
  }
}

export function describeChatRuntimeOwner(owner: Pick<ChatRuntimeOwner, "pid" | "socketPath">): string {
  return owner.socketPath ? `pid ${owner.pid}, socket ${owner.socketPath}` : `pid ${owner.pid}`;
}

/**
 * The machine brain asked the brain holding the chat to hand it back, and that
 * brain is still working in it. Said for a person, not an operator: the next
 * send takes the chat back once the work ends.
 */
export class ChatRuntimeBusyElsewhereError extends ChatRuntimeOwnedElsewhereError {
  constructor(args: { owner: ChatRuntimeOwner }) {
    super({ owner: args.owner, message: describeChatRuntimeBusyElsewhere(args.owner) });
    this.name = "ChatRuntimeBusyElsewhereError";
  }
}

export function describeChatRuntimeBusyElsewhere(owner: Pick<ChatRuntimeOwner, "pid" | "socketPath">): string {
  return [
    `This chat is still working in another copy of ${BRAND.NAME} on this computer (${describeChatRuntimeOwner(owner)}), usually a test copy started from a lane.`,
    `Send again when it finishes and ${BRAND.NAME} takes the chat back, or close that copy.`,
  ].join(" ");
}

export function describeChatRuntimeOwnedElsewhere(args: {
  sessionId: string;
  owner: ChatRuntimeOwner;
  self: Pick<ChatRuntimeOwnerSelf, "pid" | "socketPath">;
  action: string;
}): string {
  const route = args.owner.socketPath
    ? `Run the command against the owner instead: ade --socket "${args.owner.socketPath}" …`
    : "Run the command through the ade CLI of the brain that owns it.";
  return [
    `Chat ${args.sessionId} is running under another ${BRAND.NAME} brain (${describeChatRuntimeOwner(args.owner)}).`,
    `This brain (${describeChatRuntimeOwner(args.self)}) will not ${args.action} it: only the brain running a chat may drive it, and a second one starts a duplicate agent process.`,
    route,
  ].join(" ");
}
