/**
 * One completion chime for the whole app. Every window that sees a turn end
 * asks here before it plays, because several windows can watch the same
 * machine and each hears the same `done`:
 *
 * - the first ask for a turn decides; a later ask for that turn never plays,
 *   even when focus changed in between;
 * - turns ending together chime once: the 1.5 s debounce holds across windows;
 * - with "Only in the background" on, nothing plays while any window of the
 *   app is focused (the setting's own words: "while DAEX is the focused window").
 *
 * Event-driven only: no timer, no poll.
 */

/** Matches the renderer's own debounce in `agentTurnCompletionSound.ts`. */
const TURN_CHIME_DEBOUNCE_MS = 1_500;
/** Turns remembered so a second window's ask is refused; far more than end in a debounce window. */
const MAX_REMEMBERED_TURNS = 256;

export type TurnChimeClaim = {
  /** `sessionId:turnId` of the turn that ended. */
  key: string;
  /** The "Only in the background" setting. */
  onlyInBackground: boolean;
};

export function createTurnChimeArbiter(deps: { isAppFocused: () => boolean; now?: () => number }) {
  const now = deps.now ?? (() => Date.now());
  const decided = new Set<string>();
  let lastPlayedAt = Number.NEGATIVE_INFINITY;

  return {
    /** True when the asking window should play the chime now. */
    claim(args: TurnChimeClaim): boolean {
      const key = args.key.trim();
      if (!key || decided.has(key)) return false;
      decided.add(key);
      while (decided.size > MAX_REMEMBERED_TURNS) {
        const oldest = decided.values().next();
        if (oldest.done) break;
        decided.delete(oldest.value);
      }
      if (args.onlyInBackground && deps.isAppFocused()) return false;
      const at = now();
      if (at - lastPlayedAt < TURN_CHIME_DEBOUNCE_MS) return false;
      lastPlayedAt = at;
      return true;
    },
  };
}

export type TurnChimeArbiter = ReturnType<typeof createTurnChimeArbiter>;

/** Read a renderer's claim payload; null when malformed. */
export function readTurnChimeClaim(input: unknown): TurnChimeClaim | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const key = typeof record.key === "string" ? record.key.trim() : "";
  if (!key || key.length > 512) return null;
  return { key, onlyInBackground: record.onlyInBackground === true };
}
