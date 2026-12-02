import { getErrorMessage } from "../../../../desktop/src/main/services/shared/utils";
import { redactOutgoingChatText } from "../../../../desktop/src/main/utils/redaction";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import type { RemoteMcpActivityEntry, RemoteMcpConnectionSummary } from "../../../../desktop/src/shared/types/remoteMcp";
import {
  MCP_EVENT_NAMES,
  mcpChatSource,
  mcpDeletedChat,
  mcpHubCovers,
  mcpHubHead,
  mcpHubPositionAt,
  onMcpEvent,
  QUIET_SETTLE_MS,
  readMcpHub,
  type McpChatIdentity,
  type McpEventName,
  type McpHubEntry,
} from "./remoteMcpEventHub";
import {
  CHAT_EVENT_NAMES,
  DEFAULT_MAX_EVENTS,
  EVENTS_ERROR,
  MAX_EVENTS,
  MAX_REPLY_CHARS,
  McpEventsError,
  boundedInteger,
  decodeCursor,
  decodePosition,
  encodeCursor,
  encodePosition,
  eventName,
  invalid,
  isRecord,
  listMcpEventTypes,
  parseFilter,
  EVENTS_HERE_TOOL_NAME,
  EVENTS_POLL_TOOL_NAME,
  eventsPollText,
  type EventFilter,
  type FollowLane,
  type MachineRead,
  type McpOccurrence,
  type ReadHereArgs,
} from "./remoteMcpEventCatalog";
import { createMcpWebhooks } from "./remoteMcpEventWebhooks";
import { eventSummary } from "./remoteMcpEventSummary";
import { createMcpFollows, FOLLOW_TOOL_NAME } from "./remoteMcpFollow";
import { NO_CALL_CONTEXT, toolError, type RemoteMcpCallContext, type RemoteMcpMachineRouter, type RemoteMcpRosterMachine, type RemoteMcpToolResult } from "./remoteMcpForward";
import type { RemoteMcpVault } from "./remoteMcpStore";
import { accountCopiesIn, projectsNamed, type RemoteMcpProject } from "./remoteMcpProjects";

/**
 * ADE MCP Events: SEP-3415 (`io.modelcontextprotocol/events`) over the
 * account address, from the machine hubs (remoteMcpEventHub.ts).
 *
 * - `events/poll` reads every machine of the account: this one directly, the
 *   others by one forwarded call each. The cursor holds one position per
 *   machine, so a machine that was offline catches up when it is back.
 * - `events/subscribe` (webhooks) is in remoteMcpEventWebhooks.ts: each machine
 *   POSTs its own events. Nothing goes through ADE's servers.
 * - `events/stream` is not offered: the relay holds no open stream.
 *
 * The event types, argument checks and cursors are in remoteMcpEventCatalog.ts.
 */

const NEXT_POLL_MS = 15_000;
const FORWARD_TIMEOUT_MS = 12_000;
/** A reply read finds nothing this soon after the turn: read again next time instead of keeping "no reply". */
const REPLY_RETRY_WINDOW_MS = 5_000;

export type McpEventsDeps = {
  machines: RemoteMcpMachineRouter;
  listProjects: () => RemoteMcpProject[];
  /** The account's projects as this computer last read them, or null when signed out or never read. */
  accountProjects?: () => Readonly<Record<string, AccountProjectView>> | null;
  vault: RemoteMcpVault;
  /** The connection behind a principal, or null when it was removed. */
  connection: (id: string) => RemoteMcpConnectionSummary | null;
  /** This machine answers ADE MCP now; one that doesn't sends no webhooks. */
  servingHere: () => boolean;
  /** Pushes the vault soon, so the other machines see a new subscription. */
  syncSoon: () => void;
  /** Settings → ADE MCP activity. */
  record: (entry: Omit<RemoteMcpActivityEntry, "at">) => void;
  warn?: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
};

export function createRemoteMcpEvents(deps: McpEventsDeps) {
  const now = deps.now ?? Date.now;
  const warn = (event: string, data: Record<string, unknown> = {}) => deps.warn?.(event, data);
  const selfKey = (): string => deps.machines.thisMachine().key || "here";

  // ── Reading this machine's events ──────────────────────────────────────────

  /** Sessions whose chat read already failed and was logged: one line per chat, not one per event. */
  const readFailuresLogged = new Set<string>();
  const readFailed = (what: "identity" | "reply", sessionId: string) => (error: unknown): null => {
    const key = `${what}:${sessionId}`;
    if (!readFailuresLogged.has(key) && readFailuresLogged.size < 500) {
      readFailuresLogged.add(key);
      warn("remote_mcp.events_chat_read_failed", { what, sessionId, error: getErrorMessage(error) });
    }
    return null;
  };

  const identities = new WeakMap<McpHubEntry, Promise<McpChatIdentity | null>>();
  /** A reply read that failed: unknown, never taken for "no reply". */
  const REPLY_READ_FAILED = Symbol("reply read failed");
  type ReplyRead = Record<string, unknown> | null | typeof REPLY_READ_FAILED;
  const replies = new WeakMap<McpHubEntry, Promise<ReplyRead>>();

  const identityOf = (entry: McpHubEntry): Promise<McpChatIdentity | null> => {
    let pending = identities.get(entry);
    if (!pending) {
      const source = entry.sessionId ? mcpChatSource(entry.projectId) : null;
      pending = source && entry.sessionId ? source.identity(entry.sessionId).catch(readFailed("identity", entry.sessionId)) : Promise.resolve(null);
      identities.set(entry, pending);
    }
    return pending;
  };
  // Read when it happens, while its project's runtime is open: a subagent's event read after
  // that runtime closed still shows its parent, so a filter that leaves subagents out holds.
  onMcpEvent((entry) => {
    if (entry.sessionId && entry.name !== "chat.deleted" && CHAT_EVENT_NAMES.has(entry.name)) void identityOf(entry);
  });

  const replyOf = (entry: McpHubEntry): Promise<ReplyRead> => {
    let pending = replies.get(entry);
    if (!pending) {
      const source = mcpChatSource(entry.projectId);
      const sessionId = entry.sessionId;
      pending = source && sessionId
        ? source.finalReply(sessionId, entry.turnId, entry.turnStartedAt, entry.at, entry.nextTurnStartedAt).then((reply) => {
          if (!reply?.text.trim()) return null;
          const text = redactOutgoingChatText(reply.text.trim());
          return {
            text: text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS - 1)}…` : text,
            messageId: reply.messageId,
            ...(text.length > MAX_REPLY_CHARS ? { truncated: true } : {}),
          };
        }).catch((error: unknown): ReplyRead => {
          readFailed("reply", sessionId)(error);
          return REPLY_READ_FAILED;
        })
        : Promise.resolve(null);
      replies.set(entry, pending);
      // Just after the turn, the reply may still be on its way to the file. A failed read is
      // not kept either: the next read of this event tries once more.
      void pending.then((reply) => {
        const retry = reply === REPLY_READ_FAILED || (!reply && now() - entry.at < REPLY_RETRY_WINDOW_MS);
        if (retry && replies.get(entry) === pending) replies.delete(entry);
      });
    }
    return pending;
  };

  const projectIdsNamed = (projects: readonly RemoteMcpProject[], requested: string): Set<string> =>
    new Set(projectsNamed(projects, requested).map((project) => project.projectId));

  const occurrenceOf = async (
    entry: McpHubEntry,
    filter: EventFilter,
    projectNames: ReadonlyMap<string, { name: string; accountProjectId: string | null }>,
  ): Promise<McpOccurrence | null> => {
    const chat = CHAT_EVENT_NAMES.has(entry.name);
    // A deleted chat has no summary left: the hub kept what it was.
    const identity = chat && entry.sessionId ? (await identityOf(entry)) ?? mcpDeletedChat(entry.sessionId) : null;
    const parentSessionId = identity?.parentSessionId ?? null;
    if (parentSessionId && !filter.includeSubagents) return null;
    const self = deps.machines.thisMachine();
    const data: Record<string, unknown> = chat
      ? {
        title: identity?.title ?? null,
        laneId: identity?.laneId ?? null,
        ...entry.data,
        sessionId: entry.sessionId,
        parentSessionId,
        ...(entry.name === "chat.deleted" ? {} : { turnId: entry.turnId }),
      }
      : { ...entry.data };
    // A chat's name, live or kept from its deletion, is chat text like its reply.
    if (typeof data.title === "string") data.title = redactOutgoingChatText(data.title);
    // A turn that may be quiet needs its reply read to tell, even when the app left the reply out.
    const readsReply = entry.name === "chat.turn_ended" && (filter.includeReply || entry.quietIfNoReply === true);
    const read = readsReply ? await replyOf(entry) : undefined;
    // undefined: not read, or the read failed. A failed read never makes a turn quiet: it comes without its reply.
    const reply = read === REPLY_READ_FAILED ? undefined : read;
    if (entry.quietIfNoReply && reply === null) {
      if (!filter.includeQuiet) return null;
      data.quiet = true;
    }
    if (reply && filter.includeReply) data.reply = reply;
    const project = projectNames.get(entry.projectId);
    data.projectId = entry.projectId;
    data.project = project?.name ?? null;
    if (project?.accountProjectId) data.accountProjectId = project.accountProjectId;
    data.machine = { key: self.key, name: self.name };
    // The reply's text reaches the summary only when the app asked for the reply.
    const summaryReply = reply === undefined ? undefined
      : reply === null ? null
      : filter.includeReply && typeof reply.text === "string" ? reply.text
      : filter.includeReply ? null : undefined;
    data.summary = eventSummary(entry.name, data, summaryReply);
    return { eventId: entry.eventId, name: entry.name, timestamp: new Date(entry.at).toISOString(), data };
  };

  const readHere = async (args: ReadHereArgs): Promise<MachineRead> => {
    const given = decodePosition(args.part);
    const after = given ?? (args.sinceMs !== null ? mcpHubPositionAt(args.sinceMs) : null);
    // No position here yet: a start before this brain run (or before the oldest event kept) is a gap.
    const sinceGap = !given && args.sinceMs !== null && !mcpHubCovers(args.sinceMs);
    // One project list per read: it reads the registry and git config.
    const projectList = deps.listProjects();
    const projectNames = new Map(projectList.map((project) => [project.projectId, { name: project.displayName, accountProjectId: project.accountProjectId ?? null }]));
    const projects = args.filter.project ? projectIdsNamed(projectList, args.filter.project) : null;
    // A chat follow's lane: that lane's PR events, which name no chat, come with the chat's own.
    const lane = args.filter.session ? args.filter.lane ?? null : null;
    const laneProjects = lane ? projectIdsNamed(projectList, lane.project) : null;
    const laneEvent = (entry: McpHubEntry): boolean => lane !== null && laneProjects !== null
      && entry.name === "pr.changed" && entry.data.laneId === lane.laneId && laneProjects.has(entry.projectId);
    const page = readMcpHub({
      after,
      match: (entry) => args.filter.names.has(entry.name)
        && (!projects || projects.has(entry.projectId))
        && (!args.filter.session || entry.sessionId === args.filter.session || laneEvent(entry)),
      max: 1_000,
      notBefore: args.maxAgeMs !== null ? now() - args.maxAgeMs : null,
    });
    const events: MachineRead["events"] = [];
    let next = page.next;
    let hasMore = page.hasMore;
    let waitMs: number | null = null;
    for (const entry of page.entries) {
      if (events.length >= args.max) {
        hasMore = true;
        next = { boot: next.boot, seq: events[events.length - 1]!.seq };
        break;
      }
      // Too soon to tell a quiet turn from one whose reply is still being written: the read stops before it.
      const age = now() - entry.at;
      if (entry.quietIfNoReply && age < QUIET_SETTLE_MS) {
        next = { boot: next.boot, seq: entry.seq - 1 };
        hasMore = false;
        waitMs = QUIET_SETTLE_MS - age;
        break;
      }
      const occurrence = await occurrenceOf(entry, args.filter, projectNames);
      if (occurrence) events.push({ occurrence, seq: entry.seq });
    }
    return { events, part: encodePosition(next), truncated: page.truncated || sinceGap, hasMore, ...(waitMs !== null ? { waitMs } : {}) };
  };

  // ── Machines ───────────────────────────────────────────────────────────────

  type Target = { key: string; name: string; here: boolean; machine: RemoteMcpRosterMachine | null; reason: string | null };

  /** The key of the machine `machine` names. Refused when the connection can't reach it or it is left out of ADE MCP. */
  const machineKeyNamed = async (connection: RemoteMcpConnectionSummary, machine: string): Promise<string> => {
    const router = deps.machines;
    const resolved = await router.resolve(machine);
    if (resolved.kind === "error") throw invalid(resolved.message);
    const key = resolved.kind === "here" ? selfKey() : resolved.machine.machineKey;
    const onlyKey = connection.onlyMachine?.machineKey ?? null;
    if (onlyKey && key !== onlyKey) throw new McpEventsError(EVENTS_ERROR.forbidden, "This connection reaches one machine only, and that isn't it.");
    if (resolved.kind === "remote" && !resolved.machine.included) {
      throw invalid(router.unavailableReason(resolved.machine) ?? `${resolved.machine.name} is left out of DAEX MCP.`);
    }
    return key;
  };

  /** The machines a read covers: all the connection reaches, or the one `machine` names. */
  const targetsFor = async (connection: RemoteMcpConnectionSummary, machine: string | null): Promise<Target[]> => {
    const router = deps.machines;
    const self = router.thisMachine();
    const onlyKey = machine ? await machineKeyNamed(connection, machine) : connection.onlyMachine?.machineKey ?? null;
    const roster = await router.roster();
    const targets: Target[] = [];
    if (!onlyKey || onlyKey === selfKey()) targets.push({ key: selfKey(), name: self.name, here: true, machine: null, reason: null });
    for (const entry of roster) {
      if (entry.isThisMachine || !entry.included || (onlyKey && entry.machineKey !== onlyKey)) continue;
      targets.push({ key: entry.machineKey, name: entry.name, here: false, machine: entry, reason: router.unavailableReason(entry) });
    }
    return targets;
  };

  const readThere = async (
    target: Target,
    context: RemoteMcpCallContext,
    request: { names: McpEventName[]; arguments: Record<string, unknown>; part: string | null; since: number; max: number; maxAgeMs: number | null },
  ): Promise<MachineRead | null> => {
    if (!target.machine || target.reason) return null;
    const result = await deps.machines.forward(target.machine, { name: EVENTS_HERE_TOOL_NAME, arguments: request }, context, FORWARD_TIMEOUT_MS)
      .catch(() => null);
    const read = result && !result.isError ? result.structuredContent : null;
    if (!isRecord(read) || !Array.isArray(read.events) || typeof read.part !== "string") return null;
    return read as unknown as MachineRead;
  };

  /** One forwarded `ade_events_here` call: this machine's part of an account-wide read. */
  const answerHere = async (input: Record<string, unknown>): Promise<MachineRead> => {
    const names = Array.isArray(input.names) ? input.names.map(eventName) : [eventName(input.name)];
    return await readHere({
      filter: parseFilter(names, input.arguments),
      part: typeof input.part === "string" ? input.part : null,
      sinceMs: typeof input.since === "number" ? input.since : null,
      max: boundedInteger(input.max, "max", DEFAULT_MAX_EVENTS, 1, MAX_EVENTS),
      maxAgeMs: boundedInteger(input.maxAgeMs, "maxAgeMs", null, 0, Number.MAX_SAFE_INTEGER),
    });
  };

  /** Every machine's matching events after the cursor, oldest first. */
  const pollAccount = async (
    connection: RemoteMcpConnectionSummary,
    context: RemoteMcpCallContext,
    request: { names: McpEventName[]; arguments: unknown; cursor: unknown; maxEvents: unknown; maxAgeMs: unknown },
  ) => {
    const filter = parseFilter(request.names, request.arguments);
    const max = boundedInteger(request.maxEvents, "maxEvents", DEFAULT_MAX_EVENTS, 1, MAX_EVENTS);
    const maxAgeMs = boundedInteger(request.maxAgeMs, "maxAgeMs", null, 0, Number.MAX_SAFE_INTEGER);
    const cursor = decodeCursor(request.cursor);
    const targets = await targetsFor(connection, filter.machine);
    const argumentsForward = isRecord(request.arguments) ? { ...request.arguments } : {};
    delete argumentsForward.machine;
    if (!cursor) {
      // Null starts now. Each machine it reaches gives its own position now (a read from the
      // far future is its newest), so a machine whose clock is behind this one's misses
      // nothing. One it can't reach starts from this machine's time when it is back.
      const startAt = now();
      const parts: Record<string, string> = {};
      await Promise.all(targets.map(async (target) => {
        const part = target.here
          ? encodePosition(mcpHubHead())
          : (await readThere(target, context, { names: request.names, arguments: argumentsForward, part: null, since: Number.MAX_SAFE_INTEGER, max: 1, maxAgeMs: null }))?.part;
        if (part) parts[target.key] = part;
      }));
      return { events: [] as McpOccurrence[], cursor: encodeCursor({ t: startAt, m: parts }), truncated: false, hasMore: false, unread: [] as Array<{ key: string; name: string; reason: string }> };
    }
    const reads = await Promise.all(targets.map(async (target) => {
      const part = cursor.m[target.key] ?? null;
      const read = target.here
        ? await readHere({ filter, part, sinceMs: cursor.t, max, maxAgeMs })
        : await readThere(target, context, { names: request.names, arguments: argumentsForward, part, since: cursor.t, max, maxAgeMs });
      return { target, read };
    }));
    const merged = reads.flatMap(({ target, read }) => (read?.events ?? []).map((event, index) => ({ ...event, key: target.key, index })))
      .sort((left, right) => left.occurrence.timestamp.localeCompare(right.occurrence.timestamp));
    // A page keeps the first events of each machine in that machine's own order, so no
    // machine's cursor moves past an event the page left out.
    const cut = merged.slice(0, max);
    const keptCount = new Map<string, number>();
    for (const { target } of reads) {
      const indexes = new Set(cut.filter((event) => event.key === target.key).map((event) => event.index));
      let count = 0;
      while (indexes.has(count)) count += 1;
      keptCount.set(target.key, count);
    }
    const kept = cut.filter((event) => event.index < (keptCount.get(event.key) ?? 0));
    const parts: Record<string, string> = { ...cursor.m };
    let hasMore = merged.length > kept.length;
    for (const { target, read } of reads) {
      // Unreachable now: its position stays, and it catches up when it is back.
      if (!read) continue;
      const mine = kept.filter((event) => event.key === target.key);
      if (mine.length < read.events.length) {
        // Cut short by the page: resume after the last event kept, in the same brain run.
        const position = decodePosition(read.part);
        if (position) parts[target.key] = encodePosition({ boot: position.boot, seq: mine.length ? mine[mine.length - 1]!.seq : Math.max(0, read.events[0]!.seq - 1) });
      } else {
        parts[target.key] = read.part;
      }
      if (read.hasMore) hasMore = true;
    }
    return {
      events: kept.map((event) => event.occurrence),
      cursor: encodeCursor({ t: cursor.t, m: parts }),
      truncated: reads.some(({ read }) => read?.truncated === true),
      hasMore,
      // Offline, asleep, or on an ADE without Events: their events come on a later poll.
      unread: reads.filter(({ read }) => !read).map(({ target }) => ({ key: target.key, name: target.name, reason: target.reason ?? "no_answer" })),
    };
  };

  const webhooks = createMcpWebhooks({
    vault: deps.vault,
    connection: deps.connection,
    servingHere: deps.servingHere,
    syncSoon: deps.syncSoon,
    warn,
    now,
    selfKey,
    readHere,
    machineKeyNamed,
  });

  /** A chat's lane, when a project open on this machine has the chat; null otherwise. */
  const chatLane = async (sessionId: string): Promise<FollowLane | null> => {
    for (const project of deps.listProjects()) {
      const source = mcpChatSource(project.projectId);
      if (!source) continue;
      const identity = await source.identity(sessionId).catch((error: unknown) => {
        warn("remote_mcp.follow_lane_read_failed", { sessionId, projectId: project.projectId, error: getErrorMessage(error) });
        return null;
      });
      if (identity?.laneId) return { laneId: identity.laneId, project: project.accountProjectId || project.projectId };
    }
    return null;
  };

  const follows = createMcpFollows({
    webhooks: webhooks.follows,
    now,
    selfKey,
    listProjects: deps.listProjects,
    machineKeyNamed,
    chatLane,
    warn,
    accountProjectIdOf: (requested) => accountCopiesIn(deps.accountProjects?.() ?? null, requested)?.accountProjectId ?? null,
  });

  const record = (
    connection: RemoteMcpConnectionSummary,
    tool: string,
    entry: { command: string; outcome: "ok" | "refused"; startedAt: number; detail?: string },
  ): void => deps.record({
    connectionId: connection.id,
    label: connection.label,
    scope: connection.scope,
    tool,
    command: entry.command,
    outcome: entry.outcome,
    exitCode: null,
    durationMs: now() - entry.startedAt,
    ...(entry.detail ? { detail: entry.detail } : {}),
  });

  /** What the activity list shows for a follow call: what it follows, and the address's host (never the secret). */
  const followCommand = (input: Record<string, unknown>): string => {
    let host = "";
    try {
      host = typeof input.url === "string" && input.url.trim() ? new URL(input.url.trim()).host : "";
    } catch {
      host = "";
    }
    const scope = ["session", "project", "machine"].flatMap((key) => (typeof input[key] === "string" && input[key] ? [`${key}=${String(input[key])}`] : []));
    const verb = input.list === true ? "list" : input.stop === true ? "stop" : "";
    return [FOLLOW_TOOL_NAME, verb, ...scope].filter(Boolean).join(" ") + (host ? ` → ${host}` : "");
  };

  /**
   * `follow`, `events_poll` (an app's poll; with no filters, what it follows),
   * or `ade_events_here` (one machine's part of a poll on another).
   */
  const toolCall = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    input: Record<string, unknown>,
    context: RemoteMcpCallContext,
  ): Promise<RemoteMcpToolResult> => {
    const startedAt = now();
    const command = name === FOLLOW_TOOL_NAME ? followCommand(input) : "";
    try {
      if (name === EVENTS_HERE_TOOL_NAME) {
        const read = await answerHere(input);
        return { content: [{ type: "text", text: `${read.events.length} events` }], structuredContent: read, isError: false };
      }
      if (name === FOLLOW_TOOL_NAME) {
        const answer = await follows.call(connection, input);
        record(connection, name, { command, outcome: "ok", startedAt });
        return answer;
      }
      const followed = await follows.pollFollowed(connection, input, (names, readArgs) =>
        pollAccount(connection, context, { names, arguments: readArgs, cursor: input.cursor, maxEvents: input.max, maxAgeMs: undefined }));
      if (followed) {
        record(connection, name, { command: "", outcome: "ok", startedAt });
        const { following, ended, ...page } = followed;
        const text = [
          `What you follow (${following}):`,
          eventsPollText(page),
          ...(ended.length ? [`No longer following ${ended.join(", ")}: deleted.`] : []),
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: { view: EVENTS_POLL_TOOL_NAME, ...page, following, ...(ended.length ? { ended } : {}) }, isError: false };
      }
      // Every event name unless `names` picks some.
      const names = input.names === undefined || input.names === null
        ? [...MCP_EVENT_NAMES]
        : Array.isArray(input.names) ? input.names.map(eventName) : [eventName(input.names)];
      const { cursor, names: _names, max, ...rest } = input;
      const page = await pollAccount(connection, context, { names, arguments: rest, cursor, maxEvents: max, maxAgeMs: undefined });
      record(connection, name, { command: "", outcome: "ok", startedAt });
      return { content: [{ type: "text", text: eventsPollText(page) }], structuredContent: { view: EVENTS_POLL_TOOL_NAME, ...page }, isError: false };
    } catch (error) {
      const reason = getErrorMessage(error);
      record(connection, name, { command, outcome: "refused", startedAt, detail: reason });
      return toolError(reason);
    }
  };

  /**
   * `chat_start` / `chat_send` with `follow: true`: the same as `follow` with
   * that chat right after the call worked. The call's own answer stands
   * either way; the follow's outcome is added to it.
   */
  const followAfterChatCall = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    input: Record<string, unknown>,
    result: RemoteMcpToolResult,
  ): Promise<RemoteMcpToolResult> => {
    if (result.isError) return result;
    const structured = result.structuredContent ?? {};
    const value = isRecord(structured.result) ? structured.result : {};
    const session = (name === "chat_send" && typeof input.session === "string" && input.session.trim())
      || (typeof value.sessionId === "string" && value.sessionId.trim())
      || null;
    const answer = session
      ? await toolCall(connection, FOLLOW_TOOL_NAME, { session }, NO_CALL_CONTEXT)
      : toolError("Not followed yet: the chat has no id until its lane is set up. Call follow with its session after chat_wait shows it.");
    const followText = answer.content.find((item) => item?.type === "text" && typeof item.text === "string")?.text ?? "";
    const followed = isRecord(answer.structuredContent) ? answer.structuredContent : null;
    const content = [...result.content, { type: "text", text: answer.isError ? `Not followed: ${followText}` : followText }];
    return {
      ...result,
      content,
      structuredContent: {
        ...structured,
        ...(followed && !answer.isError
          ? { follow: followed.follow, ...(followed.cursor ? { cursor: followed.cursor } : {}), next: followed.next }
          : { follow: { error: followText } }),
      },
    };
  };

  /** The `events/*` methods: a result, or the JSON-RPC error to answer with. */
  const rpc = async (
    connection: RemoteMcpConnectionSummary,
    context: RemoteMcpCallContext,
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ result: Record<string, unknown> } | { error: { code: number; message: string; data?: Record<string, unknown> } }> => {
    const startedAt = now();
    const webhook = method === "events/subscribe" || method === "events/unsubscribe";
    // A webhook sends chat replies to a URL the app chose: the activity list shows each one set up or removed.
    const recordWebhook = (outcome: "ok" | "refused", detail?: string): void => {
      if (!webhook) return;
      let host = "";
      try {
        host = isRecord(params.delivery) && typeof params.delivery.url === "string" ? new URL(params.delivery.url).host : "";
      } catch {
        host = "";
      }
      const command = `${method} ${typeof params.name === "string" ? params.name : ""}${host ? ` → ${host}` : ""}`.trim();
      record(connection, method, { command, outcome, startedAt, ...(detail ? { detail } : {}) });
    };
    try {
      let result: Record<string, unknown>;
      if (method === "events/list") {
        result = { events: listMcpEventTypes() };
      } else if (method === "events/poll") {
        const { unread, ...page } = await pollAccount(connection, context, {
          names: [eventName(params.name)],
          arguments: params.arguments,
          cursor: params.cursor,
          maxEvents: params.maxEvents,
          maxAgeMs: params.maxAgeMs,
        });
        result = { ...page, nextPollMs: NEXT_POLL_MS, ...(unread.length ? { _meta: { "dev.ade/unreadMachines": unread } } : {}) };
      } else if (method === "events/subscribe") {
        result = await webhooks.subscribe(connection, params);
      } else if (method === "events/unsubscribe") {
        webhooks.unsubscribe(connection, params);
        result = {};
      } else {
        throw new McpEventsError(
          EVENTS_ERROR.unsupported,
          "DAEX delivers events by events/poll or a webhook (events/subscribe); the relay holds no open stream.",
          { feature: "deliveryMode", value: "push" },
        );
      }
      recordWebhook("ok");
      return { result: { resultType: "complete", ...result } };
    } catch (error) {
      const message = getErrorMessage(error);
      recordWebhook("refused", message);
      if (error instanceof McpEventsError) return { error: { code: error.code, message, ...(error.data ? { data: error.data } : {}) } };
      warn("remote_mcp.events_failed", { method, error: message });
      return { error: { code: -32603, message } };
    }
  };

  return {
    toolCall,
    followAfterChatCall,
    rpc,
    /** The service's periodic refresh: subscriptions from other machines, expiry and revocation. */
    refresh: webhooks.refresh,
  };
}

export type RemoteMcpEvents = ReturnType<typeof createRemoteMcpEvents>;
