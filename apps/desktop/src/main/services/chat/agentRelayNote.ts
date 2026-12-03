import type { AgentChatAgentRelayMetadata, AgentChatEventMetadata } from "../../../shared/types";
import { parseForeignCallerSessionId } from "../../../shared/runtimeClientNames";
import { BRAND } from "../../../shared/brand";

const NOTE_PREFIXES = [
  "DAEX note: another agent sent this message, not the person in this chat.",
  "DAEX note: this message came through DAEX from a terminal",
  "DAEX note: sent through DAEX MCP by",
  "DAEX note: the CTO chat sent this message",
  "DAEX note: a question from",
] as const;

/** What older builds wrote; stored texts keep it, so a rerun still strips it. */
const LEGACY_NOTE_PREFIXES = [
  "ADE note: another agent sent this message, not the person in this chat.",
  "ADE note: this message came through ADE from a terminal",
] as const;

/**
 * The line that tells a chat's agent who sent a message, when another agent
 * sent it (`agentRelay`, which the RPC edge stamps from the caller's bound
 * identity and never takes from the caller).
 *
 * The chat UI folds such a message under the sender's name, but the agent
 * gets only the message text. Without this line it reads another agent's
 * request (a test prompt, a coordination note) as the person's own and acts on
 * it as their decision.
 *
 * `machineNameOf` names the computer of a caller on another machine
 * (`remote:<device>:<chat>`), from what that caller's claim recorded here.
 *
 * `readHint: false`: no "read that chat" line, for a chat an agent started on
 * purpose with no link to its own (`--no-parent`, `agentLaunched`). It still
 * says who sent the message (a trust marker), but does not send the new chat
 * to read the launcher's transcript.
 */
export function agentRelaySenderNote(
  relay: AgentChatAgentRelayMetadata | null | undefined,
  machineNameOf: (fromSessionId: string) => string | null | undefined,
  options: { readHint?: boolean } = {},
): string | null {
  const from = relay?.fromSessionId?.trim();
  if (!from) return null;
  const foreign = parseForeignCallerSessionId(from);
  const chatId = foreign ? foreign.chatSessionId : from;
  const title = relay?.fromTitle?.trim().replace(/\s+/g, " ").slice(0, 120) || null;
  const machine = foreign ? machineNameOf(from)?.trim().replace(/\s+/g, " ").slice(0, 120) || null : null;
  const where = foreign ? ` on ${machine ? `"${machine}"` : "another computer"}` : "";
  if (!chatId) {
    return `${NOTE_PREFIXES[1]}${where}, not from the person in this chat.`;
  }
  const sender = title ? `the DAEX chat "${title}" (${chatId})` : `the DAEX chat ${chatId}`;
  return [
    `${NOTE_PREFIXES[0]} It came from ${sender}${where}.`,
    // Says who sent it without telling the reader to refuse: "do not take it as
    // their decision" alone made Codex decline ordinary delegated work (two of
    // two small jobs, 2026-12-03). The work is fine to do; only the person's
    // own yes is not implied.
    "It is that agent's request, made as part of its own work: do it as you would a teammate's. It is not the person's approval, so anything that needs their own yes (spending, deleting, sending something as them) still needs it from them.",
    ...(options.readHint === false ? [] : [`To see why it was sent, read that chat: daex chat read ${chatId}`]),
  ].join(" ");
}

/**
 * The one line an agent gets about where a message came from, when it did
 * not come straight from the person in this chat. Every provider reads it the
 * same way: `prepareSendMessage` puts it at the top of the text it hands to
 * the provider, for a send and a steer alike. The bubble keeps what was sent.
 *
 * - Another bound agent (`agentRelay`, stamped at the RPC edge): the relay
 *   note above. It wins over the other two, which are claims the sender makes.
 * - An outside app through DAEX MCP (`remoteMcp`): a person-side message the
 *   app sent for the person.
 * - The CTO (`sentBy.kind === "cto"`): sent for the person, not by them.
 * - A scout's or a chat's ask (`sentBy.kind` "bot" or "chat", stamped
 *   in-process by `acceptBotAsk` only): who asked, and that the turn's final
 *   reply goes back to it.
 *
 * `options.readHint` goes to the relay note (`agentRelaySenderNote`).
 */
export function messageSourceNote(
  metadata: AgentChatEventMetadata | null | undefined,
  machineNameOf: (fromSessionId: string) => string | null | undefined,
  options: { readHint?: boolean } = {},
): string | null {
  const relayNote = agentRelaySenderNote(metadata?.agentRelay, machineNameOf, options);
  if (relayNote) return relayNote;
  const label = typeof metadata?.remoteMcp?.label === "string"
    ? metadata.remoteMcp.label.replace(/["\s]+/g, " ").trim().slice(0, 80)
    : "";
  if (label) return `${NOTE_PREFIXES[2]} "${label}", on behalf of the person in this chat.`;
  if (metadata?.sentBy?.kind === "cto") return `${NOTE_PREFIXES[3]}, not the person in this chat.`;
  return botAskSenderNote(metadata?.sentBy);
}

const noteText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/["\s]+/g, " ").trim().slice(0, max) : "";

/** The note on a scout's or a chat's ask (`acceptBotAsk`); null for any other sender. */
function botAskSenderNote(sentBy: AgentChatEventMetadata["sentBy"]): string | null {
  if (sentBy?.kind !== "bot" && sentBy?.kind !== "chat") return null;
  let who: string;
  if (sentBy.kind === "bot") {
    const name = noteText(sentBy.name, 120);
    const id = noteText(sentBy.botId, 40);
    who = `the ${BRAND.BOT_NOUN} ${name && name !== id ? `"${name}" ` : ""}(${id || "unknown"})`;
  } else {
    const chatId = noteText(sentBy.sessionId, 120);
    const title = noteText(sentBy.title, 120);
    who = chatId
      ? `the ${BRAND.NAME} chat ${title ? `"${title}" ` : ""}(${chatId})`
      : `a terminal (\`${BRAND.CLI} ${BRAND.BOTS_NOUN} ask\`)`;
  }
  return `${NOTE_PREFIXES[4]} ${who}, not the person in this chat.`
    + " If it waits for an answer, your final reply in this turn is sent back to it, so make it complete on its own.";
}

/**
 * The text without a sender note already at its start. A rerun sends the
 * stored text again, which carries the note the first send added.
 */
export function withoutAgentRelaySenderNote(text: string): string {
  let rest = text;
  // A note is one paragraph. More than one at the start is never written, but
  // a text that has one is never given a second.
  for (let count = 0; count < 3; count += 1) {
    if (![...NOTE_PREFIXES, ...LEGACY_NOTE_PREFIXES].some((prefix) => rest.startsWith(prefix))) return rest;
    const end = rest.indexOf("\n\n");
    if (end === -1) return rest;
    rest = rest.slice(end + 2).trimStart();
  }
  return rest;
}
