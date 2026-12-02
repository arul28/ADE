import fs from "node:fs";
import path from "node:path";

import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";

/**
 * Where a Cursor terminal's private MCP plugin folder lives
 * (`writeCursorMcpPlugin`): `<adeDir>/cli-hook-plugins/cursor-mcp/<session>`.
 * Its own module, so the session delete can reach it without the launch code.
 */
export function cursorMcpPluginRoot(): string {
  return path.join(resolveMachineAdeLayout().adeDir, "cli-hook-plugins", "cursor-mcp");
}

export function cursorMcpPluginSessionDirName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120) || "session";
}

/**
 * A terminal session was deleted: its Cursor plugin folder goes too, and its
 * Copilot hook plugin folder, instead of waiting for a later launch to prune
 * them. Any launch writes them again, so a reopened session loses nothing.
 * Never throws.
 */
export function removeCursorMcpPlugin(sessionId: string): void {
  if (!sessionId.trim()) return;
  try {
    fs.rmSync(path.join(cursorMcpPluginRoot(), cursorMcpPluginSessionDirName(sessionId.trim())), { recursive: true, force: true });
  } catch {
    // A leftover folder is pruned by the next Cursor launch.
  }
  removeCopilotSessionFolder("copilot", sessionId.trim());
}

/**
 * A Copilot terminal that cannot come back (its lane was deleted): its DAEX
 * guidance folder goes too (`cli-hook-plugins/copilot-instructions/<session>`).
 * A single terminal's delete keeps it: Recently deleted reopens the terminal
 * under the same id, and a Copilot resume reuses the guidance its first launch
 * wrote (`reuseCopilotCustomInstructions`); the next Copilot launch prunes it
 * after 7 days. Never throws.
 */
export function removeCopilotGuidance(sessionId: string): void {
  if (!sessionId.trim()) return;
  removeCopilotSessionFolder("copilot-instructions", sessionId.trim());
}

/**
 * One of a Copilot terminal's folders beside the Cursor one, written by
 * `cliHookHttpServer.ts` under the same folder name: `copilot` is its
 * turn-hook plugin (it holds the launch's secret, and every launch writes it
 * again), `copilot-instructions` its DAEX guidance.
 */
function removeCopilotSessionFolder(kind: "copilot" | "copilot-instructions", sessionId: string): void {
  try {
    fs.rmSync(
      path.join(resolveMachineAdeLayout().adeDir, "cli-hook-plugins", kind, cursorMcpPluginSessionDirName(sessionId)),
      { recursive: true, force: true },
    );
  } catch {
    // A leftover folder is pruned by the next Copilot launch (7 days).
  }
}
