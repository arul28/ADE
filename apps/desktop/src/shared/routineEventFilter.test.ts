import { describe, expect, it } from "vitest";
import {
  ROUTINE_EVENT_FACTS_MAX_CHARS,
  clipRoutineEventFacts,
  normalizeRoutineEventFilters,
  routineEventFilterFromTrigger,
  routineEventFiltersMatch,
  routineEventMatches,
  type RoutineEventFacts,
  type RoutineEventFilter,
} from "./routineEventFilter";
import type { AutomationTrigger } from "./types/config";

const pr: RoutineEventFacts = {
  type: "github.pr_opened",
  repo: "arul28/ade",
  branch: "feature/login",
  author: "Dependabot[bot]",
  labels: ["bug", "ui"],
  title: "Fix login",
  body: "Closes #12",
  draftState: "ready",
};
const hook: RoutineEventFacts = {
  type: "webhook",
  webhook: { hookId: "wh-abcdefgh", body: { action: "payment_failed", amount: 5 }, headers: { "x-env": "prod" }, query: {} },
};
const linear: RoutineEventFacts = {
  type: "linear.issue_labeled",
  team: "Core",
  project: "Bots",
  labels: ["urgent"],
  stateTransition: "Todo -> In Progress",
  changedFields: ["labelIds"],
};

describe("the server's routine event filter", () => {
  it.each<[string, RoutineEventFilter, RoutineEventFacts, boolean]>([
    ["same type", { type: "github.pr_opened" }, pr, true],
    ["another type", { type: "github.pr_closed" }, pr, false],
    ["a legacy type name", { type: "git.pr_opened" as RoutineEventFilter["type"] }, pr, true],
    ["branch glob", { type: "github.pr_opened", branch: "feature/*" }, pr, true],
    ["branch glob miss", { type: "github.pr_opened", branch: "main" }, pr, false],
    ["branch not sent", { type: "github.pr_opened", branch: "main" }, { ...pr, branch: undefined }, true],
    ["branch said empty", { type: "github.pr_opened", branch: "main" }, { ...pr, branch: "" }, false],
    ["merged: target branch", { type: "github.pr_merged", targetBranch: "main" }, { type: "github.pr_merged", targetBranch: "main", branch: "x" }, true],
    ["merged: branch means the target", { type: "github.pr_merged", branch: "main" }, { type: "github.pr_merged", targetBranch: "dev", branch: "main" }, false],
    ["author, ignoring @, case and [bot]", { type: "github.pr_opened", authors: ["@dependabot"] }, pr, true],
    ["author miss", { type: "github.pr_opened", authors: ["arul"] }, pr, false],
    ["every label present", { type: "github.pr_opened", labels: ["BUG", "ui"] }, pr, true],
    ["a label missing", { type: "github.pr_opened", labels: ["bug", "docs"] }, pr, false],
    ["keyword in the summary", { type: "github.pr_opened", keywords: ["deploy"] }, { ...pr, summary: "Deploy fix" }, true],
    ["keyword missing", { type: "github.pr_opened", keywords: ["deploy"] }, { ...pr, summary: "Docs" }, false],
    ["title regex", { type: "github.pr_opened", titleRegex: "^fix" }, pr, true],
    ["title regex miss", { type: "github.pr_opened", titleRegex: "^feat" }, pr, false],
    ["a regex that does not compile", { type: "github.pr_opened", titleRegex: "(" }, pr, false],
    ["body regex miss on a whole body", { type: "github.pr_opened", bodyRegex: "deploy" }, pr, false],
    ["body regex miss on a cut body", { type: "github.pr_opened", bodyRegex: "deploy" }, { ...pr, bodyClipped: true }, true],
    ["repo glob", { type: "github.pr_opened", repo: "arul28/*" }, pr, true],
    ["repo glob miss", { type: "github.pr_opened", repo: "other/*" }, pr, false],
    ["draft wanted, ready sent", { type: "github.pr_opened", draftState: "draft" }, pr, false],
    ["draft any", { type: "github.pr_opened", draftState: "any" }, pr, true],
    ["linear team, project, transition and field", { type: "linear.issue_labeled", team: "core", project: "B*", stateTransition: "Todo -> In Progress", changedFields: ["labelIds"] }, linear, true],
    ["linear team miss", { type: "linear.issue_labeled", team: "Growth" }, linear, false],
    ["linear field not changed", { type: "linear.issue_labeled", changedFields: ["title"] }, linear, false],
    ["labeled with no label added", { type: "linear.issue_labeled" }, { ...linear, labels: [] }, false],
    ["webhook of this hook", { type: "webhook", webhook: { hookId: "wh-abcdefgh" } }, hook, true],
    ["webhook of another hook", { type: "webhook", webhook: { hookId: "wh-zzzzzzzz" } }, hook, false],
    ["webhook condition passes", { type: "webhook", webhook: { hookId: "wh-abcdefgh", filters: [{ path: "body.action", op: "equals", value: "PAYMENT_FAILED" }] } }, hook, true],
    ["webhook condition fails", { type: "webhook", webhook: { hookId: "wh-abcdefgh", filters: [{ path: "body.action", op: "equals", value: "paid" }] } }, hook, false],
    ["webhook body condition on a cut body", { type: "webhook", webhook: { hookId: "wh-abcdefgh", filters: [{ path: "body.action", op: "equals", value: "paid" }] } },
      { type: "webhook", webhook: { hookId: "wh-abcdefgh", headers: { "x-env": "prod" }, bodyClipped: true } }, true],
    ["webhook header condition still checked on a cut body", { type: "webhook", webhook: { hookId: "wh-abcdefgh", filters: [{ path: "body.action", op: "exists" }, { path: "headers.x-env", op: "equals", value: "dev" }] } },
      { type: "webhook", webhook: { hookId: "wh-abcdefgh", headers: { "x-env": "prod" }, bodyClipped: true } }, false],
  ])("%s", (_label, filter, facts, expected) => {
    expect(routineEventMatches(filter, facts)).toBe(expected);
  });

  it("wakes when any filter of the topic matches, and on every event with none", () => {
    expect(routineEventFiltersMatch([], pr)).toBe(true);
    expect(routineEventFiltersMatch(null, pr)).toBe(true);
    expect(routineEventFiltersMatch([{ type: "github.pr_closed" }, { type: "github.pr_opened", repo: "arul28/ade" }], pr)).toBe(true);
    expect(routineEventFiltersMatch([{ type: "github.pr_closed" }, { type: "github.pr_opened", repo: "x/y" }], pr)).toBe(false);
  });

  it("reads a stored list with any unreadable entry as no filter, so it never wakes less than the routine", () => {
    expect(normalizeRoutineEventFilters([{ type: "github.pr_opened", repo: "arul28/ade" }])).toEqual([{ type: "github.pr_opened", repo: "arul28/ade" }]);
    expect(normalizeRoutineEventFilters([{ type: "github.pr_opened" }, { type: "schedule" }])).toBeNull();
    expect(normalizeRoutineEventFilters([{ type: "webhook" }])).toBeNull();
  });

  it.each<[string, AutomationTrigger, boolean]>([
    ["a GitHub trigger", { type: "github.pr_opened", branch: "main", author: "arul" }, true],
    ["a schedule", { type: "schedule", cron: "0 9 * * *" }, false],
    ["a trigger with active hours", { type: "github.pr_opened", activeHours: { start: "09:00", end: "17:00", timezone: "UTC" } }, false],
    ["a chat trigger", { type: "session.failed" }, false],
  ])("a machine trigger becomes a server filter only when the server can check all of it: %s", (_label, trigger, expected) => {
    const filter = routineEventFilterFromTrigger(trigger);
    expect(filter !== null).toBe(expected);
    if (filter) expect(routineEventMatches(filter, { type: "github.pr_opened", branch: "main", author: "arul" })).toBe(true);
  });

  it("cuts facts to size without making a matching routine miss", () => {
    const long = `${"x".repeat(40_000)} deploy`;
    const clipped = clipRoutineEventFacts({ ...pr, body: long, webhook: { hookId: "wh-abcdefgh", body: { blob: "y".repeat(40_000) } } });
    expect(JSON.stringify(clipped).length).toBeLessThanOrEqual(ROUTINE_EVENT_FACTS_MAX_CHARS);
    expect(routineEventMatches({ type: "github.pr_opened", bodyRegex: "deploy" }, clipped)).toBe(true);
    expect(routineEventMatches({ type: "github.pr_opened", titleRegex: "^fix" }, clipped)).toBe(true);

    const small = clipRoutineEventFacts({ ...pr, body: `${"x".repeat(8_000)} deploy` }, 4_000);
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(4_000);
    expect(routineEventMatches({ type: "github.pr_opened", bodyRegex: "deploy" }, small)).toBe(true);

    const labels = [...Array.from({ length: 49 }, (_, index) => `${"l".repeat(480)}${index}`), "bug"];
    const crowded = clipRoutineEventFacts({ ...pr, labels, webhook: { hookId: "wh-abcdefgh", headers: { big: "h".repeat(30_000) } } });
    expect(JSON.stringify(crowded).length).toBeLessThanOrEqual(ROUTINE_EVENT_FACTS_MAX_CHARS);
    expect(routineEventMatches({ type: "github.pr_opened", labels: ["bug"], repo: "arul28/*" }, crowded)).toBe(true);
  });
});
