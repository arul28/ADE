import { describe, expect, it } from "vitest";
import type { TerminalResumeProvider } from "../../../shared/types";
import { agentCliInterruptKeys, isAgentCliInterruptWrite } from "./agentCliKeys";

const ESC = "\x1b";
const CTRL_C = "\x03";

describe("agentCliInterruptKeys", () => {
  // Each CLI's own stop key (its on-screen hint or docs). A wrong key leaves a
  // turn running (Devin needs Esc twice, Copilot and Grok ignore one Esc), or
  // reads a person's Esc as a stop that never happened.
  it.each<[TerminalResumeProvider, string[]]>([
    ["claude", [ESC]],
    ["codex", [ESC]],
    ["qwen", [ESC]],
    ["kimi", [ESC]],
    ["pi", [ESC]],
    ["droid", [ESC]],
    ["muse", [ESC]],
    ["antigravity", [ESC]],
    ["opencode", [ESC, ESC]],
    ["devin", [ESC, ESC]],
    ["cursor", [CTRL_C]],
    ["copilot", [CTRL_C]],
    ["grok", [CTRL_C]],
  ])("%s stops on %j", (provider, keys) => {
    expect(agentCliInterruptKeys(provider).keys).toEqual(keys);
    expect(isAgentCliInterruptWrite(provider, ESC)).toBe(keys.includes(ESC));
    expect(isAgentCliInterruptWrite(provider, CTRL_C)).toBe(true);
  });
});
