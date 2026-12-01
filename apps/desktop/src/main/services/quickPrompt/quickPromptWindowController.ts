/**
 * The quick prompt box's life: made on the first press, hidden after, and
 * destroyed once it has sat hidden for a while. Pure: the Electron window is
 * behind `QuickPromptBoxHandle` (`quickPromptWindow.ts`), so the rules can be
 * checked without one.
 *
 * - No prewarm: nothing exists until the person presses the key.
 * - Shown: one press again, Escape, a send, or a click elsewhere hides it.
 * - Hidden: one timer, and nothing else runs. After `idleDestroyMs` hidden the
 *   window and its renderer process go away; the next press makes a new one.
 * - Never a project window: with no project window left, the box goes too,
 *   so it can never be the window that keeps DAEX running.
 */

export type QuickPromptBounds = { x: number; y: number; width: number; height: number };

/**
 * Why the box is hiding.
 * - `escape`: Escape in the box.
 * - `toggle`: the key pressed again while the box is on screen.
 * - `sent-timeout`: the "Sent" row's few seconds ran out.
 * - `blur`: another window or app took the keyboard (it already has focus).
 * - `open`: "Open in DAEX" (DAEX comes forward right after).
 */
export type QuickPromptHideReason = "escape" | "toggle" | "sent-timeout" | "blur" | "open";

/**
 * Whether a hide may hand the keyboard back to the app the person was in
 * (the macOS `app.hide()` fallback). Only a hide the person asked for while
 * the box was on screen, never a click into another window (it has focus
 * already) or "Open in DAEX" (DAEX is coming forward).
 */
function hideReturnsFocus(reason: QuickPromptHideReason): boolean {
  return reason === "escape" || reason === "toggle" || reason === "sent-timeout";
}

export type QuickPromptBoxHandle = {
  readonly webContentsId: number;
  isDestroyed(): boolean;
  /** Place it, show it in front of the app in use, and give it the keyboard. */
  show(bounds: QuickPromptBounds): void;
  /** `returnFocus`: the hide may hand the keyboard back to the app in use before the press. */
  hide(options: { returnFocus: boolean }): void;
  resize(height: number): void;
  destroy(): void;
};

export type QuickPromptBoxEvents = {
  /** The page has painted once; a box made by a press shows now. */
  onReady: () => void;
  /** Another window or app took the keyboard. */
  onBlur: () => void;
  /** The window came on screen, by this controller or not. */
  onShown: () => void;
  /** The window closed or its renderer died. */
  onGone: () => void;
};

export type QuickPromptWindowControllerDeps = {
  create: (events: QuickPromptBoxEvents) => QuickPromptBoxHandle;
  /** Where the box goes now: the display under the pointer, at this height. */
  placement: (height: number) => QuickPromptBounds;
  /** How many project windows are open (never counting the box). */
  projectWindowCount: () => number;
  /** Tell the box's page it is on screen again (it reads where to send). */
  notifyShown: (webContentsId: number) => void;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  now: () => number;
  log?: (event: string, fields: Record<string, unknown>) => void;
  idleDestroyMs?: number;
  initialHeight?: number;
};

export const QUICK_PROMPT_IDLE_DESTROY_MS = 10 * 60_000;

type Phase =
  | { kind: "none" }
  | { kind: "loading"; handle: QuickPromptBoxHandle; showWhenReady: boolean; pressedAt: number }
  | { kind: "shown"; handle: QuickPromptBoxHandle }
  | { kind: "hidden"; handle: QuickPromptBoxHandle; idleTimer: unknown };

type QuickPromptPressOutcome = "opening" | "shown" | "hidden" | "no-window";

export function createQuickPromptWindowController(deps: QuickPromptWindowControllerDeps) {
  const idleDestroyMs = deps.idleDestroyMs ?? QUICK_PROMPT_IDLE_DESTROY_MS;
  let phase: Phase = { kind: "none" };
  let height = deps.initialHeight ?? 160;
  /**
   * The page whose own dialog (attach files) has the keyboard: a blur of that
   * box is not the person leaving. Kept per page, so a box that went away
   * with its dialog up never leaves the next box unable to hide on a blur.
   */
  let heldBy: number | null = null;

  const handleOf = (): QuickPromptBoxHandle | null => (phase.kind === "none" ? null : phase.handle);

  const clearIdle = (): void => {
    if (phase.kind === "hidden") deps.clearTimer(phase.idleTimer);
  };

  const showNow = (handle: QuickPromptBoxHandle, pressedAt: number, cold: boolean): void => {
    // The phase first: the window's own "show" event (`onShown`) then finds it shown.
    phase = { kind: "shown", handle };
    handle.show(deps.placement(height));
    deps.notifyShown(handle.webContentsId);
    deps.log?.("quick_prompt.box_shown", { cold, ms: Math.max(0, Math.round(deps.now() - pressedAt)) });
  };

  const destroy = (reason: string): void => {
    const handle = handleOf();
    clearIdle();
    phase = { kind: "none" };
    heldBy = null;
    if (handle && !handle.isDestroyed()) handle.destroy();
    if (handle) deps.log?.("quick_prompt.box_destroyed", { reason });
  };

  /** Off screen, on the idle clock. */
  const park = (handle: QuickPromptBoxHandle): void => {
    const idleTimer = deps.setTimer(() => {
      if (phase.kind === "hidden" && phase.handle === handle) destroy("idle");
    }, idleDestroyMs);
    phase = { kind: "hidden", handle, idleTimer };
  };

  const hide = (reason: QuickPromptHideReason): void => {
    if (phase.kind === "loading") {
      // Pressed again before the page painted: it is not wanted after all.
      phase = { ...phase, showWhenReady: false };
      return;
    }
    if (phase.kind !== "shown") return;
    const handle = phase.handle;
    handle.hide({ returnFocus: hideReturnsFocus(reason) });
    park(handle);
  };

  const onGone = (handle: QuickPromptBoxHandle): void => {
    if (handleOf() !== handle) return;
    clearIdle();
    phase = { kind: "none" };
    heldBy = null;
    deps.log?.("quick_prompt.box_destroyed", { reason: "gone" });
  };

  /**
   * The window came on screen while this thought it was hidden or loading
   * (something else showed it). Take it as shown, so Escape, a click
   * elsewhere and the key hide it again.
   */
  const onShownBehindBack = (handle: QuickPromptBoxHandle): void => {
    if (handleOf() !== handle || phase.kind === "shown") return;
    clearIdle();
    phase = { kind: "shown", handle };
    deps.notifyShown(handle.webContentsId);
  };

  return {
    /** The key was pressed. */
    press(): QuickPromptPressOutcome {
      const pressedAt = deps.now();
      if (phase.kind === "shown") {
        hide("toggle");
        return "hidden";
      }
      if (phase.kind === "loading") {
        if (phase.showWhenReady) {
          hide("toggle");
          return "hidden";
        }
        phase = { ...phase, showWhenReady: true, pressedAt };
        return "opening";
      }
      if (deps.projectWindowCount() === 0) return "no-window";
      if (phase.kind === "hidden" && !phase.handle.isDestroyed()) {
        clearIdle();
        showNow(phase.handle, pressedAt, false);
        return "shown";
      }
      let created: QuickPromptBoxHandle | null = null;
      created = deps.create({
        onReady: () => {
          if (phase.kind !== "loading" || phase.handle !== created) return;
          // Made, then not wanted: it never showed, so it only waits on the idle clock.
          if (!phase.showWhenReady) park(phase.handle);
          else showNow(phase.handle, phase.pressedAt, true);
        },
        onBlur: () => {
          if (created && heldBy !== created.webContentsId && phase.kind === "shown" && phase.handle === created) hide("blur");
        },
        onShown: () => {
          if (created) onShownBehindBack(created);
        },
        onGone: () => {
          if (created) onGone(created);
        },
      });
      phase = { kind: "loading", handle: created, showWhenReady: true, pressedAt };
      return "opening";
    },
    hide,
    /** While on, that box's page losing the keyboard does not hide it (its own file dialog is up). */
    holdOpen(webContentsId: number, on: boolean): void {
      if (on) heldBy = webContentsId;
      else if (heldBy === webContentsId) heldBy = null;
    },
    /** The page's content height changed. */
    setHeight(next: number): void {
      height = next;
      if (phase.kind === "shown") phase.handle.resize(next);
    },
    /** A project window closed: with none left, the box goes too. */
    projectWindowsChanged(): void {
      if (deps.projectWindowCount() === 0) destroy("no-project-window");
    },
    /** True for the box's own page: only it may use the box's channels. */
    ownsWebContents(webContentsId: number): boolean {
      const handle = handleOf();
      return handle != null && !handle.isDestroyed() && handle.webContentsId === webContentsId;
    },
    dispose(): void {
      destroy("quit");
    },
  };
}

/** The box's place on one display's work area: centred, a fifth of the way down. */
export function quickPromptBoxBounds(
  workArea: QuickPromptBounds,
  size: { width: number; height: number },
): QuickPromptBounds {
  const width = Math.min(size.width, Math.max(240, workArea.width - 32));
  const height = Math.min(size.height, Math.max(80, workArea.height - 32));
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + Math.max(16, workArea.height * 0.2)),
    width: Math.round(width),
    height: Math.round(height),
  };
}
