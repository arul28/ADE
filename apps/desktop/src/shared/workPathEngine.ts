import {
  WORK_PATH_SCHEMA_VERSION,
  type WorkPathAction,
  type WorkPathActor,
  type WorkPathCheckDefinition,
  type WorkPathCheckResult,
  type WorkPathCheckView,
  type WorkPathCoverage,
  type WorkPathDefinition,
  type WorkPathNeed,
  type WorkPathRunView,
  type WorkPathStepView,
} from "./workPaths";

const checkTypes = ["agent", "approval", "script", "skill", "proof", "pr-checks"] as const;
const coverage = ["code", "scope", "design", "proof"] as const;
export const WORK_PATH_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value;
}

function id(value: unknown, label: string): string {
  const result = string(value, label);
  if (!WORK_PATH_ID.test(result)) throw new Error(`${label} must use letters, numbers, dots, underscores or hyphens.`);
  return result;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list.`);
  return value;
}

function unique(ids: string[], label: string): void {
  const seen = new Set<string>();
  for (const value of ids) {
    if (seen.has(value)) throw new Error(`Duplicate ${label} id "${value}".`);
    seen.add(value);
  }
}

function parseCheck(value: unknown, step: string): WorkPathCheckDefinition {
  const record = object(value, `Check in "${step}"`);
  const checkId = id(record.id, `Check id in "${step}"`);
  const label = `Check "${step}/${checkId}"`;
  const type = checkTypes.find((entry) => entry === record.type);
  if (!type) throw new Error(`${label} has an unknown type "${String(record.type)}".`);
  const check: WorkPathCheckDefinition = { id: checkId, title: string(record.title, `${label} title`), type };
  if (record.optional !== undefined) {
    if (typeof record.optional !== "boolean") throw new Error(`${label} optional must be true or false.`);
    check.optional = record.optional;
  }
  if (record.covers !== undefined) {
    check.covers = [...new Set(array(record.covers, `${label} covers`).map((entry) => {
      const item = coverage.find((kind) => kind === entry);
      if (!item) throw new Error(`${label} covers unknown fingerprint "${String(entry)}".`);
      return item;
    }))];
  }
  if (type === "script") check.run = string(record.run, `${label} run`);
  if (type === "skill") check.skill = string(record.skill, `${label} skill`);
  if (type === "proof" && record.minProof !== undefined) {
    if (typeof record.minProof !== "number" || !Number.isSafeInteger(record.minProof) || record.minProof < 1) {
      throw new Error(`${label} minProof must be a positive whole number.`);
    }
    check.minProof = record.minProof;
  }
  return check;
}

export function workPathNeeds(definition: WorkPathDefinition, index: number): WorkPathNeed[] {
  return definition.steps[index]!.needs ?? (index ? [{ step: definition.steps[index - 1]!.id }] : []);
}

function assertAcyclic<T>(nodes: Iterable<T>, needs: (node: T) => T[], label: (node: T) => string): void {
  const finished = new Set<T>();
  const visiting = new Map<T, number>();
  const stack: T[] = [];
  function visit(node: T): void {
    if (finished.has(node)) return;
    const position = visiting.get(node);
    if (position !== undefined) throw new Error(`Path dependency cycle: ${[...stack.slice(position), node].map(label).join(" → ")}.`);
    visiting.set(node, stack.length);
    stack.push(node);
    for (const dependency of needs(node)) visit(dependency);
    stack.pop();
    visiting.delete(node);
    finished.add(node);
  }
  for (const node of nodes) visit(node);
}

export function parseWorkPathDefinition(value: unknown): WorkPathDefinition {
  const record = object(value, "Path");
  if (record.schemaVersion !== WORK_PATH_SCHEMA_VERSION) throw new Error(`Path schemaVersion must be ${WORK_PATH_SCHEMA_VERSION}.`);
  const pathId = id(record.id, "Path id");
  const definition: WorkPathDefinition = {
    schemaVersion: WORK_PATH_SCHEMA_VERSION,
    id: pathId,
    name: string(record.name, "Path name"),
    description: typeof record.description === "string" ? record.description : "",
    steps: array(record.steps, "Path steps").map((value) => {
      const step = object(value, "Step");
      const stepId = id(step.id, "Step id");
      const label = `Step "${stepId}"`;
      const checks = array(step.checks, `${label} checks`).map((check) => parseCheck(check, stepId));
      if (!checks.length) throw new Error(`${label} needs at least one check.`);
      unique(checks.map((check) => check.id), `check in "${stepId}"`);
      return {
        id: stepId,
        title: string(step.title, `${label} title`),
        checks,
        ...(step.instructions === undefined ? {} : { instructions: string(step.instructions, `${label} instructions`) }),
        ...(step.skills === undefined ? {} : {
          skills: array(step.skills, `${label} skills`).map((skill) => string(skill, `${label} skill`)),
        }),
        ...(step.prTemplate === undefined ? {} : { prTemplate: string(step.prTemplate, `${label} prTemplate`) }),
        ...(step.needs === undefined ? {} : {
          needs: array(step.needs, `${label} needs`).map((need): WorkPathNeed => {
            if (typeof need === "string") return { step: id(need, `${label} dependency`) };
            const ref = object(need, `${label} dependency`);
            return {
              step: id(ref.step, `${label} dependency step`),
              ...(ref.path === undefined ? {} : { path: id(ref.path, `${label} dependency path`) }),
            };
          }),
        }),
      };
    }),
  };
  if (!definition.steps.length) throw new Error("A Path needs at least one step.");
  unique(definition.steps.map((step) => step.id), "step");
  const local = new Map(definition.steps.map((step, index) => [step.id, workPathNeeds(definition, index).filter((need) => !need.path)]));
  for (const [step, needs] of local) {
    for (const need of needs) {
      if (!local.has(need.step)) throw new Error(`Step "${step}" needs unknown step "${need.step}".`);
    }
  }
  assertAcyclic(local.keys(), (step) => local.get(step)!.map((need) => need.step), (step) => step);
  return definition;
}

export type StoredWorkPathRun = Omit<WorkPathRunView, "pathId" | "pathName" | "status" | "steps" | "doneCount" | "currentStepId" | "chatTitle" | "revision"> & {
  revision?: number;
  definition: WorkPathDefinition;
  cancelled?: boolean;
  completed?: boolean;
  results: Record<string, WorkPathCheckResult[]>;
};

export type WorkPathFacts = {
  fingerprints: Partial<Record<WorkPathCoverage, string>>;
  chatTitle?: string | null;
  /** An unavailable input keeps the last known result on passive refresh. */
  unavailable?: Partial<Record<WorkPathCoverage, string>>;
  showUnavailable?: boolean;
  prHeadSha?: string;
  prFailure?: { headSha: string; at: string; reason: string };
  canRefreshPr?: boolean;
  blockedReason?: (check: WorkPathCheckDefinition) => string | undefined;
};

export function workPathCheckKey(stepId: string, checkId: string): string {
  return `${stepId}/${checkId}`;
}

export function snapshotWorkPathRun(definition: WorkPathDefinition, run: Omit<StoredWorkPathRun, "definition">): StoredWorkPathRun {
  return { ...run, definition: structuredClone(definition) };
}

type StepNode = { run: StoredWorkPathRun; index: number };
function graph(runs: readonly StoredWorkPathRun[]) {
  const byId = new Map(runs.map((run) => [run.id, {
    run,
    steps: new Map(run.definition.steps.map((step, index) => [step.id, { run, index }])),
  }]));
  const nodes = [...byId.values()].flatMap(({ steps }) => [...steps.values()]);
  const resolve = ({ run, index }: StepNode) => workPathNeeds(run.definition, index).map((need) => {
    const targetId = need.path ? run.bindings[need.path] : run.id;
    const target = targetId ? byId.get(targetId) : undefined;
    const node = target?.steps.get(need.step);
    if (!node || (need.path && (node.run.definition.id !== need.path
      || (node.run.chatSessionId !== run.chatSessionId && node.run.laneId !== run.laneId)))) {
      throw new Error(`Path "${run.definition.name}" needs ${need.path ? `a run of "${need.path}" with ` : ""}step "${need.step}" on the same chat or lane.`);
    }
    return node;
  });
  return { byId, nodes, resolve };
}

export function validateWorkPathBindings(runs: readonly StoredWorkPathRun[]): void {
  const { nodes, resolve } = graph(runs);
  assertAcyclic(nodes, resolve, ({ run, index }) => `${run.definition.name}/${run.definition.steps[index]!.title} (${run.id})`);
}

function checkView(
  check: WorkPathCheckDefinition,
  history: WorkPathCheckResult[],
  facts: WorkPathFacts,
): WorkPathCheckView {
  const latest = history.at(-1);
  const blockedReason = facts.blockedReason?.(check);
  const unblockedBy = check.type === "approval" ? "person" : check.type === "agent" || check.type === "skill" ? "agent" : "daex";
  const covers = check.covers ?? [];
  const base = { id: check.id, title: check.title, type: check.type, optional: check.optional === true, unblockedBy, latest, history,
    covers, run: check.run, skill: check.skill, minProof: check.minProof, personActions: [] } as const;
  const skipped = latest?.outcome === "waived" || (latest?.outcome === "not-applicable" && check.optional);
  const staleBecause = latest
    ? covers.filter((key) => facts.fingerprints[key] !== undefined && latest.fingerprints[key] !== facts.fingerprints[key])
    : [];
  if (blockedReason && (!skipped || staleBecause.length > 0)) return { ...base, personActions: [], status: "blocked", blockedReason };
  if (check.type === "pr-checks" && !skipped) {
    const head = facts.prHeadSha;
    const currentAttempt = latest && (!head || latest.prHeadSha === head || (latest.outcome === "failed" && !latest.prHeadSha));
    const failure = facts.prFailure;
    if (!staleBecause.length && currentAttempt && latest.outcome === "passed"
      && failure && failure.headSha === latest.prHeadSha && failure.at > latest.at) {
      return { ...base, personActions: [], status: "failed", failureReason: failure.reason };
    }
    if (latest?.outcome === "failed" && staleBecause.length) return { ...base, personActions: [], status: "pending" };
    if (!currentAttempt || (latest.outcome === "passed" && !latest.prHeadSha)) return {
      ...base, personActions: [], status: "blocked",
      blockedReason: head ? `CI results for ${head.slice(0, 7)} are not in yet.` : "The PR's current head is not available yet.",
    };
  }
  if (latest) {
    if (staleBecause.length && latest.outcome === "failed") return { ...base, personActions: [], status: "pending" };
    if (staleBecause.length) {
      const changed = staleBecause.map((key) => coverageLabels[key].toLowerCase()).join(", ");
      const covered = staleBecause.flatMap((key) => {
        const label = latest.labels?.[key];
        return label ? [key === "code" ? `commit ${label}` : `${coverageLabels[key].toLowerCase()} (${label})`] : [];
      });
      const outcome = latest.outcome === "passed" ? "Passed" : latest.outcome === "waived" ? "Waived" : "Marked not applicable";
      const staleDetail = `${outcome}${covered.length ? ` for ${covered.join(", ")}` : ""}. The ${changed} ${staleBecause.length === 1 ? "has" : "have"} changed since.`;
      return { ...base, personActions: [], status: "stale", staleBecause, staleDetail };
    }
    if (latest.outcome !== "not-applicable" || check.optional) return { ...base, personActions: [], status: latest.outcome };
  }
  return { ...base, personActions: [], status: "pending" };
}

function personActions(check: WorkPathCheckView, facts: WorkPathFacts): WorkPathCheckView["personActions"] {
  const actions: WorkPathCheckView["personActions"] = [];
  const unavailable = check.covers.some((key) => facts.unavailable?.[key]);
  if (!unavailable) {
    if (check.type === "approval") {
      if (check.status !== "passed") actions.push("approve");
      actions.push("reject");
    }
    if (check.status !== "passed") actions.push("waive");
    if (check.optional) actions.push("notApplicable");
  }
  if (check.type === "pr-checks" && facts.canRefreshPr) actions.push("recheck");
  if ((check.type === "script" || check.type === "proof") && !check.blockedReason && !unavailable) actions.push("recheck");
  return actions;
}

const coverageLabels: Record<WorkPathCoverage, string> = { code: "Code", scope: "Scope", design: "Design", proof: "Proof" };

export function deriveWorkPathRuns(
  runs: readonly StoredWorkPathRun[],
  factsByRun: ReadonlyMap<string, WorkPathFacts>,
): WorkPathRunView[] {
  const { byId, resolve } = graph(runs);
  const memo = new Map<StepNode, WorkPathStepView>();
  function view(node: StepNode): WorkPathStepView {
    const cached = memo.get(node);
    if (cached) return cached;
    const { run, index } = node;
    const step = run.definition.steps[index]!;
    const facts = factsByRun.get(run.id) ?? { fingerprints: {} };
    const checks = step.checks.map((check) => {
      const history = run.results[workPathCheckKey(step.id, check.id)] ?? [];
      return checkView(check, history, run.cancelled || run.completed ? { fingerprints: history.at(-1)?.fingerprints ?? {} } : facts);
    });
    if (run.completed) {
      const result: WorkPathStepView = { id: step.id, title: step.title, instructions: step.instructions, skills: step.skills,
        status: "done", reason: null, waitingOn: [], checks };
      memo.set(node, result);
      return result;
    }
    const waitingOn = resolve(node).flatMap((dependency) => {
      const needed = view(dependency);
      return needed.status === "done" && (dependency.run === run || !dependency.run.cancelled) ? [] : [{
        runId: dependency.run.id, pathName: dependency.run.definition.name,
        stepId: needed.id, stepTitle: needed.title,
      }];
    });
    const stale = [...new Set(checks.flatMap((check) => check.staleBecause ?? []))];
    const failed = checks.find((check) => check.status === "failed");
    const blocked = checks.find((check) => check.status === "blocked");
    let status: WorkPathStepView["status"] = "ready";
    let reason: string | null = null;
    if (waitingOn.length) {
      status = "locked";
      reason = formatWorkPathWait(run.id, waitingOn);
    } else if (stale.length) {
      status = "stale";
      reason = `${coverageLabels[stale[0]!]} changed`;
    } else if (failed) {
      status = "failed";
      reason = failed.failureReason || failed.latest?.note || failed.latest?.detail || `${failed.title} failed`;
    } else if (blocked) {
      status = "blocked";
      reason = blocked.blockedReason ?? null;
    } else if (checks.every((check) => ["passed", "waived", "not-applicable"].includes(check.status))) {
      status = "done";
    } else if (checks.some((check) => check.status === "pending" && check.unblockedBy === "person")) {
      reason = "Waiting for approval";
    }
    if (status !== "locked" && !run.cancelled) {
      for (const check of checks) check.personActions = personActions(check, facts);
    }
    const result = { id: step.id, title: step.title, instructions: step.instructions, skills: step.skills, status, reason, waitingOn, checks };
    memo.set(node, result);
    return result;
  }
  validateWorkPathBindings(runs);
  return runs.map((run) => {
    const knownSteps = [...byId.get(run.id)!.steps.values()].map(view);
    const facts = factsByRun.get(run.id);
    // An explicit reader sees unavailable coverage, while dependency and
    // opening decisions use the last known status until a new value exists.
    const steps = facts?.showUnavailable && !run.cancelled && !run.completed ? knownSteps.map((step) => {
      const checks = step.checks.map((check): WorkPathCheckView => {
        const unavailable = check.covers.map((key) => facts.unavailable?.[key]).find(Boolean);
        if (!unavailable || check.status === "blocked") return check;
        return { ...check, status: "blocked", staleBecause: undefined, staleDetail: undefined, personActions: [], blockedReason: unavailable };
      });
      const unavailable = checks.find((check, index) => check.status === "blocked" && step.checks[index]?.status !== "blocked");
      return unavailable && step.status !== "locked"
        ? { ...step, checks, status: "blocked" as const, reason: unavailable.blockedReason ?? null }
        : { ...step, checks };
    }) : knownSteps;
    const doneCount = steps.filter((step) => step.status === "done").length;
    const knownComplete = knownSteps.every((step) => step.status === "done");
    if (knownComplete) {
      for (const step of steps) {
        for (const check of step.checks) check.personActions = [];
      }
    }
    const { definition, cancelled, id, revision, source, digest, chatSessionId, laneId, bindings, documents, createdAt, updatedAt } = run;
    return {
      id, revision: revision ?? 0, source, digest, chatSessionId, laneId, bindings, documents, createdAt, updatedAt,
      chatTitle: factsByRun.get(run.id)?.chatTitle ?? null, pathId: definition.id, pathName: definition.name, steps, doneCount,
      currentStepId: steps.find((step) => step.status !== "done")?.id ?? null,
      status: cancelled ? "cancelled" : knownComplete ? "completed" : "active",
    };
  });
}

function formatWorkPathWait(runId: string, waitingOn: WorkPathStepView["waitingOn"]): string {
  if (waitingOn.length !== 1) return `Waiting on ${waitingOn.length} steps`;
  const need = waitingOn[0]!;
  return `Waiting on ${need.runId === runId ? "" : `${need.pathName}: `}${need.stepTitle}`;
}

export function assertWorkPathAction(run: WorkPathRunView, action: WorkPathAction, actor: WorkPathActor): void {
  if (run.status === "cancelled") throw new Error("This Path run was cancelled.");
  if (run.status === "completed") throw new Error("This Path run is completed.");
  if (action.type === "setDocument" || action.type === "cancel") return;
  if ((action.type === "approve" || action.type === "reject" || action.type === "waive") && actor.kind !== "person") {
    throw new Error("Only a person can approve, reject or waive a Path check.");
  }
  const step = run.steps.find((entry) => entry.id === action.stepId);
  if (!step) throw new Error(`Unknown step "${action.stepId}".`);
  if (step.status === "locked") throw new Error(`This step is locked. ${formatWorkPathWait(run.id, step.waitingOn)}.`);
  if (action.type === "recheck" && action.checkId === undefined) return;
  const check = step.checks.find((entry) => entry.id === action.checkId);
  if (!check) throw new Error(`Unknown check "${action.checkId}".`);
  if (action.type === "waive" || action.type === "notApplicable") {
    if (!action.reason.trim()) throw new Error("Enter a reason for this check.");
  }
  if (action.type === "notApplicable" && check.type === "approval" && actor.kind !== "person") {
    throw new Error("Only a person can mark an approval check not applicable.");
  }
  if (action.type === "notApplicable" && !check.optional) throw new Error("Only an optional check can be marked not applicable.");
  if ((action.type === "approve" || action.type === "reject") && check.type !== "approval") throw new Error("This is not an approval check.");
  if (check.status === "passed" && (action.type === "approve" || action.type === "waive")) throw new Error("This check has already passed.");
  if (action.type === "report") {
    if (check.type !== "agent" && check.type !== "skill") throw new Error("Only agent and skill checks accept reports.");
    if (check.blockedReason) throw new Error(check.blockedReason);
  }
  if (action.type === "recheck") {
    if (check.type === "approval") throw new Error(`"${check.title}" needs a person's approval.`);
    if (check.type === "agent") throw new Error(`Ask the agent to report "${check.title}".`);
    if (check.type === "skill") throw new Error(`Ask the agent to run /${check.skill} and report it.`);
    if (!check.personActions.includes("recheck")) throw new Error(check.blockedReason ?? `"${check.title}" cannot be rechecked here.`);
  }
}
