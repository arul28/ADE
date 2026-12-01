import { createHash, randomBytes } from "node:crypto";
import { getErrorMessage } from "../../../../desktop/src/main/services/shared/utils";
import type { RemoteMcpConnectionSummary } from "../../../../desktop/src/shared/types/remoteMcp";
import { MCP_EVENT_NAMES, type McpEventName } from "./remoteMcpEventHub";
import {
  EVENTS_ERROR,
  FOLLOW_GROUPS,
  McpEventsError,
  canonicalJson,
  encodeCursor,
  invalid,
  isRecord,
  parseFilter,
  type FollowLane,
  type McpOccurrence,
} from "./remoteMcpEventCatalog";
import type { McpWebhooks, StoredSubscription } from "./remoteMcpEventWebhooks";
import type { RemoteMcpToolResult } from "./remoteMcpForward";
import { projectsNamed, type RemoteMcpProject } from "./remoteMcpProjects";

/**
 * `follow`: live updates from a chat, a project, a machine or everything a
 * connection can read, for an outside app with no setup. One follow is one
 * record in the subscription store (remoteMcpEventWebhooks.ts, `v: 2`), so it
 * uses one of the connection's 100 slots whatever it covers, and rides the same
 * signing, delivery loop and challenge as `events/subscribe`.
 *
 * - The app's callback address is given once per connection (`url`), checked
 *   with the challenge and kept in the account vault; every follow of the
 *   connection goes there. Without one, `events_poll` with no filters reads
 *   the follows.
 * - A follow with an address has no time limit. It ends when the app stops
 *   it, the followed chat is deleted, the connection is removed, or every
 *   delivery failed for 14 days; the app gets one signed `ended` message. A
 *   follow read by poll lives 14 days past the last `follow` or `events_poll`.
 * - A chat follow covers that chat even when another chat started it, and the
 *   PR events of its lane when the call could see the chat (on its machine).
 */

export const FOLLOW_TOOL_NAME = "follow";

const GROUP_WORDS: Readonly<Record<string, string>> = {
  turns: "turns ended (with the reply and who started them)",
  input: "questions and approvals",
  children: "chats it started that finished",
  notices: "notices to the person",
  proof: "pictures and videos filed as proof",
  limits: "usage-limit pauses",
  prs: "PR changes",
};
/** A follow with no address, read by poll, lives this long past its last poll or follow call. */
const POLL_FOLLOW_LIFETIME_MS = 14 * 24 * 60 * 60_000;
/** A poll renews a follow at most once a day: one vault write a day per follow. */
const RENEW_AFTER_MS = 24 * 60 * 60_000;
/** The inputs that make `events_poll` a filtered read; without any it reads the follows. */
const POLL_FILTER_INPUTS = ["names", "project", "machine", "session", "include_subagents", "include_reply", "include_quiet"];

/** The tool. Every app pays for this text on every tools/list (remoteMcpContextBudget.json). */
export function followToolDefinition() {
  return {
    name: FOLLOW_TOOL_NAME,
    title: "Follow chats",
    description: "Live updates from a chat (`session`), a project, or all chats, until stopped: turns ended (with the reply and who "
      + "started it), questions, chats it started finishing, notices, proof, usage limits, "
      + "PR changes; each with a one-line `summary`. Updates POST to "
      + "`url` (given once; signed), else events_poll reads them. `stop` ends one, `list` shows them.",
    inputSchema: {
      type: "object" as const,
      properties: {
        session: { type: "string" },
        project: { type: "string" },
        machine: { type: "string" },
        what: { type: "array", items: { type: "string", enum: Object.keys(FOLLOW_GROUPS) }, description: "Default all." },
        include_quiet: { type: "boolean", description: "Also turns that end with no reply on purpose." },
        url: { type: "string", description: "Your public https webhook, once." },
        secret: { type: "string", description: "whsec_…; default: DAEX makes one and shows it once." },
        stop: { type: "boolean" },
        list: { type: "boolean" },
      } as Record<string, unknown>,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  };
}

type Scope = { session?: string; project?: string; machine?: string };

const scopeText = (value: unknown, key: string): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw invalid(`\`${key}\` must be a string.`);
  return value.trim() || undefined;
};

function describeScope(scope: Scope): string {
  const parts = [
    scope.session ? `chat ${scope.session}` : null,
    scope.project ? `project ${scope.project}` : null,
    scope.machine ? `on ${scope.machine}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "every chat and PR this connection can read";
}

function groupsOf(names: readonly string[]): string[] {
  return Object.keys(FOLLOW_GROUPS).filter((group) => FOLLOW_GROUPS[group]!.some((name) => names.includes(name)));
}

/** A PR event of a chat follow's lane, in the lane's project. */
function onFollowedLane(lane: FollowLane | undefined, event: McpOccurrence): boolean {
  return Boolean(lane) && event.name === "pr.changed" && event.data.laneId === lane!.laneId
    && (event.data.projectId === lane!.project || event.data.accountProjectId === lane!.project);
}

/**
 * Whether a read event is one this follow covers. Matches by the fields every
 * machine puts on an event. A chat follow takes its chat (child or not) and
 * its lane's PRs; any other follow leaves chats another chat started out.
 */
function followMatches(follow: StoredSubscription, event: McpOccurrence): boolean {
  if (!follow.names.includes(event.name)) return false;
  const args = follow.arguments;
  const data = event.data;
  if (typeof args.session === "string") {
    if (data.sessionId !== args.session && !onFollowedLane(follow.lane, event)) return false;
  } else if (typeof data.parentSessionId === "string" && data.parentSessionId) {
    return false;
  }
  if (follow.machineKey && isRecord(data.machine) && data.machine.key !== follow.machineKey) return false;
  if (typeof args.project === "string") {
    const wanted = args.project.toLowerCase();
    if (![data.projectId, data.accountProjectId, data.project].some((value) => typeof value === "string" && value.toLowerCase() === wanted)) return false;
  }
  return !(data.quiet === true && args.include_quiet !== true);
}

type PollPage = { events: McpOccurrence[]; cursor: string; truncated: boolean; hasMore: boolean; unread: Array<{ key: string; name: string; reason: string }> };

export function createMcpFollows(deps: {
  webhooks: McpWebhooks["follows"];
  now: () => number;
  selfKey: () => string;
  listProjects: () => RemoteMcpProject[];
  machineKeyNamed: (connection: RemoteMcpConnectionSummary, machine: string) => Promise<string>;
  /** A chat's lane, when this machine can see the chat. */
  chatLane: (sessionId: string) => Promise<FollowLane | null>;
  /** The account's id for the project the words name, from the account's project list; null when it can't tell. */
  accountProjectIdOf: (requested: string) => string | null;
  warn: (event: string, data?: Record<string, unknown>) => void;
}) {
  const { webhooks, now } = deps;

  const followId = (connectionId: string, scope: Scope): string =>
    `fol_${createHash("sha256").update(canonicalJson([connectionId, scope])).digest("base64url").slice(0, 22)}`;

  /**
   * A project as every machine can match it: the account's id for it when
   * this machine has it under the account, else this machine's id. A project
   * only another machine has is found in the account's project list (by name,
   * folder name or path), so the poll matches it as the webhook does; else
   * the words given.
   */
  const portableProject = (requested: string): string => {
    const found = projectsNamed(deps.listProjects(), requested);
    if (found.length === 1) return found[0]!.accountProjectId || found[0]!.projectId;
    return deps.accountProjectIdOf(requested) ?? requested;
  };

  /** Follows read by poll live 14 days past the last call; a call renews them, at most once a day. */
  const renewPollFollows = (connectionId: string): void => {
    if (webhooks.callback(connectionId)) return;
    for (const follow of webhooks.stored(connectionId)) {
      if (follow.refreshBefore - now() > POLL_FOLLOW_LIFETIME_MS - RENEW_AFTER_MS) continue;
      try {
        webhooks.save({ ...follow, refreshBefore: now() + POLL_FOLLOW_LIFETIME_MS, servedBy: deps.selfKey() });
      } catch (error) {
        // The next call renews it.
        deps.warn("remote_mcp.follow_renew_failed", { connectionId, error: getErrorMessage(error) });
      }
    }
  };

  const liveFollows = (connectionId: string): StoredSubscription[] => {
    const pushed = Boolean(webhooks.callback(connectionId));
    return webhooks.stored(connectionId).filter((follow) => pushed || follow.refreshBefore > now());
  };

  const listAnswer = (connection: RemoteMcpConnectionSummary): RemoteMcpToolResult => {
    const callback = webhooks.callback(connection.id);
    const follows = liveFollows(connection.id).map((follow) => ({
      id: follow.id,
      following: describeScope(follow.arguments as Scope),
      what: groupsOf(follow.names),
      ...(follow.arguments.include_quiet === true ? { includeQuiet: true } : {}),
    }));
    const to = callback ? new URL(callback.url).host : null;
    const lines = follows.length ? follows.map((follow) => `- ${follow.following}: ${follow.what.join(", ")}`) : ["Nothing is followed."];
    return {
      content: [{ type: "text", text: [...lines, to ? `Updates go to ${to}.` : follows.length ? "No address: events_poll reads them." : ""].filter(Boolean).join("\n") }],
      structuredContent: { view: FOLLOW_TOOL_NAME, follows, delivery: to ? { webhook: to } : { poll: true } },
      isError: false,
    };
  };

  /** Saves the address when `url` (or a new `secret`) is given; the secret DAEX made, once, or null. */
  const takeAddress = async (connection: RemoteMcpConnectionSummary, input: Record<string, unknown>): Promise<string | null> => {
    const given = scopeText(input.secret, "secret") ?? null;
    const url = scopeText(input.url, "url");
    const existing = webhooks.callback(connection.id);
    if (!url) {
      if (!given) return null;
      if (!existing) throw invalid("Pass `url` with `secret`: DAEX has no address for this app yet.");
      await webhooks.setCallback(connection, existing.url, given);
      return null;
    }
    // The same address again keeps its secret; a new one gets a new secret unless the app brings one.
    const secret = given ?? (existing?.url === url ? existing.secret : `whsec_${randomBytes(32).toString("base64")}`);
    await webhooks.setCallback(connection, url, secret);
    return given || existing?.url === url ? null : secret;
  };

  /** The `follow` tool. Throws McpEventsError for the app's mistakes. */
  const call = async (connection: RemoteMcpConnectionSummary, input: Record<string, unknown>): Promise<RemoteMcpToolResult> => {
    if (input.list === true) return listAnswer(connection);
    const scope: Scope = {};
    const session = scopeText(input.session, "session");
    const project = scopeText(input.project, "project");
    const machine = scopeText(input.machine, "machine");
    if (session) scope.session = session;
    if (project) scope.project = portableProject(project);
    if (machine) scope.machine = machine;
    const id = followId(connection.id, scope);
    if (input.stop === true) {
      if (!webhooks.stored(connection.id).some((follow) => follow.id === id)) {
        const list = listAnswer(connection).content[0]?.text ?? "";
        throw new McpEventsError(EVENTS_ERROR.notFound, `Nothing follows ${describeScope(scope)}. Pass what the follow named. Your follows:\n${list}`);
      }
      webhooks.remove(id);
      return { content: [{ type: "text", text: `Stopped following ${describeScope(scope)}.` }], structuredContent: { view: FOLLOW_TOOL_NAME, stopped: id }, isError: false };
    }
    const what = input.what === undefined || input.what === null ? Object.keys(FOLLOW_GROUPS) : input.what;
    if (!Array.isArray(what) || what.some((group) => typeof group !== "string" || !Object.hasOwn(FOLLOW_GROUPS, group))) {
      throw invalid(`\`what\` lists some of ${Object.keys(FOLLOW_GROUPS).join(", ")}.`);
    }
    const asked = MCP_EVENT_NAMES.filter((name) => name === "chat.deleted" || what.some((group) => FOLLOW_GROUPS[group as string]!.includes(name)));
    const existing = webhooks.stored(connection.id).find((follow) => follow.id === id);
    // A PR names no chat: a chat follow gets its lane's PRs only when this machine can see the chat.
    const lane = session && asked.includes("pr.changed") ? (await deps.chatLane(session)) ?? existing?.lane ?? null : null;
    const names = session && !lane ? asked.filter((name) => name !== "pr.changed") : asked;
    if (asked.length > 1 && names.length === 1) {
      throw invalid(`This machine can't see chat ${session}, so it can't tell which PRs are its; follow its project with what ["prs"] instead.`);
    }
    // Quiet turns are left out unless asked for (`include_quiet` is a turn-end argument only).
    const args: Record<string, unknown> = { ...scope, ...(names.includes("chat.turn_ended") ? { include_quiet: input.include_quiet === true } : {}) };
    parseFilter(names, args);
    // Only that machine's events; a connection kept to one machine follows only it.
    const machineKey = machine ? await deps.machineKeyNamed(connection, machine) : connection.onlyMachine?.machineKey ?? null;
    // Every refusal comes before the address is saved, so a refused call changes nothing.
    if (!existing && webhooks.liveCount(connection.id) >= webhooks.maxPerConnection) {
      throw new McpEventsError(EVENTS_ERROR.resourceExhausted, `One app can keep at most ${webhooks.maxPerConnection} follows and subscriptions. Stop one (follow with stop) first.`, { limit: "subscriptions", max: webhooks.maxPerConnection });
    }
    const addressBefore = webhooks.callback(connection.id);
    const shownSecret = await takeAddress(connection, input);
    // One cursor reads every follow: a later follow never hands out a newer one, which would skip the others' unread updates.
    const earlier = liveFollows(connection.id).filter((follow) => follow.id !== id);
    const at = now();
    const record: StoredSubscription = {
      v: 2,
      id,
      connectionId: connection.id,
      name: names[0]!,
      names: [...names],
      follow: true,
      arguments: args,
      ...(lane ? { lane } : {}),
      url: "",
      secret: "",
      createdAt: existing?.createdAt ?? at,
      startAt: existing?.startAt ?? at,
      refreshBefore: at + POLL_FOLLOW_LIFETIME_MS,
      cursor: null,
      machineKey,
      servedBy: deps.selfKey(),
    };
    try {
      webhooks.save(record);
    } catch (error) {
      // The app never sees a secret DAEX made for a follow that failed: the address goes back as it was.
      const addressNow = webhooks.callback(connection.id);
      if (addressNow?.url !== addressBefore?.url || addressNow?.secret !== addressBefore?.secret) {
        webhooks.restoreCallback(connection.id, addressBefore);
      }
      deps.warn("remote_mcp.follow_save_failed", { connectionId: connection.id, error: getErrorMessage(error) });
      throw error;
    }
    renewPollFollows(connection.id);
    const callback = webhooks.callback(connection.id);
    const following = describeScope(scope);
    const groups = groupsOf(names);
    // A poll from here reads every machine's events since the earliest follow began.
    const cursorFrom = Math.min(existing?.startAt ?? at, ...earlier.map((follow) => follow.startAt));
    const cursor = callback ? null : encodeCursor({ t: cursorFrom, m: {} });
    const keepCursor = !callback && earlier.length > 0;
    const to = callback ? new URL(callback.url).host : null;
    const next = callback
      ? "Updates arrive as they happen. Tell the person what each one's `summary` says when it matters to them."
      : keepCursor
        ? "Keep the events_poll cursor you have: it reads this follow too. Only if you have none, use this cursor; pass back each answer's."
        : `Read updates with events_poll, passing only this cursor, when the person asks or every few minutes while you work alongside; pass back each answer's cursor.`;
    const lines = [
      `Following ${following}: ${groups.map((group) => GROUP_WORDS[group]).join(", ")}${args.include_quiet === true ? ", quiet turns too" : ""}.`,
      to
        ? `Updates go to ${to} as signed POSTs (Standard Webhooks). They last until stopped, the chat is deleted, or every delivery fails for 14 days; then one \`ended\` message comes.`
        : `No address to send to, so nothing is pushed. It lasts 14 days past your last follow or events_poll call.`,
      ...(shownSecret ? [`Signing secret, shown only now (keep it to check \`webhook-signature\`): ${shownSecret}`] : []),
      ...(cursor ? [`cursor: ${cursor}`] : []),
      `Next: ${next}`,
    ];
    return {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: {
        view: FOLLOW_TOOL_NAME,
        follow: { id, following, what: groups, includeQuiet: args.include_quiet === true, delivery: to ? { webhook: to } : { poll: true } },
        ...(shownSecret ? { secret: shownSecret } : {}),
        ...(cursor ? { cursor } : {}),
        next,
      },
      isError: false,
    };
  };

  /**
   * `events_poll` with no filters, for a connection that follows something:
   * one read of every machine for the follows' event names, kept to the
   * events some follow covers. The cursor stays the app's. A chat follow whose
   * chat was deleted ends after this read shows the deletion. Null when the
   * call has filters or nothing is followed: a plain poll.
   */
  const pollFollowed = async (
    connection: RemoteMcpConnectionSummary,
    input: Record<string, unknown>,
    /** An account-wide read of these event names (remoteMcpEvents.ts `pollAccount`). */
    read: (names: McpEventName[], args: Record<string, unknown>) => Promise<PollPage>,
  ): Promise<(PollPage & { following: number; ended: string[] }) | null> => {
    if (POLL_FILTER_INPUTS.some((key) => input[key] !== undefined && input[key] !== null)) return null;
    const follows = liveFollows(connection.id);
    if (!follows.length) return null;
    const names = MCP_EVENT_NAMES.filter((name) => follows.some((follow) => follow.names.includes(name)));
    // A chat follow takes its chat even when another chat started it; followMatches keeps the rest out.
    const page = await read([...names], follows.some((follow) => typeof follow.arguments.session === "string") ? { include_subagents: true } : {});
    const events = page.events.filter((event) => follows.some((follow) => followMatches(follow, event)));
    const ended: string[] = [];
    for (const follow of follows) {
      const session = follow.arguments.session;
      if (typeof session !== "string" || !events.some((event) => event.name === "chat.deleted" && event.data.sessionId === session)) continue;
      try {
        webhooks.remove(follow.id);
        ended.push(describeScope(follow.arguments as Scope));
      } catch (error) {
        // Still followed; the next poll ends it.
        deps.warn("remote_mcp.follow_end_failed", { connectionId: connection.id, error: getErrorMessage(error) });
      }
    }
    renewPollFollows(connection.id);
    return { ...page, events, following: follows.length, ended };
  };

  return { call, pollFollowed };
}

export type McpFollows = ReturnType<typeof createMcpFollows>;
