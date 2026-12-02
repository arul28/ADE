import type { AgentChatEvent } from "../../../shared/types";
import {
  generatedMediaFromToolResult,
  mediaGenerationToolKind,
  type GeneratedMediaEvent,
} from "../../../shared/generatedMedia";
import { detectsGeneratedMediaInToolResults } from "../../../shared/providerCapabilities";

/**
 * DAEX's own media detector, for providers whose protocol names no media
 * (`PROVIDER_MEDIA[…].generated` is `daex` or `partial`): a finished call of
 * a media-making tool whose result names its saved files becomes a
 * `generated_media` card.
 *
 * Cheap on the chat's event path: an event of any other tool costs one
 * regular-expression test of its name.
 */

const MAX_OPEN_CALLS = 64;

export function createGeneratedMediaWatcher() {
  /** Arguments of open media-tool calls, by session then item id; for the card's prompt. */
  const openCalls = new Map<string, Map<string, unknown>>();

  const observe = (
    sessionId: string,
    provider: string | null | undefined,
    event: AgentChatEvent,
  ): GeneratedMediaEvent | null => {
    if (event.type !== "tool_call" && event.type !== "tool_result") return null;
    // A subagent's tools draw in its own transcript.
    if (event.parentItemId || !event.itemId) return null;
    if (!mediaGenerationToolKind(event.tool)) return null;
    if (!detectsGeneratedMediaInToolResults(provider)) return null;
    let calls = openCalls.get(sessionId);
    if (event.type === "tool_call") {
      if (!calls) {
        calls = new Map();
        openCalls.set(sessionId, calls);
      }
      calls.delete(event.itemId);
      calls.set(event.itemId, event.args);
      while (calls.size > MAX_OPEN_CALLS) {
        const oldest = calls.keys().next();
        if (oldest.done) break;
        calls.delete(oldest.value);
      }
      return null;
    }
    if (event.status === "running") return null;
    const toolArgs = calls?.get(event.itemId);
    calls?.delete(event.itemId);
    return generatedMediaFromToolResult({
      tool: event.tool,
      toolArgs,
      result: event.result,
      structured: event.structured,
      itemId: event.itemId,
      ...(event.turnId ? { turnId: event.turnId } : {}),
      ...(event.status ? { status: event.status } : {}),
    });
  };

  return {
    observe,
    deleteSession(sessionId: string): void {
      openCalls.delete(sessionId);
    },
  };
}
