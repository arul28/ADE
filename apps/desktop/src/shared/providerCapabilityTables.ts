import { isSupported, none, providerRow, type ProviderId, type Support } from "./providerSupport";

/**
 * Per-provider capability tables kept apart from the surface profiles in
 * `providerCapabilities.ts` (which re-exports everything here). Same rules: a
 * row per provider, no optional field, "not supported" written down.
 *
 * Gates, read by a surface through the helper beside the table:
 * `PROVIDER_CONFIG_FILE_PERMISSIONS` (`offersConfigFilePermissionMode`),
 * `PROVIDER_AUTO_PERMISSION` (`chatRunsAutoPermission`),
 * `PROVIDER_SHELL_PASSWORD_PROMPTS` (`relaysShellPasswordPrompts`) and
 * `PROVIDER_MEDIA[…].generated` (`detectsGeneratedMediaInToolResults`).
 *
 * Records, which document the decision for each provider and have no code
 * reader: `PROVIDER_USAGE_LIMIT_RESUME`, `PROVIDER_RATE_LIMIT_RECOVERY`,
 * `PROVIDER_AUTO_TIERS`, `PROVIDER_APPROVAL_REVIEWER` and
 * `PROVIDER_MEDIA[…].mcpApps`. The code that implements each one names its
 * table; change the row with the code.
 */

// ── Usage-limit auto-continue ────────────────────────────────────────

/**
 * Whether a chat that hits a provider usage limit continues on its own once
 * the limit lifts (`shared/chatAutoResume.ts` arms it; `usageLimitResetAtMs`
 * in agentChatService reads the reset). `native`: the provider publishes when
 * it lifts.
 */
export const PROVIDER_USAGE_LIMIT_RESUME: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "the rate-limit event's `resetsAt` (Claude's plan quota)" },
  codex: { level: "native", via: "`account/rateLimits` `resetsAt`" },
  cursor: {
    level: "partial",
    via: "a 429's `retryAfterMs` or `rateLimit.reset` (@cursor/sdk 1.5.2 `RateLimitError`, `cursorSdkRateLimitResetAtMs`)",
    gap: "A plan usage limit names no reset, so it waits for the person. Not yet checked against a live limit.",
  },
  droid: none("Droid reports no reset time for a usage limit."),
  opencode: {
    level: "partial",
    via: "the typed limit's `retryAfterMs` (OpenCode 2.4.3, `openCodeUsageLimit`)",
    gap: "Only when the provider behind OpenCode sent a wait; a limit without one waits for the person.",
  },
  pi: none("Pi reports no reset time for a usage limit."),
  muse: none("Muse reports no reset time for a usage limit."),
  qwen: none("Qwen reports no reset time for a usage limit."),
  kimi: none("Kimi reports no reset time for a usage limit."),
  grok: none("Grok reports no reset time for a usage limit."),
  copilot: { level: "native", via: "the rate-limit prompt's `retryAfterSeconds`" },
  devin: none("Devin reports no reset time for a usage limit."),
  antigravity: {
    level: "partial",
    via: "the reset time in Antigravity's limit message (`antigravityTurnOutcome.ts`)",
    gap: "Read from the message text, so a reworded message loses it.",
  },
};

// ── "Config" permission mode ─────────────────────────────────────────

const NO_CONFIG_PERMISSION_MODE = none(
  "DAEX always sets this agent's permission posture at launch; leaving it to the agent's own config files is not a mode here.",
);

/**
 * The permission picker's "Config" mode: DAEX passes no permission setting
 * and the provider's own config files decide. Pickers that share OpenCode's
 * permission words (the ACP agents) offer it only where this row is
 * supported. Pi's picker has its own four tiers and no "Config" (its Ask
 * first only rides in the `config-toml` word).
 */
export const PROVIDER_CONFIG_FILE_PERMISSIONS: Readonly<Record<ProviderId, Support>> = {
  claude: NO_CONFIG_PERMISSION_MODE,
  codex: { level: "native", via: "no `--ask-for-approval` or `--sandbox` flags, so `config.toml` decides" },
  cursor: NO_CONFIG_PERMISSION_MODE,
  droid: none("Droid has no \"use my config\" mode; its launch takes an autonomy level."),
  opencode: { level: "native", via: "no inline permission config, so `opencode.json` and the global config decide" },
  pi: NO_CONFIG_PERMISSION_MODE,
  muse: NO_CONFIG_PERMISSION_MODE,
  qwen: NO_CONFIG_PERMISSION_MODE,
  kimi: NO_CONFIG_PERMISSION_MODE,
  grok: NO_CONFIG_PERMISSION_MODE,
  copilot: NO_CONFIG_PERMISSION_MODE,
  devin: NO_CONFIG_PERMISSION_MODE,
  antigravity: NO_CONFIG_PERMISSION_MODE,
};

/** Whether the provider's picker offers the "Config" mode (`PROVIDER_CONFIG_FILE_PERMISSIONS`). */
export function offersConfigFilePermissionMode(provider: string | null | undefined): boolean {
  const row = providerRow(PROVIDER_CONFIG_FILE_PERMISSIONS, provider);
  return row !== null && isSupported(row);
}

// ── "Auto" permission mode ───────────────────────────────────────────

/**
 * A chat's Auto mode (`--permissions auto`): the provider's own reviewer runs
 * what it judges safe and asks about the rest. A provider without one refuses
 * the word at the CLI, and runs its nearest level below where the word only
 * arrives carried over (a handoff, a synced default): never more access.
 */
export const PROVIDER_AUTO_PERMISSION: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "the SDK's `auto` permission mode" },
  codex: {
    level: "native",
    via: "`approvalsReviewer: \"auto_review\"` with `on-request` and the workspace-write sandbox",
  },
  cursor: { level: "native", via: "Agent mode, which always runs Cursor's Auto-review (`local.autoReview`)" },
  droid: none("Droid has no Auto mode of its own; it has the levels Auto low, medium and high."),
  opencode: none("OpenCode has no reviewer: its `--auto` approves every request its rules do not deny."),
  pi: none("Pi has no reviewer."),
  muse: { level: "native", via: "Muse's `onRequest` approval mode" },
  qwen: { level: "native", via: "the `auto` value of Qwen's `mode` option" },
  kimi: { level: "native", via: "Kimi's `yolo` mode, which still asks before dangerous commands" },
  grok: { level: "native", via: "`--permission-mode auto`" },
  copilot: {
    level: "partial",
    via: "Copilot's Assisted level",
    gap: "Not on every Copilot plan; where it is missing the chat runs as Ask and says so.",
  },
  devin: { level: "native", via: "Devin's Smart mode" },
  antigravity: {
    level: "partial",
    via: "the `auto` session mode",
    gap: "Gemini Enterprise accounts do not offer it; their chat stays in the mode that asks.",
  },
};

/** Whether a chat with this provider has an Auto mode (`PROVIDER_AUTO_PERMISSION`). */
export function chatRunsAutoPermission(provider: string | null | undefined): boolean {
  const row = providerRow(PROVIDER_AUTO_PERMISSION, provider);
  return row !== null && isSupported(row);
}

/**
 * Whether the provider picks Auto in OpenCode's words: the ACP agents that
 * share OpenCode's picker. The others have Auto under their own field.
 */
export function offersAutoInOpenCodeWords(provider: string | null | undefined): boolean {
  return provider === "qwen" || provider === "kimi" || provider === "grok" || provider === "antigravity";
}

// ── Shell password prompts, rate-limit recovery, Auto tiers ──────────
//
// These describe the chat surface. On the CLI surface every provider's own
// program runs in a DAEX terminal, so the person answers a password prompt in
// that terminal and sees the CLI's own rate-limit and Auto handling there;
// DAEX adds nothing.

const NO_SHELL_PROMPT = none(
  "Sends DAEX no prompt when a command it runs asks for a password; the command fails or waits until it times out.",
);

/**
 * A command the agent runs (`sudo -A`, `ssh`, git over HTTPS) asks for a
 * password, passphrase, user name or yes/no, and the person answers it in
 * the chat. The answer goes only to that program: never to the model, a
 * transcript, a log or a sync client (`shared/copilotShellAuth.ts`).
 */
export const PROVIDER_SHELL_PASSWORD_PROMPTS: Readonly<Record<ProviderId, Support>> = {
  claude: none("Claude Code turns off git's terminal prompts and askpass, so a command that needs a password fails."),
  codex: NO_SHELL_PROMPT,
  cursor: NO_SHELL_PROMPT,
  droid: NO_SHELL_PROMPT,
  opencode: NO_SHELL_PROMPT,
  pi: NO_SHELL_PROMPT,
  muse: NO_SHELL_PROMPT,
  qwen: NO_SHELL_PROMPT,
  kimi: NO_SHELL_PROMPT,
  grok: none("Grok's request form collects passwords for web forms, not for shell commands."),
  copilot: {
    level: "partial",
    via: "Copilot SDK `onShellAuthenticationRequest`, answered on DAEX's person-only card by the chat's pin",
    gap: "On Windows only git and ssh ask; Copilot never asks for sandboxed commands. DAEX cancels a prompt in an automation run, during a goal (Autopilot), and when no DAEX window reads it within 30 seconds. Not on the phone.",
  },
  devin: NO_SHELL_PROMPT,
  antigravity: none("Antigravity only notices that a background command waits for a password and tells its agent; it sends no prompt to answer."),
};

/** Whether the chat shows the shell password card (`PROVIDER_SHELL_PASSWORD_PROMPTS`). */
export function relaysShellPasswordPrompts(provider: string | null | undefined): boolean {
  const row = providerRow(PROVIDER_SHELL_PASSWORD_PROMPTS, provider);
  return row !== null && isSupported(row);
}

const NO_RATE_LIMIT_RECOVERY = none(
  "Has no switch to another model when a request hits a rate limit; the turn ends with the limit (DAEX can continue on another signed-in account).",
);

/** A request that hits a rate limit continues on another model, after the person agrees. */
export const PROVIDER_RATE_LIMIT_RECOVERY: Readonly<Record<ProviderId, Support>> = {
  // Agent SDK 0.3.332 `fallbackModel` switches only when the model is
  // overloaded or unavailable, without asking, and DAEX does not set it.
  claude: none("Claude Code's `fallbackModel` covers an overloaded or unavailable model, not a plan rate limit, and switches without asking; DAEX does not set it. DAEX can continue on another signed-in account."),
  // 0.172 lifts a limit with a reset credit (`account/rateLimitResetCredit/consume`,
  // offered on DAEX's usage surface), not by switching model.
  codex: none("Codex has no switch to another model on a rate limit; a reset credit (offered with the usage limits) lifts the limit instead. DAEX can continue on another signed-in account."),
  cursor: NO_RATE_LIMIT_RECOVERY,
  droid: NO_RATE_LIMIT_RECOVERY,
  opencode: NO_RATE_LIMIT_RECOVERY,
  pi: NO_RATE_LIMIT_RECOVERY,
  muse: NO_RATE_LIMIT_RECOVERY,
  // Qwen 0.28.7's `--fallback-model` (and `model.fallbackModels`) moves a
  // request to another model on a 429/503/529 without asking, which DAEX never
  // does silently; DAEX does not pass it, so the person's own setting is the
  // only way it runs.
  qwen: none("Qwen's only switch (`--fallback-model`) changes the model without asking, so DAEX does not turn it on; the turn ends with the limit (DAEX can continue on another signed-in account)."),
  kimi: NO_RATE_LIMIT_RECOVERY,
  grok: NO_RATE_LIMIT_RECOVERY,
  copilot: {
    level: "native",
    via: "Copilot SDK `onAutoModeSwitchRequest` with `autoModeRecovery` (the running turn continues on Auto) where the runtime acknowledges `capabilities.ui.autoModeRecovery`, else the older switch for the next messages. DAEX never answers `yes_always`, which would set Copilot's own `continueOnAutoMode`.",
  },
  devin: NO_RATE_LIMIT_RECOVERY,
  // Account moves are Claude and Codex only (`readUsageLimitAlternate`), and
  // Google does not support automated account rotation on consumer plans
  // (antigravity.google/docs/faq), so this one says so.
  antigravity: none("Has no switch to another model when a request hits a rate limit; the turn ends with the limit. DAEX never moves an Antigravity chat to another account."),
};

const NO_AUTO_TIERS = none("Has no Auto routing with quality tiers.");

/** Quality tiers for the provider's Auto routing, offered per account. */
export const PROVIDER_AUTO_TIERS: Readonly<Record<ProviderId, Support>> = {
  claude: NO_AUTO_TIERS,
  codex: NO_AUTO_TIERS,
  cursor: none("Cursor's Auto model has no tiers DAEX can pick."),
  droid: NO_AUTO_TIERS,
  opencode: NO_AUTO_TIERS,
  pi: NO_AUTO_TIERS,
  muse: NO_AUTO_TIERS,
  qwen: NO_AUTO_TIERS,
  kimi: NO_AUTO_TIERS,
  grok: NO_AUTO_TIERS,
  copilot: {
    level: "partial",
    via: "Copilot Fusion: `fusionTier` (Standard, High, Max) on create and `setFusionTier` live, plus the Intelligence Auto preference; the account's tiers come from `models.list` `auto.tiers[]`",
    gap: "High and Max depend on the Copilot plan (a refused tier is shown disabled with Copilot's reason) and run several billed passes per message. The API is experimental in SDK 2.0.7. Desktop and phone offer the account's own tiers, or Standard alone when its machine reported none.",
  },
  devin: NO_AUTO_TIERS,
  antigravity: NO_AUTO_TIERS,
};

// ── Approval reviewer ────────────────────────────────────────────────
//
// A vendor reviewer that judges an approval request before (or instead of)
// the person, and what DAEX shows of its verdict. The chat surface; a CLI
// shows its own reviewer in its own TUI.

const NO_APPROVAL_REVIEWER = none("DAEX reads no reviewer verdict from this provider's adapter; approvals go to the person.");

export const PROVIDER_APPROVAL_REVIEWER: Readonly<Record<ProviderId, Support>> = {
  claude: NO_APPROVAL_REVIEWER,
  // codex app-server 0.172 `item/autoApprovalReview/*` (`shared/codexAutoReview.ts`).
  codex: {
    level: "partial",
    via: "Codex's auto-review (`item/autoApprovalReview/*`): the verdict, risk level and reason on the chat's review row, and \"Approve anyway\" on a blocked action through `thread/approveGuardianDeniedAction`",
    gap: "On in DAEX's Auto mode, or where the person sets `approvals_reviewer = \"auto_review\"` in their Codex config. \"Approve anyway\" covers commands, file edits and MCP tool calls, not stdin, network or permission reviews. Codex marks these messages unstable. Not yet checked live.",
  },
  cursor: NO_APPROVAL_REVIEWER,
  droid: NO_APPROVAL_REVIEWER,
  opencode: NO_APPROVAL_REVIEWER,
  pi: NO_APPROVAL_REVIEWER,
  muse: none("When Muse settles an approval itself, DAEX's card closes with Muse's decision; Muse sends no verdict or reason DAEX shows."),
  qwen: NO_APPROVAL_REVIEWER,
  kimi: NO_APPROVAL_REVIEWER,
  grok: NO_APPROVAL_REVIEWER,
  copilot: {
    level: "partial",
    via: "Copilot's Assisted reviewer (`assistedApproval`): an \"approve\" runs without a card, and a \"requireApproval\" asks on the card with the reviewer's reason",
    gap: "Only in the Assisted level. The reviewer sends no risk level, and a request it will not approve is a question to the person, not a block, so there is nothing to approve anyway.",
  },
  devin: NO_APPROVAL_REVIEWER,
  antigravity: NO_APPROVAL_REVIEWER,
};

// ── Generated media and MCP Apps ─────────────────────────────────────
//
// The chat surface. On the CLI surface the provider's own program shows its
// media and apps in its own TUI (or not at all); DAEX adds nothing there.

export type ProviderMediaProfile = {
  /**
   * Images, video and 3D models the agent makes, as one card in the chat
   * that opens the file in DAEX's viewer (`generated_media`,
   * `codex_image_generation`). `native`: the provider's protocol names the
   * media and its adapter maps it. `daex`: DAEX reads it from the result of
   * a media-making tool (`generatedMediaFromToolResult`), so any MCP or
   * built-in tool that names its saved files shows the card.
   */
  generated: Support;
  /** MCP Apps (SEP-1865): a tool's `ui://` page in the chat (`mcpAppHost.ts`). */
  mcpApps: Support;
};

/** DAEX's own detector, for a provider whose protocol names no media. */
const DAEX_MEDIA_DETECTOR = {
  level: "daex",
  via: "the result of a media-making tool (`generate_image`, `image_generation`, `generate_video`, a 3D generation tool) that names its saved files",
} as const;
const NO_MCP_APPS = none("Gives DAEX no way to read a tool's `ui://` page or to call a tool for an app.");

export const PROVIDER_MEDIA: Readonly<Record<ProviderId, ProviderMediaProfile>> = {
  claude: {
    generated: DAEX_MEDIA_DETECTOR,
    mcpApps: { level: "native", via: "Agent SDK `mcpServerStatus`, `readMcpResource` and the `mcp_call` control request" },
  },
  codex: {
    generated: { level: "native", via: "the app-server `imageGeneration` item (image only)" },
    mcpApps: { level: "native", via: "app-server `mcpServer/resource/read` and `mcpServer/tool/call`" },
  },
  cursor: {
    generated: { level: "native", via: "Cursor's `generate_image` tool (image only)" },
    mcpApps: NO_MCP_APPS,
  },
  droid: {
    generated: { level: "native", via: "image blocks in Droid's assistant messages (image only)" },
    mcpApps: NO_MCP_APPS,
  },
  opencode: {
    generated: {
      level: "native",
      via: "OpenCode 2.4 `generate_image` and `generate_video` background jobs: the call starts the card, the `session.synthetic` notice settles it with the saved files (also after a restart); older inline image parts",
    },
    mcpApps: NO_MCP_APPS,
  },
  pi: {
    generated: DAEX_MEDIA_DETECTOR,
    mcpApps: none(
      "Pi 1.7's MCP client lives inside its MCP extension (`createMcpExtension`), which DAEX's worker loads: it gives the host no call to read a `ui://` page or run a tool for an app, and it drops each tool's `_meta`, so an app's tool cannot be told apart.",
    ),
  },
  muse: {
    generated: {
      level: "partial",
      via: "the result of Muse's `image_generation` tool and its 3D generation tool (GLB, FBX, USDZ, with the preview render as the poster)",
      gap: "The 3D tool's name and result shape were not captured; DAEX matches common names (`generate_3d`, `image_to_3d`, `3d_generation`) and the file paths in the result.",
    },
    mcpApps: NO_MCP_APPS,
  },
  qwen: {
    generated: DAEX_MEDIA_DETECTOR,
    mcpApps: none(
      "Qwen 0.29.1 hosts apps for its own serve daemon: ACP has no method to read a `ui://` page, and `qwen/session/mcp-app/call` needs the private parent secret Qwen's own bridge holds. DAEX does not send `qwen.mcpAppHost`.",
    ),
  },
  kimi: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
  grok: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
  copilot: {
    generated: {
      level: "partial",
      via: "Copilot's own `image_generation` tool, which DAEX turns on (`tools.imageGeneration`, as in Copilot's CLI) and whose result names the saved file (`saved_to:`); any other media-making tool that names its files",
      gap: "Image only, where the account and policy allow Copilot's image model (not on a Custom provider route); not yet checked live. Experimental in SDK 2.0.4.",
    },
    mcpApps: {
      level: "partial",
      via: "Copilot SDK `mcp.enableApps` and `session.rpc.mcp.apps` (`listTools`, `readResource`, `callTool`)",
      gap: "Only where the runtime accepted the opt-in (`capabilities.ui.mcpApps`, the `MCP_APPS` flag or `COPILOT_MCP_APPS=true`); experimental in SDK 2.0.4.",
    },
  },
  devin: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
  antigravity: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
};

/** True when DAEX finds this provider's media in tool results itself (`generated` is `daex` or `partial`). */
export function detectsGeneratedMediaInToolResults(provider: string | null | undefined): boolean {
  const level = providerRow(PROVIDER_MEDIA, provider)?.generated.level;
  return level === "daex" || level === "partial";
}
