import { BRAND } from "../../../shared/brand";
import type { ChatErrorPresentation } from "../../../shared/chatErrorPresentation";

/**
 * `@cursor/sdk` 1.5+ fails the local agent with `InlineMcpServersBlockedError`
 * when the Cursor team's MCP policy refuses a server passed in `mcpServers`,
 * which is how ADE hands Cursor its own tools. The text is
 * "Inline mcpServers were rejected by team MCP policy and were not started:
 * <name> (<reason>): <message>".
 */
export function isCursorSdkInlineMcpBlockedText(...texts: Array<string | null | undefined>): boolean {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  return joined.includes("inlinemcpserversblockederror")
    || joined.includes("inline mcpservers were rejected by team mcp policy");
}

const INLINE_MCP_BLOCKED_ERROR_NAME = "InlineMcpServersBlockedError";
const INLINE_MCP_BLOCKED_LIST_MARKER = "were not started:";

/** Server names from the SDK's text, `<name> (<reason>): <message>` joined by "; ". */
function parseCursorSdkInlineMcpBlockedNames(text: string): string[] {
  const at = text.indexOf(INLINE_MCP_BLOCKED_LIST_MARKER);
  if (at < 0) return [];
  const list = text.slice(at + INLINE_MCP_BLOCKED_LIST_MARKER.length);
  const names: string[] = [];
  for (const match of list.matchAll(/(?:^|;)\s*([^;()\n]+?)\s+\([^()\n]*\):/g)) {
    const name = match[1]?.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The inline MCP servers a Cursor team policy blocked, read from a failed
 * send: the SDK's `InlineMcpServersBlockedError` (often the `cause` of an
 * `UnknownAgentError`) lists them in `servers`, and its message names them
 * too. Null when the error is not that refusal; an empty list when it is but
 * names no server the caller could match.
 */
export function readCursorSdkBlockedInlineMcpServers(error: unknown): string[] | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let blocked = false;
  const fromText: string[] = [];
  for (let depth = 0; depth < 8 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    if (typeof current === "string") {
      if (isCursorSdkInlineMcpBlockedText(current)) {
        blocked = true;
        fromText.push(...parseCursorSdkInlineMcpBlockedNames(current));
      }
      break;
    }
    if (typeof current !== "object") break;
    const record = current as { name?: unknown; message?: unknown; servers?: unknown; cause?: unknown };
    if (record.name === INLINE_MCP_BLOCKED_ERROR_NAME && Array.isArray(record.servers)) {
      const names = record.servers.flatMap((server: unknown) => {
        const name = server && typeof server === "object" ? (server as { name?: unknown }).name : server;
        return typeof name === "string" && name.trim() ? [name.trim()] : [];
      });
      if (names.length) return [...new Set(names)];
    }
    const message = typeof record.message === "string" ? record.message : "";
    if (record.name === INLINE_MCP_BLOCKED_ERROR_NAME || isCursorSdkInlineMcpBlockedText(message)) {
      blocked = true;
      fromText.push(...parseCursorSdkInlineMcpBlockedNames(message));
    }
    current = record.cause;
  }
  return blocked ? [...new Set(fromText)] : null;
}

/**
 * `sdk_event` type the worker posts once a Cursor turn started without the
 * inline MCP servers a team policy blocked. The main process shows the chat's
 * one notice for them and asks later sends to skip them.
 */
export const CURSOR_SDK_INLINE_MCP_OMITTED_EVENT = "ade_cursor_inline_mcp_omitted";

export type CursorSdkInlineMcpOmittedWireEvent = {
  type: typeof CURSOR_SDK_INLINE_MCP_OMITTED_EVENT;
  servers: string[];
};

/** Inline servers minus the skipped names, or undefined when none is left. */
export function withoutCursorSdkInlineMcpServers(
  servers: Record<string, unknown> | null | undefined,
  skip: Iterable<string>,
): Record<string, unknown> | undefined {
  if (!servers) return undefined;
  const skipped = new Set(skip);
  const kept = Object.entries(servers).filter(([name]) => !skipped.has(name));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * Sends a Cursor turn with the inline MCP servers it should carry. When a team
 * MCP policy refuses the start, it sends once more without the servers the
 * refusal names (all inline servers when it names none this turn sent). The
 * SDK names every blocked server in one refusal, so one retry is enough; a
 * second refusal, or one with nothing left to drop, is thrown as it came.
 *
 * `newlyBlocked` is set only once the retry started, so a retry that fails for
 * another reason leaves the next turn to find the block, and say so, again.
 */
export async function sendCursorSdkSkippingBlockedInlineMcp<T>(args: {
  servers: Record<string, unknown> | null | undefined;
  skip: Iterable<string>;
  send: (servers: Record<string, unknown> | undefined, retry: { omitted: string[] } | null) => Promise<T>;
}): Promise<{ result: T; newlyBlocked: string[] }> {
  const skip = new Set(args.skip);
  const first = withoutCursorSdkInlineMcpServers(args.servers, skip);
  try {
    return { result: await args.send(first, null), newlyBlocked: [] };
  } catch (error) {
    const named = readCursorSdkBlockedInlineMcpServers(error);
    if (named === null || !first) throw error;
    const matched = Object.keys(first).filter((name) => named.includes(name));
    const omitted = matched.length ? matched : Object.keys(first);
    const result = await args.send(withoutCursorSdkInlineMcpServers(first, omitted), { omitted });
    return { result, newlyBlocked: omitted };
  }
}

/**
 * The line a Cursor agent gets on a turn whose inline MCP servers were left
 * out, so instructions that name their tools do not send it looking for them.
 */
export function cursorSdkOmittedInlineMcpPromptNote(servers: readonly string[]): string {
  return `Note from ${BRAND.NAME}: your Cursor team's MCP policy blocks the MCP server${servers.length === 1 ? "" : "s"} ${servers.join(", ")}, so ${servers.length === 1 ? "it was" : "they were"} not started and ${servers.length === 1 ? "its" : "their"} tools are not available in this chat. Do not try to call them; if a task needs them, tell the user.`;
}

/** Card for a chat Cursor refused to start because team policy blocked ADE's tools. */
export function presentCursorSdkInlineMcpBlocked(args: {
  message?: string | null;
  detail?: string | null;
}): ChatErrorPresentation {
  const technical = [args.message, args.detail]
    .map((line) => line?.trim())
    .filter((line, index, all): line is string => Boolean(line) && all.indexOf(line) === index)
    .join("\n");
  return {
    title: `Cursor blocked ${BRAND.NAME}'s tools`,
    body: `Your Cursor team's MCP policy blocked the tools ${BRAND.NAME} gives this chat, so Cursor did not start it.`,
    nextAction: "Ask a Cursor team admin to allow these MCP servers, or use another provider for this chat.",
    ...(technical ? { technicalDetail: technical } : {}),
  };
}

/** The chat's notice for inline MCP servers a Cursor team policy blocked. */
export function cursorInlineMcpOmittedNotice(omitted: readonly string[], ctoServerName: string): string {
  const others = omitted.filter((name) => name !== ctoServerName);
  return [
    ...(omitted.includes(ctoServerName)
      ? [`Your Cursor team's MCP policy blocks ${BRAND.NAME}'s CTO tools (${ctoServerName}), so Cursor runs this chat without them. A Cursor team admin can allow that server.`]
      : []),
    ...(others.length
      ? [`Your Cursor team's MCP policy blocks ${others.join(", ")}, so Cursor runs this chat without ${others.length === 1 ? "that server" : "those servers"}.`]
      : []),
  ].join(" ");
}
