import { ArrowLeft, CircleNotch } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  PROJECT_FOLDER_MISSING_COPY,
  RECOVERY_COPY,
  REPAIR_STEPS,
  stateForCode,
  toAdeRecoveryErrorCode,
  type ProjectRecoveryDiagnosis,
  type ProjectRepairReport,
  type RepairStepId,
  type RepairStepResult,
} from "../../../shared/types/recovery";
import { useAppStore } from "../../state/appStore";
import { isWindowsPlatform } from "../../lib/platform";
import { settingsRouteFor } from "../settings/settingsManifest";
import { confirmDialog } from "../ui/dialog";
import { WorkToolPickerBackdrop } from "../terminals/WorkToolPickerBackdrop";
import { showToast } from "./toast/toastStore";
import {
  ERROR_BODY,
  ERROR_DISCLOSURE_CARET,
  ERROR_HEADLINE,
  ERROR_PRIMARY_BUTTON,
  ERROR_SECONDARY_BUTTON,
  ErrorSurfaceCard,
  TechnicalDetailsFold,
  type ErrorSurfaceTone,
} from "./errorSurfaceKit";
import { ReportIssueFooter } from "./ReportIssueFooter";
import { ResetAdeButton } from "./ResetAdeDialog";
import { canRestartAde, clearRestartStamp, restartAde, restartedAdeRecently } from "./restartAde";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { BRAND } from "../../../shared/brand";

/** Steps arrive as a finished array; reveal them one-by-one so it reads live. */
const STEP_REVEAL_MS = 150;
/** Beat the completed checklist lingers before resolving to success/failure. */
const SETTLE_MS = 250;
/** Beat the success card stays up before ADE re-attempts the project open. */
const REOPEN_DELAY_MS = 700;
/**
 * How often the screen asks again while something else is doing the work —
 * a brain that is booting, or a person flipping a switch in System Settings.
 * The diagnosis stops saying "starting" once a brain has been quiet for too
 * long, so this cannot spin forever on a wedged one.
 */
const WATCH_POLL_MS = 2_000;

type DiagnosisState = ProjectRecoveryDiagnosis["state"];

/**
 * States where the person, or ADE itself, is doing the work and this screen
 * only has to watch: a booting brain, and a brain macOS will start the moment
 * "Allow in the Background" is switched back on.
 */
const WATCHED_STATES: ReadonlySet<DiagnosisState> = new Set([
  "brain_starting",
  "background_blocked",
  // The person may put the folder back by hand; open the project when they do.
  "data_missing",
  "data_replaced",
  // The person may put the .git folder back; open the project when they do.
  "not_git_repository",
]);

/** What a person does to put a deleted or moved .daex folder back by hand. */
function putBackSteps(windows: boolean): readonly string[] {
  return windows
    ? [
        "In the Recycle Bin, find the folder named .daex (.ade in a project from before the rename) and choose Restore.",
        "Or, if you moved it, move it back into the project folder.",
      ]
    : [
        "In the Trash, press Command-Shift-Period to show hidden files, then Put Back the folder named .daex (.ade in a project from before the rename).",
        "Or, if you moved it, move it back into the project folder.",
      ];
}

/**
 * The missing-data screen: two choices and nothing to read past. Restart,
 * Reset and Report don't help when the folder is gone, so they stay off it.
 */
function DataRecoveryChoices({
  restore,
  startFresh,
  remove,
  manualSteps,
  watching,
}: {
  restore: { label: string; onClick: () => void } | null;
  startFresh: { label: string; onClick: () => void; primary?: boolean } | null;
  /** Takes the project off this computer's recent projects: for a folder that is gone or is no longer a repository. */
  remove?: { label: string; onClick: () => void } | null;
  manualSteps: readonly string[] | null;
  watching: boolean;
}) {
  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {restore ? (
          <button type="button" onClick={restore.onClick} className={ERROR_PRIMARY_BUTTON}>
            {restore.label}
          </button>
        ) : null}
        {startFresh ? (
          // Filled only for "Use this copy". "Start fresh" never is: it is the
          // one choice that leaves the old lanes and history behind.
          <button
            type="button"
            onClick={startFresh.onClick}
            className={startFresh.primary ? ERROR_PRIMARY_BUTTON : ERROR_SECONDARY_BUTTON}
          >
            {startFresh.label}
          </button>
        ) : null}
        {remove ? (
          <button type="button" onClick={remove.onClick} className={ERROR_SECONDARY_BUTTON}>
            {remove.label}
          </button>
        ) : null}
      </div>
      {manualSteps ? (
        <details className="group mt-4">
          <summary className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[12px] font-medium text-(color:--kit-text-2) transition-colors hover:text-fg">
            {ERROR_DISCLOSURE_CARET}
            How do I put it back?
          </summary>
          <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-[12px] leading-relaxed text-(color:--kit-text-2) marker:text-(color:--kit-text-3)">
            {manualSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {watching ? (
        <p className="mt-4 flex items-center gap-2 text-[12px] text-(color:--kit-text-3)">
          {SPINNER}
          {BRAND.NAME} opens the project as soon as the folder is back.
        </p>
      ) : null}
    </>
  );
}

/** Without Restart ADE, two failed fixes in a row hand the lead to Reset. */
const FAILURES_BEFORE_RESET_LEADS = 2;

type Phase = "diagnosing" | "idle" | "repairing" | "success" | "failure";

/**
 * The escalation ladder, one short line per rung saying what it does. Every
 * state ends on the same three rungs, so nobody reaches a screen whose last
 * word is "quit and reopen ADE": Fix it → Restart ADE → Reset ADE → Report.
 */
const RUNG_HINT = {
  fix: `Restarts ${BRAND.NAME}'s background service and checks this project.`,
  settings: "Opens Login Items in System Settings.",
  retry: "Opens the project again.",
  restart: `Quits and reopens ${BRAND.NAME}.`,
  reset: `Removes everything ${BRAND.NAME} put on this computer. Your code stays.`,
} as const;

/**
 * What a failed fix says, by the step that stopped it. The cause in plain
 * words; the step's raw detail stays in the technical fold.
 */
const FAILED_STEP_HEADLINE: Record<RepairStepId, string> = {
  check_space: "There still isn't enough free space",
  stop_service: `Another copy of ${BRAND.NAME} is in the way`,
  validate_database: `This project's ${BRAND.NAME} data is damaged`,
  resolve_migrations: `${BRAND.NAME} couldn't finish an interrupted save`,
  restart_service: `${BRAND.NAME}'s background service still won't start`,
  verify_endpoint: `${BRAND.NAME}'s background service isn't answering`,
  verify_project_rpc: `${BRAND.NAME} started, but this project didn't open`,
  reconcile_chats: `${BRAND.NAME} started, but couldn't check the chats`,
};

/**
 * The "now doing" line names the next step from the shared ordered list.
 * Starting ADE again is the one that can take a while, and it says so.
 */
const REPAIR_STEP_LABELS: readonly string[] = REPAIR_STEPS.map((step) =>
  step.id === "restart_service"
    ? `${step.label} (this can take a few minutes)`
    : step.label,
);

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function projectLabel(rootPath: string | null): string {
  if (!rootPath) return BRAND.NAME;
  const segments = rootPath.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? rootPath;
}

const SPINNER = (
  <CircleNotch size={12} weight="bold" aria-hidden="true" className="shrink-0 animate-spin text-(color:--kit-text-3)" />
);

function StepRow({ step }: { step: RepairStepResult }) {
  return (
    <li className="flex items-center gap-2.5 text-[12.5px] leading-snug">
      <span className="flex w-3 shrink-0 justify-center">
        <span
          className="kit-dot"
          data-state={step.status === "ok" ? "ok" : step.status === "failed" ? "crit" : undefined}
          aria-hidden="true"
        />
      </span>
      <span
        className={
          step.status === "failed"
            ? "font-medium text-fg"
            : step.status === "skipped"
              ? "text-(color:--kit-text-3)"
              : "text-(color:--kit-text-2)"
        }
      >
        {step.label}
      </span>
    </li>
  );
}

/** Numbered, because these are done in order. */
function DoTheseSteps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="mt-4 flex list-decimal flex-col gap-1 pl-5 text-[12.5px] leading-relaxed text-(color:--kit-text-2) marker:text-(color:--kit-text-3)">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

/** One rung: its control on the left, what it does on the right. */
function Rung({ control, hint, failed = false }: { control: ReactNode; hint: string; failed?: boolean }) {
  return (
    <li className="contents">
      <span className="flex items-center gap-2">{control}</span>
      <span className="flex min-w-0 items-center gap-2 text-[12px] leading-snug text-(color:--kit-text-2)">
        <span className="min-w-0">{hint}</span>
        {failed ? (
          <span className="kit-tag shrink-0" data-tone="crit">Didn&apos;t work</span>
        ) : null}
      </span>
    </li>
  );
}

/** The status tag in the card header. */
function recoveryStatusLabel(state: {
  isSuccess: boolean;
  isRepairing: boolean;
  starting: boolean;
  backgroundBlocked: boolean;
  isFailure: boolean;
  canAutoRepair: boolean;
}): string {
  if (state.isSuccess) return "Fixed";
  if (state.isRepairing) return "Fixing";
  if (state.starting) return "Starting";
  if (state.backgroundBlocked) return "Waiting for you";
  if (state.isFailure) return "Still broken";
  return state.canAutoRepair ? "Needs a fix" : "Needs you";
}

export function ProjectRecoveryScreen() {
  const navigate = useNavigate();
  const projectTransitionError = useAppStore((s) => s.projectTransitionError);
  const clearProjectTransitionError = useAppStore((s) => s.clearProjectTransitionError);
  const switchProjectToPath = useAppStore((s) => s.switchProjectToPath);
  const theme = useAppStore((s) => s.theme);

  const rootPath = projectTransitionError?.rootPath ?? null;
  const code = toAdeRecoveryErrorCode(projectTransitionError?.code) ?? "unknown";

  const [diagnosis, setDiagnosis] = useState<ProjectRecoveryDiagnosis | null>(null);
  const [phase, setPhase] = useState<Phase>("diagnosing");
  const [report, setReport] = useState<ProjectRepairReport | null>(null);
  const [revealed, setRevealed] = useState(0);
  // Steps pushed by the main process while the repair is still running. The
  // final report replaces them; until then they are what the user watches.
  const [liveSteps, setLiveSteps] = useState<RepairStepResult[]>([]);
  // A thrown repair's raw message. Only ever shown inside the technical fold.
  const [repairError, setRepairError] = useState<string | null>(null);
  const [failedFixes, setFailedFixes] = useState(0);
  // Read once: Restart ADE ends this renderer, so a stamp from before the
  // relaunch is how the screen knows that rung was already climbed.
  const [restartedRecently] = useState(() => restartedAdeRecently());
  const [restartFailed, setRestartFailed] = useState(false);
  // What a restore or fresh start is doing, while it runs.
  const [dataActionLabel, setDataActionLabel] = useState<string | null>(null);
  // A restore's own plain-words reason it could not finish. Raw errors stay
  // in the technical fold, like a failed fix's.
  const [dataFailureReason, setDataFailureReason] = useState<string | null>(null);
  const reopenStartedRef = useRef(false);

  // Diagnose on mount / when the failed root changes. On failure fall back to
  // rendering from the stored code, so the surface always has calm copy.
  useEffect(() => {
    let cancelled = false;
    if (!rootPath || !isAdeAvailable(window.ade?.recovery?.diagnose)) {
      setDiagnosis(null);
      setPhase("idle");
      return;
    }
    setPhase("diagnosing");
    window.ade.recovery
      .diagnose(rootPath)
      .then((result) => {
        if (cancelled) return;
        setDiagnosis(result);
        setPhase("idle");
      })
      .catch(() => {
        if (cancelled) return;
        setDiagnosis(null);
        setPhase("idle");
      });
    return () => {
      cancelled = true;
    };
    // Keyed on the error object, not just its root: a fresh failure for the
    // same project (e.g. the automatic reopen above hitting a different problem)
    // must be diagnosed again rather than shown under the previous verdict.
  }, [rootPath, projectTransitionError]);

  // Reveal repair steps sequentially, then resolve to success/failure. The API
  // returns the whole array at once; the stagger makes it read as a checklist.
  useEffect(() => {
    if (phase !== "repairing" || !report) return;
    if (revealed >= report.steps.length) {
      // Let the finished checklist settle for a beat before resolving.
      const timer = window.setTimeout(() => {
        if (report.ok) {
          setPhase("success");
        } else if (report.failureCode === "background_item_blocked") {
          // The fix ran into the switch only the person can flip. That is the
          // blocked flow — Open System Settings, then watch — not a failure to
          // climb past with Restart or Reset.
          setDiagnosis((prev) => ({
            ...(prev ?? {
              technicalDetail: "",
              headline: RECOVERY_COPY.background_blocked.headline,
              body: RECOVERY_COPY.background_blocked.body,
            }),
            state: "background_blocked",
            code: "background_item_blocked",
            canAutoRepair: false,
          }));
          setPhase("idle");
        } else {
          setFailedFixes((count) => count + 1);
          setPhase("failure");
        }
      }, SETTLE_MS);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => setRevealed((n) => n + 1), STEP_REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [phase, report, revealed]);

  // Subscribe for the whole life of the surface: a repair started from this
  // window streams its steps here as each one finishes.
  useEffect(() => {
    if (!rootPath || !window.ade?.recovery?.onRepairStep) return;
    return window.ade.recovery.onRepairStep(({ projectRoot, step }) => {
      if (projectRoot !== rootPath) return;
      setLiveSteps((prev) => (prev.some((s) => s.id === step.id) ? prev : [...prev, step]));
    });
  }, [rootPath]);

  // Set and read synchronously: `phase` reaches this callback only after
  // React commits, so a poll (or a second click) landing before that commit
  // would otherwise start a second repair that stops and restarts ADE under
  // the first one.
  const repairInFlightRef = useRef(false);
  const runRepair = useCallback(async () => {
    if (!rootPath || phase === "repairing" || repairInFlightRef.current) return;
    repairInFlightRef.current = true;
    reopenStartedRef.current = false;
    setDataActionLabel(null);
    setReport(null);
    setRevealed(0);
    setLiveSteps([]);
    setRepairError(null);
    setPhase("repairing");
    try {
      const result = await window.ade.recovery.repair(rootPath);
      // Everything streamed already showed; reveal the rest without the stagger.
      setRevealed(result.steps.length);
      setReport(result);
    } catch (error) {
      setRepairError(error instanceof Error ? error.message : String(error));
      setReport(null);
      setFailedFixes((count) => count + 1);
      setPhase("failure");
    } finally {
      repairInFlightRef.current = false;
    }
  }, [rootPath, phase]);
  // The watcher below runs on an interval; it reads the latest runRepair
  // through a ref instead of restarting the interval on every phase change.
  const runRepairRef = useRef(runRepair);
  runRepairRef.current = runRepair;

  // Nothing to fix while ADE is booting, or while macOS is waiting for "Allow
  // in the Background": keep asking, and reopen the project ourselves as soon
  // as it is healthy. Nobody should have to press Fix it (which restarts the
  // brain) to get past a slow start, nor come back and press anything after
  // flipping the switch.
  const watchedState = diagnosis?.state && WATCHED_STATES.has(diagnosis.state) ? diagnosis.state : null;
  useEffect(() => {
    if (phase !== "idle" || !watchedState || !rootPath) return;
    if (!isAdeAvailable(window.ade?.recovery?.diagnose)) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      window.ade.recovery
        .diagnose(rootPath)
        .then((result) => {
          if (cancelled) return;
          if (result.state === "healthy") {
            if (reopenStartedRef.current) return;
            reopenStartedRef.current = true;
            clearRestartStamp();
            void switchProjectToPath(rootPath).catch(() => {
              // The open failed for a new reason; the store has replaced the
              // transition error and the diagnose effect above re-runs.
              reopenStartedRef.current = false;
            });
            return;
          }
          if (watchedState === "background_blocked" && result.state !== "background_blocked" && result.canAutoRepair) {
            // The switch is on but launchd has not started the agent by
            // itself: one fix installs it again, now that macOS allows it.
            setDiagnosis(result);
            void runRepairRef.current();
            return;
          }
          setDiagnosis(result);
        })
        .catch(() => {
          // Keep polling; a failed diagnosis is not a verdict.
        });
    }, WATCH_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase, watchedState, rootPath, switchProjectToPath]);

  // Once repaired, keep the success card up for a beat, then re-attempt the open.
  // A successful open clears the transition error and unmounts this surface.
  useEffect(() => {
    if (phase !== "success" || !rootPath || reopenStartedRef.current) return;
    reopenStartedRef.current = true;
    clearRestartStamp();
    const timer = window.setTimeout(() => {
      void switchProjectToPath(rootPath);
    }, REOPEN_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [phase, rootPath, switchProjectToPath]);

  const openBackgroundSettings = useCallback(() => {
    void window.ade?.recovery?.openBackgroundSettings?.().catch(() => undefined);
  }, []);

  const reopenProject = useCallback(() => {
    if (!rootPath) return;
    // Plain reopen: right after "quit the other copy of ADE" or a passing
    // failure this is the whole fix, and Back alone left people re-clicking
    // the project.
    reopenStartedRef.current = true;
    void switchProjectToPath(rootPath).catch(() => {
      reopenStartedRef.current = false;
    });
  }, [rootPath, switchProjectToPath]);

  // Restoring the folder, or starting fresh, ends like a successful fix: the
  // success card, then the project reopens.
  const runDataAction = useCallback(async (label: string, action: () => Promise<{ ok: boolean; reason?: string }>) => {
    if (!rootPath || repairInFlightRef.current) return;
    repairInFlightRef.current = true;
    setDataActionLabel(label);
    setDataFailureReason(null);
    reopenStartedRef.current = false;
    setReport(null);
    setRepairError(null);
    setPhase("repairing");
    try {
      const result = await action();
      if (result.ok) {
        setPhase("success");
      } else {
        setDataFailureReason(result.reason ?? null);
        setFailedFixes((count) => count + 1);
        setPhase("failure");
      }
    } catch (error) {
      setRepairError(error instanceof Error ? error.message : String(error));
      setFailedFixes((count) => count + 1);
      setPhase("failure");
    } finally {
      repairInFlightRef.current = false;
    }
  }, [rootPath]);

  // A project whose folder is gone, or is no longer a repository, can leave
  // this computer's recent projects from here. Then Home shows.
  const removeFromRecents = useCallback(() => {
    const forget = window.ade?.project?.forgetRecent;
    if (!rootPath || !isAdeAvailable(forget)) return;
    void forget(rootPath)
      .then(() => {
        clearProjectTransitionError();
        showToast({ tone: "success", title: "Removed from recent projects", message: projectLabel(rootPath) });
      })
      .catch((error: unknown) => {
        showToast({
          tone: "error",
          title: `${BRAND.NAME} couldn't remove this project`,
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }, [rootPath, clearProjectTransitionError]);

  const restoreData = useCallback(() => {
    const restore = window.ade?.recovery?.restoreProjectData;
    if (!rootPath || !isAdeAvailable(restore)) return;
    void runDataAction("Putting the folder back", async () => {
      const result = await restore(rootPath);
      return result.restored ? { ok: true } : { ok: false, reason: result.reason };
    });
  }, [rootPath, runDataAction]);

  // Both "Start fresh" and "Use this copy" end the same way: the project
  // reopens with whatever ADE data is there now.
  const reopenWithCurrentData = useCallback(() => {
    const start = window.ade?.recovery?.startFresh;
    if (!rootPath || !isAdeAvailable(start)) return;
    void runDataAction(`Opening the project with new ${BRAND.NAME} data`, async () => {
      await start(rootPath);
      // Starting fresh closes the project, which can take this screen down
      // with it; reopen from here rather than from the success card, and only
      // call it done once the project is open again.
      reopenStartedRef.current = true;
      clearRestartStamp();
      try {
        await switchProjectToPath(rootPath);
      } catch {
        reopenStartedRef.current = false;
        return { ok: false, reason: `${BRAND.NAME} set up new data, but the project didn't open. Open it again from the project list.` };
      }
      return { ok: true };
    });
  }, [rootPath, runDataAction, switchProjectToPath]);

  const startFresh = useCallback(async () => {
    if (!(await confirmDialog({
      title: "Start fresh?",
      message: "Your code stays as it is. The old lanes and chat history won't come back.",
      confirmLabel: "Start fresh",
      destructive: true,
    }))) return;
    reopenWithCurrentData();
  }, [reopenWithCurrentData]);

  const onRestart = useCallback(() => {
    setRestartFailed(false);
    void restartAde().then((started) => {
      if (!started) setRestartFailed(true);
    });
  }, []);

  // One verdict for the whole screen. With a live diagnosis it is the main
  // process's; without one it is what the main process would have said about
  // the stored code, via the shared mapping. The words come from the shared
  // table either way, so the two can never disagree.
  const state: DiagnosisState = diagnosis?.state ?? stateForCode(code);
  // A project folder that is itself gone has its own words: nothing can be
  // restored into it, only brought back.
  const copy = state === "data_missing" && diagnosis?.projectFolderMissing
    ? { ...RECOVERY_COPY.data_missing, headline: PROJECT_FOLDER_MISSING_COPY.headline, body: PROJECT_FOLDER_MISSING_COPY.body }
    : RECOVERY_COPY[state] ?? RECOVERY_COPY.unknown_failure;
  const canAutoRepair = Boolean(
    rootPath && (diagnosis ? diagnosis.canAutoRepair : copy.canAutoRepair),
  );
  const idle = phase === "idle" || phase === "diagnosing";
  const starting = idle && state === "brain_starting";
  const backgroundBlocked = idle && state === "background_blocked";
  const isRepairing = phase === "repairing";
  const isSuccess = phase === "success";
  const isFailure = phase === "failure";
  const repairOffered = canAutoRepair && !starting;
  const storageRelevant = state === "disk_full" || state === "insufficient_headroom";
  const dataMissing = state === "data_missing";
  const dataReplaced = state === "data_replaced";
  const notGitRepository = state === "not_git_repository";
  const dataState = dataMissing || dataReplaced || notGitRepository;
  const restoreAvailable = dataMissing && diagnosis?.restoreAvailable === true
    && isAdeAvailable(window.ade?.recovery?.restoreProjectData);
  // The project folder itself is gone: nothing to restore into or start in.
  const projectFolderMissing = dataMissing && diagnosis?.projectFolderMissing === true;
  // Only once the diagnosis says the project folder is there to start in.
  const startFreshAvailable = Boolean(diagnosis) && !projectFolderMissing
    && isAdeAvailable(window.ade?.recovery?.startFresh);
  const restartAvailable = canRestartAde();
  const removeAvailable = (projectFolderMissing || notGitRepository)
    && isAdeAvailable(window.ade?.project?.forgetRecent);

  const technicalText = [
    diagnosis?.technicalDetail,
    projectTransitionError?.detail,
    projectTransitionError?.message,
    repairError ? `repairError: ${repairError}` : null,
    report?.failureCode ? `failureCode: ${report.failureCode}` : null,
    report?.steps.length
      ? report.steps
          .map((s) => `${s.id}: ${s.status}${s.detail ? ` — ${s.detail}` : ""}`)
          .join("\n")
      : null,
    `code: ${code}`,
  ]
    .filter((line): line is string => Boolean(line && line.trim()))
    .join("\n");

  const visibleSteps = report
    ? report.steps.slice(0, isRepairing ? revealed : undefined)
    : liveSteps;
  // What the fix is doing right now: the step after the last finished one.
  const activeStepLabel = isRepairing && dataActionLabel
    ? dataActionLabel
    : isRepairing && !report
    ? (liveSteps.length ? REPAIR_STEP_LABELS[liveSteps.length] ?? null : REPAIR_STEP_LABELS[0])
    : null;

  const failedStep = report?.steps.find((step) => step.status === "failed")?.id ?? null;
  const heroHeadline = isFailure
    ? (failedStep ? FAILED_STEP_HEADLINE[failedStep] : "That didn't fix it")
    : copy.headline;
  const heroBody = isFailure
    ? (report?.nextAction
      ?? (dataState ? dataFailureReason : null)
      ?? `${BRAND.NAME} tried, but the problem is still there. Nothing was removed.`)
    : copy.body;

  // Which rung leads, i.e. gets the one filled button. A failed fix climbs to
  // Restart ADE; a fix that fails again after a restart climbs to Reset. With
  // no way to restart from here, two failed fixes in a row hand it to Reset.
  const resetLeads = isFailure && (restartAvailable
    ? restartedRecently
    : failedFixes >= FAILURES_BEFORE_RESET_LEADS);
  const restartLeads = isFailure && !resetLeads && restartAvailable;
  const firstRungLeads = !resetLeads && !restartLeads;

  // The state's own first rung: what fixes this particular problem.
  let firstRung: { label: string; hint: string; onClick: () => void } | null = null;
  if (backgroundBlocked) {
    firstRung = { label: "Open System Settings", hint: RUNG_HINT.settings, onClick: openBackgroundSettings };
  } else if (repairOffered) {
    firstRung = { label: isFailure ? "Try again" : "Fix it", hint: RUNG_HINT.fix, onClick: () => void runRepair() };
  } else if (rootPath && !starting) {
    firstRung = { label: "Try again", hint: RUNG_HINT.retry, onClick: reopenProject };
  }

  const tone: ErrorSurfaceTone = isSuccess ? "success" : starting || isRepairing ? "neutral" : isFailure ? "error" : "warning";
  const status = recoveryStatusLabel({ isSuccess, isRepairing, starting, backgroundBlocked, isFailure, canAutoRepair });

  return (
    <div
      className="absolute inset-0 z-30 overflow-y-auto text-fg"
      role="region"
      aria-label="Project recovery"
    >
      {/* The same window-wide scene as the top bar and the home page: the
          card floats over it instead of over an opaque slab. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <WorkToolPickerBackdrop theme={theme} field="window" />
      </div>
      {/* Centred, but as a min-height row rather than `items-center` on the
          scroller: a card taller than the window would otherwise have its top
          — Back included — clipped above the scroll origin. */}
      <div className="flex min-h-full items-center justify-center px-6 py-10">
      <div className="w-full max-w-[540px]">
        <ErrorSurfaceCard
          tone={tone}
          label={projectLabel(rootPath)}
          status={status}
          action={(
            <button type="button" onClick={clearProjectTransitionError} className="kit-card-head-action">
              <ArrowLeft size={12} weight="bold" />
              Back
            </button>
          )}
          headline={heroHeadline}
          body={heroBody}
          hero={isSuccess ? <SuccessCard report={report} onOpenWork={() => navigate("/work")} /> : undefined}
        >
          {/* What the person does themselves, in order. Only real chores. */}
          {!isSuccess && !isRepairing && !isFailure && !starting && copy.steps ? (
            <DoTheseSteps steps={copy.steps} />
          ) : null}

          {/* Fix progress, or the checklist of a fix that did not work. */}
          {isRepairing || (isFailure && report) ? (
            <div className="mt-4 rounded-[var(--radius-md)] border border-(color:--kit-panel-edge) bg-(color:--kit-panel-bg) px-3.5 py-3">
              {isRepairing ? (
                <div className="mb-2 flex items-center gap-2.5 text-[12.5px] font-medium text-fg">
                  <span className="flex w-3 justify-center">{SPINNER}</span>
                  {activeStepLabel ? `${activeStepLabel}…` : "Fixing…"}
                </div>
              ) : null}
              {visibleSteps.length ? (
                <ul className="flex flex-col gap-1.5">
                  {visibleSteps.map((step) => (
                    <StepRow key={step.id} step={step} />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {dataState && !isRepairing && !isSuccess ? (
            <DataRecoveryChoices
              restore={restoreAvailable
                ? { label: isFailure ? "Try again" : "Restore from Trash", onClick: restoreData }
                : notGitRepository && rootPath
                  ? { label: "Try again", onClick: reopenProject }
                  : null}
              remove={removeAvailable ? { label: "Remove from recent projects", onClick: removeFromRecents } : null}
              startFresh={!notGitRepository && startFreshAvailable
                ? dataReplaced
                  ? { label: "Use this copy", onClick: reopenWithCurrentData, primary: true }
                  : { label: "Start fresh", onClick: () => void startFresh() }
                : null}
              manualSteps={dataMissing && !restoreAvailable && !projectFolderMissing ? putBackSteps(isWindowsPlatform()) : null}
              watching={(dataMissing || notGitRepository) && !isFailure}
            />
          ) : null}

          {/* The ladder. Hidden while a fix runs and once it worked. */}
          {!dataState && !isRepairing && !isSuccess ? (
            <>
              <ul className="mt-5 grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5">
                {starting ? (
                  // Someone else is doing the work: say who, so nobody hunts for a button.
                  <Rung
                    control={<span className="flex h-[30px] items-center gap-2 text-[12.5px] font-medium">{SPINNER}Waiting for {BRAND.NAME}…</span>}
                    hint="You can leave this screen; nothing needs fixing yet."
                  />
                ) : null}
                {firstRung ? (
                  <Rung
                    control={(
                      <>
                        <button
                          type="button"
                          onClick={firstRung.onClick}
                          className={firstRungLeads ? ERROR_PRIMARY_BUTTON : ERROR_SECONDARY_BUTTON}
                        >
                          {firstRung.label}
                        </button>
                      </>
                    )}
                    hint={firstRung.hint}
                    failed={isFailure && repairOffered}
                  />
                ) : null}
                {storageRelevant && !isFailure ? (
                  <Rung
                    control={(
                      <button
                        type="button"
                        onClick={() => {
                          // Clearing the error first exits the recovery takeover;
                          // while it is set this screen keeps rendering and the
                          // route change alone would never reveal Settings.
                          clearProjectTransitionError();
                          navigate(settingsRouteFor("storage.usage"));
                        }}
                        className={ERROR_SECONDARY_BUTTON}
                      >
                        See what uses space
                      </button>
                    )}
                    hint={`Opens ${BRAND.NAME}'s storage settings.`}
                  />
                ) : null}
                {restartAvailable ? (
                  <Rung
                    control={(
                      <button type="button" onClick={onRestart} className={restartLeads ? ERROR_PRIMARY_BUTTON : ERROR_SECONDARY_BUTTON}>
                        Restart {BRAND.NAME}
                      </button>
                    )}
                    hint={restartFailed ? `${BRAND.NAME} couldn't restart itself. Quit it from the menu, then open it again.` : RUNG_HINT.restart}
                    failed={isFailure && restartedRecently}
                  />
                ) : null}
                <Rung
                  control={<ResetAdeButton label={`Reset ${BRAND.NAME}…`} className={resetLeads ? ERROR_PRIMARY_BUTTON : ERROR_SECONDARY_BUTTON} />}
                  hint={RUNG_HINT.reset}
                />
              </ul>

              {backgroundBlocked ? (
                <p className="mt-4 flex items-center gap-2 text-[12px] text-(color:--kit-text-3)">
                  {SPINNER}
                  Watching for the change. {BRAND.NAME} continues as soon as your Mac allows it.
                </p>
              ) : null}

              {/* The last rung: when nothing above worked, tell ADE. */}
              <ReportIssueFooter
                context={{
                  surface: "project_recovery",
                  headline: heroHeadline,
                  code,
                  technicalDetail: technicalText,
                  projectRoot: rootPath,
                }}
              />
            </>
          ) : null}
        </ErrorSurfaceCard>

        <TechnicalDetailsFold text={technicalText} className="mt-3" />
      </div>
      </div>
    </div>
  );
}

function SuccessCard({
  report,
  onOpenWork,
}: {
  report: ProjectRepairReport | null;
  onOpenWork: () => void;
}) {
  const total = report?.chatsTotal ?? null;
  const needAttention = report?.chatsNeedingAttention ?? 0;
  const resumedNormally = total != null ? Math.max(0, total - needAttention) : null;

  return (
    <>
      <h1 className={ERROR_HEADLINE}>Fixed. Opening the project…</h1>
      <ul className={ERROR_BODY + " mt-2 flex flex-col gap-1"}>
        {report?.dbHealthy === false ? <li>This project&apos;s {BRAND.NAME} data was repaired.</li> : null}
        {resumedNormally != null && total ? (
          <li>{pluralize(resumedNormally, "chat")} picked up where {resumedNormally === 1 ? "it" : "they"} left off.</li>
        ) : null}
        {needAttention > 0 ? (
          <li>
            {pluralize(needAttention, "chat")} {needAttention === 1 ? "needs" : "need"} a look —{" "}
            <button
              type="button"
              onClick={onOpenWork}
              className="font-medium text-fg underline decoration-(color:--kit-text-3) underline-offset-2 transition-colors hover:decoration-fg"
            >
              open Work
            </button>
          </li>
        ) : null}
        <li className="text-(color:--kit-text-3)">No files were removed.</li>
      </ul>
    </>
  );
}
