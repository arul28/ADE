import type { ClaudeCodeExecutableResolution } from "../ai/claudeCodeExecutable";

export type ClaudeInterruptReceipt = {
  stillQueuedUuids: string[];
  cancelledUuids: string[];
};

/**
 * How the plugin list should reach the Claude Code process.
 *
 * `pluginDelivery: "initialize"` sends the plugin list over stdin and launches
 * the CLI with `--await-initialize`, so the command line no longer grows one
 * `--plugin-dir` flag per plugin — Windows refuses to start a process whose
 * command line passes 32,767 characters, and ADE ships a plugin directory per
 * agent-skill root. The SDK reports this option requires Claude Code 2.1.261 or
 * newer; the binary bundled with the pinned SDK qualifies.
 *
 * Only ADE-managed binaries are known new enough: `bundled` and `tools-cache`
 * copies are installed from the pinned SDK platform packages. A binary the user
 * supplied through `env`, `auth`, `path`, `common-dir`, or `fallback-command`
 * can be any version, and an older CLI exits at startup on the unknown option,
 * so those keep argv delivery.
 */
export function claudePluginDeliveryForSource(
  source: ClaudeCodeExecutableResolution["source"],
): "initialize" | null {
  return source === "bundled" || source === "tools-cache" ? "initialize" : null;
}

/**
 * How the stdio, SSE and HTTP MCP servers reach the Claude Code process.
 * `initialize` sends them over stdin, so their `env` and `headers` (keys and
 * tokens) never sit on the command line; needs the Claude Code bundled with
 * the SDK or newer (0.3.326+), so only ADE-managed binaries get it, as for
 * plugins. `argv` keeps `--mcp-config`, which the subprocess reaper moves into
 * a private file (`claudeMcpConfigFile.ts`). Naming one either way also stops
 * the SDK's `CLAUDE_SDK_MCP_SERVERS_ARGV_DEPRECATED` warning (0.3.332).
 */
export function claudeMcpServersDeliveryForSource(
  source: ClaudeCodeExecutableResolution["source"],
): "initialize" | "argv" {
  return claudePluginDeliveryForSource(source) ?? "argv";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizedStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim());
}

/** Normalize fields that have moved in and out of the published Claude SDK type. */
export function normalizeClaudeInterruptReceipt(value: unknown): ClaudeInterruptReceipt {
  const record = asRecord(value);
  if (!record) {
    return { stillQueuedUuids: [], cancelledUuids: [] };
  }
  return {
    stillQueuedUuids: normalizedStringList(record.still_queued),
    cancelledUuids: normalizedStringList(record.cancelled),
  };
}

/** Read the newer rewind result field without coupling callers to one SDK declaration. */
export function normalizeClaudeRewindSkippedLinks(value: unknown): number | null {
  const record = asRecord(value);
  if (!record) return null;
  const skippedLinks = record.skippedLinks;
  return typeof skippedLinks === "number" && Number.isFinite(skippedLinks)
    ? Math.max(0, skippedLinks)
    : null;
}

/**
 * The activity line for a `tool_progress` heartbeat. Since 0.3.323 a hook
 * that runs long sends one too: `tool_name` is the hook event and
 * `tool_use_id` starts with `hook-`.
 */
export function claudeToolProgressDetail(value: unknown): string {
  const record = asRecord(value);
  const elapsed = typeof record?.elapsed_time_seconds === "number" && Number.isFinite(record.elapsed_time_seconds)
    ? Math.round(record.elapsed_time_seconds)
    : 0;
  const name = stringOrNull(record?.tool_name);
  const isHook = typeof record?.tool_use_id === "string" && record.tool_use_id.startsWith("hook-");
  return isHook
    ? `Hook ${name ?? "hook"} running (${elapsed}s)`
    : `Tool '${name ?? "tool"}' running (${elapsed}s)`;
}

/** Read the model from the SDK's historical and current session-message shapes. */
export function normalizeClaudeSdkSessionMessageModel(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const nestedMessage = asRecord(record.message);
  const nestedApiMessage = asRecord(nestedMessage?.message);
  return stringOrNull(record.model)
    ?? stringOrNull(nestedMessage?.model)
    ?? stringOrNull(nestedApiMessage?.model);
}

/**
 * Send a control request the SDK types but gives no method for (`get_usage`,
 * `mcp_call` as of 0.3.332) over `request`, the channel its typed methods
 * use. Recheck on an SDK bump: null means this build has no such channel, and
 * the caller says what is unavailable.
 */
export function sendClaudeControlRequest(
  query: unknown,
  request: Record<string, unknown>,
): Promise<{ response?: unknown }> | null {
  const control = query as { request?: (request: Record<string, unknown>) => Promise<{ response?: unknown }> } | null;
  return typeof control?.request === "function" ? control.request(request) : null;
}
