// Grammar + send-time expansion for composer @-mentions of ADE chats, lanes,
// terminals, pull requests, account machines, MCP servers, people and bots. Pure and surface-agnostic on purpose: the desktop composer
// and iOS both serialize the same chip tokens, and the chat
// service expands them in exactly one place (see `prepareChatMentionExpansion`
// callers in agentChatService).
//
// Design invariants:
//   - A mention is a pointer. We never inline a whole transcript; the preview
//     is hard-capped and the block tells the agent how to read more itself.
//   - Expansion is deterministic (no AI summarization) so the same draft always
//     produces the same prompt text.
//   - The user-visible transcript keeps the raw `@chat:<id>` chip; only the
//     provider-bound prompt text carries the expanded blocks.

import type {
  ChatMentionDetail,
  ChatMentionKind,
  ChatMentionPersonSource,
  ChatMentionSuggestion,
} from "./types/chatMentions";
import type { LaneSummary } from "./types/lanes";
import type { PrSummary } from "./types/prs";
import { laneDisplayName } from "./laneDisplayName";

/**
 * Drag payload a chat or terminal row carries, so dropping it on a composer
 * inserts an @-mention of it. JSON `{ kind, id, title }`.
 */
export const CHAT_MENTION_DND_MIME = "application/x-ade-chat-mention";

export type ChatMentionDragPayload = { kind: ChatMentionKind; id: string; title: string };

export function parseChatMentionDragPayload(raw: string): ChatMentionDragPayload | null {
  try {
    const value = JSON.parse(raw) as Partial<ChatMentionDragPayload>;
    if ((value.kind !== "chat" && value.kind !== "terminal" && value.kind !== "lane") || typeof value.id !== "string" || !value.id) {
      return null;
    }
    return { kind: value.kind, id: value.id, title: typeof value.title === "string" && value.title.trim() ? value.title.trim() : value.id };
  } catch {
    return null;
  }
}

/**
 * Chip token prefix per kind. `term` and `mac` are deliberately short for
 * typing. iOS (`WorkChatMentionDetector`) mirrors this table; keep them equal.
 */
const CHAT_MENTION_TOKEN_PREFIX: Record<ChatMentionKind, string> = {
  chat: "chat",
  lane: "lane",
  terminal: "term",
  pr: "pr",
  machine: "mac",
  mcp: "mcp",
  person: "person",
  bot: "bot",
};

// Derived from the prefix table above so the grammar has exactly one source of
// truth: adding a kind cannot leave the parser or the chip matcher behind.
const PREFIX_TO_KIND: Record<string, ChatMentionKind> = Object.fromEntries(
  (Object.entries(CHAT_MENTION_TOKEN_PREFIX) as Array<[ChatMentionKind, string]>)
    .map(([kind, prefix]) => [prefix, kind]),
);

const TOKEN_PREFIX_ALTERNATION = Object.values(CHAT_MENTION_TOKEN_PREFIX).join("|");

/** Canonical kind order (suggestion payloads, mocks). */
export const CHAT_MENTION_KINDS = Object.keys(CHAT_MENTION_TOKEN_PREFIX) as ChatMentionKind[];

/** Max rows the @ menu returns after mixing files and entity mentions. */
export const CHAT_MENTION_MAX_RESULTS = 16;

/** Rows per section when a bare `@` browses recent items grouped by kind. */
export const CHAT_MENTION_SECTION_LIMIT = 5;

/**
 * Per-source fetch budget before the mixed ranker runs. Kept so a single
 * noisy kind cannot starve the candidate pool of other kinds, while the
 * visible list is still ordered by match quality rather than kind.
 */
export const CHAT_MENTION_MAX_PER_KIND = 8;

/** Hard cap on the preview body of a single expansion block, in characters. */
export const CHAT_MENTION_PREVIEW_MAX_CHARS = 1024;

/** Cap on how many distinct mentions one message will expand. */
export const CHAT_MENTION_MAX_PER_MESSAGE = 12;

// Ids are opaque (uuids, slugs). `:` is excluded so the prefix split is
// unambiguous, and the token must sit at a word boundary so emails and
// `foo@chat:bar` substrings never match.
const MENTION_TOKEN_SOURCE =
  `(?:^|[\\s(\\[{,])@(${TOKEN_PREFIX_ALTERNATION}):([A-Za-z0-9._-]+)`;

/** Serialize one mention into its chip/draft token form. */
export function formatChatMentionToken(kind: ChatMentionKind, id: string): string {
  return `@${CHAT_MENTION_TOKEN_PREFIX[kind]}:${id}`;
}

const MENTION_TOKEN_BODY_RE = new RegExp(
  `^(?:${TOKEN_PREFIX_ALTERNATION}):[A-Za-z0-9._-]+$`,
);

/**
 * True when a bare `@`-token body (the text after `@`) is a mention pointer.
 * Purely syntactic — used by the plain-textarea chip overlay, which has no
 * side table of confirmed mentions the way it has for file attachments.
 */
export function isChatMentionTokenBody(body: string): boolean {
  return MENTION_TOKEN_BODY_RE.test(body);
}

/** Kind encoded in a chip token such as `@chat:abc` or `lane:xyz`. */
export function chatMentionKindFromToken(token: string): ChatMentionKind | null {
  const body = token.startsWith("@") ? token.slice(1) : token;
  const separator = body.indexOf(":");
  if (separator <= 0) return null;
  if (!MENTION_TOKEN_BODY_RE.test(body)) return null;
  return PREFIX_TO_KIND[body.slice(0, separator)] ?? null;
}

const MENTION_ID_RE = /^[A-Za-z0-9._-]+$/;

/** True when `id` can be serialized into a mention token without escaping. */
export function isChatMentionId(id: string): boolean {
  return MENTION_ID_RE.test(id);
}

/**
 * Words that narrow the @ menu to one kind. The token prefixes plus their
 * spelled-out forms, so `@mac` and `@machine` both open the machine section.
 */
const KIND_FILTER_WORDS: Record<string, ChatMentionKind> = {
  ...PREFIX_TO_KIND,
  chats: "chat",
  lanes: "lane",
  terminal: "terminal",
  terminals: "terminal",
  prs: "pr",
  machine: "machine",
  machines: "machine",
  server: "mcp",
  servers: "mcp",
  people: "person",
  bots: "bot",
  // The copy name (`BRAND.BOT_NOUN`), so `@scout` narrows the menu too.
  scout: "bot",
  scouts: "bot",
};

/**
 * Split an @ query into a kind filter and the remaining search text.
 *
 * `pr` and `pr fix login` narrow to pull requests (searching "" and
 * "fix login"); `prService` does not, because the kind word must stand alone
 * or be followed by whitespace. Shared by the desktop menu, the suggestion
 * service, and (mirrored) iOS, so every surface filters the same way.
 */
export function parseChatMentionKindFilter(query: string): {
  kind: ChatMentionKind | null;
  rest: string;
} {
  const trimmed = query.trimStart();
  const match = /^([A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const kind = match ? KIND_FILTER_WORDS[match[1]!.toLowerCase()] : undefined;
  if (!match || !kind) return { kind: null, rest: query.trim() };
  return { kind, rest: (match[2] ?? "").trim() };
}

export type ParsedChatMention = {
  kind: ChatMentionKind;
  id: string;
  /** The matched token text, e.g. `@chat:abc123`. */
  token: string;
  /** Offset of the `@` within the source text. */
  start: number;
  end: number;
};

/**
 * Find every mention token in `text`, in document order. Overlapping/duplicate
 * ids are all returned; callers dedupe when they only want one block per id.
 */
export function parseChatMentions(text: string): ParsedChatMention[] {
  if (!text || !text.includes("@")) return [];
  const re = new RegExp(MENTION_TOKEN_SOURCE, "g");
  const out: ParsedChatMention[] = [];
  for (const match of text.matchAll(re)) {
    const prefix = match[1]!;
    const id = match[2]!;
    const kind = PREFIX_TO_KIND[prefix];
    if (!kind) continue;
    const token = `@${prefix}:${id}`;
    // match[0] may include one leading boundary char; anchor on the `@`.
    const start = (match.index ?? 0) + match[0]!.length - token.length;
    out.push({ kind, id, token, start, end: start + token.length });
  }
  return out;
}

/**
 * Deduped, order-preserving mention list, capped so a pathological draft can
 * never fan out into an unbounded number of transcript reads at send time.
 */
export function collectChatMentionTargets(
  text: string,
  max = CHAT_MENTION_MAX_PER_MESSAGE,
): Array<{ kind: ChatMentionKind; id: string }> {
  const seen = new Set<string>();
  const out: Array<{ kind: ChatMentionKind; id: string }> = [];
  for (const mention of parseChatMentions(text)) {
    const key = `${mention.kind}:${mention.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: mention.kind, id: mention.id });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Truncate to `max` characters on a line boundary when one is close enough,
 * appending an explicit marker so the agent knows content was elided (and can
 * decide to run the read command in the block).
 */
export function truncateMentionPreview(
  text: string,
  max = CHAT_MENTION_PREVIEW_MAX_CHARS,
): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimEnd();
  if (normalized.length <= max) return normalized;
  const head = normalized.slice(0, max);
  const lastBreak = head.lastIndexOf("\n");
  const body = lastBreak > max * 0.5 ? head.slice(0, lastBreak) : head;
  return `${body.trimEnd()}\n… (truncated — read more with the command above)`;
}

/** Escape a value for use inside a double-quoted XML-ish attribute. */
function escapeAttributeValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Attributes are single-line by contract; collapse any embedded breaks.
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Keep single-line metadata (titles, branches) short and predictable. */
function sanitizeMentionAttribute(value: string, max = 160): string {
  const escaped = escapeAttributeValue(value);
  return escaped.length <= max ? escaped : `${escaped.slice(0, max - 1)}…`;
}

const CHAT_MENTION_BLOCK_HEADER =
  "Referenced DAEX entities (pointers, not attachments — read more with the commands below):";
/** The header before the rename. Old transcripts and terminals still hold it, so previews defang it too. */
const LEGACY_CHAT_MENTION_BLOCK_HEADER =
  "Referenced ADE entities (pointers, not attachments — read more with the commands below):";

/**
 * Defang a preview body before it is embedded in a block.
 *
 * Preview bodies are the only attacker-influenceable part of an expansion: a
 * terminal's scrollback or another chat's transcript can contain whatever text
 * a webpage, dependency, or remote collaborator put there. Left alone, such a
 * body could close the block early (`</ade-mention>`) and then forge a sibling
 * block or a second "Referenced ADE entities" section, making arbitrary text
 * look like ADE-authored metadata to the model.
 *
 * Runs AFTER truncation on purpose: truncating afterwards could split a marker
 * in half and let a partial `<ade-mention` survive at the cut point.
 */
function neutralizeMentionPreviewBody(body: string): string {
  return body
    .replace(/<\/ade-mention/gi, "‹/ade-mention")
    .replace(/<ade-mention/gi, "‹ade-mention")
    .split(CHAT_MENTION_BLOCK_HEADER)
    .join(`› ${CHAT_MENTION_BLOCK_HEADER}`)
    .split(LEGACY_CHAT_MENTION_BLOCK_HEADER)
    .join(`› ${LEGACY_CHAT_MENTION_BLOCK_HEADER}`);
}

/**
 * Render one `<ade-mention>` block. The closing tag is on its own line so a
 * multi-line preview can never be confused with the block boundary.
 */
export function renderChatMentionBlock(
  // A model chip renders through the same block with kind "model" (see
  // modelMentions.ts), so the kind is widened to any string here.
  detail: Omit<ChatMentionDetail, "kind"> & { kind: ChatMentionDetail["kind"] | "model" },
): string {
  const attrs = [
    ["kind", detail.kind],
    ["id", detail.id],
    ["title", detail.title],
    ...detail.attributes,
  ]
    .filter(([, value]) => typeof value === "string" && value.trim().length > 0)
    .map(([name, value]) => `${name}="${sanitizeMentionAttribute(String(value))}"`)
    .join(" ");

  const lines = [`<ade-mention ${attrs}>`, detail.hint.trim()];
  const preview = detail.preview?.trim();
  if (preview) {
    lines.push(detail.previewLabel?.trim() || "Preview (truncated):");
    lines.push(neutralizeMentionPreviewBody(truncateMentionPreview(preview)));
  }
  lines.push("</ade-mention>");
  return lines.join("\n");
}

/** Exact separator `appendChatMentionBlocks` writes before the block list. */
const CHAT_MENTION_BLOCK_MARKER = `\n\n${CHAT_MENTION_BLOCK_HEADER}\n`;

/**
 * Append the rendered mention blocks to the outgoing prompt text. The original
 * tokens stay inline so the agent can see *where* each entity was referenced;
 * the blocks are the resolution table for those tokens.
 */
export function appendChatMentionBlocks(text: string, blocks: string[]): string {
  if (!blocks.length) return text;
  return `${text.trimEnd()}${CHAT_MENTION_BLOCK_MARKER}${blocks.join("\n")}`;
}

/**
 * Move the expansion blocks from `source` onto `target`.
 *
 * Used when a later rewrite replaces the prompt body wholesale (a provider
 * slash command expands `/review @lane:x` into the command's markdown), which
 * would otherwise drop the blocks the send path already resolved. A no-op when
 * `source` carries no blocks, or when `target` already contains them — some
 * command templates interpolate `$ARGUMENTS` and thus keep them by themselves.
 */
export function carryChatMentionBlocks(source: string, target: string): string {
  const index = source.indexOf(CHAT_MENTION_BLOCK_MARKER);
  if (index < 0) return target;
  // Guard on the rendered tag, not the prose header sentence: a template whose
  // markdown happens to contain the header must still receive the blocks,
  // while a template that interpolated $ARGUMENTS already carries real
  // <ade-mention> tags (previews are neutralized, so the tag is unambiguous).
  if (target.includes("<ade-mention")) return target;
  return `${target.trimEnd()}${source.slice(index)}`;
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/**
 * Match score for one candidate against a lowercased query. Lower is better;
 * `null` means "no match, drop the row". Mirrors the tiering the ⌘K palette
 * uses: exact > prefix > substring > subsequence.
 */
export type ChatMentionMatch = {
  score: number;
  /** Length of a confirmed title prefix, used to prefer the longest label. */
  titlePrefixLength: number;
};

function scoreChatMentionMatch(
  haystack: string,
  loweredQuery: string,
  allowTrailingProse = false,
): ChatMentionMatch | null {
  if (!loweredQuery.length) return { score: 0, titlePrefixLength: 0 };
  const target = haystack.toLowerCase();
  if (target === loweredQuery) return { score: 0, titlePrefixLength: 0 };
  // Once a title is an exact prefix, keep it visible while the user continues
  // ordinary prose after the mention. This is intentionally title-only: a
  // subtitle prefix is not a confirmed label, so it must not widen the
  // replacement span and consume the prose that follows it.
  if (allowTrailingProse && loweredQuery.startsWith(`${target} `)) {
    return { score: 1, titlePrefixLength: target.length };
  }
  if (target.startsWith(loweredQuery)) return { score: 1, titlePrefixLength: 0 };
  if (target.includes(loweredQuery)) return { score: 2, titlePrefixLength: 0 };
  // Subsequence fallback: every query char appears in order.
  let cursor = 0;
  for (const char of loweredQuery) {
    const found = target.indexOf(char, cursor);
    if (found < 0) return null;
    cursor = found + 1;
  }
  return { score: 3, titlePrefixLength: 0 };
}

/** Score one title/subtitle pair. `null` means the query does not match. */
export function scoreChatMentionCandidate(
  item: { title: string; subtitle?: string },
  query: string,
): ChatMentionMatch | null {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed.length) return { score: 0, titlePrefixLength: 0 };
  const titleScore = scoreChatMentionMatch(item.title, trimmed, true);
  const subtitleScore = item.subtitle
    ? scoreChatMentionMatch(item.subtitle, trimmed)
    : null;
  // A subtitle hit is always weaker than any title hit.
  return titleScore ?? (subtitleScore === null
    ? null
    : { score: subtitleScore.score + 4, titlePrefixLength: 0 });
}

export function compareChatMentionRanks<T extends { id: string; lastActivityAt?: number | null }>(
  a: { item: T; score: number; titlePrefixLength: number },
  b: { item: T; score: number; titlePrefixLength: number },
): number {
  if (a.score !== b.score) return a.score - b.score;
  if (a.titlePrefixLength !== b.titlePrefixLength) {
    return b.titlePrefixLength - a.titlePrefixLength;
  }
  const aAt = a.item.lastActivityAt ?? 0;
  const bAt = b.item.lastActivityAt ?? 0;
  if (aAt !== bAt) return bAt - aAt;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}

/**
 * Rank suggestions across kinds: recency-first for an empty query, fuzzy match
 * tier + recency tie-break when typing. Deterministic (id asc) as a final
 * tie-break so repeated keystrokes never reshuffle equal rows. Callers mix
 * files with chats/lanes/terminals and pass one list — kind is not a sort key.
 */
export function rankChatMentionSuggestions<
  T extends { id: string; title: string; subtitle?: string; lastActivityAt?: number | null },
>(candidates: T[], query: string, limit: number): T[] {
  const scored: Array<{ item: T; score: number; titlePrefixLength: number }> = [];
  for (const item of candidates) {
    const match = scoreChatMentionCandidate(item, query);
    if (match === null) continue;
    scored.push({ item, score: match.score, titlePrefixLength: match.titlePrefixLength });
  }
  scored.sort(compareChatMentionRanks);
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.item);
}

/**
 * The @-menu's rows from each kind's candidates, ranked the one way every
 * source ranks them:
 *
 * - A leading kind word (`pr`, `mac`, `chat`, `lane`, `term`) narrows the
 *   result to that kind and searches the rest of the query.
 * - An empty query is a browse: each kind's most recent rows, capped per
 *   kind, so one busy kind can't crowd the others out.
 * - Otherwise every row is ranked as one list by match quality (not by
 *   kind). Each kind is still capped before the mix.
 *
 * `perKind` holds one candidate list per kind (any order of kinds).
 */
export function rankChatMentionMenu<
  T extends { kind: ChatMentionKind; id: string; title: string; subtitle?: string; lastActivityAt?: number | null },
>(perKind: T[][], rawQuery: string): T[] {
  const filter = parseChatMentionKindFilter(rawQuery);
  const lists = filter.kind
    ? [perKind.flat().filter((candidate) => candidate.kind === filter.kind)]
    : perKind;
  const ranked = lists.map((candidates) => rankChatMentionSuggestions(
    candidates,
    filter.rest,
    filter.kind ? CHAT_MENTION_MAX_RESULTS : CHAT_MENTION_MAX_PER_KIND,
  ));
  if (filter.kind || !filter.rest.trim()) return ranked.flat();
  return rankChatMentionSuggestions(ranked.flat(), filter.rest, CHAT_MENTION_MAX_RESULTS);
}

/* ── Menu rows: one builder for the brain and the window ─────────────── */

/** A title or preview as one menu line: whitespace folded, cut at `max`. */
export function mentionFirstLine(value: string | null | undefined, max = 120): string | null {
  if (!value) return null;
  const line = value.replace(/\s+/g, " ").trim();
  if (!line.length) return null;
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

/** An ISO time as epoch ms; null when missing or unreadable. */
export function mentionEpoch(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A chat row's title: its title, goal, or last output, else a short id. */
export function chatMentionTitle(chat: { id: string; title?: string | null; goal?: string | null; lastOutputPreview?: string | null }): string {
  return (
    mentionFirstLine(chat.title)
    ?? mentionFirstLine(chat.goal)
    ?? mentionFirstLine(chat.lastOutputPreview, 60)
    ?? `Chat ${chat.id.slice(0, 8)}`
  );
}

/** A lane row. Lanes have no last activity on the list shape: creation time stands in. */
export function laneMentionSuggestion(lane: Pick<LaneSummary, "id" | "name" | "branchRef" | "createdAt"> & { laneType?: string | null }): ChatMentionSuggestion {
  return { kind: "lane", id: lane.id, title: laneDisplayName(lane), subtitle: lane.branchRef, lastActivityAt: mentionEpoch(lane.createdAt) };
}

/** Open and draft PRs are the ones worth pointing an agent at. */
export function isMentionablePr(pr: Pick<PrSummary, "id" | "state">): boolean {
  return (pr.state === "open" || pr.state === "draft") && isChatMentionId(pr.id);
}

function prMentionTitle(pr: Pick<PrSummary, "githubPrNumber" | "title">): string {
  return `#${pr.githubPrNumber} ${mentionFirstLine(pr.title) ?? "Untitled pull request"}`;
}

/** A PR row (local row only: no GitHub call). `laneName` is its lane's, when known. */
export function prMentionSuggestion(pr: PrSummary, laneName: string | null | undefined): ChatMentionSuggestion {
  const repo = pr.repoOwner && pr.repoName ? `${pr.repoOwner}/${pr.repoName}` : null;
  return {
    kind: "pr",
    id: pr.id,
    title: prMentionTitle(pr),
    subtitle: [repo, laneName, pr.state === "draft" ? "draft" : null].filter(Boolean).join(" · "),
    lastActivityAt: mentionEpoch(pr.updatedAt) ?? mentionEpoch(pr.createdAt),
    pr: { number: pr.githubPrNumber, state: pr.state, checks: pr.checksStatus },
  };
}

/* ── People ─────────────────────────────────────────────────────────── */

const PERSON_MENTION_SOURCES: readonly ChatMentionPersonSource[] = ["linear", "github"];

const PERSON_SOURCE_LABEL: Record<ChatMentionPersonSource, string> = {
  linear: "Linear",
  github: "GitHub",
};

export function personMentionSourceLabel(source: ChatMentionPersonSource): string {
  return PERSON_SOURCE_LABEL[source];
}

/**
 * A person's mention id: `<source>.<id in that source>` (`linear.<uuid>`,
 * `github.<login>`), so one person in two sources is two rows, each saying
 * where it comes from. Null when the id cannot ride in a token.
 */
export function personMentionId(source: ChatMentionPersonSource, key: string): string | null {
  const trimmed = key.trim();
  const id = `${source}.${trimmed}`;
  return trimmed && isChatMentionId(id) ? id : null;
}

/** The source and per-source key a person mention id names, or null. */
export function parsePersonMentionId(id: string): { source: ChatMentionPersonSource; key: string } | null {
  const dot = id.indexOf(".");
  if (dot <= 0) return null;
  const source = PERSON_MENTION_SOURCES.find((candidate) => candidate === id.slice(0, dot));
  const key = id.slice(dot + 1);
  return source && key ? { source, key } : null;
}

/**
 * Marker used when a mention token cannot be resolved (deleted chat, archived
 * lane, terminal from another machine). Kept explicit so the agent does not
 * silently ignore a token the user clearly meant.
 */
export function renderUnresolvedChatMentionBlock(
  kind: ChatMentionKind,
  id: string,
  /** Why it did not resolve, when the resolver knows better than "not found". */
  reason?: string | null,
): string {
  const defaultHint = kind === "person"
    ? "This person is not in the Linear workspace or the GitHub repository this machine can read right now. "
      + "The integration may be disconnected. Do not guess who they are."
    : kind === "machine"
    ? "No machine with this id is in the DAEX account directory right now. The account may be signed out, "
      + "the directory unreachable, or the machine removed. Do not guess its state."
    : kind === "bot"
    ? "No bot with this id is on the DAEX account right now. It may have been deleted, or this machine "
      + "has not read the account yet. Do not guess what it would answer."
    : kind === "pr"
      ? "No pull request with this id is tracked in the active project on this machine. "
        + "It may have been unlinked, or it belongs to another project. Do not guess its contents."
      : `No ${kind} with this id is available in the active project on this machine. `
        + "It may have been archived, deleted, or it belongs to another project. Do not guess its contents.";
  return renderChatMentionBlock({
    kind,
    id,
    title: "(unresolved)",
    attributes: [["resolved", "false"]],
    hint: reason?.trim() ? `${reason.trim()} Do not guess its state.` : defaultHint,
  });
}
