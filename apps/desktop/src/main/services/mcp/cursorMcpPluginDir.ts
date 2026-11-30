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
 * A terminal session was deleted: its Cursor plugin folder goes too, instead
 * of waiting for a later Cursor launch to prune it. Any launch writes the
 * folder again, so a reopened session loses nothing. Never throws.
 */
export function removeCursorMcpPlugin(sessionId: string): void {
  if (!sessionId.trim()) return;
  try {
    fs.rmSync(path.join(cursorMcpPluginRoot(), cursorMcpPluginSessionDirName(sessionId.trim())), { recursive: true, force: true });
  } catch {
    // A leftover folder is pruned by the next Cursor launch.
  }
}
