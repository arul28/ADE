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
   * Pause, resume and clear still work while a turn runs, through the
   * provider's own goal control call (Qwen's `goal/control`); setting or
   * editing the objective waits as `betweenTurns` says.
   */
  controlsDuringTurn?: boolean;
  /**
   * `reported`: the provider sends the goal's status back. `sent`: it does
   * not, so DAEX records what it sent and the card says status isn't reported.
   */
  status: "reported" | "sent";
  /**
   * The provider has no goal call or `/goal` command: its model owns the goal
   * through its own goal tools (Cursor's `create_goal` / `update_goal`), so
   * every change is a prompt asking the model to make it
   * (`goalRequestPrompt`). Until the provider reports a goal back, the record
   * is what DAEX sent.
   */
  askModel?: boolean;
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
/**
 * A Stop that keeps DAEX's staged queue on an agent whose own stop never sees
 * it (Pi and the ACP agents): the queue stays, and the stopped turn's end runs
 * it next, as it runs it after any turn.
 */
const DAEX_KEEPS_QUEUE_ON_STOP = {
  level: "daex",
  via: "DAEX holds the staged queue, so the stop leaves it, and the stopped turn's end runs it next",
} as const;
const NO_BACKGROUND_STOP = none("Exposes no way to stop background work its agent started.");
const NO_PER_TASK_STOP = none("Has no call to stop one background task or subagent.");
/** A goal engine that is a `/goal …` message and reports nothing back. */
const SENT_GOAL = { markOutcome: false, betweenTurns: true, status: "sent" } as const;
const ACP_COMPACTION = none("No manual compact over ACP; DAEX only shows the auto-compaction the agent reports.");
/**
 * The agent's own `compact` slash command over ACP: the Compact control sends
 * `/compact` as the prompt, which the agent runs as its command. Offered on a
 * chat whose `available_commands_update` lists it.
 */
const acpSlashCompaction = (seen: string) => ({
  level: "native",
  via: `the agent's \`/compact\` command over ACP, when the chat lists it (${seen})`,
  dependsOnChat: true,
}) as const;
/**
 * DAEX's files-only rewind (`rewindFilesOnly`), for an agent that cannot go
 * back in its own conversation: the files the chat's turns changed from the
 * message on go back to their state at each turn's start, leaving any it
 * cannot restore safely, and the agent keeps every message. The dialog and
 * the notice say so. `why` names what the agent lacks; `more` adds a limit.
 */
const filesOnlyRewind = (why: string, more?: string) => ({
  level: "partial",
  via: "DAEX restores the files from each turn's starting commit (`rewindFilesOnly`), leaving any it cannot restore safely",
  gap: `Files only: ${why}, so the agent still remembers the messages after the one rewound to. The dialog and the notice say so.${more ? ` ${more}` : ""}`,
}) as const;
const HEURISTIC_TURN_STATE = {
  level: "partial",
  via: "the terminal screen",
  gap: "The CLI gives no turn signal, so working, idle and needs-input are guessed from its output.",
} as const;
/** A CLI whose binary reports its main turn over OSC 7501 (`VENDOR_OSC_TURN_CLIS`); `how` says what turns it on. */
const vendorOscTurnState = (how: string) => ({
  level: "partial",
  via: `its own OSC 7501 reports (working, done, error, and blocked on an approval, a question or a sign-in), ${how}`,
  gap: "Read from the pinned binary and not yet checked in a live turn; until the first report (or on a build that sends none) the screen guess stays.",
}) as const;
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
  cursor: {
    level: "daex",
    via: "`cursor-agent status --format json` before launch (one spawn of DAEX's pinned copy, a sign-in kept ten minutes; `CURSOR_API_KEY` counts), then its signed-out screen (\"Press any key to log in\")",
  },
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
/**
 * A CLI with no MCP launch flag that takes the registry's secret-free servers
 * through its own project MCP file in the lane (`laneMcpConfigFile.ts`).
 */
const laneFileCliMcp = (file: string, why: string) => ({
  level: "partial",
  via: `registry servers that need no secret, added to the lane's \`${file}\` before the CLI starts (\`syncLaneTerminalMcp\`); add-only, kept out of Git`,
  gap: `${why} A server with headers, a key in its URL, env beyond PATH or a secret argument is left to the CLI's own config: the file is read by every run in the lane (a DAEX chat there, the person's own), which has no terminal env to fill a \`\${VAR}\`. A committed or unreadable file is left alone. Not yet checked in a live TUI.`,
}) as const;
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
const MUSE_CHAT_NO_SKILL_ROOT = "Muse 1.4.25 reads skills from its user, project, built-in and plugin sources, and MSP has no per-session skill folder. Its experimental `skillProvider` capability (the client serves the catalog: `skillProvider/list`, `get` and `readResource`, plus `skillProvider/updated`) is off in the shipped build: the host honours it only with Muse's internal `MUSE_EXPERIMENTAL_SKILL_PROVIDER` gate on, so DAEX does not turn it on.";
const DEVIN_NO_SKILL_ROOT = "The Devin 3000.15 CLI reads the lane's `.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, its plugins and its own folders; no flag or env adds a folder to the TUI (only ACP's `additionalDirectories` does, which chats use), and `--config` replaces the whole user config.";
const KIMI_CHAT_NO_SKILL_ROOT = "Kimi 2.8.1's ACP `additionalDirectories` are the session's only (`mergeAdditionalDirs`), and its project skill source scans just the main folder and the saved workspace folders (`sharedAdditionalDirs`: `.kimi-code/local.toml` and its `projects.json`). `kimi acp` takes no `--skills-dir`, and the rest (`extra_skill_dirs` in `config.toml`, plugins, the saved folders) live in the person's own Kimi home or project.";
const DROID_NO_SKILL_ROOT ="Droid 1.23 reads `.factory/skills` and its plugins; its `--settings` file has no skill-folder key, and `droid plugin install` writes its config.";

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
  muse: daexSkills(MUSE_CHAT_NO_SKILL_ROOT),
  qwen: { level: "native", via: "`skills.directories` in DAEX's system-defaults file (`QWEN_CODE_SYSTEM_DEFAULTS_PATH`); `/daex-*` runs natively when Qwen lists it as a command" },
  kimi: daexSkills(KIMI_CHAT_NO_SKILL_ROOT),
  grok: {
    level: "partial",
    via: "ACP `_meta.pluginDirs` with the bundled plugin root; `/daex-*` runs as the plugin's command when Grok lists it",
    gap: "Not yet checked live: the plugin's skill names and their command spelling come from Grok 1.0.92's docs.",
  },
  copilot: { level: "native", via: "SDK `skillDirectories` with the bundled roots" },
  devin: {
    level: "partial",
    via: "ACP `session/new` `additionalDirectories` with the lane's skill shim, whose `.agents/skills` Devin loads and lists as `/<name>` commands",
    gap: "Only a session DAEX creates gets the folder (whether `session/load` keeps it is unchecked), and not Devin Cloud. Checked with a probe skill on 3000.15.14, not yet in a signed-in turn.",
  },
  antigravity: {
    level: "partial",
    via: "ACP `session/new` `additionalDirectories` with the lane's skill shim, whose `.agents/skills` agy loads like any workspace folder's; `/daex-*` runs as agy's own skill when its `/` menu lists it",
    gap: "Only a session DAEX creates gets the folder, and a chat joining a lane process another chat started without it may not; not yet checked live.",
  },
};

/** The `cli.skills` row of each provider (`ProviderCliProfile.skills`). */
const CLI_SKILLS: Readonly<Record<ProviderId, Support>> = {
  claude: { level: "native", via: "`--plugin-dir` with the bundled root, added at the PTY boundary" },
  codex: daexSkills("Codex 0.172 has no flag or `-c` key that adds a skill folder (`skills.config` only switches found skills). `--remote` attaches the TUI only to a long-lived app-server (`app-server daemon`, a ws or unix socket): `skills/extraRoots/set` there is global to that daemon, which the person's own Codex clients share, and the terminal would die with it."),
  cursor: { level: "native", via: "`--add-dir` with the lane's skill shim (`.agents/skills`), the folder its chats get" },
  droid: daexSkills(DROID_NO_SKILL_ROOT),
  opencode: { level: "native", via: "the `skills` key of DAEX's OpenCode server, which the terminal attaches to" },
  pi: { level: "native", via: "`--skill <root>` per bundled root, beside Pi's own discovery" },
  muse: daexSkills(MUSE_NO_SKILL_ROOT),
  qwen: { level: "native", via: "`QWEN_CODE_SYSTEM_DEFAULTS_PATH`, the defaults file its chats get (`skills.directories`)" },
  kimi: {
    level: "partial",
    via: "`--skills-dir` with Kimi's own project and user skill folders, then the bundled roots",
    gap: "The flag replaces Kimi's own discovery: its project skills rank like user skills, and a skill folder made mid-session is not watched. A launch that passes its own `--skills-dir` gets none. `--add-dir` is no way out in 2.8.1: its folders are the session's only (`mergeAdditionalDirs`), the skill catalog scans just the saved workspace folders (`sharedAdditionalDirs`), and an added folder joins the trust check.",
  },
  grok: daexSkills("The TUI has no `--plugin-dir` (only `grok agent … stdio` has); `[skills] paths` lives in `~/.grok/config.toml`, and the `GROK_CONFIG` overlay drops discovery sources. `--add-dir` adds no skill root: Grok 1.0.92 reads skills from the working folder up to the repo root, the home folders, `[skills] paths` and plugins only (its docs' skills page), and it refuses an added folder it does not trust."),
  copilot: { level: "native", via: "`COPILOT_SKILLS_DIRS`, after the person's own value" },
  devin: daexSkills(DEVIN_NO_SKILL_ROOT),
  antigravity: {
    level: "partial",
    via: "`--add-dir` with the lane's skill shim (`.agents/skills`), the folder its chats get",
    gap: "Not yet checked in a live TUI.",
  },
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
      // it sends and settles the goal when a turn completes with it set. No
      // pause: Claude Code 2.1.332 has only its automatic "Goal paused" state
      // (a send resumes it) and `/goal clear`.
      goals: {
        level: "native",
        via: "Claude Code's `/goal` loop (`active_goal`), tracked by DAEX from the command it sends and from the model's own SetGoal call (a PostToolUse hook)",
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
      // `claudeHookGoalChange` in pty/cliTurnSignals.ts; display only.
      goals: {
        level: "partial",
        via: "Claude Code hooks DAEX installs: the `/goal` line in UserPromptSubmit, a PostToolUse hook on SetGoal only, and the Stop after it (the screen going quiet) for \"Goal reached\"; shown on the Work row and the terminal header",
        gap: "A goal Claude only proposed (SetGoal with ask_user) and the person approved in the TUI fires no hook, so it shows only if Claude sets it again; Claude 2.1.332 reports `active_goal` only on stream-json and in its transcript. \"Reached\" is read from a Stop and the quiet after it, since DAEX's Stop hook also fires on the stops the goal blocks; a later blocked stop puts the goal back. The row cannot change the goal.",
      },
    },
  },
  codex: {
    chat: {
      skills: CHAT_SKILLS.codex,
      steer: {
        inline: { level: "native", via: "app-server `turn/steer` into the running turn", attachments: true },
        // Like Stop's default, the redirect clears Codex's queue.
        interrupt: { level: "daex", via: "app-server `turn/interrupt`, wait for the turn to settle, then the message as the next turn on the thread", continuesTurn: true },
        queueReorder: { level: "native", via: "app-server `thread/queue/reorder` over Codex's own queue" },
        liveRedirect: { level: "native", via: "`turn/steer` (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "`thread/backgroundTerminals/clean`" },
        keepQueue: { level: "native", via: "the app-server keeps its queue across an interrupt" },
        perTask: {
          level: "native",
          via: "`turn/interrupt` on one subagent's child thread, or `thread/backgroundTerminals/terminate` for one background terminal",
        },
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
      // Codex reverts only the conversation; the files are DAEX's to restore.
      rewind: {
        level: "daex",
        via: "app-server `thread/revert` before the turn (else a fork before it) for the conversation, and DAEX restores the files from the turn's starting commit, leaving any it cannot restore safely",
      },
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
      // The Work row's line is the reply's first line from a Stop hook DAEX
      // adds and trusts as `-c` overrides (`buildCodexReplyHookConfigArgs` in
      // pty/cliTurnSignals.ts); the person's own hooks and `notify` stay.
      turnState: { level: "native", via: "Codex OSC 7501 state; the reply's line from a Stop hook DAEX adds (`last_assistant_message`)" },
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
      // @cursor/sdk 1.5.2 carries Cursor's own goals: the model's
      // `create_goal` / `update_goal` tools, a `GoalState` with its status, and
      // a local continuation once a turn ends, all behind Cursor's server gate
      // `agent_goal_continuation`. No client call sets one, and the stream
      // drops the goal tool calls, so DAEX asks the model in a prompt and reads
      // `goalState` from the agent's latest checkpoint after each local run
      // (`cursorSdkGoalFromCheckpoint`).
      goals: {
        level: "partial",
        via: "a prompt asking Cursor's model to call its `create_goal` / `update_goal` tools; status read from the local agent's checkpoint (`goalState`) after each run",
        gap:
          "Cursor offers the goal tools and keeps a goal going after a turn only when its server gate "
          + "`agent_goal_continuation` is on for the account; with it off the goal is only sent, and the chat says so. "
          + "Cursor Cloud runs report no goal status. Edit is a clear-and-create prompt (`update_goal` changes only the status). "
          + "Read from @cursor/sdk 1.5.2's bundle, not yet checked with a live goal.",
        edit: true,
        pauseResume: true,
        clear: true,
        markOutcome: false,
        betweenTurns: true,
        status: "reported",
        askModel: true,
      },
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
      // The SDK's checkpoints hold the conversation (each run's start is on
      // the run record), but 1.5.2 has no call to resume or fork an agent at
      // an earlier one: `Agent.resume` takes an agent id only.
      rewind: filesOnlyRewind(
        "Cursor SDK 1.5.2 cannot resume or fork an agent at an earlier run",
        "Cursor Cloud chats have none: they work on Cursor's computer, not in the worktree.",
      ),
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
    // Turn state stays on the screen: cursor-agent 2026.11.22's plugin hooks
    // (`beforeSubmitPrompt` / `stop`) are command hooks only, run through its
    // shell (PowerShell on Windows) and awaited, about 0.55 s per prompt and per
    // turn end on Windows, and none says "waiting on you"
    // (docs/features/terminals-and-sessions/pty-and-sessions.md).
    cli: {
      signIn: CLI_SIGN_IN.cursor,
      skills: CLI_SKILLS.cursor,
      turnState: HEURISTIC_TURN_STATE,
      // cursor-agent 2026.11.22 registers a `--plugin-dir` folder as a local
      // plugin when the signed-in profile allows user plugins (the default),
      // and starts its `.mcp.json` servers with no approval prompt.
      mcpAtLaunch: {
        level: "partial",
        via: "registry servers in a private per-terminal plugin (`--plugin-dir`, `.mcp.json`; `writeCursorMcpPlugin`), each value as `${env:…}` with the value in the terminal's env, which Cursor expands; an allow list rides as `enabledTools`",
        gap: "Read from the 2026.11.22 bundle, not yet checked in a live TUI. A server with a deny list is left to Cursor's own config (its file has no deny list), and an account whose Cursor profile turns off local plugins gets none.",
      },
      goals: TUI_GOALS,
    },
  },
  droid: {
    chat: {
      skills: CHAT_SKILLS.droid,
      steer: {
        // Droid's daemon folds a message added while it streams into the
        // running loop ("steering"; `end_of_loop` would queue it instead).
        inline: {
          level: "partial",
          via: "droid-sdk 0.11 `addUserMessage({ queuePlacement: \"end_of_turn\" })` into the running loop (worker `steer`)",
          gap: "Text only. A refusal, or a turn that ended first, stages the message for after the turn. Not yet checked in a live turn.",
          attachments: false,
        },
        interrupt: { level: "daex", via: "`interruptSession`, then the message as the next turn on the same session", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("Interrupt-and-resend works in a plain chat, but Droid has not passed the live check as the CTO."),
      },
      stop: {
        background: {
          level: "native",
          via: "droid-sdk 0.11 `killBackgroundProcess` for each process the session's `background_processes_changed` snapshots name",
        },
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
      // Both move the chat to the new Droid session they return
      // (`adoptDroidReplacementSession`).
      compaction: { level: "native", via: "`/compact` → droid-sdk 0.11 `compact()`, then the session it returns", dependsOnChat: false },
      rewind: {
        level: "partial",
        via: "droid-sdk 0.11 `getRewindInfo` / `rewind` (file snapshots, then a forked session) to the turn's prompt",
        gap: "Only turns whose prompt id the worker saw (since DAEX recorded them, and since the last compaction or rewind). Not yet checked live.",
      },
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
    cli: {
      signIn: CLI_SIGN_IN.droid,
      skills: CLI_SKILLS.droid,
      turnState: {
        level: "partial",
        via: "Droid's OSC 7501 state (`state=…[:kind=question|permission]:app=droid`), after the PTY answers its startup probe (`VENDOR_OSC_TURN_CLIS`)",
        gap: "Droid 1.23 reports only when the probe answer beats the DA1 reply (150 ms) and has no env switch; not yet checked live, and a launch where it loses keeps the screen guess.",
      },
      mcpAtLaunch: {
        level: "native",
        via: "registry servers in Droid 1.23's `--settings` overlay (`mcp.mcpServers`), a private DAEX file the launch line copies (`writeDroidLaunchSettingsWithMcp`)",
      },
      goals: TUI_GOALS,
    },
  },
  opencode: {
    chat: {
      skills: CHAT_SKILLS.opencode,
      steer: {
        inline: { level: "native", via: "session inbox `delivery: \"steer\"`, delivered at the next step boundary", attachments: true },
        // OpenCode has no interrupt-and-resend of its own, so it is DAEX's, as on Pi.
        interrupt: { level: "daex", via: "`session.interrupt`, wait for the execution to end, then the message as the next turn on the same session", continuesTurn: true },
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
      // OpenCode 2.4's goal plugin (`opencode.goal`): its RPC has only `get`,
      // so changes are its `/goal` command, which runs on the server at once.
      goals: {
        level: "partial",
        via: "OpenCode's goal plugin: `/goal <objective>|pause|resume|clear` through `client.session.command` (between turns as the chat's own `/goal` turn, during one straight to the command endpoint with `delivery: \"queue\"`); status from `rpc.call` `opencode.goal` `get` on reopen and after a gap, then its `rpc.opencode.goal.changed` event (active, paused with its reason, complete as reached, rounds as checks)",
        gap: "Read from the OpenCode 2.4.3 binary, not yet checked with a live goal. The plugin has no edit, so an edit sets a new goal and restarts its rounds. Needs the server to list the `goal` command.",
        edit: true,
        pauseResume: true,
        clear: true,
        markOutcome: false,
        betweenTurns: false,
        status: "reported",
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
      compaction: { level: "native", via: "`/compact` → the server's `session.compact` (2.4.3 lists no `compact` command)", dependsOnChat: false },
      rewind: {
        level: "partial",
        via: "OpenCode 2.4 `session.revert.stage` (files) then `commit`, to before the turn's prompt; the preview is `session.diff` from it",
        gap: "Only prompts whose message id `session.prompt` answered (not a `/command`, not a message from before DAEX recorded them). Not yet checked live.",
      },
      mcp: {
        level: "best-effort",
        mechanism: "dedicated server with DAEX-authored config + OPENCODE_DISABLE_PROJECT_CONFIG=1",
        residual:
          "The project config layer is disabled and the config is DAEX-authored, but the dedicated "
          + "server still resolves the user's global OpenCode config directory for auth.",
        delivery: "dedicated server config `mcp` entries",
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.opencode,
      skills: CLI_SKILLS.opencode,
      // The TUI is attached to DAEX's own server (`openCodeTerminal.ts`), so
      // its session's events there say where the turn is.
      turnState: {
        level: "partial",
        via: "the attached session's `session.execution.*`, `permission.asked` and `form.created` events on DAEX's OpenCode server (`openCodeEventTurnSignal`)",
        gap: "A subagent's ask (a child session) does not mark the terminal as waiting. Not yet checked in a live TUI.",
      },
      // OpenCode's MCP set is per server, and `mcp.add` is per directory (it
      // would reach the lane's chats), so a terminal with registry servers
      // attaches to the server profile keyed by that set (`openCodeProfileFor`).
      mcpAtLaunch: {
        level: "partial",
        via: "registry servers in the config of the DAEX OpenCode server the TUI attaches to, a server profile of their own (`openCodeTerminalMcpServers`), so the shared server's sessions keep their tools",
        gap: "A terminal with registry servers runs on its own `opencode serve` (shared with chats and terminals that have the same set), one more process. A server with a tool filter is left to OpenCode's own config. Not yet checked in a live TUI.",
      },
      // OpenCode 2.4's goal plugin (`opencode.goal`): `/goal` in the TUI.
      goals: {
        level: "partial",
        via: "OpenCode's goal plugin on DAEX's server: `rpc.call` `opencode.goal` `get` at attach and after a gap, then its `rpc.opencode.goal.changed` event (active, paused, complete); shown on the Work row and the terminal header",
        gap: "Read from the OpenCode 2.4.3 binary, not yet checked with a live goal. The row cannot change the goal.",
      },
    },
  },
  pi: {
    chat: {
      skills: CHAT_SKILLS.pi,
      steer: {
        inline: { level: "native", via: "Pi SDK `steer` joins the running turn", attachments: true },
        // Pi 1.7's `abort()` keeps the steers Pi still holds, so this stop,
        // like a clearing Stop, drops them first (`clearQueue()`).
        interrupt: { level: "daex", via: "Pi SDK abort, then the message as the next turn on the same session", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        // The mid-turn steer, the CTO's tool leases (`piMcpInitWithRegistry`)
        // and the quick-reply wrap are all wired; the live check is not done.
        liveRedirect: none("Steers in a plain chat, but has not passed the live check as the CTO; it could not be signed in to test."),
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        // Pi 1.7's `abort()` keeps its own held steers too (`clearQueue()`
        // returns them), so they join the next prompt; a clearing Stop drops them.
        keepQueue: DAEX_KEEPS_QUEUE_ON_STOP,
        perTask: NO_PER_TASK_STOP,
      },
      goals: none("Pi has no goal mechanism; DAEX has no goal engine of its own yet."),
      // Pi's runtime carries turn-scoped state only: no subagent, background
      // task or remote-run tracking of any kind.
      subagents: none("Pi has no native subagent tool; DAEX child chats stand in for one."),
      compaction: { level: "native", via: "Pi SDK compact", dependsOnChat: false },
      // Pi's own rewind is its session tree (`/tree`), conversation only, so
      // DAEX's Git file rewind fills the files, as for Grok.
      rewind: {
        level: "partial",
        via: "Pi's session tree: the worker's `rewind` runs `AgentSession.navigateTree` to the message's prompt on the active branch (the leaf moves to its parent, in place, no summary), then appends a `daex-rewind` custom entry so a reopened session resumes there; DAEX restores the files from the turn's starting commit, leaving any it cannot restore safely (`rewindPiChat`)",
        gap: "A message is matched to its prompt by start time and its text must agree, else the rewind is refused. Not yet checked live with a signed-in Pi.",
      },
      // Pi 1.7's built-in MCP support (`createMcpExtension`), loaded by DAEX's
      // worker as an inline extension (`piSdkWorkerMcp.ts`).
      mcp: {
        level: "best-effort",
        mechanism: "Pi's MCP config loader replaced with an empty one, so neither `~/.pi/agent/mcp.json` nor a trusted project's `.pi/mcp.json` loads",
        residual:
          "A chat that turns on the person's own Pi extensions can load one that registers servers "
          + "of its own (`pi.registerMcpServer`), and those still load.",
        delivery: "servers registered in Pi's own MCP support by DAEX's worker (stdio and streamable HTTP)",
        // Pi's MCP client has stdio and streamable HTTP; no legacy SSE.
        unsupportedTransports: ["sse"],
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.pi,
      skills: CLI_SKILLS.pi,
      turnState: {
        level: "partial",
        via: "Pi's OSC 7501 program status, turned on with `PI_PROGRAM_STATUS=1` (`VENDOR_OSC_TURN_CLIS`)",
        gap: "Pi asks no tool approvals, so `blocked` is only an extension dialog or a login. Not yet checked in a live TUI.",
      },
      // Pi 1.7 has no MCP flag, so the servers ride an extension.
      mcpAtLaunch: {
        level: "native",
        via: "a private DAEX `--extension` file that registers the registry's servers in Pi's own MCP support (`pi.registerMcpServer`, `writePiMcpExtension`); no SSE",
      },
      goals: TUI_GOALS,
    },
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
      // The meter's Compact control sends `/compact` through the chat's pin,
      // the same send a typed one takes (`runMuseControlCommand`), and Muse's
      // `compaction` item draws the divider (`museSdkEventMapper.ts`).
      compaction: {
        level: "native",
        via: "`/compact` → MSP `session/compact`",
        dependsOnChat: false,
      },
      // Muse's own rewind is the conversation only (its TUI's "Rewind
      // conversation"), so DAEX's Git file rewind fills the files, as for Grok.
      rewind: {
        level: "partial",
        via: "Muse's conversation rewind: MSP `session/rewindPoints`, `session/rewind` (`backgroundTasks: \"keep\"`), then `session/rewindAttach` to the child session it publishes, on the chat's own host, which opts into `experimentalApi` for it; DAEX restores the files from the turn's starting commit, leaving any it cannot restore safely (`rewindMuseChat`)",
        gap: "Experimental in Muse 1.4.25, so DAEX calls it only on that build (`museRewindBuildChecked`); on another the rewind says why it is off. Its points carry no turn id or time, so a message is matched by its text and its place from the newest. Checked against the 1.4.25 binary signed out (method shapes and refusals), not yet in a signed-in chat.",
      },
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
      turnState: vendorOscTurnState("once DAEX's PTY answers its `ESC ] 7501 ; ?` probe (Muse 1.4.25)"),
      mcpAtLaunch: {
        level: "partial",
        via: "registry servers as `muse -c mcpServers.<name>=…` flags (`trackedCliUserMcp.ts`, `museMcpServerConfigFlags`), fresh and resumed",
        gap: "The flags are on the command line, and Muse takes a secret only as `${VAR}`, so a registry server that needs env or carries a secret, or one that is not stdio, is left to Muse's own config.",
      },
      goals: TUI_GOALS,
    },
  },
  qwen: {
    chat: {
      skills: CHAT_SKILLS.qwen,
      steer: {
        // Qwen pulls waiting input itself (`qwen.ts` `midTurnMessage`).
        inline: {
          level: "partial",
          via: "Qwen's `craft/drainMidTurnQueue` request, answered with the message; DAEX also sends `craft/midTurnSendNow` so Qwen comes for it at once rather than at its next tool boundary",
          gap:
            "A message Qwen never comes for before the turn ends (no tool call left, or a reply it would not cut) is sent "
            + "after the turn with a notice. Read from Qwen 0.29.1's source, not yet checked in a live turn.",
          attachments: true,
        },
        // Qwen 0.29.1's `cancel` aborts the pending prompt, which answers
        // `stopReason: "cancelled"`; the message then runs as the next turn,
        // the same path Kimi's row confirms.
        interrupt: {
          level: "daex",
          via: "`session/cancel`, then the message as the next turn (Qwen 0.29.1's cancel handler aborts the prompt, which answers `cancelled`)",
          continuesTurn: true,
        },
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("The inline steer has not passed a live check, let alone one as the CTO."),
      },
      stop: {
        background: {
          level: "partial",
          via: "Qwen's own task list: `qwen/status/session/tasks`, then `qwen/control/session/task/cancel` for each running agent, shell and monitor task (`qwenStopAllBackground`)",
          gap: "Workflow runs and scheduled (cron) jobs are left running. Qwen reports no task count over ACP, so the Stop menu's job count leaves Qwen's tasks out. Read from Qwen 0.29.1's bundle, not yet checked on a live task.",
        },
        keepQueue: DAEX_KEEPS_QUEUE_ON_STOP,
        perTask: {
          level: "partial",
          via: "Qwen's `qwen/control/session/task/cancel` (`taskKind: \"agent\"`), the task found by the spawning tool call in `qwen/status/session/tasks` (`qwenSubagentStop`)",
          gap: "Only a subagent Qwen moved to its background tasks; one running inside the turn stops with the turn. Probed for the methods, not yet checked on a live subagent.",
        },
      },
      goals: {
        level: "partial",
        via: "Qwen's ACP `goal` command (`<objective>` sets or edits, between turns); pause, resume and clear go through `qwen/control/session/goal/control` and `goal/clear` at once, during a turn too (`qwenGoalControl`); its status is read back with `qwen/control/session/goal/get` on each `qwen/notify/session/goal-changed` and after a turn (`qwenGoalStatus`)",
        gap: "Setting or editing the objective waits for the turn to end. Read from Qwen 0.29.1's source, not yet checked with a live goal.",
        edit: true,
        pauseResume: true,
        clear: true,
        markOutcome: false,
        betweenTurns: true,
        controlsDuringTurn: true,
        status: "reported",
      },
      subagents: {
        level: "partial",
        via: "Qwen's `agent` tool calls (`_meta.toolName`), one row per call (`createQwenSubagentTracker`); Stop is `qwenSubagentStop`; the transcript is the agent's own JSONL, found through `qwen/status/session/agent_trace` and `qwen/status/session/agents` (`qwenSubagentTranscript`)",
        gap: "The transcript is read from a live chat only, and a subagent still running inside the turn shows one only once Qwen has listed another agent beside it; no message from DAEX. Read from Qwen 0.29.1's bundle, not yet checked on a live subagent.",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["durationMs"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: acpSlashCompaction("Qwen 0.29.1's `/compress`, listed and sent as `/compact` (`qwen.ts` `compactCommand`); the result is read from the context drop"),
      rewind: {
        level: "partial",
        via: "Qwen's file-history checkpoints: `qwen/status/session/rewind_snapshots`, then `qwen/control/session/rewind` with `rewindFiles` (`qwenRewind`, the shared ACP rewind)",
        gap: "A message matches a checkpoint by its start time; the preview shows counts, not the file names. Read from Qwen 0.29.1's bundle (unchanged from 0.28.7, where the methods were probed), not yet run on a real checkpoint.",
      },
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Qwen's own",
        residual:
          "The servers in Qwen's own settings.json (user and project `.qwen/`) and a project `.mcp.json` also load, "
          + "so strict mode cannot remove them; on a name clash the server DAEX injects wins (Qwen 0.29.1 `assembleMcpServers`).",
        // Qwen 0.29.1 advertises `mcpCapabilities: { http, sse }`; the session
        // keeps only the transports the running build advertises.
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Qwen's initialize)",
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.qwen, skills: CLI_SKILLS.qwen,
      // Qwen 0.28.7 and 0.29.1 (`useProgramStatus`) report whenever stdout is
      // a TTY: no probe and no switch, so DAEX sets nothing (`VENDOR_OSC_TURN_CLIS`).
      turnState: vendorOscTurnState("always while its output is a terminal (Qwen 0.28.7 and 0.29.1, `app=qwen-code`)"),
      mcpAtLaunch: {
        level: "native",
        via: "registry servers in a private DAEX file passed as `qwen --mcp-config <path>` (`trackedCliUserMcp.ts`), above Qwen's own settings",
      },
      goals: TUI_GOALS,
    },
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
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DAEX_KEEPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      // Kimi 2.8.1 has goals: `CreateGoal` / `GetGoal` / `UpdateGoal` /
      // `SetGoalBudget` are in its default agent's tools, which ACP sessions
      // get (`sessions.create`), and `/goal` in its TUI. Not offered, because
      // of how its ACP server (`acp-server/src/session.ts`) runs them.
      goals: none(
        "Kimi 2.8.1's goal tools load in ACP sessions, but its ACP server drops every event of a turn it did not start "
        + "(`driverFor`) and its cancel reaches only that turn: the goal's own continuation turns would run unseen and "
        + "past Stop. Pause and clear have no tool (`UpdateGoal` takes active, complete or blocked), and ACP's built-in "
        + "commands have no `/goal`.",
      ),
      subagents: {
        level: "partial",
        via: "Kimi's `Agent` and `AgentSwarm` tool calls, known by their titles (Kimi's ACP server sends no tool name), one row per call (`createKimiSubagentTracker`)",
        gap: "A swarm is one row: ACP carries no event per child. A background `Agent` row ends when its tool call does, since Kimi reports no later end over ACP. No transcript, Stop or message. Read from Kimi 2.8.1's binary, not yet checked in a signed-in turn.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: acpSlashCompaction("Kimi 2.8.1 lists `compact`; its \"Compaction completed.\" report becomes the divider"),
      rewind: filesOnlyRewind(
        "Kimi 2.8.1's ACP server has no undo (its TUI's `/undo` is not an ACP command: the server's own commands are compact, status, usage, mcp, tasks and help, and any other `/name` answers \"Unknown ACP command\")",
      ),
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Kimi's own",
        residual:
          "The servers in Kimi's own mcp.json (user and project) also load, and a same-named one "
          + "there wins, so strict mode cannot remove them.",
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Kimi's initialize)",
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.kimi,
      skills: CLI_SKILLS.kimi,
      turnState: vendorOscTurnState("with `PI_PROGRAM_STATUS=1` at launch and the probe answered (Kimi 2.8.1, `app=kimi-code`)"),
      mcpAtLaunch: laneFileCliMcp(".kimi-code/mcp.json", "Kimi 2.8.1 reads `<cwd>/.kimi-code/mcp.json` above its other MCP files and expands nothing in `env` or `headers`."),
      goals: TUI_GOALS,
    },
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
        background: {
          level: "partial",
          via: "`_x.ai/task/kill` for each command Grok reported moving to the background (`task_backgrounded`) and not yet finished (`grokStopAllBackground`)",
          gap: "Grok has no call that lists or stops all its tasks over ACP, so a task from before this chat's agent process started is not reached. Undocumented; read from Grok 1.0.92, not yet checked on a live task.",
        },
        keepQueue: DAEX_KEEPS_QUEUE_ON_STOP,
        perTask: {
          level: "partial",
          via: "Grok's undocumented `_x.ai/subagent/cancel { sessionId, subagentId }` for a subagent (`grok.ts` `subagentStop`), and `_x.ai/task/kill { sessionId, taskId }` for a command it moved to the background (`grokBackgroundTaskStop`)",
          gap:
            "Undocumented; both answer shapes are read from Grok 1.0.92 with an unknown id, not checked against a live "
            + "subagent or task. The background-task row comes from `task_backgrounded`, whose fields are read from the "
            + "binary, not a capture; an answer in another shape is reported as not stopped.",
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
        via: "Grok's ACP `subagent_spawned` / `subagent_finished` updates, and `task_backgrounded` / `task_completed` for a command it moved to the background (`grokTelemetry.ts`); Stop is `_x.ai/subagent/cancel` or `_x.ai/task/kill`",
        gap: "No child transcript, and no message from DAEX: Grok has no client call to message a subagent (`_x.ai/subagent/message` is \"method not found\"). The background-task fields are read from the 1.0.92 binary, not a live task.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["tokens", "durationMs", "model"],
        kinds: ["subagent", "background"],
        hasRichMetadata: false,
      },
      compaction: acpSlashCompaction("Grok 1.0.92 lists `compact` and reports the compaction over its xAI telemetry"),
      // Grok's own rewind is the conversation engine; it leaves files as they
      // are (1.0.92 `mode: "conversation_only"`), so DAEX's Git file rewind
      // fills that part, as for Codex.
      rewind: {
        level: "daex",
        via: "Grok's `_x.ai/rewind/points` (`rewind_points[].prompt_index`, `created_at`) then `_x.ai/rewind/execute` with `targetPromptIndex` and `force: true` for the conversation (`grokRewind`, the shared ACP rewind), and DAEX restores the files from the turn's starting commit, leaving any it cannot restore safely; with no DAEX record of a turn's files the dialog shows Grok's count and says they stay",
      },
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Grok's own",
        residual:
          "The `[mcp_servers]` in Grok's own config.toml (GROK_HOME and the project `.grok/`) also "
          + "load, and a same-named one there may win over the caller's, so strict mode cannot remove them.",
        delivery: "ACP session/new `mcpServers` (stdio, HTTP and SSE, all advertised in Grok's initialize)",
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.grok,
      skills: CLI_SKILLS.grok,
      // Grok 1.0.92 sends its OSC 7501 probe only where it also asks the
      // terminal for its version, which it never does on Windows (its
      // docs/user-guide 21-terminal-support and 05-configuration). Only
      // `program_status = "on"` in `[ui.notifications]` of config.toml turns
      // it on there (the `GROK_CONFIG` overlay drops `ui`), so the Windows
      // spawn adds that one line when it is absent (`ensureGrokProgramStatus`).
      turnState: {
        level: "partial",
        via: "Grok's own OSC 7501 reports (Grok 1.0.92 `program_status`): once DAEX's PTY answers its probe on macOS and Linux, and on Windows through `program_status = \"on\"`, which DAEX adds to the launch's Grok config.toml when it is not set",
        gap: "A person's own `program_status` (\"off\", or a file DAEX cannot read) is kept, and that terminal falls back to guessing from its output; so does the first launch on a machine where Grok never ran. The reports are not yet checked in a live turn on either platform.",
      },
      // The `GROK_CONFIG` overlay drops `[mcp_servers]` (it may not spawn
      // commands), so the project config is the TUI's only per-lane MCP file.
      mcpAtLaunch: laneFileCliMcp(".grok/config.toml", "Grok 1.0.92 reads `[mcp_servers.<name>]` from `<cwd>/.grok/config.toml`; DAEX appends whole tables and takes out only ones still exactly as it wrote them."),
      goals: TUI_GOALS,
    },
  },
  copilot: {
    chat: {
      skills: CHAT_SKILLS.copilot,
      steer: {
        inline: { level: "native", via: "`session.send` with `mode: \"immediate\"`", attachments: true },
        interrupt: { level: "daex", via: "Copilot SDK abort, then the message as the next turn on the same session", continuesTurn: true },
        // A message queued during a turn is sent with `mode: "enqueue"` and
        // waits on Copilot's own queue, found by the id `send` returned.
        queueReorder: {
          level: "partial",
          via: "Copilot SDK `session.rpc.queue.moveItem` (with `removeAt`, `updateText` and `sendNow` for cancel, edit and send now), the message found by id in `queue.pendingItems`",
          gap: "Not yet checked against a live Copilot queue; experimental in SDK 2.0.4.",
        },
        liveRedirect: { level: "native", via: "`session.send` immediate (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "Copilot SDK `session.rpc.cancelAllBackgroundAgents` after the abort (subagents, sidekicks and the shells they attached)" },
        // Copilot runs the kept queue as its next turn by itself; DAEX opens a
        // turn for it (`followCopilotOwnTurn`).
        keepQueue: {
          level: "partial",
          via: "Copilot SDK `interruptMainTurn({ flushQueued: true })`; Copilot runs its queue as the next turn, which DAEX follows",
          gap: "Not yet checked against a live Copilot turn; experimental in SDK 2.0.4. A refused interrupt falls back to the abort, which clears the queue.",
        },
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
        via: "Copilot SDK `subagent.started` / `subagent.completed` / `subagent.failed` events; the transcript is the subagent's own events in the session history (envelope `agentId`); Stop and Message are `tasks.cancel` / `tasks.sendMessage`",
        gap: "The transcript is read only while the chat's Copilot session is open, and has no streaming deltas. Transcript, Stop and Message are not yet checked against a live Copilot subagent.",
        canList: true,
        canViewFullTranscript: true,
        statsFields: ["durationMs"],
        kinds: ["subagent"],
        hasRichMetadata: false,
        canMessage: true,
      },
      compaction: { level: "native", via: "Copilot SDK compact", dependsOnChat: false },
      rewind: { level: "native", via: "Copilot SDK file-change snapshots (`trackFileChanges`)" },
      mcp: {
        level: "best-effort",
        mechanism:
          "Copilot SDK `mcp.disabledServers` with every server `mcp.config.list` and `mcp.discover` find "
          + "(user, workspace, plugin) that the caller did not supply; the open fails when they cannot be listed",
        residual:
          "Copilot's built-in servers (GitHub's MCP server) stay, and a server that appears after the "
          + "session opened (a plugin installed mid-chat) is not turned off until the chat reopens.",
        delivery: "Copilot SDK session `mcpServers` (stdio, HTTP and SSE)",
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.copilot, skills: CLI_SKILLS.copilot,
      // HTTP hooks, not command hooks: a command hook costs about 400 ms of
      // PowerShell plus DAEX's CLI per event on Windows (measured, 1.0.117).
      turnState: {
        level: "partial",
        via: "Copilot hooks (userPromptSubmitted, agentStop, permissionRequest, subagentStart/Stop) in a per-terminal `--plugin-dir` plugin, posted over HTTP to DAEX's loopback listener (`cliHookHttpServer.ts`)",
        gap: "Not yet checked against a live Copilot terminal. Needs `COPILOT_HOOK_ALLOW_LOCALHOST` and `COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS`, which DAEX sets unless the person did; an interrupt sends no hook, so the quiet fallback ends that turn.",
      },
      mcpAtLaunch: TRACKED_CLI_MCP,
      goals: TUI_GOALS,
    },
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
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DAEX_KEEPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: {
        level: "partial",
        via: "Devin's ACP `goal` command (`<objective>|resume|clear`); its status is read back with `_cognition.ai/goal/get` after each turn while a goal is live (`devinGoalStatus`)",
        gap: "No pause (Devin's `/goal resume` follows an interrupt) and not on prompt-based plans. A set goal's fields were not captured, so an answer DAEX cannot read leaves the card on what DAEX sent; Devin Cloud is unchecked.",
        edit: true,
        pauseResume: false,
        clear: true,
        markOutcome: false,
        betweenTurns: true,
        status: "reported",
      },
      subagents: {
        level: "partial",
        via: "the `cognition.ai/subagent_started` / `subagent_completed` keys in the `_meta` of Devin's session updates (`createDevinSubagentTracker`)",
        gap:
          "Read from Devin's SDK types and the 3000.15.14 binary, not yet seen in a signed-in turn; not wired for Devin "
          + "Cloud. No child transcript (the subagent's updates ride the parent's stream), no Stop "
          + "(`_cognition.ai/subagent/cancel` is \"method not found\" locally) and no message from DAEX.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: acpSlashCompaction("Devin 3000.15.14 lists `compact`; the result is read from the context drop"),
      // Devin's own revert (its TUI's `/revert`), opted into at `initialize`
      // (`cognition.ai/revert`); probed signed in on 3000.15.14 (`devin.ts`).
      rewind: {
        level: "partial",
        via: "Devin's revert engine: `_cognition.ai/revert/listSteps`, `revert/preview` for the dialog, then `revert/execute` with the step, which rolls back the conversation and the files (`devinRewind`, the shared ACP rewind)",
        gap: "Devin's steps carry no time, so a message matches a step only while the chat's turns and Devin's prompts are the same count; not on Devin Cloud. Checked outside DAEX with one prompt, not yet in a DAEX chat.",
      },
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
    cli: {
      signIn: CLI_SIGN_IN.devin,
      skills: CLI_SKILLS.devin,
      turnState: vendorOscTurnState("when Devin 3000.15.14 sends them (no probe found in the binary; what turns them on is unchecked)"),
      mcpAtLaunch: laneFileCliMcp(".devin/mcp_config.local.json", "Devin 3000.15.14 reads its personal `.devin/mcp_config.local.json` and documents `${env:…}` only for OAuth fields; a deny list rides as `disabledTools`, an allow list is not supported."),
      goals: TUI_GOALS,
    },
  },
  antigravity: {
    chat: {
      skills: CHAT_SKILLS.antigravity,
      steer: {
        // agy 1.5.0 added "steering a running turn by sending another prompt"
        // to `agy acp` (`antigravity.ts` `midTurnMessage`).
        inline: {
          level: "partial",
          via: "a concurrent `session/prompt`, which `agy acp` takes as a steer of the running turn",
          gap:
            "Not yet checked in a signed-in live turn. agy refuses it while the turn waits on a permission or "
            + "question answer; a refused message is sent after the turn, and the tries stop for the chat.",
          attachments: true,
        },
        interrupt: ACP_INTERRUPT_UNCHECKED,
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("The inline steer has not passed a live check, let alone one as the CTO."),
      },
      // agy 1.5.10's `session/cancel` also stops the session's subagents and
      // background tasks, so every Stop of an open turn does; the Stop menu's
      // "background" choice stays off because DAEX sends no cancel once the
      // turn has ended (a daemon command keeps running until the chat closes).
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DAEX_KEEPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: {
        level: "partial",
        via: "Antigravity's `/goal <objective>` over ACP; a new `/goal` replaces the active one, and the agent's `<!-- GOAL_COMPLETE -->` / `<!-- GOAL_CANCELLED -->` reply markers settle it",
        gap:
          "No pause. Clear asks the agent to stop the goal (agy has no clear form). The markers are read from the "
          + "reply text and not yet checked live; without them the card shows what DAEX sent.",
        edit: true,
        pauseResume: false,
        clear: true,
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
      rewind: filesOnlyRewind(
        "`agy acp` has no rewind call (its TUI's `/rewind` is conversation only and not over ACP)",
      ),
      mcp: {
        level: "best-effort",
        mechanism: "none — ACP session/new adds servers but has no switch to drop Antigravity's own",
        residual:
          "The servers in Antigravity's own mcp_config.json also load, so strict mode cannot remove them. "
          + "A web server goes through a file in the lane folder, and agy expands no variable there, so one that "
          + "needs a header or a key in its URL is left out (the chat says so). The file is read when agy starts, "
          + "so a lane whose agy is already running gets a change at its next start. Not yet checked in a live chat.",
        // `agy acp` advertises no `mcpCapabilities`, so `session/new` takes
        // stdio only; streamable HTTP goes in the lane's
        // `.agents/mcp_config.json` (`antigravityWorkspaceMcp.ts`). agy has no
        // legacy SSE client.
        delivery: "ACP session/new `mcpServers` for stdio, and web (streamable HTTP) servers added to the lane's `.agents/mcp_config.json` (add-only, kept out of Git)",
        unsupportedTransports: ["sse"],
      },
    },
    cli: {
      signIn: CLI_SIGN_IN.antigravity,
      skills: CLI_SKILLS.antigravity,
      turnState: {
        level: "partial",
        via: "agy's OSC 7501 state, turned on with `AGY_CLI_OSC7501=on` (`antigravityOscTurnSignal`)",
        gap: "agy's state words are taken from the OSC 7501 proposal, not yet seen live; any other word leaves the screen guess in place.",
      },
      mcpAtLaunch: {
        level: "partial",
        via: "registry web (streamable HTTP) servers added to the lane's `.agents/mcp_config.json` before agy starts (`syncAntigravityTerminalMcp`); add-only, kept out of Git",
        gap: "agy has no MCP launch flag and expands no variable in that file, so a stdio server, a server that needs a header or a key in its URL, and an SSE server are left to Antigravity's own config. A committed or non-JSON file is left alone. Not yet checked in a live TUI.",
      },
      goals: TUI_GOALS,
    },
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
 * and the provider's own config files decide. Same rules as the tables
 * above. Pickers that share OpenCode's permission words (the ACP agents)
 * offer it only where this row is supported. Pi's picker has its own four
 * tiers and no "Config" (its Ask first only rides in the `config-toml` word).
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
  const key = profileKey(provider);
  return isProfileProvider(key) && isSupported(PROVIDER_CONFIG_FILE_PERMISSIONS[key]);
}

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
    gap: "High and Max depend on the Copilot plan (a refused tier is shown disabled with Copilot's reason) and run several billed passes per message. The API is experimental in SDK 2.0.4. The phone offers Standard and Intelligence only.",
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
    gap: "Off unless the person sets `approvals_reviewer = \"auto_review\"` in their Codex config: DAEX keeps Codex's default (`user`) and never turns it on. \"Approve anyway\" covers commands, file edits and MCP tool calls, not stdin, network or permission reviews. Codex marks these messages unstable. Not yet checked live.",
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
  const key = profileKey(provider);
  if (!isProfileProvider(key)) return false;
  const level = PROVIDER_MEDIA[key].generated.level;
  return level === "daex" || level === "partial";
}
