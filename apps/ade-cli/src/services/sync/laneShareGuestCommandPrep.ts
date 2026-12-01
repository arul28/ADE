import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentChatProvider } from "../../../../desktop/src/shared/types/chat";
import { projectAttachmentsDir } from "../../../../desktop/src/shared/chatAttachmentStagingFs";
import { runGit } from "../../../../desktop/src/main/services/git/git";
import { resolvePathWithinRoot } from "../../../../desktop/src/main/services/shared/utils";
import { laneShareEventBeforeCutoff, laneShareIsAdeStatePath } from "./laneShareGuestScrub";
import { pathComparisonKey, pathKey } from "../../../../desktop/src/main/services/shared/pathCompare";
import { MAX_DRAFTS, type AdeMessageAuthor } from "../../../../desktop/src/shared/types/chat";
import { isLaunchProfile, LAUNCH_PROFILE_TOOL_TYPE } from "../../../../desktop/src/shared/cliLaunch";
import {
  LANE_SHARE_CLI_TYPING_UNAVAILABLE,
  LANE_SHARE_CLI_TYPING_UNAVAILABLE_MESSAGE,
  laneShareRightsEnded,
  type LaneShareCliTyping,
} from "../../../../desktop/src/shared/laneShareRights";
import {
  LANE_SHARE_PLAIN_TEXT_ONLY,
  LANE_SHARE_PLAIN_TEXT_ONLY_MESSAGE,
  leadingPromptCommandCharacter,
} from "../../../../desktop/src/shared/messageAuthor";
import { isUserOnlyConsentCard } from "../../../../desktop/src/shared/types/macDesktop";
import { toOptionalString } from "../../../../desktop/src/main/services/shared/utils";
import type { LaneShareMessageClaim, LaneShareRightsStore } from "../../../../desktop/src/main/services/lanes/laneShareRightsStore";
import type { createAgentChatService } from "../../../../desktop/src/main/services/chat/agentChatService";
import {
  LANE_SHARE_MAX_GUEST_COMMENTS_PER_SESSION,
  LANE_SHARE_MAX_GUEST_DRAFTS,
  laneShareCheckLocks,
  laneShareCoAuthorNote,
  laneShareEffectiveModes,
  laneShareGuestMayTypeInto,
  laneShareGuestSessionInfo,
  laneShareGuestSubagentBelongs,
  laneShareGuestTakeRate,
  laneShareInputKindRight,
  laneShareSessionKind,
  laneShareSessionWithinLocks,
  laneShareTypedLineRefusal,
  type LaneShareGuestRefusal,
  type LaneShareGuestRole,
  type LaneShareSessionResolver,
} from "./laneShareGuestPolicy";
import type { SyncRemoteCommandExecutionContext } from "./syncRemoteCommandService";


/**
 * Option values that save an approval past this one request: a guest never
 * picks one (the owner-only rule on saved permissions). Values from the chat
 * service's approval cards: Claude and Pi `allow_session`, Copilot
 * `approve-for-session`, the session approval `allow_always`, the MCP app
 * `always`, and Copilot's `yes_always` for the Auto switch.
 */
const LANE_SHARE_SESSION_WIDE_OPTION_VALUES = new Set([
  "allow_session",
  "approve-for-session",
  // Copilot's "Allow *.example.com for this session".
  "approve-parent-domain",
  "allow_always",
  "always",
  "yes_always",
]);

/**
 * The host's checks of a lane share guest's command that need this host's
 * services (`syncHostService.ts` runs the gate, then this, then the action):
 * the locks against the chat as it is now, the message limits (counted
 * here, before the turn), ownership of the draft, comment or queued message
 * a command names, and the card it answers. Sets the verified author.
 */
export type LaneShareGuestCommandPrepDeps = {
  /** Whether this machine lets a guest type into a CLI (`laneShareCliTypingFor`). */
  cliTyping: LaneShareCliTyping;
  chat: () => ReturnType<typeof createAgentChatService> | null | undefined;
  laneShareRights: LaneShareRightsStore | null;
  logger: { warn(event: string, fields?: Record<string, unknown>): void };
  /** Chats with a turn running now, by the chat's own status events (turn id when it has one). */
  runningTurns: ReadonlyMap<string, string | null>;
  /** Who started the running turn, for turns a guest started. */
  turnOwners: ReadonlyMap<string, { userId: string; turnId: string | null }>;
  resolveSession: LaneShareSessionResolver;
  laneState: (laneId: string | null | undefined) => "active" | "archived" | "missing";
  /** This host's project folder (staged attachments live in its `.ade/attachments`). */
  projectRoot: () => string | null;
  /** The worktree of a lane on this host, or null when it has none. */
  laneWorktreePath: (laneId: string) => string | null;
  /** The guest's history cutoff (`laneShareHistoryCutoff`), null when it may read the history. */
  historyCutoff: (role: LaneShareGuestRole) => number | null;
};

/** Transcript pages (each at most the page budget) a guest's image or diff check reads back at most. */
const LANE_SHARE_EVENT_SCAN_MAX_PAGES = 16;
/** Paths one guest connection keeps as "named by this chat" before the cache starts over. */
const LANE_SHARE_NAMED_PATH_CACHE_MAX = 1_024;


/**
 * A path string as an absolute path on this host, or null: a `file://` URL is
 * read as the path it names, any other URL or a data URI is not a path, and a
 * relative path is taken from `base`.
 */
function laneShareLocalPath(value: string, base: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4_096 || trimmed.includes("\0") || /^data:/i.test(trimmed)) return null;
  let local = trimmed;
  if (/^file:\/\//i.test(local)) {
    try {
      local = fileURLToPath(local);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(local)) {
    return null;
  }
  return path.resolve(path.isAbsolute(local) ? local : path.join(base, local));
}

/** Whether a relative path (either separator) starts in `.ade/` or passes through `.git`. */
function laneShareRelIsPrivate(rel: string): boolean {
  return laneShareIsAdeStatePath(rel) || rel.split(/[\\/]+/).some((segment) => segment.toLowerCase() === ".git");
}

/** A path inside `root` (`path.relative` that does not climb and is not on another drive). */
function laneShareRelInside(root: string, target: string): string | null {
  const rel = path.relative(root, target);
  if (path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) return null;
  return rel;
}

/**
 * The path a guest asked for, as an event string would name it: the string as
 * sent, the resolved path's key, its file name's key (a cheap first filter),
 * and the folder a relative string is read from (the lane's worktree).
 */
type LaneShareWantedPath = { raw: string; key: string; name: string; relativeTo: string };

/** Whether any string in a chat event (bounded walk) names the wanted path. */
function laneShareEventNamesPath(value: unknown, wanted: LaneShareWantedPath, depth = 0): boolean {
  if (typeof value === "string") {
    if (value.trim() === wanted.raw) return true;
    // Cheap first: a string without the file's name is not this path (a
    // `file://` URL may spell the name percent-encoded).
    if (!/^\s*file:/i.test(value) && !pathComparisonKey(value).includes(wanted.name)) return false;
    const local = laneShareLocalPath(value, wanted.relativeTo);
    return local != null && pathKey(local) === wanted.key;
  }
  if (!value || typeof value !== "object" || depth > 12) return false;
  if (Array.isArray(value)) return value.some((entry) => laneShareEventNamesPath(entry, wanted, depth + 1));
  return Object.values(value as Record<string, unknown>).some((entry) => laneShareEventNamesPath(entry, wanted, depth + 1));
}

/** A `/`-separated path with no `./` prefix, as the guest gate normalizes one. */
const slashPath = (value: string): string => value.replace(/\\/g, "/").split("/").filter((segment) => segment !== "" && segment !== ".").join("/");

/** Whether a chat event is the `turn_diff_summary` of these shas that lists `filePath`. */
function laneShareTurnDiffNames(event: unknown, beforeSha: string, afterSha: string, filePath: string): boolean {
  if (!event || typeof event !== "object") return false;
  const record = event as { type?: unknown; beforeSha?: unknown; afterSha?: unknown; files?: unknown };
  if (record.type !== "turn_diff_summary" || record.beforeSha !== beforeSha || record.afterSha !== afterSha) return false;
  return Array.isArray(record.files) && record.files.some((file) => {
    const filePathOf = file && typeof file === "object" ? (file as { path?: unknown }).path : null;
    return typeof filePathOf === "string" && slashPath(filePathOf) === filePath;
  });
}

export function createLaneShareGuestCommandPrep(deps: LaneShareGuestCommandPrepDeps) {
  const laneShareRights = deps.laneShareRights;
  const laneShareRunningTurns = deps.runningTurns;
  const laneShareTurnOwners = deps.turnOwners;
  const resolveLaneShareSession = deps.resolveSession;
  const laneShareLaneState = deps.laneState;

  /**
   * Any typed line, under any rights, on a host that cannot take one: on
   * Windows a CLI starts without exec, so a shell stays when it exits, and
   * the host cannot tell which program reads the keys.
   */
  const laneShareCliTypingRefusal = (): LaneShareGuestRefusal | null =>
    deps.cliTyping.available ? null : { code: LANE_SHARE_CLI_TYPING_UNAVAILABLE, message: LANE_SHARE_CLI_TYPING_UNAVAILABLE_MESSAGE };

  function laneShareGuestOwnsRunningTurn(sessionId: string, role: LaneShareGuestRole): boolean {
    return laneShareTurnOwners.get(sessionId)?.userId === role.userId;
  }

  type LaneShareRun = (action: string, args: Record<string, unknown>) => Promise<unknown>;
  type LaneSharePrepared =
    | {
      ok: true;
      args: Record<string, unknown>;
      claim: LaneShareMessageClaim | null;
      /** A slot held under a cap (`holdItem`) for the item this command makes. */
      hold?: { kind: "draft" | "comment"; holdId: string } | null;
    }
    | { ok: false; refusal: LaneShareGuestRefusal };

  /** A turn runs, or the chat accepted one that has not started yet. */
  function laneShareTurnRunning(summary: { status?: unknown; turnAcceptedAt?: unknown }): boolean {
    return summary.status === "active" || (typeof summary.turnAcceptedAt === "string" && summary.turnAcceptedAt.length > 0);
  }

  /**
   * The turn a guest's message or stop may act on, read from this host's own
   * event tracking with no await before the caller uses it: the guest's own
   * running turn (its id), "no turn" (null) when none runs, or any turn
   * (undefined) with `speak.interruptAnyTurn`. A refusal when someone else's
   * turn runs. The chat service checks the answer again right before it
   * acts (`expectedTurnId`).
   */
  function laneShareExpectedTurn(
    sessionId: string,
    role: LaneShareGuestRole,
    summary: { status?: unknown; turnAcceptedAt?: unknown },
  ): { expected: string | null | undefined } | { refusal: LaneShareGuestRefusal } {
    if (role.rights.speak.interruptAnyTurn) return { expected: undefined };
    const running = laneShareTurnRunning(summary) || laneShareRunningTurns.has(sessionId);
    if (!running) return { expected: null };
    const turnId = laneShareRunningTurns.get(sessionId) ?? laneShareTurnOwners.get(sessionId)?.turnId ?? null;
    if (laneShareGuestOwnsRunningTurn(sessionId, role) && turnId) return { expected: turnId };
    return { refusal: { code: "lane_share_not_your_turn", message: "Someone else's turn is running in this chat. Wait for it to end." } };
  }

  /** A guest's text is a plain prompt: a leading command character is refused (see `leadingPromptCommandCharacter`). */
  function laneSharePlainTextRefusal(text: string, extra: readonly string[] = []): LaneShareGuestRefusal | null {
    return leadingPromptCommandCharacter(text, extra)
      ? { code: LANE_SHARE_PLAIN_TEXT_ONLY, message: LANE_SHARE_PLAIN_TEXT_ONLY_MESSAGE }
      : null;
  }

  /**
   * The pending card a guest names, read from this host's own list. Refused
   * under any rights: a card only the owner may answer
   * (`isUserOnlyConsentCard`), a kind with no mapped right, and a card that
   * is no longer open.
   */
  function laneShareGuestCard(
    sessionId: string | null,
    itemId: string | null,
    role: LaneShareGuestRole,
  ): { kind: string | null; optionValues: Set<string> } | { refusal: LaneShareGuestRefusal } {
    const chat = deps.chat();
    let match: { kind?: unknown; providerMetadata?: unknown; questions?: unknown } | undefined;
    try {
      const pending = chat && sessionId ? chat.listPendingInputs({ sessionId }).requests : [];
      match = itemId ? pending.find((request) => request.itemId === itemId || request.requestId === itemId) : undefined;
    } catch {
      match = undefined;
    }
    if (!match || !sessionId || !itemId) return { refusal: { code: "forbidden_command", message: "That question is no longer open." } };
    const metadata = match.providerMetadata && typeof match.providerMetadata === "object"
      ? match.providerMetadata as Record<string, unknown>
      : null;
    let ownerOnly = isUserOnlyConsentCard(metadata);
    try {
      ownerOnly = ownerOnly || chat?.isUserOnlyPendingInput?.({ sessionId, itemId }) === true;
    } catch {
      ownerOnly = true;
    }
    if (ownerOnly) return { refusal: { code: "lane_share_owner_only", message: "Only the owner can answer this." } };
    const kind = typeof match.kind === "string" ? match.kind : null;
    if (!laneShareInputKindRight(role.rights, kind)) {
      return { refusal: { code: "lane_share_right_missing", message: "Your access to this shared lane does not include this decision." } };
    }
    // The options the card offers, trimmed and in lower case: a guest's
    // answer saves a choice only by picking one of these.
    const optionValues = new Set<string>();
    for (const question of Array.isArray(match.questions) ? match.questions : []) {
      const options = question && typeof question === "object" ? (question as { options?: unknown }).options : null;
      for (const option of Array.isArray(options) ? options : []) {
        const value = option && typeof option === "object" ? (option as { value?: unknown }).value : null;
        if (typeof value === "string") optionValues.add(value.trim().toLowerCase());
      }
    }
    return { kind, optionValues };
  }

  /** Every picked option of an answer, trimmed and in lower case. */
  function laneShareAnswerOptionValues(answerArgs: Record<string, unknown>): string[] {
    const answers = answerArgs.answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return [];
    const values: string[] = [];
    for (const value of Object.values(answers as Record<string, unknown>)) {
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (typeof entry === "string") values.push(entry.trim().toLowerCase());
      }
    }
    return values;
  }

  /** Every free text in a guest's answer to a card: the typed reply and each answer value. */
  function laneShareAnswerTexts(answerArgs: Record<string, unknown>): string[] {
    const texts: string[] = [];
    if (typeof answerArgs.responseText === "string") texts.push(answerArgs.responseText);
    const answers = answerArgs.answers;
    if (answers && typeof answers === "object" && !Array.isArray(answers)) {
      for (const value of Object.values(answers as Record<string, unknown>)) {
        for (const entry of Array.isArray(value) ? value : [value]) if (typeof entry === "string") texts.push(entry);
      }
    }
    return texts;
  }

  const laneShareRefuse = (message: string, code = "forbidden_command"): LaneSharePrepared =>
    ({ ok: false, refusal: { code, message } });

  /**
   * Whether a chat event of this session, from the guest's history cutoff on,
   * passes `matches`: the newest window first (it holds events still being
   * written), then older transcript pages, newest first, at most
   * `LANE_SHARE_EVENT_SCAN_MAX_PAGES`. Anything that cannot be read answers no.
   */
  async function laneShareSessionEventMatches(
    sessionId: string,
    role: LaneShareGuestRole,
    matches: (event: unknown) => boolean,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const chat = deps.chat();
    if (!chat) return false;
    const cutoff = deps.historyCutoff(role);
    const any = (envelopes: readonly unknown[] | undefined) => (envelopes ?? []).some((envelope) =>
      !laneShareEventBeforeCutoff(envelope, cutoff) && matches((envelope as { event?: unknown } | null)?.event));
    try {
      const snapshot = await chat.getChatEventHistory(sessionId, { signal });
      if (any(snapshot.events) || any(snapshot.pinnedEvents)) return true;
      // Older pages start where the window starts (null: nothing older on disk).
      let beforeOffset = snapshot.tailStartOffset;
      for (let page = 0; page < LANE_SHARE_EVENT_SCAN_MAX_PAGES && typeof beforeOffset === "number" && beforeOffset > 0; page += 1) {
        if (signal?.aborted) return false;
        const older = await chat.getChatEventHistoryPage(sessionId, { beforeOffset, signal });
        if (any(older.events)) return true;
        if (!older.hasMore || !(older.startOffset < beforeOffset)) break;
        beforeOffset = older.startOffset;
      }
    } catch (error) {
      deps.logger.warn("sync_host.lane_share_event_scan_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
    return false;
  }

  /** A guest's own message names whatever it likes: it never vouches for a path. */
  const laneShareEventIsGuestMessage = (event: unknown): boolean => {
    const record = event as { type?: unknown; metadata?: { author?: { kind?: unknown } | null } | null } | null;
    return record?.type === "user_message" && record.metadata?.author?.kind === "guest";
  };

  /** Paths each guest connection has seen a chat name, per rights object (new rights, new cache). */
  const namedPathCache = new WeakMap<LaneShareGuestRole, { rights: LaneShareGuestRole["rights"]; keys: Set<string> }>();

  async function laneShareSessionNamesPath(
    sessionId: string,
    role: LaneShareGuestRole,
    wanted: LaneShareWantedPath,
    signal?: AbortSignal,
  ): Promise<boolean> {
    let cache = namedPathCache.get(role);
    if (!cache || cache.rights !== role.rights) {
      cache = { rights: role.rights, keys: new Set() };
      namedPathCache.set(role, cache);
    }
    const cacheKey = `${sessionId}\u0000${wanted.key}`;
    if (cache.keys.has(cacheKey)) return true;
    const named = await laneShareSessionEventMatches(sessionId, role, (event) => !laneShareEventIsGuestMessage(event) && laneShareEventNamesPath(event, wanted), signal);
    if (named) {
      if (cache.keys.size >= LANE_SHARE_NAMED_PATH_CACHE_MAX) cache.keys.clear();
      cache.keys.add(cacheKey);
    }
    return named;
  }

  /** Whether git ignores any of these paths in the worktree. No answer from git: treated as ignored. */
  async function laneShareGitIgnores(worktree: string, rels: string[]): Promise<boolean> {
    const candidates = [...new Set(rels.map(slashPath).filter(Boolean))];
    if (candidates.length === 0) return true;
    try {
      // Exit 0: at least one is ignored. Exit 1: none is. Anything else: no answer.
      const result = await runGit(["check-ignore", "--quiet", "--", ...candidates], { cwd: worktree, timeoutMs: 10_000 });
      return result.exitCode !== 1;
    } catch (error) {
      deps.logger.warn("sync_host.lane_share_check_ignore_failed", { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }

  /**
   * The file a guest's `chat.getImageDataUrl` may read, resolved on this host
   * (links followed), or null. Only two places:
   * - the granted lane's worktree, outside its `.ade/` and `.git`: with the
   *   file right, a file git does not ignore; or one this chat's events name;
   * - the project's staged attachments (`.ade/attachments`), only a file this
   *   chat's own events name. Nothing else under `.ade/` is ever read.
   * Events from before the guest's history cutoff, and a guest's own
   * messages, do not count. A relative
   * path is read from the lane's worktree.
   */
  async function laneShareGuestImagePath(
    role: LaneShareGuestRole,
    sessionId: string,
    laneId: string,
    raw: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const projectRoot = deps.projectRoot();
    const worktree = deps.laneWorktreePath(laneId);
    if (!projectRoot || !worktree) return null;
    const requested = laneShareLocalPath(raw, worktree);
    if (!requested) return null;
    const wanted: LaneShareWantedPath = {
      raw,
      key: pathKey(requested),
      name: pathComparisonKey(path.basename(requested)),
      relativeTo: worktree,
    };
    const named = () => laneShareSessionNamesPath(sessionId, role, wanted, signal);

    // In the lane's worktree: as asked and as resolved, never under `.ade/` or `.git`.
    const askedRel = laneShareRelInside(path.resolve(worktree), requested);
    let worktreeReal: string | null = null;
    let resolved: string | null = null;
    try {
      // The same realpath `resolvePathWithinRoot` uses, so the two spell the path alike.
      worktreeReal = fs.realpathSync.native(worktree);
      resolved = resolvePathWithinRoot(worktree, requested);
    } catch {
      resolved = null;
    }
    const resolvedRel = resolved && worktreeReal ? laneShareRelInside(worktreeReal, resolved) : null;
    if (resolved && askedRel != null && resolvedRel != null && !laneShareRelIsPrivate(askedRel) && !laneShareRelIsPrivate(resolvedRel)) {
      // Any shown file needs the file right; without it, only what this chat names.
      if (role.rights.tools.file && !(await laneShareGitIgnores(worktree, [askedRel, resolvedRel]))) return resolved;
      return (await named()) ? resolved : null;
    }

    // A staged attachment: only one this chat names.
    let attachment: string | null = null;
    try {
      attachment = resolvePathWithinRoot(projectAttachmentsDir(projectRoot), requested);
    } catch {
      attachment = null;
    }
    if (!attachment) return null;
    return (await named()) ? attachment : null;
  }

  function laneShareGuestAuthor(role: LaneShareGuestRole): AdeMessageAuthor {
    return { kind: "guest", userId: role.userId, name: role.name };
  }

  /**
   * Why the host refuses a guest's terminal input, or null to write it. Only
   * into a CLI session of the granted lane, with the typing right, never a
   * shell; one plain line each time (`laneShareTypedLineRefusal`), and each
   * line counts as one message: the claim comes back, for a refund when the
   * line is dropped before it is written.
   */
  function laneShareGuestTypingRefusal(
    role: LaneShareGuestRole,
    payload: Record<string, unknown> | null,
  ): { refusal: LaneShareGuestRefusal } | { claim: LaneShareMessageClaim } {
    const refuse = (refusal: LaneShareGuestRefusal) => ({ refusal });
    const sessionId = payload?.sessionId;
    if (typeof sessionId !== "string") return refuse({ code: "forbidden_command", message: "That session is not part of this shared lane." });
    const unavailable = laneShareCliTypingRefusal();
    if (unavailable) return refuse(unavailable);
    if (laneShareRightsEnded(role.rights, Date.now())) return refuse({ code: "lane_share_ended", message: "This share has ended." });
    if (!laneShareGuestTakeRate(role)) return refuse({ code: "lane_share_rate_limited", message: "Too many requests at once. Wait a moment, then try again." });
    if (!laneShareGuestMayTypeInto(role, sessionId, resolveLaneShareSession)) {
      return refuse({ code: "lane_share_right_missing", message: "Your access to this shared lane does not include typing in this session." });
    }
    // Cached by the check above: no second session read per line.
    if (laneShareLaneState(laneShareGuestSessionInfo(role, sessionId, resolveLaneShareSession)?.laneId) !== "active") {
      return refuse({ code: "lane_share_paused", message: "The owner paused this shared lane." });
    }
    const line = laneShareTypedLineRefusal(payload?.data);
    if (line) return refuse(line);
    // Last: the line counts against the limits.
    return claimLaneShareMessage(role);
  }

  /** Counts one guest message, before its turn. A refusal carries the daily reset. */
  function claimLaneShareMessage(role: LaneShareGuestRole): { claim: LaneShareMessageClaim } | { refusal: LaneShareGuestRefusal } {
    if (!laneShareRights) {
      return { refusal: { code: "lane_share_unavailable", message: "This computer cannot count messages on a shared lane." } };
    }
    const claimed = laneShareRights.claimMessage(role.grantId);
    if (!claimed.ok) return { refusal: claimed.refusal };
    return { claim: claimed.claim };
  }

  /**
   * The checks a guest command needs from this host's services: the locks
   * against the chat as it is now, the message limits (counted here, before
   * the turn), ownership of the draft, comment or queued message it names,
   * and the kind of the card it answers. Sets the verified author.
   */
  /**
   * What a new chat or CLI session of a guest starts with: each value the
   * guest named (already checked against the locks), else the first value the
   * owner allowed, so nothing starts on a host default the locks do not hold.
   * An empty mode lock starts in `default`; an empty reasoning lock leaves the
   * provider's level. Only call it with a non-empty model lock.
   */
  function laneShareNewSessionChoices(rights: LaneShareGuestRole["rights"], gateArgs: Record<string, unknown>) {
    const reasoningEffort = toOptionalString(gateArgs.reasoningEffort) ?? rights.run.reasoningLevels[0] ?? null;
    return {
      modelId: toOptionalString(gateArgs.modelId) ?? rights.run.models[0]!,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      permissionMode: toOptionalString(gateArgs.permissionMode) ?? rights.run.permissionModes[0] ?? "default",
    };
  }

  async function prepareLaneShareGuestCommand(
    action: string,
    gateArgs: Record<string, unknown>,
    role: LaneShareGuestRole,
    context: SyncRemoteCommandExecutionContext,
    run: LaneShareRun,
  ): Promise<LaneSharePrepared> {
    const rights = role.rights;
    const chat = deps.chat();
    const sessionId = toOptionalString(gateArgs.sessionId);
    const summaryOf = async () => (chat && sessionId ? await chat.getSessionSummary(sessionId).catch(() => null) : null);
    const modelExists = async (provider: string | null | undefined, modelId: string): Promise<boolean> => {
      if (!chat) return false;
      try {
        const models = await chat.getAvailableModels({ provider: (provider ?? undefined) as AgentChatProvider | undefined });
        return Array.isArray(models) && models.some((model) => {
          const record = model as { id?: unknown; modelId?: unknown };
          return record.id === modelId || record.modelId === modelId;
        });
      } catch {
        return false;
      }
    };
    switch (action) {
      case "chat.send":
      case "chat.steer": {
        if (typeof gateArgs.text !== "string" || !gateArgs.text.trim()) return laneShareRefuse("Write a message first.", "invalid_args");
        const plain = laneSharePlainTextRefusal(gateArgs.text);
        if (plain) return { ok: false, refusal: plain };
        const summary = await summaryOf();
        if (!summary || !sessionId) return laneShareRefuse("This is not available on a shared lane.");
        const locked = laneShareSessionWithinLocks(rights, summary);
        if (locked) return { ok: false, refusal: locked };
        // A message into a running turn steers it (a send is routed to a
        // steer): only the guest's own turn, unless it may steer any turn.
        // Read after the last await; the service checks it again.
        const turn = laneShareExpectedTurn(sessionId, role, summary);
        if ("refusal" in turn) return { ok: false, refusal: turn.refusal };
        // The right follows what the message does, not the command name: the
        // service starts a turn from a steer into an idle chat and steers with
        // a send into a running one.
        const runningNow = typeof turn.expected === "string"
          || (turn.expected === undefined && (laneShareTurnRunning(summary) || laneShareRunningTurns.has(sessionId)));
        if (runningNow ? !rights.speak.steer : !rights.speak.send) {
          return laneShareRefuse(
            runningNow
              ? "Your access to this shared lane does not include steering a running turn."
              : "Your access to this shared lane does not include starting a turn.",
            "lane_share_right_missing",
          );
        }
        // A guest who may steer any turn names none; bind the state checked
        // here when it lacks the other right, so the service refuses a change.
        let expectedTurn = turn.expected;
        if (expectedTurn === undefined && (!rights.speak.send || !rights.speak.steer)) {
          const runningId = laneShareRunningTurns.get(sessionId) ?? null;
          if (!runningNow) expectedTurn = null;
          else if (runningId) expectedTurn = runningId;
          else if (!rights.speak.send) {
            // A turn with no id yet cannot be bound: if it ended first, the steer would start a turn.
            return laneShareRefuse("A turn is starting in this chat. Try again in a moment.", "lane_share_not_your_turn");
          }
        }
        // Counted after every await and before the turn: one synchronous claim.
        const claimed = claimLaneShareMessage(role);
        if ("refusal" in claimed) return { ok: false, refusal: claimed.refusal };
        // The author makes the text a plain prompt in the chat service: no
        // slash command, shell draft or mention expansion of any provider.
        context.author = laneShareGuestAuthor(role);
        context.agentNote = laneShareCoAuthorNote({ userId: role.userId, name: role.name });
        if (expectedTurn !== undefined) context.expectedTurnId = expectedTurn;
        return { ok: true, args: gateArgs, claim: claimed.claim };
      }
      case "chat.interrupt": {
        const summary = await summaryOf();
        if (!summary || !sessionId) return laneShareRefuse("This is not available on a shared lane.");
        if (rights.speak.interruptAnyTurn) return { ok: true, args: gateArgs, claim: null };
        if (!rights.speak.steer) return laneShareRefuse("You can stop only a turn that you started.", "lane_share_not_your_turn");
        const turn = laneShareExpectedTurn(sessionId, role, summary);
        if ("refusal" in turn) return laneShareRefuse("You can stop only a turn that you started.", "lane_share_not_your_turn");
        // Null: no turn runs, so the stop changes nothing, and the service
        // refuses it if one started meanwhile. A stop of the guest's own turn
        // keeps the chat's queue: messages queued behind it are not the
        // guest's to cancel.
        context.expectedTurnId = turn.expected ?? null;
        return { ok: true, args: { ...gateArgs, mode: "stop_only" }, claim: null };
      }
      case "chat.cancelSteer": {
        const steerId = toOptionalString(gateArgs.steerId);
        if (!steerId || !laneShareRights?.hasItem(role.grantId, "steer", steerId)) return laneShareRefuse("You can remove only your own queued messages.");
        return { ok: true, args: { ...gateArgs, requireQueued: true }, claim: null };
      }
      case "chat.updateSession": {
        // Only a chat the guest created: the owner's chats keep the owner's settings.
        if (!sessionId || !laneShareRights?.hasItem(role.grantId, "chat", sessionId)) {
          return laneShareRefuse("You can change the settings only of a chat that you started.", "lane_share_not_your_chat");
        }
        const summary = await summaryOf();
        if (!summary) return laneShareRefuse("This is not available on a shared lane.");
        // "No change" under an empty lock means the mode the chat really runs
        // in, not its stored legacy label, which can lag the provider's own.
        const effective = laneShareEffectiveModes(summary);
        const locked = laneShareCheckLocks(rights, gateArgs, {
          ...summary,
          permissionMode: effective?.length === 1 ? effective[0]! : null,
        });
        if (locked) return { ok: false, refusal: locked };
        const modelId = toOptionalString(gateArgs.modelId);
        if (modelId && modelId !== summary.modelId && !(await modelExists(summary.provider, modelId))) {
          return laneShareRefuse("The model the owner allowed is not available on this computer now.", "lane_share_model_unavailable");
        }
        return { ok: true, args: gateArgs, claim: null };
      }
      case "chat.create": {
        const provider = toOptionalString(gateArgs.provider);
        if (!provider) return laneShareRefuse("Choose a provider.", "invalid_args");
        // A new chat has no current model: with no model lock there is no
        // model a guest may pick, and no provider default is used.
        if (rights.run.models.length === 0) {
          return laneShareRefuse("The owner has not allowed a model for new chats on this shared lane.", "lane_share_model_locked");
        }
        const locked = laneShareCheckLocks(rights, gateArgs, null);
        if (locked) return { ok: false, refusal: locked };
        const choices = laneShareNewSessionChoices(rights, gateArgs);
        if (!(await modelExists(provider, choices.modelId))) {
          return laneShareRefuse("The model the owner allowed is not available on this computer now.", "lane_share_model_unavailable");
        }
        return { ok: true, args: { ...gateArgs, ...choices }, claim: null };
      }
      case "work.startCliSession": {
        const provider = toOptionalString(gateArgs.provider)?.toLowerCase() ?? null;
        // Never a shell: only a launch profile whose session tool type is an
        // agent CLI this host tracks. An unknown provider is refused.
        if (!isLaunchProfile(provider) || laneShareSessionKind(LAUNCH_PROFILE_TOOL_TYPE[provider]) !== "cli") {
          return laneShareRefuse("A guest cannot start a shell.");
        }
        if (rights.run.models.length === 0) {
          return laneShareRefuse("The owner has not allowed a model for new sessions on this shared lane.", "lane_share_model_locked");
        }
        const locked = laneShareCheckLocks(rights, gateArgs, null);
        if (locked) return { ok: false, refusal: locked };
        // A missing model or mode would start the CLI on its own default.
        const started: Record<string, unknown> = { ...gateArgs, ...laneShareNewSessionChoices(rights, gateArgs) };
        if (typeof gateArgs.initialInput === "string" && gateArgs.initialInput.trim()) {
          // First: a host that takes no typed line says so under any rights.
          const unavailable = laneShareCliTypingRefusal();
          if (unavailable) return { ok: false, refusal: unavailable };
          if (!rights.run.typeInCliSessions) return laneShareRefuse("Your access to this shared lane does not include typing in a CLI.", "lane_share_right_missing");
          // No line a CLI reads as a command (`/`, `!`, and `#` for Claude's memory line).
          for (const line of gateArgs.initialInput.split(/\r\n|\r|\n/)) {
            const plain = laneSharePlainTextRefusal(line, ["#"]);
            if (plain) return { ok: false, refusal: plain };
          }
          const claimed = claimLaneShareMessage(role);
          if ("refusal" in claimed) return { ok: false, refusal: claimed.refusal };
          return { ok: true, args: started, claim: claimed.claim };
        }
        const { initialInput: _initialInput, ...rest } = started;
        return { ok: true, args: rest, claim: null };
      }
      case "chat.approve":
      case "chat.respondToInput":
      case "chat.dismissPendingInput": {
        if (gateArgs.planAction != null) return laneShareRefuse("Only the owner can start an implementation chat from a plan.", "lane_share_owner_only");
        // "For the whole session" saves the choice: Claude writes the
        // suggested rules to its settings, Codex keeps the grant or the MCP
        // answer. That changes this computer's setup, so only the owner does it.
        // The choice is saved by the decision or by a picked option (Claude's
        // and Pi's "Allow for Session", Copilot's session approval, the
        // "always" answers). The chat service reads both trimmed, so this does too.
        const ownerOnlySave = { ok: false as const, refusal: { code: "lane_share_owner_only", message: "Only the owner can allow this for the whole session." } };
        const decision = typeof gateArgs.decision === "string" ? gateArgs.decision.trim().toLowerCase() : "";
        if (decision === "accept_for_session" || decision === "acceptforsession") return ownerOnlySave;
        // An answer can reach the agent as a message (a question answered by
        // sending): it stays a plain prompt.
        for (const text of laneShareAnswerTexts(gateArgs)) {
          const plainText = laneSharePlainTextRefusal(text);
          if (plainText) return { ok: false, refusal: plainText };
        }
        const card = laneShareGuestCard(sessionId ?? null, toOptionalString(gateArgs.itemId) ?? null, role);
        if ("refusal" in card) return { ok: false, refusal: card.refusal };
        // A picked option saves the choice only when the card offers it as an
        // option: a typed "Always" in a question is a plain answer.
        if (laneShareAnswerOptionValues(gateArgs).some((value) =>
          LANE_SHARE_SESSION_WIDE_OPTION_VALUES.has(value) && card.optionValues.has(value)
        )) return ownerOnlySave;
        // An approved plan returns the chat to its mode before the plan: that
        // mode must be one the owner allowed.
        if (card.kind === "plan_approval" && action !== "chat.dismissPendingInput" && gateArgs.decision !== "decline" && gateArgs.decision !== "cancel") {
          const summary = await summaryOf();
          if (!summary) return laneShareRefuse("This is not available on a shared lane.");
          const locked = laneShareSessionWithinLocks(rights, summary);
          if (locked) return { ok: false, refusal: locked };
          // After the await: the card is still open and still the same one.
          const again = laneShareGuestCard(sessionId ?? null, toOptionalString(gateArgs.itemId) ?? null, role);
          if ("refusal" in again) return { ok: false, refusal: again.refusal };
        }
        return { ok: true, args: gateArgs, claim: null };
      }
      case "chat.createDraft": {
        if (typeof gateArgs.text !== "string" || !gateArgs.text.trim()) return laneShareRefuse("A draft cannot be empty.", "invalid_args");
        // The owner can send the draft later; it stays a plain prompt then too.
        const plainText = laneSharePlainTextRefusal(gateArgs.text);
        if (plainText) return { ok: false, refusal: plainText };
        if (!laneShareRights) return laneShareRefuse("This computer cannot keep drafts for a shared lane.", "lane_share_unavailable");
        // A new draft past the cap would push out the owner's oldest one.
        const drafts = await run("chat.listDrafts", {}).catch(() => null);
        const plain = Array.isArray(drafts) ? drafts.filter((draft) => (draft as { kind?: unknown })?.kind !== "scheduled").length : MAX_DRAFTS;
        if (plain >= MAX_DRAFTS) return laneShareRefuse("The owner's drafts are full on this computer.", "lane_share_limit");
        // After the last await: count and hold the slot in one statement.
        const holdId = laneShareRights.holdItem(role.grantId, "draft", toOptionalString(gateArgs.originSessionId) ?? null, LANE_SHARE_MAX_GUEST_DRAFTS);
        if (!holdId) {
          return laneShareRefuse(`You can keep ${LANE_SHARE_MAX_GUEST_DRAFTS} drafts on a shared lane. Remove one first.`, "lane_share_limit");
        }
        context.author = laneShareGuestAuthor(role);
        return { ok: true, args: gateArgs, claim: null, hold: { kind: "draft", holdId } };
      }
      case "chat.updateDraft":
      case "chat.deleteDraft": {
        const id = toOptionalString(gateArgs.id);
        if (!id || !laneShareRights?.hasItem(role.grantId, "draft", id)) return laneShareRefuse("You can change only your own drafts.");
        // An edit keeps the draft a plain prompt, as its first text was.
        if (action === "chat.updateDraft" && typeof gateArgs.text === "string") {
          const plainText = laneSharePlainTextRefusal(gateArgs.text);
          if (plainText) return { ok: false, refusal: plainText };
        }
        return { ok: true, args: gateArgs, claim: null };
      }
      case "chat.createThreadComment": {
        if (!laneShareRights || !sessionId) return laneShareRefuse("This computer cannot keep comments for a shared lane.", "lane_share_unavailable");
        const holdId = laneShareRights.holdItem(role.grantId, "comment", sessionId, LANE_SHARE_MAX_GUEST_COMMENTS_PER_SESSION, true);
        if (!holdId) {
          return laneShareRefuse(`You can keep ${LANE_SHARE_MAX_GUEST_COMMENTS_PER_SESSION} comments on one chat.`, "lane_share_limit");
        }
        context.author = laneShareGuestAuthor(role);
        return { ok: true, args: gateArgs, claim: null, hold: { kind: "comment", holdId } };
      }
      case "chat.updateThreadComment":
      case "chat.deleteThreadComment": {
        const commentId = toOptionalString(gateArgs.commentId);
        if (!commentId || !laneShareRights?.hasItem(role.grantId, "comment", commentId)) {
          return laneShareRefuse("You can change only your own comments.");
        }
        return { ok: true, args: gateArgs, claim: null };
      }
      case "chat.getSubagentTranscript": {
        // A provider reads a child by the id it is given: the id must be a
        // subagent the host itself lists for this chat.
        let belongs = false;
        try {
          belongs = laneShareGuestSubagentBelongs(await run("chat.listSubagents", { sessionId }), gateArgs);
        } catch {
          belongs = false;
        }
        return belongs ? { ok: true, args: gateArgs, claim: null } : laneShareRefuse("This is not available on a shared lane.");
      }
      case "chat.getImageDataUrl": {
        // The lane comes from this host's own row of the session (the gate checked it).
        const laneId = sessionId ? laneShareGuestSessionInfo(role, sessionId, resolveLaneShareSession)?.laneId ?? null : null;
        const raw = toOptionalString(gateArgs.path);
        const filePath = laneId && sessionId && raw
          ? await laneShareGuestImagePath(role, sessionId, laneId, raw, context.signal)
          : null;
        if (!filePath) return laneShareRefuse("That image is not part of this shared lane.");
        return { ok: true, args: { sessionId, path: filePath }, claim: null };
      }
      case "chat.getTurnFileDiff": {
        const laneId = sessionId ? laneShareGuestSessionInfo(role, sessionId, resolveLaneShareSession)?.laneId ?? null : null;
        const beforeSha = toOptionalString(gateArgs.beforeSha);
        const afterSha = toOptionalString(gateArgs.afterSha);
        const filePath = toOptionalString(gateArgs.filePath);
        if (!laneId || !sessionId || !beforeSha || !afterSha || !filePath || !deps.laneWorktreePath(laneId)) {
          return laneShareRefuse("This is not available on a shared lane.");
        }
        // A provider names commits of any lane (one object store): only a
        // change this chat's own turn reported, in the lane's worktree.
        const reported = await laneShareSessionEventMatches(
          sessionId,
          role,
          (event) => laneShareTurnDiffNames(event, beforeSha, afterSha, filePath),
          context.signal,
        );
        if (!reported) return laneShareRefuse("That change is not part of this shared chat.");
        return { ok: true, args: { ...gateArgs, laneId }, claim: null };
      }
      default:
        return { ok: true, args: gateArgs, claim: null };
    }
  }

  /** Records what the guest wrote or queued, so only it may change it and a revoke can remove it. */
  function recordLaneShareGuestResult(action: string, gateArgs: Record<string, unknown>, role: LaneShareGuestRole, result: unknown): void {
    if (!laneShareRights) return;
    const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const sessionId = toOptionalString(gateArgs.sessionId) ?? null;
    try {
      if ((action === "chat.send" || action === "chat.steer") && sessionId) {
        laneShareRights.addItem(role.grantId, "turn", sessionId, sessionId);
        const steerId = toOptionalString(record.steerId);
        if (steerId && record.queued === true) laneShareRights.addItem(role.grantId, "steer", steerId, sessionId);
      } else if (action === "chat.cancelSteer") {
        const steerId = toOptionalString(gateArgs.steerId);
        if (steerId) laneShareRights.removeItem(role.grantId, "steer", steerId);
      } else if (action === "chat.create") {
        const id = toOptionalString(record.id) ?? toOptionalString(record.sessionId);
        if (id) laneShareRights.addItem(role.grantId, "chat", id, id);
      } else if (action === "chat.deleteDraft") {
        const id = toOptionalString(gateArgs.id);
        if (id) laneShareRights.removeItem(role.grantId, "draft", id);
      } else if (action === "chat.deleteThreadComment") {
        const id = toOptionalString(gateArgs.commentId);
        if (id) laneShareRights.removeItem(role.grantId, "comment", id);
      }
    } catch (error) {
      deps.logger.warn("sync_host.lane_share_record_failed", {
        action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A guest's draft list holds only its own drafts. */
  function filterLaneShareGuestOwnItems(action: string, result: unknown, role: LaneShareGuestRole): unknown {
    if (action !== "chat.listDrafts") return result;
    if (!Array.isArray(result) || !laneShareRights) return [];
    return result.filter((draft) => {
      const id = toOptionalString((draft as { id?: unknown } | null)?.id);
      return id != null && laneShareRights.hasItem(role.grantId, "draft", id);
    });
  }

  return {
    prepareLaneShareGuestCommand,
    recordLaneShareGuestResult,
    filterLaneShareGuestOwnItems,
    laneShareGuestTypingRefusal,
  };
}
