import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { AdeRuntime } from "../../../../../ade-cli/src/bootstrap";
import type { BufferedEvent } from "../../../../../ade-cli/src/eventBuffer";
import { listAgentSkills } from "../../../../../ade-cli/src/services/skills/agentSkillCatalogService";
import {
  assertWorkPathAction,
  deriveWorkPathRuns,
  snapshotWorkPathRun,
  validateWorkPathBindings,
  workPathCheckKey,
  type WorkPathFacts,
} from "../../../shared/workPathEngine";
import {
  WORK_PATH_CHANGED_EVENT,
  type WorkPathAction,
  type WorkPathActor,
  type WorkPathChangedEvent,
  type WorkPathCoverage,
  type WorkPathCheckDefinition,
  type WorkPathCheckResult,
  type WorkPathRequest,
  type WorkPathResult,
  type WorkPathRunView,
  type WorkPathStepView,
} from "../../../shared/workPaths";
import { cursorSessionRunsInCloud } from "../../../shared/types/chat";
import { PROOF_LISTING_ARTIFACT_FILTER } from "../../../shared/types/computerUseArtifacts";
import { isTrackedAgentCliToolType } from "../../../shared/types/sessions";
import { trackedCliReopensAfterRestart } from "../../../shared/cliChildSession";
import { getErrorMessage } from "../shared/utils";
import { isVolatileAdeRuntimePath } from "../../../shared/adeLayout";
import type { LaneLifecycleEvent, PrCheck, PrStatus, PrSummary } from "../../../shared/types";
import {
  createWorkPathCodeFingerprinter, runWorkPathScript, workPathScriptShell, WORK_PATH_MISSING_SHELL,
  type WorkPathCodeFingerprint,
} from "./checks";
import { digest, discoverWorkPaths } from "./definitions";

import { workPathStore, type Entry, type Opening, type Snapshot, type State } from "./store";

type Runtime = Pick<AdeRuntime, "projectRoot" | "db" | "agentChatService" | "computerUseArtifactBrokerService"
  | "laneService" | "sessionService" | "logger" | "prService" | "eventBuffer" | "fileService">;

// The runtime's renderer and RPC subscriber IDs are positive.
const PATH_FILE_WATCH_SENDER = -1;
const holdingStatuses = new Set(["passed", "waived", "not-applicable"]);

function skillsAt(cwd: string, runtime: Runtime): ReadonlySet<string> {
  return new Set(listAgentSkills({
    cwd,
    includeUser: true,
    onError: (file, error) => runtime.logger.warn("work_paths.skill_read_failed", { file, error: getErrorMessage(error) }),
  }).flatMap((entry) => [entry.name, entry.name.replace(/^daex:/, "")]));
}

function reportCommand(run: Entry, step: WorkPathStepView, check: WorkPathStepView["checks"][number]): string | undefined {
  if (check.status === "blocked" || step.status === "locked" || run.completed || run.cancelled) return undefined;
  const args = `${run.id} ${step.id} ${check.id} --session ${run.chatSessionId}`;
  if (check.type === "agent" || check.type === "skill") return `daex paths report ${args} --passed`;
  if (check.type !== "approval") return `daex paths recheck ${args}`;
  return undefined;
}

function stepMessage(run: Entry, step: WorkPathStepView): string {
  const lines = [`Path "${run.definition.name}" · ${step.title}`];
  if (step.status === "stale" && step.reason) lines.push(`Needs recheck: ${step.reason}`);
  if (step.instructions) lines.push("", step.instructions);
  if (step.skills?.length) lines.push("", `Invoke these skills: ${step.skills.join(", ")}.`);
  lines.push("", "Checks");
  for (const check of step.checks) {
    const command = reportCommand(run, step, check);
    lines.push(`- ${check.title}: ${command ?? check.blockedReason ?? "A person approves this check in DAEX."}`);
    if (command && (check.type === "agent" || check.type === "skill")) lines.push('  To report a failure, replace --passed with --failed --note "<reason>".');
    if (check.optional) {
      lines.push(check.type === "approval"
        ? "  A person can mark this check not applicable in DAEX."
        : `  If it does not apply: daex paths not-applicable ${run.id} ${step.id} ${check.id} --session ${run.chatSessionId} --reason "<reason>"`);
    }
  }
  return lines.join("\n");
}

function proofIds(runtime: Runtime, sessionId: string): string[] {
  const items = runtime.computerUseArtifactBrokerService.listArtifacts({
    ownerKind: "chat_session", ownerId: sessionId, ...PROOF_LISTING_ARTIFACT_FILTER, limit: 2000,
  });
  if (items.length === 2000) throw new Error("This chat has too many proof items to verify the complete set.");
  return [...new Set(items.map((item) => item.id))].sort();
}

type RunFacts = WorkPathFacts & {
  cwd: string | null;
  code?: WorkPathCodeFingerprint;
  proof?: string[];
  shell?: string | null;
  pr?: PrSummary | null;
  unavailable: Partial<Record<WorkPathCoverage, string>>;
  labels?: WorkPathCheckResult["labels"];
};

type CollectOptions = {
  codeLanes?: ReadonlySet<string>;
  showUnavailable?: boolean;
  publishedCodeErrors?: Map<string, string>;
};

type Fingerprint = ReturnType<typeof createWorkPathCodeFingerprinter>;

function ciFailure(status: Pick<PrStatus, "checksStatus" | "checksReason" | "checksMissingRequired" | "headSha">, checks: readonly PrCheck[]): string {
  const failed = new Set(checks.filter((check) => check.status === "completed"
    && check.conclusion && !["success", "neutral", "skipped"].includes(check.conclusion)).map((check) => check.name));
  const pending = new Set(checks.filter((check) => check.status !== "completed").map((check) => check.name));
  const missing = status.checksMissingRequired ?? [];
  return [
    status.checksReason,
    failed.size && `Failing checks: ${[...failed].join(", ")}.`,
    missing.length && `Missing required checks: ${missing.join(", ")}.`,
    pending.size && `Pending checks: ${[...pending].join(", ")}.`,
  ].filter(Boolean).join(" ") || (status.checksStatus === "failing"
    ? "CI reported a failing verdict."
    : status.headSha ? `CI results for ${status.headSha.slice(0, 7)} are not in yet.` : "The PR's current head is not available yet.");
}

async function collect(runtime: Runtime, entries: Entry[], fingerprint: Fingerprint, options: CollectOptions = {}): Promise<Map<string, RunFacts>> {
  const byLane = new Map<string, Promise<{ cwd: string | null; code?: WorkPathCodeFingerprint; error?: string }>>();
  const byChat = new Map<string, { proof?: string[]; error?: string }>();
  const skillCache = new Map<string, ReadonlySet<string>>();
  const prCache = new Map<string, { pr: PrSummary | null; cachedHead?: string | null; failure?: WorkPathFacts["prFailure"] }>();
  const pathDirectories = new Map<string, Promise<string | undefined>>();
  const codeLanes = new Set(entries.filter((entry) => !entry.cancelled && !entry.completed && entry.definition.steps.some((step) =>
    step.checks.some((check) => check.covers?.includes("code") || check.type === "pr-checks"))).map((entry) => entry.laneId));
  let shellPromise: Promise<string | null> | undefined;

  function laneFacts(laneId: string) {
    let pending = byLane.get(laneId);
    if (!pending) {
      pending = (async () => {
        const observed = (result: { cwd: string | null; code?: WorkPathCodeFingerprint; error?: string }) => {
          if (result.code) options.publishedCodeErrors?.delete(laneId);
          if (result.error && (options.showUnavailable || options.publishedCodeErrors?.has(laneId))) {
            options.publishedCodeErrors?.set(laneId, result.error);
          }
          return result;
        };
        let cwd: string;
        try {
          cwd = runtime.laneService.getLaneWorktreePath(laneId);
        } catch {
          return observed({ cwd: null, error: "The lane worktree is no longer available." });
        }
        if (!codeLanes.has(laneId) || (options.codeLanes && !options.codeLanes.has(laneId))) return { cwd };
        try {
          return observed({ cwd, code: await fingerprint(cwd) });
        } catch (error) {
          if (!await directoryAvailable(cwd)) return observed({ cwd: null, error: "The lane worktree is no longer available." });
          runtime.logger.warn("work_paths.fingerprint_failed", { laneId, error: getErrorMessage(error) });
          return observed({ cwd, error: getErrorMessage(error) });
        }
      })();
      byLane.set(laneId, pending);
    }
    return pending;
  }

  function missingPathDirectory(directory: string | undefined): Promise<string | undefined> {
    if (!directory) return Promise.resolve("This run has no saved Path folder. Start a new run to use its scripts.");
    let pending = pathDirectories.get(directory);
    if (!pending) {
      pending = pathDirectoryProblem(directory);
      pathDirectories.set(directory, pending);
    }
    return pending;
  }

  function prFacts(laneId: string) {
    if (!prCache.has(laneId)) {
      const service = runtime.prService;
      const candidate = service?.getForLane(laneId) ?? null;
      const branch = candidate ? runtime.laneService.getLaneBaseAndBranch(laneId).branchRef.replace(/^refs\/heads\//, "") : null;
      const pr = candidate && candidate.headBranch === branch ? candidate : null;
      const cached = pr ? service?.listSnapshots({ prId: pr.id })[0] : null;
      const failure = pr?.checksStatus === "failing" && pr.headSha && pr.lastSyncedAt
        ? { headSha: pr.headSha, at: pr.lastSyncedAt, reason: ciFailure(pr, cached?.status?.headSha === pr.headSha ? cached.checks : []) }
        : undefined;
      prCache.set(laneId, { pr, cachedHead: cached?.status?.headSha, failure });
    }
    return prCache.get(laneId)!;
  }

  const facts = await Promise.all(entries.map(async (entry): Promise<[string, RunFacts]> => {
    const chatTitle = runtime.sessionService.get(entry.chatSessionId)?.title ?? null;
    if (entry.cancelled || entry.completed) return [entry.id, { cwd: null, unavailable: {}, fingerprints: {}, chatTitle }];
    const checks = entry.definition.steps.flatMap((step) => step.checks);
    const hasScript = checks.some((check) => check.type === "script");
    const [{ cwd, code, error }, directoryError, shell] = await Promise.all([
      laneFacts(entry.laneId),
      hasScript ? missingPathDirectory(entry.pathDirectory) : undefined,
      hasScript ? shellPromise ??= workPathScriptShell() : undefined,
    ]);
    const lastCode = code ?? entry.lastCode;
    let proof: string[] | undefined;
    const unavailable: RunFacts["unavailable"] = { code: error ?? options.publishedCodeErrors?.get(entry.laneId) };
    if (checks.some((check) => check.type === "proof" || check.covers?.includes("proof"))) {
      if (!byChat.has(entry.chatSessionId)) {
        try {
          byChat.set(entry.chatSessionId, { proof: proofIds(runtime, entry.chatSessionId) });
        } catch (error) {
          byChat.set(entry.chatSessionId, { error: getErrorMessage(error) });
        }
      }
      const data = byChat.get(entry.chatSessionId)!;
      proof = data.proof;
      unavailable.proof = data.error;
    }
    const skillRoot = cwd ?? runtime.projectRoot;
    if (checks.some((check) => check.type === "skill") && !skillCache.has(skillRoot)) {
      skillCache.set(skillRoot, skillsAt(skillRoot, runtime));
    }
    const trackedPr = cwd && checks.some((check) => check.type === "pr-checks") ? prFacts(entry.laneId) : null;
    const pr = trackedPr?.pr;
    const latestReceipt = Object.values(entry.results).flatMap((history) => history.slice(-1))
      .filter((attempt) => attempt.prHeadSha).sort((first, second) => second.at.localeCompare(first.at))[0];
    const reportedHead = pr?.headSha ?? trackedPr?.cachedHead;
    const freshHead = pr && latestReceipt && latestReceipt.at > (pr.lastSyncedAt ?? "") ? latestReceipt.prHeadSha : reportedHead;
    const prHeadSha = pr ? (freshHead ?? lastCode?.sha) : undefined;
    return [entry.id, {
      cwd, code, proof, shell, pr, prHeadSha, unavailable, chatTitle,
      prFailure: trackedPr?.failure,
      showUnavailable: options.showUnavailable || options.publishedCodeErrors?.has(entry.laneId),
      canRefreshPr: Boolean(pr && cwd),
      labels: {
        code: lastCode?.label,
        scope: entry.documents.scope?.digest.slice(0, 7) ?? "No saved scope",
        design: entry.documents.design?.digest.slice(0, 7) ?? "No saved design",
        proof: proof ? `${proof.length} ${proof.length === 1 ? "item" : "items"}` : undefined,
      },
      fingerprints: {
        ...(lastCode ? { code: lastCode.value } : {}),
        scope: entry.documents.scope?.digest ?? "unset",
        design: entry.documents.design?.digest ?? "unset",
        ...(proof ? { proof: digest(JSON.stringify(proof)) } : {}),
      },
      blockedReason(check) {
        if (check.type === "skill" && !skillCache.get(skillRoot)?.has(check.skill!)) return `Skill "${check.skill}" is not installed.`;
        if (check.type === "pr-checks" && !pr) return "No pull request is linked to this lane.";
        if (check.type === "script") {
          if (!cwd) return "The lane worktree is no longer available.";
          if (directoryError) return directoryError;
          if (!shell) return WORK_PATH_MISSING_SHELL;
        }
        if (check.type === "proof" && unavailable.proof) return unavailable.proof;
        return undefined;
      },
    }];
  }));
  return new Map(facts);
}

async function directoryAvailable(directory: string): Promise<boolean> {
  try {
    return (await fs.stat(directory)).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

async function pathDirectoryProblem(directory: string): Promise<string | undefined> {
  try {
    if ((await fs.stat(directory)).isDirectory()) return undefined;
    return "The Path folder is no longer available. Restore the Path or start a new run.";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "The Path folder is no longer available. Restore the Path or start a new run."
      : "Could not read the Path folder.";
  }
}

function resultFor(
  action: Exclude<WorkPathAction, { type: "recheck" | "cancel" | "setDocument" }>,
): Pick<WorkPathCheckResult, "outcome" | "note" | "evidence"> {
  switch (action.type) {
    case "report": return { outcome: action.outcome, note: action.note, evidence: action.evidence };
    case "approve": return { outcome: "passed", note: action.note };
    case "reject": return { outcome: "failed", note: action.note };
    case "waive": return { outcome: "waived", note: action.reason };
    case "notApplicable": return { outcome: "not-applicable", note: action.reason };
  }
}

function record(entry: Entry, stepId: string, check: WorkPathCheckDefinition, facts: RunFacts, attempt: Omit<WorkPathCheckResult, "fingerprints" | "at">) {
  const fingerprints: WorkPathCheckResult["fingerprints"] = {};
  const labels: NonNullable<WorkPathCheckResult["labels"]> = {};
  for (const key of check.covers ?? []) {
    labels[key] = facts.labels?.[key];
    const value = facts.fingerprints[key];
    if (value === undefined || facts.unavailable[key]) throw new Error(facts.unavailable[key] ?? `Could not verify ${key}.`);
    fingerprints[key] = value;
  }
  const key = workPathCheckKey(stepId, check.id);
  (entry.results[key] ??= []).push({ ...attempt, fingerprints, labels, at: new Date().toISOString() });
}

function requireSession(runtime: Runtime, sessionId: string) {
  const row = runtime.sessionService.get(sessionId);
  if (!row || row.archivedAt) throw new Error(`Chat session '${sessionId}' was not found on this machine.`);
  return row;
}

async function assertSendTarget(runtime: Runtime, sessionId: string): Promise<void> {
  const row = requireSession(runtime, sessionId);
  const chat = runtime.agentChatService;
  if (!chat || typeof chat.messageSession !== "function") throw new Error("Path messages are not supported on this runtime.");
  if (row.tracked && isTrackedAgentCliToolType(row.toolType)) {
    if (!trackedCliReopensAfterRestart(row.toolType) && row.status !== "running") {
      throw new Error("Path messages are not supported in a closed Devin CLI. Open its CLI to continue.");
    }
    return;
  }
  const summary = await chat.getSessionSummary(sessionId);
  if (!summary) {
    throw new Error("Path messages are not supported for this session. Choose a DAEX chat or a tracked agent CLI.");
  }
  if (cursorSessionRunsInCloud(summary) || summary.devinRuntime === "cloud" || summary.devinCloud) {
    throw new Error("Paths are not supported in provider-hosted cloud chats. Choose a chat that runs on the lane’s machine.");
  }
  if (summary.identityKey === "cto") {
    throw new Error("Paths are not supported in the CTO chat because it cannot queue a step message. Choose another chat on this lane.");
  }
}

function openingView(entry: Entry, view: WorkPathRunView): WorkPathRunView {
  return {
    ...view, steps: view.steps.map((step) => {
      const error = entry.openings[step.id]?.error;
      return {
        ...step, ...(error ? { messageError: error } : {}),
        checks: step.checks.map((check) => ({ ...check, reportCommand: reportCommand(entry, step, check) })),
      };
    }),
  };
}

function emit(runtime: Runtime, run: WorkPathRunView): void {
  const event: WorkPathChangedEvent = { chatSessionId: run.chatSessionId, runId: run.id, run };
  runtime.eventBuffer?.push({ timestamp: new Date().toISOString(), category: "runtime", payload: { type: WORK_PATH_CHANGED_EVENT, event } });
}

function derive(state: State, facts: ReadonlyMap<string, RunFacts>): WorkPathRunView[] {
  return deriveWorkPathRuns(Object.values(state), facts).map((view) => openingView(state[view.id]!, view));
}

function createWorkPathService(runtime: Runtime) {
  const store = workPathStore(runtime.projectRoot);
  const fingerprint = createWorkPathCodeFingerprinter();
  let writes: Promise<unknown> = Promise.resolve();
  const chatSends = new Map<string, Promise<void>>();
  const rechecks = new Map<string, AbortController>();
  const fileWatches = new Map<string, Promise<boolean>>();
  const publishedCodeErrors = new Map<string, string>();
  let observing = store.exists();
  let watchedCodeLanes: Set<string> | null = null;
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = writes.then(fn);
    writes = task.catch(() => {});
    return task;
  };
  const gather = (entries: Entry[], options: CollectOptions = {}) =>
    collect(runtime, entries, fingerprint, { ...options, publishedCodeErrors });

  function releaseFileWatch(laneId: string): void {
    const pending = fileWatches.get(laneId);
    if (!pending) return;
    fileWatches.delete(laneId);
    void pending.then((held) => {
      if (held) runtime.fileService?.stopWatching({ workspaceId: laneId, includeIgnored: true }, PATH_FILE_WATCH_SENDER);
    });
  }

  function syncFileWatches(lanes: ReadonlySet<string>): void {
    const files = runtime.fileService;
    if (!files) return;
    for (const laneId of fileWatches.keys()) {
      if (!lanes.has(laneId)) releaseFileWatch(laneId);
    }
    for (const laneId of lanes) {
      if (fileWatches.has(laneId)) continue;
      const pending = Promise.resolve().then(async () => {
        const lane = await runtime.laneService.getSummary(laneId, { includeStatus: false });
        if (!lane || lane.archivedAt || !await directoryAvailable(lane.worktreePath) || fileWatches.get(laneId) !== pending) {
          if (fileWatches.get(laneId) === pending) fileWatches.delete(laneId);
          return false;
        }
        // This mode includes tracked project settings and skips building the Files index.
        await files.watchWorkspace({ workspaceId: laneId, includeIgnored: true }, (event) => {
          if (fileWatches.get(laneId) === pending && (!isVolatileAdeRuntimePath(event.path, "watcher")
            || (event.oldPath && !isVolatileAdeRuntimePath(event.oldPath, "watcher")))) noteChanged(laneId, true);
        }, PATH_FILE_WATCH_SENDER);
        // Catch edits between recording a result (or restarting) and taking the watch.
        if (fileWatches.get(laneId) === pending) noteChanged(laneId, true);
        return true;
      }).catch((error) => {
        if (fileWatches.get(laneId) === pending) fileWatches.delete(laneId);
        runtime.logger.warn("work_paths.file_watch_failed", { laneId, error: getErrorMessage(error) });
        return false;
      });
      fileWatches.set(laneId, pending);
    }
  }

  function knownViews(state: State, facts: ReadonlyMap<string, RunFacts>) {
    return deriveWorkPathRuns(Object.values(state), new Map([...facts].map(([id, fact]) => [id, { ...fact, showUnavailable: false }])));
  }

  function commitViews(before: Snapshot, facts: ReadonlyMap<string, RunFacts>): WorkPathRunView[] {
    const prior = before.raw ? JSON.parse(before.raw) as State : {};
    for (const [id, fact] of facts) {
      if (fact.code && before.state[id]) before.state[id].lastCode = fact.code;
    }
    const views = derive(before.state, facts);
    const changed: WorkPathRunView[] = [];
    for (const view of views) {
      const entry = before.state[view.id]!;
      const { revision: _revision, ...content } = view;
      const value = digest(JSON.stringify(content));
      if (entry.viewDigest !== value || JSON.stringify(prior[view.id]) !== JSON.stringify(entry)) {
        entry.viewDigest = value;
        entry.revision = (prior[view.id]?.revision ?? 0) + 1;
        view.revision = entry.revision;
        changed.push(view);
      }
    }
    store.save(before);
    for (const view of changed) emit(runtime, view);
    observing = views.some((view) => view.status === "active");
    const known = [...facts.values()].some((fact) => fact.showUnavailable && fact.unavailable.code)
      ? knownViews(before.state, facts) : views;
    watchedCodeLanes = new Set(known.filter((view) => view.status === "active" && facts.get(view.id)?.cwd && view.steps.some((step) =>
      step.checks.some((check) => check.covers.includes("code") && holdingStatuses.has(check.status)))).map((view) => view.laneId));
    syncFileWatches(watchedCodeLanes);
    return views;
  }

  function sendOpening(entry: Entry, step: WorkPathStepView, opening: Opening): void {
    const sessionId = entry.chatSessionId;
    const next = (chatSends.get(sessionId) ?? Promise.resolve()).then(async () => {
      let failure: string | undefined;
      try {
        await assertSendTarget(runtime, sessionId);
        const live = store.load().state[entry.id];
        const current = live?.openings[step.id];
        if (!live || live.cancelled || live.completed || !current?.open || current.messageId !== opening.messageId) return;
        await runtime.agentChatService!.messageSession({
          sessionId, text: stepMessage(entry, step), kind: "queue", clientSendId: opening.messageId,
        });
      } catch (error) {
        failure = `Could not send the Path step to the chat: ${getErrorMessage(error)}`;
      }
      await serialize(async () => {
        const newest = store.load();
        const current = newest.state[entry.id]?.openings[step.id];
        if (current?.messageId !== opening.messageId) return;
        current.delivery = failure ? "uncertain" : "sent";
        current.error = failure;
        const facts = await gather(Object.values(newest.state), { codeLanes: new Set() });
        reconcile(newest, facts);
      });
    }).catch((error) => runtime.logger.warn("work_paths.message_record_failed", { error: getErrorMessage(error) }));
    chatSends.set(sessionId, next);
    void next.finally(() => {
      if (chatSends.get(sessionId) === next) chatSends.delete(sessionId);
    });
  }

  function markClosed(state: State, views: readonly WorkPathRunView[]): void {
    for (const view of views) {
      const openings = state[view.id]!.openings;
      for (const step of view.steps) {
        if ((step.status === "locked" || step.status === "done") && Object.hasOwn(openings, step.id)) openings[step.id]!.open = false;
      }
    }
  }

  function reconcile(before: Snapshot, facts: ReadonlyMap<string, RunFacts>): WorkPathRunView[] {
    const views = knownViews(before.state, facts);
    for (const view of views) {
      if (view.status === "completed") before.state[view.id]!.completed = true;
    }
    markClosed(before.state, views);
    const sends: Array<{ entry: Entry; step: WorkPathStepView; opening: Opening }> = [];
    for (const view of views) {
      if (view.status !== "active") continue;
      const entry = before.state[view.id]!;
      for (const step of view.steps) {
        const last = Object.hasOwn(entry.openings, step.id) ? entry.openings[step.id] : undefined;
        if (!last?.open && step.status !== "locked" && step.status !== "done"
          && !step.checks.some((check) => check.covers.includes("code") && facts.get(entry.id)?.unavailable.code)) {
          const opening: Opening = { open: true, messageId: randomUUID(), delivery: "pending" };
          Object.defineProperty(entry.openings, step.id, { value: opening, writable: true, enumerable: true, configurable: true });
          sends.push({ entry, step, opening });
        }
      }
    }
    // Persist the claim before sending. The chat send ledger deduplicates
    // in this process only, so a restart must never replay an uncertain send.
    const refreshed = commitViews(before, facts);
    for (const { entry, step, opening } of sends) sendOpening(entry, step, opening);
    return refreshed;
  }

  if (observing) {
    void serialize(async () => {
      const before = store.load();
      for (const entry of Object.values(before.state)) {
        for (const opening of Object.values(entry.openings)) {
          if (opening.delivery !== "pending") continue;
          opening.delivery = "uncertain";
          opening.error = "The step message may not have been delivered. Use the report commands in this step.";
        }
      }
      const facts = await gather(Object.values(before.state), { codeLanes: new Set() });
      const known = knownViews(before.state, facts);
      for (const view of known) {
        if (view.status === "completed") before.state[view.id]!.completed = true;
      }
      markClosed(before.state, known);
      commitViews(before, facts);
    }).catch((error) => runtime.logger.warn("work_paths.opening_recovery_failed", { error: getErrorMessage(error) }));
  }

  let refreshPending = false;
  let refreshNeeded = false;
  const changedLanes = new Set<string>();
  function noteChanged(laneId?: string, codeOnly = false) {
    if (!observing) return;
    if (codeOnly && (!laneId || (watchedCodeLanes && !watchedCodeLanes.has(laneId)))) return;
    if (laneId && (!watchedCodeLanes || watchedCodeLanes.has(laneId))) changedLanes.add(laneId);
    refreshNeeded = true;
    if (refreshPending) return;
    refreshPending = true;
    void serialize(async () => {
      refreshNeeded = false;
      const codeLanes = new Set([...changedLanes].filter((id) => !watchedCodeLanes || watchedCodeLanes.has(id)));
      changedLanes.clear();
      const before = store.load();
      const entries = Object.values(before.state);
      if (!entries.some((entry) => !entry.cancelled && !entry.completed)) return;
      const facts = await gather(entries, { codeLanes });
      reconcile(before, facts);
    }).catch((error) => runtime.logger.warn("work_paths.refresh_failed", { error: getErrorMessage(error) }))
      .finally(() => {
        refreshPending = false;
        if (refreshNeeded) noteChanged();
      });
  }

  function onRuntimeEvent({ category, payload }: BufferedEvent) {
    if (category !== "runtime" || !observing) return;
    switch (payload.type) {
      case "lane_head_changed":
        if (typeof payload.laneId === "string") noteChanged(payload.laneId, true);
        return;
      case "lane_lifecycle_event": {
        const event = payload.event as LaneLifecycleEvent | undefined;
        if (event && ["lane-archived", "lane-deleted", "lane-reclaimed"].includes(event.type)) {
          releaseFileWatch(event.laneId);
          publishedCodeErrors.delete(event.laneId);
        }
        noteChanged();
        return;
      }
      case "computer_use_event":
      case "pr_event":
        noteChanged();
        return;
      case "file_change": {
        const event = payload.event as { workspaceId?: string; path?: string; oldPath?: string } | undefined;
        if (event?.workspaceId && (!event.path || !isVolatileAdeRuntimePath(event.path, "watcher") ||
          (event.oldPath && !isVolatileAdeRuntimePath(event.oldPath, "watcher")))) noteChanged(event.workspaceId, true);
        return;
      }
    }
    const chatEvent = payload.event as { type?: string } | undefined;
    if (typeof payload.sessionId === "string") {
      if (chatEvent?.type === "done") noteChanged(runtime.sessionService.get(payload.sessionId)?.laneId, true);
      if (chatEvent?.type === "session_meta_updated") noteChanged();
    }
  }
  runtime.eventBuffer?.subscribe(onRuntimeEvent);

  function requireRun(state: State, runId: string, actor: WorkPathActor, parentSessionId?: string): Entry {
    if (!Object.hasOwn(state, runId)) throw new Error(`Unknown Path run "${runId}" on this machine.`);
    const entry = state[runId]!;
    if (actor.kind === "agent" && (!actor.sessionId || (entry.chatSessionId !== actor.sessionId && entry.chatSessionId !== parentSessionId))) {
      throw new Error("An agent can only change Path runs on its own chat or its parent chat.");
    }
    return entry;
  }

  type RecheckRequest = Extract<WorkPathAction, { type: "recheck" }>;
  type Attempt = Omit<WorkPathCheckResult, "fingerprints" | "at">;

  function validateAction(before: Snapshot, facts: ReadonlyMap<string, RunFacts>, runId: string, act: WorkPathAction, actor: WorkPathActor) {
    const view = derive(before.state, facts).find((run) => run.id === runId)!;
    try {
      assertWorkPathAction(view, act, actor);
    } catch (error) {
      reconcile(before, facts);
      throw error;
    }
    return view;
  }

  async function recheck(runId: string, act: RecheckRequest, actor: WorkPathActor, parentSessionId?: string, chatSessionId?: string): Promise<WorkPathRunView> {
    const planned = await serialize(async () => {
      const before = store.load();
      const entry = requireRun(before.state, runId, actor, parentSessionId);
      if (chatSessionId && entry.chatSessionId !== chatSessionId) throw new Error("This Path run belongs to another chat.");
      if (rechecks.has(runId)) throw new Error("This Path already has a check running.");
      const facts = await gather(Object.values(before.state), { codeLanes: new Set([entry.laneId]), showUnavailable: true });
      const view = validateAction(before, facts, runId, act, actor);
      const definition = entry.definition.steps.find((step) => step.id === act.stepId)!;
      const step = view.steps.find((step) => step.id === act.stepId)!;
      const checkIds = new Set(step.checks.filter((check) => check.personActions.includes("recheck")).map((check) => check.id));
      const checks = definition.checks.filter((check) => checkIds.has(check.id) && (!act.checkId || act.checkId === check.id));
      reconcile(before, facts);
      if (!checks.length) throw new Error("This step has no checks DAEX can recheck. Read the individual checks for what they need.");
      const controller = new AbortController();
      rechecks.set(runId, controller);
      return { entry, facts: facts.get(entry.id)!, checks, controller };
    });
    const { entry, facts, checks, controller } = planned;
    const attempts: Array<{ check: WorkPathCheckDefinition; attempt: Attempt; code?: WorkPathCodeFingerprint }> = [];
    let code = facts.code;
    let refreshedPr: { status: PrStatus; checks: PrCheck[] } | undefined;
    try {
      for (const check of checks) {
        controller.signal.throwIfAborted();
        if (check.type === "script" && facts.cwd && facts.shell && entry.pathDirectory) {
          const result = await runWorkPathScript(facts.shell, check.run!, facts.cwd, entry.pathDirectory, controller.signal);
          const problem = await pathDirectoryProblem(entry.pathDirectory);
          if (problem) throw new Error(problem);
          // Formatters and generators check the worktree they leave behind.
          if (check.covers?.includes("code")) code = await fingerprint(facts.cwd);
          attempts.push({ check, code, attempt: {
            outcome: result.passed ? "passed" : "failed", detail: result.detail, by: { kind: "daex" },
          } });
        } else if (check.type === "pr-checks" && facts.pr && runtime.prService) {
          const pr = facts.pr;
          if (!refreshedPr) {
            const coords = { repoOwner: pr.repoOwner, repoName: pr.repoName, githubPrNumber: pr.githubPrNumber };
            // Reuse the PR tab's rollup and names. The check-list read also rejects
            // if both GitHub check sources fail, which the rollup read can mask.
            const [status, checks] = await Promise.all([
              runtime.prService.getStatusByGithub(coords), runtime.prService.getChecksByGithub(coords),
            ]);
            refreshedPr = { status, checks };
          }
          const { status, checks } = refreshedPr;
          const passed = Boolean(status.headSha && status.checksStatus === "passing" && !status.checksMissingRequired?.length);
          attempts.push({ check, code, attempt: {
            outcome: passed ? "passed" : "failed", prHeadSha: status.headSha ?? undefined,
            detail: passed ? `CI passed for ${status.headSha!.slice(0, 7)}.` : ciFailure(status, checks), by: { kind: "daex" },
          } });
        } else if (check.type === "proof") {
          attempts.push({ check, code, attempt: { outcome: "failed", by: { kind: "daex" } } });
        }
      }

      return await serialize(async () => {
        controller.signal.throwIfAborted();
        const before = store.load();
        const current = requireRun(before.state, runId, actor, parentSessionId);
        const factsByRun = await gather(Object.values(before.state), { codeLanes: new Set([current.laneId]), showUnavailable: true });
        validateAction(before, factsByRun, runId, { type: "recheck", stepId: act.stepId }, actor);
        const currentFacts = factsByRun.get(runId)!;
        const updated: Entry = { ...current, results: structuredClone(current.results) };
        try {
          for (const { check, attempt, code: recordedCode } of attempts) {
            const key = workPathCheckKey(act.stepId, check.id);
            if ((current.results[key]?.length ?? 0) !== (entry.results[key]?.length ?? 0)) {
              throw new Error("This check received a result while running. Refresh and try again.");
            }
            if (check.type === "pr-checks" && attempt.prHeadSha && attempt.prHeadSha !== currentFacts.code?.sha) {
              throw new Error("The lane and the verified PR head differ. Push this head and recheck CI.");
            }
            if (check.type === "proof") {
              const proof = currentFacts.proof ?? [];
              if (currentFacts.unavailable.proof) throw new Error(currentFacts.unavailable.proof);
              const min = check.minProof ?? 1;
              attempt.outcome = proof.length >= min ? "passed" : "failed";
              attempt.detail = `${proof.length} of ${min} required proof items attached.`;
              attempt.evidence = proof;
            }
            const recordedFacts = recordedCode && check.type === "script"
              ? { ...currentFacts, fingerprints: { ...currentFacts.fingerprints, code: recordedCode.value },
                  labels: { ...currentFacts.labels, code: recordedCode.label }, unavailable: { ...currentFacts.unavailable, code: undefined } }
              : currentFacts;
            record(updated, act.stepId, check, recordedFacts, attempt);
          }
        } catch (error) {
          reconcile(before, factsByRun);
          throw error;
        }
        const checkedHead = attempts.find(({ check }) => check.type === "pr-checks")?.attempt.prHeadSha;
        if (checkedHead) currentFacts.prHeadSha = checkedHead;
        updated.updatedAt = new Date().toISOString();
        markClosed(before.state, knownViews(before.state, factsByRun));
        before.state[runId] = updated;
        return reconcile(before, factsByRun).find((run) => run.id === runId)!;
      });
    } finally {
      if (rechecks.get(runId) === controller) rechecks.delete(runId);
    }
  }

  return {
    noteChanged,
    async request(request: WorkPathRequest, actor: WorkPathActor, parentSessionId?: string): Promise<WorkPathResult> {
      if (request.action === "definitions") {
        if (request.chatSessionId) await assertSendTarget(runtime, request.chatSessionId);
        const cwd = request.chatSessionId
          ? runtime.laneService.getLaneWorktreePath(requireSession(runtime, request.chatSessionId).laneId)
          : runtime.projectRoot;
        return { action: "definitions", definitions: [...(await discoverWorkPaths(runtime.projectRoot, skillsAt(cwd, runtime))).values()].map((item) => item.summary) };
      }
      if (request.action === "runs") return serialize(async () => {
        const before = store.load();
        const { state } = before;
        const entries = Object.values(state);
        const bindable = request.scope === "bindable";
        if (bindable && !request.chatSessionId) throw new Error("Choose a chat to list its bindable Path runs.");
        const lane = bindable && request.chatSessionId ? requireSession(runtime, request.chatSessionId).laneId : null;
        const filters = (entry: Pick<Entry, "chatSessionId" | "id" | "laneId">) =>
          (!request.chatSessionId || entry.chatSessionId === request.chatSessionId || (lane && entry.laneId === lane))
          && (!request.runId || request.runId === entry.id);
        const filtered = entries.filter(filters);
        if (!filtered.length) {
          if (request.runId) throw new Error(`Path run "${request.runId}" was not found for this chat on this machine.`);
          return { action: "runs", runs: [] };
        }
        const needed = new Set(filtered.map((entry) => entry.id));
        function includeBindings(entry: Entry) {
          for (const id of Object.values(entry.bindings)) {
            if (needed.has(id) || !Object.hasOwn(state, id)) continue;
            needed.add(id);
            includeBindings(state[id]!);
          }
        }
        for (const entry of filtered) includeBindings(entry);
        const codeLanes = new Set(entries.filter((entry) => needed.has(entry.id) && !entry.cancelled && !entry.completed)
          .map((entry) => entry.laneId));
        const facts = await gather(entries, { codeLanes, showUnavailable: true });
        return { action: "runs", runs: reconcile(before, facts)
          .filter((view) => filters(view) && (!bindable || view.status !== "cancelled")
            && Boolean(request.chatSessionId || request.runId || view.status === "active")) };
      });
      if (request.action === "act" && request.act.type === "recheck") {
        return { action: "acted", run: await recheck(request.runId, request.act, actor, parentSessionId, request.chatSessionId) };
      }

      return serialize(async () => {
        const before = store.load();
        if (request.action === "start") {
          if (actor.kind === "agent" && actor.sessionId !== request.chatSessionId && parentSessionId !== request.chatSessionId) {
            throw new Error("An agent can only start a Path on its own chat or its parent chat.");
          }
          await assertSendTarget(runtime, request.chatSessionId);
          const { laneId } = requireSession(runtime, request.chatSessionId);
          const selected = (await discoverWorkPaths(runtime.projectRoot, new Set())).get(request.pathId);
          if (!selected?.definition || !selected.directory || selected.summary.source !== request.source || selected.summary.digest !== request.digest) {
            throw new Error("This Path changed since you opened it. Review it again.");
          }
          const bindings: Record<string, string> = Object.create(null);
          for (const supplied of Object.keys(request.bindings ?? {})) {
            if (!selected.summary.needsPaths.includes(supplied)) throw new Error(`This Path does not need a run of "${supplied}".`);
          }
          for (const need of selected.summary.needsPaths) {
            const boundId = request.bindings?.[need];
            const bound = boundId && Object.hasOwn(before.state, boundId) ? before.state[boundId] : undefined;
            if (!bound || bound.cancelled || (bound.laneId !== laneId && bound.chatSessionId !== request.chatSessionId)) {
              throw new Error(`Choose a run of "${need}" on this chat or lane.`);
            }
            bindings[need] = bound.id;
          }
          const now = new Date().toISOString();
          const entry: Entry = {
            ...snapshotWorkPathRun(selected.definition, {
              id: randomUUID(), source: selected.summary.source, digest: selected.summary.digest,
              chatSessionId: request.chatSessionId, laneId, bindings, documents: {}, results: {}, createdAt: now, updatedAt: now,
            }),
            pathDirectory: selected.directory, openings: {},
          };
          before.state[entry.id] = entry;
          validateWorkPathBindings(Object.values(before.state));
          const facts = await gather(Object.values(before.state), { codeLanes: new Set([laneId]) });
          return { action: "started", run: reconcile(before, facts).find((run) => run.id === entry.id)! };
        }

        const entry = requireRun(before.state, request.runId, actor, parentSessionId);
        if (request.chatSessionId && entry.chatSessionId !== request.chatSessionId) {
          throw new Error(`Path run "${entry.id}" belongs to another chat.`);
        }
        const { act } = request;
        const facts = await gather(Object.values(before.state), {
          codeLanes: act.type === "cancel" ? new Set() : new Set([entry.laneId]),
          showUnavailable: act.type !== "cancel",
        });
        validateAction(before, facts, entry.id, act, actor);
        markClosed(before.state, knownViews(before.state, facts));
        if (act.type === "setDocument") {
          const current = facts.get(entry.id)!;
          const hash = digest(act.text);
          entry.documents[act.name] = { text: act.text, digest: hash, updatedAt: new Date().toISOString() };
          current.fingerprints[act.name] = hash;
          if (current.labels) current.labels[act.name] = hash.slice(0, 7);
        } else if (act.type === "cancel") {
          entry.cancelled = true;
        } else if (act.type !== "recheck") {
          const check = entry.definition.steps.find((candidate) => candidate.id === act.stepId)!.checks
            .find((candidate) => candidate.id === act.checkId)!;
          try {
            record(entry, act.stepId, check, facts.get(entry.id)!, { ...resultFor(act), by: actor });
          } catch (error) {
            reconcile(before, facts);
            throw error;
          }
        }
        entry.updatedAt = new Date().toISOString();
        const run = reconcile(before, facts).find((view) => view.id === entry.id)!;
        if (act.type === "cancel") rechecks.get(entry.id)?.abort(new Error("This Path run was cancelled."));
        return { action: "acted", run };
      });
    },
  };
}

const services = new WeakMap<Runtime["db"], ReturnType<typeof createWorkPathService>>();
export function workPathServiceFor(runtime: Runtime) {
  if (!runtime.projectRoot || !runtime.db || !runtime.sessionService || !runtime.laneService || !runtime.computerUseArtifactBrokerService) return null;
  let service = services.get(runtime.db);
  if (!service) {
    service = createWorkPathService(runtime);
    services.set(runtime.db, service);
  }
  return service;
}
