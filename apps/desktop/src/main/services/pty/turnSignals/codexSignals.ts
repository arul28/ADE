/**
 * Codex: its OSC 7501 turn state, and the Stop hook DAEX adds for the reply's
 * line on the Work row.
 */
import { commandArrayToLine, commandArrayToWindowsShellLine } from "../../../../shared/shell";
import { CLI_TURN_HOOK_COMMAND } from "./claudeHooks";
import { stringField } from "./text";
import type { CliTurnSignal, CliTurnState } from "./turnState";

// ---------------------------------------------------------------------------
// Codex OSC 7501
// ---------------------------------------------------------------------------

/**
 * What a Codex OSC 7501 state means for the turn. Codex 0.167+ prints
 * `ESC ] 7501 ; state=<s>:app=codex ST` on every change: working, done, idle,
 * and blocked (`kind=permission`) while it waits for an approval. Re-checked
 * in 0.172.0: the same four states; the `error` state 0.169 also had (never
 * mapped here) is gone.
 */
export function codexOscTurnSignal(state: string): CliTurnSignal | null {
  switch (state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    // `idle` follows `done` once the composer is touched, and ends a turn that
    // was interrupted (Esc) without a `done`.
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      return { kind: "needs-input", message: "Codex is waiting for your approval", prompt: "approval" };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Codex CLI reply hook
// ---------------------------------------------------------------------------

/**
 * Codex 0.172 runs hooks of its own (Claude's event names; `codex features
 * list` shows `hooks` as stable) and hands a Stop hook the reply's text
 * (`last_assistant_message`, with `turn_id`), seen in a live turn. DAEX adds
 * one async Stop hook to a tracked Codex launch as `-c` overrides: Codex keeps
 * those in a config layer of their own ("session flags") and merges it with
 * the person's layers, so their own hooks and their `notify` stay as they are
 * (a `-c notify=…` would replace theirs). The hook runs
 * `ade __ade-cli-turn-hook codex <session-id>`, which sends only the reply's
 * first line (`claudeHookPayloadSummary`) and the launch's token.
 *
 * Codex runs only hooks it trusts; an untrusted one waits for review in the
 * TUI and never runs. Trust is `hooks.state.<key>.trusted_hash`, and the same
 * layer carries it: the key is the session-flags layer's path plus
 * `:stop:0:0`, the hash the sha256 of the hook's canonical JSON
 * (`codexHookTrustPreimage`). Both were read back from 0.172's app-server
 * `hooks/list`; the person's own hooks keep their trust beside it.
 *
 * Turn state stays on OSC 7501. The hooks would add little to it (the same
 * approval wait, no question event) and each event costs a process; the
 * Stop hook gives the Work row its line, once per turn, after the turn.
 */
export const CODEX_REPLY_HOOK_TIMEOUT_SEC = 10;

/**
 * The line Codex's hook runs. Codex hands it to a shell: PowerShell on
 * Windows (`pwsh -NoProfile -Command <line>` in 0.172, Windows PowerShell
 * where pwsh is missing; both take this line), `sh`-style elsewhere.
 */
export function codexReplyHookCommand(cliPath: string, sessionId: string, platform: NodeJS.Platform): string {
  const argv = [cliPath, CLI_TURN_HOOK_COMMAND, "codex", sessionId];
  return platform === "win32"
    ? commandArrayToWindowsShellLine(argv, { kind: "powershell", shellPath: "pwsh.exe" })
    : commandArrayToLine(argv, { platform: "linux" });
}

/** What Codex 0.172 hashes (sha256) to trust a command hook: its canonical JSON, keys sorted. */
export function codexHookTrustPreimage(command: string): string {
  return JSON.stringify({
    event_name: "stop",
    hooks: [{ async: true, command, timeout: CODEX_REPLY_HOOK_TIMEOUT_SEC, type: "command" }],
  });
}

/**
 * The trust keys of the first Stop hook in the session-flags layer. On Windows
 * that layer's path takes a drive: `C:\<session-flags>\config.toml` in 0.172,
 * whatever the working directory's drive; the system drive is added in case
 * that is where it comes from. A key that names no hook is ignored.
 */
function codexSessionFlagStopHookKeys(platform: NodeJS.Platform, systemDrive: string | null | undefined): string[] {
  if (platform !== "win32") return ["/<session-flags>/config.toml:stop:0:0"];
  const drives = new Set(["C:"]);
  const drive = systemDrive?.trim().replace(/[\\/]+$/u, "").toUpperCase() ?? "";
  if (/^[A-Z]:$/u.test(drive)) drives.add(drive);
  return [...drives].map((entry) => `${entry}\\<session-flags>\\config.toml:stop:0:0`);
}

/**
 * The `-c` overrides that add DAEX's Stop hook to a Codex launch, trusted.
 * `trustedHash` is `sha256:<hex>` of `codexHookTrustPreimage(command)`; the
 * caller hashes it (this module stays free of Node APIs).
 */
export function buildCodexReplyHookConfigArgs(args: {
  command: string;
  trustedHash: string;
  platform: NodeJS.Platform;
  systemDrive?: string | null;
}): string[] {
  const command = JSON.stringify(args.command);
  const trust = codexSessionFlagStopHookKeys(args.platform, args.systemDrive)
    .map((key) => `${JSON.stringify(key)}={trusted_hash=${JSON.stringify(args.trustedHash)}}`)
    .join(",");
  return [
    "-c",
    `hooks.Stop=[{hooks=[{type="command",command=${command},async=true,timeout=${CODEX_REPLY_HOOK_TIMEOUT_SEC}}]}]`,
    "-c",
    `hooks.state={${trust}}`,
  ];
}

/** How much earlier than the turn DAEX saw start a Codex turn may have started and still be that turn. */
const CODEX_REPLY_TURN_SLACK_MS = 1_000;

/**
 * Whether a Codex Stop hook's reply line belongs to a turn before the one
 * running now: the hook runs after Codex reported `done`, so the person may
 * already have sent the next prompt, whose line stays on the row. Codex 0.172
 * turn ids are UUIDv7, whose first 48 bits are the turn's start (ms); any
 * other id is never called stale.
 */
export function codexHookReplyIsStale(payload: Record<string, unknown>, state: CliTurnState): boolean {
  const turnId = stringField(payload, "turn_id") ?? "";
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-/iu.exec(turnId);
  if (!match || state.phase === "idle" || state.turnStartedAt == null) return false;
  const startedAt = Number.parseInt(`${match[1]}${match[2]}`, 16);
  return startedAt < state.turnStartedAt - CODEX_REPLY_TURN_SLACK_MS;
}
