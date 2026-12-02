import fs from "node:fs";
import {
  CLI_TURN_HOOK_SOCKET_ENV,
  CLI_TURN_HOOK_TOKEN_ENV,
  claudeHookPayloadSummary,
  claudeHookReadsTranscriptGoal,
  claudeTranscriptGoalSummary,
} from "../../desktop/src/main/services/pty/cliTurnSignals";
import {
  CLAUDE_WORKTREE_CREATE_GUARD_HOOK_MODE,
  CLAUDE_WORKTREE_GUARD_HOOK_MODE,
  CLAUDE_WORKTREE_REFUSAL,
  claudeAgentCallAsksForWorktree,
  claudeWorktreeDenyOutput,
} from "../../desktop/src/main/services/chat/claudeMachineLaunch";

/**
 * `ade __ade-cli-turn-hook claude|codex <session-id>`: the command ADE's Claude
 * hooks and its Codex Stop hook run (pty/cliTurnSignals.ts). It reads the hook's JSON from stdin and hands
 * the few fields that say where the turn is to the runtime that owns the
 * terminal, named by `ADE_CLI_TURN_HOOK_SOCKET`.
 *
 * It must never get in Claude's way: it prints nothing, always exits 0, gives
 * up after a few seconds, and does nothing when ADE is gone. `--socket` makes
 * the call go to that runtime only; it never starts or replaces a brain.
 */

const STDIN_LIMIT_BYTES = 256 * 1024;
const STDIN_WAIT_MS = 2_000;
const REPORT_DEADLINE_MS = 5_000;

type RunCli = (argv: string[]) => Promise<{ output: string; exitCode: number }>;

function readHookStdin(): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (stdin.isTTY) {
      resolve("");
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdin.removeAllListeners("data");
      stdin.pause();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, STDIN_WAIT_MS);
    stdin.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > STDIN_LIMIT_BYTES) {
        // A payload this big carries a transcript or a prompt, not a state; the
        // fields ADE reads come first, so what was read is enough.
        chunks.push(buffer.subarray(0, Math.max(0, buffer.length - (size - STDIN_LIMIT_BYTES))));
        finish();
        return;
      }
      chunks.push(buffer);
    });
    stdin.once("end", finish);
    stdin.once("error", finish);
  });
}

function parsePayload(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    // A payload cut at the size limit no longer parses; pick the fields out.
    const pick = (key: string): string | null => {
      const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw);
      return match?.[1] ?? null;
    };
    const event = pick("hook_event_name");
    if (!event) return null;
    const payload: Record<string, unknown> = { hook_event_name: event };
    for (const key of ["prompt_id", "turn_id", "notification_type", "tool_name", "agent_id", "agent_type", "transcript_path"]) {
      const value = pick(key);
      if (!value) continue;
      // A path's backslashes are JSON escapes here.
      try {
        payload[key] = JSON.parse(`"${value}"`) as string;
      } catch {
        payload[key] = value;
      }
    }
    return payload;
  }
}

/** The transcript's last part; a goal row is small and Claude writes one each turn. */
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/**
 * The goal Claude's transcript last recorded (`claudeTranscriptGoalSummary`),
 * read from its tail only, once per hook event. Empty on any failure: the
 * summary then goes without it, as before.
 */
function readTranscriptGoal(payload: Record<string, unknown>): Record<string, string> {
  const transcriptPath = typeof payload.transcript_path === "string" ? payload.transcript_path.trim() : "";
  if (!transcriptPath || !transcriptPath.endsWith(".jsonl")) return {};
  let fd: number | null = null;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    if (length <= 0) return {};
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.subarray(0, read).toString("utf8").split(/\r?\n/u);
    if (size > length) lines.shift();
    return claudeTranscriptGoalSummary(lines);
  } catch {
    return {};
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Already closed.
      }
    }
  }
}

/**
 * `ade __ade-cli-turn-hook claude-worktree-guard`: the PreToolUse hook a Claude
 * terminal gets while this machine keeps Claude's own worktrees off
 * (Settings › Providers › Claude). It prints a deny for an Agent call that
 * asks for `isolation: "worktree"` and nothing for any other call. Unlike the
 * turn hooks it is synchronous, and it still exits 0 on anything unexpected,
 * so a broken payload lets the call through rather than wedging Claude.
 */
async function runClaudeWorktreeGuard(): Promise<void> {
  const payload = parsePayload(await readHookStdin());
  if (!payload) return;
  if (payload.hook_event_name !== "PreToolUse") return;
  if (!claudeAgentCallAsksForWorktree(payload.tool_name, payload.tool_input)) return;
  // The caller exits right after; a pipe write on macOS and Windows is async,
  // so wait for it to land.
  await new Promise<void>((resolve) => {
    process.stdout.write(`${JSON.stringify(claudeWorktreeDenyOutput())}\n`, () => resolve());
  });
}

/**
 * `ade __ade-cli-turn-hook claude-worktree-create-guard`: the WorktreeCreate
 * hook a Claude terminal gets while this machine keeps Claude's own worktrees
 * off. It fails on purpose (the refusal on stderr, exit 1), which is how a
 * WorktreeCreate hook stops Claude Code making the worktree.
 */
async function runClaudeWorktreeCreateGuard(): Promise<number> {
  await new Promise<void>((resolve) => {
    process.stderr.write(`${CLAUDE_WORKTREE_REFUSAL}\n`, () => resolve());
  });
  return 1;
}

/** The exit code the hook process ends with: 0, except a guard that refuses. */
export async function runCliTurnHook(argv: string[], runCli: RunCli): Promise<number> {
  try {
    if (argv[0]?.trim() === CLAUDE_WORKTREE_CREATE_GUARD_HOOK_MODE) {
      return await runClaudeWorktreeCreateGuard();
    }
    if (argv[0]?.trim() === CLAUDE_WORKTREE_GUARD_HOOK_MODE) {
      await runClaudeWorktreeGuard();
      return 0;
    }
    const provider = argv[0]?.trim() ?? "";
    const sessionId = argv[1]?.trim() ?? "";
    const socketPath = process.env[CLI_TURN_HOOK_SOCKET_ENV]?.trim() ?? "";
    // `codex`: the Stop hook DAEX adds to a Codex launch, read the same way
    // (`buildCodexReplyHookConfigArgs`).
    if ((provider !== "claude" && provider !== "codex") || !sessionId || !socketPath) return 0;
    const payload = parsePayload(await readHookStdin());
    if (!payload) return 0;
    const summary = claudeHookPayloadSummary(payload);
    if (!summary.hook_event_name) return 0;
    // A goal the person approved inside Claude's TUI fires no hook; its
    // transcript has it (`claudeTranscriptGoalSummary`).
    if (provider === "claude" && claudeHookReadsTranscriptGoal(summary)) Object.assign(summary, readTranscriptGoal(payload));
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      runCli([
        "--socket",
        socketPath,
        "actions",
        "run",
        "session.reportCliTurnSignal",
        "--input-json",
        JSON.stringify({ sessionId, provider, payload: summary, token: process.env[CLI_TURN_HOOK_TOKEN_ENV]?.trim() ?? "" }),
      ]).catch(() => null),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, REPORT_DEADLINE_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  } catch {
    // Claude's turn does not wait on ADE, and a hook failure must not show.
  }
  return 0;
}
