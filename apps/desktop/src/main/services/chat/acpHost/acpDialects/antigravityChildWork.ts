/**
 * Antigravity's subagents, read from agy's own session logs.
 *
 * `invoke_subagent` returns at once; the subagent runs in agy's process with
 * its own conversation log, and when it finishes it sends the parent a
 * message (a `101` step). What reaches ACP (verified 1.5.19): the turn stays
 * open until its non-daemon subagents and background tasks finish (1.5.15),
 * and what the agent does after a turn, when a daemon task or a subagent
 * wakes it, comes over ACP as it happens (1.5.10): replies, tool calls and
 * permission requests. A subagent's own steps do not; only its tool calls
 * that need approval do, on the parent's session, with a `<childId>:<callId>`
 * tool call id. So the logs are read for subagent cards only:
 *
 * - When a turn ends, ADE reads the steps the turn added: each launch (a
 *   tool step named `invoke_subagent`, whose result names the child's
 *   conversation id) becomes a subagent card; a message from a child already
 *   finished settles its card once the child's own log is done: it ends on
 *   a finished reply, or stays unchanged for a poll (30 s at most), since agy
 *   can write the child's closing reply just after its result. The child's
 *   transcript is read from that log (`antigravitySubagentTranscript.ts`).
 * - While a child is open, a poll (every 2 s, only then, skipped when neither
 *   log changed) reads the child's log for progress and the parent's for the
 *   child's result and any later launch. The agent's own replies are never
 *   read from the log: ACP already carried them.
 * - A chat with an open child counts as busy, so ADE does not close agy's
 *   process (which stops the child) for idling. A child that writes nothing
 *   for 30 minutes is let go.
 * - A tool still running when a turn ends is a daemon command (agy writes it
 *   as a `run_command` step left at RUNNING; it flips to DONE in place when
 *   the command ends, verified 1.5.19). It counts as busy too: closing the
 *   session would cancel it (`session/close` moves it to CANCELED) and its
 *   wake-up would never come. While one runs, the poll re-reads only that
 *   step's status, when the parent's log changed; its output and the reply
 *   it wakes come over ACP, so nothing else is read for it. A command still
 *   running after `SESSION_STALE_AFTER_MS` (3 h, the bar at which a chat
 *   counts as stale) is let go, so a dev server left up does not hold the
 *   process forever.
 *
 * Every read is read-only and bounded (`antigravitySessionLog.ts`).
 */

import fs from "node:fs";

import { SESSION_STALE_AFTER_MS } from "../../../../../shared/sessionCanonicalState";
import type { AcpBackgroundEvent, AcpBackgroundWork } from "../acpHostTypes";
import {
  antigravityConversationFile,
  antigravityLastStepIndex,
  antigravityLaunchedConversationIds,
  readAntigravitySteps,
  type AntigravityStep,
} from "./antigravitySessionLog";

const POLL_MS = 2_000;
/** After the last child settles and the parent's log goes quiet, how long to keep watching for a launch. */
const REPLY_GRACE_MS = 90_000;
/** A child with no new step this long is let go. */
const SILENCE_MS = 30 * 60_000;
/**
 * After a child reports back, its card stays open until its own log goes
 * quiet or ends on a closing reply: agy can write the child's last reply (and
 * settle its `send_message` step) just after the result reaches the parent,
 * and the card's end is when its transcript is read again. At most this long.
 */
const TRAILING_MAX_MS = 30_000;
/** A command still running after the turn is let go this long after it was seen. */
const COMMAND_MAX_MS = SESSION_STALE_AFTER_MS;
const DESCRIPTION_LIMIT = 400;
const SUMMARY_LIMIT = 8_000;
/** Steps per log read, and how many reads one pass may take (a turn of 5,000 steps). */
const READ_BATCH = 200;
const MAX_READ_BATCHES = 25;

type Launch = { role: string; named: boolean; prompt: string; typeName: string | null };

type Child = {
  taskId: string;
  file: string | null;
  cursor: number;
  lastTool: string | null;
  lastActivityAt: number;
  signature: string;
  /** The child's newest step is a reply with text and no tool call: its run ended. */
  endedOnReply: boolean;
  /** The result the child sent its parent, once it did; the card settles after the trailing window. */
  result: { summary: string; at: number } | null;
};

type ToolStep = Extract<AntigravityStep, { kind: "tool" }>;

function parseArgs(args: string): Record<string, unknown> {
  try {
    const value = JSON.parse(args) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseLaunch(args: string): Launch {
  const value = parseArgs(args);
  const str = (key: string) => (typeof value[key] === "string" ? (value[key] as string).trim() : "");
  const role = str("Role");
  return { role: role || "Subagent", named: Boolean(role), prompt: str("Prompt"), typeName: str("TypeName") || null };
}

function bounded(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** Size and mtime of a log and its WAL: a cheap "did anything change" key. */
function logSignature(file: string | null): string {
  if (!file) return "";
  const part = (target: string) => {
    try {
      const stat = fs.statSync(target);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  return `${part(file)}|${part(`${file}-wal`)}`;
}

export function createAntigravityBackgroundWork(args: {
  sessionId: string;
  emit: (events: AcpBackgroundEvent[]) => void;
  cliDir?: string;
  now?: () => number;
}): AcpBackgroundWork {
  const now = args.now ?? Date.now;
  const parentFile = antigravityConversationFile(args.sessionId, args.cliDir);
  // History before this runtime opened is not news.
  let cursor = parentFile ? antigravityLastStepIndex(parentFile) ?? -1 : -1;
  let parentSignature = logSignature(parentFile);
  const launches = new Map<string, Launch>();
  const children = new Map<string, Child>();
  /** Tool steps still running after their turn, by step index: when each was first seen. */
  const commands = new Map<number, number>();
  /** The parent log's signature when the commands' statuses were last read. */
  let commandSignature = "";
  let inTurn = false;
  /** The last time a child settled or the parent's log changed outside a turn. */
  let lastSettledAt = 0;
  let timer: NodeJS.Timeout | null = null;
  let disposed = false;

  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const startTimer = () => {
    if (timer || disposed) return;
    timer = setInterval(tick, POLL_MS);
    timer.unref?.();
  };

  const settle = (childId: string, status: "completed" | "stopped", summary: string, events: AcpBackgroundEvent[]) => {
    const child = children.get(childId);
    if (!child) return;
    children.delete(childId);
    lastSettledAt = now();
    events.push({ kind: "subagent_result", taskId: child.taskId, status, summary: bounded(summary, SUMMARY_LIMIT) });
  };

  const launch = (step: ToolStep, events: AcpBackgroundEvent[]) => {
    const info = launches.get(step.toolCall.id) ?? parseLaunch(step.toolCall.args);
    const ids = antigravityLaunchedConversationIds(step.text);
    ids.forEach((childId, index) => {
      if (children.has(childId)) return;
      children.set(childId, {
        taskId: childId,
        file: antigravityConversationFile(childId, args.cliDir),
        cursor: -1,
        lastTool: null,
        lastActivityAt: now(),
        signature: "",
        endedOnReply: false,
        result: null,
      });
      const label = ids.length > 1 ? `${info.role} ${index + 1}` : info.role;
      events.push({
        kind: "subagent_started",
        taskId: childId,
        label,
        // A card is titled from its description (`deriveSubagentCardName`), so
        // the name the model gave (`Role`) goes there; the prompt stays on the
        // parent's `invoke_subagent` tool row. With no name, the prompt titles it.
        description: bounded(info.named ? label : info.prompt || label, DESCRIPTION_LIMIT),
        agentType: info.typeName,
        parentToolUseId: step.toolCall.id || null,
      });
    });
  };

  /**
   * New parent steps: launches and the results of open children. False when
   * a read failed (a locked log): the caller keeps the old signature so the
   * next tick reads again from the cursor.
   */
  const readParent = (events: AcpBackgroundEvent[]): boolean => {
    if (!parentFile) return true;
    let ok = true;
    // Every unread step, a batch at a time: a long turn can add more than
    // one batch, and a launch past the first must not be missed.
    const steps: AntigravityStep[] = [];
    for (let batch = 0; batch < MAX_READ_BATCHES; batch++) {
      const read = readAntigravitySteps(parentFile, steps.at(-1)?.idx ?? cursor, READ_BATCH);
      if (!read) {
        ok = false;
        break;
      }
      steps.push(...read);
      if (read.length < READ_BATCH) break;
    }
    for (const step of steps) {
      cursor = Math.max(cursor, step.idx);
      if (step.kind === "reply") {
        for (const call of step.toolCalls) {
          if (call.name === "invoke_subagent" && call.id) launches.set(call.id, parseLaunch(call.args));
        }
        continue;
      }
      if (step.kind === "tool") {
        if (step.toolCall.name === "invoke_subagent") launch(step, events);
        // Read outside a turn, a running tool is a daemon command (or work a wake-up started).
        else if (step.status === "running" && !commands.has(step.idx)) commands.set(step.idx, now());
        continue;
      }
      const child = step.kind === "message" && step.senderId ? children.get(step.senderId) : undefined;
      if (step.kind === "message" && child && !child.result) {
        child.result = { summary: step.content || step.title, at: now() };
        // Settles now when the child's log already ends on its closing reply.
        readChild(child, events);
      }
    }
    return ok;
  };

  /**
   * New steps in one child's log: progress while it runs, and the card's end
   * once it reported back and its log is done (`TRAILING_MAX_MS`).
   */
  const readChild = (child: Child, events: AcpBackgroundEvent[]) => {
    const signature = logSignature(child.file);
    const changed = signature !== child.signature;
    const steps = changed && child.file ? readAntigravitySteps(child.file, child.cursor, READ_BATCH) : undefined;
    // A failed read keeps the old signature, so the next tick tries again; so
    // does a full batch, so the next tick reads on to the log's end.
    if (steps) {
      const caughtUp = steps.length < READ_BATCH;
      if (caughtUp) child.signature = signature;
      let lastTool = child.lastTool;
      for (const step of steps) {
        child.cursor = Math.max(child.cursor, step.idx);
        child.lastActivityAt = now();
        child.endedOnReply = step.kind === "reply"
          && step.status === "done"
          && !step.toolCalls.length
          && Boolean(step.text.trim());
        if (step.kind === "reply") {
          const call = step.toolCalls.at(-1);
          if (call) lastTool = call.name;
        }
      }
      // A reply partway through the log is not its end.
      if (!caughtUp) child.endedOnReply = false;
      if (lastTool && lastTool !== child.lastTool && !child.result) {
        child.lastTool = lastTool;
        events.push({ kind: "subagent_progress", taskId: child.taskId, summary: `Running ${lastTool}`, lastToolName: lastTool });
      }
    }
    if (child.result) {
      const at = now();
      const quiet = !changed && at - child.result.at >= POLL_MS;
      if (child.endedOnReply || quiet || at - child.result.at >= TRAILING_MAX_MS) {
        settle(child.taskId, "completed", child.result.summary, events);
      }
      return;
    }
    if (now() - child.lastActivityAt > SILENCE_MS) {
      settle(child.taskId, "stopped", "No result came back from the subagent.", events);
    }
  };

  const readChildren = (events: AcpBackgroundEvent[]) => {
    for (const child of [...children.values()]) readChild(child, events);
  };

  /** Drops the commands that ended. False when a read failed: they are read again next tick. */
  const readCommands = (): boolean => {
    let ok = true;
    for (const idx of [...commands.keys()]) {
      const read = parentFile ? readAntigravitySteps(parentFile, idx - 1, 1) : [];
      if (!read) {
        ok = false;
        continue;
      }
      const step = read[0];
      if (!step || step.idx !== idx || step.kind !== "tool" || step.status !== "running") commands.delete(idx);
    }
    return ok;
  };

  function tick(): void {
    if (disposed) return;
    const events: AcpBackgroundEvent[] = [];
    readChildren(events);
    const signature = logSignature(parentFile);
    if (commands.size) {
      // A command's step changes status in place, so it is re-read, not found past the cursor.
      if (signature !== commandSignature && readCommands()) commandSignature = signature;
      const at = now();
      for (const [idx, since] of commands) {
        if (at - since > COMMAND_MAX_MS) commands.delete(idx);
      }
    }
    if (!inTurn) {
      if (signature !== parentSignature) {
        // The parent is still working: keep watching.
        lastSettledAt = now();
        // Only a full read moves the signature; a locked log is read again next tick.
        if (readParent(events)) parentSignature = signature;
      }
    }
    if (events.length) args.emit(events);
    if (!children.size && !commands.size && now() - lastSettledAt > REPLY_GRACE_MS) stopTimer();
  }

  return {
    turnStarting() {
      if (disposed) return;
      // A launch or result written while idle is reported before the turn's own stream.
      const events: AcpBackgroundEvent[] = [];
      readParent(events);
      if (events.length) args.emit(events);
      inTurn = true;
    },
    turnEnded() {
      if (disposed) return;
      inTurn = false;
      const events: AcpBackgroundEvent[] = [];
      const settledBefore = lastSettledAt;
      const signature = logSignature(parentFile);
      const read = readParent(events);
      // A failed read leaves the signature stale, so the timer's tick reads again.
      if (read) parentSignature = signature;
      if (events.length) args.emit(events);
      if (children.size || commands.size || lastSettledAt !== settledBefore || !read) startTimer();
    },
    hasOpenWork: () => !disposed && children.size + commands.size > 0,
    runningCount: () => (disposed ? 0 : children.size + commands.size),
    dispose() {
      if (disposed) return;
      // agy's process is going away, and its subagents and commands with it.
      const events: AcpBackgroundEvent[] = [];
      for (const [childId, child] of [...children]) {
        if (child.result) settle(childId, "completed", child.result.summary, events);
        else settle(childId, "stopped", "The chat's Antigravity process closed before the subagent reported back.", events);
      }
      commands.clear();
      disposed = true;
      stopTimer();
      if (events.length) args.emit(events);
    },
  };
}
