/**
 * Which of an agent's own rewind points belongs to one of the chat's
 * messages, for an agent whose points carry no DAEX id (Pi's session entries).
 *
 * With a start time on every point and on the message, each message in the
 * chat, in order, takes the earliest point not yet taken that starts no more
 * than `startSlackMs` before it was written and before the next message was.
 * Taking in order keeps a point from going to two messages: a short turn's
 * point can start inside the next message's slack. A message that joined a
 * running turn (`inline`) takes a point too (the agent records it as its own
 * prompt) but is never the answer for a rewind. A message whose point the
 * agent no longer holds (rewound away earlier) finds none.
 *
 * Without times, the place among the chat's prompts is the only link, and it
 * holds only when the agent has exactly as many points as the chat has
 * prompts; otherwise there is no answer. The same rule as Devin's.
 */
export type RewindMessage = {
  id: string;
  /** When DAEX wrote the message, in ms; null when unknown. */
  at: number | null;
  /** Joined a running turn rather than starting a prompt of its own. */
  inline?: boolean;
};

export type RewindPointCandidate<T> = {
  /** When the agent recorded the prompt, in ms; null when it does not say. */
  at: number | null;
  value: T;
};

/** DAEX writes the message a moment before the prompt goes out. */
export const REWIND_POINT_START_SLACK_MS = 5_000;

export function matchRewindPoint<T>(args: {
  messages: readonly RewindMessage[];
  points: readonly RewindPointCandidate<T>[];
  messageId: string;
  startSlackMs?: number;
}): T | null {
  const { messages, points, messageId } = args;
  const slack = args.startSlackMs ?? REWIND_POINT_START_SLACK_MS;
  const targetIndex = messages.findIndex((message) => message.id === messageId);
  if (targetIndex < 0 || messages[targetIndex]!.inline) return null;

  const timed = messages[targetIndex]!.at != null && points.length > 0 && points.every((point) => point.at != null);
  if (timed) {
    const ordered = [...points].sort((a, b) => a.at! - b.at!);
    const taken = new Set<number>();
    for (let index = 0; index <= targetIndex; index += 1) {
      const message = messages[index]!;
      if (message.at == null) continue;
      const nextAt = messages.slice(index + 1).find((next) => next.at != null)?.at ?? null;
      const found = ordered.findIndex((point, pointIndex) => !taken.has(pointIndex)
        && point.at! >= message.at! - slack
        && (nextAt == null || point.at! < nextAt));
      if (found >= 0) taken.add(found);
      if (index === targetIndex) return found >= 0 ? ordered[found]!.value : null;
    }
    return null;
  }

  const prompts = messages.filter((message) => !message.inline);
  if (prompts.length !== points.length) return null;
  const promptIndex = prompts.findIndex((message) => message.id === messageId);
  return promptIndex >= 0 ? points[promptIndex]!.value : null;
}
