import type { OpenProjectBinding } from "./types";

/**
 * Paths: a reusable list of steps DAEX enforces once a chat starts it
 * ("DAEX development": requirements, implement, review, PR). A step unlocks
 * when the steps it needs are done, and a checkmark holds only while what it
 * checked is unchanged.
 *
 * The product name is "Path". Code says `WorkPath` so it never reads as a
 * file path. This file is the contract only: the pure rules live in
 * `workPathEngine.ts`, the runtime in `main/services/workPaths/`.
 */
export const WORK_PATH_SCHEMA_VERSION = 1;
/** The definition file inside a Path's folder (`<data dir>/paths/<id>/path.yml`). */
export const WORK_PATH_FILE = "path.yml";
export const WORK_PATH_CHANGED_EVENT = "work_path_changed";
export const WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION = "notApplicableApproval";

/** What a check's result is tied to. When it changes, the checkmark goes stale. */
export type WorkPathCoverage =
  /** The lane's code: HEAD plus uncommitted changes. */
  | "code"
  /** The run's saved scope document. */
  | "scope"
  /** The run's saved design document. */
  | "design"
  /** The proof attached to the run's chat. */
  | "proof";

export type WorkPathDocumentName = "scope" | "design";

export type WorkPathCheckType =
  /** The agent reports it done, with a note. */
  | "agent"
  /** A person approves it. An agent can never pass this one. */
  | "approval"
  /** DAEX runs `run` in the lane's worktree; exit code 0 passes. */
  | "script"
  /** The named skill ran. A skill that is not installed blocks the check. */
  | "skill"
  /** At least `minProof` proof items are attached to the chat. */
  | "proof"
  /** The PR's required checks pass for its current head. */
  | "pr-checks";

export type WorkPathCheckDefinition = {
  id: string;
  title: string;
  type: WorkPathCheckType;
  /** What the result is tied to. Empty: the checkmark never goes stale. */
  covers?: WorkPathCoverage[];
  /** May be marked "not applicable" with a reason instead of passed. */
  optional?: boolean;
  /** `script`: the command, run from the lane's worktree. */
  run?: string;
  /** `skill`: the skill's name. */
  skill?: string;
  /** `proof`: how many items are needed (default 1). */
  minProof?: number;
};

/** A step this one waits for. `path` names another Path; it is bound to one run at start. */
export type WorkPathNeed = { step: string; path?: string };

export type WorkPathStepDefinition = {
  id: string;
  title: string;
  /** What the agent is told when the step opens. */
  instructions?: string;
  /** Skills the agent should invoke for this step. */
  skills?: string[];
  /** Omitted: the step before this one. `[]`: nothing. */
  needs?: WorkPathNeed[];
  checks: WorkPathCheckDefinition[];
  /** A PR body template in the Path's folder, for a step that writes the PR. */
  prTemplate?: string;
};

export type WorkPathDefinition = {
  schemaVersion: typeof WORK_PATH_SCHEMA_VERSION;
  id: string;
  name: string;
  description: string;
  steps: WorkPathStepDefinition[];
};

export type WorkPathSource = "project" | "user" | "marketplace" | "bundled";

/** A Path a chat can start, as the picker lists it. */
export type WorkPathSummary = {
  id: string;
  name: string;
  description: string;
  source: WorkPathSource;
  /** Hash of the definition; a run keeps the one it started with. */
  digest: string;
  stepTitles: string[];
  steps: Array<{
    id: string;
    title: string;
    checks: Array<{ id: string; title: string; type: WorkPathCheckType; covers: WorkPathCoverage[] }>;
    skills: string[];
    missingSkills: string[];
    needsPaths: string[];
  }>;
  needsPathNames: Record<string, string | null>;
  /** Other Paths this one needs a run of. */
  needsPaths: string[];
  /** Skills the Path names that are not installed here. */
  missingSkills: string[];
  /** Set when the definition cannot be used, with the reason. */
  invalid?: string;
};

export type WorkPathActor = { kind: "agent" | "person" | "daex"; sessionId?: string; label?: string };

export type WorkPathCheckOutcome = "passed" | "failed" | "waived" | "not-applicable";

/** One recorded attempt at a check. A run keeps every attempt. */
export type WorkPathCheckResult = {
  outcome: WorkPathCheckOutcome;
  at: string;
  by: WorkPathActor;
  note?: string;
  /** Proof ids or links that back it. */
  evidence?: string[];
  /** Tail of a script's output, or why it failed. */
  detail?: string;
  /** What each covered thing looked like when this was recorded. */
  fingerprints: Partial<Record<WorkPathCoverage, string>>;
  labels?: Partial<Record<WorkPathCoverage, string>>;
  /** The PR head verified by a PR check. */
  prHeadSha?: string;
};

export type WorkPathCheckStatus =
  | "pending"
  | "passed"
  | "failed"
  /** A recorded attempt covers something that has since changed. */
  | "stale"
  | "waived"
  | "not-applicable"
  /** Cannot run here (a missing skill, no PR yet); `blockedReason` says why. */
  | "blocked";

export type WorkPathStepStatus =
  /** A step it needs is not done. */
  | "locked"
  /** Open: work on it now. */
  | "ready"
  | "failed"
  /** Was done; a checkmark went stale. */
  | "stale"
  | "blocked"
  | "done";

export type WorkPathCheckView = {
  id: string;
  title: string;
  type: WorkPathCheckType;
  optional: boolean;
  status: WorkPathCheckStatus;
  covers: WorkPathCoverage[];
  run?: string;
  skill?: string;
  minProof?: number;
  staleDetail?: string;
  personActions: Array<"approve" | "reject" | "waive" | "notApplicable" | "recheck">;
  reportCommand?: string;
  /** `stale`: which covered things changed. */
  staleBecause?: WorkPathCoverage[];
  blockedReason?: string;
  /** An observed failure after the last recorded result, e.g. CI rerun on the same head. */
  failureReason?: string;
  /** Who can move it forward. */
  unblockedBy: "agent" | "person" | "daex";
  latest?: WorkPathCheckResult;
  /** Every attempt, oldest first. */
  history: WorkPathCheckResult[];
};

export type WorkPathStepView = {
  id: string;
  title: string;
  status: WorkPathStepStatus;
  /** One short line for the row: "Code changed", "Waiting on Quality review". */
  reason: string | null;
  /** Steps it waits for, in this run or another. */
  waitingOn: Array<{ runId: string; pathName: string; stepId: string; stepTitle: string }>;
  instructions?: string;
  skills?: string[];
  checks: WorkPathCheckView[];
  /** The opening was recorded, but its ordinary chat message could not be sent. */
  messageError?: string;
};

export type WorkPathRunStatus = "active" | "completed" | "cancelled";

/** A run with every status worked out, as the service returns it and the UI draws it. */
export type WorkPathRunView = {
  id: string;
  pathId: string;
  revision: number;
  pathName: string;
  source: WorkPathSource;
  digest: string;
  chatSessionId: string;
  chatTitle: string | null;
  laneId: string;
  status: WorkPathRunStatus;
  /** Other Paths this run depends on, and the run each was bound to. */
  bindings: Record<string, string>;
  documents: Partial<Record<WorkPathDocumentName, { digest: string; text: string; updatedAt: string }>>;
  steps: WorkPathStepView[];
  doneCount: number;
  /** The first step that is not done, or null when all are. */
  currentStepId: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * What an agent or a person can ask of a run. `approve`, `reject` and `waive`
 * are the person's alone: the runtime refuses them from an agent.
 */
export type WorkPathAction =
  | { type: "report"; stepId: string; checkId: string; outcome: "passed" | "failed"; note?: string; evidence?: string[] }
  | { type: "notApplicable"; stepId: string; checkId: string; reason: string }
  | { type: "approve" | "reject"; stepId: string; checkId: string; note?: string }
  | { type: "waive"; stepId: string; checkId: string; reason: string }
  /** Run a `script`, `skill`, `proof` or `pr-checks` check again now. */
  | { type: "recheck"; stepId: string; checkId?: string }
  | { type: "setDocument"; name: WorkPathDocumentName; text: string }
  | { type: "cancel" };

export type WorkPathRequest =
  | { action: "definitions"; chatSessionId?: string }
  /** Runs on one chat, or every active run in the project when `chatSessionId` is omitted. */
  | { action: "runs"; chatSessionId?: string; runId?: string; scope?: "bindable" }
  | { action: "start"; chatSessionId: string; pathId: string; digest: string; source: WorkPathSource; bindings?: Record<string, string> }
  | { action: "act"; runId: string; chatSessionId?: string; act: WorkPathAction };

export type WorkPathResult =
  | { action: "definitions"; definitions: WorkPathSummary[] }
  | { action: "runs"; runs: WorkPathRunView[] }
  | { action: "started" | "acted"; run: WorkPathRunView };

/** Sent when a run changes, so no surface polls. */
export type WorkPathChangedEvent = { chatSessionId: string; runId: string; run: WorkPathRunView | null };

/**
 * `window.ade.workPaths`. Runs live on the lane's machine, so every call
 * carries the chat's pin (never null from a chat or a Work row).
 */
export type WorkPathBridge = {
  request: (request: WorkPathRequest, pin: OpenProjectBinding | null) => Promise<WorkPathResult>;
  onChanged: (listener: (event: WorkPathChangedEvent, copyKey: string | null) => void, pin?: OpenProjectBinding | null) => () => void;
  onResync: (listener: (copyKey: string | null) => void, pin?: OpenProjectBinding | null) => () => void;
};
