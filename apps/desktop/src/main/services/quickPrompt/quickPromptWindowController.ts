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

export type QuickPromptBoxHandle = {
  readonly webContentsId: number;
  isDestroyed(): boolean;
  /** Place it, show it in front of the app in use, and give it the keyboard. */
  show(bounds: QuickPromptBounds): void;
  hide(): void;
  resize(height: number): void;
  destroy(): void;
};

export type QuickPromptBoxEvents = {
  /** The page has painted once; a box made by a press shows now. */
  onReady: () => void;
  /** Another window or app took the keyboard. */
  onBlur: () => void;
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

export type QuickPromptPressOutcome = "opening" | "shown" | "hidden" | "no-window";

export function createQuickPromptWindowController(deps: QuickPromptWindowControllerDeps) {
  const idleDestroyMs = deps.idleDestroyMs ?? QUICK_PROMPT_IDLE_DESTROY_MS;
  let phase: Phase = { kind: "none" };
  let height = deps.initialHeight ?? 160;
  /** A dialog the box opened (attach files) has the keyboard: a blur is not the person leaving. */
  let held = false;

  const handleOf = (): QuickPromptBoxHandle | null => (phase.kind === "none" ? null : phase.handle);

  const clearIdle = (): void => {
    if (phase.kind === "hidden") deps.clearTimer(phase.idleTimer);
  };

  const showNow = (handle: QuickPromptBoxHandle, pressedAt: number, cold: boolean): void => {
    handle.show(deps.placement(height));
    phase = { kind: "shown", handle };
    deps.notifyShown(handle.webContentsId);
    deps.log?.("quick_prompt.box_shown", { cold, ms: Math.max(0, Math.round(deps.now() - pressedAt)) });
  };

  const destroy = (reason: string): void => {
    const handle = handleOf();
    clearIdle();
    phase = { kind: "none" };
    if (handle && !handle.isDestroyed()) handle.destroy();
    if (handle) deps.log?.("quick_prompt.box_destroyed", { reason });
  };

  const hide = (): void => {
    if (phase.kind === "loading") {
      // Pressed again before the page painted: it is not wanted after all.
      phase = { ...phase, showWhenReady: false };
      return;
    }
    if (phase.kind !== "shown") return;
    const handle = phase.handle;
    handle.hide();
    const idleTimer = deps.setTimer(() => {
      if (phase.kind === "hidden" && phase.handle === handle) destroy("idle");
    }, idleDestroyMs);
    phase = { kind: "hidden", handle, idleTimer };
  };

  const onGone = (handle: QuickPromptBoxHandle): void => {
    if (handleOf() !== handle) return;
    clearIdle();
    phase = { kind: "none" };
    deps.log?.("quick_prompt.box_destroyed", { reason: "gone" });
  };

  return {
    /** The key was pressed (or Settings asked to show it). */
    press(): QuickPromptPressOutcome {
      const pressedAt = deps.now();
      if (phase.kind === "shown") {
        hide();
        return "hidden";
      }
      if (phase.kind === "loading") {
        if (phase.showWhenReady) {
          hide();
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
          if (!phase.showWhenReady) {
            // Made, then not wanted: keep it hidden on the idle clock.
            const handle = phase.handle;
            phase = { kind: "shown", handle };
            hide();
            return;
          }
          showNow(phase.handle, phase.pressedAt, true);
        },
        onBlur: () => {
          if (!held && phase.kind === "shown" && phase.handle === created) hide();
        },
        onGone: () => {
          if (created) onGone(created);
        },
      });
      phase = { kind: "loading", handle: created, showWhenReady: true, pressedAt };
      return "opening";
    },
    hide,
    /** While true, losing the keyboard does not hide the box (its own file dialog is up). */
    holdOpen(on: boolean): void {
      held = on;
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
    isVisible(): boolean {
      return phase.kind === "shown";
    },
    /** True for the box's own page: only it may use the box's channels. */
    ownsWebContents(webContentsId: number): boolean {
      const handle = handleOf();
      return handle != null && !handle.isDestroyed() && handle.webContentsId === webContentsId;
    },
    webContentsId(): number | null {
      const handle = handleOf();
      return handle && !handle.isDestroyed() ? handle.webContentsId : null;
    },
    phase(): Phase["kind"] {
      return phase.kind;
    },
    dispose(): void {
      destroy("quit");
    },
  };
}

export type QuickPromptWindowController = ReturnType<typeof createQuickPromptWindowController>;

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
