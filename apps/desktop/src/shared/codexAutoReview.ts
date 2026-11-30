/**
 * Codex's auto-review (codex app-server 0.172).
 *
 * With `approvals_reviewer = "auto_review"` in the person's Codex config,
 * Codex routes an approval (a sandbox escape, a blocked network call, an MCP
 * approval) to a reviewer subagent instead of the person, and reports it as
 * `item/autoApprovalReview/started` and `…/completed` (`[UNSTABLE]` in the
 * schema): a status (`approved`, `denied`, `timedOut`, `aborted`), a risk
 * level, the user authorization it read, and its rationale. Codex's default
 * is `user`, and DAEX keeps it: DAEX never turns the reviewer on.
 *
 * A denied action can still be approved by the person through
 * `thread/approveGuardianDeniedAction { threadId, event }`, where `event` is
 * the core `GuardianAssessmentEvent` (snake_case; `codex-rs/protocol`
 * `approvals.rs`). Codex records the approval as context and starts no turn
 * (`inject_no_new_turn`, as its own TUI does): the running turn reads it, or
 * the next one, and the retry still goes through auto-review. The card's "Approve
 * anyway" answers through `chat.respondToInput` with this module's item id, so
 * it goes to the chat's machine by its pin like any approval.
 *
 * Pure: imported by the brain and the renderer.
 */

export type CodexAutoReviewVerdict = "approved" | "denied" | "timedOut" | "aborted";
export type CodexAutoReviewRisk = "low" | "medium" | "high" | "critical";

const ITEM_PREFIX = "codex-auto-review:";

/** The `respondToInput` item id that approves the denied review `reviewId`. */
export function codexAutoReviewItemId(reviewId: string): string {
  return `${ITEM_PREFIX}${reviewId}`;
}

/** The review id an item id names, or null when it is not an auto-review one. */
export function parseCodexAutoReviewItemId(itemId: string | null | undefined): string | null {
  if (typeof itemId !== "string" || !itemId.startsWith(ITEM_PREFIX)) return null;
  const reviewId = itemId.slice(ITEM_PREFIX.length).trim();
  return reviewId || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Codex sends each auto-review verdict a second time as a `guardianWarning`,
 * "Automatic approval review <verdict> (risk: <level>, authorization: <…>):
 * <rationale>" (codex-rs `guardian-reviewer/src/reporting.rs`, 0.172). The
 * review row already shows it. Other guardian warnings (a failed review, a
 * turn interrupted after too many denials) do not match.
 */
export function isCodexAutoReviewVerdictEcho(message: string): boolean {
  return /^Automatic approval review [a-z]+(?: [a-z]+)? \(risk: /i.test(message.trim());
}

/** One line naming what the reviewer looked at, from the notification's `action`. */
export function codexAutoReviewActionSummary(action: unknown): string | null {
  if (!isRecord(action)) return null;
  switch (action.type) {
    case "command":
      return text(action.command);
    case "execve": {
      const argv = Array.isArray(action.argv) ? action.argv.filter((arg): arg is string => typeof arg === "string") : [];
      return argv.length ? argv.join(" ") : text(action.program);
    }
    case "writeStdin":
      return "input to a running command";
    case "applyPatch": {
      const files = Array.isArray(action.files) ? action.files.filter((file): file is string => typeof file === "string") : [];
      if (!files.length) return "a file edit";
      const names = files.slice(0, 3).map((file) => file.split(/[\\/]/).pop() || file).join(", ");
      return files.length > 3 ? `edit ${names} and ${files.length - 3} more` : `edit ${names}`;
    }
    case "networkAccess": {
      const host = text(action.host) ?? text(action.target);
      return host ? `network access to ${host}${typeof action.port === "number" ? `:${action.port}` : ""}` : "network access";
    }
    case "mcpToolCall": {
      const server = text(action.server);
      const tool = text(action.toolTitle) ?? text(action.toolName);
      return [server, tool].filter(Boolean).join(" › ") || "an MCP tool call";
    }
    case "requestPermissions":
      return text(action.reason) ? `more permissions: ${text(action.reason)}` : "more permissions";
    default:
      return null;
  }
}

const COMMAND_SOURCES: Record<string, string> = { shell: "shell", unifiedExec: "unified_exec" };

/**
 * The reviewed action in the core protocol's shape, for the actions DAEX can
 * carry over exactly; null for the rest (stdin, network and permission
 * requests, whose core fields differ in ways the app-server schema does not
 * show), which then offer no "Approve anyway".
 */
function coreAction(action: Record<string, unknown>): Record<string, unknown> | null {
  const source = typeof action.source === "string" ? COMMAND_SOURCES[action.source] : undefined;
  switch (action.type) {
    case "command":
      return source && text(action.command) && typeof action.cwd === "string"
        ? { type: "command", source, command: action.command, cwd: action.cwd }
        : null;
    case "execve":
      return source && typeof action.program === "string" && Array.isArray(action.argv) && typeof action.cwd === "string"
        ? { type: "execve", source, program: action.program, argv: action.argv, cwd: action.cwd }
        : null;
    case "applyPatch":
      return typeof action.cwd === "string" && Array.isArray(action.files)
        ? { type: "apply_patch", cwd: action.cwd, files: action.files }
        : null;
    case "mcpToolCall":
      return typeof action.server === "string" && typeof action.toolName === "string"
        ? {
          type: "mcp_tool_call",
          server: action.server,
          tool_name: action.toolName,
          connector_id: text(action.connectorId),
          connector_name: text(action.connectorName),
          tool_title: text(action.toolTitle),
        }
        : null;
    default:
      return null;
  }
}

/** What DAEX keeps of a denied review so the person can approve it. */
export type CodexAutoReviewOverride = { threadId: string; event: Record<string, unknown> };

/**
 * A finished review (`item/autoApprovalReview/completed` params) as the
 * transcript row's fields. `override` is set only for a denied review whose
 * action carries over to the core event exactly.
 */
export function codexAutoReviewCompletion(params: Record<string, unknown>): {
  reviewId: string | null;
  verdict: CodexAutoReviewVerdict | null;
  riskLevel: CodexAutoReviewRisk | null;
  rationale: string | null;
  actionSummary: string | null;
  override: CodexAutoReviewOverride | null;
} {
  const review = isRecord(params.review) ? params.review : {};
  const status = review.status;
  const verdict = status === "approved" || status === "denied" || status === "timedOut" || status === "aborted" ? status : null;
  const risk = review.riskLevel;
  const riskLevel = risk === "low" || risk === "medium" || risk === "high" || risk === "critical" ? risk : null;
  const reviewId = text(params.reviewId);
  const rationale = text(review.rationale);
  const action = isRecord(params.action) ? params.action : null;
  const threadId = text(params.threadId);
  const core = action ? coreAction(action) : null;
  const override = verdict === "denied" && reviewId && threadId && core
    ? {
      threadId,
      event: {
        id: reviewId,
        ...(text(params.targetItemId) ? { target_item_id: text(params.targetItemId) } : {}),
        turn_id: text(params.turnId) ?? "",
        started_at_ms: typeof params.startedAtMs === "number" ? params.startedAtMs : 0,
        ...(typeof params.completedAtMs === "number" ? { completed_at_ms: params.completedAtMs } : {}),
        status: "denied",
        ...(riskLevel ? { risk_level: riskLevel } : {}),
        ...(typeof review.userAuthorization === "string" ? { user_authorization: review.userAuthorization } : {}),
        ...(rationale ? { rationale } : {}),
        decision_source: "agent",
        action: core,
      },
    }
    : null;
  return { reviewId, verdict, riskLevel, rationale, actionSummary: codexAutoReviewActionSummary(action), override };
}
