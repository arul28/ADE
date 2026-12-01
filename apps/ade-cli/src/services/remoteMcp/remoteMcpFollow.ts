import { createHash, randomBytes } from "node:crypto";
import type { RemoteMcpConnectionSummary } from "../../../../desktop/src/shared/types/remoteMcp";
import { MCP_EVENT_NAMES, type McpEventName } from "./remoteMcpEventHub";
import {
  EVENTS_ERROR,
  McpEventsError,
  canonicalJson,
  encodeCursor,
  invalid,
  isRecord,
  parseFilter,
  type McpOccurrence,
} from "./remoteMcpEventCatalog";
import type { McpWebhooks, StoredSubscription } from "./remoteMcpEventWebhooks";
import type { RemoteMcpToolResult } from "./remoteMcpForward";
import type { RemoteMcpProject } from "./remoteMcpProjects";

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
 */

export const FOLLOW_TOOL_NAME = "follow";

/**
 * The groups `what` names. `chat.deleted` always comes: it ends a chat's
 * follow. The CTO's `followChat` names the same groups (`cto/ctoChatFollows.ts`).
 */
export const FOLLOW_GROUPS: Readonly<Record<string, readonly McpEventName[]>> = {
  turns: ["chat.turn_ended"],
  input: ["chat.needs_input", "chat.input_resolved"],
  children: ["chat.child_finished"],
  notices: ["chat.notified"],
  proof: ["chat.proof"],
  limits: ["chat.usage_limit"],
  prs: ["pr.changed"],
};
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
    description: "Live updates from a chat (`session`), a project, or all chats, until stopped: turns ended (the reply, and who "
      + "started it: the person, an app, a schedule, another chat), questions, chats it started finishing, notices, proof, usage limits, "
      + "PR changes; each with a one-line `summary`. Use it for \"track this\" or \"tell me when it's done\". Updates POST to "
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

/** Whether a read event is one this follow covers. Matches by the fields every machine puts on an event. */
function followMatches(follow: StoredSubscription, event: McpOccurrence): boolean {
  if (!(follow.names ?? [follow.name]).includes(event.name)) return false;
  const args = follow.arguments;
  const data = event.data;
  if (typeof args.session === "string" && data.sessionId !== args.session) return false;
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
}) {
  const { webhooks, now } = deps;

  const followId = (connectionId: string, scope: Scope): string =>
    `fol_${createHash("sha256").update(canonicalJson([connectionId, scope])).digest("base64url").slice(0, 22)}`;

  /**
   * A project as every machine can match it: the account's id for it when
   * this machine has it under the account, else this machine's id, else the
   * words given (a project only another machine has).
   */
  const portableProject = (requested: string): string => {
    const lower = requested.toLowerCase();
    const found = deps.listProjects().filter((project) => project.projectId === requested
      || project.accountProjectId === requested
      || project.displayName.toLowerCase() === lower
      || project.rootPath === requested
      || project.rootPath.split(/[\\/]/).pop()?.toLowerCase() === lower);
    return found.length === 1 ? found[0]!.accountProjectId || found[0]!.projectId : requested;
  };

  /** Follows read by poll live 14 days past the last call; a call renews them, at most once a day. */
  const renewPollFollows = (connectionId: string): void => {
    if (webhooks.callback(connectionId)) return;
    for (const follow of webhooks.stored(connectionId)) {
      if (follow.refreshBefore - now() > POLL_FOLLOW_LIFETIME_MS - RENEW_AFTER_MS) continue;
      try {
        webhooks.save({ ...follow, refreshBefore: now() + POLL_FOLLOW_LIFETIME_MS, servedBy: deps.selfKey() });
      } catch {
        // The next call renews it.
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
      what: groupsOf(follow.names ?? [follow.name]),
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
    const names = MCP_EVENT_NAMES.filter((name) => name === "chat.deleted" || what.some((group) => FOLLOW_GROUPS[group as string]!.includes(name)));
    // Quiet turns are left out unless asked for (`include_quiet` is a turn-end argument only).
    const args: Record<string, unknown> = { ...scope, ...(names.includes("chat.turn_ended") ? { include_quiet: input.include_quiet === true } : {}) };
    parseFilter(names, args);
    // Only that machine's events; a connection kept to one machine follows only it.
    const machineKey = machine ? await deps.machineKeyNamed(connection, machine) : connection.onlyMachine?.machineKey ?? null;
    const shownSecret = await takeAddress(connection, input);
    const existing = webhooks.stored(connection.id).find((follow) => follow.id === id);
    if (!existing && webhooks.liveCount(connection.id) >= webhooks.maxPerConnection) {
      throw new McpEventsError(EVENTS_ERROR.resourceExhausted, `One app can keep at most ${webhooks.maxPerConnection} follows and subscriptions. Stop one (follow with stop) first.`, { limit: "subscriptions", max: webhooks.maxPerConnection });
    }
    const at = now();
    webhooks.save({
      v: 2,
      id,
      connectionId: connection.id,
      name: names[0]!,
      names: [...names],
      follow: true,
      arguments: args,
      url: "",
      secret: "",
      createdAt: existing?.createdAt ?? at,
      startAt: existing?.startAt ?? at,
      refreshBefore: at + POLL_FOLLOW_LIFETIME_MS,
      cursor: null,
      machineKey,
      servedBy: deps.selfKey(),
    });
    renewPollFollows(connection.id);
    const callback = webhooks.callback(connection.id);
    const following = describeScope(scope);
    const groups = groupsOf(names);
    // A poll from here reads every machine's events since this follow began.
    const cursor = callback ? null : encodeCursor({ t: existing?.startAt ?? at, m: {} });
    const to = callback ? new URL(callback.url).host : null;
    const next = callback
      ? "Updates arrive as they happen. Tell the person what each one's `summary` says when it matters to them."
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
    read: (names: McpEventName[]) => Promise<PollPage>,
  ): Promise<(PollPage & { following: number; ended: string[] }) | null> => {
    if (POLL_FILTER_INPUTS.some((key) => input[key] !== undefined && input[key] !== null)) return null;
    const follows = liveFollows(connection.id);
    if (!follows.length) return null;
    const names = MCP_EVENT_NAMES.filter((name) => follows.some((follow) => (follow.names ?? [follow.name]).includes(name)));
    const page = await read([...names]);
    const events = page.events.filter((event) => follows.some((follow) => followMatches(follow, event)));
    const ended: string[] = [];
    for (const follow of follows) {
      const session = follow.arguments.session;
      if (typeof session !== "string" || !events.some((event) => event.name === "chat.deleted" && event.data.sessionId === session)) continue;
      try {
        webhooks.remove(follow.id);
        ended.push(describeScope(follow.arguments as Scope));
      } catch {
        // Still followed; the next poll ends it.
      }
    }
    renewPollFollows(connection.id);
    return { ...page, events, following: follows.length, ended };
  };

  return { call, pollFollowed };
}

export type McpFollows = ReturnType<typeof createMcpFollows>;
