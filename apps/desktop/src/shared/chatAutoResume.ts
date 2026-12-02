/**
 * Auto-resume after a provider usage limit resets.
 *
 * When a turn fails at a provider usage/rate limit AND the provider told us
 * when the limit resets, ADE arms one durable scheduled-work row per chat that
 * asks the agent to continue the interrupted task. The row is an ordinary
 * scheduled-work record — it survives brain restarts, shows up in Chat info,
 * and is cancellable through the normal `chat.cancelScheduledWork` path.
 *
 * Shared between the main process (which arms and cancels the row) and the
 * renderer (which recognises the row so a user schedule is never mistaken for
 * an ADE-created one).
 */

import { formatUsageLimitInstant, namesPlanLimitWindow, usageLimitTextIdentity } from "./usageLimitResumePresentation";
import {
  backgroundCommandLabel,
  deriveBackgroundItems,
  isRestartResumeScheduleId,
  UPDATE_RESUME_ID_PREFIX,
} from "./chatScheduledWork";
import { subagentSnapshotsFromEvents } from "./chatSubagents";
import { ORPHAN_BACKGROUND_SUMMARY, ORPHAN_SUBAGENT_NO_REPORT_SUMMARY } from "./chatOrphanRunReconcile";
import { formatGb } from "./formatting";
import { restartCauseMemory, type RestartCause, type RestartMemoryFacts } from "./restartCause";
import type { UpdateRequestedBy } from "./types/remoteRuntime";
import {
  CHAT_STOP_REASON_BRAIN_RESTARTED,
  CHAT_STOP_REASON_FOREIGN_BRAIN,
  LEGACY_CHAT_STOP_REASON_BRAIN_RESTARTED,
  LEGACY_CHAT_STOP_REASON_FOREIGN_BRAIN,
  type AgentChatEventEnvelope,
} from "./types/chat";
import { BRAND } from "./brand";

/** Tag written to the scheduled-work record so cancel-on-activity is scoped. */
export const AUTO_RESUME_SCHEDULED_WORK_SOURCE = "auto_resume_limit";

/**
 * Providers report the reset instant with minute granularity at best, and a
 * request issued exactly at the boundary is still rejected often enough to
 * matter. Wait out a short buffer instead of burning the resume on a 429.
 */
export const AUTO_RESUME_BUFFER_MS = 90_000;

export const AUTO_RESUME_PROMPT =
  "The provider usage limit has reset. Continue the interrupted task from where it stopped; do not restart work that already completed.";

export const AUTO_RESUME_REASON = "Auto-resume after usage limit reset";

const AUTO_RESUME_ID_PREFIX = "auto-resume:";

/**
 * Deterministic per-chat id. Dedupe is structural: a repeat failure upserts the
 * same row instead of stacking a second resume.
 */
export function autoResumeScheduleId(sessionId: string): string {
  return `${AUTO_RESUME_ID_PREFIX}${sessionId}`;
}

/**
 * Recognises ADE-created auto-resume rows. The tag is authoritative; the id
 * prefix is the fallback for rows persisted before the tag existed.
 */
export function isAutoResumeScheduledWork(
  schedule: { id?: string | null; source?: string | null } | null | undefined,
): boolean {
  if (!schedule) return false;
  if (schedule.source === AUTO_RESUME_SCHEDULED_WORK_SOURCE) return true;
  return typeof schedule.id === "string" && schedule.id.startsWith(AUTO_RESUME_ID_PREFIX);
}

/**
 * Both status vocabularies for one scheduled-work row.
 *
 * The host record (`ChatScheduledWorkStatus`) spells the finished state `done`;
 * the client item (`AgentChatScheduledWorkItem`, and the wider
 * `AgentChatScheduledWorkStatus`) spells it `completed`. Nothing translates
 * between them at the boundary, so the shared predicate below has to accept
 * both rather than silently disagreeing on which rows are still pending.
 */
type AutoResumeScheduledWorkStatus =
  | "scheduled"
  | "paused"
  | "running"
  | "fired"
  | "missed"
  | "done"
  | "completed"
  | "cancelled"
  | "failed"
  | "stopped";

type AutoResumeScheduledWorkLike = {
  id?: string | null;
  source?: string | null;
  status?: AutoResumeScheduledWorkStatus | null;
};

/** A row still waiting to deliver: neither finished nor cancelled. */
function isPendingScheduledWorkStatus(
  status: AutoResumeScheduledWorkStatus | null | undefined,
): boolean {
  return status !== "done" && status !== "completed" && status !== "cancelled";
}

/**
 * An ADE-created auto-resume row that has not finished or been cancelled — the
 * one the main process sweeps on user activity and the one the renderer offers
 * a Cancel for. Shared so the two surfaces cannot drift.
 */
export function isPendingAutoResumeScheduledWork(
  schedule: AutoResumeScheduledWorkLike | null | undefined,
): boolean {
  return isAutoResumeScheduledWork(schedule) && isPendingScheduledWorkStatus(schedule?.status);
}

/**
 * Fire time for a known reset instant, or `null` when there is nothing useful
 * to arm — an unknown reset, or one whose buffered fire time already passed
 * (the limit is already back, so the manual retry affordance is the right
 * answer and a schedule would fire immediately for no reason).
 */
export function autoResumeFireAtMs(
  resetsAtMs: number | null | undefined,
  nowMs: number,
): number | null {
  if (typeof resetsAtMs !== "number" || !Number.isFinite(resetsAtMs) || resetsAtMs <= 0) return null;
  const fireAt = resetsAtMs + AUTO_RESUME_BUFFER_MS;
  return fireAt > nowMs ? fireAt : null;
}

/**
 * Whether a chat `error` event is a provider usage/rate limit.
 *
 * Two shapes exist in the wild: the structured `errorInfo.category` the host
 * classifiers produce, and the opaque provider string Codex forwards as
 * `codexErrorInfo` (which spells its usage limit "usageLimitReached", not
 * "usageLimitExceeded"). This is the single predicate: the host arms the
 * schedule from it and the renderer's `classifyProviderFailure` delegates its
 * `rate_limit` branch to it, so the card, the anchor, and the schedule can
 * never disagree about what counts as a usage limit.
 */
export function isUsageLimitChatError(event: {
  message?: string | null;
  errorInfo?:
    | string
    | { category?: string | null }
    | null;
}): boolean {
  const errorInfo = event.errorInfo;
  if (errorInfo && typeof errorInfo === "object" && errorInfo.category === "rate_limit") return true;
  const identity = usageLimitTextIdentity(
    `${typeof errorInfo === "string" ? errorInfo : ""} ${event.message ?? ""}`,
  );
  // "outofusage": Cursor's "You're out of usage" carries neither phrase.
  if (identity.includes("usagelimit") || identity.includes("ratelimit") || identity.includes("outofusage")) return true;
  return namesPlanLimitWindow(`${typeof errorInfo === "string" ? errorInfo : ""} ${event.message ?? ""}`);
}

/**
 * Host-zone clock WITH a zone label ("7:31 PM ET").
 *
 * Transcript notices are written once, on the host, and then read by every
 * client in every zone — so the notice has to name the zone it is quoting.
 * The pill and the sheet do the opposite: they format `fireAt` in the viewer's
 * zone, which is why they use `formatUsageLimitClock`
 * (shared/usageLimitResumePresentation.ts) and not this.
 */
export function formatAutoResumeHostClock(fireAtMs: number): string {
  const date = new Date(fireAtMs);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(date);
  } catch {
    return date.toLocaleTimeString();
  }
}

/**
 * The one "auto-resume is armed" sentence. The host writes it into the chat as
 * a system notice; every client renders it verbatim. Shared so the notice and
 * the resume state can never disagree about what was scheduled or when.
 *
 * It quotes the provider's reset (`Paused: limit resets at 3:40 PM ET`), not
 * ADE's buffered fire time; with no reset instant (a same-reset retry) it
 * quotes the fire time.
 */
export function autoResumeScheduledMessage(
  fireAtMs: number,
  resetAtMs?: number | null,
  nowMs: number = Date.now(),
): string {
  const quoteReset = typeof resetAtMs === "number" && Number.isFinite(resetAtMs) && resetAtMs + AUTO_RESUME_BUFFER_MS >= fireAtMs;
  return quoteReset
    ? `Paused: limit resets at ${formatUsageLimitInstant(resetAtMs, nowMs, { timeZoneName: true })}`
    : `Paused: resumes at ${formatUsageLimitInstant(fireAtMs, nowMs, { timeZoneName: true })}`;
}

export const AUTO_RESUME_ARMED_NOTICE_DETAIL =
  `${BRAND.NAME} sends "continue" when the usage limit lifts.`;
export const AUTO_RESUME_EARLY_NOTICE_MESSAGE = "Usage is back early";
export const AUTO_RESUME_EARLY_NOTICE_DETAIL =
  `Usage shows room again, so ${BRAND.NAME} sends "continue" now instead of waiting for the reset.`;
export const AUTO_RESUME_RETRY_NOTICE_DETAIL =
  `The provider refused the resume at its reset time, so ${BRAND.NAME} tries once more.`;

/**
 * A resume sent right at the reset can be refused with that same reset time.
 * ADE then tries once more after this margin; a second refusal stops.
 */
export const AUTO_RESUME_SAME_RESET_RETRY_MS = 120_000;

/** How soon an early resume fires once usage shows the allowance is back. */
export const AUTO_RESUME_EARLY_FIRE_DELAY_MS = 5_000;
export const AUTO_RESUME_FIRED_NOTICE_MESSAGE = "Resumed after usage limit";
export const AUTO_RESUME_PAUSED_NOTICE_MESSAGE = "Paused after 2 tries";
export const AUTO_RESUME_PAUSED_NOTICE_DETAIL =
  "The limit did not lift at the published reset. Turn auto-resume back on to try at the next reset.";

export { resolveUsageLimitResumeState } from "./usageLimitResumeState";

/**
 * The deprecated `usageLimitParkedUntil` mirror. Old iOS builds read it and
 * nothing else; new clients read `usageLimitResume`. Only the two states that
 * actually have a pending resume publish an instant here.
 */
export function usageLimitParkedUntilMirror(
  resume: { state: string; fireAt: string | null } | null | undefined,
): string | null {
  if (!resume) return null;
  if (resume.state !== "armed" && resume.state !== "resuming") return null;
  return resume.fireAt;
}

/** Default on; explicit `false` is the per-chat opt-out. */
export function sessionAutoContinueAtUsageLimit(
  session: { autoContinueAtUsageLimit?: boolean | null } | null | undefined,
): boolean {
  return session?.autoContinueAtUsageLimit !== false;
}

/**
 * Metadata keys only the HOST may set on a chat message.
 *
 * Both change what the dispatch commit points do rather than describing the
 * message: `scheduledWake` marks a turn the durable scheduler fired, and
 * `usageLimitResume: "manual"` marks the continue prompt Resume now sends. Each
 * one exempts its message from the auto-resume cancel sweep, which is correct
 * exactly once — for the host path that owns the row and has already dealt with
 * it — and wrong for anything that merely inherits or supplies the key: a
 * replayed turn, or a caller passing metadata through an action or IPC. The
 * cost of getting it wrong is an armed row that survives real user activity and
 * later fires an unattended prompt into the chat.
 */
export const HOST_ONLY_CHAT_METADATA_KEYS = ["scheduledWake", "usageLimitResume"] as const;

/**
 * Resume after an ADE update restart.
 *
 * A different trigger on the same mechanism. The user accepted an update while
 * chats had a live turn, so ADE arms one durable row per chat that asks the
 * agent to continue the interrupted task once the brain is back.
 *
 * This is a SEPARATE source tag, not `auto_resume_limit`. The usage-limit sweep
 * also clears that chat's usage-limit resume state and posts its own notices,
 * and an update must not touch any of that. Two tags keep the two sweeps from
 * reaching into each other's chat state.
 */
export const UPDATE_RESUME_SCHEDULED_WORK_SOURCE = "update_restart";

/**
 * Fires on the restart boundary. The turn did not fail; the machine went away
 * under it, so the agent needs the reason as much as the instruction.
 */
export const UPDATE_RESUME_PROMPT =
  `${BRAND.NAME} restarted, so your last turn ended early. Continue the task from where it stopped; do not restart work that already completed.`;

export const UPDATE_RESUME_REASON = `Resume after ${BRAND.NAME} restart`;

/**
 * Deterministic per-chat id. A repeat arm for the same chat upserts this row
 * instead of stacking a second resume.
 */
export function updateResumeScheduleId(sessionId: string): string {
  return `${UPDATE_RESUME_ID_PREFIX}${sessionId}`;
}

export { isRestartResumeScheduleId };

/**
 * Recognises an update-resume row by its tag. Unlike the usage-limit pair there
 * is no pre-tag history to fall back on — the source was introduced with the
 * tag — so the id prefix is not a recogniser here, only the deterministic id.
 */
export function isUpdateResumeScheduledWork(
  schedule: { id?: string | null; source?: string | null } | null | undefined,
): boolean {
  return schedule?.source === UPDATE_RESUME_SCHEDULED_WORK_SOURCE;
}

/**
 * An update-resume row that has not finished or been cancelled — the one the
 * host cancels the moment the user touches the chat themselves.
 */
export function isPendingUpdateResumeScheduledWork(
  schedule: AutoResumeScheduledWorkLike | null | undefined,
): boolean {
  return isUpdateResumeScheduledWork(schedule) && isPendingScheduledWorkStatus(schedule?.status);
}

/**
 * Copies `metadata` without the host-only keys. Returns `undefined` when there
 * is nothing left to send, so call sites can spread the result without
 * inventing an empty metadata object for a message that had none.
 */
export function stripHostOnlyChatMetadata<T extends Record<string, unknown>>(
  metadata: T | null | undefined,
): Partial<T> | undefined {
  if (!metadata) return undefined;
  const stripped: Record<string, unknown> = {};
  let kept = 0;
  for (const [key, value] of Object.entries(metadata)) {
    if ((HOST_ONLY_CHAT_METADATA_KEYS as readonly string[]).includes(key)) continue;
    stripped[key] = value;
    kept += 1;
  }
  return kept > 0 ? stripped as Partial<T> : undefined;
}

/**
 * Resume after ADE restarted for any other reason — a crash, a force quit, a
 * reboot — while a turn was running.
 *
 * Same durable row and the same `update_restart` tag as an update resume (one
 * deterministic id per chat), so the user typing into the chat cancels it the
 * same way and an update that also armed a row is not doubled. Only the prompt
 * and reason differ: the agent is told the truth about why it stopped.
 */
export const RESTART_RESUME_PROMPT =
  `${BRAND.NAME} restarted while your last turn was running, so it ended early. Continue the task from where it stopped; do not restart work that already completed.`;

export const RESTART_RESUME_REASON = `Resume after ${BRAND.NAME} restarted`;

/**
 * The continue a reopened agent CLI gets. The restart stopped the CLI process,
 * and every background agent or task it started stopped with it, so a CLI
 * that was only waiting on them must hear that their reports will never come.
 */
export const CLI_RESTART_RESUME_PROMPT =
  `${BRAND.NAME} restarted while you were working, so your last turn ended early and any background agents or tasks you started were stopped before they reported back. Continue the task from where it stopped: re-run the stopped work you still need, and do not redo work that already completed.`;

/**
 * What a reopened agent CLI that waited on the person, or whose turn was only
 * guessed from its output, is told (`cliRestartMessage`). The wording also
 * covers one that was idle after all: it answers in one short line and stops.
 */
const CLI_REOPENED_IDLE_INSTRUCTION =
  "If you were in the middle of work or waiting on background agents or tasks, they were stopped: tell the user in one line what happened and continue. If you were not doing anything, reply in one short line and stop; do not start new work.";

/** The end of every `cliRestartResumePrompt` with a cause (`isCliRestartMessage`). */
const CLI_RESTART_RESUME_TAIL =
  "Tell the user in one line what happened, then continue the task from where it stopped: re-run the stopped work you still need, and do not redo work that already completed.";

/** The machine name in double quotes ("Mac Studio" with its quotes), or the kind of client, or null when the asker is unknown. */
function requesterLabel(requestedBy: UpdateRequestedBy | null | undefined): string | null {
  const name = requestedBy?.machineName?.trim();
  if (name) return `"${name}"`;
  switch (requestedBy?.clientKind) {
    case "ios":
      return `the ${BRAND.NAME} phone app`;
    case "web":
      return `${BRAND.NAME} Web`;
    case "cli":
      return "the ade CLI";
    case "agent":
      return "an agent on another machine";
    case "desktop":
      return "another computer";
    default:
      return null;
  }
}

/** "13 of 13 GB swap in use, iOS simulators used about 20 GB", or null with no facts. */
function memoryFactsPhrase(memory: RestartMemoryFacts | null): string | null {
  if (!memory) return null;
  const parts: string[] = [];
  if (memory.swapUsedMb != null && memory.swapUsedMb > 0) {
    parts.push(memory.swapTotalMb != null && memory.swapTotalMb >= memory.swapUsedMb
      ? `${formatGb(memory.swapUsedMb)} of ${formatGb(memory.swapTotalMb)} GB swap in use`
      : `${formatGb(memory.swapUsedMb)} GB swap in use`);
  }
  if (memory.simulatorMb != null && memory.simulatorMb >= 1024) {
    parts.push(`iOS simulators used about ${formatGb(memory.simulatorMb)} GB`);
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

/** True when the cause involves low memory: facts were recorded, or the watchdog said so. */
function restartCauseInvolvesMemory(cause: RestartCause | null | undefined): boolean {
  if (!cause) return false;
  if (cause.kind === "service_restarted_by_watchdog" && cause.freezeCause === "memory") return true;
  return restartCauseMemory(cause) !== null;
}

/**
 * The cause as the start of a sentence, without "while you were working":
 * "The computer restarted at 3:22 PM EST". Plain words, no paths, no user
 * content. Null when there is no cause.
 */
function restartCauseLead(cause: RestartCause | null | undefined): string | null {
  if (!cause) return null;
  const at = cause.endedAtMs != null && Number.isFinite(cause.endedAtMs)
    ? formatAutoResumeHostClock(cause.endedAtMs)
    : "";
  const atClause = at ? ` at ${at}` : "";
  switch (cause.kind) {
    case "update": {
      const version = cause.version?.trim();
      const requester = requesterLabel(cause.requestedBy);
      const update = version ? `an update to ${version}` : "an update";
      return `${BRAND.NAME} restarted${atClause} for ${update}${requester ? ` that ${requester} asked for` : ""}`;
    }
    case "computer_restarted":
      return `The computer restarted${atClause}`;
    case "service_restarted_by_watchdog": {
      const why = cause.freezeCause === "drive"
        ? " because a drive stopped answering"
        : cause.freezeCause === "memory" ? " because the computer was short of memory" : "";
      return `${BRAND.NAME}'s background service froze${why}, and ${BRAND.NAME} restarted it${atClause}`;
    }
    case "service_restarted":
      return `${BRAND.NAME}'s background service was restarted${atClause}`;
    case "disk_grow":
      return `${BRAND.NAME} grew this computer's disk${cause.fromGb != null ? ` from ${cause.fromGb} GB` : ""} to ${cause.toGb} GB, which restarted the computer${atClause}`;
    case "unknown":
      return `${BRAND.NAME}'s background service stopped unexpectedly${atClause} and started again`;
  }
}

/**
 * The memory words of every restart message: `clause` follows the cause
 * ("(memory was low: 13 of 13 GB swap in use)"), and `note` asks the agent
 * to say when memory is still low. Both are empty when memory was not low.
 * No message asks the agent to fix the machine.
 */
function memoryWords(cause: RestartCause | null | undefined): { clause: string; note: string } {
  const memory = restartCauseMemory(cause);
  const facts = memoryFactsPhrase(memory);
  return {
    clause: facts ? ` (memory was low: ${facts})` : memory ? " (memory was low)" : "",
    note: restartCauseInvolvesMemory(cause) ? ` ${BRAND.NAME} is running again; if memory is still low, say so.` : "",
  };
}

/**
 * The continue prompt of a chat a restart cut short (after a crash, a planned
 * stop, or an accepted update). With no cause it is the prompt sent before
 * causes existed: the update prompt when `acceptedUpdate`, else the restart
 * prompt. With a cause it names the cause and asks the agent to tell the
 * user in one line, then continue.
 */
export function chatRestartResumePrompt(
  cause: RestartCause | null | undefined,
  options: { acceptedUpdate?: boolean } = {},
): string {
  const lead = restartCauseLead(cause);
  if (!lead) return options.acceptedUpdate ? UPDATE_RESUME_PROMPT : RESTART_RESUME_PROMPT;
  const memory = memoryWords(cause);
  return `${lead} while you were working${memory.clause}, so your last turn ended early.${memory.note} Tell the user in one line what happened, then continue the task from where it stopped; do not restart work that already completed.`;
}

/**
 * The continue prompt of a reopened agent CLI that ADE saw at work. With no
 * cause it is `CLI_RESTART_RESUME_PROMPT`.
 */
export function cliRestartResumePrompt(cause: RestartCause | null | undefined): string {
  const lead = restartCauseLead(cause);
  if (!lead) return CLI_RESTART_RESUME_PROMPT;
  const memory = memoryWords(cause);
  return `${lead} while you were working${memory.clause}, so your last turn ended early and any background agents or tasks you started were stopped before they reported back.${memory.note} ${CLI_RESTART_RESUME_TAIL}`;
}

/**
 * Which message a reopened agent CLI gets, from its last known state before
 * the restart. Each message spends one turn, so an idle CLI reopens silently.
 * - `continue` (`cliRestartResumePrompt`): its turn was running, or it waited
 *   on background agents it started (Claude and Copilot hooks), by the CLI's
 *   own signal (or, at a planned stop, its screen).
 * - `inform` (`cliReopenedIdlePrompt`): it waited on the person (an approval
 *   or a question in a turn), whose prompt the restart took away, or its
 *   output looked like a turn someone started but no exact signal said so.
 * - null: idle, its runtime was stopped for good, or it never got a prompt
 *   (`neverPrompted`: nothing to continue or explain, whatever its row said).
 *
 * `vendorPrompt`: what it waited on was the vendor's own screen (a first-run
 * or consent question, a device sign-in, a launch dialog), not a turn's
 * question. That is no wait on the person for this rule: the reopened CLI
 * shows it again, and DAEX never types into it.
 */
export function cliRestartMessage(state: {
  stoppedForGood: boolean;
  midTurn: boolean;
  awaitingUser: boolean;
  guessedTurn: boolean;
  neverPrompted?: boolean;
  vendorPrompt?: boolean;
}): "continue" | "inform" | null {
  if (state.stoppedForGood || state.neverPrompted) return null;
  if (state.midTurn) return "continue";
  if ((state.awaitingUser && !state.vendorPrompt) || state.guessedTurn) return "inform";
  return null;
}

/**
 * Whether `text` is one of DAEX's own restart messages to a reopened CLI
 * (`cliRestartResumePrompt`, `cliReopenedIdlePrompt`). DAEX types them, so
 * they never name the session or become its goal.
 */
export function isCliRestartMessage(text: string | null | undefined): boolean {
  if (typeof text !== "string" || !text) return false;
  const flat = text.replace(/\s+/g, " ").trim();
  return flat === CLI_RESTART_RESUME_PROMPT
    || flat.endsWith(CLI_REOPENED_IDLE_INSTRUCTION)
    || flat.endsWith(CLI_RESTART_RESUME_TAIL);
}

/**
 * The message of a reopened agent CLI that waited on the person, or that
 * looked at work without saying so (`cliRestartMessage`). It says why the
 * session came back and lets an idle agent answer in one line and stop.
 */
export function cliReopenedIdlePrompt(cause: RestartCause | null | undefined): string {
  const memory = memoryWords(cause);
  return `${restartCauseLead(cause) ?? `${BRAND.NAME} restarted`}${memory.clause}, and ${BRAND.NAME} reopened this session.${memory.note} ${CLI_REOPENED_IDLE_INSTRUCTION}`;
}

/** A few words for the terminal line: "The computer restarted (memory was low)". */
function restartCauseShort(cause: RestartCause): string {
  const memory = restartCauseInvolvesMemory(cause) ? " (memory was low)" : "";
  switch (cause.kind) {
    case "update":
      return `${BRAND.NAME} restarted for an update${cause.version?.trim() ? ` to ${cause.version.trim()}` : ""}`;
    case "computer_restarted":
      return `The computer restarted${memory}`;
    case "service_restarted_by_watchdog":
      return `${BRAND.NAME}'s background service froze and restarted${memory}`;
    case "service_restarted":
      return `${BRAND.NAME}'s background service was restarted`;
    case "disk_grow":
      return `${BRAND.NAME} grew the disk to ${cause.toGb} GB (the computer restarted)`;
    case "unknown":
      return `${BRAND.NAME} restarted unexpectedly${memory}`;
  }
}

/**
 * The one line a reopened agent CLI shows in its own terminal, so every viewer
 * of the session (this desktop, another computer, a phone) sees why it came
 * back. `unexpected`: the runtime crashed, was killed, or lost power, rather
 * than stopping on purpose. `told`: what the agent hears once the CLI is
 * ready: `continued` (its turn was running, it gets the continue prompt),
 * `informed` (it hears why the session came back), or null (nothing).
 * `cause`, when known, names why in a few words.
 */
export function cliReopenedNotice(args: {
  unexpected: boolean;
  told: "continued" | "informed" | null;
  cause?: RestartCause | null;
}): string {
  const restarted = args.cause
    ? restartCauseShort(args.cause)
    : args.unexpected ? `${BRAND.NAME} restarted unexpectedly` : `${BRAND.NAME} restarted`;
  if (args.told === "continued") return `${restarted} during a turn. It reopened this session and tells the agent to continue.`;
  if (args.told === "informed") return `${restarted} and reopened this session. It tells the agent what happened.`;
  return `${restarted} and reopened this session.`;
}

/**
 * Written into a CLI's terminal as ADE stops, when ADE cannot reopen that CLI
 * afterwards (Devin: ADE never learns its resume id). The ended terminal keeps
 * the line, so the person knows why it stays closed.
 */
export const CLI_NOT_REOPENED_NOTICE =
  `${BRAND.NAME} is stopping and cannot reopen this Devin session after it starts again. Start Devin again to go on.`;

/**
 * Automatic resumes in a row before a chat waits for the user. A chat whose
 * resumed turn is cut off by another restart, again and again, is likely what
 * keeps stopping ADE (T3 #18461).
 */
export const MAX_CONSECUTIVE_RESTART_RESUMES = 3;

/**
 * How long after a restart cut work off ADE still continues it by itself.
 * Past this the work is stale: a chat, a CLI, or a brain's record of what
 * was at work when it stopped (`recordPlannedBrainStop`) continues nothing.
 */
export const RESTART_RESUME_MAX_AGE_MS = 6 * 60 * 60_000;

/**
 * Why a chat a restart cut short does not continue by itself, or null when it
 * does. One owner for the rule, so the notice and the resume always agree.
 */
export type RestartResumeHold = "disabled" | "stale" | "awaiting_user" | "capped" | "archived";

export function restartResumeHold(args: {
  continueEnabled: boolean;
  recent: boolean;
  awaitingUser: boolean;
  capped: boolean;
  /**
   * Only archive holds a resume. Settle is a classification and stops nothing,
   * so a settled chat resumes like any other (and the resumed turn unsettles it).
   */
  archived: boolean;
}): RestartResumeHold | null {
  if (args.archived) return "archived";
  // Before the setting and the age: the notice must ask for the answer, not
  // offer a generic "retry or continue".
  if (args.awaitingUser) return "awaiting_user";
  if (!args.continueEnabled) return "disabled";
  if (!args.recent) return "stale";
  if (args.capped) return "capped";
  return null;
}

const RESTART_INTERRUPTED_NOTICE_PREFIX = `${BRAND.NAME} restarted while `;
// Notices written before the rename start with the old name.
const LEGACY_RESTART_INTERRUPTED_NOTICE_PREFIX = `${BRAND.FORMER_NAME} restarted while `;

/** A notice `restartInterruptedNotice` wrote. The transcript adds its time. */
export function isRestartInterruptedNotice(message: string | null | undefined): boolean {
  return typeof message === "string" && (message.startsWith(RESTART_INTERRUPTED_NOTICE_PREFIX) || message.startsWith(LEGACY_RESTART_INTERRUPTED_NOTICE_PREFIX));
}

/** The notice for a turn a restart cut short, by what happens next. */
export function restartInterruptedNotice(args: {
  announceThisTurn: boolean;
  hold: RestartResumeHold | null;
  cancelledLine: string;
}): string {
  const { hold, cancelledLine } = args;
  if (args.announceThisTurn) {
    return `${BRAND.NAME} restarted while this response was running. The interrupted turn was closed; the agent is told on this turn.${cancelledLine}`;
  }
  if (hold === null) {
    return `${BRAND.NAME} restarted while this response was running. The agent picks up where it stopped.${cancelledLine}`;
  }
  if (hold === "awaiting_user") {
    return `${BRAND.NAME} restarted while this chat was waiting for your answer, so it doesn't continue on its own. Send your answer as a message to continue.${cancelledLine}`;
  }
  if (hold === "capped") {
    return `${BRAND.NAME} restarted while this response was running, again. It already continued this chat ${MAX_CONSECUTIVE_RESTART_RESUMES} times in a row, so it waits for you now. Send a message to continue.${cancelledLine}`;
  }
  return `${BRAND.NAME} restarted while this response was running. The interrupted turn was closed; retry or continue when ready.${cancelledLine}`;
}

/**
 * The streak the next restart-resume of a chat would have, from its previous
 * resume row (same deterministic id) and when the chat last finished a turn.
 * The streak starts again when the user stepped in (the row was cancelled, or
 * a message of theirs came after the row fired), a resumed turn finished
 * normally after the row fired, or the row came from an update the user
 * accepted (streak 0).
 */
export function nextRestartResumeStreak(
  previous: {
    source?: string | null;
    status?: string | null;
    lastFiredAt?: number | null;
    terminalAt?: number | null;
    restartResumeStreak?: number | null;
  } | null | undefined,
  idleSinceAt: string | null | undefined,
  lastUserMessageAt?: string | null,
): number {
  if (!previous || previous.source !== UPDATE_RESUME_SCHEDULED_WORK_SOURCE) return 1;
  if (previous.status === "cancelled") return 1;
  const firedAt = previous.lastFiredAt ?? previous.terminalAt ?? null;
  const after = (iso: string | null | undefined): boolean => {
    const at = iso ? Date.parse(iso) : Number.NaN;
    return firedAt != null && Number.isFinite(at) && at > firedAt;
  };
  if (after(idleSinceAt) || after(lastUserMessageAt)) return 1;
  return (previous.restartResumeStreak ?? 0) + 1;
}

/** One piece of background work a restart cancelled. */
export type RestartCancelledWork = {
  kind: "command" | "monitor" | "subagent" | "workflow" | "task";
  label: string;
  /**
   * The row this came from (`command:<task id>` / `subagent:<task id>`), set by
   * `collectRestartCancelledWork` so a chat can remember what it already reported.
   */
  id?: string;
};

/** Stop reasons the orphan sweep stamps when the process that owned a row is gone. */
const RESTART_STOP_REASONS: ReadonlySet<string> = new Set([
  CHAT_STOP_REASON_BRAIN_RESTARTED,
  CHAT_STOP_REASON_FOREIGN_BRAIN,
  LEGACY_CHAT_STOP_REASON_BRAIN_RESTARTED,
  LEGACY_CHAT_STOP_REASON_FOREIGN_BRAIN,
]);

/** The summaries the orphan sweep gives rows whose process died. */
const ORPHAN_RESTART_SUMMARIES = new Set<string>([
  ORPHAN_BACKGROUND_SUMMARY,
  ORPHAN_SUBAGENT_NO_REPORT_SUMMARY,
]);

/** The note names at most this many; the rest are counted. */
export const RESTART_CANCELLED_WORK_LIMIT = 10;
const RESTART_CANCELLED_LABEL_CHARS = 120;

function clampLabel(label: string): string {
  const flat = label.replace(/\s+/g, " ").trim();
  return flat.length <= RESTART_CANCELLED_LABEL_CHARS
    ? flat
    : `${flat.slice(0, RESTART_CANCELLED_LABEL_CHARS - 1).trimEnd()}…`;
}

/**
 * The background work a transcript still shows as running — exactly what the
 * dead process took with it. Spawned ADE chats (`chat:` task ids) are not in
 * the list: they are chats of their own and survive the restart.
 *
 * `options.excludeIds` drops rows by their `id` (`command:…` / `subagent:…`):
 * ones a previous recovery already reported, and ones the stale-run sweep
 * leaves running because their delegate is still alive.
 */
export function collectRestartCancelledWork(
  events: AgentChatEventEnvelope[],
  options?: { excludeIds?: ReadonlySet<string> },
): RestartCancelledWork[] {
  const excluded = (kindPrefix: "command" | "subagent", id: string): boolean =>
    options?.excludeIds?.has(`${kindPrefix}:${id}`) === true;
  const out: RestartCancelledWork[] = [];
  const seen = new Set<string>();
  // The orphan sweep may already have closed the dead process's rows by the
  // time recovery reads them. Those still count when they were closed after
  // the chat's last finished turn — that is this restart's damage.
  let lastDoneAt = "";
  for (const envelope of events) {
    if (envelope.event.type === "done" && envelope.timestamp > lastDoneAt) lastDoneAt = envelope.timestamp;
  }
  // The stale-run sweep closes a dead process's rows before recovery reads them
  // (it is what runs recovery for an untouched chat). It closes a subagent row
  // with the agent's last progress text or "Stopped: the ADE brain restarted",
  // not one of the summaries above, so its attribution (the brain restarted,
  // or another brain took the chat over) is what marks the row as this
  // restart's damage. Spawn names come from `subagent_started`: a row's label
  // follows its progress ("Running Sleep 590 seconds…"), not what the agent
  // was asked to do.
  const restartClosedIds = new Set<string>();
  const spawnNameById = new Map<string, string>();
  // A spawned ADE chat starts as `chat:<child id>`, but its row is keyed by the
  // child's id (`agentId`), and the sweep closes it under that bare id. Both
  // name a chat of its own that outlives the restart, never lost work.
  const spawnedChatRowIds = new Set<string>();
  for (const envelope of events) {
    const event = envelope.event;
    if (event.type === "subagent_started") {
      const name = event.description?.trim();
      if (name && !spawnNameById.has(event.taskId)) spawnNameById.set(event.taskId, name);
      const taskId = event.taskId?.trim() ?? "";
      if (taskId.startsWith("chat:")) {
        spawnedChatRowIds.add(taskId);
        spawnedChatRowIds.add(taskId.slice("chat:".length));
        const agentId = typeof event.agentId === "string" ? event.agentId.trim() : "";
        if (agentId) spawnedChatRowIds.add(agentId);
      }
      continue;
    }
    if (event.type === "subagent_result" || event.type === "scheduled_work_update") {
      const id = event.type === "subagent_result" ? event.taskId : event.id;
      if (event.stopReason && RESTART_STOP_REASONS.has(event.stopReason) && envelope.timestamp > lastDoneAt) {
        restartClosedIds.add(id);
      }
    }
  }
  const closedByRestart = (
    summary: string | null | undefined,
    at: string | null | undefined,
    id: string,
  ): boolean =>
    restartClosedIds.has(id)
    || Boolean(summary && ORPHAN_RESTART_SUMMARIES.has(summary) && (at ?? "") > lastDoneAt);
  for (const item of deriveBackgroundItems(events)) {
    const live = item.status === "running" || item.status === "scheduled";
    if (!live && !closedByRestart(item.summary, item.updatedAt, item.id)) continue;
    const label = clampLabel(backgroundCommandLabel(item.title) || item.title || item.summary || "background command");
    const key = `command:${item.sourceTaskId ?? item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (excluded("command", item.sourceTaskId ?? item.id) || excluded("command", item.id)) continue;
    out.push({ kind: /monitor/i.test(item.title) ? "monitor" : "command", label, id: key });
  }
  for (const snapshot of subagentSnapshotsFromEvents(events)) {
    const live = snapshot.status === "running";
    if (!live && !closedByRestart(snapshot.summary, snapshot.endedAt, snapshot.id)) continue;
    if (snapshot.id.startsWith("chat:") || spawnedChatRowIds.has(snapshot.id)) continue;
    const key = `subagent:${snapshot.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (excluded("subagent", snapshot.id)) continue;
    const kind: RestartCancelledWork["kind"] = snapshot.taskType === "local_workflow"
      ? "workflow"
      : snapshot.taskType === "subagent" || snapshot.kind === "teammate" ? "subagent" : "task";
    out.push({
      kind,
      label: clampLabel(spawnNameById.get(snapshot.id) || snapshot.label || snapshot.name || snapshot.workflowName || "subagent"),
      id: key,
    });
  }
  return out;
}

/**
 * Work the chat is waiting on, as opposed to a watch loop. A lost monitor is
 * reported, but it does not earn a turn of its own: nobody is waiting on it.
 */
export function isAwaitedCancelledWork(work: RestartCancelledWork): boolean {
  return work.kind !== "monitor";
}

/**
 * Sent as the turn that tells a chat its background work was lost while it
 * waited on it. The list itself rides the pending restart note, which every
 * provider puts ahead of this prompt.
 */
export const BACKGROUND_WORK_LOST_RESUME_PROMPT =
  `Background work you were waiting on was stopped before it reported back (${BRAND.NAME}'s notice above lists it). Re-run what you still need, then carry on; do not redo work that already finished.`;

export const BACKGROUND_WORK_LOST_RESUME_REASON = "Resume after background work was lost";

/**
 * The one-time note the next turn carries when ADE ended the agent process
 * while background work it started was still running, without a brain restart
 * (a model or MCP change, a restart of the agent session, the process exiting).
 * `cause` says why the process ended, as a parenthetical ("ADE shut down").
 */
export function buildBackgroundWorkLostNote(args: {
  cause: string;
  lost: readonly RestartCancelledWork[];
}): string | null {
  if (args.lost.length === 0) return null;
  const lines = [
    `This chat's agent process ended (${args.cause}). This background work you started ended with it and will not report back:`,
  ];
  for (const work of args.lost.slice(0, RESTART_CANCELLED_WORK_LIMIT)) {
    lines.push(`- ${work.kind}: ${clampLabel(work.label) || work.kind}`);
  }
  if (args.lost.length > RESTART_CANCELLED_WORK_LIMIT) {
    lines.push(`- and ${args.lost.length - RESTART_CANCELLED_WORK_LIMIT} more`);
  }
  lines.push("Start again whatever of it you still need.");
  return lines.join("\n");
}

/**
 * Why ADE ended an agent process that still ran background work. Decides the
 * notice copy and whether the chat gets a turn to re-run the work:
 *   • reconfigure / runtime_exit / explicit_restart — a chat that sat waiting
 *     on the work is woken now (once per chain),
 *   • shutdown — same, but the wake is armed for restart recovery,
 *   • brain_restart — found by restart recovery (a crash, or a shutdown that
 *     could not record it); the recovery wake is a durable resume row,
 *   • user_stop / closed / eviction — the agent is told on its next turn and
 *     nothing starts on its own.
 */
export type BackgroundLossCause =
  | "reconfigure"
  | "runtime_exit"
  | "shutdown"
  | "brain_restart"
  | "explicit_restart"
  | "user_stop"
  | "closed"
  | "eviction";

/** The parenthetical that says why the process ended, for the note and the notice. */
export const BACKGROUND_LOSS_CAUSE_COPY: Record<BackgroundLossCause, string> = {
  reconfigure: `${BRAND.NAME} restarted it after the chat's model, MCP servers, account or settings changed`,
  runtime_exit: "it exited on its own",
  shutdown: `${BRAND.NAME} shut down`,
  brain_restart: `${BRAND.NAME} restarted`,
  explicit_restart: "the agent session was restarted",
  user_stop: "the chat was stopped",
  closed: "the chat was closed",
  eviction: `it was silent for hours and ${BRAND.NAME} reclaimed it`,
};

/** The cause a runtime teardown reason stands for. */
export function backgroundLossCauseForTeardown(reason: string): BackgroundLossCause {
  switch (reason) {
    case "idle_ttl":
    case "budget_eviction":
      return "eviction";
    case "pool_compaction":
    case "model_switch":
    case "restart":
    case "paused_run":
      return "reconfigure";
    case "project_close":
    case "shutdown":
      return "shutdown";
    default:
      return "closed";
  }
}

/** The cause a Claude query reset reason stands for. */
export function backgroundLossCauseForQueryReset(reason: string): BackgroundLossCause {
  if (reason === "interrupt") return "user_stop";
  if (reason === "timeout") return "runtime_exit";
  return "reconfigure";
}

/** What happens next for a loss: a turn now, one already pending, one after restart, or none. */
export type BackgroundLossWake = "now" | "already_pending" | "after_restart" | "this_turn" | "none";

const BACKGROUND_LOSS_WAKE_COPY: Record<BackgroundLossWake, string> = {
  now: `${BRAND.NAME} asked the agent to re-run what it still needs.`,
  already_pending: "The agent's pending re-run turn is told about it too.",
  after_restart: `When ${BRAND.NAME} starts again, it asks the agent to re-run what it still needs.`,
  this_turn: "The agent is told on this turn.",
  none: "The agent is told on its next turn.",
};

const LOSS_NOTICE_NAMES = 3;
const LOSS_NOTICE_NAME_CHARS = 60;

/**
 * The chat notice for background work lost with the agent process.
 * `restartCause`, when this brain knows why the previous one ended, names it
 * for a `brain_restart` loss ("DAEX restarted for an update to 1.2.3").
 */
export function formatBackgroundLossNotice(args: {
  cause: BackgroundLossCause;
  lost: readonly RestartCancelledWork[];
  wake: BackgroundLossWake;
  restartCause?: RestartCause | null;
}): string {
  const { lost } = args;
  const names = lost
    .slice(0, LOSS_NOTICE_NAMES)
    .map((work) => {
      const flat = work.label.replace(/\s+/g, " ").trim() || work.kind;
      return flat.length > LOSS_NOTICE_NAME_CHARS
        ? `${flat.slice(0, LOSS_NOTICE_NAME_CHARS - 1).trimEnd()}…`
        : flat;
    })
    .join(", ");
  const more = lost.length > LOSS_NOTICE_NAMES ? ` and ${lost.length - LOSS_NOTICE_NAMES} more` : "";
  const count = lost.length === 1 ? "1 background job" : `${lost.length} background jobs`;
  const why = args.cause === "brain_restart" && args.restartCause
    ? restartCauseShort(args.restartCause)
    : BACKGROUND_LOSS_CAUSE_COPY[args.cause];
  return `${count} ended with the agent process (${why}): ${names}${more}. ${BACKGROUND_LOSS_WAKE_COPY[args.wake]}`;
}

/** Append a note to a pending one; a note already pending is not repeated. */
export function mergePendingRestartNote(existing: string | null | undefined, next: string): string {
  const current = existing?.trim() ?? "";
  const addition = next.trim();
  if (!current) return addition;
  if (!addition || current.includes(addition)) return current;
  return `${current}\n\n${addition}`;
}

/** Clock slack between a chat's events and the brain's run record and last heartbeat. */
const RESTART_CAUSE_CHAT_SLACK_MS = 60_000;

/**
 * The restart cause, when it is the restart that cut this chat off: the chat
 * has an event from the run that restart ended (from the previous brain's
 * start to `cause.endedAtMs`, never past this brain's start, whose own
 * events say nothing about that run). A chat with none lost its work at an
 * older restart (the brain restarted again before this recovery, and the run
 * in between never touched the chat), so its cause is unknown here: null.
 */
export function restartCauseForChat(args: {
  cause: RestartCause | null;
  /** When the brain the cause describes started, and when the next one (this one) did. */
  run: { startedAtMs: number; nextStartedAtMs: number } | null;
  /** The chat's transcript events. */
  events: Iterable<{ timestamp?: string | null }>;
}): RestartCause | null {
  const { cause, run } = args;
  if (!cause || !run || !Number.isFinite(run.startedAtMs) || !Number.isFinite(run.nextStartedAtMs)) return null;
  if (cause.endedAtMs == null || !Number.isFinite(cause.endedAtMs)) return null;
  const from = run.startedAtMs - RESTART_CAUSE_CHAT_SLACK_MS;
  const to = Math.min(cause.endedAtMs + RESTART_CAUSE_CHAT_SLACK_MS, run.nextStartedAtMs);
  for (const event of args.events) {
    const atMs = event.timestamp ? Date.parse(event.timestamp) : Number.NaN;
    if (atMs >= from && atMs <= to) return cause;
  }
  return null;
}

/**
 * The one-time note the next turn carries after a restart. It goes to the
 * model only — never a user bubble — and is cleared once delivered. `cause`,
 * when this brain knows why the previous one ended, names it; with none the
 * note says only that ADE restarted.
 */
export function buildRestartNote(args: {
  interruptedTurn: boolean;
  cancelled: readonly RestartCancelledWork[];
  cause?: RestartCause | null;
}): string | null {
  if (!args.interruptedTurn && args.cancelled.length === 0) return null;
  const restarted = args.cause ? restartCauseShort(args.cause) : `${BRAND.NAME} restarted`;
  const lines = [
    args.interruptedTurn
      ? `${restarted} while your previous turn was running, so that turn ended early.`
      : `${restarted} since your previous turn.`,
  ];
  if (args.cancelled.length > 0) {
    lines.push("This background work was cancelled by the restart and is no longer running:");
    for (const work of args.cancelled.slice(0, RESTART_CANCELLED_WORK_LIMIT)) {
      lines.push(`- ${work.kind}: ${work.label}`);
    }
    if (args.cancelled.length > RESTART_CANCELLED_WORK_LIMIT) {
      lines.push(`- and ${args.cancelled.length - RESTART_CANCELLED_WORK_LIMIT} more`);
    }
    lines.push("Start again whatever of it you still need.");
  }
  return lines.join("\n");
}
