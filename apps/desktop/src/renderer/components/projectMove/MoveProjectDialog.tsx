import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow,
  CaretRight,
  ChatsCircle,
  CheckCircle,
  CircleNotch,
  FileText,
  FolderSimple,
  HardDrive,
  Info,
  Laptop,
  Package,
  Robot,
  Warning,
  XCircle,
} from "@phosphor-icons/react";
import {
  PROJECT_MOVE_STEPS,
  type ProjectMoveCheck,
  type ProjectMovePreflight,
  type ProjectMoveProgress,
  type ProjectMoveRecord,
  type ProjectMoveStepId,
  type ProjectMoveVolume,
} from "../../../shared/types/projectMove";
import { Dialog, type DialogAction } from "../ui/dialog";
import { localProjectBindingForRoot, useAppStore, useRootAppStore } from "../../state/appStore";
import { getAppDefaultModelDescriptor, getDefaultModelDescriptor } from "../../../shared/modelRegistry";
import { issueChatLaunchArgs } from "../../lib/linearBatchLaunch";
import { askFirstNativeControls } from "../../lib/nativeLaunchControls";
import { ensureHarnessPresetOnBrain } from "../../lib/harnessPresetAccountSync";
import { resolveHarnessLaunchTarget } from "../settings/harnesses/harnessLaunchTarget";
import { SessionLaunchModelControls, type SessionLaunchModelConfig } from "../shared/SessionLaunchModelControls";
import { useModelRecents } from "../shared/ModelPicker/useModelRecents";
import { showToast } from "../app/toast/toastStore";
import { SettingsToggle } from "../settings/primitives";
import { announceWorkChatSessionCreated } from "../../lib/chatSessionEvents";
import { joinParentAndName } from "../../lib/pathUtils";
import { usageLeftLevel } from "../usage/usageDesign";
import { Banner } from "../ui/notice";
import { agentCheckPrompt, announceProjectMoveChanged, displayPath, formatBytes, formatReminder, volumeFor } from "./projectMoveModel";
import { personErrorText } from "../../lib/format";
import { OldCopyControls } from "./oldCopyActions";
// The drive cards are the settings kit's choice cards; the dialog opens from anywhere.
import "../settings/primitives/settingsModern.css";
import "./projectMove.css";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { checkProjectFolderName } from "../../../shared/projectFolderName";
import { isMacPlatform, isWindowsPlatform } from "../../lib/platform";
import { isImeComposing } from "../../lib/imeComposition";

type Stage = "setup" | "moving" | "done" | "failed";

/**
 * `move`: pick a drive and folder, and the folder's name. `rename`: the same
 * engine with the parent fixed, so only the name changes. Both copy, check,
 * then swap, and keep the original at a parked name until it is deleted.
 */
export type ProjectFolderDialogMode = "move" | "rename";

function baseName(root: string): string {
  return root.split(/[\\/]/u).filter(Boolean).pop() ?? root;
}

function namePlatform(): string {
  return isMacPlatform() ? "darwin" : isWindowsPlatform() ? "win32" : "linux";
}

/** Wait this long after the destination changes before checking it. */
const CHECK_DEBOUNCE_MS = 250;

function parentOf(root: string): string {
  const index = root.lastIndexOf("/");
  return index > 0 ? root.slice(0, index) : "/";
}

/** The project's own parent folder when staying on its drive, else the drive's usual projects folder. */
function defaultParentOn(volume: ProjectMoveVolume, sourceRoot: string, sourceVolume: ProjectMoveVolume | null): string {
  return volume.mountPath === sourceVolume?.mountPath ? parentOf(sourceRoot) : volume.suggestedFolder;
}

function stepState(step: ProjectMoveStepId, current: ProjectMoveStepId): "done" | "current" | "todo" {
  const order = PROJECT_MOVE_STEPS.map((entry) => entry.id);
  const a = order.indexOf(step);
  const b = order.indexOf(current);
  return a < b ? "done" : a === b ? "current" : "todo";
}

/**
 * A warning that applies, as one compact row: the icon, the line, and the
 * one thing under it that helps (which terminals close, else what to do).
 */
function Issue({ check }: { check: Pick<ProjectMoveCheck, "id" | "status" | "title" | "detail" | "items"> }) {
  const Icon = check.status === "blocked" ? XCircle : Warning;
  const items = check.items?.length ? check.items.slice(0, 3).map(displayPath).join(", ") + (check.items.length > 3 ? ` +${check.items.length - 3}` : "") : null;
  const sub = check.id === "quiet" ? items : check.detail ?? items;
  return (
    <div className="ade-pm-issue" data-status={check.status}>
      <Icon size={14} weight="fill" />
      <div>
        <div className="ade-pm-issue-title">{check.title}</div>
        {sub ? <div className="ade-pm-muted" title={check.items?.join("\n")}>{sub}</div> : null}
      </div>
    </div>
  );
}

/** One fact behind Details: an icon, a line, and what it means. */
type Fact = { id: string; icon: React.ReactNode; title: React.ReactNode; detail?: string; paths?: string[] };

/** A note's text: a line that is one word (a file path) is listed as a path. */
function splitNoteDetail(detail: string): { text: string; paths: string[] } {
  const lines = detail.split("\n").map((line) => line.trim()).filter(Boolean);
  const paths = lines.filter((line) => !/\s/u.test(line));
  return { text: lines.filter((line) => /\s/u.test(line)).join(" "), paths };
}

const NOTE_ICON: Record<string, React.ReactNode> = {
  mentions: <FileText size={14} />,
  dependencies: <Package size={14} />,
  "drive-connected": <HardDrive size={14} />,
  backup: <HardDrive size={14} />,
};

/**
 * Where the project goes: the folder it is in now, a line, and the new one.
 * The new end is the editable field in setup and plain text after.
 */
function Route({ from, fromMono, to, editable, children }: {
  from: string;
  fromMono?: boolean;
  to?: string;
  editable: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="ade-pm-route">
      <div className="ade-pm-route-row" data-end="from">
        <span className="ade-pm-route-mark" aria-hidden="true" />
        <span className={fromMono ? "ade-pm-route-from ade-pm-mono" : "ade-pm-route-from"} title={from}>
          <span className="ade-dialog-sr-only">From </span>{from}
        </span>
      </div>
      <div className="ade-pm-route-row" data-end="to" data-editable={editable ? "true" : undefined}>
        <span className="ade-pm-route-mark" aria-hidden="true" />
        <div className="ade-pm-route-to">
          {editable ? children : (
            <span className={fromMono ? "ade-pm-route-to-text ade-pm-mono" : "ade-pm-route-to-text"} title={to}><span className="ade-dialog-sr-only">To </span>{to}</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function MoveProjectDialog({
  open,
  onClose,
  projectRoot,
  projectName,
  mode = "move",
}: {
  open: boolean;
  onClose: () => void;
  projectRoot: string;
  /** The name the project shows, for titles. The folder's name is edited separately. */
  projectName: string;
  mode?: ProjectFolderDialogMode;
}) {
  const api = window.ade?.projectMove;
  const renaming = mode === "rename";
  const currentFolderName = baseName(projectRoot);
  const [stage, setStage] = useState<Stage>("setup");
  // The folder's own name, never the display name: a display name that
  // differs from the folder must not turn a move into a rename.
  const [folderName, setFolderName] = useState(currentFolderName);
  const [volumes, setVolumes] = useState<ProjectMoveVolume[] | null>(null);
  const [parentFolder, setParentFolder] = useState<string | null>(null);
  const [moveHistory, setMoveHistory] = useState(false);
  // null: follow the checks (copy when there is room). A choice sticks across re-checks.
  const [copyDependenciesChoice, setCopyDependenciesChoice] = useState<boolean | null>(null);
  const [preflight, setPreflight] = useState<ProjectMovePreflight | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<ProjectMoveProgress | null>(null);
  const [record, setRecord] = useState<ProjectMoveRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startingCheck, setStartingCheck] = useState(false);
  // The check agent is set up in place, like the issue launchers: model,
  // effort and permissions, and the prompt it starts from, all editable.
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkPrompt, setCheckPrompt] = useState("");
  const harnessPresets = useRootAppStore((state) => state.harnessPresets);
  const { recents } = useModelRecents();
  const defaultModelId = useMemo(
    () => recents[0] ?? getAppDefaultModelDescriptor()?.id ?? getDefaultModelDescriptor("claude")?.id ?? "",
    [recents],
  );
  const [checkConfig, setCheckConfig] = useState<SessionLaunchModelConfig>(() => ({
    modelId: "",
    reasoningEffort: null,
    fastMode: false,
    sessionType: "chat",
    // Ask-first permissions: the check promises to ask before it changes
    // anything. The person can still widen them in the picker.
    nativeControls: askFirstNativeControls(),
  }));
  const checkModelId = checkConfig.modelId || defaultModelId;
  const checkRequest = useRef(0);
  const moveStarted = useRef(false);
  // The dialog opens on the name field with the name selected, as Finder's
  // rename does: typing replaces it. Only the first focus selects.
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const nameSelected = useRef(false);
  // The last check's answer, for drawing only: the switches and Details keep
  // their place while a new name is checked, so the dialog doesn't jump on
  // every keystroke. What a press sends always comes from `preflight`.
  const shownPreflight = useRef<ProjectMovePreflight | null>(null);

  const sourceVolume = useMemo(() => (volumes ? volumeFor(projectRoot, volumes) : null), [projectRoot, volumes]);
  const sourceParent = parentOf(projectRoot);
  const targetParent = renaming ? sourceParent : parentFolder;
  // A move that keeps the folder's present name is not name-checked: an
  // existing folder may carry a name the rule refuses (the engine agrees).
  const nameCheck = folderName === currentFolderName && targetParent !== sourceParent
    ? { ok: true as const, name: folderName }
    : checkProjectFolderName(folderName, {
      currentName: targetParent === sourceParent ? currentFolderName : null,
      platform: namePlatform(),
    });
  const destinationRoot = targetParent && nameCheck.ok ? joinParentAndName(targetParent, nameCheck.name) : null;
  const selectedVolume = volumes && destinationRoot ? volumeFor(destinationRoot, volumes) : null;

  useEffect(() => {
    if (!open || !api) return undefined;
    setStage("setup");
    setPreflight(null);
    setRecord(null);
    setProgress(null);
    setError(null);
    setFolderName(baseName(projectRoot));
    moveStarted.current = false;
    nameSelected.current = false;
    shownPreflight.current = null;
    // A rename stays in its folder: there is no drive to pick.
    if (renaming) return undefined;
    let cancelled = false;
    void api.listVolumes().then((list) => {
      if (cancelled) return;
      setVolumes(list);
      const here = volumeFor(projectRoot, list);
      // Suggest the roomiest other drive: the usual reason to move is space.
      const suggestion = list
        .filter((volume) => volume.mountPath !== here?.mountPath)
        .sort((a, b) => b.freeBytes - a.freeBytes)[0] ?? here;
      if (suggestion) setParentFolder(defaultParentOn(suggestion, projectRoot, here));
    }).catch((cause) => setError(plainErrorText(cause, `${BRAND.NAME} couldn't read the drives.`)));
    return () => {
      cancelled = true;
    };
  }, [api, open, projectRoot, renaming]);

  useEffect(() => {
    if (!open || !api) return undefined;
    return api.onProgress((next) => setProgress(next));
  }, [api, open]);

  // Check the destination as soon as it is picked; a newer pick wins.
  const runChecks = useCallback(() => {
    if (!api || !destinationRoot) return;
    const request = ++checkRequest.current;
    setChecking(true);
    setError(null);
    void api.preflight({ projectRoot, destinationRoot }).then((result) => {
      if (request === checkRequest.current) setPreflight(result);
    }).catch((cause) => {
      if (request === checkRequest.current) setError(plainErrorText(cause, `${BRAND.NAME} couldn't check that move.`));
    }).finally(() => {
      if (request === checkRequest.current) setChecking(false);
    });
  }, [api, destinationRoot, projectRoot]);

  useEffect(() => {
    if (stage !== "setup") return undefined;
    setPreflight(null);
    if (!destinationRoot) return undefined;
    const timer = window.setTimeout(runChecks, CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [destinationRoot, runChecks, stage]);

  const chooseFolder = async () => {
    if (!api) return;
    const picked = await api.chooseFolder(parentFolder ?? undefined);
    if (picked) setParentFolder(picked);
  };

  const startMove = async () => {
    // Set before the first await: a double click must not start two moves.
    if (!api || !destinationRoot || moveStarted.current) return;
    moveStarted.current = true;
    setStage("moving");
    setProgress(null);
    setError(null);
    try {
      const result = await api.start({ projectRoot, destinationRoot, moveAgentHistory: moveHistory, copyDependencies });
      setRecord(result.record);
      if (result.ok) {
        // The window reopened the project at its new folder; its tab replaces
        // the old one rather than sitting beside a tab for a folder that moved.
        const oldRoots = new Set(result.record.resume?.sourceSpellings ?? [result.record.sourceRoot]);
        useAppStore.getState().setOpenProjectTabRoots((roots) => {
          const next = roots.filter((root) => !oldRoots.has(root));
          return next.includes(result.record.destinationRoot) ? next : [...next, result.record.destinationRoot];
        });
        setStage("done");
        announceProjectMoveChanged();
      } else if (result.record) {
        setError(result.error);
        setStage("failed");
      } else {
        // Refused before anything started (a check failed meanwhile).
        moveStarted.current = false;
        setError(result.error);
        setStage("setup");
        runChecks();
      }
    } catch (cause) {
      setError(plainErrorText(cause, `${BRAND.NAME} couldn't move the project.`));
      setStage("failed");
    }
  };

  const startAgentCheck = async () => {
    if (!record) return;
    setStartingCheck(true);
    try {
      // The moved copy is on this computer, at its new folder: the check runs there.
      const movedPin = localProjectBindingForRoot(record.destinationRoot, projectName);
      const lanes = await window.ade.lanes.list({ includeStatus: false }, movedPin);
      const primary = lanes.find((lane) => lane.laneType === "primary");
      if (!primary) throw new Error("The moved project's main lane isn't ready yet. Try again in a moment.");
      if (!checkModelId && !checkConfig.presetId) throw new Error("Pick a model for the agent.");
      const target = checkConfig.presetId ? resolveHarnessLaunchTarget(checkConfig.presetId, harnessPresets) : null;
      if (checkConfig.presetId && !target) throw new Error("That custom provider is no longer available. Pick another one.");
      await ensureHarnessPresetOnBrain(checkConfig.presetId ?? null, { targetsAnotherMachine: false });
      // The same launch the issue launchers make; the chat shows the whole prompt.
      const { permissionMode, ...launchArgs } = issueChatLaunchArgs({
        laneId: primary.id,
        config: {
          modelId: checkModelId,
          reasoningEffort: checkConfig.reasoningEffort,
          fastMode: checkConfig.fastMode,
          kickoffPrompt: checkPrompt,
          branchOverride: "",
          nativeControls: checkConfig.nativeControls,
          presetLaunch: target ? { presetId: target.presetId, harness: target.harness, model: target.launchModelId } : null,
        },
        kickoffText: checkPrompt.trim() || agentCheckPrompt(record),
      });
      const session = await window.ade.agentChat.launch({
        ...launchArgs,
        ...(permissionMode != null ? { permissionMode } : {}),
        title: "Check the project move",
      }, movedPin);
      announceWorkChatSessionCreated(record.destinationRoot, session);
      onClose();
      window.location.hash = `#/work?sessionId=${encodeURIComponent(session.id)}&laneId=${encodeURIComponent(primary.id)}`;
    } catch (cause) {
      showToast({ tone: "error", title: "Couldn't start the check", message: personErrorText(cause) });
    } finally {
      setStartingCheck(false);
    }
  };

  if (!api) return null;
  if (preflight) shownPreflight.current = preflight;
  const shown = preflight ?? shownPreflight.current;

  const issues = (preflight?.checks ?? [])
    .filter((check) => check.status !== "ok")
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "blocked" ? -1 : 1));
  const blocked = issues.some((check) => check.status === "blocked");
  // A refused destination (a folder already there, a path too long) is about
  // the field: it shows under it, like a name the rule refuses.
  const destinationIssue = issues.find((check) => check.id === "destination" && check.status === "blocked") ?? null;
  const blockers = issues.filter((check) => check.status === "blocked" && check !== destinationIssue);
  const warnings = issues.filter((check) => check.status === "warning");
  const canCopyDependencies = Boolean(preflight?.canCopyDependencies);
  const copyDependencies = canCopyDependencies && (preflight?.sameDrive || (copyDependenciesChoice ?? true));
  const shownCopyDependencies = Boolean(shown?.canCopyDependencies) && (shown?.sameDrive || (copyDependenciesChoice ?? true));
  const otherHistory = (shown?.agentHistory ?? []).filter((entry) => entry.handling === "move" && entry.count > 0 && !entry.adeOwned);
  const moving = stage === "moving";
  const canMove = stage === "setup" && !checking && Boolean(preflight) && !blocked && Boolean(destinationRoot);
  const problems = record?.problems ?? [];
  const nameProblem = nameCheck.ok ? null : nameCheck.problem;
  // Typing the folder's own name back is no change, not a mistake to flag.
  const showNameProblem = nameProblem !== null && folderName !== currentFolderName;
  const fieldProblem = showNameProblem
    ? nameProblem
    : destinationIssue
      ? (destinationIssue.detail ?? destinationIssue.title).split(destinationRoot ?? "\0").join(destinationRoot ? displayPath(destinationRoot) : "")
      : null;
  const newName = nameCheck.ok ? nameCheck.name : folderName;
  const destinationName = selectedVolume ? (selectedVolume.internal ? "this Mac" : selectedVolume.name) : null;
  const verb = renaming ? "Rename folder" : "Move project";

  const title: Record<Stage, string> = renaming
    ? {
        setup: "Rename folder",
        moving: "Renaming folder",
        done: "Folder renamed",
        failed: "The rename didn't finish",
      }
    : {
        setup: `Move ${projectName}`,
        moving: `Moving ${projectName}`,
        done: `${projectName} moved`,
        failed: "The move didn't finish",
      };

  // Why the primary button can't be pressed yet, for its tooltip.
  const waitReason = stage !== "setup" || canMove ? undefined
    : !destinationRoot ? (fieldProblem ?? "Choose a folder.")
      : checking || (!preflight && !error) ? "Checking the new folder first."
        : fieldProblem ?? blockers[0]?.title ?? error ?? undefined;

  const nameInput = (
    <input
      ref={nameInputRef}
      className={renaming ? "ade-dialog-input ade-pm-name-input" : "ade-pm-dest-input"}
      aria-label="Folder name"
      aria-invalid={fieldProblem ? true : undefined}
      aria-describedby="ade-pm-field-line"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      value={folderName}
      onFocus={(event) => {
        if (!renaming || nameSelected.current) return;
        nameSelected.current = true;
        event.currentTarget.select();
      }}
      onChange={(event) => setFolderName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isImeComposing(event) && canMove) {
          event.preventDefault();
          void startMove();
        }
      }}
    />
  );

  // Under the field: the full new path, or what is wrong with it.
  const fieldLine = (
    <div id="ade-pm-field-line" className="ade-pm-field-line" data-problem={fieldProblem ? "true" : undefined} data-mode={mode} role={fieldProblem ? "alert" : undefined}>
      {fieldProblem ?? (renaming && destinationRoot ? <span className="ade-pm-mono" title={destinationRoot}>{displayPath(destinationRoot)}</span> : null)}
    </div>
  );

  const destinationField = renaming ? nameInput : (
    <div className="ade-pm-dest" data-invalid={fieldProblem ? "true" : undefined}>
      <button type="button" className="ade-pm-dest-parent" data-pick="true" onClick={() => void chooseFolder()} title="Choose another folder">
        <FolderSimple size={13} />
        <span>{targetParent ? `${displayPath(targetParent)}/` : "Choose a folder"}</span>
      </button>
      {nameInput}
    </div>
  );

  // Secondary facts, behind one closed Details: none of them needs a choice.
  const facts: Fact[] = [];
  if (nameCheck.ok) {
    const parked = `${currentFolderName} (${renaming || targetParent === sourceParent ? `renamed to ${nameCheck.name}` : `moved to ${selectedVolume?.internal ? "This Mac" : selectedVolume?.name ?? "new drive"}`})`;
    facts.push({
      id: "old-folder",
      icon: <FolderSimple size={14} />,
      title: <>The old folder stays as <span className="ade-pm-mono-inline">{parked}</span></>,
      detail: renaming || shown?.sameDrive ? "Until you delete it. It takes almost no space." : "Until you delete it.",
    });
  }
  facts.push({
    id: "outside",
    icon: <AppWindow size={14} />,
    title: `Editors outside ${BRAND.NAME} keep the old folder`,
    detail: "Close the ones that have it open, so nothing is written there.",
  });
  if (!renaming && shown?.sameDrive && shown.dependencyBytes > 0) {
    facts.push({ id: "same-drive-dependencies", icon: <Package size={14} />, title: "Dependencies come along", detail: `${formatBytes(shown.dependencyBytes)} of node_modules are cloned on the same drive.` });
  }
  for (const note of shown?.notes ?? []) {
    // The switch above already offers the copy: past its first line, the
    // dependencies note keeps only what the switch doesn't say.
    const { text, paths } = splitNoteDetail(note.id === "dependencies" ? note.detail.split("\n").slice(1).join("\n") : note.detail);
    facts.push({
      id: note.id,
      icon: NOTE_ICON[note.id] ?? <Info size={14} />,
      title: note.title,
      // The file list says it; the check agent offers the edits after.
      detail: note.id === "mentions" ? `Not edited. The check agent offers the changes after the ${renaming ? "rename" : "move"}.` : text,
      paths,
    });
  }
  for (const entry of shown?.agentHistory ?? []) {
    if (entry.handling !== "report") continue;
    facts.push({ id: `history-${entry.provider}`, icon: <ChatsCircle size={14} />, title: `${entry.label} chats stay at the old folder`, detail: entry.detail });
  }

  const ready = Boolean(destinationRoot) && !checking && Boolean(preflight) && !blocked;
  const footerStatus: React.ReactNode = stage === "moving"
    ? <span className="ade-pm-meta">{renaming ? `${projectName} opens again when it's done.` : "Keep the drive connected."}</span>
    : stage !== "setup" || !destinationRoot || error ? null
      : checking || !preflight ? (
        <span className="ade-pm-meta"><CircleNotch size={12} className="animate-spin" /> Checking</span>
      ) : ready ? (
        <span className="ade-pm-meta">
          {formatBytes(preflight.copyBytes)}{renaming ? "" : " to copy"}, {preflight.laneCount === 0 ? "no lanes" : `${preflight.laneCount} lane${preflight.laneCount === 1 ? "" : "s"}`}
        </span>
      ) : null;

  const actions: Record<Stage, DialogAction[]> = {
    setup: [
      { label: "Cancel", variant: "secondary", onClick: onClose },
      { label: verb, variant: "solid", disabled: !canMove, title: waitReason, onClick: () => void startMove() },
    ],
    moving: [],
    failed: [
      { label: "Close", variant: "secondary", onClick: onClose },
      { label: "Try again", variant: "solid", onClick: () => { moveStarted.current = false; setStage("setup"); runChecks(); } },
    ],
    // While the check agent is being set up, Start agent is the one primary action.
    done: checkOpen
      ? [
          { label: "Done", variant: "secondary", disabled: startingCheck, onClick: onClose },
          { label: "Start agent", variant: "solid", busy: startingCheck, onClick: () => void startAgentCheck() },
        ]
      : [{ label: "Done", variant: "solid", autoFocus: true, onClick: onClose }],
  };

  const route = (editable: boolean) => (
    <Route
      from={renaming ? currentFolderName : displayPath(projectRoot)}
      fromMono={!renaming}
      to={destinationRoot ? (renaming ? baseName(destinationRoot) : displayPath(destinationRoot)) : ""}
      editable={editable}
    >
      {destinationField}
      {fieldLine}
    </Route>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !moving) onClose();
      }}
      title={title[stage]}
      tone="accent"
      // The top edge stays put as the body grows (a check result, Details).
      placement="top"
      width={renaming ? 460 : 520}
      dismissible={!moving}
      hideClose
      hideHeader={stage === "done"}
      initialFocusRef={stage === "setup" ? nameInputRef : undefined}
      focusKey={stage}
      footerStart={footerStatus}
      actions={actions[stage]}
      testId="move-project-dialog"
    >
      <div className="ade-pm" data-stage={stage}>
        {stage === "setup" && !renaming ? (
          <div className="ade-modern-choices" role="radiogroup" aria-label="Drive">
              {(volumes ?? []).map((volume) => {
                const percentFree = volume.totalBytes ? (volume.freeBytes / volume.totalBytes) * 100 : 100;
                const selected = selectedVolume?.mountPath === volume.mountPath;
                return (
                  <button
                    key={volume.mountPath}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className="ade-ap-choice"
                    data-active={selected ? "true" : undefined}
                    onClick={() => setParentFolder(defaultParentOn(volume, projectRoot, sourceVolume))}
                  >
                    <span className="ade-modern-choice-body">
                      <span className="ade-modern-choice-title">
                        {volume.internal ? <Laptop size={15} /> : <HardDrive size={15} />}
                        <span className="ade-pm-drive-name">{volume.name}</span>
                        {volume.mountPath === sourceVolume?.mountPath ? <span className="kit-tag">Now</span> : null}
                      </span>
                      <span className="kit-meter" data-level={usageLeftLevel(percentFree)}>
                        <span style={{ width: `${Math.round(100 - percentFree)}%` }} />
                      </span>
                      <span className="ade-modern-choice-hint kit-num">{formatBytes(volume.freeBytes)} free</span>
                    </span>
                  </button>
                );
              })}
              {volumes === null ? <span className="ade-pm-muted"><CircleNotch size={12} className="animate-spin" /> Finding drives</span> : null}
          </div>
        ) : null}

        {stage === "setup" ? (
          <>
            {route(true)}

            <p className="ade-pm-lede">
              {projectName} closes and reopens from {renaming || !destinationName ? "the new folder" : destinationName}. Lanes, chats and settings come along.
            </p>

            {error ? (
              <Banner
                layout="inline"
                model={{
                  id: "project-move-check-error",
                  tone: "error",
                  title: error,
                  actions: [{ label: "Check again", variant: "secondary", onClick: runChecks }],
                }}
              />
            ) : null}
            {blockers.map((check) => (
              <Banner
                key={check.id}
                layout="inline"
                model={{
                  id: `project-move-blocked-${check.id}`,
                  // Agents at work are a wait, not a failure.
                  tone: check.id === "quiet" ? "warning" : "error",
                  report: false,
                  title: check.title,
                  detail: check.detail,
                  // What is in the way, by name (the running chats), under what to do.
                  extra: check.items?.length ? (
                    <ul className="ade-pm-blockers">
                      {check.items.slice(0, 4).map((item) => <li key={item}>{displayPath(item)}</li>)}
                      {check.items.length > 4 ? <li>{check.items.length - 4} more</li> : null}
                    </ul>
                  ) : undefined,
                  actions: [{ label: checking ? "Checking" : "Check again", variant: "secondary", busy: checking, onClick: runChecks }],
                }}
              />
            ))}
            {warnings.length ? (
              <div className="ade-pm-issues">
                {warnings.map((check) => <Issue key={check.id} check={check} />)}
              </div>
            ) : null}

            {(!renaming && shown && shown.dependencyBytes > 0 && !shown.sameDrive) || otherHistory.length ? (
              <div className="ade-pm-options">
                {!renaming && shown && shown.dependencyBytes > 0 && !shown.sameDrive ? (
                  <label className="ade-pm-option">
                    <span>
                      <span className="ade-pm-option-title">Copy dependencies <span className="ade-pm-muted">{formatBytes(shown.dependencyBytes)}</span></span>
                      <span className="ade-pm-muted">
                        {shown.canCopyDependencies
                          ? "Nothing to reinstall after the move."
                          : `Not enough room on ${destinationName ?? "the new drive"}. Reinstall them after the move.`}
                      </span>
                    </span>
                    <SettingsToggle
                      checked={shownCopyDependencies}
                      disabled={!shown.canCopyDependencies}
                      onChange={setCopyDependenciesChoice}
                      label="Copy dependencies"
                    />
                  </label>
                ) : null}

                {otherHistory.length ? (
                  <label className="ade-pm-option">
                    <span>
                      <span className="ade-pm-option-title">Move {listNames(otherHistory.map((entry) => entry.label))} history</span>
                      <span className="ade-pm-muted">Their past sessions for this project open from the new folder.</span>
                    </span>
                    <SettingsToggle checked={moveHistory} onChange={setMoveHistory} label={`Move ${listNames(otherHistory.map((entry) => entry.label))} history`} />
                  </label>
                ) : null}
              </div>
            ) : null}

            {facts.length ? (
              <details className="ade-pm-details">
                <summary>
                  <CaretRight size={11} weight="bold" className="ade-pm-details-caret" />
                  Details
                </summary>
                <ul className="ade-pm-facts">
                  {facts.map((fact) => (
                    <li key={fact.id}>
                      {fact.icon}
                      <div>
                        <div className="ade-pm-fact-title">{fact.title}</div>
                        {fact.detail ? <div className="ade-pm-muted">{fact.detail}</div> : null}
                        {fact.paths?.length ? (
                          <ul className="ade-pm-paths">
                            {fact.paths.map((line) => <li key={line} className="ade-pm-mono" title={line}>{line}</li>)}
                          </ul>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : null}

        {stage === "moving" ? (
          <>
            {route(false)}
            <ol className="ade-pm-steps">
              {PROJECT_MOVE_STEPS.map((step) => {
                const state = stepState(step.id, progress?.step ?? "prepare");
                return (
                  <li key={step.id} data-state={state}>
                    {state === "done" ? <CheckCircle size={14} weight="fill" />
                      : state === "current" ? <CircleNotch size={14} className="animate-spin" />
                        : <span className="ade-pm-step-dot" />}
                    {step.label}
                    {state === "current" && step.id === "copy" && progress?.fraction != null ? (
                      <span className="ade-pm-muted kit-num">{Math.round((progress.fraction ?? 0) * 100)}%</span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            {progress?.step === "copy" && progress.fraction != null ? (
              <span className="kit-meter"><span style={{ width: `${Math.round(progress.fraction * 100)}%` }} /></span>
            ) : null}
          </>
        ) : null}

        {stage === "failed" ? (
          <>
            {route(false)}
            <Banner
              layout="inline"
              model={{
                id: "project-move-failed",
                tone: "error",
                title: error ?? "Something went wrong.",
                // Only the engine's own report proves the original was left alone.
                detail: record && !record.originalParkedAt
                  ? `${projectName} wasn't changed. It's still at ${displayPath(projectRoot)}.`
                  : `Check that ${projectName} opens where it was before you try again.`,
              }}
            />
          </>
        ) : null}

        {stage === "done" && record ? (
          <>
            <div className="ade-pm-hero">
              <CheckCircle size={22} weight="fill" />
              <div>
                <div className="ade-pm-hero-title">
                  {renaming
                    ? `The folder is now ${baseName(record.destinationRoot)}`
                    : `${projectName} is now on ${record.destinationInternal ? "this Mac" : record.destinationVolumeName ?? "the new drive"}`}
                </div>
                <div className="ade-pm-muted ade-pm-mono">{displayPath(record.destinationRoot)}</div>
              </div>
            </div>

            {problems.length ? (
              <div className="ade-pm-issues">
                {problems.map((line) => <Issue key={line} check={{ id: "lanes", status: "warning", title: line }} />)}
              </div>
            ) : null}

            <div className="kit-card">
              <div className="kit-card-body" data-flush="true">
                <div className="ade-pm-row">
                  <Robot size={16} />
                  <div className="ade-pm-row-text">
                    <div className="ade-pm-issue-title">Check it with an agent</div>
                    <div className="ade-pm-muted">Reinstalls, builds, finds old paths. Asks before changing anything.</div>
                  </div>
                  {checkOpen ? (
                    <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" disabled={startingCheck} onClick={() => setCheckOpen(false)}>Cancel</button>
                  ) : (
                    <button
                      type="button"
                      className="kit-btn"
                      data-size="sm"
                      onClick={() => {
                        setCheckPrompt((current) => current || agentCheckPrompt(record));
                        setCheckOpen(true);
                      }}
                    >
                      Set up…
                    </button>
                  )}
                </div>
                {checkOpen ? (
                  <div className="ade-pm-check">
                    <SessionLaunchModelControls
                      config={{ ...checkConfig, modelId: checkModelId }}
                      showSessionType={false}
                      disabled={startingCheck}
                      onChange={(patch) => setCheckConfig((current) => ({ ...current, ...patch }))}
                    />
                    <textarea
                      className="ade-dialog-input ade-pm-check-prompt"
                      aria-label="Prompt for the check agent"
                      value={checkPrompt}
                      disabled={startingCheck}
                      onChange={(event) => setCheckPrompt(event.target.value)}
                    />
                  </div>
                ) : null}
                <div className="kit-rule" />
                {/* The three choices sit under the text, so the path has the row's width. */}
                <div className="ade-pm-row" data-stack="true">
                  <FolderSimple size={16} />
                  <div className="ade-pm-row-text">
                    <div className="ade-pm-issue-title">
                      Old copy <span className="ade-pm-muted kit-num">{formatBytes(record.originalBytes)}</span>
                    </div>
                    {record.cleanup.choice === "pending" ? (
                      <>
                        <div className="ade-pm-muted ade-pm-mono" title={record.originalParkedAt ?? ""}>{displayPath(record.originalParkedAt ?? "")}</div>
                        <div className="ade-pm-muted">No rush. You can also decide later in Settings → Location.</div>
                      </>
                    ) : (
                      <div className="ade-pm-muted">
                        {record.cleanup.choice === "deleted" ? "Deleted"
                          : record.cleanup.choice === "remind" ? `${BRAND.NAME} will ask ${formatReminder(record.cleanup.remindAt)}`
                            : "Kept"}
                      </div>
                    )}
                  </div>
                  {record.cleanup.choice === "deleted" ? null : <OldCopyControls record={record} onChange={setRecord} />}
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** "Claude Code", "Claude Code and Grok", "Cursor, Droid and Grok". */
function listNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
