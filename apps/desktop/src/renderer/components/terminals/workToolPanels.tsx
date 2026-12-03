import { Suspense, createElement, lazy, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { LaneDiffMode } from "../../../shared/types";
import { isTrackedAgentCliToolType } from "../../../shared/types";
import { terminalSessionCanResume } from "../../../shared/cliLaunch";
import type { BrowserTabMentionTarget } from "../../../shared/browserTabMention";
import { useWorkSurfaceMountRef, workSurfaceKey } from "../../lib/workToolOnScreen";
import { useAndroidStatusWatch } from "../../lib/androidStatusWatch";
import { Play } from "@phosphor-icons/react";
import type { ComponentType, ReactNode } from "react";
import type {
  AgentChatContextAttachment,
  AgentChatFileRef,
  AppControlContextItem,
  GitCommitSummary,
  IosElementContextItem,
  LaneSummary,
  OpenProjectBinding,
  TerminalSessionSummary,
} from "../../../shared/types";
import { useAppStore, type WorkSidebarTab } from "../../state/appStore";
import { formatToolTypeLabel } from "../../lib/sessions";
import { workRuntimeScopeKey } from "../../lib/chatMachineRouting";
import type { AppleDriverChat } from "../apple/AppleDevicePane";
import { RemoteOrLaneTool, RemoteWorkAndroid, RemoteWorkSimulator, useDriverChat } from "./remoteWorkToolPanels";
import {
  getAppleMiniPlayerLaneDevice,
  handoffAppleMiniPlayerAsync,
  noteAppleMiniPlayerLaneDevice,
  noteAppleMiniPlayerPoster,
  releaseAppleMiniPlayerHandoverHold,
  retakeAppleMiniPlayer,
} from "../apple/appleMiniPlayerStore";
import {
  clearAndroidMiniPlayerHandoffSuppression,
  handoffAndroidMiniPlayer,
  retakeAndroidMiniPlayer,
} from "../android/androidMiniPlayerStore";
import { cn } from "../ui/cn";
import {
  isReadOnlyWorkTool,
  remoteMachineHostPlatform,
  desktopToolForMachinePlatform,
  type DesktopWorkTool,
  type WorkToolContext,
} from "./workTools";
import { WORK_TOOL_CHROME_CHIP, WorkToolEmptyLine } from "./workToolChrome";
import { WorkToolPickMachineState, WorkToolStartState } from "./workToolStartState";
import { cloudIphoneUpdateLine } from "./WorkToolPanelBar";
import type { DeviceKind } from "../../../shared/types/deviceSources";
import type { RemoteWorkCopyUse } from "../../../shared/chatRemoteWork";
import { chatCloudKind, machineRunsKind, workCopyUseOn } from "./workToolCatalog";
import type { ToolMachine, ToolMachines } from "./useToolMachines";
import { WorkToolReadOnlyView } from "./WorkToolReadOnlyView";
import { isWebCodecsAvailable } from "../device/h264StreamPlayer";
import { macDesktopWebApi } from "../chat/macDesktopWebStream";
import { laneDisplayName } from "../../../shared/laneDisplayName";
import { useCloudComputer } from "../remoteTargets/useCloudComputer";
import { AndroidCloudComputerNotice, cloudComputerWithoutAndroid } from "../android/AndroidCloudComputerNotice";

/** App Control loads when its tool is first opened; the chat pane shares the chunk. */
const ChatAppControlPanel = lazy(() => import("../chat/ChatAppControlPanel")
  .then((module) => ({ default: module.ChatAppControlPanel })));

/**
 * A panel whose code loads on first use. Once loaded it renders at once, so a
 * tool that waited for it up front (`gatedWorkTool`) never suspends while it
 * is on screen; before that it suspends like `lazy`.
 */
function loadOnUse<C extends ComponentType<any>>(load: () => Promise<C>): { Panel: C; preload: () => Promise<C> } {
  let resolved: C | null = null;
  let pending: Promise<C> | null = null;
  const preload = (): Promise<C> => {
    pending ??= load().then(
      (component) => {
        resolved = component;
        return component;
      },
      (error: unknown) => {
        // A chunk that failed to load may load on the next try.
        pending = null;
        throw error;
      },
    );
    return pending;
  };
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  const Panel = ((props: object) => createElement((resolved ?? Lazy) as ComponentType<object>, props)) as unknown as C;
  return { Panel, preload };
}

// Each tool's panel code loads when the tool is first opened (or hovered), not
// with the Work page: together they are well over a megabyte of script
// (the Apple device's 3D model, the diff viewer, the PR view).
const terminalPanel = loadOnUse(() => import("../chat/ChatTerminalDrawer").then((m) => m.ChatTerminalDrawer));
const browserPanel = loadOnUse(() => import("../chat/ChatBuiltInBrowserPanel").then((m) => m.ChatBuiltInBrowserPanel));
const gitPanel = loadOnUse(() => import("../lanes/LaneGitActionsPane").then((m) => m.LaneGitActionsPane));
const filesPanel = loadOnUse(() => import("../files/FilesTab").then((m) => m.FilesTab));
const applePanel = loadOnUse(() => import("../apple/AppleDevicePane").then((m) => m.AppleDevicePane));
const cloudIphonePanel = loadOnUse(() => import("../apple/CloudIphonePanel").then((m) => m.CloudIphonePanel));
const androidPanel = loadOnUse(() => import("../android/AndroidDevicePane").then((m) => m.AndroidDevicePane));
const desktopPanel = loadOnUse(() => import("../chat/ChatMacDesktopPanel").then((m) => m.ChatMacDesktopPanel));
const prPanel = loadOnUse(() => import("../chat/ChatPrPane").then((m) => m.ChatPrPane));
const issuesPanel = loadOnUse(() => import("../issues/IssuesToolPanel").then((m) => m.IssuesToolPanel));
const sideChatPanel = loadOnUse(() => import("../chat/SideChatToolPanel").then((m) => m.SideChatToolPanel));
const ChatTerminalDrawer = terminalPanel.Panel;
const ChatBuiltInBrowserPanel = browserPanel.Panel;
const LaneGitActionsPane = gitPanel.Panel;
const FilesTab = filesPanel.Panel;
const AppleDevicePane = applePanel.Panel;
const CloudIphonePanel = cloudIphonePanel.Panel;
const AndroidDevicePane = androidPanel.Panel;
const ChatMacDesktopPanel = desktopPanel.Panel;
const ChatPrPane = prPanel.Panel;
const IssuesToolPanel = issuesPanel.Panel;
const SideChatToolPanel = sideChatPanel.Panel;

/**
 * One component per Work tool, keyed by tool id.
 *
 * This used to be a 270-line `useMemo` in `WorkSidebar` dispatching through
 * six sequential `if (effectiveTool === "…")` blocks over a hand-maintained
 * 28-entry dependency array — a memo that could never memoize (half its inputs
 * changed on every status event) and a dep list nothing kept honest. A lookup
 * into this map does the same job: React memoizes per component, each panel's
 * guards and empty states live next to the panel they guard, and adding a tool
 * is one entry here plus one in `WORK_TOOL_DEFINITIONS`.
 *
 * Every panel takes the same explicit props object, so the pane hands over one
 * value and the contract is readable in one place.
 */
export type WorkToolPanelProps = {
  laneId: string | null;
  /** The lane's worktree path, for the panels that run inside it. */
  laneRoot: string | null;
  activeLane: LaneSummary | null;
  activeSession: TerminalSessionSummary | null;
  runtimePin: OpenProjectBinding | null;
  /** Chat session the panels attach context to, or null. */
  panelSessionId: string | null;
  /** Session that owns the attached shells; null means there is nothing to attach to. */
  terminalOwnerSessionId: string | null;
  toolContext: WorkToolContext;
  /**
   * Each device kind the chat chose ANOTHER machine for (`ade devices use`):
   * its panel shows that machine's device. A kind with no entry shows this
   * lane's own. Never the machines the chat merely used before.
   */
  deviceMachines: Partial<Record<DeviceKind, ToolMachine>>;
  pinnedMachineOffline: boolean;
  pinnedMachineName: string | null;
  canInsertContext: boolean;
  shouldPersistPanelAttachment: boolean;
  resumingSession: boolean;
  selectedPath: string | null;
  selectedMode: LaneDiffMode | null;
  selectedCommit: GitCommitSummary | null;
  onSelectFile: (path: string, mode: LaneDiffMode) => void;
  onSelectCommit: (commit: GitCommitSummary | null) => void;
  onClearDiffSelection: () => void;
  onAddAttachment: ((attachment: AgentChatFileRef) => void) | undefined;
  onAddBuiltInBrowserContext: ((item: unknown) => void) | undefined;
  onAttachBrowserTab: ((tab: BrowserTabMentionTarget) => void) | undefined;
  onAddAppControlContext: ((item: AppControlContextItem) => void) | undefined;
  onAddIosContext: ((item: IosElementContextItem) => void) | undefined;
  /** Attaches an issue to the chat the pane serves; throws with the reason when it cannot. */
  onAddContextAttachment: ((attachment: AgentChatContextAttachment) => void) | undefined;
  onInsertDraft: ((text: string) => void) | undefined;
  /** Sends the chat's agent a request as the person's message; null with no chat to ask. */
  onAskAgent: ((text: string) => Promise<boolean>) | null;
  /** The machines a device can be picked on, and the pick itself. */
  deviceChoice: {
    machines: readonly ToolMachine[];
    /** Whether the account's machine list was read (`useToolMachines`). */
    read: "pending" | "ok" | "failed";
    /** The chat's machine keeps no choice: a pick only changes what this panel shows. */
    viewOnly: boolean;
    /** The chat's device choice (`ade devices use`); null with no chat to keep one. */
    choose: ((kind: DeviceKind, machine: ToolMachine) => void) | null;
    /** The account's ADE Cloud iPhone as the chat's brain reads it (`useToolMachines`). */
    cloudIphone: ToolMachines["cloudIphone"];
  };
  onResumeEndedSession: () => void;
  onToolChange: (tool: WorkSidebarTab | null) => void;
  onClose: () => void;
  /**
   * The desktop panes only, from a scout's Computer tab. `bot`: the screen is
   * the scout's own (`laneId` is its id), not a lane's; `lane`: a CTO's lane screen.
   * A scout's own screen says scout and offers no Start; either way
   * `onDisplayChange` hears the display come or go. Absent everywhere else.
   */
  desktopOwner?: { kind: "lane" | "bot"; onDisplayChange?: (present: boolean) => void };
};

function useWorkToolMountScope(runtimePin: OpenProjectBinding | null): string {
  const bound = useAppStore((s) => s.projectBinding);
  return workRuntimeScopeKey(runtimePin, bound);
}

/* ── Shared chrome ────────────────────────────────────────────────────────── */

/**
 * The pane's empty state: one line, and at most one thing to press.
 *
 * Every tool used to draw a duotone glyph, a headline, a wrapped paragraph
 * explaining the tool, and — in the terminal's case — a second button and a
 * code hint under that. Five elements stacked in a 280px column, none of them
 * the reason you opened the tool. `WorkToolEmptyLine` is the whole anatomy now.
 */
export function WorkToolEmptyState({
  title,
  actions,
}: {
  title: string;
  actions?: ReactNode;
}) {
  return <WorkToolEmptyLine title={title} action={actions} />;
}

/** Every tool below the terminal and the browser needs a lane to talk about. */
function NoLaneEmptyLine() {
  return <WorkToolEmptyLine title="Select a lane to use this tool" />;
}

/**
 * The native panels share one frame. It has no lane warning: a pane only ever
 * shows its own lane's tool, so there is no other lane's session to warn about.
 */
function NativePanelFrame({
  padded,
  frameRef,
  children,
}: {
  padded?: boolean;
  /** Registers the tool as mounted, for `ade ui show`. */
  frameRef?: (element: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  return (
    <div ref={frameRef} className="flex h-full min-h-0 flex-col">
      <div className={cn("min-h-0 flex-1", padded ? "overflow-auto px-3 py-3" : "overflow-hidden")}>
        {children}
      </div>
    </div>
  );
}

/* ── Panels ───────────────────────────────────────────────────────────────── */

/**
 * The other machine this chat chose for a device kind, and its code there.
 * Null when the chat's device of that kind is on its own machine. With no
 * code there yet, `use` is null: the device starts with the agent's next
 * command there, and the panel says so instead of showing an old machine.
 */
function chosenRemoteTarget(
  props: Pick<WorkToolPanelProps, "deviceMachines" | "activeSession">,
  kind: DeviceKind,
): { machine: ToolMachine; use: RemoteWorkCopyUse | null } | null {
  const machine = props.deviceMachines[kind];
  if (!machine) return null;
  return { machine, use: workCopyUseOn(props.activeSession?.remoteWork, machine.key) };
}

/**
 * The chat runs on a DAEX Cloud computer that can't run the Android emulator:
 * a cloud Mac, or a standard Linux computer (`machineRunsKind`). A full
 * computer, or one whose size isn't read yet, opens the Android pane.
 */
function chatCloudWithoutAndroid(machines: readonly ToolMachine[]): boolean {
  const chat = machines.find((machine) => machine.isChat && machine.adeCloud === true);
  return chat != null && !machineRunsKind("android", chat);
}

/**
 * The Android pane's own notice for the chat's DAEX Cloud computer that can't
 * run the emulator, with its one way forward ("Move to a full computer…" or
 * "Resize…"). Found by the chat's pin, as the Android pane finds it.
 */
function CloudAndroidMoveOffer({ pin, name }: { pin: OpenProjectBinding | null; name: string | null }) {
  const { box, account, refresh } = useCloudComputer(pin);
  const without = cloudComputerWithoutAndroid(box);
  if (!without) return null;
  return <AndroidCloudComputerNotice box={without} account={account} need={{ kind: "full-computer" }} name={name} refresh={refresh} />;
}

/** The machines other than the chat's that can run `kind`, offline ones too, one press each. */
function PickMachine({ kind, deviceChoice, runtimePin }: WorkToolPanelProps & { kind: DeviceKind }) {
  const { choose } = deviceChoice;
  const able = deviceChoice.machines.filter((machine) => !machine.isChat && machineRunsKind(kind, machine));
  const onAdeCloud = chatCloudKind(deviceChoice.machines);
  const note = kind === "ios" && deviceChoice.cloudIphone === "update" ? cloudIphoneUpdateLine(deviceChoice.machines) : null;
  const chat = deviceChoice.machines.find((machine) => machine.isChat) ?? null;
  return (
    <WorkToolPickMachineState
      kind={kind}
      onAdeCloud={onAdeCloud}
      machines={able}
      read={deviceChoice.read}
      viewOnly={deviceChoice.viewOnly}
      onChoose={choose ? (machine) => choose(kind, machine) : null}
      note={note}
      notice={kind === "android" && onAdeCloud === "linux" ? <CloudAndroidMoveOffer pin={runtimePin} name={chat?.name ?? null} /> : null}
    />
  );
}

/**
 * The start screen for a chosen machine with no device of `kind` yet. Keyed by
 * the chat and machine, so "Asked the agent" never follows a pick elsewhere.
 */
function StartOn({ kind, machine, ...props }: WorkToolPanelProps & { kind: DeviceKind; machine: ToolMachine }) {
  return (
    <WorkToolStartState
      key={`${props.panelSessionId ?? "none"}:${machine.key}`}
      kind={kind}
      machine={machine}
      viewOnly={props.deviceChoice.viewOnly}
      onAskAgent={props.onAskAgent}
    />
  );
}

function WorkTerminalTool({
  laneId,
  activeSession,
  terminalOwnerSessionId,
  pinnedMachineOffline,
  pinnedMachineName,
  resumingSession,
  runtimePin,
  onResumeEndedSession,
  onClose,
}: WorkToolPanelProps) {
  const mountScope = useWorkToolMountScope(runtimePin);
  if (!laneId) {
    return <WorkToolEmptyState title="Select a lane to open shells" />;
  }
  if (!terminalOwnerSessionId) {
    // An ENDED session is the common case here — you left a CLI running, it
    // finished, and the pane still has to be useful. One row, two ghost
    // controls: the sentence explaining what "ended" means was doing no work
    // the header above it was not already doing.
    const endedSession = activeSession?.status && activeSession.status !== "running" ? activeSession : null;
    // Resume acts on a tracked agent CLI. A shell or an untracked session has
    // nothing to bring back, so the button could only fail.
    const resumableEnded = Boolean(
      endedSession
      && endedSession.tracked !== false
      && isTrackedAgentCliToolType(endedSession.toolType)
      && terminalSessionCanResume(endedSession),
    );
    if (endedSession) {
      return (
        <div className="flex h-full min-h-0 items-center justify-center px-4">
          <div
            data-testid="terminal-ended-card"
            className="flex w-full max-w-[320px] items-center gap-2 rounded-[10px] px-2 py-1.5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-border)_70%,transparent)]"
          >
            {/* `formatToolTypeLabel` already ends in "session" for the CLI
                tools ("OpenCode CLI session"), so no second "session" here. */}
            <span className="min-w-0 flex-1 truncate font-sans text-[13px] text-fg/80">
              {formatToolTypeLabel(endedSession.toolType)} ended
            </span>
            {resumableEnded && (
              <button
                type="button"
                onClick={onResumeEndedSession}
                disabled={resumingSession}
                className={WORK_TOOL_CHROME_CHIP}
              >
                <Play size={12} weight="fill" />
                <span>{resumingSession ? "Resuming…" : "Resume"}</span>
              </button>
            )}
            {/* `onClose`, not the pane's `closePane`: this branch only renders
                for the terminal tool, where there is no browser view to park. */}
            <button type="button" onClick={onClose} className={WORK_TOOL_CHROME_CHIP}>
              Close
            </button>
          </div>
        </div>
      );
    }
    return <WorkToolEmptyState title="Start a shell in this lane" />;
  }
  if (pinnedMachineOffline) {
    return <WorkToolEmptyState title={`${pinnedMachineName} is offline`} />;
  }
  return (
    <ChatTerminalDrawer
      // Remount when the session's *effective* machine changes, not when the
      // pin flips from null (bound) to an explicit pin for the same machine.
      key={`work-terminal:${mountScope}:${terminalOwnerSessionId}`}
      open
      onToggle={onClose}
      laneId={laneId}
      chatSessionId={terminalOwnerSessionId}
      runtimePin={runtimePin}
      runtimeScopeKey={mountScope}
      remoteWork={activeSession?.remoteWork ?? null}
    />
  );
}

function WorkBrowserTool(props: WorkToolPanelProps) {
  const {
    laneId,
    toolContext,
    runtimePin,
    panelSessionId,
    canInsertContext,
    shouldPersistPanelAttachment,
    onAddAttachment,
    onAddBuiltInBrowserContext,
    onAttachBrowserTab,
    onInsertDraft,
  } = props;
  const mountScope = useWorkToolMountScope(runtimePin);
  // `ade ui show browser` answers "shown" only once this is on screen.
  const mountRef = useWorkSurfaceMountRef<HTMLDivElement>(workSurfaceKey("browser", mountScope, laneId ?? null));
  // A surface that cannot drive the tool shows what the desktop is doing with
  // it instead. Checked before the native panel so it never mounts a stubbed
  // namespace it would only fail against.
  if (isReadOnlyWorkTool("browser", toolContext)) {
    return (
      <div ref={mountRef} className="contents">
        <WorkToolReadOnlyView tool="browser" laneId={laneId} runtimePin={runtimePin} />
      </div>
    );
  }
  return (
    <NativePanelFrame frameRef={mountRef}>
      <ChatBuiltInBrowserPanel
        key={`work-browser:${mountScope}`}
        sessionId={panelSessionId}
        groupLaneId={laneId}
        runtimePin={runtimePin}
        onAddAttachment={shouldPersistPanelAttachment ? onAddAttachment : undefined}
        onAddContext={canInsertContext ? onAddBuiltInBrowserContext : undefined}
        // A chat on another machine reaches this desktop's tabs through the
        // desktop its last message came from (`remoteBrowserForwarder`), and
        // the attached block tells its agent where the tab is.
        onAttachTab={canInsertContext ? onAttachBrowserTab : undefined}
        onInsertDraft={canInsertContext ? onInsertDraft : undefined}
      />
    </NativePanelFrame>
  );
}

function WorkGitTool({
  laneId,
  runtimePin,
  pinnedMachineOffline,
  pinnedMachineName,
  selectedPath,
  selectedMode,
  selectedCommit,
  onSelectFile,
  onSelectCommit,
  onClearDiffSelection,
}: WorkToolPanelProps) {
  const mountScope = useWorkToolMountScope(runtimePin);
  if (!laneId) return <NoLaneEmptyLine />;
  if (pinnedMachineOffline) {
    return <WorkToolEmptyState title={`${pinnedMachineName} is offline`} />;
  }
  // The pane shows the selected file or commit's diff itself, in place of the
  // file list, so it gets the full height. Wrapping it in an auto-height box
  // and mounting a second diff below squeezed the pane's own sections to
  // nothing and loaded every diff twice.
  return (
    <div className="flex h-full min-h-0 flex-col">
      <LaneGitActionsPane
        key={`work-git:${mountScope}:${laneId}`}
        laneId={laneId}
        runtimePin={runtimePin}
        onSelectFile={onSelectFile}
        onSelectCommit={onSelectCommit}
        onClearDiffSelection={onClearDiffSelection}
        selectedPath={selectedPath}
        selectedMode={selectedMode}
        selectedCommit={selectedCommit}
        selectedCommitSha={selectedCommit?.sha ?? null}
      />
    </div>
  );
}

function WorkFilesTool({ laneId, runtimePin }: WorkToolPanelProps) {
  const mountScope = useWorkToolMountScope(runtimePin);
  if (!laneId) return <NoLaneEmptyLine />;
  return (
    <FilesTab
      key={`work-files:${mountScope}`}
      preferredLaneId={laneId}
      pin={runtimePin}
      embedded
    />
  );
}

/**
 * A canvas that has never been handed a frame is 300×150 — the HTML default —
 * and `H264StreamView` only sizes it on the first decode. Drawn with
 * `alpha: false`, that placeholder reads as solid black.
 *
 * It matters because the poster below is painted full-bleed over the floating
 * player: photographing an unsized canvas would hand the handover a black
 * rectangle and stretch it across the picture, which is precisely the failure
 * the poster exists to prevent. Closing the pane before the first frame ever
 * arrives is an ordinary thing to do, so this is an ordinary case, not an edge.
 *
 * Sized-but-different is the test rather than "non-zero": no Apple device
 * decodes at exactly 300×150, so an untouched canvas is unambiguous.
 */
function hasDecodedFrame(canvas: HTMLCanvasElement): boolean {
  if (canvas.width <= 0 || canvas.height <= 0) return false;
  return canvas.width !== 300 || canvas.height !== 150;
}

/**
 * The iOS tool: this lane's simulator, or the one this chat drives on another
 * machine through its work copy (`ade apple … --machine`), that machine picked
 * in the row above the tool. There is no start control for the other
 * machine's simulator: the agent starts it, and the tool only shows it.
 */
function WorkIosTool(props: WorkToolPanelProps) {
  const { toolContext } = props;
  const driverChat = useDriverChat(props);
  // The ADE Cloud iPhone (`ios@cloud`): the account's phone, driven through the chat's brain.
  if (props.deviceMachines.ios?.isCloudIphone) return <CloudIphonePanel pin={props.runtimePin} sessionId={props.panelSessionId ?? null} laneId={props.laneId ?? null} />;
  const target = chosenRemoteTarget(props, "ios");
  if (target && !target.use) return <StartOn {...props} kind="ios" machine={target.machine} />;
  if (!target && !toolContext.supportsIosSimulator) {
    return <PickMachine kind="ios" {...props} />;
  }
  return (
    <RemoteOrLaneTool
      use={target?.use ?? null}
      testId="ios-target-switcher"
      renderLane={() => <WorkIosDevice {...props} driverChat={driverChat} />}
      renderRemote={(use, remotePin) => (
        <RemoteWorkSimulator
          key={`${remotePin.key}:${use.workCopyLaneId}`}
          use={use}
          remotePin={remotePin}
          renderNone={target ? () => <StartOn {...props} kind="ios" machine={target.machine} /> : undefined}
          renderDevice={() => (
            <WorkIosDevice
              {...props}
              laneId={use.workCopyLaneId}
              laneRoot={null}
              runtimePin={remotePin}
              driverChat={driverChat}
            />
          )}
        />
      )}
    />
  );
}

function WorkIosDevice({
  laneId,
  laneRoot,
  panelSessionId,
  runtimePin,
  canInsertContext,
  onAddIosContext,
  onInsertDraft,
  driverChat,
}: WorkToolPanelProps & { driverChat: AppleDriverChat | null }) {
  const mountScope = useWorkToolMountScope(runtimePin);
  /**
   * The device follows the pane out of the door.
   *
   * Closing the tools pane, or switching to another tool, must not leave a
   * running simulator with nothing on screen at all — no picture, no control,
   * no hint that a device is still up. Unmounting this panel floats it over
   * the chat instead, unless the user has closed the player for that
   * device. Mounting takes it back: two live views of one device is the
   * handoff failing, not succeeding.
   */
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  const sessionRef = useRef(panelSessionId);
  sessionRef.current = panelSessionId;
  /**
   * The pane's own DOM, kept through the unmount.
   *
   * A callback ref that never takes the `null` React hands it on detach, so the
   * layout cleanup below can still reach the decoder's canvas. The subtree is
   * already out of the document by the time the next tool renders; holding it
   * costs one detached node until this panel mounts again, and it is the only
   * way to photograph the last frame — a canvas keeps its pixels after it is
   * removed, but a ref React has already cleared points at nothing.
   */
  const paneNodeRef = useRef<HTMLDivElement | null>(null);
  const holdPaneNode = useCallback((node: HTMLDivElement | null) => {
    if (node) paneNodeRef.current = node;
  }, []);

  /*
   * Keep the handover's cache warm while the tool is open.
   *
   * One read on mount and one per device-state event — no poll. The handover
   * itself is synchronous and must stay that way, so the name and family it
   * needs have to be here BEFORE the pane goes, not fetched after it.
   */
  useEffect(() => {
    if (!laneId) return undefined;
    let cancelled = false;
    const api = window.ade?.iosSimulator;
    const read = () => {
      if (!api?.deviceList) return;
      void api.deviceList({ laneId, installed: true }, pinRef.current)
        .then((listed) => {
          if (cancelled) return;
          const lane = listed?.lane ?? null;
          noteAppleMiniPlayerLaneDevice({ laneId, runtimePin: pinRef.current }, lane
            ? { udid: lane.udid, name: lane.name, runtime: lane.runtime, family: lane.family }
            : null);
        })
        .catch(() => {});
    };
    read();
    const unsubscribe = api?.onEvent?.((event) => {
      if (event.type !== "apple.device.state") return;
      if (event.laneId && event.laneId !== laneId) return;
      read();
    }, pinRef.current);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [laneId]);

  /*
   * The handover, in a LAYOUT effect.
   *
   * Three things have to happen in this order for the floating player to appear
   * without a gap, and only the mutation phase can give it to us:
   *
   *  1. photograph the last frame — the pane's canvas is still in the tree here
   *     and gone by the passive phase;
   *  2. take a lease on the stream, BEFORE the pane's own stream hook gives its
   *     one back (that release is a passive cleanup, so it comes after this);
   *  3. open the player, so its mount is flushed in this same commit rather
   *     than a round trip later.
   *
   * Doing all three in a passive cleanup behind a `deviceList` await leaves a
   * visible moment with no picture anywhere.
   */
  /*
   * The other half of the retake: give the hold back now that the pane holds a
   * lease of its own.
   *
   * A passive effect in the PARENT, which React runs after every effect in the
   * subtree below it — so the pane's stream hook has already acquired by the
   * time this fires, and the count goes 2 → 1 rather than through zero. The
   * hold expires by itself if this never runs; that is the safety net, not the
   * mechanism.
   */
  useEffect(() => {
    if (!laneId) return;
    releaseAppleMiniPlayerHandoverHold();
  });

  // `ade apple show` answers "shown" only once this is on screen.
  const mountRef = useWorkSurfaceMountRef<HTMLDivElement>(laneId ? workSurfaceKey("ios", mountScope, laneId) : null);

  useLayoutEffect(() => {
    if (!laneId) return undefined;
    retakeAppleMiniPlayer();
    return () => {
      const canvas = paneNodeRef.current?.querySelector("canvas");
      const udid = getAppleMiniPlayerLaneDevice({ laneId, runtimePin: pinRef.current })?.udid ?? null;
      if (canvas && udid && hasDecodedFrame(canvas)) {
        try {
          // JPEG, not PNG: this is a photograph of a screen that is about to be
          // replaced by the real thing, and a 300 KB PNG of it would cost more
          // to hand around than the frame it is standing in for.
          noteAppleMiniPlayerPoster(udid, canvas.toDataURL("image/jpeg", 0.7));
        } catch {
          // A tainted canvas is a poster we do without.
        }
      }
      void handoffAppleMiniPlayerAsync({
        laneId,
        chatSessionId: sessionRef.current,
        runtimePin: pinRef.current,
      });
    };
  }, [laneId]);
  if (!laneId) return <NoLaneEmptyLine />;
  // Deliberately NOT `padded`. The Apple pane fills its host: the tools pane's
  // 12px gutter and scroll container turned the device back into the drawer
  // this rebuild replaced.
  return (
    <NativePanelFrame frameRef={mountRef}>
      {/* `contents`, so this ref holder generates no box at all and the pane
          stays the flex child it was — the node exists only to be queried for
          the decoder canvas during the unmount above. */}
      <div ref={holdPaneNode} className="contents">
        <AppleDevicePane
          key={`work-ios:${mountScope}`}
          sessionId={panelSessionId}
          laneId={laneId}
          runtimePin={runtimePin}
          projectRoot={laneRoot}
          ignoreChatOwnership
          driverChat={driverChat}
          onAddContext={canInsertContext ? onAddIosContext : undefined}
          onInsertDraft={canInsertContext ? onInsertDraft : undefined}
        />
      </div>
    </NativePanelFrame>
  );
}

/**
 * The Android tool: this lane's emulator, or the one this chat drives on
 * another machine through its work copy (`ade android … --machine`), that
 * machine picked in the row above the tool. The same shape as the iOS tool:
 * there is no start control for the other machine's emulator, because the
 * agent starts it and the tool only shows it.
 *
 * Closing the tools pane or switching tools on a live emulator floats it over
 * the chat (`androidMiniPlayerStore.ts`); closing the tab does not. The
 * emulator keeps running either way.
 */
function WorkAndroidTool(props: WorkToolPanelProps) {
  const { laneId, runtimePin, toolContext } = props;
  const mountScope = useWorkToolMountScope(runtimePin);
  // Registered for the pane's own lane whichever target is chosen, so
  // `ade android show` for this chat finds the tool on screen.
  const mountRef = useWorkSurfaceMountRef<HTMLDivElement>(laneId ? workSurfaceKey("android", mountScope, laneId) : null);
  // While the tool is open, ADE Web re-reads the emulator state for its events.
  useAndroidStatusWatch();
  const target = chosenRemoteTarget(props, "android");
  if (target && !target.use) return <StartOn {...props} kind="android" machine={target.machine} />;
  // A cloud Mac or a standard cloud computer runs no Android emulator: the
  // pane says why, offers the move to a full computer and the person's own
  // machines. A full computer runs it here.
  if (!target && (toolContext.supportsAndroidEmulator === false || chatCloudWithoutAndroid(props.deviceChoice.machines))) {
    return <PickMachine kind="android" {...props} />;
  }
  // Not padded, for the Apple pane's reason: the device fills its host.
  return (
    <NativePanelFrame frameRef={mountRef}>
      <RemoteOrLaneTool
        use={target?.use ?? null}
        testId="android-target-switcher"
        renderLane={() => (laneId
          ? <WorkAndroidDevice {...props} laneName={props.activeLane ? laneDisplayName(props.activeLane) : null} />
          : <NoLaneEmptyLine />)}
        renderRemote={(use, remotePin) => (
          <RemoteWorkAndroid
            key={`${remotePin.key}:${use.workCopyLaneId}`}
            use={use}
            remotePin={remotePin}
            renderNone={target ? () => <StartOn {...props} kind="android" machine={target.machine} /> : undefined}
            renderDevice={() => (
              <WorkAndroidDevice
                {...props}
                laneId={use.workCopyLaneId}
                runtimePin={remotePin}
                laneName={null}
                pinnedMachineName={use.machineName}
                noPicker={`No Android emulator on ${use.machineName} for this chat right now`}
              />
            )}
          />
        )}
      />
    </NativePanelFrame>
  );
}

function WorkAndroidDevice({
  laneId,
  laneName,
  runtimePin,
  pinnedMachineName,
  noPicker,
  panelSessionId,
  canInsertContext,
  onAddIosContext,
  onInsertDraft,
}: WorkToolPanelProps & { laneName: string | null; noPicker?: string | null }) {
  const mountScope = useWorkToolMountScope(runtimePin);
  const sessionRef = useRef(panelSessionId);
  sessionRef.current = panelSessionId;
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  /*
   * The pane is showing the emulator again, so a floating copy of this lane's
   * goes back in;
   * when the pane closes (or the tools pane switches tool) on a live
   * emulator, it floats over the chat. Not for another machine's work copy:
   * the player shows only over this chat's own lane. A tab close says first
   * that it is not a minimize (`closeWorkToolForReal`).
   */
  const floats = !pinnedMachineName;
  useLayoutEffect(() => {
    if (!laneId) return undefined;
    // A close mark from a tab that was not on screen is old now.
    clearAndroidMiniPlayerHandoffSuppression({ laneId, runtimePin: pinRef.current });
    if (!floats) return undefined;
    retakeAndroidMiniPlayer({ laneId, runtimePin: pinRef.current });
    return () => {
      handoffAndroidMiniPlayer({ laneId, chatSessionId: sessionRef.current, runtimePin: pinRef.current });
    };
  }, [floats, laneId]);
  if (!laneId) return <NoLaneEmptyLine />;
  return (
    <AndroidDevicePane
      key={`work-android:${mountScope}:${laneId}`}
      laneId={laneId}
      laneName={laneName}
      runtimePin={runtimePin}
      machineName={runtimePin ? pinnedMachineName : null}
      noPicker={noPicker ?? null}
      sessionId={panelSessionId}
      // Parity with Apple's Inspect: the element goes in as a context chip (crop, source file:line).
      onAddContext={canInsertContext ? onAddIosContext : undefined}
      onInsertDraft={canInsertContext ? onInsertDraft : undefined}
    />
  );
}

function WorkAppControlTool(props: WorkToolPanelProps) {
  const {
    laneId,
    laneRoot,
    activeLane,
    activeSession,
    toolContext,
    panelSessionId,
    runtimePin,
    canInsertContext,
    shouldPersistPanelAttachment,
    onAddAttachment,
    onAddAppControlContext,
    onInsertDraft,
  } = props;
  const mountScope = useWorkToolMountScope(runtimePin);
  // `ade app-control show` answers "shown" only once this is on screen, and
  // the floating App Control player stays hidden while it is.
  const mountRef = useWorkSurfaceMountRef<HTMLDivElement>(laneId ? workSurfaceKey("app-control", mountScope, laneId) : null);
  const target = chosenRemoteTarget({ deviceMachines: props.deviceMachines, activeSession }, "app");
  const panel =(key: string, args: { laneId: string; pin: OpenProjectBinding | null; projectRoot: string | null }) => (
    <NativePanelFrame padded>
      <Suspense fallback={null}>
        <div ref={mountRef} className="h-full min-h-0">
          <ChatAppControlPanel
            // One session per lane: another lane is another session, read afresh.
            key={key}
            sessionId={panelSessionId}
            laneId={args.laneId}
            laneName={activeLane ? laneDisplayName(activeLane) : null}
            runtimePin={args.pin}
            projectRoot={args.projectRoot}
            controlDisabledReason={null}
            onAddAttachment={shouldPersistPanelAttachment ? onAddAttachment : undefined}
            onAddContext={canInsertContext ? onAddAppControlContext : undefined}
            onInsertDraft={canInsertContext ? onInsertDraft : undefined}
          />
        </div>
      </Suspense>
    </NativePanelFrame>
  );
  const renderLane = () => {
    // Before the lane gate, and before the panel: a read-only surface has
    // something to say whether or not a lane is selected, and must not mount a
    // stubbed namespace.
    if (isReadOnlyWorkTool("app-control", toolContext)) {
      return (
        <div ref={mountRef} className="contents">
          <WorkToolReadOnlyView tool="app-control" laneId={laneId} runtimePin={runtimePin} />
        </div>
      );
    }
    if (!laneId) return <NoLaneEmptyLine />;
    return panel(`work-appcontrol:${mountScope}:${laneId}`, { laneId, pin: runtimePin, projectRoot: laneRoot });
  };
  if (target && !target.use) return <StartOn {...props} kind="app" machine={target.machine} />;
  return (
    <RemoteOrLaneTool
      use={target?.use ?? null}
      testId="app-control-target-switcher"
      renderLane={renderLane}
      // The work copy's folder is on that machine; its service resolves it
      // from the lane. A read-only surface reads it there, as for the lane.
      renderRemote={(use, pin) => (isReadOnlyWorkTool("app-control", toolContext)
        ? (
          <div ref={mountRef} className="contents">
            <WorkToolReadOnlyView tool="app-control" laneId={use.workCopyLaneId} runtimePin={pin} />
          </div>
        )
        : panel(
          `work-appcontrol:${pin.key}:${use.workCopyLaneId}`,
          { laneId: use.workCopyLaneId, pin, projectRoot: null },
        ))}
    />
  );
}

/**
 * Whether the hosted web client can show the full lane-screen pane.
 *
 * The host has to serve the live stream, takeover and the window and capture
 * commands (`supportsFullPane`), and this browser has to decode H.264. A host
 * from before those commands, or a browser without WebCodecs, keeps the
 * watch-only pane, which still starts, stops, watches and takes control.
 * A synchronous read of the connection's hello; the pin picks the machine.
 */
function webClientHasFullDesktopPane(runtimePin: WorkToolPanelProps["runtimePin"]): boolean {
  if (!isWebCodecsAvailable()) return false;
  return macDesktopWebApi()?.supportsFullPane?.(runtimePin ?? undefined) === true;
}

/**
 * The lane's private screen: Mac Desktop (Linux Desktop on a Linux host) or
 * Windows Desktop, one pane for both.
 *
 * On the hosted web client this is the same full panel when the host serves
 * it (`webClientHasFullDesktopPane`): the picture over the sync push stream,
 * takeover and real input through the web lease, and the window and capture
 * controls through their sync commands. An older host gets the watch-only
 * pane. Everywhere else — including a Windows or Linux desktop watching a
 * Mac-hosted lane — this is the full panel: the display lives on the runtime
 * host, so the viewer's own platform never enters into it.
 *
 * A chat that drives another machine's screen through its work copy there
 * (`ade screen … --machine`) shows that screen here too, on the tool named
 * for that machine: a Windows PC shows a Mac's screen in Mac Desktop.
 */
function WorkDesktopTool({ tool, ...props }: WorkToolPanelProps & { tool: DesktopWorkTool }) {
  const { laneId, activeLane, activeSession, toolContext, panelSessionId, runtimePin } = props;
  const mountScope = useWorkToolMountScope(runtimePin);
  // `ade screen show` answers "shown" only once this is on screen.
  const mountRef = useWorkSurfaceMountRef<HTMLDivElement>(laneId ? workSurfaceKey(tool, mountScope, laneId) : null);
  // The screen of the machine this chat chose, on the tool named for it.
  const chosenScreen = chosenRemoteTarget({ deviceMachines: props.deviceMachines, activeSession }, "screen");
  const target = chosenScreen && desktopToolForMachinePlatform(chosenScreen.machine.platform) === tool ? chosenScreen : null;
  const renderLane = () => {
    if (isReadOnlyWorkTool(tool, toolContext) && !webClientHasFullDesktopPane(runtimePin)) {
      return (
        <div ref={mountRef} className="contents">
          <WorkToolReadOnlyView tool={tool} laneId={laneId} runtimePin={runtimePin} />
        </div>
      );
    }
    if (!laneId) return <NoLaneEmptyLine />;
    // The Windows tool reuses the Mac Desktop pane: it reads the lane's seat
    // from the runtime and renders the Windows cards when
    // `status.windowsDesktop` is present.
    return (
      <NativePanelFrame padded frameRef={mountRef}>
        <ChatMacDesktopPanel
          key={`work-${tool}:${mountScope}`}
          desktopTool={tool}
          laneId={laneId}
          laneName={activeLane ? laneDisplayName(activeLane) : null}
          sessionId={panelSessionId}
          runtimePin={runtimePin}
          hostPlatform={toolContext.hostPlatform ?? null}
          owner={props.desktopOwner?.kind}
          onDisplayChange={props.desktopOwner?.onDisplayChange}
        />
      </NativePanelFrame>
    );
  };
  if (target && !target.use) return <StartOn {...props} kind="screen" machine={target.machine} />;
  return (
    <RemoteOrLaneTool
      use={target?.use ?? null}
      testId={`${tool}-target-switcher`}
      renderLane={renderLane}
      renderRemote={(use, pin) => (isReadOnlyWorkTool(tool, toolContext) && !webClientHasFullDesktopPane(pin)
        ? (
          <div ref={mountRef} className="contents">
            <WorkToolReadOnlyView tool={tool} laneId={use.workCopyLaneId} runtimePin={pin} />
          </div>
        )
        : (
          <NativePanelFrame padded frameRef={mountRef}>
            <ChatMacDesktopPanel
              key={`work-${tool}:${pin.key}:${use.workCopyLaneId}`}
              desktopTool={tool}
              laneId={use.workCopyLaneId}
              laneName={activeLane ? laneDisplayName(activeLane) : null}
              sessionId={panelSessionId}
              runtimePin={pin}
              hostPlatform={remoteMachineHostPlatform(use.machinePlatform)}
            />
          </NativePanelFrame>
        ))}
    />
  );
}

function WorkMacDesktopTool(props: WorkToolPanelProps) {
  return <WorkDesktopTool {...props} tool="mac-desktop" />;
}

function WorkWindowsDesktopTool(props: WorkToolPanelProps) {
  return <WorkDesktopTool {...props} tool="windows-desktop" />;
}

function WorkPrTool({
  laneId,
  activeLane,
  activeSession,
  runtimePin,
  panelSessionId,
}: WorkToolPanelProps) {
  if (!laneId) return <NoLaneEmptyLine />;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <ChatPrPane
        laneId={laneId}
        branchName={activeLane?.branchRef ?? null}
        sessionTitle={activeSession?.title ?? null}
        sessionId={panelSessionId}
        runtimePin={runtimePin}
        variant="tools"
      />
    </div>
  );
}

/**
 * Issues opened from this lane's chats. Needs no lane: an issue read from a
 * projectless chat still has somewhere to open. "Attach to chat" appears only
 * when the pane serves a chat or draft it can attach to.
 */
function WorkIssuesTool({ laneId, canInsertContext, onAddContextAttachment }: WorkToolPanelProps) {
  return (
    <IssuesToolPanel
      laneId={laneId}
      onAttachToChat={canInsertContext ? onAddContextAttachment : undefined}
    />
  );
}

/**
 * The read-only side chat of the chat the pane serves (`/side`). It runs on
 * that chat's machine, so it takes the chat's pin.
 */
function WorkSideChatTool({ laneId, activeSession, panelSessionId, runtimePin }: WorkToolPanelProps) {
  return (
    <SideChatToolPanel
      mainSessionId={panelSessionId}
      rowSideChatSessionId={activeSession?.id === panelSessionId ? activeSession?.sideChatSessionId ?? null : null}
      laneId={laneId}
      runtimePin={runtimePin}
    />
  );
}

/**
 * A tool that mounts only once its panel code is in, so nothing inside it
 * (the device hand-over effects, the on-screen marks) starts and then hides
 * for a chunk load. Until then the pane's body stays empty, as it is between
 * two tools.
 */
function gatedWorkTool(
  Tool: ComponentType<WorkToolPanelProps>,
  panel: { preload: () => Promise<unknown> } | null,
): { Component: ComponentType<WorkToolPanelProps>; preload: () => Promise<unknown> } {
  if (!panel) return { Component: Tool, preload: () => Promise.resolve() };
  const gate = loadOnUse(() => panel.preload().then(() => Tool));
  const Gated = gate.Panel;
  function GatedWorkTool(props: WorkToolPanelProps) {
    return (
      <Suspense fallback={<div className="h-full min-h-0" aria-busy="true" />}>
        <Gated {...props} />
      </Suspense>
    );
  }
  return { Component: GatedWorkTool, preload: gate.preload };
}

const appControlPanel = { preload: () => import("../chat/ChatAppControlPanel") };

const GATED_WORK_TOOLS: Record<WorkSidebarTab, ReturnType<typeof gatedWorkTool>> = {
  terminal: gatedWorkTool(WorkTerminalTool, terminalPanel),
  browser: gatedWorkTool(WorkBrowserTool, browserPanel),
  git: gatedWorkTool(WorkGitTool, gitPanel),
  files: gatedWorkTool(WorkFilesTool, filesPanel),
  // Both iPhone panes: the tool shows either, by the chat's choice, and never waits on a chunk while open.
  ios: gatedWorkTool(WorkIosTool, { preload: () => Promise.all([applePanel.preload(), cloudIphonePanel.preload()]) }),
  android: gatedWorkTool(WorkAndroidTool, androidPanel),
  // App Control keeps its own boundary (its tool body has states that show before the panel).
  "app-control": { Component: WorkAppControlTool, preload: appControlPanel.preload },
  "mac-desktop": gatedWorkTool(WorkMacDesktopTool, desktopPanel),
  "windows-desktop": gatedWorkTool(WorkWindowsDesktopTool, desktopPanel),
  pr: gatedWorkTool(WorkPrTool, prPanel),
  issues: gatedWorkTool(WorkIssuesTool, issuesPanel),
  "side-chat": gatedWorkTool(WorkSideChatTool, sideChatPanel),
};

export const WORK_TOOL_COMPONENTS = Object.fromEntries(
  Object.entries(GATED_WORK_TOOLS).map(([tool, gated]) => [tool, gated.Component]),
) as Record<WorkSidebarTab, ComponentType<WorkToolPanelProps>>;

/** Starts loading a tool's panel code (a pointer over its tab or card), so its first open does not wait. */
export function preloadWorkToolPanel(tool: string | null | undefined): void {
  if (!tool || !Object.prototype.hasOwnProperty.call(GATED_WORK_TOOLS, tool)) return;
  void GATED_WORK_TOOLS[tool as WorkSidebarTab].preload().catch(() => {});
}
