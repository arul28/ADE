import {
  CLOUD_EVENT_WAKE_COOLDOWN_MS,
  CLOUD_EVENT_WAKE_HEADER,
  CLOUD_EVENT_WAKE_MAX_FACTS,
  CLOUD_EVENT_WAKE_MAX_TOPICS,
  type CloudEventWakeInternalResult,
  type CloudEventWakesResult,
} from "./contract";
import { accountRepoScopeKey } from "../../../desktop/src/shared/accountSettingsScope";
import {
  ROUTINE_EVENT_FACTS_MAX_CHARS,
  clipRoutineEventFacts,
  normalizeRoutineEventFilters,
  routineEventFiltersMatch,
  type RoutineEventFacts,
  type RoutineEventFilter,
} from "../../../desktop/src/shared/routineEventFilter";
import { githubAppRepoAccess, type RelayEnv } from "./accountVault";
import type { GithubAppEnv } from "../githubApp/grants";
import { UNREADABLE_REQUEST_MESSAGE, fail, json, readJson } from "./http";
import { linearOrganizationOf } from "./integrations";
import { connectionScopesOf } from "./repositoryAddresses";
import { isMeteredStatus } from "./plans";
import { logCloud, ownedComputer, reportCloudFailure, takeRequest, type CloudEnv, type ComputerRow } from "./store";

/**
 * Wakes from events: a resting cloud computer names the event topics it acts
 * on (`PUT /cloud/instances/:id/event-wakes`), and the webhook relay names a
 * topic after it stores a delivery (`POST /cloud/internal/event-wake`, with
 * the shared secret `CLOUD_EVENT_WAKE_SECRET`). Each subscribed computer is
 * woken at most once every `CLOUD_EVENT_WAKE_COOLDOWN_MS`, through the same
 * checks as a person's wake; it then reads the relay's stored events itself.
 *
 * A topic is an id (`linear-org:<id>`, `linear-account:<user>`,
 * `hooks-account:<user>`), never event text. An account topic must name the
 * caller's own account, so no computer is woken by another account's events.
 * A `linear-org` topic must name the workspace of the computer's own lane's
 * Linear connection, as Linear answers for it (kept a week per project in
 * `cloud_linear_orgs`), so no account listens to another team's workspace. A
 * delivery wakes every account's newest listeners first, so one account's
 * many rows can't keep another account's computers out of the 20.
 * A `github-repo:<owner>/<name>` topic (lower case) must name a repository
 * the account's GitHub App sign-in reads (`githubAppRepoAccess`, kept a day
 * in `cloud_github_repo_checks`).
 *
 * Filters (migration 0097): with its topics, a computer may name its
 * routines' event filters per topic; the relay sends the delivery's facts,
 * and a computer is woken only when one of its filters matches one of them
 * (`routineEventFiltersMatch`), before its cooldown slot is taken. The server
 * is never stricter than the computer: no facts, a fact left out, a filter it
 * can't read, or an account past its daily checks
 * (`CLOUD_EVENT_WAKE_FILTER_CHECKS_PER_ACCOUNT_DAY`) all wake as with no filter.
 * A subscription is not use. A wake from an event is: its time bills hours
 * and it restarts the idle cleanup's clock, the same as a person's wake.
 */

export type EventWakeEnv = CloudEnv & { CLOUD_EVENT_WAKE_SECRET?: string };

/** What a wake did: `woken`, `awake` (nothing to do), `refused:<code>` (a check or the provider said no), or `failed`. */
export type EventWakeOutcome = "woken" | "awake" | "failed" | `refused:${string}`;
export type EventWakeComputer = (computer: ComputerRow, now: number) => Promise<EventWakeOutcome>;
/** Wake outcomes that can pass (the provider or the network failed, or the account was at the awake cap): tried again later. */
/** A server-made wake of one resting computer, read fresh by its ids (`routes.ts` `wakeRestingComputer`): `gone` when it isn't there. */
export type RestingComputerWake = (row: { user_id: string; instance_id: string }, now: number) => Promise<EventWakeOutcome | "gone">;
export const RETRIED_WAKE_OUTCOMES: ReadonlySet<string> = new Set(["failed", "refused:too_many_awake"]);

const TOPIC_PATTERN = /^(linear-org|linear-account|hooks-account):[A-Za-z0-9_.:-]{1,200}$/;
/** `github-repo:<owner>/<name>`, lower case, GitHub's own name rules (as `prWakes.ts`). */
const GITHUB_REPO_TOPIC_PATTERN = /^github-repo:[a-z0-9](?:[a-z0-9_-]{0,38})\/[a-z0-9._-]{1,100}$/;
const GITHUB_REPO_PREFIX = "github-repo:";
const isTopic = (topic: string): boolean => TOPIC_PATTERN.test(topic) || GITHUB_REPO_TOPIC_PATTERN.test(topic);
/** Computers one delivery may wake. A topic is one person's or one team's, so this is far above real use. */
const MAX_WAKES_PER_TOPIC = 20;
/** Listeners one delivery reads: room for filters to pass some by, still bounded per delivery. */
const MAX_LISTENERS_PER_DELIVERY = 100;
/** How long a repository the account's GitHub App reads counts without asking GitHub again; a no counts an hour. */
const GITHUB_REPO_CHECK_TTL_MS = 24 * 60 * 60_000;
const GITHUB_REPO_REFUSED_TTL_MS = 60 * 60_000;
/** How long a workspace Linear named for an account counts without asking Linear again. */
const LINEAR_ORG_CHECK_TTL_MS = 7 * 24 * 60 * 60_000;
const LINEAR_ORG_PREFIX = "linear-org:";
/** An idle cleanup's claim this fresh holds the computer (`CLAIM_STALE_MS` in idleCleanup.ts). */
const IDLE_CLAIM_HOLD_MS = 20 * 60_000;

/** The topics as stored, or a sentence saying why not. */
export function eventWakeTopicsOf(raw: unknown, userId: string): string[] | string {
  if (!Array.isArray(raw)) return "topics must be a list.";
  if (raw.length > CLOUD_EVENT_WAKE_MAX_TOPICS) return `A computer can listen to at most ${CLOUD_EVENT_WAKE_MAX_TOPICS} topics.`;
  const topics = new Set<string>();
  for (const rawEntry of raw) {
    // A repository topic is matched in lower case, as the relay names it.
    const entry = typeof rawEntry === "string" && rawEntry.startsWith(GITHUB_REPO_PREFIX) ? rawEntry.toLowerCase() : rawEntry;
    if (typeof entry !== "string" || !isTopic(entry)) return "That topic can't wake a computer.";
    const [kind, id] = [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)];
    if ((kind === "linear-account" || kind === "hooks-account") && id !== userId) return "That topic belongs to another account.";
    topics.add(entry);
  }
  return [...topics].sort();
}

/**
 * The topics a computer may listen to: its `linear-org` topics only for the
 * workspace of its own lane's project's Linear connection (kept a week per
 * project), others as they are. `settled` is false when a workspace was left
 * out: the computer sends the list again at its next rest, so one that is
 * connected later, or couldn't be checked now (the vault or Linear didn't
 * answer, or the OAuth token waits for its owner to renew it), is added then.
 * Until a check runs, a workspace this computer already listens to stays.
 */
async function topicsInOwnWorkspace(env: RelayEnv, request: Request, computer: ComputerRow, topics: string[], now: number): Promise<{ topics: string[]; settled: boolean }> {
  const orgIds = topics.filter((topic) => topic.startsWith(LINEAR_ORG_PREFIX)).map((topic) => topic.slice(LINEAR_ORG_PREFIX.length));
  if (!orgIds.length) return { topics, settled: true };
  // A bot's computer has no lane: its project note is its project (`botComputers.ts`).
  const projectOrigin = computer.lane_project_origin ?? computer.bot_project_origin ?? null;
  const scope = accountRepoScopeKey(projectOrigin);
  const known = scope
    ? (await env.DB.prepare("select org_id from cloud_linear_orgs where user_id = ? and scope = ? and checked_at > ?")
      .bind(computer.user_id, scope, now - LINEAR_ORG_CHECK_TTL_MS).all<{ org_id: string }>()).results ?? []
    : [];
  const own = new Set(known.map((row) => row.org_id));
  if (orgIds.some((id) => !own.has(id))) {
    // The connection may be saved under an older address of the repository (`connectionScopesOf`); the workspace
    // is remembered under the computer's own address.
    const org = await linearOrganizationOf(env, request.headers.get("authorization") ?? "", await connectionScopesOf(env.DB, computer.user_id, projectOrigin), now);
    if (org === "unavailable") {
      const listening = (await env.DB.prepare("select topic from cloud_event_wakes where instance_id = ? and topic like 'linear-org:%'")
        .bind(computer.instance_id).all<{ topic: string }>()).results ?? [];
      for (const row of listening) own.add(row.topic.slice(LINEAR_ORG_PREFIX.length));
    } else if (org && scope) {
      own.add(org);
      await env.DB.prepare(`
        insert into cloud_linear_orgs (user_id, scope, org_id, checked_at) values (?, ?, ?, ?)
        on conflict (user_id, scope, org_id) do update set checked_at = excluded.checked_at
      `).bind(computer.user_id, scope, org, now).run();
    }
  }
  const kept = topics.filter((topic) => !topic.startsWith(LINEAR_ORG_PREFIX) || own.has(topic.slice(LINEAR_ORG_PREFIX.length)));
  return { topics: kept, settled: kept.length === topics.length };
}

/**
 * The topics a computer may listen to: a `github-repo` topic only for a
 * repository the account's GitHub App sign-in reads (kept a day; a no an
 * hour), others as they are. `settled` is false when one couldn't be checked
 * now (GitHub didn't answer, or no App here): the computer sends the list
 * again at its next rest, and until a check runs, a repository this computer
 * already listens to stays.
 */
async function topicsInReadableRepos(env: RelayEnv & GithubAppEnv, computer: ComputerRow, topics: string[], now: number): Promise<{ topics: string[]; settled: boolean; refused: number }> {
  const repos = topics.filter((topic) => topic.startsWith(GITHUB_REPO_PREFIX)).map((topic) => topic.slice(GITHUB_REPO_PREFIX.length));
  if (!repos.length) return { topics, settled: true, refused: 0 };
  const checks = (await env.DB.prepare(`select repo, reachable, checked_at from cloud_github_repo_checks where user_id = ? and repo in (${repos.map(() => "?").join(", ")})`)
    .bind(computer.user_id, ...repos).all<{ repo: string; reachable: number; checked_at: number }>()).results ?? [];
  const known = new Map(checks
    .filter((row) => row.checked_at > now - (row.reachable ? GITHUB_REPO_CHECK_TTL_MS : GITHUB_REPO_REFUSED_TTL_MS))
    .map((row) => [row.repo, row.reachable === 1]));
  let listening: Set<string> | null = null;
  let settled = true;
  let refused = 0;
  const readable = new Set<string>();
  for (const repo of repos) {
    const cached = known.get(repo);
    if (cached !== undefined) {
      if (cached) readable.add(repo);
      else refused += 1;
      continue;
    }
    const access = await githubAppRepoAccess(env, computer.user_id, `github.com/${repo}`);
    if (access === "ok" || access === "not_installed" || access === "not_connected") {
      const reachable = access === "ok";
      if (reachable) readable.add(repo);
      else refused += 1;
      await env.DB.prepare(`
        insert into cloud_github_repo_checks (user_id, repo, reachable, checked_at) values (?, ?, ?, ?)
        on conflict (user_id, repo) do update set reachable = excluded.reachable, checked_at = excluded.checked_at
      `).bind(computer.user_id, repo, reachable ? 1 : 0, now).run();
      continue;
    }
    // Not checked now: what this computer already listens to stays until a check runs.
    settled = false;
    listening ??= new Set(((await env.DB.prepare("select topic from cloud_event_wakes where instance_id = ? and topic like 'github-repo:%'")
      .bind(computer.instance_id).all<{ topic: string }>()).results ?? []).map((row) => row.topic.slice(GITHUB_REPO_PREFIX.length)));
    if (listening.has(repo)) readable.add(repo);
  }
  return { topics: topics.filter((topic) => !topic.startsWith(GITHUB_REPO_PREFIX) || readable.has(topic.slice(GITHUB_REPO_PREFIX.length))), settled, refused };
}

/**
 * A topic's filters as stored (`filter_json`): the computer's filters for it,
 * normalized, or null (wake on every event). A list with an entry the server
 * can't read is none (`normalizeRoutineEventFilters`).
 */
function filterJsonOf(filters: unknown, topic: string): string | null {
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) return null;
  const byTopic = filters as Record<string, unknown>;
  // A repository topic is stored in lower case (`eventWakeTopicsOf`); its filters may be keyed as the computer spelled it.
  const key = Object.hasOwn(byTopic, topic)
    ? topic
    : topic.startsWith(GITHUB_REPO_PREFIX) ? Object.keys(byTopic).find((candidate) => candidate.toLowerCase() === topic) : undefined;
  if (key === undefined) return null;
  const normalized = normalizeRoutineEventFilters(byTopic[key]);
  return normalized ? JSON.stringify(normalized) : null;
}

/**
 * `PUT /cloud/instances/:id/event-wakes {topics, filters?}`: the computer's
 * whole list, replaced, each topic with its filters. An empty list removes it.
 */
export async function routeEventWakeSubscription(request: Request, env: RelayEnv & GithubAppEnv, userId: string, instanceId: string, now: number): Promise<Response> {
  if (request.method !== "PUT") return fail("not_found", "DAEX Cloud has no such route.", 404);
  const computer = await ownedComputer(env, userId, instanceId);
  if (!computer) return fail("not_found", "DAEX Cloud has no such computer.", 404);
  const body = await readJson(request);
  if (!body) return fail("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
  const asked = eventWakeTopicsOf(body.topics, userId);
  if (typeof asked === "string") return fail("bad_request", asked, 400);
  const workspace = await topicsInOwnWorkspace(env, request, computer, asked, now);
  const repos = await topicsInReadableRepos(env, computer, workspace.topics, now);
  const topics = repos.topics;
  await env.DB.batch([
    env.DB.prepare("delete from cloud_event_wakes where instance_id = ?").bind(instanceId),
    ...topics.map((topic) => env.DB.prepare("insert into cloud_event_wakes (instance_id, topic, user_id, updated_at, filter_json) values (?, ?, ?, ?, ?)")
      .bind(instanceId, topic, userId, now, filterJsonOf(body.filters, topic))),
  ]);
  const settled = workspace.settled && repos.settled;
  logCloud("cloud.event_wakes_set", { instanceId, topics: topics.length, ...(settled && !repos.refused ? {} : { leftOut: asked.length - topics.length }) });
  // Not a success, so the computer doesn't record the list as sent and sends it again at its next rest.
  if (!workspace.settled) return fail("linear_workspace_unchecked", "DAEX couldn't match a Linear workspace to this lane's Linear connection yet. It checks again next time.", 409);
  if (!repos.settled) return fail("github_repo_unchecked", "DAEX couldn't check this repository with your GitHub sign-in yet. It checks again next time.", 409);
  return json({ topics } satisfies CloudEventWakesResult);
}

/**
 * Whether a request carries the webhook relay's shared secret. `null`: no
 * secret is set on this server, so every such route answers 503, never open.
 */
export function presentsEventWakeSecret(request: Request, env: { CLOUD_EVENT_WAKE_SECRET?: string }): boolean | null {
  const expected = env.CLOUD_EVENT_WAKE_SECRET?.trim();
  if (!expected) return null;
  const presented = request.headers.get(CLOUD_EVENT_WAKE_HEADER)?.trim() ?? "";
  return presented !== "" && sameSecret(presented, expected);
}

/** Constant time: the secret's length is public, its bytes are not. */
function sameSecret(presented: string, expected: string): boolean {
  const left = new TextEncoder().encode(presented);
  const right = new TextEncoder().encode(expected);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left[index]! ^ right[index]!;
  return diff === 0;
}

export function isInternalEventWakeRequest(path: string): boolean {
  return path === "/cloud/internal/event-wake";
}

/** A string fact as sent, `undefined` (left out: passes) for anything else. */
const factText = (value: unknown): string | null | undefined => (value === null ? null : typeof value === "string" ? value : undefined);
const factList = (value: unknown): string[] | null | undefined =>
  value === null ? null : Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value as string[] : undefined;
const stringRecord = (value: unknown): Record<string, string> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.every(([, entry]) => typeof entry === "string") ? Object.fromEntries(entries) as Record<string, string> : undefined;
};

/**
 * One delivery's facts from the relay, read defensively: a field of the wrong
 * shape is left out (it then passes every condition), never guessed. Null
 * when there is no event type to match.
 */
function factsOf(raw: unknown): RoutineEventFacts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.type !== "string" || !source.type) return null;
  const facts: RoutineEventFacts = { type: source.type };
  for (const key of ["eventName", "repo", "branch", "targetBranch", "author", "title", "body", "summary", "project", "team", "assignee", "stateTransition"] as const) {
    const value = factText(source[key]);
    if (value !== undefined) facts[key] = value;
  }
  for (const key of ["labels", "keywords", "changedFields"] as const) {
    const value = factList(source[key]);
    if (value !== undefined) facts[key] = value;
  }
  if (source.bodyClipped === true) facts.bodyClipped = true;
  if (source.draftState === "draft" || source.draftState === "ready" || source.draftState === null) facts.draftState = source.draftState;
  if (source.webhook === null) facts.webhook = null;
  else if (source.webhook && typeof source.webhook === "object" && !Array.isArray(source.webhook)) {
    const hook = source.webhook as Record<string, unknown>;
    if (typeof hook.hookId === "string") {
      const headers = stringRecord(hook.headers);
      const query = stringRecord(hook.query);
      facts.webhook = {
        hookId: hook.hookId,
        ...(hook.body !== undefined ? { body: hook.body } : {}),
        ...(headers ? { headers } : {}),
        ...(query ? { query } : {}),
        // A header or query the relay sent that this read can't use counts as cut: its conditions pass.
        ...(hook.bodyClipped === true || (hook.headers !== undefined && !headers) || (hook.query !== undefined && !query) ? { bodyClipped: true } : {}),
      };
    }
  }
  return clipRoutineEventFacts(facts);
}

/** The delivery's facts (one, or a few for one delivery that is several events), or null: wake every listener. */
function deliveryFactsOf(raw: unknown): RoutineEventFacts[] | null {
  if (raw === undefined || raw === null) return null;
  // Larger than the relay ever sends: read as no facts, never as a no.
  try {
    if (JSON.stringify(raw).length > ROUTINE_EVENT_FACTS_MAX_CHARS * CLOUD_EVENT_WAKE_MAX_FACTS + 1_000) return null;
  } catch {
    return null;
  }
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length || list.length > CLOUD_EVENT_WAKE_MAX_FACTS) return null;
  const facts: RoutineEventFacts[] = [];
  for (const entry of list) {
    const read = factsOf(entry);
    if (!read) return null;
    facts.push(read);
  }
  return facts;
}

/** The stored filters of one listener, or null (wake on every event): an unreadable value is none. */
function storedFiltersOf(raw: string | null | undefined): RoutineEventFilter[] | null {
  if (!raw) return null;
  try {
    return normalizeRoutineEventFilters(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Whether a listener with these filters wants the delivery. Any failure to decide wakes it. */
function wantsDelivery(filters: RoutineEventFilter[], facts: RoutineEventFacts[]): boolean {
  try {
    return facts.some((entry) => routineEventFiltersMatch(filters, entry));
  } catch {
    return true;
  }
}

type ListenerRow = ComputerRow & { wake_filter_json: string | null };

/**
 * `POST /cloud/internal/event-wake {topic, facts?}` from the webhook relay.
 * No account token: the shared secret is the proof, and the topic names whose
 * computers. Unset secret: refused, never open. `subscribed` is true while any
 * computer listens, even when its filters let this delivery pass by, so the
 * relay never stops naming a topic someone listens to.
 */
export async function handleInternalEventWake(request: Request, env: EventWakeEnv, wake: EventWakeComputer, now: number): Promise<Response> {
  const proven = presentsEventWakeSecret(request, env);
  if (proven === null) return fail("unavailable", "Event wakes are not set up on this server.", 503);
  if (request.method !== "POST" || !proven) return fail("not_found", "DAEX Cloud has no such route.", 404);
  const body = await readJson(request);
  const topic = typeof body?.topic === "string" ? body.topic : "";
  if (!isTopic(topic)) return fail("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
  const facts = deliveryFactsOf(body?.facts);

  // Each account's newest listener first, then each one's next: an account's many rows can't crowd out another's.
  // Ranked on the keys, then joined to the rows: D1 refuses a result past 100 columns, and `cloud_computers`
  // holds 99, so only the filter rides along.
  const rows = (await env.DB.prepare(`
    select c.*, l.wake_filter_json from (
      select w.instance_id, w.filter_json as wake_filter_json,
        row_number() over (partition by w.user_id order by w.updated_at desc, w.instance_id) as listener_rank, w.updated_at as listened_at
      from cloud_event_wakes w
      join cloud_computers c on c.instance_id = w.instance_id and c.user_id = w.user_id and c.deleted_at is null
      where w.topic = ?
    ) l
    join cloud_computers c on c.instance_id = l.instance_id
    order by l.listener_rank, l.listened_at desc
    limit ?
  `).bind(topic, facts ? MAX_LISTENERS_PER_DELIVERY : MAX_WAKES_PER_TOPIC).all<ListenerRow>()).results ?? [];
  const resting = rows.filter((computer) => !isMeteredStatus(computer.status)
    && !(computer.idle_claimed_at != null && computer.idle_claimed_at >= now - IDLE_CLAIM_HOLD_MS));
  // The filter checks this delivery runs, counted per account in one upsert each: past the day's bound, that
  // account's listeners wake as with no filter (the bound caps the server's work, never a routine).
  const filtersOf = new Map<string, RoutineEventFilter[] | null>();
  const checksPerAccount = new Map<string, number>();
  for (const computer of resting) {
    const filters = facts ? storedFiltersOf(computer.wake_filter_json) : null;
    filtersOf.set(computer.instance_id, filters);
    if (filters) checksPerAccount.set(computer.user_id, (checksPerAccount.get(computer.user_id) ?? 0) + 1);
  }
  const unfilteredAccounts = new Set<string>();
  for (const [userId, checks] of checksPerAccount) {
    if (!await takeRequest(env, userId, "event_filter_checks", now, checks)) unfilteredAccounts.add(userId);
  }
  let woken = 0;
  let tried = 0;
  let passedBy = 0;
  for (const computer of resting) {
    if (tried >= MAX_WAKES_PER_TOPIC) break;
    const filters = filtersOf.get(computer.instance_id);
    if (facts && filters && !unfilteredAccounts.has(computer.user_id) && !wantsDelivery(filters, facts)) {
      passedBy += 1;
      continue;
    }
    tried += 1;
    // One wake per computer per cooldown, even when two deliveries race: the
    // row's own `where` takes the slot.
    const claimed = await env.DB.prepare(`
      insert into cloud_event_wake_state (instance_id, user_id, last_woken_at, last_status) values (?, ?, ?, 'waking')
      on conflict (instance_id) do update set last_woken_at = excluded.last_woken_at, last_status = 'waking'
      where cloud_event_wake_state.last_woken_at <= ?
    `).bind(computer.instance_id, computer.user_id, now, now - CLOUD_EVENT_WAKE_COOLDOWN_MS).run();
    if ((claimed.meta?.changes ?? 0) === 0) continue;
    let outcome: EventWakeOutcome;
    try {
      outcome = await wake(computer, now);
    } catch (error) {
      reportCloudFailure("cloud.event_wake_failed", { instanceId: computer.instance_id, error: error instanceof Error ? error.name : "unknown" });
      outcome = "failed";
    }
    await env.DB.prepare("update cloud_event_wake_state set last_status = ? where instance_id = ? and last_woken_at = ?")
      .bind(outcome, computer.instance_id, now).run();
    logCloud("cloud.event_wake", { userId: computer.user_id, instanceId: computer.instance_id, topicKind: topic.slice(0, topic.indexOf(":")), outcome });
    if (outcome === "woken") woken += 1;
  }
  if (passedBy) logCloud("cloud.event_wake_filtered", { topicKind: topic.slice(0, topic.indexOf(":")), passedBy, listeners: rows.length });
  return json({ subscribed: rows.length > 0, woken } satisfies CloudEventWakeInternalResult);
}
