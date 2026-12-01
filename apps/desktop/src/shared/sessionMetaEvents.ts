/**
 * True for a `session_meta_updated` event that carries `field` and nothing
 * else (apart from its `type` and the keys in `alsoAllowed`). Such an event patches one piece of client
 * state; it is not chat activity, so it moves no chat up a list.
 */
export function isSessionMetaOnly(event: { type: string }, field: string, alsoAllowed: readonly string[] = []): boolean {
  if (event.type !== "session_meta_updated" || (event as Record<string, unknown>)[field] === undefined) return false;
  return Object.keys(event).every((key) => key === "type" || key === field || alsoAllowed.includes(key));
}

/**
 * True for a `session_meta_updated` that carries nothing but its type: the
 * nudge a durable scheduled-work transition sends when the row's status did not
 * change (a quiet routine check), so summary readers reload.
 */
export function isBareSessionMetaNudge(event: { type: string }): boolean {
  return event.type === "session_meta_updated" && Object.keys(event).every((key) => key === "type");
}

/** The keys of the `session_meta_updated` that names a chat's model. */
const SESSION_MODEL_META_KEYS = ["provider", "modelId", "presetId", "reasoningEffort"] as const;

/**
 * True for a `session_meta_updated` that only names the chat's model, preset
 * and effort (the host sends it when a save carries a new one). It changes
 * what the chat's open copies show. It is not chat activity, so it moves no
 * chat up a list.
 */
export function isSessionModelOnlyMetaEvent(event: { type: string }): boolean {
  return isSessionMetaOnly(event, "model", SESSION_MODEL_META_KEYS);
}
