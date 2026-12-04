import { describe, expect, it } from "vitest";
import {
  assertWorkPathAction,
  deriveWorkPathRuns,
  parseWorkPathDefinition,
  snapshotWorkPathRun,
  validateWorkPathBindings,
  workPathCheckKey,
  type StoredWorkPathRun,
  type WorkPathFacts,
} from "./workPathEngine";
import type { WorkPathCheckOutcome, WorkPathCheckResult, WorkPathDefinition } from "./workPaths";

const at = "2026-12-03T12:00:00.000Z";
const attempt = (outcome: WorkPathCheckOutcome = "passed", code?: string): WorkPathCheckResult => ({
  outcome, at, by: { kind: "agent" }, fingerprints: code ? { code } : {},
});
const check = { id: "check", title: "Check", type: "agent" } as const;
const step = { id: "first", title: "First", checks: [check] };
const next = { ...step, id: "second", title: "Second" };

function definition(steps: unknown[] = [step, next], id = "example") {
  return parseWorkPathDefinition({ schemaVersion: 1, id, name: id, steps });
}

function run(def: WorkPathDefinition, args: Partial<StoredWorkPathRun> = {}): StoredWorkPathRun {
  return snapshotWorkPathRun(def, {
    id: "run-a", source: "project", digest: "keep", chatSessionId: "session", laneId: "lane",
    createdAt: at, updatedAt: at, documents: {}, bindings: {}, results: {}, ...args,
  });
}

const resultKey = workPathCheckKey("first", "check");

function views(runs: StoredWorkPathRun[], facts: Array<[string, WorkPathFacts]> = []) {
  return deriveWorkPathRuns(runs, new Map(facts));
}

describe("Path engine", () => {
  it.each([
    ["duplicate step", [step, step], /duplicate.*first/i],
    ["duplicate check", [{ ...step, checks: [check, check] }], /duplicate.*check/i],
    ["unknown dependency", [{ ...step, needs: ["missing"] }], /unknown.*missing/i],
    ["local cycle", [{ ...step, needs: ["second"] }, next], /first.*second.*first/i],
    ["missing script command", [{ ...step, checks: [{ ...check, type: "script" }] }], /first\/check.*run/i],
    ["missing skill name", [{ ...step, checks: [{ ...check, type: "skill" }] }], /first\/check.*skill/i],
  ] as const)("validates %s", (_name, steps, error) => {
    expect(() => definition([...steps])).toThrow(error);
  });

  it.each([
    ["implicit prerequisites", [step, next], ["ready", "locked"]],
    ["explicit empty prerequisites", [step, { ...next, needs: [] }], ["ready", "ready"]],
  ])("1. %s", (_name, steps, statuses) => {
    const [view] = views([run(definition(steps))]);
    expect(view!.steps.map((step) => step.status)).toEqual(statuses);
    expect(view!.currentStepId).toBe("first");
  });

  it.each([
    ["passed required", false, "passed", "done"],
    ["waived required", false, "waived", "done"],
    ["optional and inapplicable", true, "not-applicable", "done"],
    ["required and inapplicable", false, "not-applicable", "ready"],
    ["failed", false, "failed", "failed"],
  ] as const)("2. %s", (_name, optional, outcome, status) => {
    const def = definition([{ ...step, checks: [{ ...check, optional }] }]);
    const [view] = views([run(def, { results: { [resultKey]: [attempt(outcome)] } })]);
    expect(view!.steps[0]!.status).toBe(status);
    expect(view!.doneCount).toBe(status === "done" ? 1 : 0);
  });

  it("3. invalidates a changed result, relocks dependencies and retains both attempts after a new pass", () => {
    const def = definition([{ ...step, checks: [{ ...check, covers: ["code"] }] }, next]);
    const saved = run(def, { results: { [resultKey]: [{ ...attempt("passed", "old"), labels: { code: "a1b2c3d" } }] } });
    const facts = [["run-a", { fingerprints: { code: "new" } }]] satisfies Array<[string, WorkPathFacts]>;
    const [stale] = views([saved], facts);
    expect(stale!.steps.map((step) => step.status)).toEqual(["stale", "locked"]);
    expect(stale!.steps[0]!.checks[0]).toMatchObject({ staleBecause: ["code"], staleDetail: expect.stringContaining("a1b2c3d") });
    expect(stale!.steps[0]!.checks[0]!.history).toHaveLength(1);
    saved.results[resultKey]!.push(attempt("passed", "new"));
    const [rechecked] = views([saved], facts);
    expect(rechecked!.steps.map((step) => step.status)).toEqual(["done", "ready"]);
    expect(rechecked!.steps[0]!.checks[0]!.history).toHaveLength(2);
  });

  it.each([
    ["blocked before stale", "passed", { fingerprints: { code: "new" }, blockedReason: () => "Skill unavailable" }, "blocked", "locked"],
    ["changed failure is pending", "failed", { fingerprints: { code: "new" } }, "pending", "locked"],
    ["unknown in background retains the pass", "passed", { fingerprints: {}, unavailable: { code: "Git is busy" } }, "passed", "ready"],
    ["an explicit read reports unknown without locking dependents", "passed", { fingerprints: {}, unavailable: { code: "Git is busy" }, showUnavailable: true }, "blocked", "ready"],
  ] satisfies Array<[string, WorkPathCheckOutcome, WorkPathFacts, string, string]>)("3. %s", (_name, outcome, facts, checkStatus, nextStatus) => {
    const def = definition([{ ...step, checks: [{ ...check, covers: ["code"], type: "skill", skill: "review" }] }, next]);
    const [view] = views([run(def, { results: { [resultKey]: [attempt(outcome, "old")] } })], [["run-a", facts]]);
    expect(view!.steps[0]!.checks[0]!.status).toBe(checkStatus);
    expect(view!.steps[0]!.checks[0]!.history).toHaveLength(1);
    expect(view!.steps[1]!.status).toBe(nextStatus);
  });

  it.each([
    ["failing rerun", "passed", "head", "head", "2026-12-03T12:01:00.000Z", "failed", "locked"],
    ["older cached failure", "passed", "head", "head", "2026-12-03T11:59:00.000Z", "passed", "ready"],
    ["failed explicit recheck", "failed", "head", "head", undefined, "failed", "locked"],
    ["incomplete explicit recheck before head is known", "failed", undefined, undefined, undefined, "failed", "locked"],
    ["new head needs a recheck", "failed", "old", "head", undefined, "blocked", "locked"],
  ] as const)("PR checks: %s", (_name, outcome, recordedHead, currentHead, failedAt, checkStatus, nextStatus) => {
    const def = definition([{ ...step, checks: [{ ...check, type: "pr-checks", covers: ["code"] }] }, next]);
    const saved = run(def, { results: { [resultKey]: [{ ...attempt(outcome, "same"), prHeadSha: recordedHead, detail: "CI receipt" }] } });
    const facts: WorkPathFacts = {
      fingerprints: { code: "same" }, prHeadSha: currentHead,
      prFailure: failedAt ? { headSha: "head", at: failedAt, reason: "Lint failed" } : undefined,
    };
    const [view] = views([saved], [["run-a", facts]]);
    expect(view!.steps[0]!.checks[0]).toMatchObject({ status: checkStatus, history: [{ outcome }] });
    if (failedAt && checkStatus === "failed") expect(view!.steps[0]!.reason).toBe("Lint failed");
    expect(view!.steps[1]!.status).toBe(nextStatus);
  });

  it("4. refuses a locked result and names its prerequisites", () => {
    const [view] = views([run(definition())]);
    expect(() => assertWorkPathAction(view!, {
      type: "report", stepId: "second", checkId: "check", outcome: "passed",
    }, { kind: "agent" })).toThrow(/First/);
  });

  it.each(["approve", "reject", "waive"] as const)("5. only a person can %s", (type) => {
    const [view] = views([run(definition([{ ...step, checks: [{ ...check, type: "approval" }] }]))]);
    const action = { type, stepId: "first", checkId: "check", reason: "Reviewed the work" };
    expect(() => assertWorkPathAction(view!, action, { kind: "agent" })).toThrow(/person/i);
    expect(() => assertWorkPathAction(view!, action, { kind: "person" })).not.toThrow();
  });

  it.each([
    ["report on an approval check", { ...check, type: "approval" }, { type: "report", stepId: "first", checkId: "check", outcome: "passed" }, undefined, /agent and skill/i],
    ["report on an unavailable skill", { ...check, type: "skill", skill: "review" }, { type: "report", stepId: "first", checkId: "check", outcome: "passed" }, "Skill unavailable", /skill unavailable/i],
    ["mark an optional approval not applicable", { ...check, type: "approval", optional: true }, { type: "notApplicable", stepId: "first", checkId: "check", reason: "Skipped" }, undefined, /only a person/i],
  ] as const)("5. an agent cannot %s", (_name, check, action, blocked, error) => {
    const def = definition([{ ...step, checks: [check] }]);
    const [view] = views([run(def)], [["run-a", { fingerprints: {}, blockedReason: () => blocked }]]);
    expect(() => assertWorkPathAction(view!, action, { kind: "agent" })).toThrow(error);
    if (action.type === "notApplicable") {
      expect(() => assertWorkPathAction(view!, action, { kind: "person" })).not.toThrow();
      expect(view!.steps[0]!.checks[0]!.personActions).toContain("notApplicable");
    }
  });

  it.each([
    [false, "Reason", /optional/i],
    [true, "", /reason/i],
    [true, "Reason", null],
  ] as const)("5. optional=%s, reason=%s", (optional, reason, error) => {
    const [view] = views([run(definition([{ ...step, checks: [{ ...check, optional }] }]))]);
    const act = () => assertWorkPathAction(view!, { type: "notApplicable", stepId: "first", checkId: "check", reason }, { kind: "agent" });
    if (error) expect(act).toThrow(error);
    else expect(act).not.toThrow();
  });

  it.each(["bound", "different lane", "cycle"] as const)("6. cross-run dependencies: %s", (scenario) => {
    const a = run(definition([{ ...step, needs: [{ path: "other", step: "first" }] }]), { bindings: { other: "run-b" } });
    const b = run(definition(scenario === "cycle" ? [{ ...step, needs: [{ path: "example", step: "first" }] }] : [step], "other"), {
      id: "run-b", chatSessionId: "other-chat", laneId: scenario === "different lane" ? "other-lane" : "lane",
      bindings: scenario === "cycle" ? { example: "run-a" } : {},
    });
    if (scenario === "cycle") {
      expect(() => validateWorkPathBindings([a, b])).toThrow(/example.*run-a.*other.*run-b.*example/);
    } else if (scenario === "different lane") {
      expect(() => validateWorkPathBindings([a, b])).toThrow(/same chat or lane/);
    } else {
      expect(views([a, b])[0]!.steps[0]).toMatchObject({
        status: "locked", reason: "Waiting on other: First", waitingOn: [{ runId: "run-b", stepId: "first" }],
      });
      b.results[resultKey] = [attempt()];
      expect(views([a, b])[0]!.steps[0]!.status).toBe("ready");
      b.cancelled = true;
      expect(views([a, b])[0]!.steps[0]!.status).toBe("locked");
    }
  });

  it.each([
    ["active", false, "stale", "locked"],
    ["completed", true, "done", "ready"],
  ] as const)("completion: a %s run under code changes", (_name, completed, prerequisiteStatus, dependentStatus) => {
    const base = run(definition([{ ...step, checks: [{ ...check, covers: ["code"] }] }, next], "base"), {
      completed, results: {
        [resultKey]: [attempt("passed", "old")],
        ...(completed ? { [workPathCheckKey("second", "check")]: [attempt()] } : {}),
      },
    });
    const downstream = run(definition([{ ...step, needs: [{ path: "base", step: "first" }] }]), {
      id: "run-b", bindings: { base: base.id },
    });
    const [up, down] = views([base, downstream], [[base.id, { fingerprints: { code: "new" }, blockedReason: undefined }]]);
    expect(up!.steps[0]!.status).toBe(prerequisiteStatus);
    expect(down!.steps[0]!.status).toBe(dependentStatus);
    if (completed) {
      expect(up).toMatchObject({ status: "completed", doneCount: 2, currentStepId: null });
      expect(up!.steps[0]!.checks[0]!.personActions).toEqual([]);
      expect(() => assertWorkPathAction(up!, { type: "cancel" }, { kind: "person" })).toThrow(/completed/i);
    }
  });

  it.each([
    ["passed", "same", ["reject"]],
    ["passed", "new", ["approve", "reject", "waive"]],
    ["failed", "same", ["approve", "reject", "waive"]],
  ] as const)("person actions for a %s approval with %s input", (outcome, code, actions) => {
    const def = definition([{ ...step, checks: [{ ...check, type: "approval", covers: ["code"] }, { ...check, id: "other" }] }]);
    const [view] = views([run(def, { results: { [resultKey]: [attempt(outcome, "same")] } })], [["run-a", { fingerprints: { code } }]]);
    expect(view!.steps[0]!.checks[0]!.personActions).toEqual(actions);
  });

  it("7. keeps the definition and digest from start", () => {
    const def = definition();
    const first = run(def);
    def.steps[0]!.title = "Revised";
    const second = run(def, { id: "run-b", digest: "new" });
    const result = views([first, second]);
    expect(result.map((entry) => [entry.digest, entry.steps[0]!.title])).toEqual([["keep", "First"], ["new", "Revised"]]);
  });

  it("8. keeps attempts separate for two runs of one Path in one chat", () => {
    const def = definition([step]);
    const result = views([run(def, { results: { [resultKey]: [attempt()] } }), run(def, { id: "run-b" })]);
    expect(result.map((entry) => [entry.status, entry.doneCount, entry.steps[0]!.checks[0]!.history.length]))
      .toEqual([["completed", 1, 1], ["active", 0, 0]]);
  });

  it.each([
    [{ type: "skill", skill: "review" }, "Skill review is not installed", "agent"],
    [{ type: "pr-checks" }, "No pull request is linked", "daex"],
  ] as const)("9. surfaces an unavailable %j", (details, reason, unblockedBy) => {
    const def = definition([{ ...step, checks: [{ ...check, ...details }] }]);
    const [view] = views([run(def)], [["run-a", { fingerprints: {}, blockedReason: () => reason }]]);
    expect(view!.steps[0]).toMatchObject({
      status: "blocked", reason, checks: [{ status: "blocked", blockedReason: reason, unblockedBy }],
    });
  });
});
