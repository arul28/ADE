/**
 * What a failed turn's error is, as one closed kind: the provider
 * classifier's category, Codex's typed `codexErrorInfo`, then the error's own
 * words. Analytics reports the kind (`error_kind`), and the fallback chain
 * moves on it (`chatFallbackChainEngine.ts`). Only the kind leaves this
 * module, never the text it was read from.
 */
import type { AgentChatTurnErrorCategory } from "./agentChatService";
import { classifyProviderAccountRefusal } from "../../../shared/providerAccountRefusal";
import { codexErrorKind } from "../ai/providerVersionRejection";

/** A failed turn's `error_kind`: its error's category, in the policy's buckets. */
const TURN_ERROR_KIND: Readonly<Record<AgentChatTurnErrorCategory, TurnFailureKind>> = {
  auth: "permission",
  agent_cli_auth: "permission",
  rate_limit: "rate_limit",
  budget: "budget",
  network: "network",
  busy: "busy",
  agent_cli_missing: "cli_missing",
  unknown: "other",
};

/** A category's kind alone, for a turn whose words were not kept. */
export function turnErrorCategoryKind(category: AgentChatTurnErrorCategory | null | undefined): TurnFailureKind {
  return category ? TURN_ERROR_KIND[category] : "other";
}

/**
 * Codex's typed `codexErrorInfo` (`codexErrorKind`), for the causes its
 * words may not name. Read before the category and the words.
 */
const CODEX_ERROR_KINDS: Readonly<Record<string, TurnFailureKind>> = {
  serveroverloaded: "server_overloaded",
  internalservererror: "server_overloaded",
  policycapacityunavailable: "server_overloaded",
  modelnotfound: "model_unavailable",
  apikeyspendlimitexceeded: "budget",
  projectspendlimitexceeded: "budget",
  organizationspendlimitexceeded: "budget",
  unauthorized: "permission",
};

/**
 * The closed set a failed turn's `error_kind` takes (`ade_error`, and
 * `$ai_generation`). The provider classifier's categories, plus six read off
 * the error's own words where the classifier has no category for them: most
 * failed turns were `network` or `other`, which hid the overloaded server and
 * the conversation that outgrew its model behind one bucket.
 */
export const TURN_FAILURE_KINDS = [
  "permission", "rate_limit", "budget", "network", "busy", "cli_missing",
  "timeout", "server_overloaded", "context_too_long", "model_unavailable", "process_exited",
  // The provider is signed in but the plan does not include this (Kimi Code,
  // Cursor Cloud Agents). Read before the category: these refusals also say
  // "authentication required" and carry a 403.
  "plan",
  // A resume of a conversation the provider no longer has (Claude's "No
  // conversation found with session ID", an ACP agent's "Unknown sessionId"):
  // a fresh thread fixes it, not a retry or a sign-in.
  "session_lost",
  "other",
] as const;
export type TurnFailureKind = (typeof TURN_FAILURE_KINDS)[number];

/**
 * What an error's own words say, for the errors the classifier files under a
 * catch-all. The first row that matches wins, so a row sits above any row
 * whose words it can also contain.
 */
const TEXT_KINDS: ReadonlyArray<readonly [RegExp, TurnFailureKind]> = [
  // A turn sent while one runs. First: the message can quote the running turn's error.
  [/turn (?:is )?already active|already has an active (?:writer|run)|is still responding|wait for the current answer to finish/i, "busy"],
  // A resumed conversation the provider has lost. Above the timeout and network
  // rows: the message carries a session id, never a cause of its own.
  [/no conversation found with session id|unknown session ?id|session (?:id )?not found|conversation not found|thread not found|no rollout found/i, "session_lost"],
  // Claude Code refuses to skip permission prompts as root (a container, sudo).
  [/cannot be used with root\/sudo privileges/i, "permission"],
  // Copilot's sandbox refusing a path or host (its remediation sentence).
  [/review copilot's sandbox policy|allow outbound network access in copilot's sandbox/i, "permission"],
  // Copilot's typed `policy` error, in its diagnostics line: an organisation
  // or plan policy that turned the feature or model off. Signing in again does not fix it.
  [/(?:^|\s·\s)type policy$/im, "plan"],
  // A conversation or an answer the model could not fit (OpenCode's compaction
  // too). Above the usage limit, whose "limit reached" also matches
  // "context limit reached" and "output token limit reached".
  // Copilot's typed `context_limit` reaches here as its diagnostics' "type context_limit".
  [/context[ _](?:length|window|limit)|prompt is too long|input is too long|too many (?:input )?tokens|maximum context|context_length_exceeded|exceeds? (?:the )?(?:model'?s? )?(?:maximum )?context|output token limit|compaction (?:summary|produced)|still truncated|max_context|exceeds processor budget/i, "context_too_long"],
  // A plan's usage limit. Codex writes "You’ve hit your usage limit" with a typographic apostrophe.
  [/usage limit|limit (?:has been )?reached|hit your (?:\w+ )?limit/i, "rate_limit"],
  // An account with no money left.
  [/insufficient (?:account )?(?:funds|credits?|balance)|out of credits|payment required|billing/i, "budget"],
  // A model the provider does not serve. Above the overloaded server, which
  // shares "unavailable" and "capacity".
  [/model\b[^\n]{0,60}\b(?:not found|not available|unavailable|does not exist|not supported|unsupported|deprecated|retired)|model\b[^\n]{0,80}\bis not supported when using|(?:unknown|invalid|unsupported) model|model_not_found|no such model|model unavailable|not in the catalog|model is at capacity|hosted outside/i, "model_unavailable"],
  // A local model server that is not running.
  [/connection ?refused|ECONNREFUSED|unable to connect|no models are currently loaded|is the computer able to access/i, "network"],
  [/overloaded|\b(?:500|502|503|529)\b|service unavailable|bad gateway|internal server error|server error|over capacity/i, "server_overloaded"],
  // "Codex app-server exited (code=1, signal=null)", an ACP agent whose pipe closed, a dead SDK worker.
  [/exited with (?:code|signal)|process exited|exited unexpectedly|terminated unexpectedly|was killed|\bSIG(?:KILL|TERM|SEGV|ABRT)\b|crashed|\bexited \((?:code|signal)=|worker exited|ACP connection closed|stdin is not writable|\bEPIPE\b/i, "process_exited"],
  // Cut connections the classifier did not name.
  [/ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network (?:error|request failed)|getaddrinfo/i, "network"],
  // Last: many of the errors above also say that something timed out. ADE's
  // own waits say "did not answer within".
  // Claude's "Subprocess initialization did not complete within 60000ms".
  [/timed? ?out|timeout|deadline exceeded|ETIMEDOUT|did not (?:answer|complete) within|did not (?:become ready|respond) in time/i, "timeout"],
];

/** An account out of money, in the words a plan refusal can also carry (`classifyProviderAccountRefusal`). */
const NO_CREDITS = /insufficient (?:account )?(?:funds|credits?|balance)|(?:run|ran) out of credits|payment required|add credits/i;

/**
 * A failed turn's `error_kind`, from Codex's typed error (when the turn is a
 * Codex one), the provider classifier's category and the error's message.
 * Pure and content-free on the way out: only one of
 * {@link TURN_FAILURE_KINDS} leaves, never the text it was read from.
 */
export function turnFailureKind(
  category: AgentChatTurnErrorCategory | null | undefined,
  text: string | null | undefined,
  typed?: { provider: string; errorInfo?: unknown } | null,
): TurnFailureKind {
  if (typed?.provider === "codex" && typeof typed.errorInfo === "string" && typed.errorInfo.trim()) {
    const fromCodex = CODEX_ERROR_KINDS[codexErrorKind(typed.errorInfo) ?? ""];
    if (fromCodex) return fromCodex;
  }
  const words = text ?? "";
  const refusal = classifyProviderAccountRefusal(words);
  const fromCategory = category ? TURN_ERROR_KIND[category] : "other";
  // A plan refusal reads as a sign-in to the classifier (a 403, "authentication
  // required"), but signing in again does not fix it. A rate limit that also
  // offers an upgrade stays a rate limit.
  // An account with no credits left is a plan refusal to the card, but its
  // kind stays `budget`, as it was before the refusal table named it.
  if (refusal === "plan" && fromCategory !== "rate_limit") return NO_CREDITS.test(words) ? "budget" : "plan";
  // A category the classifier is sure of (a sign-in, a rate limit) wins; the
  // words only refine its two catch-alls.
  if (fromCategory !== "network" && fromCategory !== "other") return fromCategory;
  // The same sign-in words provider health reads (an invalid token, a 401 in
  // any wording), for turns whose runtime gave no category.
  if (refusal === "auth") return "permission";
  const fromText = TEXT_KINDS.find(([pattern]) => pattern.test(words))?.[1];
  if (fromText) return fromText;
  return fromCategory;
}

/**
 * Why a `busy` turn was refused, as a closed `busy_reason`: another process
 * holds the thread's writer (Codex's "thread … already has an active writer",
 * often a second app-server after a version switch), or a turn of this chat is
 * still running. Null for any other kind. Only the reason leaves, never the text.
 */
export type TurnBusyReason = "writer_lock" | "turn_active";
export function turnBusyReason(kind: TurnFailureKind | null | undefined, text: string | null | undefined): TurnBusyReason | null {
  if (kind !== "busy") return null;
  return /already has an active writer/i.test(text ?? "") ? "writer_lock" : "turn_active";
}
