/**
 * The quick prompt pop-up's life: made on the first press, shown only once
 * its box has painted, hidden after, and destroyed once it has sat hidden for
 * a while. Pure: the Electron window is behind `QuickPromptPopupHandle`
 * (`quickPromptWindow.ts`), so the rules can be checked without one.
 *
 * - No prewarm: nothing exists until the person presses the key.
 * - Every show names the project the chat starts in: the project window the
 *   person is in, else the one used last, read at the press. A pop-up bound to
 *   another project is bound again first. The window shows when its page says
 *   that project's box is on screen (`ready` with the show's number), never
 *   before, so no empty window flashes.
 * - Shown: the key again, Escape, a click into another app, another DAEX
 *   window taking the keyboard, or an open in a project window hides it. Not
 *   while the pop-up's own file dialog has the keyboard. Every hide is logged
 *   with its reason.
 * - Hidden: one timer, nothing else. After `idleDestroyMs` hidden (and no
 *   launch under way in it) the window and its renderer go; the next press
 *   makes a new one. A press undone before its page loaded parks the window
 *   on the same timer, so a page that never loads never keeps it.
 * - Never a project window: with no project window left it goes too, so it
 *   can never be the window that keeps DAEX running.
 */

import type { QuickPromptHideReason } from "../../../shared/quickPrompt";
import { DEFAULT_ZOOM, zoomFactorForDisplay } from "../../../shared/displayZoom";

export type QuickPromptBounds = { x: number; y: number; width: number; height: number };

/** Where a press starts the chat: the project window in use, and what it shows. */
export type QuickPromptTarget<Project, Binding> = {
  ownerWindowId: number | null;
  /** The project's key (its binding's key, else its folder); null with no project. */
  key: string | null;
  project: Project | null;
  binding: Binding | null;
};

export type QuickPromptPopupHandle = {
  readonly webContentsId: number;
  isDestroyed(): boolean;
  /** Sends the page a message on one of its channels. */
  send(channel: string, payload?: unknown): void;
  /** Place it, show it over the app in use, and give it the keyboard. */
  show(bounds: QuickPromptBounds): void;
  /** `opening`: something opens in a project window (it comes forward). */
  hide(options: { opening: boolean }): void;
  destroy(): void;
};

export type QuickPromptPopupEvents = {
  /** The page listens for its show (`IPC.quickPromptPopupListening`): the first show can be sent now. */
  onLoaded: () => void;
  /** The window lost the keyboard to another app or window. */
  onBlur: () => void;
  /** The window closed or its renderer died. */
  onGone: () => void;
};

export type QuickPromptWindowControllerDeps<Project, Binding> = {
  /** Makes the window, bound to the target's project; it does not show it. */
  create: (target: QuickPromptTarget<Project, Binding>, events: QuickPromptPopupEvents) => QuickPromptPopupHandle;
  /** Binds the window to another project (main's window session for it). */
  bind: (handle: QuickPromptPopupHandle, target: QuickPromptTarget<Project, Binding>) => void;
  /** Tells the page which show this is (it reads its project from its window session). */
  sendShow: (handle: QuickPromptPopupHandle, show: { seq: number; projectKey: string | null }) => void;
  /** Tells the page it is off screen. */
  sendHidden: (handle: QuickPromptPopupHandle) => void;
  /** The project window in use, else the one used last, read at the press. */
  target: () => QuickPromptTarget<Project, Binding>;
  /** Where the window goes now (the display under the pointer), sized for the page's zoom. */
  placement: (zoomFactor: number) => QuickPromptBounds;
  /** How many project windows are open (never counting the pop-up). */
  projectWindowCount: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  now: () => number;
  log?: (event: string, fields: Record<string, unknown>) => void;
  idleDestroyMs?: number;
  /** A page that never says it is ready is shown after this anyway, so the key never looks dead. */
  readyTimeoutMs?: number;
};

export const QUICK_PROMPT_IDLE_DESTROY_MS = 10 * 60_000;
export const QUICK_PROMPT_READY_TIMEOUT_MS = 3_000;
/** The zoom a page that never answered is shown at (DAEX's default display zoom). */
const DEFAULT_ZOOM_FACTOR = zoomFactorForDisplay(DEFAULT_ZOOM);

type Phase =
  /** Nothing: no window. */
  | { kind: "none" }
  /** Asked to show (show `seq`); on screen once its page answers `ready(seq)`. */
  | { kind: "pending"; handle: QuickPromptPopupHandle; seq: number; pressedAt: number; cold: boolean; readyTimer: unknown }
  | { kind: "shown"; handle: QuickPromptPopupHandle }
  | { kind: "hidden"; handle: QuickPromptPopupHandle; idleTimer: unknown };

export type QuickPromptPressOutcome = "opening" | "hidden" | "no-window";

export function createQuickPromptWindowController<Project, Binding>(deps: QuickPromptWindowControllerDeps<Project, Binding>) {
  const idleDestroyMs = deps.idleDestroyMs ?? QUICK_PROMPT_IDLE_DESTROY_MS;
  const readyTimeoutMs = deps.readyTimeoutMs ?? QUICK_PROMPT_READY_TIMEOUT_MS;
  let phase: Phase = { kind: "none" };
  let seqCounter = 0;
  /** The project key the window is bound to now. */
  let boundKey: string | null = null;
  /** The window's page listens for its show (`onLoaded`); a show sent before that would be lost. */
  let listening = false;
  /** The last show asked for, and whether its page has it yet. */
  let lastShow: { seq: number; projectKey: string | null; sent: boolean } | null = null;
  /**
   * The page whose own dialog (attach files) has the keyboard: losing it to
   * that dialog is not the person leaving. Kept per page, so a pop-up that
   * went away with its dialog up never leaves the next one unable to hide.
   */
  let heldBy: number | null = null;
  /** A launch is under way in this page: the window is not destroyed for being idle. */
  let busyBy: number | null = null;

  const handleOf = (): QuickPromptPopupHandle | null => (phase.kind === "none" ? null : phase.handle);
  const isBusy = (handle: QuickPromptPopupHandle): boolean => busyBy === handle.webContentsId;

  const clearTimers = (): void => {
    if (phase.kind === "hidden") deps.clearTimer(phase.idleTimer);
    if (phase.kind === "pending" && phase.readyTimer != null) deps.clearTimer(phase.readyTimer);
  };

  const forget = (): void => {
    phase = { kind: "none" };
    heldBy = null;
    busyBy = null;
    boundKey = null;
    listening = false;
    lastShow = null;
  };

  /** The page gets the last show asked for, once it listens and only once. */
  const sendLastShow = (handle: QuickPromptPopupHandle): void => {
    if (!listening || !lastShow || lastShow.sent) return;
    lastShow.sent = true;
    deps.sendShow(handle, { seq: lastShow.seq, projectKey: lastShow.projectKey });
  };

  const destroy = (reason: string): void => {
    const handle = handleOf();
    clearTimers();
    forget();
    if (handle && !handle.isDestroyed()) handle.destroy();
    if (handle) deps.log?.("quick_prompt.popup_destroyed", { reason });
  };

  /** Off screen, on the idle clock (re-armed while a launch is under way). */
  const park = (handle: QuickPromptPopupHandle): void => {
    const idleTimer = deps.setTimer(function onIdle() {
      if (phase.kind !== "hidden" || phase.handle !== handle) return;
      if (isBusy(handle)) {
        phase = { kind: "hidden", handle, idleTimer: deps.setTimer(onIdle, idleDestroyMs) };
        return;
      }
      destroy("idle");
    }, idleDestroyMs);
    phase = { kind: "hidden", handle, idleTimer };
  };

  const showNow = (
    handle: QuickPromptPopupHandle,
    pending: { pressedAt: number; cold: boolean },
    how: "ready" | "ready-timeout",
    zoomFactor: number,
  ): void => {
    clearTimers();
    // The phase first: anything the window's own show sets off finds it shown.
    phase = { kind: "shown", handle };
    handle.show(deps.placement(zoomFactor));
    deps.log?.("quick_prompt.popup_shown", { cold: pending.cold, how, ms: Math.max(0, Math.round(deps.now() - pending.pressedAt)) });
  };

  const hide = (reason: QuickPromptHideReason): void => {
    if (phase.kind === "pending") {
      // Pressed again (or dismissed) before the box painted: not wanted after
      // all. Parked on the idle clock even if its page never loads.
      const handle = phase.handle;
      clearTimers();
      if (lastShow?.sent) deps.sendHidden(handle);
      park(handle);
      deps.log?.("quick_prompt.popup_show_cancelled", { reason });
      return;
    }
    if (phase.kind !== "shown") return;
    const handle = phase.handle;
    handle.hide({ opening: reason === "open" });
    deps.sendHidden(handle);
    park(handle);
    deps.log?.("quick_prompt.popup_hidden", { reason });
  };

  /** Ask the page to show the target's project; the window shows on its `ready`. */
  const requestShow = (
    handle: QuickPromptPopupHandle,
    target: QuickPromptTarget<Project, Binding>,
    pressedAt: number,
    cold: boolean,
  ): void => {
    clearTimers();
    const seq = ++seqCounter;
    if (target.key !== boundKey) {
      if (!cold) deps.log?.("quick_prompt.popup_rebound", { hadProject: boundKey != null, hasProject: target.key != null });
      deps.bind(handle, target);
      boundKey = target.key;
    }
    const readyTimer = deps.setTimer(() => {
      if (phase.kind !== "pending" || phase.handle !== handle || phase.seq !== seq) return;
      // Shown anyway, so the key never looks dead; a page still loading gets
      // this show when it listens (`onLoaded`).
      deps.log?.("quick_prompt.popup_ready_timeout", { seq, listening });
      showNow(handle, phase, "ready-timeout", DEFAULT_ZOOM_FACTOR);
    }, readyTimeoutMs);
    phase = { kind: "pending", handle, seq, pressedAt, cold, readyTimer };
    lastShow = { seq, projectKey: target.key, sent: false };
    sendLastShow(handle);
  };

  const onGone = (handle: QuickPromptPopupHandle): void => {
    if (handleOf() !== handle) return;
    clearTimers();
    forget();
    deps.log?.("quick_prompt.popup_destroyed", { reason: "gone" });
  };

  /** A hide the person did not ask for in the box: not while its own file dialog is up. */
  const autoHide = (handle: QuickPromptPopupHandle, reason: QuickPromptHideReason): void => {
    if (phase.kind !== "shown" || phase.handle !== handle) return;
    if (heldBy === handle.webContentsId) return;
    hide(reason);
  };

  return {
    /** The key was pressed. */
    press(): QuickPromptPressOutcome {
      const pressedAt = deps.now();
      if (phase.kind === "shown" || phase.kind === "pending") {
        hide("toggle");
        return "hidden";
      }
      if (deps.projectWindowCount() === 0) {
        deps.log?.("quick_prompt.press_no_window", {});
        return "no-window";
      }
      const target = deps.target();
      if (phase.kind === "hidden" && !phase.handle.isDestroyed()) {
        requestShow(phase.handle, target, pressedAt, !listening);
        return "opening";
      }
      let created: QuickPromptPopupHandle | null = null;
      boundKey = target.key;
      created = deps.create(target, {
        onLoaded: () => {
          if (!created || handleOf() !== created) return;
          listening = true;
          // A show asked for before the page listened (shown by the ready
          // timeout or still waiting) goes now; a hidden one is not wanted.
          if (phase.kind === "pending" || phase.kind === "shown") sendLastShow(created);
        },
        onBlur: () => {
          if (created) autoHide(created, "blur");
        },
        onGone: () => {
          if (created) onGone(created);
        },
      });
      requestShow(created, target, pressedAt, true);
      return "opening";
    },
    /** The page says the box for show `seq` is on screen and takes typing, at this zoom. */
    ready(webContentsId: number, seq: number, zoomFactor: number): void {
      if (phase.kind !== "pending" || phase.handle.webContentsId !== webContentsId || phase.seq !== seq) return;
      showNow(phase.handle, phase, "ready", zoomFactor);
    },
    hide,
    /** Another DAEX window took the keyboard: the person is in DAEX now, not in the box. */
    otherWindowFocused(): void {
      const handle = handleOf();
      if (handle) autoHide(handle, "other-window");
    },
    /** While on, that page losing the keyboard does not hide it (its own file dialog is up). */
    holdOpen(webContentsId: number, on: boolean): void {
      if (on) heldBy = webContentsId;
      else if (heldBy === webContentsId) heldBy = null;
    },
    /** A launch is under way in that page (on) or has ended (off): no idle destroy meanwhile. */
    setBusy(webContentsId: number, on: boolean): void {
      if (on) busyBy = webContentsId;
      else if (busyBy === webContentsId) busyBy = null;
    },
    /** A project window closed: with none left, the pop-up goes too. */
    projectWindowsChanged(): void {
      if (deps.projectWindowCount() === 0) destroy("no-project-window");
    },
    /** True for the pop-up's own page: only it may use the pop-up's channels. */
    ownsWebContents(webContentsId: number): boolean {
      const handle = handleOf();
      return handle != null && !handle.isDestroyed() && handle.webContentsId === webContentsId;
    },
    /** The window the pop-up is now, if any. */
    current(): QuickPromptPopupHandle | null {
      return handleOf();
    },
    /** For logs: what the pop-up is doing. */
    state(): { phase: Phase["kind"]; busy: boolean; held: boolean } {
      return { phase: phase.kind, busy: busyBy != null, held: heldBy != null };
    },
    dispose(): void {
      destroy("quit");
    },
  };
}

/**
 * The pop-up's place on one display's work area: centred, its top a sixth of
 * the way down, sized for the page's zoom (`cssSize` × `zoomFactor`) and never
 * larger than the work area.
 */
export function quickPromptPopupBounds(
  workArea: QuickPromptBounds,
  cssSize: { width: number; height: number },
  zoomFactor: number,
): QuickPromptBounds {
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? Math.min(3, Math.max(0.5, zoomFactor)) : DEFAULT_ZOOM_FACTOR;
  const width = Math.min(Math.round(cssSize.width * factor), workArea.width);
  const height = Math.min(Math.round(cssSize.height * factor), workArea.height);
  const top = Math.min(workArea.y + Math.round(workArea.height / 6), workArea.y + workArea.height - height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(Math.max(workArea.y, top)),
    width,
    height,
  };
}
