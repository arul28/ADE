import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isInParkedSurface } from "../../lib/parkedSurface";
import { revealVirtualizedSessionPlaceholder } from "../terminals/SessionListVirtualizer";
import type { KeybindingsSnapshot } from "../../../shared/types";
import { eventMatchesBinding, getEffectiveBinding } from "../../lib/keybindings";
import { caretChordIsClaimed, keyChordIsClaimed } from "../../lib/keyboardClaims";
import { useLatestCallback } from "../../lib/stableIdentity";
import { isImeComposing } from "../../lib/imeComposition";

/**
 * The Work page's shortcuts: a short list of ⌘-chords, one per action, each
 * declared in `shared/keybindings.ts` so a rebind reaches every surface that
 * reads the same id.
 *
 * | Keys | Does |
 * |---|---|
 * | `⌘↑` / `⌘↓` | previous / next chat in the visible list, wrapping at the ends |
 * | `⌘I` | jump into the prompt box — press it again to leave |
 * | `⌘⇧A` | the chat's actions and progress drawer |
 * | `⌘⇧N` | new chat |
 * | `⌘T` | open or close the tools pane |
 * | `Esc` | back out (close the tools pane) |
 * | `?` | this list, whenever you are not typing |
 *
 * Nothing here is an unmodified letter, so the composer and every terminal keep
 * their keys. A chord fires while a text field has focus — that is what makes
 * it fast — with one exception: `⌘↑`/`⌘↓` are caret movement inside a text
 * field or a terminal, so they are skipped there and work everywhere else.
 *
 * **The page moves by acting on the control, not by re-running its action.**
 * Moving the selection clicks the row element, because the row's own activation
 * carries what a click means here: the range/toggle modifiers, and — for a row
 * whose session lives on another machine — the runtime pin that keeps later
 * commands on that machine. A key path that called the selection callback with
 * a bare id would silently lose both.
 */

export type WorkShortcutArgs = {
  /** False when the Work route is not the front route (the page stays mounted). */
  active: boolean;
  keybindings: KeybindingsSnapshot | null;
  selectedSessionId: string | null;
  onNewChat: () => void;
  /** Open the tools pane when it is closed, close it when it is open. */
  onToggleTools: () => void;
  toolsAvailable?: boolean;
  onCloseTools: () => void;
  /** Read at press time; the DOM is not the source of truth for "is the pane open". */
  toolsOpen: () => boolean;
};

export type WorkShortcuts = {
  /** The `?` sheet, rendered by the page. */
  keysOpen: boolean;
  setKeysOpen: (open: boolean) => void;
};

/** The shortcut ids this page reads, with the fallback the registry ships. */
export const WORK_SHORTCUT_FALLBACKS = {
  nextChat: { id: "work.chat.next", fallback: "Mod+ArrowDown" },
  prevChat: { id: "work.chat.prev", fallback: "Mod+ArrowUp" },
  focusComposer: { id: "work.chat.focusComposer", fallback: "Mod+I" },
  chatActions: { id: "work.chat.actions", fallback: "Mod+Shift+A" },
  newChat: { id: "work.chat.new", fallback: "Mod+Shift+N" },
  toggleTools: { id: "work.tools.toggle", fallback: "Mod+T" },
} as const;

/** The pane's own Escape binding (declared with the rest of the Work scope). */
export const WORK_TOOLS_BACK_BINDING = { id: "work.tools.picker", fallback: "Escape" };

type WorkBindings = {
  nextChat: string;
  prevChat: string;
  focusComposer: string;
  chatActions: string;
  newChat: string;
  toggleTools: string;
  back: string;
};

type BindingSpec = { id: string; fallback: string };

function resolve(snapshot: KeybindingsSnapshot | null, spec: BindingSpec): string {
  return getEffectiveBinding(snapshot, spec.id, spec.fallback);
}

function readWorkBindings(snapshot: KeybindingsSnapshot | null): WorkBindings {
  return {
    nextChat: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.nextChat),
    prevChat: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.prevChat),
    focusComposer: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.focusComposer),
    chatActions: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.chatActions),
    newChat: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.newChat),
    toggleTools: resolve(snapshot, WORK_SHORTCUT_FALLBACKS.toggleTools),
    back: resolve(snapshot, WORK_TOOLS_BACK_BINDING),
  };
}

type WorkSessionShortcutTarget = {
  sessionId: string;
  row: HTMLElement | null;
  placeholder: HTMLElement | null;
};

/**
 * Visible list rows — including off-screen sessions represented by virtualized
 * chunk placeholders (`[data-virtual-session-ids]`) — in the exact order the
 * page shows them, so Previous/Next shortcuts wrap across the full list.
 */
function visibleWorkSessionTargets(root: ParentNode = document): WorkSessionShortcutTarget[] {
  const nodes = Array.from(
    root.querySelectorAll<HTMLElement>("[data-session-row][data-session-id], [data-virtual-session-ids]"),
  );
  const targets: WorkSessionShortcutTarget[] = [];
  for (const node of nodes) {
    if (isInParkedSurface(node) || node.getClientRects().length === 0) continue;
    const virtualIds = node.getAttribute("data-virtual-session-ids");
    if (virtualIds) {
      for (const sessionId of virtualIds.split("\n")) {
        if (sessionId) targets.push({ sessionId, row: null, placeholder: node });
      }
      continue;
    }
    const sessionId = node.getAttribute("data-session-id");
    if (sessionId) targets.push({ sessionId, row: node, placeholder: null });
  }
  return targets;
}

/**
 * Put the caret back where a person types: the chat's prompt box, or the
 * terminal's own input for a CLI session.
 *
 * Retried across frames because the target often mounts in response to the same
 * keystroke (`⌘⇧N` opens a draft, a session switch swaps the pane).
 */
export function focusWorkInputSoon(attempts = 30): void {
  let remaining = attempts;
  const tick = () => {
    const target = findWorkInputIn(document);
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
    remaining -= 1;
    if (remaining > 0) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * Opens a new draft (`open`) and gives its prompt box the keyboard in the same
 * task. The draft renders synchronously, so its box is in the page when
 * `open` returns. A key the person typed while the draft rendered then goes
 * to the new box: a focus on the next frame came after that key, which went to
 * the chat that just left. If the box is not there yet, the frame retry of
 * `focusWorkInputSoon` takes over.
 */
export function openDraftAndFocusWorkInput(open: () => void): void {
  flushSync(open);
  const target = findWorkInputIn(document);
  if (target) target.focus({ preventScroll: true });
  else focusWorkInputSoon();
}

/** The window's last pointer press or key press, for "did a click cause this?". */
let lastWorkInput: { kind: "pointer" | "key"; at: number } | null = null;
let workInputTrackerInstalled = false;
/**
 * The first Work view of the window gives the prompt box the keyboard once,
 * within a few seconds; a chat the restore selects meanwhile carries it on.
 * `done` means the person put the keyboard somewhere else. `focused` names the
 * chat and the view layer that got it: a relaunch shows the new-chat draft
 * until the session list has the remembered chat, then swaps in the chat
 * itself, and that swap (same chat, new layer) carries the keyboard on too.
 */
let launchPromptFocus: {
  until: number;
  done: boolean;
  focused: { chatKey: string | null; layerKey: string | null } | null;
} | null = null;
/**
 * A chat that a send from the new-chat box opened while its prompt box held
 * the keyboard (`noteSentDraftKeepsKeyboard`). The box leaves the screen with
 * the send, so its focus goes nowhere; the chat's own prompt box takes it on.
 */
let sentDraftPromptFocus: { chatKey: string; until: number } | null = null;
/** A chat switch this soon after a pointer press counts as made by the pointer. */
const POINTER_SWITCH_WINDOW_MS = 1_000;
/** How long the opened chat may take to show its prompt box after the send. */
const SENT_DRAFT_PROMPT_FOCUS_WAIT_MS = 3_000;
const LAUNCH_PROMPT_FOCUS_WAIT_MS = 5_000;
const POINTER_PROMPT_FOCUS_WAIT_MS = 1_000;

function installWorkInputTracker(): void {
  if (workInputTrackerInstalled || typeof window === "undefined") return;
  workInputTrackerInstalled = true;
  const note = (kind: "pointer" | "key") => () => {
    lastWorkInput = { kind, at: performance.now() };
  };
  window.addEventListener("pointerdown", note("pointer"), { capture: true, passive: true });
  window.addEventListener("keydown", note("key"), { capture: true, passive: true });
}

function isEditableElement(element: Element): boolean {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    return true;
  }
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  return element.closest(".xterm") != null;
}

/**
 * Whether the keyboard is somewhere the prompt box may take it from: nowhere
 * (the page body), or a control the person clicked. Never from a field, a
 * terminal, a dialog or menu, a keyboard-focused control (Tab, arrows), or a
 * text selection.
 */
function promptBoxMayTakeFocus(): boolean {
  const selection = window.getSelection?.();
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) return false;
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  // A field in a layer that is leaving (inert) takes no keys: nobody holds the keyboard.
  if (active.closest("[inert]")) return true;
  if (isEditableElement(active)) return false;
  if (active.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [aria-modal='true']")) {
    return false;
  }
  try {
    if (active.matches(":focus-visible")) return false;
  } catch {
    // An engine without `:focus-visible`: treat the control as clicked.
  }
  return true;
}

function findWorkInputIn(root: ParentNode): HTMLElement | null {
  for (const selector of ["[data-chat-composer-text]", ".xterm textarea"]) {
    for (const element of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      if (isInParkedSurface(element)) continue;
      if (element.getClientRects().length > 0) return element;
    }
  }
  return null;
}

/**
 * The new-chat box sent its prompt and opens `chatKey` now. When the box's
 * prompt held the keyboard, the chat's prompt box takes it as soon as it
 * shows, so the person keeps typing where they were. Call before the switch.
 */
export function noteSentDraftKeepsKeyboard(chatKey: string, draftRoot: Element | null): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!active || !draftRoot?.contains(active) || !active.closest("[data-chat-composer-text]")) return;
  sentDraftPromptFocus = { chatKey, until: performance.now() + SENT_DRAFT_PROMPT_FOCUS_WAIT_MS };
}

/**
 * Gives the visible prompt box (or the CLI terminal) in `root` the keyboard
 * once the Work view shows a chat after launch, after a send from the new-chat
 * box opens it, and after a pointer click switches the chat. Any other switch
 * made with the keyboard keeps the focus where it is, and nothing takes the
 * focus from a field, a dialog or a selection.
 * `layerKey` names the view layer that shows the chat (the draft, a single
 * chat): at launch the keyboard follows the chat from the draft to its own
 * layer when the restore swaps them.
 */
export function useWorkInputFocusOnChatSwitch(
  rootRef: { readonly current: HTMLElement | null },
  chatKey: string | null,
  active: boolean,
  layerKey: string | null = null,
): void {
  const previousKeyRef = useRef<{ key: string | null } | null>(null);
  useEffect(() => {
    installWorkInputTracker();
  }, []);
  useEffect(() => {
    if (!active) return;
    const previous = previousKeyRef.current;
    previousKeyRef.current = { key: chatKey };
    const now = performance.now();
    launchPromptFocus ??= { until: now + LAUNCH_PROMPT_FOCUS_WAIT_MS, done: false, focused: null };
    const launch = launchPromptFocus;
    const launchPending = !launch.done && now < launch.until && (
      launch.focused == null
      || (launch.focused.chatKey === chatKey && launch.focused.layerKey !== layerKey)
    );
    const sent = sentDraftPromptFocus;
    const sendPending = sent != null && sent.chatKey === chatKey && now < sent.until;
    let deadline: number;
    if (launchPending) {
      deadline = launch.until;
    } else if (sendPending) {
      deadline = sent.until;
    } else if (
      previous
      && previous.key !== chatKey
      && lastWorkInput?.kind === "pointer"
      && now - lastWorkInput.at <= POINTER_SWITCH_WINDOW_MS
    ) {
      deadline = now + POINTER_PROMPT_FOCUS_WAIT_MS;
    } else {
      return;
    }
    let frame = 0;
    const tick = () => {
      frame = 0;
      if (!promptBoxMayTakeFocus()) {
        // The person put the keyboard somewhere first: launch focus is over.
        if (launchPending) launch.done = true;
        // The new-chat box can stay on screen until the session list has the
        // chat, with its prompt box still holding the keyboard. The keyboard
        // moves on when that box leaves (the layer changes and this runs again).
        const stillInPromptBox = document.activeElement?.closest("[data-chat-composer-text]") != null
          && rootRef.current?.contains(document.activeElement) === true;
        if (sendPending && sentDraftPromptFocus === sent && !stillInPromptBox) sentDraftPromptFocus = null;
        return;
      }
      const root = rootRef.current;
      const target = root ? findWorkInputIn(root) : null;
      if (target) {
        target.focus({ preventScroll: true });
        if (launchPending) launch.focused = { chatKey, layerKey };
        if (sendPending && sentDraftPromptFocus === sent) sentDraftPromptFocus = null;
        return;
      }
      if (performance.now() < deadline) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [active, chatKey, layerKey, rootRef]);
}

/** Put the keyboard inside the tools pane once it is on screen. */
export function focusWorkToolsPaneSoon(attempts = 30): void {
  let remaining = attempts;
  const tick = () => {
    const pane = document.querySelector<HTMLElement>("[data-work-tools-pane]");
    if (pane) {
      pane.focus({ preventScroll: true });
      return;
    }
    remaining -= 1;
    if (remaining > 0) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * A chord that leaves a text field commits what is there first.
 *
 * Blur is enough for every control ADE uses — the composer keeps its draft on
 * blur — and it keeps the caret from being pulled out mid-word.
 */
function finishCurrentEdit(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

/**
 * True when the caret is already in the thing `⌘I` would focus: the chat's
 * prompt box, or a terminal's own input. `⌘I` then means "leave", so the chord
 * toggles the same way `⌘T` and `?` do.
 */
export function promptBoxHasCaret(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return active.matches("[data-chat-composer-text], .xterm textarea");
}

/**
 * Move the highlight through the session list by pressing the row.
 *
 * `[data-session-row]` is the drag wrapper; the control that selects is the
 * row face inside it (`[data-session-row-action]`). Pressing the face is what
 * carries the click's range/toggle modifiers and, for a session whose machine
 * is not this tab's, the runtime pin that keeps later commands on the owning
 * machine. Scrolling first keeps the next row on screen.
 */
function pressSessionRow(row: HTMLElement): void {
  const face = row.querySelector<HTMLElement>("[data-session-row-action]");
  if (!face) return;
  row.scrollIntoView({ block: "nearest" });
  face.click();
}

export function useWorkShortcuts(args: WorkShortcutArgs): WorkShortcuts {
  const [keysOpen, setKeysOpen] = useState(false);
  // Read inside the key handler, which must not wait for a render.
  const keysOpenRef = useRef(false);
  keysOpenRef.current = keysOpen;

  const selectedSessionId = useLatestCallback(() => args.selectedSessionId);
  const onNewChat = useLatestCallback(args.onNewChat);
  const onToggleTools = useLatestCallback(args.onToggleTools);
  const onCloseTools = useLatestCallback(args.onCloseTools);
  const toolsOpen = useLatestCallback(args.toolsOpen);
  const keybindings = useLatestCallback(() => args.keybindings);

  const moveSession = useCallback((direction: 1 | -1) => {
    const targets = visibleWorkSessionTargets();
    if (targets.length === 0) return;
    const currentId = selectedSessionId();
    const currentIndex = targets.findIndex((target) => target.sessionId === currentId);
    // Wraps at both ends, like switching browser tabs: past the last chat is
    // the first, before the first is the last.
    const nextIndex = currentIndex < 0
      ? (direction > 0 ? 0 : targets.length - 1)
      : (currentIndex + direction + targets.length) % targets.length;
    const nextTarget = targets[nextIndex];
    if (!nextTarget) return;
    if (nextTarget.row) {
      pressSessionRow(nextTarget.row);
      return;
    }
    if (nextTarget.placeholder && revealVirtualizedSessionPlaceholder(nextTarget.placeholder)) {
      const mountedRow = Array.from(
        nextTarget.placeholder.querySelectorAll<HTMLElement>("[data-session-row][data-session-id]"),
      ).find((row) => row.getAttribute("data-session-id") === nextTarget.sessionId);
      if (mountedRow) pressSessionRow(mountedRow);
    }
  }, [selectedSessionId]);

  const openChatActions = useLatestCallback(() => {
    // The drawer's state lives inside `AgentChatPane`; this event is its own
    // documented entry point (transcript affordances open it the same way).
    const sessionId = selectedSessionId();
    window.dispatchEvent(new CustomEvent("ade:chat:open-info", {
      detail: sessionId ? { sessionId } : {},
    }));
  });

  const toggleToolsPane = useLatestCallback(() => {
    const wasOpen = toolsOpen();
    if (wasOpen) onCloseTools();
    else onToggleTools();
    if (!wasOpen) focusWorkToolsPaneSoon();
  });

  const backOut = useLatestCallback(() => {
    if (toolsOpen()) onCloseTools();
  });

  // The bindings are read at press time, not captured at mount, so a rebind
  // takes effect without a reload.
  const bindings = useRef<WorkBindings>(readWorkBindings(null));
  bindings.current = readWorkBindings(keybindings());

  useEffect(() => {
    if (!args.active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return;
      const keys = bindings.current;
      const caretFree = !caretChordIsClaimed(event.target);

      // `?` toggles: it opens the sheet, and — decided before the modal rule
      // below, or the open sheet would own the very key that closes it — it
      // closes the sheet again. Every other modal keeps its keys, because only
      // our own sheet answers to `?`.
      if (event.key === "?" && !event.repeat && caretFree && keysOpenRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setKeysOpen(false);
        return;
      }
      if (keyChordIsClaimed(event.target)) return;

      if (eventMatchesBinding(event, keys.nextChat)) {
        if (!caretFree) return;
        event.preventDefault();
        event.stopPropagation();
        moveSession(1);
        return;
      }
      if (eventMatchesBinding(event, keys.prevChat)) {
        if (!caretFree) return;
        event.preventDefault();
        event.stopPropagation();
        moveSession(-1);
        return;
      }
      if (eventMatchesBinding(event, keys.focusComposer)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        // The chord toggles: the caret is already there → leave the box (the
        // page gets the keyboard back); otherwise go to it.
        const leaving = promptBoxHasCaret();
        finishCurrentEdit();
        if (!leaving) focusWorkInputSoon();
        return;
      }
      if (eventMatchesBinding(event, keys.chatActions)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openChatActions();
        return;
      }
      if (eventMatchesBinding(event, keys.newChat)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openDraftAndFocusWorkInput(onNewChat);
        return;
      }
      if (eventMatchesBinding(event, keys.toggleTools)) {
        if (args.toolsAvailable === false) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        toggleToolsPane();
        return;
      }
      // `?` is a character first: a typable field or a terminal keeps it, which
      // is why this one asks about focus before anything else.
      if (event.key === "?") {
        if (!caretFree || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        setKeysOpen(true);
        return;
      }
      // The pane's own Escape handler answers first when focus is inside it;
      // reaching this point means focus was elsewhere, so this is "back out".
      if (eventMatchesBinding(event, keys.back)) {
        if (!toolsOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        backOut();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    args.active,
    args.toolsAvailable,
    backOut,
    moveSession,
    onNewChat,
    openChatActions,
    toggleToolsPane,
    toolsOpen,
  ]);

  // The page stays mounted off-route; leave nothing open behind the route change.
  useEffect(() => {
    if (args.active) return;
    setKeysOpen(false);
  }, [args.active]);

  return useMemo(() => ({ keysOpen, setKeysOpen }), [keysOpen]);
}
