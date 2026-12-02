/**
 * ADE Free Models: models Gravity hosts and pays for from the sponsored cards
 * shown in the chats that use them. Anyone can pick one, on any plan and any
 * machine; every such chat shows cards. Chat only (a terminal can't show a
 * card), and only in the countries Gravity serves.
 *
 * They run in OpenCode through one OpenAI-compatible provider, `ade-free`,
 * that points at ADE's account server (never at Gravity: the key stays on
 * the server). The account server maps each alias to Gravity's own model id,
 * so a model can change there without an app release.
 *
 * No import of `modelRegistry` here: the registry reads this table.
 * iOS mirrors it in `WorkFreeModels.swift`; keep the two together.
 */

import { BRAND } from "./brand";

/** The OpenCode provider id every ADE Free Model runs under: `opencode/ade-free/<alias>`. */
export const ADE_FREE_OPENCODE_PROVIDER_ID = "ade-free";

/** The Free page source these rows group under. */
export const ADE_FREE_MODELS_SOURCE_ID = "ade-free";

export type AdeFreeModel = {
  /** The model's name for OpenCode and the account server (`opencode/ade-free/<alias>`). */
  alias: string;
  /** The ADE registry id a chat's `modelId` names. */
  id: string;
  displayName: string;
  /**
   * Gravity publishes no window size, so these are cautious guesses, sent to
   * OpenCode so it compacts in time. The server turns an over-long request
   * into OpenAI's `context_length_exceeded`, which OpenCode compacts on.
   */
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: { tools: boolean; vision: boolean; reasoning: boolean; streaming: boolean };
};

const adeFreeId = (alias: string): string => `opencode/${ADE_FREE_OPENCODE_PROVIDER_ID}/${alias}`;

export const ADE_FREE_MODELS: readonly AdeFreeModel[] = [
  {
    alias: "deepseek-v4.1-flash",
    id: adeFreeId("deepseek-v4.1-flash"),
    displayName: "DeepSeek V4.1 Flash",
    contextWindow: 128_000,
    maxOutputTokens: 32_000,
    capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
  },
  {
    alias: "glm-5.3-flash",
    id: adeFreeId("glm-5.3-flash"),
    displayName: "GLM 5.3 Flash",
    contextWindow: 128_000,
    maxOutputTokens: 32_000,
    capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
  },
];

const BY_ALIAS = new Map(ADE_FREE_MODELS.map((model) => [model.alias, model]));
const BY_ID = new Map(ADE_FREE_MODELS.map((model) => [model.id, model]));

export function adeFreeModelByAlias(alias: string | null | undefined): AdeFreeModel | null {
  return (alias && BY_ALIAS.get(alias.trim())) || null;
}

/**
 * The ADE Free Model a model id names: the registry id
 * (`opencode/ade-free/<alias>`) or OpenCode's own (`ade-free/<alias>`).
 */
export function adeFreeModelById(modelId: string | null | undefined): AdeFreeModel | null {
  const id = modelId?.trim();
  if (!id) return null;
  const direct = BY_ID.get(id);
  if (direct) return direct;
  const prefix = `${ADE_FREE_OPENCODE_PROVIDER_ID}/`;
  return id.startsWith(prefix) ? adeFreeModelByAlias(id.slice(prefix.length)) : null;
}

export function isAdeFreeModelId(modelId: string | null | undefined): boolean {
  return adeFreeModelById(modelId) !== null;
}

/**
 * Whether a chat reports to a parent chat: stored `spawnKind: "subagent"`
 * with a parent. Such a chat never runs an ADE Free Model, and no client
 * reports it as watched or shows it a sponsored card. A chat of its own (no
 * parent, or a parent it does not report to, `peer`) runs them with cards.
 */
export function chatReportsToParent(session: {
  orchestrationParentSessionId?: string | null;
  spawnKind?: string | null;
} | null | undefined): boolean {
  return session?.spawnKind === "subagent" && Boolean(session.orchestrationParentSessionId?.trim());
}

const OWN_CHAT_RULE = `A ${BRAND.NAME} Free Model runs only in a chat of its own, not in a chat that reports to another chat.`;
/** A turn of a chat that reports to a parent, or a model switch to one there. */
export const ADE_FREE_MODELS_REPORTING_CHAT_MESSAGE = `${OWN_CHAT_RULE} Take this chat over (Stop reports), or start a new chat.`;
/** A parent's message to its chat on one that does not report: told to the parent's agent. */
export const ADE_FREE_MODELS_PARENT_MESSAGE_REFUSED =
  `A ${BRAND.NAME} Free Model runs only in a chat of its own, so this chat takes no messages from its parent chat. Use another model for a chat that works for you.`;
/** A new chat on one with a parent that it reports to, or that an agent starts under itself (`daex chat create`). */
export const ADE_FREE_MODELS_REPORTING_CREATE_MESSAGE =
  `A ${BRAND.NAME} Free Model runs only in a chat of its own. Start this chat with no parent chat (--no-parent in the CLI), or pick another model.`;
/** Making a chat on one report to a parent (Report back, `daex chat promote`, `daex chat set-parent`). */
export const ADE_FREE_MODELS_REPORTING_CHANGE_MESSAGE = `${OWN_CHAT_RULE} Pick another model for this chat first.`;
/** The short reason beside a greyed "Report back" on a chat that runs one. */
export const ADE_FREE_MODELS_REPORTING_CHANGE_SHORT = "Not with a free model";
/** The model picker's line on a Free Models row in a chat that reports to its parent. */
export const ADE_FREE_MODELS_REPORTING_ROW_LINE = "Only in a chat of its own";

/** A refusal from the account server for an ADE Free Model: its `CloudFreeModelsErrorCode` and its own sentence. */
export type AdeFreeModelsServerRefusal = { code: string; message: string };

/** A `CloudFreeModelsErrorCode` in a text: the account server's refusal of an ADE Free Model. */
export const ADE_FREE_MODELS_REFUSAL_CODE = /\bfree_models_[a-z_]+\b/;

/** Every message and raw response body on an error and the errors it wraps (`cause`, `error`, `data`, `response`). */
function errorTexts(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!value || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  const record = value as Record<string, unknown>;
  const response = record.response && typeof record.response === "object" ? record.response as Record<string, unknown> : null;
  return [
    ...[record.message, record.responseBody, response?.body].flatMap((text) => (typeof text === "string" && text.trim() ? [text.trim()] : [])),
    ...errorTexts(record.data, seen),
    ...errorTexts(record.cause, seen),
    ...errorTexts(record.error, seen),
  ];
}

/**
 * The account server's refusal of an ADE Free Model in a failed model call,
 * or null. The server answers an OpenAI-shaped error
 * (`{ error: { code, message } }`, a 403 or 429); OpenCode passes on its
 * sentence as the error's message and the raw answer as `response.body`.
 * Read so the chat shows the server's sentence and keeps its code, instead
 * of the sign-in failure a 403 otherwise reads as.
 */
export function adeFreeModelsRefusalOfError(error: unknown): AdeFreeModelsServerRefusal | null {
  let code: string | null = null;
  let message: string | null = null;
  for (const text of errorTexts(error)) {
    if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } } | null;
        const body = parsed && typeof parsed === "object" ? parsed.error : null;
        if (typeof body?.code === "string" && ADE_FREE_MODELS_REFUSAL_CODE.test(body.code)) {
          code ??= body.code;
          if (typeof body.message === "string" && body.message.trim()) message ??= body.message.trim();
        }
      } catch {
        // A cut-off body: its code, if any, is read below.
      }
    }
    const found = ADE_FREE_MODELS_REFUSAL_CODE.exec(text)?.[0];
    if (found) code ??= found;
    else if (!text.startsWith("{") && /Free Models/.test(text)) message ??= text;
  }
  return code && message ? { code, message } : null;
}

/**
 * The retry row for a model call the account server asked to wait (a 429
 * with `retry-after`: the minute's limits, or a slowed account): its own
 * sentence and the wait, "DAEX Free Models are busy. Next try in 37 s.".
 * Null for any other retry, which keeps the provider's row.
 */
export function adeFreeModelsRetryDetail(error: unknown, retryDelayMs: number | null | undefined): string | null {
  const refusal = adeFreeModelsRefusalOfError(error);
  if (!refusal) return null;
  const sentence = /[.!?]$/.test(refusal.message) ? refusal.message : `${refusal.message}.`;
  const delay = typeof retryDelayMs === "number" && Number.isFinite(retryDelayMs) && retryDelayMs > 0 ? retryDelayMs : null;
  return delay == null ? sentence : `${sentence} Next try in ${Math.max(1, Math.round(delay / 1_000))} s.`;
}
