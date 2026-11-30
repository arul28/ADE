import type { ChatProviderId } from "./types/chat";
import type { SubagentCapability } from "./subagentCapabilities";
import type { CallerMcpSupport } from "./callerMcpServers";

/**
 * One capability profile per provider and surface (chat, CLI).
 *
 * DAEX owns the concept, the record and the UI; the vendor's mechanism is the
 * engine where one exists, and DAEX's own engine is the fallback. This module
 * is the record. Every per-provider capability table DAEX used to keep in its
 * own module (steer modes, CTO live redirect, stop matrix, goals, subagents,
 * compaction, rewind, caller MCP) is now a view of a row here, so:
 *
 * - The table is keyed on all 13 providers (`ProviderId`). A provider added
 *   to `CHAT_PROVIDER_IDS` without a row here is a compile error, and so is a
 *   row with a field left out. There are no optional fields and no defaults.
 * - Every field states how it is delivered: `native` (the vendor's mechanism,
 *   DAEX maps it), `daex` (DAEX runs it itself), `partial` (works, with the
 *   gap named) or `none` (with the reason). "Not supported" is a decision
 *   written down, never a missing row.
 * - Surfaces read the profile (or the helper views beside each old table),
 *   never `provider === "x"` lists of their own.
 *
 * Static facts only: the same on every machine running this app version, so
 * the renderer reads it without IPC. Facts that depend on the lane's machine
 * (a CLI version, a cloud run) stay with the session (`cursorSessionRunsInCloud`,
 * the Codex version gates).
 *
 * Imports here are types only, so `shared/types/chat.ts` and the other table
 * modules can import this one without a cycle.
 */
export type ProviderId = ChatProviderId;

/** How one capability is delivered on one provider and surface. */
export type Support<D extends object = {}> =
  | ({ level: "native"; via: string } & D)
  | ({ level: "daex"; via: string } & D)
  | ({ level: "partial"; via: string; gap: string } & D)
  | { level: "none"; reason: string };

/** True when the capability is offered at all (any level but `none`). */
export function isSupported(support: Support<object>): boolean {
  return support.level !== "none";
}

export type ProviderChatProfile = {
  steer: {
    /** A message typed during a turn joins the running turn ("inline"). */
    inline: Support<{ attachments: boolean }>;
    /**
     * Stop the running turn and send the message as the next one
     * ("interrupt"). `continuesTurn`: the run is cancelled and resent on the
     * same thread, so the turn reads as continuing from the new message.
     */
    interrupt: Support<{ continuesTurn: boolean }>;
    /** DAEX holds the staged queue and can change its order. */
    queueReorder: Support;
    /**
     * May run the CTO thread: it can redirect a running turn. Only offered
     * where `inline` or `interrupt` is, and only after a live check as the
     * CTO, because the CTO is interrupted constantly.
     */
    liveRedirect: Support;
  };
  stop: {
    /** Stop also stops background work the agent started. */
    background: Support;
    /** Stop can keep the staged queue. */
    keepQueue: Support;
    /** One background task or subagent can be stopped (`chat.stopTask`). */
    perTask: Support;
  };
  /**
   * Goals: the one goal card and the `chat.setGoal` … `clearGoal` actions read
   * this row (`shared/chatGoals.ts` is the record). Supported means a goal can
   * be set; each field below gates one more control.
   */
  goals: Support<GoalControls>;
  subagents: Support<SubagentCapability>;
  /** A manual Compact control. `dependsOnChat`: each chat reports whether it has one. */
  compaction: Support<{ dependsOnChat: boolean }>;
  /** Rewind files to an earlier message. */
  rewind: Support;
  /** Caller-injected MCP servers (`callerMcpServers.ts` reads this row). */
  mcp: CallerMcpSupport;
  /**
   * DAEX's bundled skills (`daex-*`). `native`: the provider loads them
   * through its own skill mechanism and a `/daex-*` command runs its own
   * skill. `daex`: DAEX's fallback, the skill's text sent for `/daex-*` and
   * the roots named in the prompt; `via` says why there is no native way.
   */
  skills: Support;
};

/** What the goal card offers on a provider whose `goals` row is supported. */
export type GoalControls = {
  /** Change the objective of the goal in force. */
  edit: boolean;
  /** Pause a goal and resume it. */
  pauseResume: boolean;
  /** Drop the goal. */
  clear: boolean;
  /** Mark it blocked or reached by hand (Codex's `thread/goal/set` status). */
  markOutcome: boolean;
  /** Changes wait for the running turn to end: the engine is a `/goal …` message. */
  betweenTurns: boolean;
  /**
   * `reported`: the provider sends the goal's status back. `sent`: it does
   * not, so DAEX records what it sent and the card says status isn't reported.
   */
  status: "reported" | "sent";
};

export type ProviderCliProfile = {
  /** How DAEX knows the turn state of the provider's TUI in a DAEX terminal. */
  turnState: Support;
  /** MCP servers handed to the CLI at launch. */
  mcpAtLaunch: Support;
  /** Goals: what DAEX sees of a goal set inside the TUI. */
  goals: Support;
  /**
   * Signed out on the lane's machine: the chat's sign-in card over the
   * terminal (`cliSignInGate.ts`). `daex`: the machine's disk read holds the
   * launch before the CLI starts, and the CLI's signed-out screen or refusal
   * brings the card too. `partial`: only the screen or refusal does.
   */
  signIn: Support;
  /**
   * DAEX's bundled skills in the CLI, added at launch on the lane's machine
   * (`pty/cliNativeSkills.ts`, Claude's plugin in `ptyService.ts`). `daex`:
   * only the roots in `ADE_AGENT_SKILLS_DIRS` and the guidance line.
   */
  skills: Support;
};

export type ProviderSurfaceProfile = {
  chat: ProviderChatProfile;
  cli: ProviderCliProfile;
};

const none = (reason: string) => ({ level: "none", reason }) as const;

// ── Shared sentences ─────────────────────────────────────────────────

const ACP_NO_INLINE = none(
  "Standard ACP has no mid-turn message method (`session/prompt` is one request per turn) and this agent offers no extension for one, so a message waits for the next turn.",
);
const ACP_INTERRUPT_UNCHECKED = none(
  "Not offered yet: DAEX's ACP cancel-and-resend path is checked on Kimi only.",
);
const QUEUE_ONLY_NO_REDIRECT = none(
  "Can only stage the next turn, so every interruption the CTO gets would wait for the turn to end.",
);
const DAEX_QUEUE = { level: "daex", via: "DAEX holds the staged queue" } as const;
const NO_BACKGROUND_STOP = none("Exposes no way to stop background work its agent started.");
const DROPS_QUEUE_ON_STOP = none("Drops queued messages when stopped.");
const NO_PER_TASK_STOP = none("Has no call to stop one background task or subagent.");
/** A goal engine that is a `/goal …` message and reports nothing back. */
const SENT_GOAL = { markOutcome: false, betweenTurns: true, status: "sent" } as const;
const NO_SUBAGENT_EVENTS = none("Emits no subagent events DAEX can list.");
const ACP_COMPACTION = none("No manual compact over ACP; DAEX only shows the auto-compaction the agent reports.");
const NO_REWIND = none("Has no file checkpoint DAEX can rewind to.");
const HEURISTIC_TURN_STATE = {
  level: "partial",
  via: "the terminal screen",
  gap: "The CLI gives no turn signal, so working, idle and needs-input are guessed from its output.",
} as const;
const TUI_GOALS = none("A goal set in the TUI stays inside it; DAEX sees none.");

/** One CLI's signed-out handling: the pre-launch disk read, then its own screen. */
const cliSignIn = (disk: string, screen: string) => ({
  level: "daex",
  via: `the machine's saved sign-in (${disk}) before launch, then its signed-out screen (${screen})`,
}) as const;
const cliSignInScreenOnly = (screen: string, why: string) => ({
  level: "partial",
  via: `its signed-out screen (${screen})`,
  gap: why,
}) as const;

/** The `cli.signIn` row of each provider (`ProviderCliProfile.signIn`). */
const CLI_SIGN_IN: Readonly<Record<ProviderId, Support>> = {
  claude: cliSignIn("credentials file or Keychain item, `ANTHROPIC_*` env, a Claude pass", "\"Select login method\", or a refused message with \"Please run /login\""),
  codex: cliSignIn("`auth.json` in the launch's `CODEX_HOME`", "its sign-in onboarding, or \"access token could not be refreshed\""),
  cursor: cliSignInScreenOnly("\"Press any key to log in\"", "The CLI keeps its login in its own credential store, which the disk read cannot see."),
  droid: cliSignIn("Factory's `auth.v2.*` files or `FACTORY_API_KEY`", "\"Authentication failed. Please log in using /login\""),
  opencode: none("Opens on OpenCode's free models when signed out, so there is nothing to hold; `/connect` adds a provider in the TUI."),
  pi: cliSignInScreenOnly("\"No models available\"", "Any provider key, local model or models.json makes Pi usable, so a disk read cannot say it is signed out."),
  muse: cliSignIn("`auth.json`, `META_API_KEY` or a saved key (on macOS the Keychain is not read)", "\"Not logged in … run /login\""),
  qwen: cliSignIn("`oauth_creds.json`, `.env`, settings or a key in the env", "the \"Connect a Provider\" dialog"),
  kimi: cliSignIn("the token file Kimi reads (a keyring login is not read)", "\"Model: not set\", or \"Model … is not configured\""),
  grok: cliSignIn("`auth.json` in `GROK_HOME` or `XAI_API_KEY`", "\"Sign in with grok.com\""),
  copilot: cliSignIn("`copilot login` in `config.json`, a token in the env, or `gh` hosts", "\"not logged in\" on its composer"),
  devin: cliSignIn("`credentials.toml`, `WINDSURF_API_KEY` or a saved key", "\"How would you like to log in?\""),
  antigravity: cliSignIn("Antigravity's saved Google sign-in", "\"Select login method\""),
};
const NO_CLI_MCP = none("DAEX hands this CLI no MCP servers at launch; it loads its own config.");
const TRACKED_CLI_MCP = {
  level: "native",
  via: "registry servers written into the CLI's own MCP config at launch (`trackedCliUserMcp.ts`)",
} as const;

/** DAEX's fallback for bundled skills, with why the provider has no native way. */
const daexSkills = (why: string) => ({
  level: "daex",
  via: `the skill's text for \`/daex-*\` and the skill roots in the prompt or \`ADE_AGENT_SKILLS_DIRS\`: ${why}`,
}) as const;
const MUSE_NO_SKILL_ROOT = "Muse 1.4.7 reads skills only from its user, project, built-in and plugin sources; adding one (`muse skills install`, `muse plugins install`) writes Muse's own home, and MSP has no per-session skill folder.";
const DEVIN_NO_SKILL_ROOT = "Devin 3000.15 reads the lane's `.agents/skills`, its plugins and its own folders; no flag, env or ACP field adds a folder, and `--config` replaces the whole user config.";
const ANTIGRAVITY_NO_SKILL_ROOT = "agy 1.5.20 scans the workspace's `.agents`, `.claude`, `.gemini` and `.cursor` skills and its plugins; `--settings` has no skill key, and whether a folder added with `--add-dir` (or ACP `additionalDirectories`) is scanned is unchecked.";
const DROID_NO_SKILL_ROOT = "Droid 1.23 reads `.factory/skills` and its plugins; its `--settings` file has no skill-folder key, and `droid plugin install` writes its config.";

/** The `chat.skills` row of each provider (`ProviderChatProfile.skills`). */
const CHAT_SKILLS: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "the bundled root as the Claude plugin `daex` (Agent SDK `plugins`); `/daex-*` runs as `/daex:daex-*` once the SDK lists it" },
  codex: { level: "native", via: "app-server `skills/extraRoots/set` with the bundled roots" },
  cursor: {
    level: "partial",
    via: "the lane's skill shim as an extra workspace root (SDK `dirs`), scanned as `.agents/skills`",
    gap: "A `/daex-*` command is still sent as the skill's text: the SDK has no skill command DAEX calls.",
  },
  droid: daexSkills(DROID_NO_SKILL_ROOT),
  opencode: {
    level: "partial",
    via: "OpenCode's `skills` config key on DAEX's server",
    gap: "OpenCode runs a skill as a tool, not a command, so a `/daex-*` command is sent as the skill's text.",
  },
  pi: { level: "native", via: "`additionalSkillPaths` (with `noSkills`); `/daex-*` runs as Pi's own `/skill:<name>`" },
  muse: daexSkills(MUSE_NO_SKILL_ROOT),
  qwen: { level: "native", via: "`skills.directories` in DAEX's system-defaults file (`QWEN_CODE_SYSTEM_DEFAULTS_PATH`); `/daex-*` runs natively when Qwen lists it as a command" },
  kimi: {
    level: "partial",
    via: "ACP `session/new` `additionalDirectories` with the lane's skill shim, whose `.agents/skills` Kimi scans",
    gap: "Only a session DAEX creates gets the folder (Kimi ignores it on `session/load`), none when a folder above DAEX's home is a git checkout; not yet checked live.",
  },
  grok: {
    level: "partial",
    via: "ACP `_meta.pluginDirs` with the bundled plugin root; `/daex-*` runs as the plugin's command when Grok lists it",
    gap: "Not yet checked live: the plugin's skill names and their command spelling come from Grok 1.0.92's docs.",
  },
  copilot: { level: "native", via: "SDK `skillDirectories` with the bundled roots" },
  devin: daexSkills(DEVIN_NO_SKILL_ROOT),
  antigravity: daexSkills(ANTIGRAVITY_NO_SKILL_ROOT),
};

/** The `cli.skills` row of each provider (`ProviderCliProfile.skills`). */
const CLI_SKILLS: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "`--plugin-dir` with the bundled root, added at the PTY boundary" },
  codex: daexSkills("Codex 0.172 has no flag or `-c` key that adds a skill folder (`skills.config` only switches found skills); attaching the TUI to DAEX's app-server (`--remote`) would."),
  cursor: { level: "native", via: "`--add-dir` with the lane's skill shim (`.agents/skills`), the folder its chats get" },
  droid: daexSkills(DROID_NO_SKILL_ROOT),
  opencode: { level: "native", via: "the `skills` key of DAEX's OpenCode server, which the terminal attaches to" },
  pi: { level: "native", via: "`--skill <root>` per bundled root, beside Pi's own discovery" },
  muse: daexSkills(MUSE_NO_SKILL_ROOT),
  qwen: { level: "native", via: "`QWEN_CODE_SYSTEM_DEFAULTS_PATH`, the defaults file its chats get (`skills.directories`)" },
  kimi: {
    level: "partial",
    via: "`--skills-dir` with Kimi's own project and user skill folders, then the bundled roots",
    gap: "The flag replaces Kimi's own discovery: its project skills rank like user skills, and a skill folder made mid-session is not watched. A launch that passes its own `--skills-dir` gets none.",
  },
  grok: daexSkills("The TUI has no `--plugin-dir` (only `grok agent … stdio` has); `[skills] paths` lives in `~/.grok/config.toml`, and the `GROK_CONFIG` overlay drops discovery sources."),
  copilot: { level: "native", via: "`COPILOT_SKILLS_DIRS`, after the person's own value" },
  devin: daexSkills(DEVIN_NO_SKILL_ROOT),
  antigravity: daexSkills(ANTIGRAVITY_NO_SKILL_ROOT),
};


export const PROVIDER_PROFILES: Readonly<Record<ProviderId, ProviderSurfaceProfile>> = {
  claude: {
    chat: {
      skills: CHAT_SKILLS.claude,
      steer: {
        inline: { level: "native", via: "the Agent SDK folds the message into the live query", attachments: true },
        interrupt: { level: "native", via: "Agent SDK interrupt, then the message as the next turn", continuesTurn: false },
        queueReorder: DAEX_QUEUE,
        liveRedirect: { level: "native", via: "inline into the live query (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "Agent SDK `stopTask` per task, or a query reset" },
        keepQueue: { level: "native", via: "Agent SDK interrupt with `cancelQueued: false`" },
        perTask: { level: "native", via: "Agent SDK `stopTask`" },
      },
      // `active_goal` messages are unreliable, so DAEX also reads the `/goal`
      // it sends and settles the goal when a turn completes with it set.
      goals: {
        level: "native",
        via: "Claude Code's `/goal` loop (`active_goal`), tracked by DAEX from the command it sends",
        edit: true,
        pauseResume: false,
        clear: true,
        markOutcome: false,
        betweenTurns: true,
        status: "reported",
      },
      // Five task kinds (Task tool / background / local workflow / cron / other)
      // consolidate into one list with badges. Full transcript via the SDK's
      // getSubagentMessages (per-subagent JSONL in the session store). DAEX
      // "teammates" are a separate teams concept on their own surface.
      subagents: {
        level: "native",
        via: "Agent SDK task events and per-subagent JSONL",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["tokens", "toolUses", "durationMs", "model"],
        kinds: ["subagent", "background", "local_workflow", "cron", "other"],
        hasRichMetadata: false,
      },
      compaction: { level: "native", via: "`/compact` through the Agent SDK", dependsOnChat: false },
      rewind: { level: "native", via: "Agent SDK `rewindFiles`" },
      mcp: {
        level: "enforced",
        mechanism: "Agent SDK option strictMcpConfig",
        residual: null,
        delivery: "Agent SDK option mcpServers (programmatic, additive to the user's own config)",
        // `disallowedTools` removes a tool from the model's context. There is no
        // matching "only these" switch for one server: hiding every tool not
        // named needs the server's tool list, which DAEX does not have at launch.
        toolFilters: {
          allowedTools: false,
          disallowedTools: true,
          mechanism: "Agent SDK option disallowedTools: mcp__<server>__<tool>",
        },
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.claude, skills: CLI_SKILLS.claude,
      turnState: { level: "native", via: "Claude Code hooks DAEX installs (turn, needs-input, subagent count)" },
      mcpAtLaunch: TRACKED_CLI_MCP,
      goals: TUI_GOALS,
    },
  },
  codex: {
    chat: {
      skills: CHAT_SKILLS.codex,
      steer: {
        inline: { level: "native", via: "app-server `turn/steer` into the running turn", attachments: true },
        interrupt: none("The app-server has no interrupt-and-resend."),
        queueReorder: none("Codex keeps follow-ups in its app-server queue, keyed by message id, with no move operation."),
        liveRedirect: { level: "native", via: "`turn/steer` (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "`thread/backgroundTerminals/clean`" },
        keepQueue: { level: "native", via: "the app-server keeps its queue across an interrupt" },
        perTask: none("Codex has no per-subagent or per-terminal stop."),
      },
      goals: {
        level: "native",
        via: "app-server `thread/goal/set`, `thread/goal/get`, `thread/goal/clear`",
        edit: true,
        pauseResume: true,
        clear: true,
        markOutcome: true,
        betweenTurns: false,
        status: "reported",
      },
      // Reference implementation: full child threads + rich per-agent
      // metadata (model, reasoning effort, role) via `thread/turns/list`.
      subagents: {
        level: "native",
        via: "app-server child threads",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["tokens", "toolUses", "durationMs", "model", "reasoningEffort", "role"],
        kinds: ["subagent"],
        hasRichMetadata: true,
      },
      compaction: { level: "native", via: "app-server `thread/compact/start`", dependsOnChat: false },
      rewind: { level: "partial", via: "thread rollback", gap: "Only the latest user message can be rewound." },
      mcp: {
        level: "best-effort",
        mechanism: "thread config overlay: mcp_servers.<name>.enabled = false per configured server",
        residual:
          "Codex merges the thread `config` overlay into config.toml rather than replacing it, so "
          + "there is no 'load nothing' switch — DAEX enumerates config.toml's mcp_servers table and "
          + "disables each entry. A server contributed by a Codex *plugin* never appears in that table "
          + "and cannot be enumerated, so it survives strict mode.",
        delivery: "thread config overlay: mcp_servers.<name> with enabled = true",
        // Codex's `mcp_servers` table has exactly two forms, `command` and `url`,
        // and the `url` form is streamable HTTP. There is no `sse` variant, so an
        // SSE server would be dialed as HTTP.
        unsupportedTransports: ["sse"],
        toolFilters: {
          allowedTools: true,
          disallowedTools: true,
          mechanism: "thread config overlay: mcp_servers.<name>.enabled_tools / disabled_tools",
        },
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.codex, skills: CLI_SKILLS.codex,
      turnState: { level: "native", via: "Codex OSC 7501 state" },
      mcpAtLaunch: TRACKED_CLI_MCP,
      goals: TUI_GOALS,
    },
  },
  cursor: {
    chat: {
      skills: CHAT_SKILLS.cursor,
      steer: {
        // `Run.steer()` takes text only. Since SDK 1.5.2 it steers a Cursor
        // Cloud run too (`client.steerRun`, by the run's id); the account
        // decides whether cloud steering is on.
        inline: {
          level: "partial",
          via: "@cursor/sdk `Run.steer()` into the live run, local or Cursor Cloud (`steerRun`)",
          gap:
            "On Cursor Cloud an account without cloud steering (`FeatureUnavailableError`) refuses, and the message "
            + "is sent after the turn with a notice; a steer the server turns into a follow-up run is cancelled and "
            + "sent after the turn the same way. The cloud path is not yet checked against a live cloud run.",
          attachments: false,
        },
        interrupt: { level: "daex", via: "cancel the run, resend on the same agent thread", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        liveRedirect: { level: "native", via: "interrupt-and-resend, which works on cloud runs too (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: { level: "daex", via: "DAEX holds the staged queue" },
        perTask: NO_PER_TASK_STOP,
      },
      goals: none("The Cursor SDK has no goal mechanism; DAEX has no goal engine of its own yet."),
      // The SDK surfaces only a delegation lifecycle: the subagent's interior
      // is one parent `Agent` tool call, so there is no child transcript.
      subagents: {
        level: "partial",
        via: "the SDK's delegation lifecycle",
        gap: "No child transcript: the subagent runs inside one parent tool call.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: { level: "native", via: "`/compact` on a local chat (not Cursor Cloud)", dependsOnChat: true },
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "local.settingSources with the project and plugin layers dropped",
        residual:
          "The Cursor SDK derives includeProjectMcp/includePluginMcp from settingSources, so dropping "
          + "those layers drops their servers. The `user` layer must stay — DAEX's own preToolUse "
          + "tool-gate hook is a user-layer artifact (~/.cursor/hooks.json) — so user-level MCP servers "
          + "still load.",
        delivery: "Cursor SDK inline mcpServers keyed by name",
      },
    },
    cli: { signIn: CLI_SIGN_IN.cursor, skills: CLI_SKILLS.cursor, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  droid: {
    chat: {
      skills: CHAT_SKILLS.droid,
      steer: {
        inline: none("The Droid SDK has no mid-turn message call; a message waits for the turn to end."),
        interrupt: none("Not offered: DAEX has no interrupt-and-resend path for Droid."),
        queueReorder: DAEX_QUEUE,
        liveRedirect: QUEUE_ONLY_NO_REDIRECT,
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: { level: "daex", via: "DAEX holds the staged queue" },
        perTask: {
          level: "partial",
          via: "daemon `killWorkerSession` for one AGI mission worker",
          gap: "Only mission workers; the agent-team helpers the model starts with its own tools have no client stop. Not yet checked live.",
        },
      },
      goals: none("Droid has no goal mechanism; DAEX has no goal engine of its own yet."),
      // Workers only spawn in AGI orchestrator mode. Their lifecycle
      // (mission_worker_started/completed) maps to subagent events; there is
      // no inline per-worker transcript (it would need an out-of-band resume).
      subagents: {
        level: "partial",
        via: "AGI mission worker events",
        gap: "Workers exist only in AGI mode and have no inline transcript.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs", "exitCode", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: none("Droid has no manual compact."),
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "session-scoped toggleMcpTool over the live MCP tool list",
        residual:
          "Droid has no config-level MCP switch, so DAEX disables non-DAEX MCP tools per session after "
          + "the server list is live. A server whose tools appear only after the first disable pass is "
          + "not covered until the next turn.",
        delivery: "session mcpServers list supplied at session initialization",
      },
    },
    cli: { signIn: CLI_SIGN_IN.droid, skills: CLI_SKILLS.droid, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  opencode: {
    chat: {
      skills: CHAT_SKILLS.opencode,
      steer: {
        inline: { level: "native", via: "session inbox `delivery: \"steer\"`, delivered at the next step boundary", attachments: true },
        interrupt: none("OpenCode has no interrupt-and-resend."),
        queueReorder: none("OpenCode keeps staged messages in its own inbox, with no move operation."),
        liveRedirect: { level: "native", via: "inbox steer inside the running execution (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "stops child sessions and kills background shells" },
        keepQueue: { level: "native", via: "the inbox keeps staged messages" },
        perTask: {
          level: "native",
          via: "cancel a child's subagent job (`experimental.job.cancel`, else interrupt the child session), or kill one background shell",
        },
      },
      goals: {
        level: "partial",
        via: "OpenCode's `/goal <objective>|pause|resume|clear` command (`client.session.command`)",
        gap: "Needs OpenCode to list the `goal` command; it sends no goal status to DAEX, so the card shows what DAEX sent.",
        edit: true,
        pauseResume: true,
        clear: true,
        ...SENT_GOAL,
      },
      // Each child session is a real session, so session.messages returns the
      // full child transcript; per-child usage is summed from its messages.
      subagents: {
        level: "native",
        via: "child sessions",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["diffSummary", "tokens", "cost", "durationMs", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: { level: "native", via: "`/compact` when the server lists it", dependsOnChat: true },
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "dedicated server with DAEX-authored config + OPENCODE_DISABLE_PROJECT_CONFIG=1",
        residual:
          "The project config layer is disabled and the config is DAEX-authored, but the dedicated "
          + "server still resolves the user's global OpenCode config directory for auth.",
        delivery: "dedicated server config `mcp` entries",
      },
    },
    cli: { signIn: CLI_SIGN_IN.opencode, skills: CLI_SKILLS.opencode, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  pi: {
    chat: {
      skills: CHAT_SKILLS.pi,
      steer: {
        inline: { level: "native", via: "Pi SDK `steer` joins the running turn", attachments: true },
        interrupt: none("Not offered: Pi drops staged messages on interrupt."),
        queueReorder: DAEX_QUEUE,
        // The mid-turn steer, the CTO's tool leases (`piMcpInitWithRegistry`)
        // and the quick-reply wrap are all wired; the live check is not done.
        liveRedirect: none("Steers in a plain chat, but has not passed the live check as the CTO; it could not be signed in to test."),
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: DROPS_QUEUE_ON_STOP,
        perTask: NO_PER_TASK_STOP,
      },
      goals: none("Pi has no goal mechanism; DAEX has no goal engine of its own yet."),
      // Pi's runtime carries turn-scoped state only: no subagent, background
      // task or remote-run tracking of any kind.
      subagents: none("Pi has no native subagent tool; DAEX child chats stand in for one."),
      compaction: { level: "native", via: "Pi SDK compact", dependsOnChat: false },
      rewind: NO_REWIND,
      mcp: {
        level: "unsupported",
        mechanism: "none — the Pi SDK exposes no MCP configuration",
        residual: null,
        delivery: "none — the Pi SDK exposes no MCP configuration",
      },
    },
    cli: { signIn: CLI_SIGN_IN.pi, skills: CLI_SKILLS.pi, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  muse: {
    chat: {
      skills: CHAT_SKILLS.muse,
      steer: {
        inline: { level: "native", via: "MSP `turn/steer` joins the live turn", attachments: true },
        interrupt: { level: "daex", via: "`turn/interrupt`, then a fresh turn", continuesTurn: true },
        queueReorder: none("Muse keeps staged messages in its host queue (`turn/unqueue`), with no move operation."),
        // The mid-turn steer, the CTO's tool leases (`museMcpServersFor`) and
        // the quick-reply wrap are all wired; the live check is not done.
        liveRedirect: none("Steers in a plain chat, but has not passed the live check as the CTO; it could not be signed in to test."),
      },
      stop: {
        background: { level: "native", via: "MSP `task/*`" },
        keepQueue: { level: "native", via: "the host queue survives an interrupt" },
        perTask: { level: "native", via: "MSP `task/stop` and `subagent/stop`" },
      },
      // MSP admits goal commands while a turn runs, and `session/goalChanged`
      // carries the whole goal block back (status, percent, current work).
      goals: {
        level: "native",
        via: "MSP `goal/set`, `goal/edit`, `goal/pause`, `goal/resume`, `goal/clear` and `session/goalChanged`",
        edit: true,
        pauseResume: true,
        clear: true,
        markOutcome: false,
        betweenTurns: false,
        status: "reported",
      },
      // Each subagent runs in its own child session, read without attaching
      // (`session/read`, `view/page`), so takeover shows its full transcript.
      // `subagent/sendMessage` / `followupTask` back the composer there.
      subagents: {
        level: "native",
        via: "MSP `subagent` and `workflow` items",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["tokens", "durationMs", "role"],
        kinds: ["subagent", "local_workflow"],
        hasRichMetadata: false,
        canMessage: true,
      },
      compaction: {
        level: "partial",
        via: "`/compact` → MSP `session/compact`",
        gap: "The context meter's Compact control is not offered for Muse yet; type `/compact`.",
        dependsOnChat: false,
      },
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — MSP adds per-session servers but has no switch to drop the user's own",
        residual:
          "Muse merges session/start `config.mcpServers` with the servers in ~/.config/muse and a "
          + "trusted workspace's `.mcp.json`. There is no per-session switch to turn those off, so "
          + "strict mode cannot remove them.",
        delivery: "MSP session/start `config.mcpServers` (granted `sessionMcp` capability)",
        // SessionMcpServerConfig has exactly `stdio` and `streamableHttp`.
        unsupportedTransports: ["sse"],
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.muse, skills: CLI_SKILLS.muse,
      turnState: HEURISTIC_TURN_STATE,
      mcpAtLaunch: { level: "native", via: "`muse --mcp-config` flags (`museMcpServerConfigFlags`)" },
      goals: TUI_GOALS,
    },
  },
  qwen: {
    chat: {
      skills: CHAT_SKILLS.qwen,
      steer: { inline: ACP_NO_INLINE, interrupt: ACP_INTERRUPT_UNCHECKED, queueReorder: DAEX_QUEUE, liveRedirect: QUEUE_ONLY_NO_REDIRECT },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: {
        level: "partial",
        via: "Qwen's ACP `goal` command (`<objective>|pause|resume|clear`)",
        gap: "`qwen/notify/session/goal-changed` carries only the session id, so DAEX shows what it sent, not Qwen's status.",
        edit: true,
        pauseResume: true,
        clear: true,
        ...SENT_GOAL,
      },
      subagents: NO_SUBAGENT_EVENTS,
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Qwen's own",
        residual:
          "The servers in Qwen's own settings.json (user and project `.qwen/`) also load, and a "
          + "same-named one there may win over the caller's, so strict mode cannot remove them.",
        // Qwen 0.28.7 advertises `mcpCapabilities: { http, sse }`; the session
        // keeps only the transports the running build advertises.
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Qwen's initialize)",
      },
    },
    cli: { signIn: CLI_SIGN_IN.qwen, skills: CLI_SKILLS.qwen, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  kimi: {
    chat: {
      skills: CHAT_SKILLS.kimi,
      steer: {
        inline: ACP_NO_INLINE,
        interrupt: { level: "daex", via: "`session/cancel`, then the message as the next turn", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("Interrupt-and-resend works in a plain chat, but Kimi has not passed the live check as the CTO."),
      },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: none("Kimi has no goal mode; its `write-goal` skill only drafts one."),
      subagents: NO_SUBAGENT_EVENTS,
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Kimi's own",
        residual:
          "The servers in Kimi's own mcp.json (user and project) also load, and a same-named one "
          + "there wins, so strict mode cannot remove them.",
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Kimi's initialize)",
      },
    },
    cli: { signIn: CLI_SIGN_IN.kimi, skills: CLI_SKILLS.kimi, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  grok: {
    chat: {
      skills: CHAT_SKILLS.grok,
      steer: {
        // Grok's TUI "interject", over an ACP extension Grok does not
        // advertise (`grok.ts` `midTurnMessage`).
        inline: {
          level: "partial",
          via: "Grok's undocumented `_x.ai/interject { sessionId, text }`, delivered at the turn's next safe point",
          gap:
            "Undocumented and not advertised; the shape is read from Grok 1.0.92's own answers, not checked in a live "
            + "turn. Any error sends the message after the turn instead (\"method not found\" stops the tries for the "
            + "chat). Grok turns an interjection that arrives as the turn ends into its own queued turn, which DAEX "
            + "does not follow.",
          attachments: false,
        },
        interrupt: ACP_INTERRUPT_UNCHECKED,
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("The inline steer has not passed a live check, let alone one as the CTO."),
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: DROPS_QUEUE_ON_STOP,
        perTask: {
          level: "partial",
          via: "Grok's undocumented `_x.ai/subagent/cancel { sessionId, subagentId }` (`grok.ts` `subagentStop`)",
          gap: "Undocumented; the answer shape is read from Grok 1.0.92 with an unknown id, not checked against a live subagent.",
        },
      },
      goals: {
        level: "partial",
        via: "Grok's ACP `goal` command (`<objective>|pause|resume|clear`)",
        gap: "Only when goal mode is on for the session; Grok reports no goal status over ACP, so the card shows what DAEX sent.",
        edit: true,
        pauseResume: true,
        clear: true,
        ...SENT_GOAL,
      },
      subagents: {
        level: "partial",
        via: "Grok's ACP `subagent_spawned` / `subagent_finished` updates (`grokTelemetry.ts`); Stop is `_x.ai/subagent/cancel`",
        gap: "No child transcript, and no message from DAEX: Grok has no client call to message a subagent (`_x.ai/subagent/message` is \"method not found\").",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["tokens", "durationMs", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Grok's own",
        residual:
          "The `[mcp_servers]` in Grok's own config.toml (GROK_HOME and the project `.grok/`) also "
          + "load, and a same-named one there may win over the caller's, so strict mode cannot remove them.",
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Grok's initialize)",
      },
    },
    cli: { signIn: CLI_SIGN_IN.grok, skills: CLI_SKILLS.grok, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  copilot: {
    chat: {
      skills: CHAT_SKILLS.copilot,
      steer: {
        inline: { level: "native", via: "`session.send` with `mode: \"immediate\"`", attachments: true },
        interrupt: none("Not offered: DAEX has no interrupt-and-resend path for Copilot."),
        queueReorder: DAEX_QUEUE,
        liveRedirect: { level: "native", via: "`session.send` immediate (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: DROPS_QUEUE_ON_STOP,
        perTask: { level: "native", via: "Copilot SDK `session.rpc.tasks.cancel`, the task found by id or tool call id in `tasks.list`" },
      },
      // Copilot's `/goal` runs the turn in Autopilot; `session.task_complete`
      // (with its blocker) says reached or blocked.
      goals: {
        level: "native",
        via: "Copilot's `/goal` in Autopilot, settled by `session.task_complete`",
        edit: true,
        pauseResume: false,
        clear: true,
        markOutcome: false,
        betweenTurns: true,
        status: "reported",
      },
      subagents: {
        level: "partial",
        via: "Copilot SDK `subagent.started` / `subagent.completed` / `subagent.failed` events; Stop and Message are `tasks.cancel` / `tasks.sendMessage`",
        gap: "No child transcript. Stop and Message are not yet checked against a live Copilot subagent.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs"],
        kinds: ["subagent"],
        hasRichMetadata: false,
        canMessage: true,
      },
      compaction: { level: "native", via: "Copilot SDK compact", dependsOnChat: false },
      rewind: { level: "native", via: "Copilot SDK file-change snapshots (`trackFileChanges`)" },
      mcp: {
        level: "best-effort",
        mechanism: "none — DAEX does not turn off Copilot's config discovery for strict mode",
        residual:
          "Copilot loads the servers in its own mcp-config.json and the workspace `.mcp.json` beside "
          + "the caller's (config discovery stays on for an interactive chat), so strict mode cannot "
          + "remove them.",
        delivery: "Copilot SDK session `mcpServers` (stdio, HTTP and SSE)",
      },
    },
    cli: { signIn: CLI_SIGN_IN.copilot, skills: CLI_SKILLS.copilot, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: TRACKED_CLI_MCP, goals: TUI_GOALS },
  },
  devin: {
    chat: {
      skills: CHAT_SKILLS.devin,
      steer: {
        // Devin's ACP server advertises `cognition.ai/midTurnPrompts`; its own
        // SDK sends a mid-turn message as a concurrent `session/prompt`
        // (`devin.ts` `midTurnMessage`).
        inline: {
          level: "partial",
          via: "a concurrent `session/prompt` that Devin folds into the running turn, sent only when `initialize` advertises `cognition.ai/midTurnPrompts`",
          gap:
            "Not yet checked against a signed-in live turn. Devin Cloud chats, and builds that do not advertise it, "
            + "send the message after the turn with a notice; so does a mid-turn prompt Devin refuses.",
          attachments: true,
        },
        interrupt: ACP_INTERRUPT_UNCHECKED,
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("The inline steer has not passed a live check, let alone one as the CTO."),
      },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: {
        level: "partial",
        via: "Devin's ACP `goal` command (`<objective>|resume|clear`)",
        gap: "No pause (Devin's `/goal resume` follows an interrupt), not on prompt-based plans, and no goal status over ACP.",
        edit: true,
        pauseResume: false,
        clear: true,
        ...SENT_GOAL,
      },
      subagents: NO_SUBAGENT_EVENTS,
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Devin's own",
        residual:
          "The servers in Devin's own MCP config (its config dir and the project `.devin/`) also load, "
          + "and a same-named one there may win over the caller's, so strict mode cannot remove them. "
          + "A Devin Cloud chat gets no MCP servers: its relay has no MCP injection.",
        delivery: "ACP session/new `mcpServers` on local Devin (stdio, HTTP and SSE, all advertised in Devin's initialize)",
      },
    },
    cli: { signIn: CLI_SIGN_IN.devin, skills: CLI_SKILLS.devin, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  antigravity: {
    chat: {
      skills: CHAT_SKILLS.antigravity,
      steer: { inline: ACP_NO_INLINE, interrupt: ACP_INTERRUPT_UNCHECKED, queueReorder: DAEX_QUEUE, liveRedirect: QUEUE_ONLY_NO_REDIRECT },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: {
        level: "partial",
        via: "Antigravity's `/goal <objective>` command over ACP",
        gap: "Only setting a goal is known (no documented pause or clear form), and no goal status over ACP.",
        edit: false,
        pauseResume: false,
        clear: false,
        ...SENT_GOAL,
      },
      subagents: {
        level: "partial",
        via: "agy's conversation logs, read for `invoke_subagent` children (`antigravityChildWork.ts`)",
        gap: "Read from agy's log files, not a protocol event; no child transcript, stop or message.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Antigravity's own",
        residual:
          "The servers in Antigravity's own mcp_config.json also load, so strict mode cannot remove them.",
        // `agy acp` advertises no `mcpCapabilities`, so it takes stdio only.
        delivery: "ACP session/new `mcpServers` (stdio only)",
        unsupportedTransports: ["http", "sse"],
      },
    },
    cli: { signIn: CLI_SIGN_IN.antigravity, skills: CLI_SKILLS.antigravity, turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
};

/** The profile providers in table order (`CHAT_PROVIDER_IDS` order). */
export const PROFILE_PROVIDER_IDS = Object.keys(PROVIDER_PROFILES) as ProviderId[];

/** A per-provider table built from the profiles: how the old tables are views of them. */
export function mapProviderProfiles<T>(
  view: (profile: ProviderSurfaceProfile, provider: ProviderId) => T,
): Record<ProviderId, T> {
  const table = {} as Record<ProviderId, T>;
  for (const provider of PROFILE_PROVIDER_IDS) table[provider] = view(PROVIDER_PROFILES[provider], provider);
  return table;
}

/**
 * True when `provider` has a profile row. `hasOwnProperty`, not a bare index:
 * an inherited key ("constructor") is a string a provider field could hold.
 */
export function isProfileProvider(provider: string | null | undefined): provider is ProviderId {
  return typeof provider === "string" && Object.prototype.hasOwnProperty.call(PROVIDER_PROFILES, provider);
}

/** The key a provider string is looked up under: trimmed and lower-cased. */
function profileKey(provider: string | null | undefined): string {
  return String(provider ?? "").trim().toLowerCase();
}

const UNKNOWN = none("No capability is recorded for this provider.");

/**
 * The chat profile of a provider DAEX has no row for (a custom or future
 * provider id): every capability is `none`, so an unknown provider is never
 * offered something nobody decided it can do. Queue-only steering still works
 * (every provider can stage the next turn), on DAEX's own queue.
 */
export const UNKNOWN_PROVIDER_CHAT_PROFILE: ProviderChatProfile = {
  steer: { inline: UNKNOWN, interrupt: UNKNOWN, queueReorder: DAEX_QUEUE, liveRedirect: UNKNOWN },
  stop: { background: UNKNOWN, keepQueue: UNKNOWN, perTask: UNKNOWN },
  goals: UNKNOWN,
  subagents: UNKNOWN,
  compaction: UNKNOWN,
  rewind: UNKNOWN,
  mcp: {
    level: "unsupported",
    mechanism: "none — no MCP decision is recorded for this provider",
    residual: null,
    delivery: "none — no MCP decision is recorded for this provider",
  },
  skills: UNKNOWN,
};

/** The chat profile for a provider string; the all-`none` profile for one with no row. */
export function chatProfileFor(provider: string | null | undefined): ProviderChatProfile {
  const key = profileKey(provider);
  return isProfileProvider(key) ? PROVIDER_PROFILES[key].chat : UNKNOWN_PROVIDER_CHAT_PROFILE;
}

/** The CLI profile for a provider string, or null when it has no row. */
export function cliProfileFor(provider: string | null | undefined): ProviderCliProfile | null {
  const key = profileKey(provider);
  return isProfileProvider(key) ? PROVIDER_PROFILES[key].cli : null;
}

// ── Usage-limit auto-continue ────────────────────────────────────────

/**
 * Whether a chat that hits a provider usage limit continues on its own once
 * the limit lifts (`shared/chatAutoResume.ts` arms it; `usageLimitResetAtMs`
 * in agentChatService reads the reset). `native`: the provider publishes when
 * it lifts. A separate table from the profiles above, with the same rules: a
 * row per provider, no optional field, "not supported" written down.
 */
export const PROVIDER_USAGE_LIMIT_RESUME: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "the rate-limit event's `resetsAt` (Claude's plan quota)" },
  codex: { level: "native", via: "`account/rateLimits` `resetsAt`" },
  cursor: none("Cursor reports no reset time for a usage limit."),
  droid: none("Droid reports no reset time for a usage limit."),
  opencode: {
    level: "partial",
    via: "the typed limit's `retryAfterMs` (OpenCode 2.4.2, `openCodeUsageLimit`)",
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

// ── Shell password prompts, rate-limit recovery, Auto tiers ──────────
//
// Separate tables like the one above, with the same rules: a row per
// provider, no optional field, "not supported" written down. They describe
// the chat surface. On the CLI surface every provider's own program runs in a
// DAEX terminal, so the person answers a password prompt in that terminal and
// sees the CLI's own rate-limit and Auto handling there; DAEX adds nothing.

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

const NO_RATE_LIMIT_RECOVERY = none(
  "Has no switch to another model when a request hits a rate limit; the turn ends with the limit (DAEX can continue on another signed-in account).",
);

/** A request that hits a rate limit continues on another model, after the person agrees. */
export const PROVIDER_RATE_LIMIT_RECOVERY: Readonly<Record<ProviderId, Support>> = {
  claude: NO_RATE_LIMIT_RECOVERY,
  codex: NO_RATE_LIMIT_RECOVERY,
  cursor: NO_RATE_LIMIT_RECOVERY,
  droid: NO_RATE_LIMIT_RECOVERY,
  opencode: NO_RATE_LIMIT_RECOVERY,
  pi: NO_RATE_LIMIT_RECOVERY,
  muse: NO_RATE_LIMIT_RECOVERY,
  qwen: NO_RATE_LIMIT_RECOVERY,
  kimi: NO_RATE_LIMIT_RECOVERY,
  grok: NO_RATE_LIMIT_RECOVERY,
  copilot: {
    level: "native",
    via: "Copilot SDK `onAutoModeSwitchRequest` with `autoModeRecovery` (the running turn continues on Auto) where the runtime acknowledges `capabilities.ui.autoModeRecovery`, else the older switch for the next messages. DAEX never answers `yes_always`, which would set Copilot's own `continueOnAutoMode`.",
  },
  devin: NO_RATE_LIMIT_RECOVERY,
  antigravity: NO_RATE_LIMIT_RECOVERY,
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
    gap: "High and Max depend on the Copilot plan (a refused tier is shown disabled with Copilot's reason) and run several billed passes per message. The API is experimental in SDK 2.0.4. The phone offers Standard and Intelligence only.",
  },
  devin: NO_AUTO_TIERS,
  antigravity: NO_AUTO_TIERS,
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
  pi: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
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
      "Qwen 0.28.7 hosts apps for its own serve daemon: ACP has no method to read a `ui://` page, and `qwen/session/mcp-app/call` needs the private parent secret Qwen's own bridge holds. DAEX does not send `qwen.mcpAppHost`.",
    ),
  },
  kimi: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
  grok: { generated: DAEX_MEDIA_DETECTOR, mcpApps: NO_MCP_APPS },
  copilot: {
    generated: {
      level: "partial",
      via: "the result of a media-making tool that names its saved files",
      gap: "Copilot's own image generation (`tools.imageGeneration`) is off: DAEX does not turn it on.",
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
  const key = profileKey(provider);
  if (!isProfileProvider(key)) return false;
  const level = PROVIDER_MEDIA[key].generated.level;
  return level === "daex" || level === "partial";
}
