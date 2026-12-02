import { useCallback, useEffect, useRef, useState } from "react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { AppearanceRoot } from "../components/app/AppearanceRoot";
import { DialogHost } from "../components/ui/dialog/confirm";
import { ToastStack } from "../components/app/toast/ToastStack";
import { WorkStartSurface } from "../components/terminals/WorkStartSurface";
import type { AgentChatSession, OpenProjectBinding, ProjectInfo } from "../../shared/types";
import { QUICK_PROMPT_COPY, type QuickPromptOpenInMain, type QuickPromptShow } from "../../shared/quickPrompt";
import { QUICK_PROMPT_ROUTE_HASH } from "../../shared/quickPromptRoute";
import { laneDisplayName } from "../../shared/laneDisplayName";
import { rootAppStoreApi, selectActiveProjectStateKey, useAppStore } from "../state/appStore";
import { parseStoredAppearance, USER_PREFERENCES_STORAGE_KEY } from "../state/appearanceStore";
import { displayZoomToLevel, getStoredZoomLevel, zoomFactorForDisplay } from "../lib/zoom";
import type { AgentChatSessionCreatedOptions } from "../components/chat/AgentChatPane";
import type { WorkPtyLaunchResult } from "../components/terminals/cliLaunch";

/** The route the pop-up lives on; anything else is opened in a project window. */
const POPUP_PATH = QUICK_PROMPT_ROUTE_HASH.slice(1);
/** How long "Started" stays before the pop-up hides on its own. */
const STARTED_HIDE_MS = 4_000;
/** Selectors for what the pointer may click; the rest of the window lets clicks through. */
const SOLID_SELECTOR = [
  "[data-chat-composer-wrapper]",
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
/** Something open over the box that Escape should close first. */
const OPEN_LAYER_SELECTOR = "[role='menu'], [role='listbox'], [role='dialog'], [data-composer-overflow-menu]";
/** A launch still on its way in this page (`DraftLaunchJobStatus`). */
const ACTIVE_LAUNCH_STATUSES = new Set(["naming-lane", "creating-lane", "starting-session", "sending-prompt"]);

type Started = { laneId: string; laneName: string; sessionId: string; pin: OpenProjectBinding | null };
type View = { kind: "waiting" } | { kind: "no-project" } | { kind: "composer" } | { kind: "started"; started: Started };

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

/** The theme and interface settings the main window saved, read again at each show. */
function refreshAppearance(): void {
  try {
    const raw = window.localStorage.getItem(USER_PREFERENCES_STORAGE_KEY);
    if (raw) rootAppStoreApi.setState(parseStoredAppearance(JSON.parse(raw) as Record<string, unknown>));
  } catch {
    // The appearance read at load stays.
  }
}

/** The window session main bound to this pop-up, applied to the store as a project window applies its own. */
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
    if (document.querySelector("[data-chat-composer-wrapper] [contenteditable='true'], [data-chat-composer-wrapper] textarea")) break;
    await nextFrame();
  }
  // Two frames: the box has been laid out and painted, not only mounted.
  await nextFrame();
  await nextFrame();
}

function focusComposer(): void {
  const editor = document.querySelector<HTMLElement>("[data-chat-composer-wrapper] [contenteditable='true'], [data-chat-composer-wrapper] textarea");
  editor?.focus();
}

/**
 * Hands every route the box asks for (Settings from the voice setup, a lane)
 * to a project window, and stays on the pop-up's own route. The box never
 * unmounts for it, so nothing typed is lost.
 */
function RouteForwarder({ projectKey }: { projectKey: string | null }): null {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (location.pathname === POPUP_PATH) return;
    const route = `${location.pathname}${location.search}`;
    navigate(POPUP_PATH, { replace: true });
    void popupBridge()?.openInMain({ kind: "route", route, projectKey });
  }, [location.pathname, location.search, navigate, projectKey]);
  return null;
}

function QuickPromptPopup() {
  const [view, setView] = useState<View>({ kind: "waiting" });
  const viewRef = useRef(view);
  viewRef.current = view;
  // A new key after "Started": the next prompt starts in a fresh box.
  const [composerKey, setComposerKey] = useState(0);
  const seqRef = useRef<number | null>(null);
  const lanes = useAppStore((s) => s.lanes);
  const projectKey = useAppStore((s) => (s.project || s.projectBinding ? selectActiveProjectStateKey(s) : null));
  // The pin each new chat was started on, as the box reports it.
  const pinsBySessionRef = useRef(new Map<string, OpenProjectBinding | null>());
  const [draftMachineId, setDraftMachineId] = useState<string | null>(null);

  // ── Main's show: read the window session, draw the box, then say ready.
  useEffect(() => {
    const bridge = popupBridge();
    if (!bridge) return undefined;
    const offShow = bridge.onShow((show: QuickPromptShow) => {
      seqRef.current = show.seq;
      const isCurrent = () => seqRef.current === show.seq;
      void (async () => {
        refreshAppearance();
        const zoomFactor = applyStoredZoom();
        if (viewRef.current.kind === "started") setComposerKey((key) => key + 1);
        let session: { project: ProjectInfo | null; binding: OpenProjectBinding | null } | null = null;
        try {
          session = await window.ade.app.getWindowSession();
        } catch {
          session = null;
        }
        if (!isCurrent()) return;
        const hasProject = applyWindowSession(session);
        setView(hasProject ? { kind: "composer" } : { kind: "no-project" });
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
        bridge.ready({ seq: show.seq, zoomFactor });
        focusComposer();
      })();
    });
    const offHidden = bridge.onHidden(() => {
      seqRef.current = null;
      if (viewRef.current.kind === "started") {
        setView({ kind: "composer" });
        setComposerKey((key) => key + 1);
      }
    });
    // Main gives the window the keyboard after it shows; the box takes it.
    const onFocus = () => {
      bridge.hold(false);
      if (viewRef.current.kind === "composer" && !document.activeElement?.closest("[data-chat-composer-wrapper]")) focusComposer();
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
    const onMove = (event: MouseEvent) => set(!isSolid(event.target));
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
      const next = Object.values(scopes).some((jobs) => jobs.some((job) => ACTIVE_LAUNCH_STATUSES.has(job.status)));
      if (next === busy) return;
      busy = next;
      bridge.setBusy(next);
    };
    check();
    return rootAppStoreApi.subscribe(check);
  }, []);

  const onSessionCreated = useCallback((session: AgentChatSession, options?: AgentChatSessionCreatedOptions) => {
    if (options && "runtimePin" in options) pinsBySessionRef.current.set(session.id, options.runtimePin ?? null);
  }, []);

  const onDraftLaunched = useCallback((launch: Started) => {
    const pin = launch.pin ?? pinsBySessionRef.current.get(launch.sessionId) ?? useAppStore.getState().projectBinding ?? null;
    // The lane as every screen names it (the primary lane is "Main checkout").
    const lane = useAppStore.getState().lanes.find((entry) => entry.id === launch.laneId);
    const laneName = lane ? laneDisplayName(lane) : launch.laneName;
    setView({ kind: "started", started: { ...launch, laneName, pin } });
  }, []);

  const openStarted = useCallback((started: Started) => {
    const open: QuickPromptOpenInMain = {
      kind: "chat",
      sessionId: started.sessionId,
      laneId: started.laneId,
      pin: started.pin,
      projectKey,
    };
    void popupBridge()?.openInMain(open);
  }, [projectKey]);

  const showsComposer = view.kind === "composer" || view.kind === "started";
  return (
    <div className="flex h-full w-full flex-col items-stretch" data-quick-prompt-popup="">
      <RouteForwarder projectKey={projectKey} />
      {view.kind === "no-project" ? (
        <NoProjectPlate onOpen={() => void popupBridge()?.openInMain({ kind: "route", route: "/work", projectKey: null })} />
      ) : null}
      {view.kind === "started" ? (
        <StartedCard
          started={view.started}
          onOpen={() => openStarted(view.started)}
          onNewPrompt={() => {
            setView({ kind: "composer" });
            setComposerKey((key) => key + 1);
          }}
        />
      ) : null}
      {showsComposer ? (
        // Kept mounted under "Started" (hidden), so a launch it is still
        // finishing keeps running; a new key gives the next prompt a fresh box.
        <div
          className="relative min-h-0 flex-1"
          style={view.kind === "started" ? { display: "none" } : undefined}
        >
          <WorkStartSurface
            key={composerKey}
            draftKind="chat"
            draftMachineId={draftMachineId}
            lanes={lanes}
            onOpenChatSession={onSessionCreated}
            onLaunchPtySession={launchPtyRefused}
            onDraftMachineChange={setDraftMachineId}
            suppressDraftLaunchNavigation
            popupDraftLayout
            onDraftLaunched={onDraftLaunched}
          />
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center gap-2" data-quick-prompt-toasts="">
        <ToastStack />
      </div>
    </div>
  );
}

/** The pop-up starts chats only: a terminal is never started from it. */
async function launchPtyRefused(): Promise<WorkPtyLaunchResult> {
  throw new Error("The quick prompt starts chats only.");
}

function StartedCard({ started, onOpen, onNewPrompt }: { started: Started; onOpen: () => void; onNewPrompt: () => void }) {
  const machineName = started.pin?.kind === "remote" ? started.pin.runtimeName : null;
  const timerRef = useRef<number | null>(null);
  const arm = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => popupBridge()?.hide("sent-timeout"), STARTED_HIDE_MS);
  }, []);
  const pause = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  useEffect(() => {
    arm();
    return pause;
  }, [arm, pause]);
  return (
    <div className="flex justify-center px-6 pt-6" data-quick-prompt-solid="">
      <div
        className="ade-liquid-glass ade-liquid-glass-menu flex w-full max-w-[560px] items-center gap-3 rounded-xl px-4 py-3"
        onMouseEnter={pause}
        onMouseLeave={arm}
        role="status"
      >
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">{QUICK_PROMPT_COPY.started}</div>
          <div className="truncate text-[12px] text-muted-fg">{QUICK_PROMPT_COPY.startedWhere(started.laneName, machineName)}</div>
        </div>
        <button
          type="button"
          className="rounded-md px-2.5 py-1 text-[12px] text-muted-fg transition-colors hover:bg-fg/10 hover:text-fg"
          onClick={onNewPrompt}
        >
          {QUICK_PROMPT_COPY.newPrompt}
        </button>
        <button
          type="button"
          autoFocus
          className="rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-accent-fg transition-opacity hover:opacity-90"
          onClick={onOpen}
        >
          {QUICK_PROMPT_COPY.startedOpen}
        </button>
      </div>
    </div>
  );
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
