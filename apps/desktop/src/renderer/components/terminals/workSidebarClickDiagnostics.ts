/*
 * TEMPORARY diagnostic for the stuck Work sidebar: while a cloud Mac was
 * starting, clicks on other chats in the sidebar left the same chat open.
 * Remove this file, its call sites in TerminalsPage and the two "…Now" reads
 * it alone uses (`remoteTargetPhaseNow`, `cloudMachineWakesInFlightNow`) once
 * that cause is found and fixed.
 *
 * It writes to the debug log only when something goes wrong: a plain row
 * click whose chat is not the open one about 600 ms later, or a press inside
 * the sidebar that no row took. Ids, tags and counts only: no titles, no text,
 * no paths. No timer runs while nothing waits, and a few events a minute at most.
 */
import { useEffect, useRef, type RefObject } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { logRendererDebugEvent } from "../../lib/debugLog";
import type { PressUndo } from "../../lib/pressActivation";

const CHECK_MS = 600;
const MAX_EVENTS_PER_MINUTE = 4;
// A row's own controls (Snooze, Settle, its menu): they handle the press without a select. The row's face is the select.
const INNER_CONTROL_SELECTOR = "button, a, input, textarea, select, [role='menuitem'], [role='button']:not([data-session-row-action])";

const sentAt: number[] = [];
function mayLog(now: number): boolean {
  while (sentAt.length > 0 && now - sentAt[0]! > 60_000) sentAt.shift();
  if (sentAt.length >= MAX_EVENTS_PER_MINUTE) return false;
  sentAt.push(now);
  return true;
}

/** A short, one-way mark of a key (a binding key can hold a path): two marks match when the keys do. */
export function diagnosticKeyMark(key: string | null | undefined): string | null {
  if (key == null) return null;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * `opened`: the clicked chat is the open one: it is the active item and among
 * the open tabs (an active item outside them shows the first open tab, or the
 * chat held while its machine reconnects).
 */
export type WorkSidebarClickFacts = { activeItemId: string | null; opened: boolean } & Record<string, unknown>;
type ReadFacts = (clickedId: string, binding: OpenProjectBinding | null) => WorkSidebarClickFacts;

/** A diagnostic never breaks the click it watches. */
function safeRead(readFacts: ReadFacts, id: string, binding: OpenProjectBinding | null): WorkSidebarClickFacts | null {
  try {
    return readFacts(id, binding);
  } catch {
    return null;
  }
}

/** This page's sidebar, when it is on screen (another project tab's stays mounted, hidden). */
function shownPane(paneRef: RefObject<HTMLElement | null>): HTMLElement | null {
  const pane = paneRef.current;
  if (!pane || !pane.isConnected) return null;
  if (typeof pane.checkVisibility === "function" && !pane.checkVisibility({ visibilityProperty: true })) return null;
  return pane;
}

function tagOf(element: Element | null | undefined): string | null {
  return element ? element.tagName.toLowerCase() : null;
}

/**
 * Listens while the Work page is shown (`active`), on this page's sidebar
 * (`paneRef`). `afterRowSelect` wraps a sidebar row's select (and its undo,
 * when the press turns into a drag).
 */
export function useWorkSidebarClickDiagnostics(active: boolean, paneRef: RefObject<HTMLElement | null>, readFacts: ReadFacts): {
  afterRowSelect: (id: string, event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } | undefined, binding: OpenProjectBinding | null, undo: void | PressUndo) => void | PressUndo;
} {
  const readRef = useRef(readFacts);
  readRef.current = readFacts;
  const read = (id: string, binding: OpenProjectBinding | null) => safeRead(readRef.current, id, binding);
  const stateRef = useRef<{
    row: { id: string; binding: OpenProjectBinding | null; activeBefore: string | null } | null;
    rowTimer: number | null;
    press: { at: number; facts: Record<string, unknown>; rowId: string | null } | null;
    pressTimer: number | null;
    lastRowSelectAt: number;
  }>({ row: null, rowTimer: null, press: null, pressTimer: null, lastRowSelectAt: 0 });

  useEffect(() => {
    if (!active) return;
    const state = stateRef.current;
    const checkPress = () => {
      state.pressTimer = null;
      const press = state.press;
      state.press = null;
      if (!press || state.lastRowSelectAt >= press.at) return;
      if (!mayLog(Date.now())) return;
      const rowFacts = press.rowId ? safeRead(readRef.current, press.rowId, null) : null;
      logRendererDebugEvent("work.sidebar_press_not_taken", { ...press.facts, ...(rowFacts ? { row: rowFacts } : {}) });
    };
    const dropPress = () => {
      state.press = null;
      if (state.pressTimer != null) window.clearTimeout(state.pressTimer);
      state.pressTimer = null;
    };
    const onPointerDown = (event: PointerEvent) => {
      dropPress();
      if (event.button !== 0 || !event.isPrimary) return;
      const pane = shownPane(paneRef);
      if (!pane) return;
      const rect = pane.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const { clientX: x, clientY: y } = event;
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && pane.contains(target)) {
        const row = target.closest("[data-session-id]");
        // The sidebar's own controls (a header, a filter, the scroll bar) are no row's press.
        if (!row) return;
        // Nor is a row's own control (Snooze, Settle, its menu).
        const control = target.closest(INNER_CONTROL_SELECTOR);
        if (control && row.contains(control)) return;
      }
      const point = document.elementFromPoint(x, y);
      const rowId = point?.closest("[data-session-id]")?.getAttribute("data-session-id") ?? null;
      state.press = {
        at: performance.now(),
        rowId,
        facts: {
          targetTag: tagOf(target),
          targetInSidebar: target ? pane.contains(target) : null,
          pointTag: tagOf(point),
          pointTestId: point?.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
          pointRowId: rowId,
          pointInSidebar: point ? pane.contains(point) : null,
          pointRowDisabled: point?.closest("[data-session-row-action]")?.getAttribute("aria-disabled") === "true",
        },
      };
    };
    // The wait starts at the release: in the board and the Focus grid a row selects on the click, and a long press is no dead click.
    const onPointerUp = (event: PointerEvent) => {
      if (!state.press || !event.isPrimary) return;
      if (state.pressTimer != null) window.clearTimeout(state.pressTimer);
      state.pressTimer = window.setTimeout(checkPress, CHECK_MS);
    };
    // A cancelled press or a drag start is no click.
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", dropPress, true);
    window.addEventListener("dragstart", dropPress, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", dropPress, true);
      window.removeEventListener("dragstart", dropPress, true);
      if (state.pressTimer != null) window.clearTimeout(state.pressTimer);
      if (state.rowTimer != null) window.clearTimeout(state.rowTimer);
      state.pressTimer = null;
      state.rowTimer = null;
      state.press = null;
      state.row = null;
    };
  }, [active, paneRef]);

  const afterRowSelect = (
    id: string,
    event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } | undefined,
    binding: OpenProjectBinding | null,
    undo: void | PressUndo,
  ): void | PressUndo => {
    const state = stateRef.current;
    state.lastRowSelectAt = performance.now();
    if (!active || event?.shiftKey || event?.metaKey || event?.ctrlKey) return undo;
    state.row = { id, binding, activeBefore: read(id, binding)?.activeItemId ?? null };
    if (state.rowTimer != null) window.clearTimeout(state.rowTimer);
    state.rowTimer = window.setTimeout(() => {
      state.rowTimer = null;
      const row = state.row;
      state.row = null;
      if (!row) return;
      const facts = read(row.id, row.binding);
      if (!facts || facts.opened) return;
      if (!mayLog(Date.now())) return;
      logRendererDebugEvent("work.sidebar_click_not_opened", { clickedId: row.id, activeBefore: row.activeBefore, ...facts });
    }, CHECK_MS);
    if (!undo) return undo;
    return () => {
      // The press became a drag: the row was not meant to open.
      if (state.row?.id === id) {
        state.row = null;
        if (state.rowTimer != null) window.clearTimeout(state.rowTimer);
        state.rowTimer = null;
      }
      undo();
    };
  };
  return { afterRowSelect };
}
