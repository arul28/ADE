import type { TerminalResumeProvider } from "../../../shared/types";

const ESC = "\x1b";
const CTRL_C = "\x03";

export type AgentCliInterruptKeys = {
  /** Written in order, a short gap apart (`AGENT_CLI_REPEAT_CANCEL_KEY_DELAY_MS`). */
  keys: readonly string[];
  /** What `ade chat interrupt` reports it pressed. */
  label: "esc" | "esc esc" | "ctrl-c";
};

const ESC_ONCE: AgentCliInterruptKeys = { keys: [ESC], label: "esc" };
const ESC_TWICE: AgentCliInterruptKeys = { keys: [ESC, ESC], label: "esc esc" };
const CTRL_C_ONCE: AgentCliInterruptKeys = { keys: [CTRL_C], label: "ctrl-c" };

/**
 * The keys that stop a running turn in each agent CLI's TUI, from the CLI's
 * own hint or docs (checked 2026-12-01):
 * - Esc: Claude and Codex ("esc to interrupt"), Qwen 0.28 ("esc to cancel"),
 *   Kimi 2.8 ("Esc: close dialogs / interrupt streaming"), Pi 1.7
 *   (`app.interrupt` is escape), Droid 1.23 ("ESC stop agent"), Muse 1.4
 *   ("Esc to interrupt"), Antigravity 1.5 ("Press esc to interrupt generation").
 * - Esc twice: OpenCode 2.4 (the first press only arms "esc again to
 *   interrupt") and Devin 3000.15 ("esc twice to interrupt"). Devin's double
 *   Esc at an idle prompt opens its revert picker, so it is sent only mid-turn.
 * - Ctrl-C: Cursor ("ctrl+c to stop"; Esc only closes menus), Copilot 1.0.117
 *   ("ctrl+c stops the turn"; one Esc does nothing, it takes two), and Grok
 *   1.0.92 (Esc mid-turn only shows "Press Ctrl+c to cancel the turn").
 */
const AGENT_CLI_INTERRUPT_KEYS: Readonly<Record<TerminalResumeProvider, AgentCliInterruptKeys>> = {
  claude: ESC_ONCE,
  codex: ESC_ONCE,
  qwen: ESC_ONCE,
  kimi: ESC_ONCE,
  pi: ESC_ONCE,
  droid: ESC_ONCE,
  muse: ESC_ONCE,
  antigravity: ESC_ONCE,
  opencode: ESC_TWICE,
  devin: ESC_TWICE,
  cursor: CTRL_C_ONCE,
  copilot: CTRL_C_ONCE,
  grok: CTRL_C_ONCE,
};

/** The keys that stop `provider`'s running turn; Esc for a CLI DAEX does not know. */
export function agentCliInterruptKeys(provider: TerminalResumeProvider): AgentCliInterruptKeys {
  return AGENT_CLI_INTERRUPT_KEYS[provider] ?? ESC_ONCE;
}

/**
 * A write that is (part of) `provider`'s interrupt: Ctrl-C for every CLI, Esc
 * only for one that Esc stops. With no provider, both count.
 */
export function isAgentCliInterruptWrite(provider: TerminalResumeProvider | null | undefined, data: string): boolean {
  if (data === CTRL_C) return true;
  if (data !== ESC) return false;
  return !provider || agentCliInterruptKeys(provider).keys.includes(ESC);
}
