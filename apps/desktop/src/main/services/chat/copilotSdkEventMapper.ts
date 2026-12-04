import type { AgentChatContextUsage, AgentChatEvent, AgentChatSubagentTranscriptMessage } from "../../../shared/types";
import { asRecord as record, finiteNumberOrNull as number, redactSecrets } from "../shared/utils";
import { copilotModelUnavailableMessage, copilotUpdateRequiredMessage } from "./copilotSdkPool";
import { appendLiveShellOutput, completedLiveShellOutput, LIVE_SHELL_OUTPUT_MAX_CHARS, liveShellOutputChunks, type LiveShellOutput } from "./liveShellOutput";

function text(value: unknown): string | null {
  return typeof value === "string" && value.length ? value : null;
}

export type CopilotSdkEventMapperState = {
  /**
   * `command` is set for a shell call, which shows as a command row; `turnId`
   * is its row's turn once the call went to the background. `shellRead` is set
   * for a `read_powershell` / `read_bash` call of a background shell, whose
   * output goes to that shell's command row.
   */
  toolNames: Map<string, { name: string; args: unknown; mcp?: { server: string; tool: string; resourceUri?: string }; command?: string; turnId?: string; shellRead?: string }>;
  /**
   * Shell calls Copilot moved to the background, by Copilot's shell id: the
   * command row (its call id) that a later read of the shell updates.
   */
  backgroundShells: Map<string, { itemId: string }>;
  /**
   * A running shell call's output so far: runtime 1.0.117 sends append-only
   * `tool.shell_output` chunks. A running tool row shows the latest result
   * whole, so it gets the joined text; a command row appends each chunk, and
   * its completion is matched against the joined text (see `liveShellOutput.ts`).
   */
  shellOutput: Map<string, LiveShellOutput>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  reasoningTokens: number;
  contextTokens: number | null;
  contextWindow: number | null;
  servedModel: string | null;
  premiumRequestCost: number;
  streamedMessages: Set<string>;
  compactionTokens: number | null;
  requestedModel: string | null;
  askedAuto: boolean;
  mismatchModels: Set<string>;
  /** The root agent's `session.error` this turn, which makes the turn fail. */
  turnError: string | null;
  /**
   * A rate-limit error Copilot follows with an auto-mode-switch prompt. It is
   * shown only if the user declines the switch (see onAutoModeSwitchRequest).
   */
  heldRateLimitError: Extract<AgentChatEvent, { type: "error" }> | null;
  /** MCP servers whose failure this chat already showed. Kept across turns. */
  failedMcpServers: Set<string>;
  /**
   * Copilot moved the turn to Auto after a rate limit (`rate_limit_auto_switch`
   * or Auto-mode recovery's `auto_mode_recovery`) and the model Auto picks is
   * still to come: the next `session.auto_mode_resolved` names it.
   */
  autoSwitchPending: { cause: string; from: string | null } | null;
  /** The models and passes of the current Copilot Fusion turn, from `assistant.usage` `fusion`. */
  fusionUsage: { models: Set<string>; phases: string[] } | null;
  /**
   * A multi-pass Fusion turn is between its first pass and its commit: the
   * text its passes write is a draft (a review can reject it), and only the
   * committed answer is the reply. Copilot's saved history keeps only that.
   */
  fusionPassOpen: boolean;
  /** The last draft a pass wrote, shown at the end only if nothing was committed. */
  fusionHeldReply: { text: string; itemId?: string } | null;
  fusionReplyShown: boolean;
  /** The finished multi-pass turn's summary, said after the turn with what it cost (`takeCopilotFusionTurnNotice`). */
  fusionTurnSummary: string | null;
  /** The finished Fusion turn's cost in GitHub AI credits (`session.fusion_completed` `totalNanoAiu` / 1e9). */
  fusionTurnCredits: number | null;
  /**
   * What this turn wrote, for its files-changed row (`copilotTurnOwnPaths`):
   * the files Copilot's edit tools changed, and whether any tool ran that can
   * write where DAEX cannot see (a shell, an MCP or other non-read tool).
   */
  turnEditedPaths: Set<string>;
  turnUnseenWrites: boolean;
};
export function createCopilotSdkEventMapperState(): CopilotSdkEventMapperState {
  return {
    toolNames: new Map(),
    backgroundShells: new Map(),
    shellOutput: new Map(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
    contextTokens: null,
    contextWindow: null,
    servedModel: null,
    premiumRequestCost: 0,
    streamedMessages: new Set(),
    compactionTokens: null,
    requestedModel: null,
    askedAuto: false,
    mismatchModels: new Set(),
    turnError: null,
    heldRateLimitError: null,
    failedMcpServers: new Set(),
    autoSwitchPending: null,
    fusionUsage: null,
    fusionPassOpen: false,
    fusionHeldReply: null,
    fusionReplyShown: false,
    fusionTurnSummary: null,
    fusionTurnCredits: null,
    turnEditedPaths: new Set(),
    turnUnseenWrites: false,
  };
}

type CopilotErrorCategory = "auth" | "rate_limit" | "budget" | "network" | "unknown";

/**
 * ADE's error category from Copilot's typed `errorType` ("authentication",
 * "authorization", "policy", "quota", "rate_limit", "context_limit", "query",
 * …), its finer `errorCode` and the HTTP status. Only a rate limit arms the
 * usage-limit resume; an exhausted quota waits for a billing change, not a
 * timer. A 5xx or a timeout is the service's, so it reads as a connection
 * problem the person can retry, not as a fault in the chat.
 */
export function classifyCopilotError(errorType: string | null, errorCode: string | null, statusCode: number | null): CopilotErrorCategory {
  switch (errorType) {
    case "authentication":
    case "authorization":
      return "auth";
    case "rate_limit":
      return "rate_limit";
    case "quota":
      return "budget";
    case "network":
    case "connection":
      return "network";
  }
  if (errorCode && /rate_limit/.test(errorCode)) return "rate_limit";
  if (errorCode && /quota|billing/.test(errorCode)) return "budget";
  if (statusCode === 401) return "auth";
  if (statusCode === 429) return "rate_limit";
  if (statusCode === 408 || (statusCode != null && statusCode >= 500)) return "network";
  return "unknown";
}

/**
 * The diagnostics a `session.error` carries beyond its message: the HTTP
 * status, the provider's error type, parameter and code, and the two request
 * ids GitHub traces a failure by (`x-github-request-id` and
 * `x-copilot-service-request-id`). Without them every failed request reads the
 * same, and nobody can tell a schema rejection from an overload or a policy.
 */
export function copilotErrorDiagnostics(data: Record<string, unknown>): string | null {
  const status = number(data.statusCode);
  const providerType = text(data.providerErrorType);
  const param = text(data.providerErrorParam);
  const code = text(data.errorCode);
  const parts = [
    status != null ? `HTTP ${status}` : null,
    providerType ? `${providerType}${param ? ` (${param})` : ""}` : null,
    code && code !== providerType ? `code ${code}` : null,
    text(data.errorType) && text(data.errorType) !== "query" ? `type ${text(data.errorType)}` : null,
  ].filter(Boolean);
  const ids = [
    text(data.providerCallId) ? `GitHub request ${text(data.providerCallId)}` : null,
    text(data.serviceRequestId) ? `Copilot request ${text(data.serviceRequestId)}` : null,
  ].filter(Boolean);
  const lines = [parts.join(" · "), ids.join(" · ")].filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}

/**
 * The part of a tool's detailed result that is one file's unified diff.
 * Copilot keeps the edit tools' diffs in `result.detailedContent`; an edit
 * that touched several files carries one `diff --git` section per file.
 */
function fileEditDiff(detailed: string | null, filePath: string, editCount: number): string {
  if (!detailed || !/^@@ |^diff --git |^--- /m.test(detailed)) return "";
  if (editCount === 1) return detailed.replace(/^\n+/, "");
  const normalized = filePath.replace(/\\/g, "/");
  // Whole path segments, and the longest header that fits: `/repo/src/a.ts`
  // takes `src/a.ts`'s section, not `a.ts`'s.
  let best: { section: string; length: number } | null = null;
  for (const section of detailed.split(/^(?=diff --git )/m)) {
    const header = section.split("\n", 1)[0] ?? "";
    const target = header.match(/ b\/(.+)$/)?.[1];
    if (!target || (normalized !== target && !normalized.endsWith(`/${target}`))) continue;
    if (!best || target.length > best.length) best = { section, length: target.length };
  }
  return best?.section ?? "";
}

/**
 * One notice per served model that is not the one the chat picked (never for
 * Auto). `cause` is Copilot's reason for a switch it made itself; without one,
 * the likely reason is the plan.
 */
/** `session.model_change` causes where Copilot left the picked model for Auto after a rate limit. */
const COPILOT_AUTO_SWITCH_CAUSES = new Set(["rate_limit_auto_switch", "auto_mode_recovery"]);

/** Copilot's virtual Auto model ids; Fusion reports itself as `auto` too. */
function isCopilotAutoModel(model: string | null): boolean {
  return model === "auto" || model === "fusion";
}

/**
 * The row for a turn Copilot moved to Auto after a rate limit. Auto-mode
 * recovery continues the same turn (nothing resent); the older switch moves the
 * chat's next messages. Shown once per switch, outside the turn fold.
 */
function autoSwitchNotice(state: CopilotSdkEventMapperState, served: string | null, cause: string, from: string | null, turnId: string): AgentChatEvent[] {
  if (served) {
    state.servedModel = served;
    state.mismatchModels.add(served);
  }
  const to = served && !isCopilotAutoModel(served) ? `${served} (Auto)` : "Auto";
  const why = from ? `after ${from} hit a rate limit` : "after a rate limit";
  const message = cause === "auto_mode_recovery"
    ? `Copilot switched to ${to} ${why}; this turn continues there.`
    : `Copilot switched to ${to} ${why}.`;
  return [{ type: "system_notice", noticeKind: "info", status: "model_switched", message, turnId }];
}

/**
 * What a Copilot Fusion turn ran, kept when it completes and said once after
 * the turn (`takeCopilotFusionTurnNotice`) with its cost in AI credits (1
 * credit = US$0.01; `totalNanoAiu` is exact): its passes (a first answer,
 * then review and repair, each billed), or the one model a single pass used.
 * Standard sends no Fusion events, so it says nothing.
 */
function fusionCompleted(state: CopilotSdkEventMapperState, data: Record<string, unknown>): void {
  const usage = state.fusionUsage;
  state.fusionUsage = null;
  const phaseCount = number(data.phaseCount) ?? usage?.phases.length ?? 0;
  const requestCount = number(data.requestCount);
  const nano = number(data.totalNanoAiu);
  state.fusionTurnCredits = nano != null && nano > 0 ? nano / 1e9 : null;
  if (phaseCount <= 1) {
    // One solver (High's "Single"): still say which model and what it cost,
    // since High picks strong models (Opus 5.5 cost 27 credits live).
    const model = text(data.finalSourceModel);
    state.fusionTurnSummary = model ? `Copilot Fusion answered with ${model} in one pass` : null;
    return;
  }
  const models = usage?.models.size ? [...usage.models] : [text(data.finalSourceModel)].filter((model): model is string => Boolean(model));
  const phases = usage?.phases.length ? ` (${[...new Set(usage.phases)].join(", ")})` : "";
  const requests = requestCount != null && requestCount > phaseCount ? `, ${requestCount} model requests` : "";
  const on = models.length ? ` on ${models.join(", ")}` : "";
  state.fusionTurnSummary = `Copilot Fusion ran ${phaseCount} passes${phases}${requests}${on}`;
}

/** A Fusion turn's cost: exact AI credits, else the premium requests the host read for the turn. */
function fusionCostPhrase(credits: number | null, premiumRequests: number): string {
  if (credits != null) {
    const shown = credits >= 9.95 ? String(Math.round(credits)) : credits >= 0.995 ? credits.toFixed(1) : credits >= 0.01 ? credits.toFixed(2) : "under 0.01";
    return `; this message used ${shown} AI credits (US$${(credits / 100).toFixed(2)}).`;
  }
  if (premiumRequests > 0) {
    return `; this message used ${Number.isInteger(premiumRequests) ? premiumRequests : premiumRequests.toFixed(1)} premium requests.`;
  }
  return ". Each pass counts toward your Copilot usage.";
}

/** The finished Fusion turn's notice, once: what it ran and what it cost. */
export function takeCopilotFusionTurnNotice(state: CopilotSdkEventMapperState, turnId: string): AgentChatEvent[] {
  const summary = state.fusionTurnSummary;
  const credits = state.fusionTurnCredits;
  state.fusionTurnSummary = null;
  state.fusionTurnCredits = null;
  if (!summary) return [];
  return [{ type: "system_notice", noticeKind: "info", message: `${summary}${fusionCostPhrase(credits, state.premiumRequestCost)}`, turnId }];
}

/**
 * Whether a raw Copilot event is Fusion pass work the chat does not show: a
 * pass starting or ending, or any assistant event (a draft streaming, a
 * review thinking) while a pass is open.
 */
export function isCopilotFusionPassEvent(state: CopilotSdkEventMapperState, type: unknown): boolean {
  if (typeof type !== "string") return false;
  return type.startsWith("assistant.fusion_phase_") || (state.fusionPassOpen && type.startsWith("assistant."));
}

/** Whether a reply event is a Fusion pass's draft rather than the committed answer. */
function isFusionDraft(state: CopilotSdkEventMapperState, data: Record<string, unknown>): boolean {
  const fusion = record(data.fusion);
  if (fusion && text(fusion.commitId)) return false;
  if (fusion && text(fusion.phaseId)) return true;
  return state.fusionPassOpen;
}

/** What each Fusion pass does, in the person's words (the SDK's `FusionPhaseKind`). */
const FUSION_PASS_WORDS: ReadonlyMap<string, string> = new Map([
  ["primary", "writing a first answer"],
  ["draft", "writing a first answer"],
  ["judge", "reviewing the first answer"],
  ["critic", "reviewing the first answer"],
  ["repair", "fixing the answer after review"],
  ["revision", "fixing the answer after review"],
  ["follow_up", "continuing with the chosen model"],
]);

/** What a Fusion pass is doing, in the person's words. */
function fusionPassActivity(data: Record<string, unknown>): string {
  const model = text(data.model);
  const kind = text(data.phaseKind) ?? "working";
  const words = FUSION_PASS_WORDS.get(kind) ?? `${kind.replace(/_/g, " ")} pass`;
  return `Copilot Fusion: ${words}${model ? ` (${model})` : ""}`;
}

/**
 * A review pass that sent the first answer back, with the reviewer's reason:
 * a Cascade judge's `reject` (a stronger model then solves it) or a Critique
 * critic's `revise` (the first model revises). Runtime 1.0.120, seen live.
 */
function fusionReviewNotice(data: Record<string, unknown>, turnId: string): AgentChatEvent[] {
  const verdict = text(data.verdict);
  if (verdict !== "reject" && verdict !== "revise") return [];
  const content = text(data.content) ?? "";
  let reason: string | null = null;
  try {
    // Cascade's judge says `rationale`; Critique's critic says `feedback`.
    const parsed = record(JSON.parse(content));
    reason = text(parsed?.rationale) ?? text(parsed?.feedback);
  } catch {
    reason = content.trim() || null;
  }
  const model = text(data.model);
  const short = reason ? `: ${reason.length > 400 ? `${reason.slice(0, 399)}…` : reason}` : ".";
  return [{
    type: "system_notice",
    noticeKind: "info",
    message: verdict === "revise"
      ? `Copilot Fusion's review${model ? ` (${model})` : ""} asked for changes${short}`
      : `Copilot Fusion's review${model ? ` (${model})` : ""} sent the first answer back${short}`,
    turnId,
  }];
}

function servedModelNotice(state: CopilotSdkEventMapperState, served: string | null, turnId: string, cause?: string | null): AgentChatEvent[] {
  if (!served) return [];
  if (cause && COPILOT_AUTO_SWITCH_CAUSES.has(cause)) {
    const from = state.requestedModel && !isCopilotAutoModel(state.requestedModel) ? state.requestedModel : null;
    // Auto names its model in the `session.auto_mode_resolved` that follows.
    if (isCopilotAutoModel(served)) {
      state.autoSwitchPending = { cause, from };
      return [];
    }
    return autoSwitchNotice(state, served, cause, from, turnId);
  }
  if (state.autoSwitchPending) {
    const { cause: pendingCause, from } = state.autoSwitchPending;
    state.autoSwitchPending = null;
    return autoSwitchNotice(state, served, pendingCause, from, turnId);
  }
  state.servedModel = served;
  if (state.askedAuto || !state.requestedModel || state.requestedModel === served || state.mismatchModels.has(served)) return [];
  state.mismatchModels.add(served);
  const why = cause === "rate_limit_auto_switch" ? "after a rate limit"
    : cause === "refusal_fallback" ? `because ${state.requestedModel} declined the request`
      : "(your plan may not include it)";
  const message = cause === "rate_limit_auto_switch" || cause === "refusal_fallback"
    ? `Copilot switched to ${served} ${why}`
    : `Copilot used ${served}, not ${state.requestedModel} ${why}`;
  // `model_switched` stays visible outside the turn fold: the composer names a
  // model that did not write this reply.
  return [{ type: "system_notice", noticeKind: "info", status: "model_switched", message, turnId }];
}

/** What to do about a `session.error`, by its `remediation`. */
const COPILOT_REMEDIATIONS: Record<string, string> = {
  sign_in: "Sign in again with `copilot login` or `gh auth login`, then retry.",
  switch_account: "Sign in with a GitHub account that has access to this, then retry.",
  show_account: "Check which GitHub account Copilot is signed in with.",
  review_sandbox_policy: "Review Copilot's sandbox policy for the blocked path or host.",
  allow_sandbox_outbound: "Allow outbound network access in Copilot's sandbox policy.",
  rewind_conversation: "Rewind the chat to before the blocked request, then continue.",
};

/** `session.info` kinds ADE does not show. */
const COPILOT_QUIET_INFO_TYPES = new Set(["cancellation", "timing", "snapshot", "mcp"]);

/** Events a sub-agent sends on the parent stream that only the root agent's state may see. */
const ROOT_ONLY_EVENTS = new Set([
  "assistant.message_delta",
  "assistant.message",
  "assistant.reasoning_delta",
  "assistant.reasoning",
  "session.model_change",
  "session.auto_mode_resolved",
  "session.fusion_completed",
  "session.fusion_resolved",
  "session.fusion_commit_started",
  "assistant.fusion_phase_started",
  "assistant.fusion_phase_completed",
  "auto_mode_recovery.outcome",
  "session.usage_info",
  "session.error",
  "session.info",
  "abort",
]);

/**
 * Copilot's shell tools (`powershell` on Windows, `bash` elsewhere; arguments
 * `{ command, description }` in runtimes 1.0.112 and 1.0.117). They show as
 * command rows, with the command line and exit code, as Codex's and Muse's do.
 */
const COPILOT_SHELL_TOOLS = new Set(["powershell", "bash"]);

/**
 * Copilot tools that are another provider's tool under a different name,
 * shown as that tool so the row names its target: `view` takes `{ path }`.
 */
const COPILOT_TOOL_ALIASES: Record<string, string> = { view: "Read" };

/** The line Copilot ends a shell result with: `<shellId: 0 completed with exit code 3>`. */
const COPILOT_SHELL_TRAILER = /\r?\n?<shellId: [^>\n]*>\s*$/;

/** A shell result without Copilot's trailer, and the exit code the trailer names. */
function splitCopilotShellTrailer(output: string): { output: string; exitCode: number | null } {
  const trailer = output.match(COPILOT_SHELL_TRAILER)?.[0];
  if (!trailer) return { output, exitCode: null };
  const code = trailer.match(/exit code (-?\d+)/)?.[1];
  return { output: output.slice(0, -trailer.length), exitCode: code != null ? Number(code) : null };
}

/** The exit code of a finished shell call: `shellExecution`, then the result's `shell_exit` part. */
function copilotShellExitCode(data: Record<string, unknown>, result: Record<string, unknown> | null): number | null {
  const direct = number(record(data.shellExecution)?.exitCode);
  if (direct != null) return direct;
  const contents = Array.isArray(result?.contents) ? result.contents : [];
  for (const part of contents) {
    const entry = record(part);
    if (entry?.type === "shell_exit" && number(entry.exitCode) != null) return number(entry.exitCode);
  }
  return null;
}

function copilotShellCwd(result: Record<string, unknown> | null): string {
  const contents = Array.isArray(result?.contents) ? result.contents : [];
  for (const part of contents) {
    const cwd = text(record(part)?.cwd);
    if (cwd) return cwd;
  }
  return "";
}

/**
 * Copilot's tools that read a shell it moved to the background, by the
 * `shellId` its shell result named: `read_powershell` on Windows, `read_bash`
 * on macOS and Linux (arguments `{ shellId, delay }`, runtime 1.0.117).
 */
const COPILOT_SHELL_READ_TOOLS = new Set(["read_powershell", "read_bash"]);

/**
 * The line a shell result ends with when the command goes on in the
 * background (runtime 1.0.117's own patterns): `<command started in
 * background with shellId: 3. …>` (async), `<command with shellId: 3 is still
 * running after 30 seconds …>` (a sync call past its wait) and `<command with
 * shellId: 3 moved to background by the user.>`.
 */
const COPILOT_BACKGROUND_TRAILER = /\r?\n?<command (?:started in (?:detached )?background with|with) shellId: ([^\s<>]+?)(?:[.\s][^<>\n]*)?>\s*$/;

/** Background shells remembered at once; a chat rarely has more than a few. */
const COPILOT_BACKGROUND_SHELLS_MAX = 32;

/** The shell id a result says went on in the background, and the output before that line. */
function copilotBackgroundShell(output: string, result: Record<string, unknown> | null): { shellId: string; output: string } | null {
  const trailer = COPILOT_BACKGROUND_TRAILER.exec(output);
  if (!trailer) return null;
  const structured = record(result?.structuredContent)?.shellId;
  const shellId = typeof structured === "string" && structured ? structured : trailer[1]!;
  return { shellId, output: output.slice(0, trailer.index) };
}

/**
 * The output event for a background command's row, from its moved-to-background
 * result or a read of its shell, with the row's kept text brought up to date.
 * A read can return the whole output so far or only what is new, and its line
 * ends can differ from the live chunks' (LF for CRLF). A command row replaces
 * its text with an output that starts with it and appends any other
 * (`mergeWorkLogOutput`), so the event is the row's text plus what is new.
 */
function copilotBackgroundReadOutput(state: CopilotSdkEventMapperState, itemId: string, output: string): string {
  const live = state.shellOutput.get(itemId);
  const keep = (joined: string): void => {
    state.shellOutput.set(itemId, {
      text: joined.slice(-LIVE_SHELL_OUTPUT_MAX_CHARS),
      length: joined.length,
      overflowed: (live?.overflowed ?? false) || joined.length > LIVE_SHELL_OUTPUT_MAX_CHARS,
    });
  };
  if (!output) return "";
  if (!live?.text) {
    keep(output);
    return output;
  }
  // Too long to know what the row starts with: it keeps what it has.
  if (live.overflowed) return "";
  const lf = (value: string) => value.replace(/\r\n/g, "\n");
  const shown = lf(live.text);
  const next = lf(output);
  // The whole output so far: only its tail past the row's text is new.
  if (next.startsWith(shown)) {
    const joined = `${live.text}${next.slice(shown.length)}`;
    keep(joined);
    return joined;
  }
  // Already shown: the start of what streamed (a result cut at the wait), or
  // its end (a read that repeats the last chunks).
  if (shown.startsWith(next) || shown.endsWith(next)) return live.text;
  // Only the new output: it is appended.
  keep(`${live.text}${output}`);
  return output;
}

/** Forgets a background shell and its row's kept state. */
function forgetBackgroundShell(state: CopilotSdkEventMapperState, shellId: string): void {
  const shell = state.backgroundShells.get(shellId);
  state.backgroundShells.delete(shellId);
  if (!shell) return;
  state.toolNames.delete(shell.itemId);
  state.shellOutput.delete(shell.itemId);
}

/**
 * A read of a background shell, as an update of that shell's command row:
 * its new output, then its exit code once the result ends with Copilot's
 * `<shellId: 3 completed with exit code 0>` line. The read itself shows no
 * row of its own. A read that failed changes nothing.
 */
function copilotShellReadEvents(
  state: CopilotSdkEventMapperState,
  shellId: string,
  data: Record<string, unknown>,
  result: Record<string, unknown> | null,
  failed: boolean,
  turnId: string,
): AgentChatEvent[] {
  const shell = state.backgroundShells.get(shellId);
  const start = shell ? state.toolNames.get(shell.itemId) : undefined;
  if (!shell || start?.command === undefined || failed) return [];
  const raw = text(result?.content) ?? text(result?.detailedContent) ?? "";
  const stillRunning = copilotBackgroundShell(raw, result);
  const finished = stillRunning ? null : splitCopilotShellTrailer(raw);
  const exitCode = finished ? copilotShellExitCode(data, result) ?? finished.exitCode : null;
  const done = finished !== null && (exitCode != null || COPILOT_SHELL_TRAILER.test(raw));
  const output = copilotBackgroundReadOutput(state, shell.itemId, stillRunning?.output ?? finished?.output ?? raw);
  const row: AgentChatEvent = {
    type: "command", command: start.command, cwd: copilotShellCwd(result), output, itemId: shell.itemId, turnId: start.turnId ?? turnId,
    ...(done ? { exitCode, status: exitCode != null && exitCode !== 0 ? "failed" as const : "completed" as const } : { status: "running" as const }),
  };
  if (done) forgetBackgroundShell(state, shellId);
  return [row];
}

/**
 * Copilot's edit tools: a completed one lists every file it changed
 * (`fileEdits`, seen live for `apply_patch` on runtime 1.0.120).
 */
const COPILOT_EDIT_TOOLS = new Set(["apply_patch", "create", "edit", "str_replace", "str_replace_editor", "insert", "write"]);
/** Copilot tools that only read (or talk), so they change no file. */
const COPILOT_READ_TOOLS = new Set([
  "Read", "view", "glob", "rg", "grep", "web_fetch", "web_search", "report_intent", "task_complete",
  "think", "ask_user", "read_agent", "list_agents", "read_bash", "read_powershell", "list_bash", "list_powershell",
  "skill", "fetch_copilot_cli_documentation", "update_todo", "sql",
]);

/**
 * The paths a files-changed row may list for this Copilot turn: the files its
 * edit tools changed, or null when a shell or another tool that can write ran
 * (any lane change may then be its), and the whole lane diff stands.
 */
export function copilotTurnOwnPaths(state: CopilotSdkEventMapperState): ReadonlySet<string> | null {
  return state.turnUnseenWrites ? null : state.turnEditedPaths;
}

/** Notes what a mapped event says about this turn's writes. */
function noteCopilotTurnWrites(state: CopilotSdkEventMapperState, events: AgentChatEvent[]): AgentChatEvent[] {
  const listedFiles = events.some((event) => event.type === "file_change");
  for (const event of events) {
    if (event.type === "file_change") state.turnEditedPaths.add(event.path);
    else if (event.type === "command") state.turnUnseenWrites = true;
    else if (event.type === "tool_call" && (event.mcp || !(COPILOT_EDIT_TOOLS.has(event.tool) || COPILOT_READ_TOOLS.has(event.tool)))) {
      state.turnUnseenWrites = true;
    } else if (event.type === "tool_result" && event.status === "completed" && COPILOT_EDIT_TOOLS.has(event.tool) && !listedFiles) {
      // `fileEdits` is experimental: an edit that names no file leaves only the whole lane diff to go by.
      state.turnUnseenWrites = true;
    }
  }
  return events;
}

export function mapCopilotSdkEvent(event: unknown, args: { turnId: string; state: CopilotSdkEventMapperState }): AgentChatEvent[] {
  return noteCopilotTurnWrites(args.state, mapCopilotSdkEventRows(event, args));
}

function mapCopilotSdkEventRows(event: unknown, args: { turnId: string; state: CopilotSdkEventMapperState }): AgentChatEvent[] {
  const root = record(event);
  const data = record(root?.data) ?? {};
  if (!root) return [];
  const type = text(root.type);
  const turnId = args.turnId;
  const state = args.state;
  // Sub-agent events share the parent stream and carry an envelope `agentId`;
  // root events omit it. A sub-agent's text, model and context are not the
  // reply's: its own card shows its start and result, and its tool calls
  // still render, but nothing else of it reaches the main turn.
  const subagentId = text(root.agentId);
  if (subagentId && type && ROOT_ONLY_EVENTS.has(type)) return [];
  switch (type) {
    case "assistant.message_delta": {
      // A Fusion pass's draft streams nowhere; the committed answer is the reply.
      if (isFusionDraft(state, data)) return [];
      const chunk = text(data.deltaContent);
      const id = text(data.messageId);
      if (id) state.streamedMessages.add(id);
      return chunk ? [{ type: "text", text: chunk, turnId, itemId: id ?? undefined }] : [];
    }
    case "assistant.message": {
      const content = text(data.content);
      const id = text(data.messageId);
      if (isFusionDraft(state, data)) {
        if (content) state.fusionHeldReply = { text: content, itemId: id ?? undefined };
        return [];
      }
      if (content && (record(data.fusion) || state.fusionUsage)) state.fusionReplyShown = true;
      // Each reply names the model that wrote it. Auto's own resolution event
      // can arrive while the session reopens, before any turn is listening.
      const notice = servedModelNotice(state, text(data.model), turnId);
      if (id && state.streamedMessages.has(id)) return notice;
      return content ? [...notice, { type: "text", text: content, turnId, itemId: id ?? undefined }] : notice;
    }
    case "assistant.reasoning_delta": {
      const chunk = text(data.deltaContent);
      const id = text(data.reasoningId);
      if (id) state.streamedMessages.add(`reasoning:${id}`);
      return chunk ? [{ type: "reasoning", text: chunk, turnId, itemId: id ?? undefined }] : [];
    }
    case "assistant.reasoning": {
      const content = text(data.content) ?? text(data.reasoning);
      const id = text(data.reasoningId);
      if (id && state.streamedMessages.has(`reasoning:${id}`)) return [];
      return content ? [{ type: "reasoning", text: content, turnId, itemId: id ?? undefined }] : [];
    }
    case "tool.execution_start": {
      const id = text(data.toolCallId);
      const name = text(data.toolName) ?? "tool";
      const server = text(data.mcpServerName);
      const tool = text(data.mcpToolName);
      if (!id) return [];
      if (!server && COPILOT_SHELL_TOOLS.has(name)) {
        const command = text(record(data.arguments)?.command) ?? "";
        state.toolNames.set(id, { name, args: data.arguments ?? {}, command });
        return [{ type: "command", command, cwd: "", output: "", itemId: id, turnId, status: "running" }];
      }
      if (!server && COPILOT_SHELL_READ_TOOLS.has(name)) {
        // A read of a shell this chat moved to the background is plumbing: its
        // output goes to that command's row, and it shows no row of its own.
        const rawShellId = record(data.arguments)?.shellId;
        const shellId = typeof rawShellId === "number" ? String(rawShellId) : text(rawShellId);
        if (shellId && state.backgroundShells.has(shellId)) {
          state.toolNames.set(id, { name, args: data.arguments ?? {}, shellRead: shellId });
          return [];
        }
      }
      const shown = server && tool ? `${server}:${tool}` : COPILOT_TOOL_ALIASES[name] ?? name;
      // An MCP App tool names its page here (`toolDescription._meta.ui.resourceUri`,
      // present when the session's `mcp.enableApps` opt-in was accepted).
      const resourceUri = text(record(record(record(data.toolDescription)?._meta)?.ui)?.resourceUri);
      const mcp = server && tool ? { server, tool, ...(resourceUri ? { resourceUri } : {}) } : null;
      state.toolNames.set(id, { name: shown, args: data.arguments ?? {}, ...(mcp ? { mcp } : {}) });
      return [{ type: "tool_call", tool: shown, args: data.arguments ?? {}, itemId: id, turnId, ...(mcp ? { mcp } : {}) }];
    }
    case "tool.execution_complete": {
      const id = text(data.toolCallId);
      if (!id) return [];
      const start = state.toolNames.get(id);
      const live = state.shellOutput.get(id);
      state.toolNames.delete(id);
      state.shellOutput.delete(id);
      const failed = data.success === false || text(data.status) === "failed";
      const result = record(data.result);
      const error = record(data.error);
      if (start?.shellRead !== undefined) return copilotShellReadEvents(state, start.shellRead, data, result, failed, turnId);
      if (start?.command !== undefined) {
        const resultText = text(result?.content) ?? text(result?.detailedContent) ?? text(error?.message) ?? "";
        const background = failed || copilotShellExitCode(data, result) != null ? null : copilotBackgroundShell(resultText, result);
        if (background) {
          // Copilot moved the command to the background (a sync call past its
          // wait, or an async one): it is still running. The row stays open,
          // and its later chunks and the reads of its shell update it, so the
          // command reads as one row instead of the command, a nameless
          // `shell` row and a `read_powershell` row.
          state.toolNames.set(id, { ...start, turnId: start.turnId ?? turnId });
          if (live) state.shellOutput.set(id, live);
          state.backgroundShells.delete(background.shellId);
          state.backgroundShells.set(background.shellId, { itemId: id });
          while (state.backgroundShells.size > COPILOT_BACKGROUND_SHELLS_MAX) {
            forgetBackgroundShell(state, state.backgroundShells.keys().next().value!);
          }
          const output = copilotBackgroundReadOutput(state, id, background.output);
          return [{ type: "command", command: start.command, cwd: copilotShellCwd(result), output, itemId: id, turnId: start.turnId ?? turnId, status: "running" }];
        }
        const shell = splitCopilotShellTrailer(resultText);
        const exitCode = copilotShellExitCode(data, result) ?? shell.exitCode;
        return [{
          type: "command", command: start.command, cwd: copilotShellCwd(result), output: completedLiveShellOutput(shell.output, live), itemId: id, turnId,
          exitCode, status: failed || (exitCode != null && exitCode !== 0) ? "failed" : "completed",
        }];
      }
      // `view`'s detailed content is a diff header around the file; its content is the file.
      const resultText = (start?.name === "Read" ? text(result?.content) : null)
        ?? text(result?.detailedContent) ?? text(result?.content) ?? text(error?.message) ?? text(data.textOutput) ?? "";
      const out: AgentChatEvent[] = [{ type: "tool_result", tool: start?.name ?? text(data.toolName) ?? "tool", result: resultText, itemId: id, turnId, status: failed ? "failed" : "completed", ...(start?.mcp ? { mcp: start.mcp } : {}) }];
      const edits = Array.isArray(data.fileEdits) ? data.fileEdits : [];
      for (const raw of edits) {
        const edit = record(raw); const filePath = text(edit?.path); if (!filePath) continue;
        const diff = fileEditDiff(text(result?.detailedContent), filePath, edits.length);
        out.push({ type: "file_change", path: filePath, kind: edit?.kind === "create" ? "create" : edit?.kind === "delete" ? "delete" : "modify", diff, itemId: id, turnId, status: "completed" });
      }
      return out;
    }
    case "assistant.usage": {
      const usage = record(data) ?? {};
      state.inputTokens += number(usage.inputTokens) ?? 0;
      state.outputTokens += number(usage.outputTokens) ?? 0;
      state.cacheReadTokens += number(usage.cacheReadTokens) ?? 0;
      state.cacheCreationTokens += number(usage.cacheWriteTokens) ?? 0;
      state.reasoningTokens += number(usage.reasoningTokens) ?? 0;
      // Sub-agent calls cost tokens too, but their prompt is not the chat's
      // context and their model did not write the reply. Premium requests
      // come from the account metrics read around the turn.
      if (!subagentId) {
        state.contextTokens = number(usage.inputTokens) ?? state.contextTokens;
        state.servedModel = text(usage.model) ?? state.servedModel;
      }
      // A Copilot Fusion pass (`fusion` names its phase): which models ran which passes.
      const fusion = record(usage.fusion);
      if (fusion && !subagentId) {
        const fusionUsage = state.fusionUsage ?? { models: new Set<string>(), phases: [] };
        const model = text(usage.model);
        if (model) fusionUsage.models.add(model);
        const phase = text(fusion.phaseKind);
        if (phase) fusionUsage.phases.push(phase.replace(/_/g, " "));
        state.fusionUsage = fusionUsage;
      }
      return [];
    }
    case "session.fusion_resolved": {
      // Multi-pass only: say the plan once (`hint`: "Using Cascade: a solver
      // will work on your request, followed by a review pass and fixes if needed.").
      const hint = text(data.hint);
      return text(data.pattern) !== "single" && hint
        ? [{ type: "system_notice", noticeKind: "info", message: `Copilot Fusion: ${hint}`, turnId }]
        : [];
    }
    case "assistant.fusion_phase_started": {
      state.fusionPassOpen = true;
      return [{ type: "activity", activity: "working", detail: fusionPassActivity(data), showDetail: true, turnId }];
    }
    case "assistant.fusion_phase_completed":
      return fusionReviewNotice(data, turnId);
    case "session.fusion_commit_started": {
      state.fusionPassOpen = false;
      return [];
    }
    case "session.fusion_completed": {
      state.fusionPassOpen = false;
      const held = state.fusionHeldReply;
      state.fusionHeldReply = null;
      const shown = state.fusionReplyShown;
      state.fusionReplyShown = false;
      fusionCompleted(state, data);
      // Nothing was committed as the reply (a degraded turn): the last draft is all there is.
      return held && !shown ? [{ type: "text", text: held.text, turnId, itemId: held.itemId }] : [];
    }
    case "auto_mode_recovery.outcome": {
      // Recovery ended without Auto naming a model: still say the turn moved.
      const pending = state.autoSwitchPending;
      if (!pending) return [];
      state.autoSwitchPending = null;
      return data.autoModeRecoveryAdmitted === true ? autoSwitchNotice(state, null, pending.cause, pending.from, turnId) : [];
    }
    case "session.usage_info": {
      const current = number(data.currentTokens);
      const limit = number(data.tokenLimit);
      if (current == null || limit == null || limit <= 0) return [];
      state.contextTokens = current;
      state.contextWindow = limit;
      const percent = (tokens: number) => Math.min(100, Math.max(0, tokens / limit * 100));
      const categories = ([["System", data.systemTokens], ["Tools", data.toolDefinitionsTokens], ["Conversation", data.conversationTokens]] as const)
        .flatMap(([name, value]) => {
          const tokens = number(value);
          return tokens != null && tokens > 0 ? [{ name, tokens, percentage: percent(tokens) }] : [];
        });
      const usage: AgentChatContextUsage = { categories, totalTokens: current, maxTokens: limit, percentage: percent(current), ...(state.servedModel ? { model: state.servedModel } : {}) };
      return [{ type: "context_usage", usage, origin: "live", state: "measured", turnId }];
    }
    case "session.compaction_start":
      state.compactionTokens = number(data.currentTokens);
      return [{ type: "context_compact", trigger: data.trigger === "manual" ? "manual" : "auto", preTokens: state.compactionTokens ?? undefined, provider: "copilot", state: "started", turnId }];
    case "session.compaction_complete": {
      const preTokens = number(data.preCompactionTokens) ?? state.compactionTokens;
      const removed = number(data.tokensRemoved);
      const postTokens = number(data.postCompactionTokens) ?? (preTokens != null && removed != null ? Math.max(0, preTokens - removed) : null);
      state.compactionTokens = null;
      const failed = data.success === false;
      const compact: AgentChatEvent = { type: "context_compact", trigger: data.trigger === "manual" ? "manual" : "auto", preTokens: preTokens ?? undefined, postTokens: postTokens ?? undefined, provider: "copilot", state: failed ? "failed" : "completed", failReason: failed ? "provider_error" : undefined, turnId };
      const reason = failed ? text(data.error) : null;
      return reason ? [compact, { type: "system_notice", noticeKind: "warning", severity: "warning", message: `Copilot could not compact the conversation: ${reason}`, turnId }] : [compact];
    }
    case "session.mcp_server_status_changed": {
      // A server that fails to start shows once per chat, as the CLI's /env
      // does; otherwise its tools are just missing and nothing says why.
      const name = text(data.serverName);
      if (!name || text(data.status) !== "failed" || state.failedMcpServers.has(name)) return [];
      state.failedMcpServers.add(name);
      // An MCP error can carry the server's URL with a token in it.
      const reason = redactSecrets(text(data.error) ?? "").split("\n", 1)[0]?.slice(0, 240);
      return [{ type: "system_notice", noticeKind: "warning", severity: "warning", message: `Copilot could not start the MCP server ${name}${reason ? `: ${reason}` : "."}`, turnId }];
    }
    case "session.info": {
      // Copilot's own status lines (a retry, a model or sign-in note). A
      // cancellation is already the turn's interrupted state, MCP failures
      // come from their status event, and timing and snapshot lines are noise.
      const message = text(data.message);
      if (!message || COPILOT_QUIET_INFO_TYPES.has(text(data.infoType) ?? "")) return [];
      const tip = text(data.tip);
      return [{ type: "system_notice", noticeKind: "info", message: tip ? `${message} ${tip}` : message, turnId }];
    }
    case "session.warning": {
      const message = text(data.message) ?? text(data.reason) ?? "Copilot reported a warning.";
      return [{ type: "system_notice", noticeKind: "warning", severity: "warning", message, turnId }];
    }
    case "session.error": {
      // An organisation policy that needs a newer Copilot gets precise words.
      const message = copilotUpdateRequiredMessage(data) ?? copilotModelUnavailableMessage(text(data.message)) ?? text(data.message) ?? "Copilot reported a runtime error.";
      const remediation = COPILOT_REMEDIATIONS[text(data.remediation) ?? ""] ?? null;
      const detail = [remediation, text(data.url), copilotErrorDiagnostics(data)].filter(Boolean).join("\n");
      const error: Extract<AgentChatEvent, { type: "error" }> = {
        type: "error", message, ...(detail ? { detail } : {}),
        errorInfo: {
          category: classifyCopilotError(text(data.errorType), text(data.errorCode), number(data.statusCode)),
          provider: "copilot",
          model: state.servedModel ?? undefined,
        },
        turnId,
      };
      // Copilot follows an eligible rate limit with an offer to continue on
      // Auto; the error waits for that answer instead of arming a resume, and
      // fails the turn only if the user declines.
      if (data.eligibleForAutoSwitch === true) {
        state.heldRateLimitError = error;
        return [];
      }
      state.turnError = message;
      return [error];
    }
    // `model.call_failure` is per-attempt telemetry: it fires for retries that
    // recover and for sub-agent calls. A failure that ends the turn arrives as
    // `session.error`.
    case "session.model_change":
    case "session.auto_mode_resolved": {
      return servedModelNotice(state, type === "session.model_change" ? text(data.newModel) : text(data.chosenModel), turnId, type === "session.model_change" ? text(data.cause) : null);
    }
    case "ade.todos": {
      const rows = record(data)?.rows;
      if (!Array.isArray(rows)) return [];
      return [{ type: "todo_update", items: rows.flatMap((raw, index) => {
        const item = record(raw); const description = text(item?.title) ?? text(item?.description) ?? text(item?.content) ?? text(item?.text);
        if (!description) return [];
        const status = text(item?.status);
        return [{ id: text(item?.id) ?? String(index), description, status: status === "inProgress" || status === "in_progress" ? "in_progress" as const : status === "completed" || status === "done" ? "completed" as const : "pending" as const }];
      }), turnId }];
    }
    case "tool.execution_progress": {
      const id = text(data.toolCallId); const start = id ? state.toolNames.get(id) : undefined;
      const progress = text(data.progressMessage);
      // A command row shows its output, not progress lines.
      if (start?.command !== undefined) return [];
      return id && progress ? [{ type: "tool_result", tool: start?.name ?? "tool", result: progress, itemId: id, turnId, status: "running", ...(start?.mcp ? { mcp: start.mcp } : {}) }] : [];
    }
    case "tool.shell_output": {
      const callId = text(data.toolCallId);
      const call = callId ? state.toolNames.get(callId) : undefined;
      // Output a read of a background shell streams belongs to that shell's row.
      const readOf = call?.shellRead !== undefined ? state.backgroundShells.get(call.shellRead) : undefined;
      const id = readOf?.itemId ?? callId;
      const start = readOf ? state.toolNames.get(readOf.itemId) : call;
      const chunkTurnId = start?.turnId ?? turnId;
      const chunk = typeof data.text === "string" ? data.text : "";
      if (!id || !chunk) return [];
      // The trailer is the result's, but a chunk must never show it either.
      const delta = splitCopilotShellTrailer(chunk).output;
      const previous = state.shellOutput.get(id);
      const live = appendLiveShellOutput(previous, delta);
      state.shellOutput.set(id, live);
      const command = start?.command;
      if (command !== undefined) {
        // A command row appends what each running event carries (as Codex's deltas).
        return liveShellOutputChunks(delta, previous)
          .map((output): AgentChatEvent => ({ type: "command", command, cwd: "", output, itemId: id, turnId: chunkTurnId, status: "running" }));
      }
      return [{ type: "tool_result", tool: start?.name ?? "shell", result: live.text, itemId: id, turnId, status: "running", ...(start?.mcp ? { mcp: start.mcp } : {}) }];
    }
    case "subagent.started": {
      const id = text(root.agentId) ?? text(data.agentId) ?? text(data.toolCallId);
      if (!id) return [];
      return [{ type: "subagent_started", taskId: id, agentId: id, description: text(data.agentDescription) ?? text(data.agentDisplayName) ?? text(data.agentName) ?? "Copilot subagent", ...(text(data.agentType) ? { agentType: text(data.agentType)! } : {}), ...(text(data.agentDisplayName) ? { label: text(data.agentDisplayName)! } : {}), taskType: "subagent", ...(text(data.toolCallId) ? { parentToolUseId: text(data.toolCallId)! } : {}), turnId }];
    }
    case "subagent.completed":
    case "subagent.failed": {
      const id = text(root.agentId) ?? text(data.agentId) ?? text(data.toolCallId);
      if (!id) return [];
      const failed = type === "subagent.failed";
      return [{ type: "subagent_result", taskId: id, agentId: id, taskType: "subagent", status: failed ? "failed" : data.cancelled === true ? "stopped" : "completed", summary: text(data.error) ?? text(data.agentDisplayName) ?? "Copilot subagent finished.", turnId }];
    }
    case "abort":
      return [{ type: "system_notice", noticeKind: "info", severity: "info", message: "Copilot turn was interrupted.", turnId }];
    default:
      return [];
  }
}

const GOAL_BLOCKER_REASONS: Record<string, string> = {
  permission_required: "it needed a permission it was not given",
  repeated_attempt: "it kept asking for a permission that was denied",
  attempts_exhausted: "it ran out of ways to go on without a denied permission",
  permission_denied: "a permission it asked for was denied",
  responder_unavailable: "no one was there to answer its permission request",
  permission_recovery_run_limit: "too many of its requests were denied",
};

const BLOCKED_PERMISSION_KINDS: Record<string, string> = {
  shell: "shell commands",
  write: "file edits",
  read: "file reads",
  url: "web access",
  mcp: "MCP tools",
  memory: "memory",
};

/**
 * Why a Copilot goal stopped, in plain words, from `session.task_complete`'s
 * `blocker` and `blockedActions` (runtime 1.0.112): the reason and the kinds
 * of action that stayed blocked. Null when the event says nothing about it.
 */
export function copilotGoalBlockedDetail(data: unknown): string | null {
  const event = record(data);
  if (!event) return null;
  const blocker = record(event.blocker);
  const reason = GOAL_BLOCKER_REASONS[text(blocker?.reason) ?? ""] ?? null;
  const kinds = [...new Set((Array.isArray(event.blockedActions) ? event.blockedActions : [])
    .map((action) => text(record(action)?.permissionKind))
    .filter((kind): kind is string => Boolean(kind))
    .map((kind) => BLOCKED_PERMISSION_KINDS[kind] ?? kind))];
  const runtimeReason = text(event.reason);
  const parts = [
    reason ? `Copilot stopped because ${reason}.` : runtimeReason ? `Copilot stopped: ${runtimeReason}.` : null,
    kinds.length ? `Blocked: ${kinds.join(", ")}.` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" ") : null;
}

/**
 * One Copilot subagent's transcript, from its own events in the session
 * history (`getEvents()` filtered by the envelope `agentId`, oldest first).
 * The live mapper keeps a subagent's text out of the parent's reply; here the
 * events are mapped as a turn of their own, so its replies, reasoning, tool
 * calls and commands all show. Streaming deltas are not in the history.
 */
export function mapCopilotSubagentEventsToTranscript(
  sessionId: string,
  events: readonly unknown[],
): AgentChatSubagentTranscriptMessage[] {
  const state = createCopilotSdkEventMapperState();
  const rows: AgentChatSubagentTranscriptMessage[] = [];
  events.forEach((raw, eventIndex) => {
    const root = record(raw);
    if (!root) return;
    const id = text(root.id) ?? `copilot-subagent-event-${eventIndex}`;
    const timestamp = text(root.occurredAt) ?? text(root.timestamp);
    const type = text(root.type);
    if (type === "user.message") {
      const content = text(record(root.data)?.content);
      if (content) {
        rows.push({
          type: "user", uuid: id, sessionId, parentToolUseId: null,
          message: { type: "user_message", text: content, messageId: id },
          text: content,
          ...(timestamp ? { timestamp } : {}),
        });
      }
      return;
    }
    // Mapped as a root event: the live mapper drops a subagent's own text.
    mapCopilotSdkEvent({ ...root, agentId: undefined }, { turnId: `copilot-subagent:${sessionId}`, state }).forEach((event, index) => {
      const eventText = event.type === "text" || event.type === "reasoning" ? event.text : undefined;
      rows.push({
        type: event.type === "system_notice" ? "system" : "assistant",
        uuid: `${id}:${index}`,
        sessionId,
        parentToolUseId: null,
        message: event,
        ...(eventText ? { text: eventText } : {}),
        ...(timestamp ? { timestamp } : {}),
      });
    });
  });
  return rows;
}

export function copilotSdkDoneUsage(state: CopilotSdkEventMapperState): NonNullable<Extract<AgentChatEvent, { type: "done" }>['usage']> {
  return {
    inputTokens: state.inputTokens || undefined,
    outputTokens: state.outputTokens || undefined,
    cacheReadTokens: state.cacheReadTokens || undefined,
    cacheCreationTokens: state.cacheCreationTokens || undefined,
    reasoningTokens: state.reasoningTokens || undefined,
    contextTokens: state.contextTokens ?? undefined,
    contextWindow: state.contextWindow ?? undefined,
    ...(state.premiumRequestCost > 0 ? { planUsage: [{ unit: "premium_request", amount: state.premiumRequestCost }] } : {}),
  };
}

