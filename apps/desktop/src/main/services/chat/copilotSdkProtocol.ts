import type {
  AutoModeSwitchResponse,
  ElicitationResult,
  ExitPlanModeRequest,
  ExitPlanModeResult,
  PermissionRequest,
  PermissionRequestResult,
  SessionMcpOptions,
  ShellAuthenticationResponse,
} from "@microsoft/copilot-sdk";
import type { AgentChatCopilotAutoTier, AgentChatCopilotContextTier } from "../../../shared/types/chat";

export type CopilotSdkWorkerInit = {
  cliPath: string;
  baseDirectory: string;
  baseEnv: NodeJS.ProcessEnv;
};

export type CopilotSdkAttachment =
  | { type: "file"; path: string; displayName?: string }
  | { type: "blob"; data: string; mimeType: string; displayName?: string };

export type CopilotSdkSessionConfig = {
  chatId: string;
  sessionId?: string;
  cwd: string;
  model?: string;
  /** ADE's effort string; the worker passes on only the values Copilot accepts. */
  reasoningEffort?: string | null;
  contextTier?: AgentChatCopilotContextTier;
  autoTier?: AgentChatCopilotAutoTier | null;
  systemMessage?: string;
  skillDirectories?: string[];
  mcpServers?: SessionMcpOptions["servers"];
  disabledMcpServers?: string[];
  /**
   * Strict MCP: the worker also turns off every server Copilot would load on
   * its own (user config, the workspace, plugins), keeping only `mcpServers`
   * and Copilot's built-in ones. It fails the open when it cannot list them.
   */
  strictMcp?: boolean;
  /** This machine's Copilot image-generation choice (provider machine settings); on when absent. */
  imageGeneration?: boolean;
  permissionMode?: string;
  /** Context use (0–1) at which Copilot starts compacting in the background; its default otherwise. */
  backgroundCompactionThreshold?: number;
  utility?: boolean;
};

/** The mode a sent message runs in; a plan prompt from `/plan` runs in `plan`. */
export type CopilotSdkAgentMode = "interactive" | "plan" | "autopilot";

/**
 * One of Copilot's slash commands, as `session.rpc.commands.list()` reports it
 * (the SDK does not export its `SlashCommandInfo`). Names carry no slash.
 */
export type CopilotSlashCommandInfo = {
  name: string;
  aliases?: string[];
  description: string;
  kind: string;
  allowDuringAgentExecution: boolean;
  input?: { hint?: string; required?: boolean } | null;
};

/** What `session.rpc.commands.invoke()` answers, by `kind` (the SDK's `SlashCommandInvocationResult`). */
export type CopilotSlashCommandResult =
  | { kind: "text"; text: string; markdown?: boolean }
  | { kind: "agent-prompt"; prompt: string; displayPrompt: string; mode?: string; notice?: string }
  | { kind: "completed"; message?: string; mode?: string }
  | { kind: "select-subcommand"; command: string; title: string; options: Array<{ name: string; description: string }> }
  | { kind: "add-timeline-entry"; entry: { type: string; text: string; url?: string }; prefillInput?: string }
  | { kind: "show-dialog"; dialog?: unknown }
  | { kind: "set-model"; model: string; warning?: string }
  | { kind: "set-plan-model"; planModel?: string; message: string };

/**
 * Stop or message one Copilot background task (`session.rpc.tasks.cancel` /
 * `tasks.sendMessage`, SDK 2.0.4). `taskId` is the id DAEX's subagent row
 * carries: the task's own id, or the tool call id that started it.
 */
export type CopilotSdkTaskControl =
  | { chatId: string; action: "cancel"; taskId: string }
  | { chatId: string; action: "message"; taskId: string; message: string };

/** `done: false` carries Copilot's reason, or DAEX's when no task matched. */
export type CopilotSdkTaskControlResult = { done: boolean; reason?: string };

/**
 * MCP Apps (SEP-1865) on a live session: `session.rpc.mcp.apps` (SDK 2.0.4,
 * experimental). An app reaches only its own server, so the worker passes
 * that server as `originServerName` too. `listTools` with no server lists
 * every connected server's tools.
 */
export type CopilotSdkMcpAppsRequest =
  | { chatId: string; op: "listTools" }
  | { chatId: string; op: "readResource"; serverName: string; uri: string }
  | { chatId: string; op: "callTool"; serverName: string; toolName: string; arguments: Record<string, unknown> };

/**
 * A change to a message waiting on Copilot's own queue (`session.rpc.queue`,
 * SDK 2.0.4): a message sent with `mode: "enqueue"` waits there, not in DAEX.
 * The message is found by the id `send` returned (`pendingItems()[].messageId`).
 */
export type CopilotSdkQueueRequest =
  | { chatId: string; op: "move"; messageId: string; toPosition: number }
  | { chatId: string; op: "remove"; messageId: string }
  /** Into the live turn's steering lane (`queue.sendNow`); not done when no turn is live. */
  | { chatId: string; op: "sendNow"; messageId: string }
  | { chatId: string; op: "update"; messageId: string; text: string };

/**
 * `queued: false`: the message is no longer on Copilot's queue (it was sent).
 * `order`: the queued messages' ids after the change, in queue order.
 */
export type CopilotSdkQueueResult = { queued: boolean; done: boolean; order: string[] };

/** What `listTools` answers: each connected server and its tools as the server listed them. */
export type CopilotSdkMcpAppsTools = Array<{ server: string; tools: Array<Record<string, unknown>> }>;

/** One-shot utility prompt payload for Copilot SDK metadata tasks. */
export type CopilotSdkUtilityRequest = {
  cwd: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string | null;
  systemMessage?: string;
};

/** One earlier message for `import_conversation`. */
export type CopilotSdkImportedMessage = { role: "user" | "assistant"; text: string };

export type CopilotSdkWorkerRequest =
  | { type: "init"; requestId: string; payload: CopilotSdkWorkerInit }
  | { type: "auth" | "models" | "account_quota" | "dispose"; requestId: string; payload?: { gitHubToken?: string } }
  | { type: "account_logout"; requestId: string; payload: { host: string; login: string } }
  | { type: "create" | "resume"; requestId: string; payload: CopilotSdkSessionConfig }
  | { type: "send"; requestId: string; payload: { chatId: string; prompt: string; attachments?: CopilotSdkAttachment[]; mode?: "enqueue" | "immediate"; agentMode?: CopilotSdkAgentMode; displayPrompt?: string } }
  | { type: "commands"; requestId: string; payload: { chatId: string } }
  | { type: "command"; requestId: string; payload: { chatId: string; name: string; input?: string } }
  | { type: "set_model"; requestId: string; payload: { chatId: string; model: string; reasoningEffort?: string | null; contextTier?: AgentChatCopilotContextTier; autoTier?: AgentChatCopilotAutoTier | null } }
  | { type: "set_auto_tier"; requestId: string; payload: { chatId: string; autoTier: AgentChatCopilotAutoTier | null } }
  | { type: "set_permission_mode"; requestId: string; payload: { chatId: string; permissionMode: string } }
  | { type: "fork_session"; requestId: string; payload: { chatId: string; sessionId: string; throughEventId?: string; throughMessageText?: string; throughMessageOrdinal?: number } }
  | { type: "rewind"; requestId: string; payload: { chatId: string; action: "list" | "preview" | "apply"; eventId?: string } }
  /**
   * Copilot's quick question (`session.rpc.ui.ephemeralQuery`, SDK 2.0.4): a
   * no-tools answer from the session's conversation that is not added to its
   * history. Answers `{ answer }`.
   */
  | { type: "ephemeral_query"; requestId: string; payload: { chatId: string; question: string } }
  /**
   * Appends earlier messages to the session's history without running a
   * model (`session.rpc.history.importConversation`, SDK 2.0.4, experimental):
   * the turns a kept session missed while another model had the chat. Copilot
   * echoes each imported message back as a live event.
   */
  | { type: "import_conversation"; requestId: string; payload: { chatId: string; messages: CopilotSdkImportedMessage[] } }
  | { type: "usage_metrics"; requestId: string; payload: { chatId: string } }
  | { type: "task_control"; requestId: string; payload: CopilotSdkTaskControl }
  | { type: "mcp_apps"; requestId: string; payload: CopilotSdkMcpAppsRequest }
  /**
   * `stopBackground`: also cancel every running background agent
   * (`session.cancelAllBackgroundAgents`, SDK 2.0.4), which an abort alone may leave running.
   * `keepQueue`: stop with `interruptMainTurn({ flushQueued: true })` instead,
   * so Copilot keeps its queue and runs it as the next turn.
   */
  | { type: "abort"; requestId: string; payload: { chatId: string; stopBackground?: boolean; keepQueue?: boolean } }
  | { type: "disconnect"; requestId: string; payload: { chatId: string } }
  /** One message on Copilot's own queue, found by the message id `send` returned. */
  | { type: "queue"; requestId: string; payload: CopilotSdkQueueRequest }
  /** Remove one of Copilot's own scheduled prompts (`session.rpc.schedule.stop`) once DAEX's scheduler holds it. */
  | { type: "schedule_stop"; requestId: string; payload: { chatId: string; id: number } }
  /** One subagent's own events from the session history (envelope `agentId`), oldest first. */
  | { type: "subagent_events"; requestId: string; payload: { chatId: string; agentId: string } }
  | { type: "respond_permission"; requestId: string; payload: { waiterId: string; result: PermissionRequestResult; byPerson?: boolean } }
  | { type: "respond_exit_plan"; requestId: string; payload: { waiterId: string; result: ExitPlanModeResult; byPerson?: boolean } }
  | { type: "respond_user_input"; requestId: string; payload: { waiterId: string; response: { answer: string; wasFreeform: boolean }; byPerson?: boolean } }
  | { type: "respond_mcp_auth"; requestId: string; payload: { waiterId: string; result: { kind: "cancelled" } | { kind: "token"; accessToken: string; expiresIn: number } } }
  | { type: "respond_auto_mode_switch"; requestId: string; payload: { waiterId: string; result: AutoModeSwitchResponse } }
  | { type: "respond_elicitation"; requestId: string; payload: { waiterId: string; result: ElicitationResult; byPerson?: boolean } }
  /** Carries a shell password: the worker hands it to Copilot and logs nothing of it. */
  | { type: "respond_shell_auth"; requestId: string; payload: { waiterId: string; result: ShellAuthenticationResponse } }
  | { type: "utility"; requestId: string; payload: CopilotSdkUtilityRequest };

export type CopilotSdkWorkerResponse =
  | { type: "response"; requestId: string; ok: true; result?: unknown }
  | { type: "response"; requestId: string; ok: false; error: string }
  | { type: "event"; chatId: string; event: unknown }
  | { type: "permission_request"; chatId: string; waiterId: string; request: PermissionRequest }
  | { type: "exit_plan_request"; chatId: string; waiterId: string; request: ExitPlanModeRequest }
  | { type: "user_input_request"; chatId: string; waiterId: string; request: unknown }
  | { type: "mcp_auth_request"; chatId: string; waiterId: string; request: unknown }
  | { type: "auto_mode_switch_request"; chatId: string; waiterId: string; request: unknown }
  | { type: "elicitation_request"; chatId: string; waiterId: string; request: unknown }
  /** What asked (program, prompt, input kind, command, cwd); never an answer. */
  | { type: "shell_auth_request"; chatId: string; waiterId: string; request: unknown }
  /** Copilot no longer needs that answer (the command ended or timed out): close its card. */
  | { type: "shell_auth_cancelled"; chatId: string; waiterId: string }
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; message: string; detail?: unknown };

export type CopilotSdkWaiterType = "permission_request" | "exit_plan_request" | "user_input_request" | "mcp_auth_request" | "auto_mode_switch_request" | "elicitation_request" | "shell_auth_request";

/**
 * Per waiter: the request that carries ADE's answer back to the worker, and the
 * answer used when nobody can give one (the chat stopped, a handler failed).
 * A fallback never approves anything.
 */
export const COPILOT_SDK_WAITERS = {
  permission_request: { respondType: "respond_permission", payloadKey: "result", fallback: { kind: "reject" } },
  exit_plan_request: { respondType: "respond_exit_plan", payloadKey: "result", fallback: { approved: false, feedback: "DAEX could not review this plan; the chat was interrupted or closed." } },
  user_input_request: { respondType: "respond_user_input", payloadKey: "response", fallback: { answer: "", wasFreeform: true } },
  mcp_auth_request: { respondType: "respond_mcp_auth", payloadKey: "result", fallback: { kind: "cancelled" } },
  auto_mode_switch_request: { respondType: "respond_auto_mode_switch", payloadKey: "result", fallback: "no" },
  elicitation_request: { respondType: "respond_elicitation", payloadKey: "result", fallback: { action: "cancel" } },
  // Nobody to answer: the program that asked fails instead of waiting.
  shell_auth_request: { respondType: "respond_shell_auth", payloadKey: "result", fallback: { action: "cancel" } },
} as const satisfies Record<
  CopilotSdkWaiterType,
  { respondType: CopilotSdkWorkerRequest["type"]; payloadKey: "result" | "response"; fallback: unknown }
>;

/**
 * A bridge answer that a person gave on ADE's card. The pool sends it with
 * `byPerson`, and the worker labels it with the SDK's createAttributedResult
 * so Copilot counts it as the person's own decision (Assisted reads that as
 * their authority). Automatic answers and fallbacks are sent bare.
 */
export type CopilotPersonAnswer = { copilotPersonAnswer: true; answer: unknown };

export function copilotPersonAnswer(answer: unknown): CopilotPersonAnswer {
  return { copilotPersonAnswer: true, answer };
}

export function isCopilotPersonAnswer(value: unknown): value is CopilotPersonAnswer {
  return Boolean(value) && typeof value === "object" && (value as { copilotPersonAnswer?: unknown }).copilotPersonAnswer === true;
}

/** The waiters whose answer Copilot can attribute to a person. */
export const COPILOT_PERSON_ATTRIBUTED_WAITERS: ReadonlySet<CopilotSdkWaiterType> = new Set([
  "permission_request",
  "exit_plan_request",
  "user_input_request",
  "elicitation_request",
]);

/** Worker answers to the `rewind` request, one per action. */
export type CopilotRewindListing = {
  fileChangeTrackingEnabled: boolean;
  unavailableReason?: string;
  points: Array<{ eventId: string; userMessage: string; canRestoreFiles: boolean; linesAdded: number; linesRemoved: number; isAutopilotContinuation?: boolean }>;
};
export type CopilotRewindPreview = { available: boolean; reason?: string; files: Array<{ path: string; linesAdded: number; linesRemoved: number }> };
export type CopilotRewindResult = { outcome: string; restoredFiles: string[]; skippedFiles: Array<{ path: string; reason: string }>; error?: string };
