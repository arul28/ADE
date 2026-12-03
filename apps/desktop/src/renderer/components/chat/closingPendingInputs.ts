import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";

/**
 * Cards the person closed (or answered with a plain yes) whose answer is still
 * on its way. The chat hides them at once and shows the agent as working; an
 * asleep DAEX Cloud computer can take minutes to take the answer. One that
 * fails comes back with its error.
 *
 * Module level, so a switch away and back (or a remount of the pane) does not
 * bring the card back while its answer is out.
 */
type ClosingInputs = ReadonlyMap<string, { sessionId: string; itemId: string; closed: Promise<boolean> }>;

let closing: ClosingInputs = new Map();
const listeners = new Set<() => void>();

const inputKey = (sessionId: string, itemId: string): string => `${sessionId}\u0000${itemId}`;

function publish(next: ClosingInputs): void {
  closing = next;
  for (const listener of listeners) listener();
}

/** Hides the card until `answer` settles. `answer` resolves false, never rejects, when it did not go through. */
export function closePendingInputWhile(sessionId: string, itemId: string, answer: Promise<boolean>): void {
  const key = inputKey(sessionId, itemId);
  const entry = { sessionId, itemId, closed: answer };
  publish(new Map(closing).set(key, entry));
  void answer.finally(() => {
    if (closing.get(key) !== entry) return;
    const next = new Map(closing);
    next.delete(key);
    publish(next);
  });
}

/** A stable `useSyncExternalStore` snapshot. */
export function peekClosingPendingInputs(): ClosingInputs {
  return closing;
}

export function isPendingInputClosing(inputs: ClosingInputs, sessionId: string, itemId: string): boolean {
  return inputs.has(inputKey(sessionId, itemId));
}

/** The chat's answers still on their way; each resolves whether it went through. */
export function closingPendingInputsOf(inputs: ClosingInputs, sessionId: string | null | undefined): Promise<boolean>[] {
  return [...inputs.values()].flatMap((entry) => (entry.sessionId === sessionId ? [entry.closed] : []));
}

export function subscribeClosingPendingInputs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

registerAccountOwnedCache("closingPendingInputs", () => publish(new Map()));
