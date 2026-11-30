/**
 * Whether a person is at this window, for timed and routed cards and, under
 * timed cards, a finished reply's card and its proof
 * (`CloudSponsoredCardRules.activeMinutes`): key or pointer input in this
 * window lately. The app's word, like the card's place on screen: the account
 * server can't see a screen, and keeps its own bounds whatever this says.
 *
 * One timestamp, written by passive listeners in the capture phase. Nothing
 * re-renders on input: a slot that found nobody there waits for the next
 * input (`onNextInput`), which calls it once. No timer.
 */

const INPUT_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const;

let lastInputAt = Number.NEGATIVE_INFINITY;
let installed = false;
const waiters = new Set<() => void>();

function onInput(): void {
  lastInputAt = Date.now();
  if (waiters.size === 0) return;
  const woken = [...waiters];
  waiters.clear();
  for (const waiter of woken) waiter();
}

function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
}

/** A person's send in this window: input by itself. */
export function notePersonActive(): void {
  install();
  onInput();
}

/** Whether the last input in this window is at most `withinMs` old. */
export function personActiveWithin(withinMs: number, now = Date.now()): boolean {
  install();
  return now - lastInputAt <= withinMs;
}

/** Calls `listener` once, at the next input in this window. Returns its cancel. */
export function onNextInput(listener: () => void): () => void {
  install();
  waiters.add(listener);
  return () => {
    waiters.delete(listener);
  };
}

/**
 * When each chat's last card was asked for or its person sent a message here,
 * by `chatId`: a timed card is due a set time after it. This window's guess
 * only: the server keeps the real spacing and says when to ask again.
 */
const chatAnchors = new Map<string, number>();
const ANCHOR_LIMIT = 200;

export function noteChatCardAnchor(chatId: string, at = Date.now()): void {
  chatAnchors.delete(chatId);
  chatAnchors.set(chatId, at);
  if (chatAnchors.size > ANCHOR_LIMIT) chatAnchors.delete(chatAnchors.keys().next().value as string);
}

export function chatCardAnchor(chatId: string): number | null {
  return chatAnchors.get(chatId) ?? null;
}
