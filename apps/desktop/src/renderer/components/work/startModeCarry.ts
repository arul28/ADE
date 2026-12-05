import { useLayoutEffect, type RefObject } from "react";
import type { AgentChatPaneComposerHandle } from "../chat/AgentChatPane";
import { findDraftComposerHandoffElement, prefersReducedMotion } from "../chat/launch/chatLaunchDock";
import { isInParkedSurface } from "../../lib/parkedSurface";
import { slideStartModeThumb } from "./startModeThumb";
import "./startMode.css";

/**
 * The start switch (Chat | CLI | scout) changes the page under one prompt box:
 * the new-chat page has it in the middle, the scout's chat has it at the
 * bottom. This moves the box and all it holds from one page to the other.
 *
 * The browser's view transition does the motion. It holds a picture of the old
 * page while React draws the new one, and only then moves and fades the
 * pictures on the GPU. So no page work runs while something moves.
 *
 * The draft leaves the old box only when the new one is there to take it, so
 * a scout that is still waking (or away) never costs the person their work.
 */
export type StartModePage = "draft" | "scout";

type Carry = {
  projectKey: string | null;
  to: StartModePage;
  from: AgentChatPaneComposerHandle | null;
  expires: number;
  /** The new page is drawn; `box` is its prompt box, when it has one. */
  arrived: (root: Element | null, box: Element | null) => void;
};

/** How long the old page's picture may wait for the new page. */
const HOLD_MS = 350;
const GIVE_UP_MS = 20_000;
const GLIDE_MS = 340;
const GLIDE_EASING = "cubic-bezier(0.3, 0, 0.1, 1)";
const BOX_NAME = "ade-start-box";
const CARD_NAME = "ade-start-card";

let pending: Carry | null = null;

function clearPendingCarry(carry: Carry): void {
  if (pending !== carry) return;
  window.clearTimeout(carry.expires);
  pending = null;
}
/** The motion on screen: its end must not clear the marks of one that took over. */
let playing: { parts: Part[] } | null = null;

type Part = [name: string, element: Element | null | undefined];

/** The cards around the new-chat page's prompt box, from the top: each one moves by itself. */
function cardsOf(root: Element | null): Part[] {
  return [...(root?.querySelectorAll('[data-start-content] [data-draft-depart="fade"]') ?? [])]
    .filter((card) => card.getBoundingClientRect().height > 0)
    .map((card, i) => [`${CARD_NAME}-${i + 1}`, card]);
}

/** What moves or fades by itself, with its name in startMode.css. */
function partsOf(page: StartModePage, root: Element | null, box: Element | null): Part[] {
  return [
    ...(page === "scout"
      ? [["ade-start-scout", root?.closest(".ade-project-page")], ["ade-start-talk", root?.querySelector(".ade-cto-stage")]] satisfies Part[]
      : [["ade-start-draft", root?.querySelector("[data-start-content]")]] satisfies Part[]),
    ["ade-start-switch", root?.querySelector("[data-onboarding-anchor='draft-mode-switch']")],
    [BOX_NAME, box],
    // The scout's page would cover a notice while it fades in.
    ["ade-start-notices", document.querySelector("[data-ade-toast-viewport]")],
  ];
}

function nameParts(parts: Part[], on: boolean): void {
  for (const [name, element] of parts) {
    if (!(element instanceof HTMLElement)) continue;
    if (on) element.style.setProperty("view-transition-name", name);
    else element.style.removeProperty("view-transition-name");
    if (!name.startsWith(CARD_NAME)) continue;
    if (on) element.style.setProperty("view-transition-class", CARD_NAME);
    else element.style.removeProperty("view-transition-class");
  }
}

/** The visible box: its wrapper is wider on the scout's page. */
function visibleBox(wrapper: Element | null): HTMLElement | null {
  return wrapper?.querySelector<HTMLElement>("[data-chat-composer-mode]") ?? null;
}

/** Where the box is drawn now: mid-glide, a fast second click turns it around there. */
function boxOnScreen(box: HTMLElement | null): DOMRect | null {
  const rect = box?.getBoundingClientRect() ?? null;
  if (!rect || !playing) return rect;
  const transform = getComputedStyle(document.documentElement, `::view-transition-group(${BOX_NAME})`).transform;
  if (!transform || transform === "none") return rect;
  const { m41, m42 } = new DOMMatrixReadOnly(transform);
  return new DOMRect(m41, m42, rect.width, rect.height);
}

/**
 * The box's two pictures keep their own size (the pages draw it at different
 * widths) and share its left edge, so the typed words stay one line of text.
 * Its right edge opens or closes to the new width on the way.
 */
function glideBox(from: DOMRect, at: DOMRect, radius: string): void {
  const root = document.documentElement;
  const timing = { duration: GLIDE_MS, easing: GLIDE_EASING, fill: "both" as const };
  const clip = (own: number, shown: number) => `inset(0 ${Math.max(0, own - shown)}px 0 0 round ${radius})`;
  const move = (part: string, frames: Keyframe[]) =>
    root.animate(frames, { ...timing, pseudoElement: `::view-transition-${part}(${BOX_NAME})` });
  move("group", [from, at].map((rect) => ({ transform: `translate(${rect.left}px, ${rect.top}px)` })));
  if (Math.abs(from.width - at.width) < 1) return;
  move("old", [from, at].map((rect) => ({ clipPath: clip(from.width, rect.width) })));
  move("new", [from, at].map((rect) => ({ clipPath: clip(at.width, rect.width) })));
}

// This switch is a local compositor transition. The send handoff also checks
// machine-wide resource usage, which includes running chats and terminals.
function canAnimateStartModeSwitch(): boolean {
  return typeof document.startViewTransition === "function"
    && document.visibilityState !== "hidden"
    && document.documentElement.dataset.motion !== "reduced"
    && !prefersReducedMotion();
}

let rehearsed = false;

/**
 * The first view transition on a computer freezes for about 250 ms while the
 * GPU builds its programs (it keeps them on disk afterwards). This plays one
 * over an unchanged page, which nobody sees, so the first real switch is smooth.
 */
export function rehearseStartModeSwitch(root: Element | null): void {
  const box = visibleBox(findDraftComposerHandoffElement(root));
  if (rehearsed || playing || !box || !canAnimateStartModeSwitch()) return;
  rehearsed = true;
  const run = { parts: partsOf("draft", root, box) };
  playing = run;
  nameParts(run.parts, true);
  const at = box.getBoundingClientRect();
  const transition = document.startViewTransition({ update: () => {}, types: ["ade-start-rehearsal"] });
  transition.ready.then(() => {
    glideBox(at, new DOMRect(at.left, at.top, at.width - 1, at.height), getComputedStyle(box).borderTopLeftRadius);
  }).catch(() => {});
  transition.finished.catch(() => {}).finally(() => {
    if (playing !== run) return;
    nameParts(run.parts, false);
    playing = null;
  });
}

/** Leaves this page for `to`. `go` starts the navigation. */
export function switchStartModePage(
  projectKey: string | null,
  to: StartModePage,
  root: Element | null,
  box: AgentChatPaneComposerHandle | null,
  go: () => void,
): void {
  let newPage: { root: Element | null; box: Element | null } | null = null;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  if (pending) clearPendingCarry(pending);
  const carry: Carry = {
    projectKey,
    to,
    from: box,
    expires: window.setTimeout(() => clearPendingCarry(carry), GIVE_UP_MS),
    arrived: (nextRoot, nextBox) => {
      newPage = { root: nextRoot, box: nextBox };
      // A loading scout can report its page before its composer mounts.
      if (visibleBox(nextBox)) release();
    },
  };
  pending = carry;
  if (!canAnimateStartModeSwitch()) {
    go();
    return;
  }

  const oldBox = visibleBox(findDraftComposerHandoffElement(root));
  const from = boxOnScreen(oldBox);
  const thumbFrom = root?.querySelector("[data-start-thumb]")?.getBoundingClientRect() ?? null;
  const sizes = new CSSStyleSheet();
  if (from) sizes.replaceSync(`::view-transition-old(${BOX_NAME}) { width: ${from.width}px; height: ${from.height}px; }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sizes];
  if (playing) nameParts(playing.parts, false);
  const run = { parts: to === "scout" ? [...partsOf("draft", root, oldBox), ...cardsOf(root)] : partsOf("scout", root, oldBox) };
  playing = run;
  let newBox: HTMLElement | null = null;
  nameParts(run.parts, true);
  const transition = document.startViewTransition(async () => {
    if (pending !== carry) return;
    if (!root?.isConnected || isInParkedSurface(root)) {
      clearPendingCarry(carry);
      return;
    }
    go();
    const timer = window.setTimeout(release, HOLD_MS);
    await held;
    window.clearTimeout(timer);
    if (playing !== run) return;
    nameParts(run.parts, false);
    newBox = visibleBox(newPage?.box ?? null);
    run.parts = newPage ? partsOf(to, newPage.root, newBox) : [];
    if (newPage && to === "draft") run.parts.push(...cardsOf(newPage.root));
    nameParts(run.parts, true);
  });
  transition.ready.then(() => {
    slideStartModeThumb(newPage?.root ?? null, thumbFrom);
    if (from && newBox) glideBox(from, newBox.getBoundingClientRect(), getComputedStyle(newBox).borderTopLeftRadius);
  }).catch(() => {});
  transition.finished.catch(() => {}).finally(() => {
    if (playing === run) {
      nameParts(run.parts, false);
      playing = null;
    }
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== sizes);
  });
}

/** Takes what the switch carries to this page, once the page's prompt box is there. */
export function useStartModeArrival(
  projectKey: string | null,
  page: StartModePage,
  shown: boolean,
  rootRef: RefObject<Element | null>,
  boxRef: RefObject<AgentChatPaneComposerHandle | null>,
): void {
  // Each arrival must close over the request it saw, even after pending changes.
  // The compiler currently folds that snapshot back into the mutable binding.
  "use no memo";

  useLayoutEffect(() => {
    if (shown) boxRef.current?.keepLateFiles();
    if (!shown || pending?.to !== page || pending.projectKey !== projectKey) return undefined;
    const carry = pending;
    let timer = 0;
    const arrive = () => {
      if (pending !== carry) return;
      const element = findDraftComposerHandoffElement(rootRef.current);
      const box = boxRef.current;
      if (!element || !box || carry.from?.moveDraftTo(box) === false) {
        // Keep the new page as the fallback if the wait for its composer expires.
        carry.arrived(rootRef.current, element);
        timer = window.setTimeout(arrive, 50);
        return;
      }
      clearPendingCarry(carry);
      carry.arrived(rootRef.current, element);
    };
    arrive();
    return () => {
      window.clearTimeout(timer);
      clearPendingCarry(carry);
    };
  }, [boxRef, page, projectKey, rootRef, shown]);
}
