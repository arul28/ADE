
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_ACTIVITY_VALUES } from "./types/sessions";
import { setAdeCloudSkillVisible } from "./agentSkillRoots";
import {
  buildAdeBootstrapGuidance,
  buildAdePosixTrackedCliActivityGuidance,
  buildAdeRuntimeSocketEnv,
  buildAdeSessionActivityGuidance,
  buildAdeWindowsTrackedCliActivityGuidance,
} from "./adeCliGuidance";

// `ade-cloud` shows only for an account on ADE Cloud's list; these cases are about the rest of the list.
beforeEach(() => setAdeCloudSkillVisible(true));
afterEach(() => setAdeCloudSkillVisible(false));

describe("ADE bootstrap guidance", () => {
  const roots = ["/Applications/ADE.app/Contents/Resources/agent-skills"];

  it("stays within a small budget — the always-on socket/browser/proof tax is gone", () => {
    const bootstrap = buildAdeBootstrapGuidance(roots);

    // The redesign dropped the ~4,300-char blob; the bootstrap must stay tiny
    // Keep the shared lifecycle protocol compact while guarding against
    // regrowth into the old per-domain rulebook. Raised from 2900 on
    // 2026-11-03 (owner-approved) for the one credentials line, after the other
    // lines were shortened to pay for most of it.
    expect(bootstrap.length).toBeLessThan(2950);
  });
});

describe("ADE session activity guidance", () => {
  it("has distinct POSIX and Windows tracked CLI guidance", () => {
    const posix = buildAdePosixTrackedCliActivityGuidance();
    const windows = buildAdeWindowsTrackedCliActivityGuidance();

    expect(posix).toContain('"$DAEX_CLI_PATH" chat activity testing');
    expect(posix).toContain("DAEX_ACTIVITY_SESSION_ID");
    expect(posix).not.toContain("PowerShell");
    expect(windows).toContain("PowerShell");
    expect(windows).toContain("cmd.exe");
    expect(windows).toContain("Git Bash");
    expect(windows).toContain(SESSION_ACTIVITY_VALUES.join(", "));
  });

  it("pins all CLI socket selectors to one exact runtime", () => {
    expect(buildAdeRuntimeSocketEnv(" /runtime/ade.sock ")).toEqual({
      ADE_RPC_URL: "/runtime/ade.sock",
      ADE_RPC_SOCKET_PATH: "/runtime/ade.sock",
      ADE_RUNTIME_SOCKET_PATH: "/runtime/ade.sock",
    });
    expect(buildAdeRuntimeSocketEnv("  ")).toEqual({});
  });

  it("targets a shared OpenCode server at the exact CLI and runtime for both shells", () => {
    const posixGuidance = buildAdeSessionActivityGuidance({
      sessionId: "chat-1",
      cliPath: "/Applications/ADE Beta.app/bin/ade",
      shell: "posix",
      target: { type: "inline", runtimeSocketPath: "/Users/admin/.ade-beta/sock/ade.sock" },
    });
    const powershellGuidance = buildAdeSessionActivityGuidance({
      sessionId: "chat-1",
      cliPath: "C:\\Program Files\\ADE Beta\\ade.exe",
      shell: "powershell",
      target: { type: "inline", runtimeSocketPath: "C:\\Users\\admin\\.ade-beta\\sock\\ade.sock" },
    });

    expect(posixGuidance).toContain(
      "DAEX_DEFAULT_ROLE='agent' DAEX_CHAT_SESSION_ID='chat-1' DAEX_RPC_URL='/Users/admin/.ade-beta/sock/ade.sock' DAEX_RPC_SOCKET_PATH='/Users/admin/.ade-beta/sock/ade.sock' DAEX_RUNTIME_SOCKET_PATH='/Users/admin/.ade-beta/sock/ade.sock' '/Applications/ADE Beta.app/bin/ade' chat activity debugging --session 'chat-1'",
    );
    // The label is reset through the same command: `clear` takes the value's
    // place, so the guidance names it with the closed value set rather than as
    // a second full command line.
    expect(posixGuidance).toMatch(/or clear/);
    // The example value is a placeholder the agent replaces: the line names the
    // closed set it may choose from, with `clear` as the reset.
    expect(posixGuidance).toContain(SESSION_ACTIVITY_VALUES.join(", "));
    expect(posixGuidance).not.toContain("$DAEX_CLI_PATH");
    expect(powershellGuidance).toContain(
      "$env:DAEX_DEFAULT_ROLE = 'agent'; $env:DAEX_CHAT_SESSION_ID = 'chat-1'; $env:DAEX_RPC_URL = 'C:\\Users\\admin\\.ade-beta\\sock\\ade.sock'; $env:DAEX_RPC_SOCKET_PATH = 'C:\\Users\\admin\\.ade-beta\\sock\\ade.sock'; $env:DAEX_RUNTIME_SOCKET_PATH = 'C:\\Users\\admin\\.ade-beta\\sock\\ade.sock'; & 'C:\\Program Files\\ADE Beta\\ade.exe' chat activity debugging --session 'chat-1'",
    );
    expect(powershellGuidance).not.toContain("$env:DAEX_CLI_PATH");
    expect(buildAdeSessionActivityGuidance({
      sessionId: "chat-1",
      cliPath: "/Applications/ADE Beta.app/bin/ade",
      shell: "posix",
      target: { type: "inline", runtimeSocketPath: " " },
    })).toBeNull();
  });

  it("names the personal scope and session on every Chats-row command, with no runtime pin", () => {
    // A personal runtime has no socket, and OpenCode's shared server has no
    // ADE_CHAT_SCOPE to route by: each command must reach the row by itself.
    const guidance = buildAdeSessionActivityGuidance({
      sessionId: "chat-9",
      cliPath: "/Applications/ADE.app/bin/ade",
      shell: "posix",
      target: { type: "personal" },
    }) ?? "";
    for (const command of [
      "chat note --personal --session 'chat-9'",
      "chat ask --personal --session 'chat-9'",
      "chat activity debugging --personal --session 'chat-9'",
    ]) {
      expect(guidance).toContain(`'/Applications/ADE.app/bin/ade' ${command}`);
    }
    // `clear` resets the label through the same command, named with its values.
    expect(guidance).toMatch(/or clear/);
    expect(guidance).not.toMatch(/(?:DAEX|ADE)_RPC_URL|(?:DAEX|ADE)_RUNTIME_SOCKET_PATH|\$(?:DAEX|ADE)_CLI_PATH/);
  });
});
