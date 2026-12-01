/**
 * Exact turn status for tracked agent CLIs, from the CLIs' own signals.
 *
 * A chat knows when its turn starts, ends and waits on the person because the
 * SDK says so. A CLI in a terminal only shows a screen; where the CLI gives a
 * signal of its own, DAEX reads that instead of guessing from output. Every
 * source feeds one tracker (`turnSignals/turnState.ts`), so a turn's start and
 * end are announced the same way for all. By source (`turnSignals/`):
 *
 * - `claudeHooks.ts`: Claude Code's hooks, which DAEX adds to the launch
 *   (`--settings`); each runs `ade __ade-cli-turn-hook claude <id>`. Also the
 *   subagents beside a turn and the terminal's `/goal`.
 * - `copilotHooks.ts`: Copilot's HTTP hooks, from a plugin DAEX hands the
 *   terminal (`--plugin-dir`).
 * - `codexSignals.ts`: Codex's OSC 7501 state, and the Stop hook DAEX adds
 *   for the reply's line.
 * - `osc7501.ts`: Antigravity's and the vendor CLIs' OSC 7501 state (Muse,
 *   Kimi, Grok, Devin, Droid, Pi, Qwen), and `oscTurnSignalFor`, the one entry
 *   point for every OSC 7501 report, Codex's included.
 * - `openCodeEvents.ts`: an OpenCode terminal's turn, goal and reply, from the
 *   events of the DAEX OpenCode server its TUI is attached to.
 * - `firstRunPrompts.ts`: vendor first-run questions that no signal reports.
 *
 * A CLI with no signal of its own keeps the screen guesses (`heuristic`).
 * These modules are pure: they hold no timers and touch no service. This file
 * re-exports them, so imports of `cliTurnSignals` keep working.
 */

export * from "./turnSignals/turnState";
export { AGENT_CLI_SUBTITLE_MAX_CHARS, agentCliSubtitleLine } from "./turnSignals/text";
export * from "./turnSignals/claudeHooks";
export * from "./turnSignals/copilotHooks";
export * from "./turnSignals/codexSignals";
export * from "./turnSignals/osc7501";
export * from "./turnSignals/openCodeEvents";
export * from "./turnSignals/firstRunPrompts";
