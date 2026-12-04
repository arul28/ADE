import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { AppearanceRoot } from "../components/app/AppearanceRoot";
import { DialogHost } from "../components/ui/dialog/confirm";
import { ToastStack } from "../components/app/toast/ToastStack";
import { WorkStartSurface } from "../components/terminals/WorkStartSurface";
import type { OpenProjectBinding, ProjectInfo } from "../../shared/types";
import { QUICK_PROMPT_COPY, type QuickPromptBox, type QuickPromptOpenInMain, type QuickPromptShow } from "../../shared/quickPrompt";
import { QUICK_PROMPT_ROUTE_HASH } from "../../shared/quickPromptRoute";
import { laneDisplayName } from "../../shared/laneDisplayName";
import {
  ADE_NAVIGATE_TARGET_EVENT,
  ADE_OPEN_DEEPLINK_EVENT,
  type NavigateTargetDetail,
  type OpenDeeplinkDetail,
} from "../lib/openExternal";
import { reloadSavedUserPreferences, rootAppStoreApi, useAppStore } from "../state/appStore";
import { useCrossMachineLaneSync } from "../state/crossMachineLanes";
import { useAccountSettingsSync } from "../lib/useAccountSettingsSync";
import { rereadSavedInvitePill } from "../lib/invitePill";
import { isDraftLaunchJobTerminal } from "../lib/draftLaunchJobs";
import { displayZoomToLevel, getStoredZoomLevel, zoomFactorForDisplay } from "../lib/zoom";
import { COMPOSER_TEXT_SELECTOR } from "../components/chat/launch/chatLaunchDock";
import { isParallelLaunchRunning, subscribeParallelLaunchRunning } from "../components/chat/launch/parallelLaunchLock";
import { cancelChatLaunch, retryChatLaunch } from "../components/chat/launch/chatLaunchActions";
import { dismissToast, showToast, updateToast } from "../components/app/toast/toastStore";
import { isChatLaunchPending, isChatLaunchSucceeded } from "../../shared/chatLaunch";
import {
  chatLaunchStore,
  getChatLaunchEntry,
  getChatLaunchOriginClientId,
  useChatLaunchSnapshot,
  useChatLaunchStatusLine,
} from "../state/chatLaunchStore";
import { useChatLaunchSync } from "../state/useChatLaunchSync";
import type { AgentChatPaneComposerHandle, QuickPromptDraftHost, QuickPromptDraftLaunch, QuickPromptDraftMove, QuickPromptParallelLaunch } from "../components/chat/AgentChatPane";
import type { WorkPtyLaunchResult } from "../components/terminals/cliLaunch";
import { QuickPromptBar } from "./QuickPromptBar";

/** The route the pop-up lives on; anything else is opened in a project window. */
const POPUP_PATH = QUICK_PROMPT_ROUTE_HASH.slice(1);
/** How long "Started" stays before the pop-up hides on its own. */
const STARTED_HIDE_MS = 4_000;
/** The Work new-chat box (`AgentChatPane`'s empty draft). */
const COMPOSER_SELECTOR = "[data-chat-composer-wrapper]";
/** Its editable text: on screen once the box takes typing. */
const COMPOSER_EDITOR_SELECTOR = `${COMPOSER_SELECTOR} ${COMPOSER_TEXT_SELECTOR}`;
/** Selectors for what the pointer may click; the rest of the window lets clicks through. */
const SOLID_SELECTOR = [
  COMPOSER_SELECTOR,
  "[data-quick-prompt-solid]",
  "[role='alert']",
  "[role='status']",
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
].join(",");
/**
 * What the box is, for its size: the bar's row, the composer, what hangs under
 * it (the launch shelf: machine and lane), and any card. A notch grows to hold
 * exactly this (`QuickPromptBox`).
 */
const BOX_SELECTOR = [
  "[data-quick-prompt-bar] > div",
  "[data-chat-composer-wrapper]",
  "[data-chat-composer-wrapper] ~ [data-draft-depart]",
  "[data-quick-prompt-solid]",
].join(", ");

/**
 * The box as last reported to main. From the notch, the whole box takes
 * clicks, gaps between its parts too: they are the notch's black, and a click
 * there passing through would land on the app behind and close the box.
 */
let lastReportedBox: QuickPromptBox | null = null;

function insideNotchBox(x: number, y: number): boolean {
  const box = lastReportedBox;
  if (!box || !("quickPromptNotch" in document.documentElement.dataset)) return false;
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
}

/** The union of the box's parts on screen, in CSS pixels; null before anything is drawn. */
function measureBox(): QuickPromptBox | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const element of document.querySelectorAll(BOX_SELECTOR)) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left) || right <= left || bottom <= top) return null;
  return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) };
}

/**
 * Hanging from a notch, the box is drawn as the notch's own surface
 * (`quickPromptPopup.css`): the attribute switches the look, and the band's
 * size goes to CSS in the page's own pixels.
 */
function applyNotchLook(notch: QuickPromptShow["notch"], zoomFactor: number): void {
  const root = document.documentElement;
  if (!notch) {
    delete root.dataset.quickPromptNotch;
    root.style.removeProperty("--qp-notch-width");
    root.style.removeProperty("--qp-notch-height");
    return;
  }
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  root.dataset.quickPromptNotch = "";
  root.style.setProperty("--qp-notch-width", `${Math.round(notch.width / factor)}px`);
  root.style.setProperty("--qp-notch-height", `${Math.round(notch.height / factor)}px`);
}

/** Something open over the box that Escape should close first. */
const OPEN_LAYER_SELECTOR = "[role='menu'], [role='listbox'], [role='dialog'], [data-composer-overflow-menu]";
type Started = QuickPromptDraftLaunch;
/** Where a started chat's launch is: one handed over before its result is followed to it. */
type StartedPhase = "starting" | "started" | "failed" | "cancelled";
type View =
  | { kind: "waiting" }
  | { kind: "no-project" }
  | { kind: "composer" }
  | { kind: "started"; started: Started }
  | { kind: "parallel"; launch: QuickPromptParallelLaunch };

/** A card over the box: what a send started. */
function isCardView(view: View): boolean {
  return view.kind === "started" || view.kind === "parallel";
}

/** A card whose launch has no result yet, or failed: it stays over its project's box. A parallel launch is handed over with its result. */
function cardAwaitsResult(view: View): boolean {
  return view.kind === "started" && launchAwaitsResult(view.started);
}

function popupBridge() {
  return window.ade?.quickPrompt?.popup ?? null;
}

/** The main window's zoom, applied here too; returns the render factor main sizes the window by. */
function applyStoredZoom(): number {
  const display = getStoredZoomLevel();
  try {
    window.ade.zoom.setLevel(displayZoomToLevel(display));
  } catch {
    // The default zoom stays.
  }
  return zoomFactorForDisplay(display);
}

/**
 * The window session main bound to this pop-up, applied to the store as a
 * project window applies its own: the remote branch mirrors AppShell's
 * `applyProjectState` for a project on another machine.
 */
function applyWindowSession(session: { project: ProjectInfo | null; binding: OpenProjectBinding | null } | null): boolean {
  const store = useAppStore.getState();
  const remote = session?.binding?.kind === "remote" ? session.binding : null;
  if (remote) {
    store.setProjectBinding(remote);
    store.setProject({ rootPath: remote.rootPath, displayName: remote.displayName, baseRef: "main" });
  } else if (session?.project) {
    store.setProject(session.project);
    store.setProjectBinding(session.binding ?? null);
  } else {
    store.setProject(null);
    store.setProjectBinding(null);
    store.setProjectHydrated(true);
    return false;
  }
  store.setShowWelcome(false);
  store.setProjectHydrated(true);
  return true;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Resolves once the box takes typing (or after `limitMs`, so the window still shows). */
async function composerPainted(isCurrent: () => boolean, limitMs: number): Promise<void> {
  const startedAt = performance.now();
  while (isCurrent() && performance.now() - startedAt < limitMs) {
    if (document.querySelector(COMPOSER_EDITOR_SELECTOR)) break;
    await nextFrame();
  }
  // Two frames: the box has been laid out and painted, not only mounted.
  await nextFrame();
  await nextFrame();
}

/** A kept launch card takes the keyboard on its main button (Retry or Open), its last. */
function focusStartedCard(): void {
  const buttons = document.querySelectorAll<HTMLElement>("[data-quick-prompt-started] button");
  buttons[buttons.length - 1]?.focus();
}

function focusComposer(): void {
  document.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR)?.focus();
}

/**
 * Hands something to a project window. Main hides the pop-up only once a
 * window took it; a refused open leaves the pop-up, and what was on it (the
 * Started card with its pin), on screen to try again, and says so.
 */
function openInMain(open: QuickPromptOpenInMain): Promise<boolean> {
  const refused = () => {
    showToast({ tone: "error", title: QUICK_PROMPT_COPY.openFailed });
    return false;
  };
  const bridge = popupBridge();
  if (!bridge) return Promise.resolve(false);
  return bridge.openInMain(open).then((result) => (result?.ok ? true : refused()), refused);
}

/**
 * Hands every route and in-app link the box asks for (Settings from the voice
 * setup or a menu's "Settings…" row, a lane, a chip) to a project window, and
 * stays on the pop-up's own route. The box never unmounts for it, so nothing
 * typed is lost. The pop-up has no App shell, whose link handler this replaces.
 */
function RouteForwarder({ projectKey }: { projectKey: string | null }): null {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (location.pathname === POPUP_PATH) return;
    const route = `${location.pathname}${location.search}${location.hash}`;
    navigate(POPUP_PATH, { replace: true });
    void openInMain({ kind: "route", route, projectKey });
  }, [location.pathname, location.search, location.hash, navigate, projectKey]);
  useEffect(() => {
    const onNavigateTarget = (event: Event) => {
      const target = (event as CustomEvent<NavigateTargetDetail>).detail?.target;
      if (target) void openInMain({ kind: "target", target, projectKey });
    };
    const onOpenDeeplink = (event: Event) => {
      const url = (event as CustomEvent<OpenDeeplinkDetail>).detail?.url;
      if (url) void openInMain({ kind: "deeplink", url, projectKey });
    };
    window.addEventListener(ADE_NAVIGATE_TARGET_EVENT, onNavigateTarget);
    window.addEventListener(ADE_OPEN_DEEPLINK_EVENT, onOpenDeeplink);
    return () => {
      window.removeEventListener(ADE_NAVIGATE_TARGET_EVENT, onNavigateTarget);
      window.removeEventListener(ADE_OPEN_DEEPLINK_EVENT, onOpenDeeplink);
    };
  }, [projectKey]);
  return null;
}

/** The project window merges the account; the pop-up reads the brain's copy at each show. */
const POPUP_ACCOUNT_SYNC = { readsBrainCopy: true } as const;

function QuickPromptPopup() {
  const [view, setView] = useState<View>({ kind: "waiting" });
  const viewRef = useRef(view);
  viewRef.current = view;
  // A new key after "Started": the next prompt starts in a fresh box.
  const [composerKey, setComposerKey] = useState(0);
  // The box's handle, null while there is none (lanes loading): no screenshot then.
  const composerHandleRef = useRef<AgentChatPaneComposerHandle | null>(null);
  const [composerReady, setComposerReady] = useState(false);
  const attachComposer = useCallback((handle: AgentChatPaneComposerHandle | null) => {
    composerHandleRef.current = handle;
    setComposerReady(handle != null);
  }, []);
  const seqRef = useRef<number | null>(null);
  const lanes = useAppStore((s) => s.lanes);
  // The press's project as main keys it (`QuickPromptShow`), handed back with
  // an open so main finds the window that shows that project.
  const [projectKey, setProjectKey] = useState<string | null>(null);
  // The same, read by a launch that answers later; and each project's name,
  // for a launch that answers once the box shows another project.
  const projectKeyRef = useRef<string | null>(null);
  const projectNamesRef = useRef(new Map<string, string>());
  // The "Run on" pick, for the project it was made in: another project starts where its own default says.
  const boxProjectKey = useAppStore((s) => s.projectBinding?.key ?? null);
  const [machinePick, setMachinePick] = useState<{ projectKey: string | null; machineId: string | null } | null>(null);
  // A project picked in the menu takes what is typed along; a press on another project does not.
  const draftMoveRef = useRef<QuickPromptDraftMove>({ picking: false, carried: null });
  const draftMachineId = machinePick?.projectKey === boxProjectKey ? machinePick.machineId : null;
  // On screen, what a DAEX window runs while in use runs here too, and it
  // stops while the pop-up is hidden: other machines' lanes for "Run on", and
  // the account's settings, so a pick here (a DAEX Cloud size) is the
  // account's answer on every machine.
  const [visible, setVisible] = useState(false);
  useCrossMachineLaneSync(visible);
  useAccountSettingsSync(visible, POPUP_ACCOUNT_SYNC);
  // The launches this box starts, followed as a project window follows them
  // (events, no polling): "Started" waits for a new lane's launch to start,
  // and one that fails says so here.
  useChatLaunchSync();

  // ── Main's show: read the window session, draw the box, then say ready.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge) return undefined;
    const offShow = bridge.onShow((show: QuickPromptShow) => {
      seqRef.current = show.seq;
      const isCurrent = () => seqRef.current === show.seq;
      // Saved preferences first, so nothing here writes back a stale copy of
      // what another window changed meanwhile, and the sync starts from them.
      reloadSavedUserPreferences();
      rereadSavedInvitePill();
      const sameProject = projectKeyRef.current === show.projectKey;
      projectKeyRef.current = show.projectKey;
      setProjectKey(show.projectKey);
      void (async () => {
        const zoomFactor = applyStoredZoom();
        applyNotchLook(show.notch ?? null, zoomFactor);
        // A launch card stays only over its own project's box; another
        // project's press gets its own box, and the launch goes on in Work.
        const keepsCard = sameProject && cardAwaitsResult(viewRef.current);
        if (isCardView(viewRef.current) && !keepsCard) setComposerKey((key) => key + 1);
        let session: { project: ProjectInfo | null; binding: OpenProjectBinding | null } | null = null;
        try {
          session = await window.ade.app.getWindowSession();
        } catch {
          session = null;
        }
        if (!isCurrent()) return;
        const hasProject = applyWindowSession(session);
        const projectName = session?.project?.displayName ?? session?.binding?.displayName ?? null;
        if (show.projectKey && projectName) projectNamesRef.current.set(show.projectKey, projectName);
        // The syncs start on the press's project, never on the last one's.
        setVisible(true);
        if (!keepsCard) setView(hasProject ? { kind: "composer" } : { kind: "no-project" });
        if (hasProject) {
          // The lane cache draws the box at once; the read brings it up to date.
          const store = useAppStore.getState();
          void store.refreshLanes({ includeStatus: false }).catch(() => undefined);
          void store.refreshKeybindings().catch(() => undefined);
          void store.refreshProviderMode().catch(() => undefined);
          await composerPainted(isCurrent, 2_500);
        } else {
          await nextFrame();
          await nextFrame();
        }
        if (!isCurrent()) return;
        lastReportedBox = measureBox();
        bridge.ready({ seq: show.seq, zoomFactor, box: lastReportedBox });
        if (keepsCard) focusStartedCard();
        else focusComposer();
      })();
    });
    const offHidden = bridge.onHidden(() => {
      seqRef.current = null;
      draftMoveRef.current = { picking: false, carried: null };
      setVisible(false);
      // A launch still starting, or one that failed, keeps its card: the next
      // show says how it went. One that started gives way to a fresh box.
      const current = viewRef.current;
      if (isCardView(current) && !cardAwaitsResult(current)) {
        setView({ kind: "composer" });
        setComposerKey((key) => key + 1);
      }
    });
    // Main gives the window the keyboard after it shows; the box takes it.
    const onFocus = () => {
      bridge.hold(false);
      if (viewRef.current.kind === "composer" && !document.activeElement?.closest(COMPOSER_SELECTOR)) focusComposer();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      offShow();
      offHidden();
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // ── Clicks pass through the window except over the box and what it opens.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge) return undefined;
    let through = false;
    const set = (next: boolean) => {
      if (next === through) return;
      through = next;
      bridge.setPointerThrough(next);
    };
    const isSolid = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target === document.documentElement || target === document.body) return false;
      const root = document.getElementById("root");
      // Menus, tooltips and dialogs are portalled outside the root.
      if (!root?.contains(target)) return true;
      return target.closest(SOLID_SELECTOR) != null;
    };
    const onMove = (event: MouseEvent) => set(!isSolid(event.target) && !insideNotchBox(event.clientX, event.clientY));
    // Outside the window nothing passes through, so a drag that comes in
    // (a file from another app) reaches the box.
    const onLeave = () => set(false);
    document.addEventListener("mousemove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  // ── While on screen, the box's size goes to main whenever it changes (a
  // second line, an attachment, the "Started" card), so a notch around it
  // follows. Observers only: nothing runs while the box holds still.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge || !visible) return undefined;
    let last = "";
    let frame = 0;
    const report = () => {
      frame = 0;
      const box = measureBox();
      if (!box) return;
      const key = `${box.x},${box.y},${box.width},${box.height}`;
      if (key === last) return;
      last = key;
      lastReportedBox = box;
      bridge.box(box);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(report);
    };
    // The parts are found again whenever the view changes (the composer
    // gives way to a card), which re-runs this effect.
    const resize = new ResizeObserver(schedule);
    for (const element of document.querySelectorAll(BOX_SELECTOR)) resize.observe(element);
    schedule();
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [visible, view.kind, composerKey, composerReady]);

  // ── Escape hides the pop-up (the draft stays) unless a menu or dialog is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(OPEN_LAYER_SELECTOR)) return;
      event.preventDefault();
      event.stopPropagation();
      popupBridge()?.hide("escape");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // ── The file picker takes the keyboard: that is not a click elsewhere.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge) return undefined;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file") bridge.hold(true);
    };
    const onPicked = (event: Event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === "file") bridge.hold(false);
    };
    document.addEventListener("click", onClick, true);
    document.addEventListener("change", onPicked, true);
    document.addEventListener("cancel", onPicked, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("change", onPicked, true);
      document.removeEventListener("cancel", onPicked, true);
    };
  }, []);

  // ── A launch on its way keeps the window from being destroyed for being idle.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge) return undefined;
    let busy = false;
    const check = () => {
      const scopes = rootAppStoreApi.getState().draftLaunchJobsByScope;
      const jobRunning = Object.values(scopes).some((jobs) => jobs.some((job) => !isDraftLaunchJobTerminal(job.status)));
      // A new lane's launch this window started, not yet answered.
      const originClientId = getChatLaunchOriginClientId();
      const launchRunning = Object.values(chatLaunchStore.getState().entries).some(({ snapshot }) => (
        snapshot.originClientId === originClientId
        && !snapshot.agentStarted
        && (snapshot.phase === "running" || snapshot.phase === "awaiting-client")
      ));
      const next = jobRunning || launchRunning || isParallelLaunchRunning();
      if (next === busy) return;
      busy = next;
      bridge.setBusy(next);
    };
    check();
    const offJobs = rootAppStoreApi.subscribe(check);
    const offLaunches = chatLaunchStore.subscribe(check);
    const offParallel = subscribeParallelLaunchRunning(check);
    return () => {
      offJobs();
      offLaunches();
      offParallel();
    };
  }, []);

  // A chat the box started: its card, with the machine its launch went to
  // (a new lane's launch is followed there to its result, `StartedCard`).
  // Never a guess: with no machine recorded, Open is not offered.
  // One host per project: a launch keeps the host of the project it was sent
  // from, so one that answers after the box moved to another project (a
  // Cursor Cloud start takes seconds) never replaces that project's box. It
  // says where it started in a notice instead, naming its project.
  const popupHost = useMemo<QuickPromptDraftHost>(() => ({
    onDraftLaunched: (launch) => {
      if (projectKeyRef.current !== projectKey) {
        const projectName = projectKey ? projectNamesRef.current.get(projectKey) ?? null : null;
        toastLaunchFromAnotherProject(launch, projectName);
        return;
      }
      // The lane as every screen names it (the primary lane is "Main checkout").
      const lane = useAppStore.getState().lanes.find((entry) => entry.id === launch.laneId);
      const laneName = lane ? laneDisplayName(lane) : launch.laneName;
      setView({ kind: "started", started: { ...launch, laneName } });
    },
    // Handed over once every chat took its prompt: it has started.
    onParallelLaunched: (launch) => {
      if (projectKeyRef.current !== projectKey) {
        const projectName = projectKey ? projectNamesRef.current.get(projectKey) ?? null : null;
        showToast({
          tone: "success",
          title: QUICK_PROMPT_COPY.startedParallel(launch.chats.length),
          message: QUICK_PROMPT_COPY.startedInProject(launch.chats.map((chat) => chat.laneName).join(", "), projectName),
        });
        return;
      }
      setView({ kind: "parallel", launch });
    },
    draftMoveRef,
    composerHandleRef: attachComposer,
  }), [attachComposer, projectKey]);

  const openStarted = useCallback((started: Started, pin: OpenProjectBinding | null): Promise<boolean> => {
    if (!pin) return Promise.resolve(false);
    const open: QuickPromptOpenInMain = {
      kind: "chat",
      sessionId: started.sessionId,
      laneId: started.laneId,
      pin,
      projectKey,
    };
    return openInMain(open);
  }, [projectKey]);

  // Back to the box kept under the card, as it was: a restored prompt, or the
  // box's own launch shelf, shows there.
  const showComposerAgain = useCallback(() => setView({ kind: "composer" }), []);

  const showsComposer = view.kind === "composer" || isCardView(view);
  const newPrompt = () => {
    setView({ kind: "composer" });
    setComposerKey((key) => key + 1);
  };
  return (
    <div className="flex h-full w-full flex-col items-stretch">
      <RouteForwarder projectKey={projectKey} />
      {view.kind === "waiting" ? null : (
        <QuickPromptBar
          onMenuClosed={focusComposer}
          onPicking={(picking) => { draftMoveRef.current = { picking, carried: null }; }}
          onScreenshot={view.kind === "composer" && composerReady
            ? (file) => {
                // Taken over another project's box, or over one that closed meanwhile: not attached.
                const box = composerHandleRef.current;
                if (!box || projectKeyRef.current !== projectKey) return false;
                box.attachFiles([file]);
                focusComposer();
                return true;
              }
            : null}
        />
      )}
      {view.kind === "no-project" ? (
        <NoProjectPlate onOpen={() => void openInMain({ kind: "route", route: "/work", projectKey: null })} />
      ) : null}
      {view.kind === "started" ? (
        <StartedCard
          key={view.started.sessionId}
          started={view.started}
          onOpen={(pin) => openStarted(view.started, pin)}
          onNewPrompt={newPrompt}
          onGone={showComposerAgain}
          onPutBack={() => {
            const launchId = view.started.launchId;
            if (!launchId) return;
            // The prompt goes back into this box (`useChatLaunchDraftRestore`):
            // no new key, or the restore is lost.
            showComposerAgain();
            void cancelChatLaunch(launchId, { restorePrompt: true }).catch(() => {
              showToast({ tone: "error", title: QUICK_PROMPT_COPY.actionFailed(QUICK_PROMPT_COPY.putBack) });
            });
          }}
        />
      ) : null}
      {view.kind === "parallel" ? (
        <ParallelStartedCard
          key={view.launch.chats.map((chat) => chat.sessionId).join(",")}
          launch={view.launch}
          // The Lanes view the Work tab goes to after a parallel launch, in the
          // project window main picks; refused, the card stays.
          onOpen={(route) => openInMain({ kind: "route", route, projectKey })}
          onNewPrompt={newPrompt}
        />
      ) : null}
      {showsComposer ? (
        // Kept mounted under "Started" (hidden), so a launch it is still
        // finishing keeps running; a new key gives the next prompt a fresh box.
        <div
          className="relative min-h-0 flex-1"
          data-draft-stays=""
          style={isCardView(view) ? { display: "none" } : undefined}
        >
          <WorkStartSurface
            key={composerKey}
            draftKind="chat"
            draftMachineId={draftMachineId}
            lanes={lanes}
            onOpenChatSession={noteSessionCreated}
            onLaunchPtySession={launchPtyRefused}
            onDraftMachineChange={(machineId) => setMachinePick({ projectKey: boxProjectKey, machineId })}
            popupHost={popupHost}
          />
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 top-3 flex flex-col items-center justify-end gap-2">
        <ToastStack />
      </div>
    </div>
  );
}

/**
 * A launch from another project's box, said in a notice instead of over this
 * project's box. One handed over before its result is followed to it there:
 * Starting, then Started, or It didn't start with Retry; the notice goes with
 * a launch that is cancelled or deleted.
 */
function toastLaunchFromAnotherProject(launch: QuickPromptDraftLaunch, projectName: string | null): void {
  const where = QUICK_PROMPT_COPY.startedInProject(launch.laneName, projectName);
  const launchId = launch.launchId;
  if (!launchId) {
    showToast({ tone: "success", title: QUICK_PROMPT_COPY.started, message: where });
    return;
  }
  const id = `quick-prompt-launch:${launchId}`;
  let seen = false;
  let shown: "starting" | "started" | "failed" | null = null;
  let unsubscribe: () => void = () => {};
  const follow = () => {
    const snapshot = getChatLaunchEntry(launchId)?.snapshot ?? null;
    if (snapshot) seen = true;
    if (!snapshot) {
      // Not recorded yet (a DAEX Cloud start records it a moment later), or gone.
      if (seen) {
        unsubscribe();
        dismissToast(id);
      }
      return;
    }
    if (snapshot.phase === "cancelled") {
      unsubscribe();
      dismissToast(id);
      return;
    }
    if (isChatLaunchSucceeded(snapshot)) {
      unsubscribe();
      updateToast(id, { tone: "success", title: QUICK_PROMPT_COPY.started, message: where, actions: [], durationMs: 6_000 });
      return;
    }
    if (snapshot.phase === "failed") {
      if (shown === "failed") return;
      shown = "failed";
      updateToast(id, {
        tone: "error",
        title: QUICK_PROMPT_COPY.startFailed,
        message: snapshot.error?.trim() ? `${where}. ${snapshot.error.trim()}` : where,
        actions: [{
          label: QUICK_PROMPT_COPY.retry,
          keepOpen: true,
          onClick: () => {
            void retryChatLaunch(launchId).catch(() => {
              showToast({ tone: "error", title: QUICK_PROMPT_COPY.actionFailed(QUICK_PROMPT_COPY.retry) });
            });
          },
        }],
      });
      return;
    }
    if (shown === "failed") {
      // Retried: starting again.
      shown = "starting";
      updateToast(id, { tone: "info", title: QUICK_PROMPT_COPY.startingIn, message: where, actions: [] });
    }
  };
  shown = "starting";
  // Kept until the launch settles; closing it stops the follow.
  showToast({ id, tone: "info", title: QUICK_PROMPT_COPY.startingIn, message: where, durationMs: 0, onClose: () => unsubscribe() });
  unsubscribe = chatLaunchStore.subscribe(follow);
  follow();
}

/** A started chat reaches the pop-up through `popupHost`; nothing opens here. */
function noteSessionCreated(): void {}

/** The pop-up starts chats only: a terminal is never started from it. */
async function launchPtyRefused(): Promise<WorkPtyLaunchResult> {
  throw new Error("The quick prompt starts chats only.");
}

/** A launch handed over before its result that is still starting, or failed: its card stays. */
function launchAwaitsResult(started: Started): boolean {
  if (!started.launchId) return false;
  const entry = getChatLaunchEntry(started.launchId);
  // A failed launch keeps its card even when its agent had started.
  return !entry || isChatLaunchPending(entry.snapshot) || entry.snapshot.phase === "failed";
}

/**
 * Where the started chat's launch is now; a chat handed over with its result
 * has started. `gone`: the launch left the store (a runtime without
 * brain-owned launches hands it to the box's own chain, or it was deleted).
 * `pin`: the chat's machine. A new cloud lane's is its new computer, from the
 * launch once the computer has the project, and kept from then on; null
 * before, never the tab's project.
 */
function useStartedLaunch(started: Started): { phase: StartedPhase | "gone"; error: string | null; pin: OpenProjectBinding | null } {
  const snapshot = useChatLaunchSnapshot(started.launchId);
  const seenRef = useRef(false);
  if (snapshot) seenRef.current = true;
  const cloudPinRef = useRef<OpenProjectBinding | null>(null);
  if (started.pinFromCloudLaunch && snapshot?.cloud?.binding) cloudPinRef.current = snapshot.cloud.binding;
  const pin = started.pinFromCloudLaunch ? cloudPinRef.current : started.pin;
  if (!started.launchId) return { phase: "started", error: null, pin };
  if (!snapshot) return { phase: seenRef.current ? "gone" : "starting", error: null, pin };
  if (snapshot.phase === "cancelled") return { phase: "cancelled", error: null, pin };
  // Failed wins over an agent that started (`isChatLaunchSucceeded`, the rule every launch card uses).
  if (snapshot.phase === "failed") return { phase: "failed", error: snapshot.error?.trim() || null, pin };
  if (isChatLaunchSucceeded(snapshot)) return { phase: "started", error: null, pin };
  return { phase: "starting", error: null, pin };
}

function StartedCard({
  started,
  onOpen,
  onNewPrompt,
  onPutBack,
  onGone,
}: {
  started: Started;
  /** Opens the chat on `pin`, its machine; resolves true once a window took it. */
  onOpen: (pin: OpenProjectBinding) => Promise<boolean>;
  onNewPrompt: () => void;
  onPutBack: () => void;
  onGone: () => void;
}) {
  const { phase: launchPhase, error, pin } = useStartedLaunch(started);
  const machineName = pin?.kind === "remote" ? pin.runtimeName : null;
  // A new cloud lane's Open waits for its computer: before that, no machine has the chat.
  const awaitsComputer = started.pinFromCloudLaunch && !pin;
  const phase: StartedPhase = launchPhase === "gone" ? "starting" : launchPhase;
  useEffect(() => {
    if (launchPhase === "gone") onGone();
  }, [launchPhase, onGone]);
  const statusLine = useChatLaunchStatusLine(started.launchId);
  // Only a chat that started hides on its own; a launch still starting or one
  // that failed stays until the person acts or presses Escape.
  const { holdHandlers, openHeld } = useCardAutoHide(phase === "started");
  const open = () => {
    if (pin) openHeld(() => onOpen(pin));
  };
  const [retrying, setRetrying] = useState(false);
  const retry = () => {
    if (!started.launchId || retrying) return;
    setRetrying(true);
    void retryChatLaunch(started.launchId)
      .catch(() => {
        showToast({ tone: "error", title: QUICK_PROMPT_COPY.actionFailed(QUICK_PROMPT_COPY.retry) });
      })
      .finally(() => setRetrying(false));
  };
  const where = pin || awaitsComputer ? QUICK_PROMPT_COPY.startedWhere(started.laneName, machineName) : QUICK_PROMPT_COPY.startedMachineUnknown;
  const title = phase === "starting"
    ? QUICK_PROMPT_COPY.starting
    : phase === "failed"
      ? QUICK_PROMPT_COPY.startFailed
      : phase === "cancelled"
        ? QUICK_PROMPT_COPY.startCancelled
        : QUICK_PROMPT_COPY.started;
  const detail = phase === "starting"
    ? statusLine ?? where
    : phase === "failed"
      ? error ?? QUICK_PROMPT_COPY.startFailedHint
      : phase === "cancelled"
        ? null
        : where;
  return (
    <div className="flex justify-center px-6 pt-6" data-quick-prompt-solid="" data-quick-prompt-started="">
      <div
        className="ade-liquid-glass ade-liquid-glass-menu flex w-full max-w-[560px] items-center gap-3 rounded-xl px-4 py-3"
        {...holdHandlers}
        role={phase === "failed" ? "alert" : "status"}
      >
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">{title}</div>
          {detail ? (
            <div className={phase === "failed" ? "line-clamp-3 text-[12px] text-muted-fg" : "truncate text-[12px] text-muted-fg"}>{detail}</div>
          ) : null}
        </div>
        {phase === "failed" ? (
          <>
            <button type="button" className={CARD_QUIET_BUTTON} onClick={onPutBack}>
              {QUICK_PROMPT_COPY.putBack}
            </button>
            <button type="button" autoFocus className={CARD_MAIN_BUTTON} disabled={retrying} onClick={retry}>
              {QUICK_PROMPT_COPY.retry}
            </button>
          </>
        ) : (
          <>
            {phase !== "starting" ? (
              <button type="button" className={CARD_QUIET_BUTTON} onClick={onNewPrompt}>
                {QUICK_PROMPT_COPY.newPrompt}
              </button>
            ) : null}
            {(pin || awaitsComputer) && phase !== "cancelled" ? (
              <button type="button" autoFocus className={CARD_MAIN_BUTTON} disabled={!pin} onClick={open}>
                {pin ? QUICK_PROMPT_COPY.startedOpen : QUICK_PROMPT_COPY.startedOpenAwaitsComputer}
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A parallel launch's card: every chat took its prompt before it was handed
 * over, so it says Started at once and hides like a started chat. Open shows
 * the new lanes in a project window, the view the Work tab goes to after a
 * parallel launch; with no such view (the lanes are on another machine than
 * the tab's), Open is not offered.
 */
function ParallelStartedCard({
  launch,
  onOpen,
  onNewPrompt,
}: {
  launch: QuickPromptParallelLaunch;
  /** Resolves true once a window took the route. */
  onOpen: (route: string) => Promise<boolean>;
  onNewPrompt: () => void;
}) {
  const { holdHandlers, openHeld } = useCardAutoHide(true);
  const route = launch.route;
  return (
    <div className="flex justify-center px-6 pt-6" data-quick-prompt-solid="" data-quick-prompt-started="">
      <div
        className="ade-liquid-glass ade-liquid-glass-menu flex w-full max-w-[560px] items-center gap-3 rounded-xl px-4 py-3"
        {...holdHandlers}
        role="status"
      >
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">{QUICK_PROMPT_COPY.startedParallel(launch.chats.length)}</div>
          <div className="truncate text-[12px] text-muted-fg">
            {QUICK_PROMPT_COPY.startedInLanes(launch.chats.map((chat) => chat.laneName))}
          </div>
        </div>
        <button type="button" className={CARD_QUIET_BUTTON} onClick={onNewPrompt}>
          {QUICK_PROMPT_COPY.newPrompt}
        </button>
        {route ? (
          <button type="button" autoFocus className={CARD_MAIN_BUTTON} onClick={() => openHeld(() => onOpen(route))}>
            {QUICK_PROMPT_COPY.startedOpen}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const CARD_QUIET_BUTTON = "rounded-md px-2.5 py-1 text-[12px] text-muted-fg transition-colors hover:bg-fg/10 hover:text-fg";
const CARD_MAIN_BUTTON = "rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-50";

/**
 * A card's hide after `STARTED_HIDE_MS`, by one rule: it never hides on its
 * own while something holds it. The pointer on it; the person working it with
 * the keyboard (the Open that takes the focus when the card appears is not
 * them); an Open on its way, or one that failed (the card stays to try
 * again). `autoHides`: the card's chat or chats have started. A card that
 * left (a successful Open hides the pop-up first) never arms again: an answer
 * that comes back after it would start a timer nothing clears, and hide a
 * pop-up shown again since.
 */
function useCardAutoHide(autoHides: boolean) {
  const timerRef = useRef<number | null>(null);
  const holdsRef = useRef(new Set<"pointer" | "keyboard" | "open">());
  const mountedRef = useRef(false);
  const arm = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = mountedRef.current && autoHides && holdsRef.current.size === 0
      ? window.setTimeout(() => popupBridge()?.hide("sent-timeout"), STARTED_HIDE_MS)
      : null;
  }, [autoHides]);
  const pause = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    arm();
    return pause;
  }, [arm, pause]);
  const hold = (reason: "pointer" | "keyboard" | "open", on: boolean) => {
    if (on) holdsRef.current.add(reason);
    else holdsRef.current.delete(reason);
    if (holdsRef.current.size > 0) pause();
    else arm();
  };
  return {
    holdHandlers: {
      onMouseEnter: () => hold("pointer", true),
      onMouseLeave: () => hold("pointer", false),
      onKeyDown: (event: { key: string }) => {
        if (event.key !== "Escape") hold("keyboard", true);
      },
    },
    /** Runs an Open under the hold; a refused one keeps it, so the card stays until the person acts. */
    openHeld: (open: () => Promise<boolean>) => {
      hold("open", true);
      void open().then((opened) => {
        if (opened) hold("open", false);
      });
    },
  };
}

function NoProjectPlate({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex justify-center px-6 pt-6" data-quick-prompt-solid="">
      <div className="ade-liquid-glass ade-liquid-glass-menu flex w-full max-w-[560px] items-center gap-3 rounded-xl px-4 py-3" role="status">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">{QUICK_PROMPT_COPY.noProjectTitle}</div>
          <div className="text-[12px] text-muted-fg">{QUICK_PROMPT_COPY.noProject}</div>
        </div>
        <button
          type="button"
          autoFocus
          className="rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-accent-fg transition-opacity hover:opacity-90"
          onClick={onOpen}
        >
          {QUICK_PROMPT_COPY.openDaex}
        </button>
      </div>
    </div>
  );
}

/** The pop-up's page: the appearance every DAEX page shares, a router for the box, and the confirm dialogs. */
export function QuickPromptPopupApp() {
  return (
    <AppearanceRoot>
      <HashRouter>
        <div className="h-full font-sans text-fg antialiased ade-app-selection">
          <QuickPromptPopup />
        </div>
        <DialogHost />
      </HashRouter>
    </AppearanceRoot>
  );
}
