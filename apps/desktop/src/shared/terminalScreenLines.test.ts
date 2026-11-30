import { describe, expect, it } from "vitest";
import { isAgentCliContentLine } from "./terminalScreenLines";

describe("isAgentCliContentLine", () => {
  it.each([
    // Claude Code: spinner verbs, bare and broken by separate cursor moves.
    ["Marinating…", false],
    ["Mari ing…", false],
    ["Mari ing… (3s · ↓ 12 tokens", false],
    ["✢ ✶ * ✶ 4", false],
    // The input box: the prompt mark, its placeholder, and a framed one.
    ["❯", false],
    ['─❯ Try "fix typecheck errors"', false],
    ["› Explain this codebase", false],
    ["│ > Type your message or @path/to/file │", false],
    // Footers and dialog footers.
    ["Enter to confirm · Esc to cancel", false],
    ["⏎ send ⇧⏎ newline ⌃T transcript ⌃C quit", false],
    ["enter send ctrl+p commands", false],
    ["/ commands · ? help", false],
    ["Context left until auto-compact: 9%", false],
    // Lone status words and glyphs (Copilot, Grok).
    ["● Working", false],
    ["– –", false],
    ["|", false],
    // What the agent said or ran.
    ["⏺ I fixed the typecheck errors in foo.ts", true],
    ["⏺ Bash(npm run typecheck)", true],
    ["• Edited src/app.ts (+3 -1)", true],
    ["Open a new tab to show the preview", true],
    ["Press Enter or Esc to close the dialog in the settings tab", true],
  ])("%j → %s", (line, expected) => {
    expect(isAgentCliContentLine(line)).toBe(expected);
  });
});
