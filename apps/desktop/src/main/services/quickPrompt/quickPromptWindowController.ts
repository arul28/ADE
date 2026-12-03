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
 *   before, so no empty window flashes and no window without a box takes the
 *   keyboard. A page that has its show and never answers is destroyed after
 *   `readyTimeoutMs`, so the next press starts fresh; one still loading gets
 *   up to `loadTimeoutMs` from the press.
 * - A project picked in the pop-up's own menu (`picked`) is the one later
 *   presses start in, while DAEX still shows the project it was picked over
 *   and the pop-up's window lives.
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
  /** A page that had its show this long and never said it is ready is destroyed, never shown. */
  readyTimeoutMs?: number;
  /** A page still loading this long after the press is destroyed, never shown. */
  loadTimeoutMs?: number;
};

export const QUICK_PROMPT_IDLE_DESTROY_MS = 10 * 60_000;
/** The box paints well inside this (its own wait for the box is 2.5 s). */
export const QUICK_PROMPT_READY_TIMEOUT_MS = 8_000;
/** A cold page on a busy machine (a dev build loads the whole renderer). */
export const QUICK_PROMPT_LOAD_TIMEOUT_MS = 60_000;
/** The zoom used to place a window whose page gave none (DAEX's default display zoom). */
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
  const loadTimeoutMs = deps.loadTimeoutMs ?? QUICK_PROMPT_LOAD_TIMEOUT_MS;
  let phase: Phase = { kind: "none" };
  let seqCounter = 0;
  /** The project key the window is bound to now. */
  let boundKey: string | null = null;
  /** The project picked in the pop-up, and the project window's project it was picked over. */
  let pick: { target: QuickPromptTarget<Project, Binding>; overKey: string | null } | null = null;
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
    pick = null;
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
    zoomFactor: number,
  ): void => {
    clearTimers();
    // The phase first: anything the window's own show sets off finds it shown.
    phase = { kind: "shown", handle };
    handle.show(deps.placement(Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : DEFAULT_ZOOM_FACTOR));
    deps.log?.("quick_prompt.popup_shown", { cold: pending.cold, ms: Math.max(0, Math.round(deps.now() - pending.pressedAt)) });
  };

  /**
   * The wait for show `seq`'s ready. A page that has its show and never
   * answers is broken: it goes, and the next press makes a new one. A page
   * still loading waits, up to `loadTimeoutMs` from the press.
   */
  const armReadyDeadline = (handle: QuickPromptPopupHandle, seq: number): unknown =>
    deps.setTimer(function onDeadline() {
      if (phase.kind !== "pending" || phase.handle !== handle || phase.seq !== seq) return;
      const waitedMs = Math.round(deps.now() - phase.pressedAt);
      if (!listening && waitedMs < loadTimeoutMs) {
        phase = { ...phase, readyTimer: deps.setTimer(onDeadline, readyTimeoutMs) };
        return;
      }
      deps.log?.("quick_prompt.popup_ready_timeout", { seq, listening, ms: waitedMs, busy: isBusy(handle) });
      // A page with a launch under way stays (hidden) so the launch finishes;
      // the idle clock takes it after.
      if (isBusy(handle)) {
        clearTimers();
        if (lastShow?.sent) deps.sendHidden(handle);
        park(handle);
        return;
      }
      destroy("ready-timeout");
    }, readyTimeoutMs);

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
    const readyTimer = armReadyDeadline(handle, seq);
    phase = { kind: "pending", handle, seq, pressedAt, cold, readyTimer };
    lastShow = { seq, projectKey: target.key, sent: false };
    sendLastShow(handle);
  };

  /** Where a press starts: the pick while the project window still shows what it was picked over, else that window's project. */
  const pressTarget = (): QuickPromptTarget<Project, Binding> => {
    const owner = deps.target();
    if (pick && pick.overKey === owner.key) return { ...pick.target, ownerWindowId: owner.ownerWindowId };
    pick = null;
    return owner;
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
      const target = pressTarget();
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
          // A show asked for before the page listened goes now, with the
          // page's full wait from here; a hidden one is not wanted.
          if (phase.kind === "pending") {
            sendLastShow(created);
            deps.clearTimer(phase.readyTimer);
            phase = { ...phase, readyTimer: armReadyDeadline(created, phase.seq) };
          }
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
      showNow(phase.handle, phase, zoomFactor);
    },
    hide,
    /**
     * The person picked a project in the pop-up, whose window session is bound
     * to it now. On screen (or about to be), its page gets a new show and draws
     * that project's box; hidden, the next press does.
     */
    picked(webContentsId: number, target: QuickPromptTarget<Project, Binding>): void {
      const handle = handleOf();
      if (!handle || handle.webContentsId !== webContentsId) return;
      const overKey = deps.target().key;
      pick = target.key === overKey ? null : { target, overKey };
      boundKey = target.key;
      if (phase.kind !== "shown" && phase.kind !== "pending") return;
      const seq = ++seqCounter;
      if (phase.kind === "pending") {
        clearTimers();
        phase = { ...phase, seq, readyTimer: armReadyDeadline(handle, seq) };
      }
      lastShow = { seq, projectKey: target.key, sent: false };
      sendLastShow(handle);
    },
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
