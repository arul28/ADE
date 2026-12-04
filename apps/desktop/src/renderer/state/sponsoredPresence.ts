/**
 * Whether a person is at this window, for timed and routed cards
 * (`CloudSponsoredCardRules.activeMinutes`) and the web client's "still
 * watching": key or pointer input in this window lately. The app's word, like the card's place on screen: the account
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

/** A timed ask's next look after a failure before the server answered, or with no running turn to name yet. */
export const TIMED_RETRY_MS = 60_000;
/**
 * `no_turn` (the server has no send of the running turn yet: its ask at the
 * send still on its way, or the chat's copy not saved): asked again a minute
 * later, this many times in one turn, then none more in it.
 */
export const TIMED_NO_TURN_TRIES = 3;

/**
 * How long until a running turn's timed card is due here: `everyMs` after
 * the turn's own start (`startedAt`, from the chat's events) or the chat's
 * last card request in this window (`anchor`), whichever is later.
 */
export function timedDueIn(anchor: number | null, startedAt: number, everyMs: number, now: number): number {
  return Math.max(anchor ?? Number.NEGATIVE_INFINITY, startedAt) + everyMs - now;
}

/**
 * What a timed ask's answer (null: it failed before the server answered)
 * means for the next one: `stop`, none more in this turn; `anchor`, the new
 * card anchor (the request went, or the server said when the next may);
 * `retryInMs`, look again then, the anchor kept (a failure here consumes
 * nothing). A refusal that names a wait (`too_soon`, `limit` until the next
 * UTC day, `unavailable`) is asked again at that time. `noTurnTries`: the
 * turn's `no_turn` answers so far, this one included (`TIMED_NO_TURN_TRIES`).
 */
export function timedNext(
  answer: { reason?: string; retryInMs?: number } | null,
  stops: ReadonlySet<string | undefined>,
  everyMs: number,
  now: number,
  noTurnTries = 0,
): { stop: boolean; anchor: number | null; retryInMs: number | null } {
  if (!answer) return { stop: false, anchor: null, retryInMs: TIMED_RETRY_MS };
  if (answer.reason === "no_turn") return noTurnTries > TIMED_NO_TURN_TRIES ? { stop: true, anchor: null, retryInMs: null } : { stop: false, anchor: null, retryInMs: TIMED_RETRY_MS };
  if (answer.retryInMs != null && answer.retryInMs > 0) return { stop: false, anchor: now + answer.retryInMs - everyMs, retryInMs: null };
  if (stops.has(answer.reason)) return { stop: true, anchor: null, retryInMs: null };
  return { stop: false, anchor: now, retryInMs: null };
}
