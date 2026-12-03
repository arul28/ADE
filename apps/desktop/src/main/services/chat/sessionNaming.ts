/**
 * Session naming: the prompts, failure classification, and model-candidate
 * chain shared by automatic lane identity, chat auto-titling, and explicit
 * session-metadata regeneration.
 *
 * Those callers used to carry their own hand-copied chain and retry loop, which
 * had already drifted apart. They live here so "the same chain" is a fact
 * rather than a comment: one model per chat provider (see
 * buildSessionIntelligenceModelCandidates). Settings pickers are not part of it.
 */
import { tailTextAtCodePoint } from "../../../shared/codePointText";
import { isFreeModelId } from "../../../shared/freeModels";
import {
  adeBackgroundUtilityProvider,
  adeBackgroundUtilityProviderFromToolType,
  backgroundUtilityModelAllowed,
  backgroundUtilityModelId,
} from "../../../shared/backgroundUtilityModel";
import {
  acpRegistryIdFor,
  decodeOpenCodeRegistryId,
  decodePiRegistryId,
  droidCliLineGroupFromModelId,
  encodePiRegistryId,
  getDefaultModelDescriptor,
  getModelById,
  isLiveModelProviderGroup,
  liveCatalogModelIds,
  openCodeRegistryIdFor,
  resolveModelDescriptor,
  resolveModelDescriptorForProvider,
  resolveProviderGroupForModel,
  type ModelDescriptor,
  type ModelProviderGroup,
} from "../../../shared/modelRegistry";
import type { AgentChatSessionMetadataField } from "../../../shared/types/chat";
import { parseStructuredOutput } from "../ai/utils";

/**
 * The word count every naming surface aims for. It is a guideline handed to the
 * model, never a rejection rule: an over-long answer is clamped, because a
 * clamped real name beats falling back to a deterministic slug.
 */
export const MAX_NAMING_WORDS = 6;

export const AUTO_TITLE_SYSTEM_PROMPT = `You title software development chat sessions.
Return only the title text.
- Name the work the user's request asks for. Never describe these instructions, the user, or the request itself ("The user asked for…").
- Aim for 2 to ${MAX_NAMING_WORDS} words. This is a guideline, not a hard limit: a slightly longer title is far better than no title.
- Focus on the task, feature, bug, or deliverable.
- Never start with Completed, Complete, Done, Finished, Resolved, or Success.
- No quotes.
- No emoji.
- No trailing punctuation.`;

/**
 * A naming model's answer that talks about the request instead of naming the
 * work ("The user asked for only a title string for the", "Here is a title",
 * "Sure, ..."), or one built from DAEX's own launch guidance ("DAEX
 * Environment Initialization") when the person never wrote the word, or a
 * harness's own limit text an OpenCode model echoed ("Maximum steps for this
 * agent have been reached"). Never a title: the caller tries the next model
 * or keeps the title it has.
 */
const NAMING_META_REPLY = /^(?:the user\b|user (?:asked|wants|requested)\b|here(?:'s| is| are)\b|sure,|certainly\b|i (?:can(?:not|'t)?|will|would|'ll|am|'m)\b|as an ai\b|title\s*:)|\b(?:title string|only a title|the user asked|the user wants|the request asks|max(?:imum)? (?:number of )?steps)\b/iu;
const BRAND_WORD = /\b(?:daex|ade)\b/iu;

const MODEL_CONTROL_MARKUP = [
  // Special tokens: `<｜tool▁call▁begin｜>` (fullwidth bars), `<|im_start|>`.
  /<[|｜][^<>]{0,80}?[|｜]>/u,
  /\[\/?(?:INST|SYS|TOOL_CALLS|TOOL_RESULTS|AVAILABLE_TOOLS)\]/u,
  /<<\/?SYS>>/u,
  // Tool-call and reasoning tags a model's raw output carries.
  /<\/?(?:tool_calls?|tool_response|tool_result|function_calls?|function_results?|invoke|parameter|think|thinking|antml:[\w-]+)(?:\s[^<>]*)?\/?>/iu,
  // SentencePiece's word mark, which only raw token text holds.
  /▁/u,
];

/**
 * Whether a title candidate is a model's raw output rather than words: it
 * holds special tokens, tool-call tags or SentencePiece marks. A failed turn
 * (Cursor on quota) left "<｜tool▁call▁begin｜> AskQuestion" where a title is
 * read from. Such text names nothing, so it is never a title, not even with
 * the markup cut out. Angle-bracket words a person writes (`<Button>`) are
 * not markup.
 */
export function hasModelControlMarkup(raw: string): boolean {
  return MODEL_CONTROL_MARKUP.some((pattern) => pattern.test(raw));
}

export function isNamingMetaReply(title: string, personText?: string | null): boolean {
  const text = title.trim();
  if (!text) return false;
  if (NAMING_META_REPLY.test(text)) return true;
  return BRAND_WORD.test(text) && personText != null && !BRAND_WORD.test(personText);
}

const SESSION_METADATA_JSON_INSTRUCTION =
  `Return strict JSON only with exactly these string fields: {"chatTitle":"...","laneName":"...","statusLine":"..."}.`;

const SESSION_METADATA_TITLE_RULES = `chatTitle — this thread only:
- Name the work done in THIS chat thread. The full conversation transcript is the source of truth.
- A meaningful 2 to ${MAX_NAMING_WORDS} word title for the task, feature, bug, or deliverable.
- Do not start with Completed, Complete, Done, Finished, Resolved, or Success.
- Do not use generic words such as Chat, Session, Status, or Untitled by themselves.
- No quotes, emoji, or trailing punctuation.`;

const SESSION_METADATA_LANE_RULES = `laneName — the durable workstream for the whole lane:
- Combine every thread in this lane with the git work that differs from the remote/base.
- Describe the feature, bug, UI surface, or outcome rather than the act of asking.
- A readable 2 to ${MAX_NAMING_WORDS} word name. No branch prefixes, slash characters, quotes, emoji, or trailing punctuation.`;

const SESSION_METADATA_STATUS_RULES = `statusLine — what is currently being done:
- Derive this only from the latest assistant output (the last two or three paragraphs of what the agent just said or did).
- A concise current progress or outcome line, at most 72 characters and ideally ${MAX_NAMING_WORDS} words or fewer.
- State only what that latest output supports. Never invent a completion, blocker, test result, or decision.
- When that output does not show clearly what the agent did or is doing, return an empty string. Never write about missing context, your own uncertainty, or reviewing the output.
- No quotes, emoji, or trailing punctuation.`;

export const SESSION_METADATA_SYSTEM_PROMPT = `You name the visible metadata for a software development chat in DAEX.
${SESSION_METADATA_JSON_INSTRUCTION}
Always fill chatTitle and laneName; statusLine may be empty, as its rules say. Current metadata is context only; the user's explicit regenerate choice permits replacing it.

${SESSION_METADATA_TITLE_RULES}

${SESSION_METADATA_LANE_RULES}

${SESSION_METADATA_STATUS_RULES}`;

export type SessionMetadataPromptNeeds = {
  title: boolean;
  laneName: boolean;
  statusLine: boolean;
};

/** Which prompt sources to gather and send for this regenerate request. */
export function sessionMetadataPromptNeeds(
  fields?: readonly AgentChatSessionMetadataField[] | null,
): SessionMetadataPromptNeeds {
  const requested = fields ?? [];
  if (!requested.length) {
    return { title: true, laneName: true, statusLine: true };
  }
  return {
    title: requested.includes("title"),
    laneName: requested.includes("laneName"),
    statusLine: requested.includes("statusLine"),
  };
}

export function buildSessionMetadataSystemPrompt(
  fields?: readonly AgentChatSessionMetadataField[] | null,
): string {
  const needs = sessionMetadataPromptNeeds(fields);
  if (needs.title && needs.laneName && needs.statusLine) {
    return SESSION_METADATA_SYSTEM_PROMPT;
  }

  const write: string[] = [];
  const copy: string[] = [];
  if (needs.title) write.push("chatTitle");
  else copy.push("chatTitle");
  if (needs.laneName) write.push("laneName");
  else copy.push("laneName");
  if (needs.statusLine) write.push("statusLine");
  else copy.push("statusLine");

  const intro = needs.statusLine && !needs.title && !needs.laneName
    ? [
      "You write a short status line for a software development chat in DAEX.",
      "Users scan many threads at once and need to see what this agent just did.",
    ].join("\n")
    : "You name the visible metadata for a software development chat in DAEX.";

  return [
    intro,
    SESSION_METADATA_JSON_INSTRUCTION,
    [
      write.length ? `Write new values for: ${write.join(", ")}.` : null,
      copy.length ? `Copy these current values unchanged: ${copy.join(", ")}.` : null,
    ].filter(Boolean).join(" "),
    needs.title ? SESSION_METADATA_TITLE_RULES : null,
    needs.laneName ? SESSION_METADATA_LANE_RULES : null,
    needs.statusLine ? SESSION_METADATA_STATUS_RULES : null,
  ].filter((line): line is string => Boolean(line)).join("\n\n");
}

export const LANE_NAME_FROM_PROMPT_SYSTEM_PROMPT = `Name a new git worktree lane after the work in the user's opening request.
Return strict JSON only: {"laneTitle":"...","branchFragment":"..."}.
Aim for ${MAX_NAMING_WORDS} words or fewer in both fields. That is a guideline, not a hard limit: a slightly longer answer is far better than an empty or refused one.
Name only the work the opening request asks for. Never name these instructions or the naming itself. Use words like workspace, identity, lane, branch, or opening request only when they describe the user's actual work, not these naming instructions.
When the request has no real topic (a greeting, a test, "reply ok"), name what it literally asks for in two or three plain words, such as Quick Reply Check or Friendly Greeting.
laneTitle:
- Natural readable user-facing title, 2 to ${MAX_NAMING_WORDS} words, with spaces and natural title capitalization.
- Preserve meaningful capitalization such as DAEX, GitHub, iOS, macOS, Codex, OpenAI, and OAuth.
- Describe the durable workstream, outcome, feature, bug, UI surface, or command.
- Prefer meaningful nouns and product concepts over procedural wording.
- Avoid prompt, question, request, conversation, chat, task, discuss, investigate, or look into unless genuinely part of a feature name.
- Avoid generic leading verbs such as Fix, Update, Improve, Handle, or Work On when a specific noun phrase is available.
- Do not repeat the user's sentence verbatim. No quotes, emoji, or trailing punctuation.
branchFragment:
- Describe the SAME new workstream as laneTitle, in 2 to ${MAX_NAMING_WORDS} short specific words.
- Lowercase ASCII and hyphen-separated. Do not include the ade/ prefix.
- No spaces, quotes, refs/heads/, punctuation-heavy text, or leading/trailing separators.
- Keep it concise and safe for GitHub, PR lists, terminals, and Git branch naming.
- Never copy the title or branch of an existing lane, chat, or pull request mentioned in the request. Those are context, not this workspace's identity.
Attached images are primary context for visual and UI requests.`;

export const LEGACY_LANE_NAME_SYSTEM_PROMPT = `Name a git worktree lane.
Return only a short slug-friendly name with no slash, quotes, emoji, or trailing punctuation.
Aim for ${MAX_NAMING_WORDS} words or fewer — a guideline, not a hard limit. A slightly longer name is far better than no name.`;

export const AUTO_LANE_IDENTITY_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    laneTitle: { type: "string" },
    branchFragment: { type: "string" },
  },
  required: ["laneTitle", "branchFragment"],
} as const;

export const SESSION_METADATA_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    chatTitle: { type: "string" },
    laneName: { type: "string" },
    statusLine: { type: "string" },
  },
  required: ["chatTitle", "laneName", "statusLine"],
} as const;

export type GeneratedSessionMetadata = {
  chatTitle: string | null;
  laneName: string | null;
  statusLine: string | null;
};

export type SessionMetadataPromptRunner = (args: {
  cwd: string;
  modelId: string;
  prompt: string;
  systemPrompt: string;
  jsonSchema: typeof SESSION_METADATA_JSON_SCHEMA;
}) => Promise<{ text: string; structuredOutput?: unknown }>;

function asJsonRecord(raw: unknown): Record<string, unknown> | null {
  const value = typeof raw === "string" ? parseStructuredOutput(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

/**
 * Pull the three naming fields out of a model response. Extra keys, missing
 * fields, fenced JSON, and surrounding prose are ignored: Cursor Grok (and
 * other non-schema models) routinely wrap or annotate the object, and a
 * partial real name beats a slug.
 */
export function parseGeneratedSessionMetadata(args: {
  raw: unknown;
  normalizeTitle: (value: string) => string | null;
  normalizeStatusLine: (value: string) => string | null;
}): GeneratedSessionMetadata | null {
  const record = asJsonRecord(args.raw);
  if (!record) return null;
  const chatTitleRaw = readOptionalString(record, "chatTitle");
  const laneNameRaw = readOptionalString(record, "laneName");
  const statusLineRaw = readOptionalString(record, "statusLine");
  const chatTitle = chatTitleRaw ? args.normalizeTitle(chatTitleRaw) : null;
  const laneName = laneNameRaw ? args.normalizeTitle(laneNameRaw) : null;
  const statusLine = statusLineRaw ? args.normalizeStatusLine(statusLineRaw) : null;
  if (!chatTitle && !laneName && !statusLine) return null;
  return { chatTitle, laneName, statusLine };
}

export const SESSION_METADATA_TRANSCRIPT_CHAR_LIMIT = 64_000;
export const SESSION_METADATA_ASSISTANT_TAIL_CHAR_LIMIT = 6_000;
export const SESSION_METADATA_LANE_WORK_CHAR_LIMIT = 8_000;

export type SessionMetadataConversationEntry = {
  role: "user" | "assistant";
  text: string;
};

export type SessionMetadataLaneThread = {
  title: string;
  statusNote?: string | null;
  summary?: string | null;
  isCurrent?: boolean;
};

/** Keep the newest tail of a large blob so latest work survives the prompt cap. */
export function clipFromEnd(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxChars) return trimmed;
  return `…(earlier omitted)\n${tailTextAtCodePoint(trimmed, maxChars)}`;
}

export function formatConversationTranscript(
  entries: SessionMetadataConversationEntry[],
): string {
  return entries
    .filter((entry) => entry.text.trim())
    .map((entry) => `${entry.role === "user" ? "User" : "Assistant"}: ${entry.text.trim()}`)
    .join("\n");
}

/**
 * Status lines should come from the last two or three paragraphs of the
 * agent's most recent output — what is currently being done — not from the
 * kickoff prompt or a sibling thread.
 */
export function takeLastParagraphs(text: string, count = 3): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const paragraphs = trimmed.split(/\n\s*\n/u).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length >= 2) {
    return clipFromEnd(paragraphs.slice(-count).join("\n\n"), SESSION_METADATA_ASSISTANT_TAIL_CHAR_LIMIT);
  }
  const lines = trimmed.split(/\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length >= 2) {
    return clipFromEnd(lines.slice(-Math.max(count, 3)).join("\n"), SESSION_METADATA_ASSISTANT_TAIL_CHAR_LIMIT);
  }
  return clipFromEnd(trimmed, SESSION_METADATA_ASSISTANT_TAIL_CHAR_LIMIT);
}

export function extractLatestAssistantParagraphs(
  entries: SessionMetadataConversationEntry[],
  paragraphCount = 3,
): string {
  const lastAssistant = [...entries].reverse().find((entry) => entry.role === "assistant" && entry.text.trim());
  return lastAssistant ? takeLastParagraphs(lastAssistant.text, paragraphCount) : "";
}

export function formatLaneThreadsForPrompt(threads: SessionMetadataLaneThread[]): string {
  if (!threads.length) return "";
  return threads.map((thread) => {
    const tag = thread.isCurrent ? " (this thread)" : "";
    const lines = [`- ${thread.title.trim() || "Untitled"}${tag}`];
    const status = thread.statusNote?.trim();
    const summary = thread.summary?.trim();
    if (status) lines.push(`  status: ${status}`);
    if (summary) lines.push(`  summary: ${clipFromEnd(summary, 240)}`);
    return lines.join("\n");
  }).join("\n");
}

export function formatLaneWorkVersusRemote(args: {
  baseRef: string;
  commits?: string | null;
  changedFiles?: string | null;
  uncommitted?: string | null;
}): string {
  const commits = args.commits?.trim() || "";
  const changedFiles = args.changedFiles?.trim() || "";
  const uncommitted = args.uncommitted?.trim() || "";
  if (!commits && !changedFiles && !uncommitted) return "";
  return clipFromEnd(
    [
      `Compared to ${args.baseRef}:`,
      commits ? `Commits:\n${commits}` : null,
      changedFiles ? `Changed files:\n${changedFiles}` : null,
      uncommitted ? `Uncommitted:\n${uncommitted}` : null,
    ].filter((line): line is string => Boolean(line)).join("\n\n"),
    SESSION_METADATA_LANE_WORK_CHAR_LIMIT,
  );
}

export function buildSessionMetadataPrompt(args: {
  provider: string;
  chatModel?: string | null;
  currentLaneName?: string | null;
  currentChatTitle?: string | null;
  currentStatusLine?: string | null;
  worktreeName?: string | null;
  requestedFields?: readonly AgentChatSessionMetadataField[] | null;
  goal?: string | null;
  summary?: string | null;
  latestOutputPreview?: string | null;
  originalRequest?: string | null;
  threadTranscript?: string | null;
  latestAssistantParagraphs?: string | null;
  laneThreads?: string | null;
  laneWorkVersusRemote?: string | null;
}): string {
  const needs = sessionMetadataPromptNeeds(args.requestedFields);
  const requested = args.requestedFields ?? [];
  const statusSource = args.latestAssistantParagraphs?.trim() || args.latestOutputPreview?.trim() || "";

  if (needs.statusLine && !needs.title && !needs.laneName) {
    const recent = statusSource;
    return [
      "This is a long-running coding thread in DAEX.",
      "Users manage many threads at once and need a short status line for what this agent has just done.",
      args.currentLaneName?.trim() ? `Lane name: ${args.currentLaneName.trim()}` : null,
      args.worktreeName?.trim() ? `Worktree: ${args.worktreeName.trim()}` : null,
      args.currentChatTitle?.trim() ? `Chat title: ${args.currentChatTitle.trim()}` : null,
      args.currentStatusLine?.trim() ? `Current status line: ${args.currentStatusLine.trim()}` : null,
      recent
        ? `Latest assistant output (what the agent has done in the last couple of minutes):\n${recent}`
        : null,
      "Write a short statusLine from that recent output only. Repeat the current chatTitle and laneName unchanged.",
    ].filter((line): line is string => Boolean(line && line.trim().length)).join("\n\n");
  }

  const copyFields: string[] = [];
  if (!needs.title) copyFields.push("chatTitle");
  if (!needs.laneName) copyFields.push("laneName");
  if (!needs.statusLine) copyFields.push("statusLine");

  return [
    "The user explicitly asked DAEX to refresh the selected session metadata.",
    "Produce all three JSON fields in one response, even when only some fields will be applied.",
    requested.length ? `Fields the user asked to apply: ${requested.join(", ")}` : null,
    copyFields.length
      ? `Repeat these current values unchanged: ${copyFields.join(", ")}.`
      : null,
    `Provider: ${args.provider}`,
    `Chat model: ${args.chatModel ?? ""}`,
    `Current lane name: ${args.currentLaneName ?? ""}`,
    `Current chat title: ${args.currentChatTitle ?? ""}`,
    args.currentStatusLine ? `Current status line: ${args.currentStatusLine}` : null,
    needs.title && args.goal ? `Chat goal: ${args.goal}` : null,
    needs.title && args.summary ? `Existing summary: ${args.summary}` : null,
    needs.title && args.originalRequest ? `Original request: ${args.originalRequest}` : null,
    needs.title && args.threadTranscript
      ? `This thread's full conversation (source for chatTitle):\n${args.threadTranscript}`
      : null,
    needs.statusLine && statusSource
      ? `Latest assistant output (source for statusLine — last 2-3 paragraphs of what is currently being done):\n${statusSource}`
      : null,
    needs.laneName && args.laneThreads
      ? `Other threads in this lane (source for laneName, together with git work):\n${args.laneThreads}`
      : null,
    needs.laneName && args.laneWorkVersusRemote
      ? `Work on this lane that differs from remote (source for laneName):\n${args.laneWorkVersusRemote}`
      : null,
  ].filter((line): line is string => Boolean(line && line.trim().length)).join("\n\n");
}

export async function runSessionMetadataGeneration(args: {
  candidateModelIds: string[];
  cwd: string;
  prompt: string;
  systemPrompt?: string;
  runPrompt: SessionMetadataPromptRunner;
  normalizeTitle: (value: string) => string | null;
  normalizeStatusLine: (value: string) => string | null;
  shouldStop?: () => boolean;
  onFailure: (failure: NamingAttemptFailure) => void;
}): Promise<NamingRunOutcome<GeneratedSessionMetadata>> {
  // Walk the caller's candidates only (session intelligence passes one).
  // ADE already holds the transcript excerpt.
  const systemPrompt = args.systemPrompt ?? SESSION_METADATA_SYSTEM_PROMPT;
  return runNamingAcrossProviders<GeneratedSessionMetadata>(args.candidateModelIds, {
    shouldStop: args.shouldStop,
    run: async (descriptor) => {
      const result = await args.runPrompt({
        cwd: args.cwd,
        modelId: descriptor.id,
        prompt: args.prompt,
        systemPrompt,
        jsonSchema: SESSION_METADATA_JSON_SCHEMA,
      });
      const parserArgs = {
        normalizeTitle: args.normalizeTitle,
        normalizeStatusLine: args.normalizeStatusLine,
      };
      return parseGeneratedSessionMetadata({ raw: result.structuredOutput, ...parserArgs })
        ?? parseGeneratedSessionMetadata({ raw: result.text, ...parserArgs });
    },
    onFailure: args.onFailure,
  });
}

/**
 * Failures that condemn every model behind a provider — a missing or unusable
 * CLI, an account that cannot run the model, auth, or quota. Retrying a sibling
 * model on the same provider just burns another spawn, so naming skips ahead to
 * a different provider instead.
 *
 * "not supported with/when" covers the account-rejects-this-model 400
 * ("The 'x' model is not supported when using Codex with a ChatGPT account").
 * It deliberately excludes "not supported for/on/by", "model not found", and
 * "does not exist", which describe a single unavailable model or a capability
 * it lacks — those must still retry a sibling model on the same provider.
 *
 * A plan's usage limit ("You've hit your weekly limit", HTTP 429) belongs to
 * the account, so every model behind it fails the same way.
 */
const PROVIDER_LEVEL_NAMING_FAILURE_PATTERN =
  /enoent|eacces|spawn\b|command not found|no such file|unauthor|unauthenticated|not (?:logged in|authenticated)|\b40[13]\b|\b429\b|api[_ -]?key|credential|not supported (?:with|when)|insufficient|quota|rate limit|usage limit|hit your (?:\w+ )?limit/i;

export function isProviderLevelNamingFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return PROVIDER_LEVEL_NAMING_FAILURE_PATTERN.test(message);
}

/**
 * Keep a session's own model in the naming pool even when it is missing from
 * the current auth snapshot (OpenCode/Cursor chats can outlive inventory).
 */
export function withSessionModelDescriptors(
  availableModels: ModelDescriptor[],
  modelRefs: Array<string | null | undefined>,
): ModelDescriptor[] {
  const seen = new Set(availableModels.map((entry) => entry.id));
  const extra: ModelDescriptor[] = [];
  for (const ref of modelRefs) {
    const modelId = typeof ref === "string" ? ref.trim() : "";
    if (!modelId || seen.has(modelId)) continue;
    const descriptor = resolveModelDescriptor(modelId);
    if (!descriptor || seen.has(descriptor.id)) continue;
    seen.add(descriptor.id);
    extra.push(descriptor);
  }
  return extra.length ? [...availableModels, ...extra] : availableModels;
}

const MAX_NAMING_ATTEMPTS = 3;

export function buildNamingModelCandidates(args: {
  availableModels: ModelDescriptor[];
  /** Ordered preference list; unavailable and duplicate ids are dropped. */
  preferred: Array<string | null | undefined>;
}): string[] {
  const availableIds = new Set(args.availableModels.map((entry) => entry.id));
  return args.preferred.reduce<string[]>((acc, candidate) => {
    const modelId = typeof candidate === "string" ? candidate.trim() : "";
    if (!modelId) return acc;
    // Aliases like Claude's stored `sonnet` must match the canonical registry
    // id that withSessionModelDescriptors already added to the pool.
    const canonicalId = resolveModelDescriptor(modelId)?.id ?? modelId;
    if (acc.includes(canonicalId) || !availableIds.has(canonicalId)) return acc;
    return [...acc, canonicalId];
  }, []);
}

const COST_TIER_RANK: Record<NonNullable<ModelDescriptor["costTier"]>, number> = { low: 0, medium: 1, high: 2, very_high: 3 };

/**
 * Whether `candidate` is known to cost less than `current`: by input price,
 * else by Copilot's request multiplier, else by the curated tier.
 */
function isCheaperModel(candidate: ModelDescriptor, current: ModelDescriptor): boolean {
  if (candidate.inputPricePer1M != null && current.inputPricePer1M != null) {
    return candidate.inputPricePer1M < current.inputPricePer1M;
  }
  if (candidate.billingMultiplier != null && current.billingMultiplier != null) {
    return candidate.billingMultiplier < current.billingMultiplier;
  }
  if (candidate.costTier && current.costTier) return COST_TIER_RANK[candidate.costTier] < COST_TIER_RANK[current.costTier];
  return false;
}

/** The chat's model, from the pool first (a live row the registry has not seen yet), else the registry. */
function resolveSessionDescriptor(
  availableModels: ModelDescriptor[],
  sessionModelRef: string | null | undefined,
): ModelDescriptor | null {
  const ref = sessionModelRef?.trim();
  if (!ref) return null;
  return availableModels.find((entry) => entry.id === ref) ?? resolveModelDescriptor(ref) ?? null;
}

/** Lowercase tokens of a model id (`gemini-3.1-flash-lite` -> gemini, 3, 1, flash, lite). */
function modelIdTokens(modelId: string): Set<string> {
  return new Set(modelId.toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean));
}

/**
 * The vendor that trained a model, read from its id. An aggregator upstream
 * (OpenRouter, OpenCode Zen) serves many vendors behind one provider id, so
 * the same upstream alone would let a Claude chat name itself on another
 * vendor's cheapest model. OpenRouter-style ids carry the vendor in front.
 */
function modelVendorKey(modelId: string): string {
  const raw = modelId.trim().toLowerCase();
  const slash = raw.indexOf("/");
  if (slash > 0) return raw.slice(0, slash);
  if (/claude|fable|sonnet|opus|haiku/u.test(raw)) return "anthropic";
  if (/gpt|(?:^|[-_:])o\d|codex|luna/u.test(raw)) return "openai";
  if (/gemini|gemma/u.test(raw)) return "google";
  if (/grok/u.test(raw)) return "xai";
  if (/qwen|qwq/u.test(raw)) return "qwen";
  if (/kimi|moonshot/u.test(raw)) return "moonshot";
  if (/deepseek/u.test(raw)) return "deepseek";
  if (/glm|zai/u.test(raw)) return "zhipu";
  if (/minimax/u.test(raw)) return "minimax";
  if (/mistral|codestral|devstral|magistral/u.test(raw)) return "mistral";
  if (/llama/u.test(raw)) return "meta";
  return [...modelIdTokens(raw)][0] ?? raw;
}

/** The upstream's own model id: OpenCode's and Pi's model part, else the provider's id. */
function upstreamModelId(descriptor: ModelDescriptor): string {
  return descriptor.openCodeModelId ?? descriptor.piModelId ?? descriptor.providerModelId;
}

/**
 * Whether a helper may run on `candidate` in place of the chat's `current`
 * model: the same runtime, route and family, the same OpenCode or Pi
 * upstream and model vendor, and never a free or ADE Free model (the free
 * tier refuses helper calls; ADE Free Models run only in a chat someone
 * watches, `backgroundUtilityModelAllowed`).
 */
function isSameRouteHelperCandidate(candidate: ModelDescriptor, current: ModelDescriptor): boolean {
  if (candidate.id === current.id || candidate.deprecated) return false;
  if (candidate.providerRoute !== current.providerRoute || candidate.family !== current.family) return false;
  if (resolveProviderGroupForModel(candidate) !== resolveProviderGroupForModel(current)) return false;
  if ((candidate.openCodeProviderId ?? null) !== (current.openCodeProviderId ?? null)) return false;
  if ((candidate.piProviderId ?? null) !== (current.piProviderId ?? null)) return false;
  if ((candidate.piProfileId ?? null) !== (current.piProfileId ?? null)) return false;
  if (!backgroundUtilityModelAllowed(candidate.id) || isFreeModelId(candidate.id)) return false;
  if ((current.openCodeProviderId || current.piProviderId)
    && modelVendorKey(upstreamModelId(candidate)) !== modelVendorKey(upstreamModelId(current))) {
    return false;
  }
  return true;
}

/**
 * The cheapest model the chat's own provider serves on the same route, the
 * same upstream and the same model vendor (OpenCode and Pi each carry several
 * upstreams, and an aggregator upstream several vendors), for a naming call.
 * Null when none is known to be cheaper than the chat's model, or when the
 * chat's model belongs to another runtime than the chat (an OpenCode chat on
 * a Claude registry row would otherwise name itself through the Claude CLI).
 * A chat's text never goes to another vendor or runtime this way.
 */
export function cheaperSameRouteModelId(
  availableModels: ModelDescriptor[],
  provider: string | null | undefined,
  sessionModelRef: string | null | undefined,
): string | null {
  const current = resolveSessionDescriptor(availableModels, sessionModelRef);
  if (!current || !provider?.trim() || resolveProviderGroupForModel(current) !== provider.trim()) return null;
  let best: ModelDescriptor | null = null;
  for (const candidate of availableModels) {
    if (!isSameRouteHelperCandidate(candidate, current)) continue;
    if (!isCheaperModel(candidate, current)) continue;
    if (!best || isCheaperModel(candidate, best)) best = candidate;
  }
  return best?.id ?? null;
}

type LighterTierMatcher = (model: { id: string; tokens: Set<string> }) => boolean;

const hasTokens = (...wanted: string[]): LighterTierMatcher => ({ tokens }) => wanted.every((token) => tokens.has(token));

/**
 * Small, fast tiers per provider whose catalog carries no prices, most
 * preferred first, matched on the provider's own model id. A helper moves
 * only to a tier ranked above the chat's own (a chat already on Flash stays
 * on it). Droid's rows are matched within one model line
 * (`droidCliLineGroupFromModelId`), so Anthropic stays Anthropic.
 */
const LIGHTER_TIER_MATCHERS: Partial<Record<ModelProviderGroup, LighterTierMatcher[]>> = {
  devin: [({ id }) => id === "swe-2-flash-medium"],
  antigravity: [hasTokens("flash", "lite"), hasTokens("flash")],
  droid: [hasTokens("haiku"), hasTokens("luna"), hasTokens("flash", "lite"), hasTokens("mini"), hasTokens("flash"), hasTokens("nano")],
  qwen: [hasTokens("flash"), hasTokens("turbo"), hasTokens("mini"), hasTokens("coder", "next")],
  kimi: [hasTokens("highspeed"), hasTokens("turbo")],
  grok: [hasTokens("fast"), hasTokens("mini"), ({ id }) => id === "grok-4.5"],
};

/** Ids that name a non-chat model (image, speech, embeddings): never a helper. */
const NON_CHAT_MODEL_TOKENS = ["image", "tts", "audio", "embed", "embedding", "realtime", "transcribe"];

function lighterTierRank(provider: ModelProviderGroup, providerModelId: string): number {
  const matchers = LIGHTER_TIER_MATCHERS[provider];
  if (!matchers) return Number.POSITIVE_INFINITY;
  const id = providerModelId.trim().toLowerCase();
  const model = { id, tokens: modelIdTokens(id) };
  const rank = matchers.findIndex((matches) => matches(model));
  return rank === -1 ? Number.POSITIVE_INFINITY : rank;
}

/** The models a provider's helper may pick from: the pool, plus the account's live list when the provider has one. */
function sameProviderHelperPool(availableModels: ModelDescriptor[], provider: ModelProviderGroup): ModelDescriptor[] {
  if (!isLiveModelProviderGroup(provider)) return availableModels;
  const seen = new Set(availableModels.map((entry) => entry.id));
  const pool = [...availableModels];
  for (const id of liveCatalogModelIds(provider)) {
    if (seen.has(id)) continue;
    const descriptor = resolveModelDescriptor(id);
    if (!descriptor || seen.has(descriptor.id)) continue;
    seen.add(descriptor.id);
    pool.push(descriptor);
  }
  return pool;
}

/**
 * A lighter model the chat's own provider serves on the same route, for a
 * provider whose catalog has no prices: the best-ranked small tier
 * (`LIGHTER_TIER_MATCHERS`) the account's models or live list name, ranked
 * above the chat's own model. Devin's is SWE-2 Flash Medium, which its helpers
 * are known to run on whatever the plan (live pass 20). A tie goes to the
 * cheaper model when prices say so, else the newer version. Null when none is
 * listed: the helper runs on the chat's own model, at its lowest effort.
 */
export function lighterSameRouteModelId(
  availableModels: ModelDescriptor[],
  provider: string | null | undefined,
  sessionModelRef: string | null | undefined,
): string | null {
  const group = provider?.trim() as ModelProviderGroup | undefined;
  if (!group || !LIGHTER_TIER_MATCHERS[group]) return null;
  const current = resolveSessionDescriptor(availableModels, sessionModelRef);
  if (!current || resolveProviderGroupForModel(current) !== group) return null;
  const droidLine = group === "droid" ? droidCliLineGroupFromModelId(current.providerModelId) : null;
  // A custom or unknown Droid line names no vendor, so no tier in it is safe.
  if (droidLine === "custom" || droidLine === "other") return null;
  const currentRank = lighterTierRank(group, current.providerModelId);
  let best: { descriptor: ModelDescriptor; rank: number } | null = null;
  for (const candidate of sameProviderHelperPool(availableModels, group)) {
    if (!isSameRouteHelperCandidate(candidate, current)) continue;
    if (droidLine && droidCliLineGroupFromModelId(candidate.providerModelId) !== droidLine) continue;
    const tokens = modelIdTokens(candidate.providerModelId);
    if (NON_CHAT_MODEL_TOKENS.some((token) => tokens.has(token))) continue;
    const rank = lighterTierRank(group, candidate.providerModelId);
    if (rank >= currentRank) continue;
    // Prices, when a row has them, overrule the name.
    if (isCheaperModel(current, candidate)) continue;
    const better = !best
      || rank < best.rank
      || (rank === best.rank && (isCheaperModel(candidate, best.descriptor)
        || (!isCheaperModel(best.descriptor, candidate)
          && candidate.providerModelId.localeCompare(best.descriptor.providerModelId, undefined, { numeric: true }) > 0)));
    if (better) best = { descriptor: candidate, rank };
  }
  return best?.descriptor.id ?? null;
}

/**
 * An OpenCode chat or CLI on one of OpenCode's free models. The free tier
 * allows few extra calls: its helper calls (title, summary, suggestion) were
 * refused with 429 while the turns on the same model ran (live pass 20).
 */
export function isFreeOpenCodeHelperModel(
  provider: string | null | undefined,
  modelRef: string | null | undefined,
): boolean {
  if (provider?.trim() !== "opencode") return false;
  const ref = modelRef?.trim();
  if (!ref) return false;
  return isFreeModelId(resolveModelDescriptor(ref)?.id ?? ref);
}

/**
 * The helper model for an OpenCode chat or CLI on a free model: the cheapest
 * priced, non-free model a provider the person connected to OpenCode serves
 * (the same upstream first), never a costly one. Null when none is connected:
 * the helpers are skipped and the chat keeps its deterministic title.
 */
function cheapestPaidOpenCodeModelId(
  availableModels: ModelDescriptor[],
  sessionModelRef: string | null | undefined,
): string | null {
  const current = sessionModelRef?.trim() ? resolveModelDescriptor(sessionModelRef.trim()) : null;
  let best: ModelDescriptor | null = null;
  let bestSameUpstream = false;
  for (const candidate of availableModels) {
    if (candidate.deprecated || !hasCostSignal(candidate)) continue;
    if (candidate.inputPricePer1M === 0 || candidate.costTier === "high" || candidate.costTier === "very_high") continue;
    if (resolveProviderGroupForModel(candidate) !== "opencode" || isFreeModelId(candidate.id)) continue;
    if (!backgroundUtilityModelAllowed(candidate.id)) continue;
    const sameUpstream = (candidate.openCodeProviderId ?? null) === (current?.openCodeProviderId ?? null);
    if (!best || (sameUpstream && !bestSameUpstream) || (sameUpstream === bestSameUpstream && isCheaperModel(candidate, best))) {
      best = candidate;
      bestSameUpstream = sameUpstream;
    }
  }
  return best?.id ?? null;
}

/**
 * Session intelligence runs on a model from the vendor the chat already talks
 * to: the cheap helper for a Claude, Codex, or Cursor chat (Haiku, Luna,
 * Composer). For every other provider it is the cheapest model the same
 * provider, upstream and model vendor serve (`cheaperSameRouteModelId`: by
 * price for Copilot, Muse, OpenCode and Pi), else a lighter tier the same
 * provider lists (`lighterSameRouteModelId`: Devin, Antigravity, Droid, Qwen,
 * Kimi, Grok), with the chat's own model behind it, or the chat's own model
 * alone when nothing lighter is known. A chat's content never goes to another vendor; when the calls fail
 * the caller keeps its deterministic title, and the agent renames the chat or
 * lane itself. An OpenCode chat on a free model runs its helpers on a cheap
 * paid model of a provider connected to the same OpenCode, or none at all
 * (`isFreeOpenCodeHelperModel`): the free tier refused them with 429.
 */
export function buildSessionIntelligenceModelCandidates(args: {
  availableModels: ModelDescriptor[];
  provider?: string | null;
  toolType?: string | null;
  sessionModelId?: string | null;
  sessionModel?: string | null;
}): string[] {
  const hasProvider = typeof args.provider === "string" && args.provider.trim().length > 0;
  const utilityProvider = adeBackgroundUtilityProvider(args.provider)
    ?? (hasProvider ? null : adeBackgroundUtilityProviderFromToolType(args.toolType));
  if (utilityProvider) {
    const preferred = [backgroundUtilityModelId(utilityProvider)];
    return buildNamingModelCandidates({
      availableModels: withSessionModelDescriptors(args.availableModels, preferred),
      preferred,
    }).slice(0, 1);
  }
  const preferred = [args.sessionModelId, args.sessionModel];
  const pool = withSessionModelDescriptors(args.availableModels, preferred);
  const own = buildNamingModelCandidates({ availableModels: pool, preferred }).slice(0, 1);
  const ownRef = own[0] ?? args.sessionModelId ?? args.sessionModel;
  // An ADE Free Models chat keeps its own rule below (no helper at all).
  if (backgroundUtilityModelAllowed(ownRef) && isFreeOpenCodeHelperModel(args.provider, ownRef)) {
    const paid = cheapestPaidOpenCodeModelId(args.availableModels, ownRef);
    return paid ? [paid] : [];
  }
  const lighter = cheaperSameRouteModelId(args.availableModels, args.provider, ownRef)
    ?? lighterSameRouteModelId(args.availableModels, args.provider, ownRef);
  // An ADE Free Models chat has no helper model: it keeps its deterministic
  // title. Nor does a helper run on an OpenCode free model a paid chat's
  // route also serves: the cheapest same-route model is often one.
  return (lighter ? [lighter, ...own] : own)
    .filter(backgroundUtilityModelAllowed)
    .filter((id) => !isFreeOpenCodeHelperModel(args.provider, id));
}

/** Split `provider/model` at its first slash; null when either side is empty. */
function splitProviderModel(raw: string): { provider: string; model: string } | null {
  const slash = raw.indexOf("/");
  if (slash <= 0 || slash >= raw.length - 1) return null;
  const provider = raw.slice(0, slash).trim();
  const model = raw.slice(slash + 1).trim();
  return provider && model ? { provider, model } : null;
}

/**
 * The registry id of the model a provider CLI launched with. A CLI's launch
 * config holds the model in the CLI's own words: OpenCode's `provider/model`
 * (`opencode/deepseek-v4.1-flash-free`, `opencode-go/beam-free`), Pi's
 * `provider/model`, Grok's `grok-4.5`, or DAEX's provider name in front
 * (`grok/grok-4.5`, `copilot/auto`). Those are not registry ids, and a helper
 * call on one failed with "Unknown model" (live pass 19) or ran a different
 * descriptor than the CLI. Null when the model is not this provider's: a
 * helper never runs a CLI's text on another vendor.
 */
export function cliLaunchModelRegistryId(
  provider: ModelProviderGroup,
  launchModel: string | null | undefined,
): string | null {
  const raw = launchModel?.trim();
  if (!raw) return null;
  const ownedBy = (id: string | null | undefined): string | null => {
    if (!id) return null;
    const descriptor = resolveModelDescriptor(id);
    return descriptor && resolveProviderGroupForModel(descriptor) === provider ? descriptor.id : null;
  };
  if (provider === "opencode") {
    // `opencode/<provider>/<model>` is already a registry id; anything else is
    // OpenCode's own `<provider>/<model>`.
    if (decodeOpenCodeRegistryId(raw)) return ownedBy(raw);
    const split = splitProviderModel(raw);
    return split ? ownedBy(openCodeRegistryIdFor(split.provider, split.model)) : null;
  }
  if (provider === "pi") {
    if (decodePiRegistryId(raw)) return ownedBy(raw);
    const split = splitProviderModel(raw);
    if (!split || split.provider.includes("/")) return null;
    try {
      return ownedBy(encodePiRegistryId("default", split.provider, split.model));
    } catch {
      return null;
    }
  }
  // DAEX's provider name in front (`grok/`, `copilot/`, `devin/`) is no part
  // of the CLI's id; a registry family prefix (`xai/`) is the row's own id.
  const split = splitProviderModel(raw);
  const bare = split?.provider.toLowerCase() === provider ? split.model : null;
  for (const ref of [raw, bare]) {
    const owned = ref ? ownedBy(resolveModelDescriptorForProvider(ref, provider)?.id) : null;
    if (owned) return owned;
  }
  // An ACP or SDK model no live list has named yet: `<family>/<id>` is the
  // row the provider's catalog would give it.
  if (isLiveModelProviderGroup(provider)) {
    return ownedBy(getModelById(acpRegistryIdFor(provider, bare ?? raw))?.id);
  }
  return null;
}

/** Providers that route several vendors: with no model named, DAEX cannot know which one the CLI runs. */
const MULTI_VENDOR_CLI_PROVIDERS: ReadonlySet<ModelProviderGroup> = new Set<ModelProviderGroup>(["opencode", "pi"]);

/**
 * A provider's cheap model that its helper calls are known to run on, in the
 * CLI's own words. Devin's chat helpers ran on SWE-2 Flash Medium on an
 * account whose default (Adaptive) needs Pro (live pass 20).
 */
const CLI_HELPER_CHEAP_MODEL: Partial<Record<ModelProviderGroup, string>> = {
  devin: "swe-2-flash-medium",
};

/** Providers whose default model a plan can lock, so a helper never falls back to it. */
const PLAN_GATED_DEFAULT_PROVIDERS: ReadonlySet<ModelProviderGroup> = new Set<ModelProviderGroup>(["devin"]);

function hasCostSignal(descriptor: ModelDescriptor): boolean {
  return descriptor.inputPricePer1M != null || descriptor.billingMultiplier != null || descriptor.costTier != null;
}

/**
 * The model a CLI's helper runs on when the CLI named none: the provider's
 * known cheap model or its cheapest priced model, when the account's live
 * list names it, else its default (what the CLI runs with no `--model`, on
 * the same account) unless a live list leaves it out or a plan can lock it
 * (Devin). A provider with no live list (Droid) keeps its default. Null when
 * nothing is known to be available; the caller skips the helper with a log
 * line.
 */
function availableCliHelperFallbackModelId(provider: ModelProviderGroup): string | null {
  if (!isLiveModelProviderGroup(provider)) return getDefaultModelDescriptor(provider)?.id ?? null;
  const listed = liveCatalogModelIds(provider);
  const known = cliLaunchModelRegistryId(provider, CLI_HELPER_CHEAP_MODEL[provider]);
  if (known && listed.has(known)) return known;
  let cheapest: ModelDescriptor | null = null;
  for (const id of listed) {
    const descriptor = resolveModelDescriptor(id);
    if (!descriptor || descriptor.deprecated || !hasCostSignal(descriptor)) continue;
    if (resolveProviderGroupForModel(descriptor) !== provider) continue;
    if (!cheapest || isCheaperModel(descriptor, cheapest)) cheapest = descriptor;
  }
  if (cheapest) return cheapest.id;
  if (PLAN_GATED_DEFAULT_PROVIDERS.has(provider)) return null;
  const fallback = getDefaultModelDescriptor(provider)?.id ?? null;
  return fallback && (!listed.size || listed.has(fallback)) ? fallback : null;
}

/**
 * The helper model for a provider CLI's title, as for that provider's chats
 * (`buildSessionIntelligenceModelCandidates`): the cheap helper for Claude,
 * Codex and Cursor; otherwise the model the CLI launched with, or a model the
 * account is known to have (`availableCliHelperFallbackModelId`). Never a
 * default the account may lack. Empty for an OpenCode or Pi CLI with no model
 * named, or when no model is known to be available.
 */
export function buildCliHelperModelCandidates(args: {
  provider: ModelProviderGroup | null | undefined;
  launchModels: Array<string | null | undefined>;
}): string[] {
  const provider = args.provider;
  if (!provider) return [];
  let sessionModelId: string | null = null;
  for (const launchModel of args.launchModels) {
    sessionModelId = cliLaunchModelRegistryId(provider, launchModel);
    if (sessionModelId) break;
  }
  if (!sessionModelId && !MULTI_VENDOR_CLI_PROVIDERS.has(provider) && !adeBackgroundUtilityProvider(provider)) {
    sessionModelId = availableCliHelperFallbackModelId(provider);
  }
  return buildSessionIntelligenceModelCandidates({ availableModels: [], provider, sessionModelId });
}

export type NamingAttemptFailure = {
  descriptor: ModelDescriptor;
  provider: ModelProviderGroup;
  providerLevelFailure: boolean;
  attemptCount: number;
  error: unknown;
};

/**
 * The last attempt that threw, in a shape a caller can show to the user.
 *
 * Naming swallows every attempt error and falls back to a deterministic slug,
 * so without this the UI could only say "nothing changed" and had to guess why.
 */
export type NamingLastFailure = {
  modelId: string;
  error: string;
};

export type NamingRunOutcome<T> = {
  result: T | null;
  attemptCount: number;
  selectedModelId: string | null;
  lastFailure: NamingLastFailure | null;
};

/**
 * Walk the candidate chain until one model returns a usable result. A
 * provider-level failure condemns every remaining model behind that provider.
 * `run` returning null means "this model answered, but unusably" — the next
 * candidate still gets a turn, because a working model beats a slug.
 */
export async function runNamingAcrossProviders<T>(
  candidateModelIds: string[],
  options: {
    /** Abandon the chain without adopting anything — e.g. the user renamed mid-flight. */
    shouldStop?: () => boolean;
    run: (descriptor: ModelDescriptor) => Promise<T | null>;
    onFailure: (failure: NamingAttemptFailure) => void;
  },
): Promise<NamingRunOutcome<T>> {
  const exhaustedProviders = new Set<ModelProviderGroup>();
  let attemptCount = 0;
  let selectedModelId: string | null = null;
  let lastFailure: NamingLastFailure | null = null;

  for (const candidateModelId of candidateModelIds) {
    if (attemptCount >= MAX_NAMING_ATTEMPTS) break;
    if (options.shouldStop?.()) break;
    const descriptor = resolveModelDescriptor(candidateModelId);
    if (!descriptor) continue;
    const provider = resolveProviderGroupForModel(descriptor);
    if (exhaustedProviders.has(provider)) continue;
    attemptCount += 1;
    selectedModelId = descriptor.id;
    try {
      const result = await options.run(descriptor);
      if (options.shouldStop?.()) break;
      if (result !== null) {
        return { result, attemptCount, selectedModelId, lastFailure: null };
      }
    } catch (error) {
      const providerLevelFailure = isProviderLevelNamingFailure(error);
      if (providerLevelFailure) exhaustedProviders.add(provider);
      lastFailure = {
        modelId: descriptor.id,
        error: error instanceof Error ? error.message : String(error),
      };
      options.onFailure({ descriptor, provider, providerLevelFailure, attemptCount, error });
    }
  }

  return { result: null, attemptCount, selectedModelId, lastFailure };
}
