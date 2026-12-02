/**
 * Droid's loops (`loop_create` / `loop_cancel` / `loop_pause` / `loop_resume`,
 * droid 1.23), read from a DAEX Droid chat's tool results so DAEX can mirror
 * them into its durable scheduler the way it mirrors Claude's `CronCreate`.
 *
 * Droid keeps a loop in its local daemon and runs it only while the session is
 * open (`runPolicy.whenSessionInactive: "hold"`), so a loop dies with the
 * chat's Droid process. The mirrored row is DAEX's own cron: while that
 * process runs, DAEX holds it and Droid sends the prompt; after, DAEX sends it.
 *
 * Shapes, from the pinned droid 1.23.0 binary's tool schemas:
 * - `loop_create` input `{ prompt, cron, waitForSchedule? }`, result
 *   `{ loop: { id, status, schedule: { expression, recurring, nextRunAt?, timezone: "UTC" }, expiresAt?, payload: { prompt } } }`.
 *   Times are ISO strings; the cron is five fields in UTC and always recurs.
 * - `loop_cancel` input `{ loopId }`, result `{ loopId }`.
 * - `loop_pause` / `loop_resume` input `{ loopId }`, result `{ loop }`.
 * Only a successful result is read, so a refused call leaves no row.
 */

export type DroidLoopToolAction = "create" | "cancel" | "pause" | "resume";

export type DroidLoopMirror =
  | {
    action: "create";
    loopId: string;
    cron: string;
    prompt: string;
    /** Droid's next run, epoch ms; null when the result named none. */
    nextRunAt: number | null;
    /** When Droid ends the loop on its own, epoch ms; null when it named none. */
    expiresAt: number | null;
    paused: boolean;
  }
  | { action: "cancel" | "pause" | "resume"; loopId: string };

/** Ids of DAEX rows that mirror a Droid loop. */
export const DROID_LOOP_SCHEDULE_PREFIX = "droid-loop:";

export function droidLoopScheduleId(loopId: string): string {
  return `${DROID_LOOP_SCHEDULE_PREFIX}${loopId}`;
}

/** The loop action a Droid tool name names (`loop_create`, `LoopCreate`, `loop create`), or null. */
export function droidLoopToolAction(toolName: unknown): DroidLoopToolAction | null {
  if (typeof toolName !== "string") return null;
  const key = toolName.toLowerCase().replace(/[^a-z]/g, "");
  switch (key) {
    case "loopcreate": return "create";
    case "loopcancel": return "cancel";
    case "looppause": return "pause";
    case "loopresume": return "resume";
    default: return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return asRecord(JSON.parse(trimmed.slice(start, end + 1)));
  } catch {
    return null;
  }
}

/** A tool result's payload: an object, JSON text, or text content blocks. */
function resultRecord(result: unknown): Record<string, unknown> | null {
  if (typeof result === "string") return parseJsonRecord(result);
  if (Array.isArray(result)) {
    const joined = result
      .map((block) => (typeof block === "string" ? block : text(asRecord(block)?.text) ?? ""))
      .join("");
    return parseJsonRecord(joined);
  }
  const record = asRecord(result);
  if (!record) return null;
  if (record.loop != null || record.loopId != null) return record;
  for (const key of ["result", "output", "data", "content"] as const) {
    const nested = resultRecord(record[key]);
    if (nested) return nested;
  }
  return record;
}

function isoMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** What a successful Droid loop tool result asks DAEX's scheduler to do, or null. */
export function readDroidLoopToolResult(
  toolName: unknown,
  input: unknown,
  result: unknown,
): DroidLoopMirror | null {
  const action = droidLoopToolAction(toolName);
  if (!action) return null;
  const args = asRecord(input) ?? {};
  const output = resultRecord(result) ?? {};
  const loop = asRecord(output.loop);
  const loopId = text(loop?.id) ?? text(output.loopId) ?? text(args.loopId);
  if (!loopId) return null;
  if (action !== "create") return { action, loopId };
  if (!loop) return null;
  const status = text(loop.status);
  if (status === "cancelled" || status === "expired") return null;
  const schedule = asRecord(loop.schedule);
  const cron = text(schedule?.expression) ?? text(args.cron);
  const prompt = text(asRecord(loop.payload)?.prompt) ?? text(args.prompt);
  if (!cron || !prompt) return null;
  return {
    action,
    loopId,
    cron,
    prompt,
    nextRunAt: isoMs(schedule?.nextRunAt),
    expiresAt: isoMs(loop.expiresAt),
    // `held` is Droid waiting for its session to reopen; DAEX still delivers.
    paused: status === "paused",
  };
}
