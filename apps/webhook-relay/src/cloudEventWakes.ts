import type { RelayEnv } from "./shared";
import { clipRoutineEventFacts, type RoutineEventFacts } from "../../desktop/src/shared/routineEventFilter";
import { buildLinearAutomationDispatches } from "../../desktop/src/main/services/automations/linearAutomationDispatch";

/**
 * Wakes resting ADE Cloud computers for a delivery this relay just stored.
 *
 * A cloud computer at rest holds no socket, so the topic hint
 * (`notifyLinearTopic`) never reaches it. After a Linear or machine-homed
 * custom-hook delivery is committed, the relay names the delivery's topics to
 * each account directory (`POST /cloud/internal/event-wake`, secret
 * `CLOUD_EVENT_WAKE_SECRET`). The directory wakes the computers that listen
 * to the topic, at most once every 5 minutes each, and the computer reads the
 * stored events itself when it is up.
 *
 * With the topic goes the delivery's facts (`RoutineEventFacts`, clipped to
 * `ROUTINE_EVENT_FACTS_MAX_CHARS` each), so the directory wakes only a
 * computer one of whose routines wants this event. The facts are built here
 * the way the computer reads the stored event (the desktop's
 * `mapGithubWebhookToTrigger`, `buildLinearAutomationDispatches`, the custom
 * hook drain), and a fact this relay can't know as the computer would (a
 * comment's branch, a lane's branch, a Linear summary) is left out, so the
 * directory is never stricter than the computer. No secret is ever sent.
 *
 * Repository events name `github-repo:<owner>/<name>` (lower case). They come
 * in far more often than the others, so the quiet-topic memory below is what
 * keeps a repository nobody listens to from costing a call per delivery.
 *
 * Runs after the response (`runAfterResponse`); a failure only logs.
 */

/** The account directory's header and route (`CLOUD_EVENT_WAKE_HEADER`, `CLOUD_EDGE_PATHS.internalEventWake`). */
const EVENT_WAKE_HEADER = "x-ade-event-wake-secret";
const EVENT_WAKE_URL = "https://account-directory.internal/cloud/internal/event-wake";
const EVENT_WAKE_TIMEOUT_MS = 10_000;
/**
 * A topic no computer listens to is not asked about again for this long in
 * this isolate. A computer subscribes as it goes to rest, so a minute of
 * delay costs at most one missed wake right after it fell asleep.
 */
const QUIET_TOPIC_MS = 60_000;
const QUIET_TOPIC_MAX = 5_000;
const quietTopics = new Map<string, number>();

type DirectoryName = "ACCOUNT_DIRECTORY" | "ACCOUNT_DIRECTORY_PRODUCTION";
const DIRECTORIES: readonly DirectoryName[] = ["ACCOUNT_DIRECTORY_PRODUCTION", "ACCOUNT_DIRECTORY"];

function isQuiet(key: string, now: number): boolean {
  const until = quietTopics.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  quietTopics.delete(key);
  return false;
}

function markQuiet(key: string, now: number): void {
  if (quietTopics.size >= QUIET_TOPIC_MAX) {
    // Oldest first: a Map keeps insertion order.
    const oldest = quietTopics.keys().next().value;
    if (oldest !== undefined) quietTopics.delete(oldest);
  }
  quietTopics.set(key, now + QUIET_TOPIC_MS);
}

/** A topic, or a topic with the delivery's facts (one, or a few when one delivery is several events). */
export type CloudEventWakeTopic = string | { topic: string; facts?: RoutineEventFacts | RoutineEventFacts[] | null };

/** The directory's limit on facts per delivery (`CLOUD_EVENT_WAKE_MAX_FACTS`): more is sent as none (every listener wakes). */
const MAX_FACTS = 4;

function factsBody(facts: RoutineEventFacts | RoutineEventFacts[] | null | undefined): RoutineEventFacts | RoutineEventFacts[] | undefined {
  if (!facts) return undefined;
  const list = (Array.isArray(facts) ? facts : [facts]).map((entry) => clipRoutineEventFacts(entry));
  if (!list.length || list.length > MAX_FACTS) return undefined;
  return list.length === 1 ? list[0] : list;
}

export async function wakeCloudComputersForTopics(env: RelayEnv, entries: CloudEventWakeTopic[], now = Date.now()): Promise<void> {
  const secret = env.CLOUD_EVENT_WAKE_SECRET?.trim();
  if (!secret || entries.length === 0) return;
  const calls: Promise<void>[] = [];
  for (const name of DIRECTORIES) {
    const binding = env[name];
    if (!binding) continue;
    for (const entry of entries) {
      const topic = typeof entry === "string" ? entry : entry.topic;
      const facts = typeof entry === "string" ? undefined : factsBody(entry.facts);
      const key = `${name}\n${topic}`;
      if (isQuiet(key, now)) continue;
      calls.push((async () => {
        try {
          const response = await binding.fetch(EVENT_WAKE_URL, {
            method: "POST",
            headers: { "content-type": "application/json", [EVENT_WAKE_HEADER]: secret },
            body: JSON.stringify(facts ? { topic, facts } : { topic }),
            signal: AbortSignal.timeout(EVENT_WAKE_TIMEOUT_MS),
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            // A directory without the route or the secret: quiet too, so it is not asked every delivery.
            if (response.status === 404 || response.status === 503) markQuiet(key, now);
            console.warn(JSON.stringify({ kind: "cloud_event_wake_refused", directory: name, status: response.status }));
            return;
          }
          const body = await response.json().catch(() => null) as { subscribed?: unknown; woken?: unknown } | null;
          if (body?.subscribed !== true) markQuiet(key, now);
          else if (typeof body.woken === "number" && body.woken > 0) {
            console.log(JSON.stringify({ kind: "cloud_event_wake_sent", directory: name, topicKind: topic.slice(0, topic.indexOf(":")), woken: body.woken }));
          }
        } catch (error) {
          console.warn(JSON.stringify({ kind: "cloud_event_wake_failed", directory: name, error: error instanceof Error ? error.name : "unknown" }));
        }
      })());
    }
  }
  await Promise.all(calls);
}

/* ---- Facts, as the computer reads the stored event ---- */

const isRecordValue = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const readNested = (source: Record<string, unknown> | null | undefined, key: string): Record<string, unknown> | null => {
  const value = source?.[key];
  return isRecordValue(value) ? value : null;
};
/** A trimmed, non-empty string, as the desktop's `readString`. */
const readText = (source: Record<string, unknown> | null | undefined, key: string): string | undefined => {
  const value = source?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
};
const readUserLogin = (source: Record<string, unknown> | null): string | undefined => readText(readNested(source, "user"), "login");
const readLogin = (source: Record<string, unknown> | null): string | undefined => readText(source, "login") ?? readUserLogin(source);
/** The desktop's `normalizeLabels`: names of strings or `{ name }`. */
function labelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => (typeof entry === "string" ? entry.trim() : isRecordValue(entry) && typeof entry.name === "string" ? entry.name.trim() : "")).filter(Boolean);
}

/** The `github-repo` topic of a repository's full name, or null when it has none. */
export function githubRepoTopic(fullName: string | null | undefined): string | null {
  const name = fullName?.trim().toLowerCase();
  return name && /^[a-z0-9](?:[a-z0-9_-]{0,38})\/[a-z0-9._-]{1,100}$/.test(name) ? `github-repo:${name}` : null;
}

/**
 * A GitHub delivery's facts: the raw event every computer dispatches
 * (`github-webhook`, its event name and repository), then the typed event
 * the desktop maps it to (`mapGithubWebhookToTrigger`), when there is one.
 * The author is the issue's or PR's (the computer's `triggerMatches` reads
 * that before the sender); labels are the issue's with a just-added label;
 * the branch is left out where the computer reads another (a comment's
 * tracked PR, an issue's lane).
 */
export function githubEventFacts(githubEvent: string, payload: Record<string, unknown>): RoutineEventFacts[] {
  const repo = readText(readNested(payload, "repository"), "full_name");
  const raw: RoutineEventFacts = { type: "github-webhook", eventName: githubEvent, ...(repo ? { repo } : {}) };
  const typed = typedGithubFacts(githubEvent, payload, repo);
  return typed ? [raw, typed] : [raw];
}

function typedGithubFacts(githubEvent: string, payload: Record<string, unknown>, repo: string | undefined): RoutineEventFacts | null {
  const action = readText(payload, "action") ?? "";
  const sender = readLogin(readNested(payload, "sender"));
  const base = (type: string, item: Record<string, unknown> | null, body: string | undefined, labels: string[], author: string | undefined): RoutineEventFacts => ({
    type,
    eventName: githubEvent,
    ...(repo ? { repo } : {}),
    ...(author ? { author } : {}),
    labels,
    ...(readText(item, "title") ? { title: readText(item, "title")! } : {}),
    body: body ?? "",
  });
  const numbered = (item: Record<string, unknown> | null) => typeof item?.number === "number" && Boolean(readText(item, "title"));
  if (githubEvent === "issues") {
    const issue = readNested(payload, "issue");
    if (!numbered(issue)) return null;
    const type = action === "opened" ? "github.issue_opened" : action === "edited" ? "github.issue_edited" : action === "closed" ? "github.issue_closed" : action === "labeled" ? "github.issue_labeled" : null;
    if (!type) return null;
    const added = readText(readNested(payload, "label"), "name");
    const labels = [...new Set([...labelNames(issue?.labels), ...(added ? [added] : [])])];
    return base(type, issue, readText(issue, "body"), labels, readUserLogin(issue) ?? sender);
  }
  if (githubEvent === "issue_comment") {
    if (action && action !== "created") return null;
    const issue = readNested(payload, "issue");
    if (!numbered(issue)) return null;
    const comment = readNested(payload, "comment");
    const isPr = Boolean(readNested(issue, "pull_request"));
    return base(isPr ? "github.pr_commented" : "github.issue_commented", issue, readText(comment, "body"), labelNames(issue?.labels), readUserLogin(issue) ?? readUserLogin(comment) ?? sender);
  }
  if (githubEvent === "pull_request" || githubEvent === "pull_request_review") {
    const pr = readNested(payload, "pull_request");
    if (!numbered(pr)) return null;
    let type: string | null;
    let body: string | undefined;
    if (githubEvent === "pull_request") {
      type = action === "opened" || action === "reopened" ? "github.pr_opened"
        : action === "closed" && pr?.merged === true ? "github.pr_merged"
          : action === "closed" ? "github.pr_closed"
            : ["edited", "synchronize", "ready_for_review", "converted_to_draft", "labeled", "unlabeled"].includes(action) ? "github.pr_updated"
              : null;
      body = readText(pr, "body");
    } else {
      type = action && action !== "submitted" ? null : "github.pr_review_submitted";
      body = readText(readNested(payload, "review"), "body");
    }
    if (!type) return null;
    const head = readText(readNested(pr, "head"), "ref");
    const baseRef = readText(readNested(pr, "base"), "ref");
    return {
      ...base(type, pr, body, labelNames(pr?.labels), readUserLogin(pr) ?? sender),
      branch: head ?? null,
      targetBranch: baseRef ?? null,
      draftState: pr?.draft === true ? "draft" : "ready",
    };
  }
  return null;
}

/**
 * A Linear delivery's facts, from the same dispatches the computer builds
 * (`buildLinearAutomationDispatches`). The summary, the title and a Linear
 * issue's author are left out (the computer reads them from other fields).
 * A delivery no routine type covers is sent as `linear.unmatched`, which no
 * filter names: a computer that named filters for its topic asked to be
 * woken only for those.
 */
export function linearEventFacts(eventType: string, action: string, payload: Record<string, unknown>, eventId: string): RoutineEventFacts[] {
  const entityType = readText(payload, "type") ?? eventType;
  const recordAction = readText(payload, "action") ?? action;
  const data = readNested(payload, "data");
  const isIssue = entityType.toLowerCase() === "issue";
  const dispatches = buildLinearAutomationDispatches({
    id: eventId,
    source: "relay",
    deliveryId: eventId,
    eventId,
    entityType,
    action: recordAction,
    issueId: isIssue ? readText(data, "id") ?? readText(data, "issueId") ?? null : null,
    issueIdentifier: null,
    summary: "",
    payload,
    createdAt: new Date().toISOString(),
  });
  if (!dispatches.length) return [{ type: "linear.unmatched", eventName: recordAction }];
  return dispatches.map((dispatch) => ({
    type: dispatch.triggerType,
    ...(dispatch.eventName ? { eventName: dispatch.eventName } : {}),
    ...(dispatch.author ? { author: dispatch.author } : {}),
    ...(dispatch.labels ? { labels: dispatch.labels } : {}),
    ...(dispatch.project ? { project: dispatch.project } : {}),
    ...(dispatch.team ? { team: dispatch.team } : {}),
    ...(dispatch.assignee ? { assignee: dispatch.assignee } : {}),
    ...(dispatch.stateTransition !== undefined ? { stateTransition: dispatch.stateTransition ?? null } : {}),
    ...(dispatch.changedFields ? { changedFields: dispatch.changedFields } : {}),
  }));
}

/** The desktop's `queryRecord`: the last value of a repeated key wins. */
function queryRecord(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search.replace(/^\?/, ""))) out[key] = value;
  return out;
}

/** The desktop's `parseWebhookBody`: JSON, a form (GitHub's `payload` field unwrapped), or the text. */
function parseHookBody(text: string, contentType: string | null): unknown {
  if (!text.trim()) return {};
  if ((contentType ?? "").toLowerCase().includes("application/x-www-form-urlencoded")) {
    const form = queryRecord(text);
    if (typeof form.payload === "string") {
      try {
        return JSON.parse(form.payload) as unknown;
      } catch {
        // Not JSON after all; keep the form.
      }
    }
    return form;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * A custom hook delivery's facts, as the computer's drain reads the held
 * request: lower-case headers, the query, and the parsed body. A body that
 * isn't UTF-8 text is left out (`bodyClipped`: its conditions pass).
 */
export function customHookFacts(hookId: string, headers: Record<string, string>, query: string, body: string, encoding: "utf8" | "base64"): RoutineEventFacts {
  return {
    type: "webhook",
    webhook: {
      hookId: hookId.toLowerCase(),
      headers,
      query: queryRecord(query),
      ...(encoding === "utf8" ? { body: parseHookBody(body, headers["content-type"] ?? null) } : { bodyClipped: true }),
    },
  };
}
