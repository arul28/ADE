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
   * Goals. `control`: how DAEX changes one (`codex-thread-goal`: the
   * `codex.setGoal` / `clearGoal` / `setGoalStatus` calls; `goal-command`:
   * DAEX sends `/goal …` between turns). `card`: which event shape and card
   * the goal arrives as (`codex_goal_*` or `claude_goal_*`).
   */
  goals: Support<{ control: "codex-thread-goal" | "goal-command"; card: "codex" | "claude" }>;
  subagents: Support<SubagentCapability>;
  /** A manual Compact control. `dependsOnChat`: each chat reports whether it has one. */
  compaction: Support<{ dependsOnChat: boolean }>;
  /** Rewind files to an earlier message. */
  rewind: Support;
  /** Caller-injected MCP servers (`callerMcpServers.ts` reads this row). */
  mcp: CallerMcpSupport;
};

export type ProviderCliProfile = {
  /** How DAEX knows the turn state of the provider's TUI in a DAEX terminal. */
  turnState: Support;
  /** MCP servers handed to the CLI at launch. */
  mcpAtLaunch: Support;
  /** Goals: what DAEX sees of a goal set inside the TUI. */
  goals: Support;
};

export type ProviderSurfaceProfile = {
  chat: ProviderChatProfile;
  cli: ProviderCliProfile;
};

const none = (reason: string) => ({ level: "none", reason }) as const;

// ── Shared sentences ─────────────────────────────────────────────────

const ACP_NO_INLINE = none(
  "ACP has no mid-turn message method: `session/prompt` is one request per turn, so a message waits for the next turn.",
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
const NO_GOALS = none("Has no goal mechanism; DAEX has no goal engine of its own yet.");
const NO_SUBAGENT_EVENTS = none("Emits no subagent events DAEX can list.");
const ACP_COMPACTION = none("No manual compact over ACP; DAEX only shows the auto-compaction the agent reports.");
const NO_REWIND = none("Has no file checkpoint DAEX can rewind to.");
const HEURISTIC_TURN_STATE = {
  level: "partial",
  via: "the terminal screen",
  gap: "The CLI gives no turn signal, so working, idle and needs-input are guessed from its output.",
} as const;
const TUI_GOALS = none("A goal set in the TUI stays inside it; DAEX sees none.");
const NO_CLI_MCP = none("DAEX hands this CLI no MCP servers at launch; it loads its own config.");
const TRACKED_CLI_MCP = {
  level: "native",
  via: "registry servers written into the CLI's own MCP config at launch (`trackedCliUserMcp.ts`)",
} as const;


export const PROVIDER_PROFILES: Readonly<Record<ProviderId, ProviderSurfaceProfile>> = {
  claude: {
    chat: {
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
      goals: { level: "native", via: "Claude Code's `/goal` loop, tracked by DAEX from the command it sends", control: "goal-command", card: "claude" },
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
      turnState: { level: "native", via: "Claude Code hooks DAEX installs (turn, needs-input, subagent count)" },
      mcpAtLaunch: TRACKED_CLI_MCP,
      goals: TUI_GOALS,
    },
  },
  codex: {
    chat: {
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
      goals: { level: "native", via: "app-server `thread/goal/*`", control: "codex-thread-goal", card: "codex" },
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
      turnState: { level: "native", via: "Codex OSC 7501 state" },
      mcpAtLaunch: TRACKED_CLI_MCP,
      goals: TUI_GOALS,
    },
  },
  cursor: {
    chat: {
      steer: {
        // `Run.steer()` is a local-run API; a cloud run refuses every call
        // (`cursorSessionRunsInCloud`), and it takes text only.
        inline: { level: "native", via: "@cursor/sdk `Run.steer()` into the live local run", attachments: false },
        interrupt: { level: "daex", via: "cancel the run, resend on the same agent thread", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        liveRedirect: { level: "native", via: "interrupt-and-resend, which works on cloud runs too (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: { level: "daex", via: "DAEX holds the staged queue" },
        perTask: NO_PER_TASK_STOP,
      },
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  droid: {
    chat: {
      steer: {
        inline: none("The Droid SDK has no mid-turn message call; a message waits for the turn to end."),
        interrupt: none("Not offered: DAEX has no interrupt-and-resend path for Droid."),
        queueReorder: DAEX_QUEUE,
        liveRedirect: QUEUE_ONLY_NO_REDIRECT,
      },
      stop: {
        background: NO_BACKGROUND_STOP,
        keepQueue: { level: "daex", via: "DAEX holds the staged queue" },
        perTask: NO_PER_TASK_STOP,
      },
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  opencode: {
    chat: {
      steer: {
        inline: { level: "native", via: "session inbox `delivery: \"steer\"`, delivered at the next step boundary", attachments: true },
        interrupt: none("OpenCode has no interrupt-and-resend."),
        queueReorder: none("OpenCode keeps staged messages in its own inbox, with no move operation."),
        liveRedirect: { level: "native", via: "inbox steer inside the running execution (checked as the CTO 2026-11-14)" },
      },
      stop: {
        background: { level: "native", via: "stops child sessions and kills background shells" },
        keepQueue: { level: "native", via: "the inbox keeps staged messages" },
        perTask: { level: "native", via: "stop one child session or shell" },
      },
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  pi: {
    chat: {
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
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  muse: {
    chat: {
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
      // Muse reports `session/goalChanged`, which DAEX maps to
      // `codex_goal_updated`, so the goal arrives in the Codex card shape.
      goals: {
        level: "partial",
        via: "MSP `goal/*`, driven by `/goal` (set, edit, pause, resume, clear)",
        gap: "The card edits and clears between turns; pause and resume are `/goal pause` and `/goal resume`.",
        control: "goal-command",
        card: "codex",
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
      turnState: HEURISTIC_TURN_STATE,
      mcpAtLaunch: { level: "native", via: "`muse --mcp-config` flags (`museMcpServerConfigFlags`)" },
      goals: TUI_GOALS,
    },
  },
  qwen: {
    chat: {
      steer: { inline: ACP_NO_INLINE, interrupt: ACP_INTERRUPT_UNCHECKED, queueReorder: DAEX_QUEUE, liveRedirect: QUEUE_ONLY_NO_REDIRECT },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: NO_GOALS,
      subagents: NO_SUBAGENT_EVENTS,
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "unsupported",
        mechanism: "none — DAEX does not hand MCP servers to Qwen chats yet (its ACP dialect could take them over session/new)",
        residual: null,
        delivery: "none — DAEX does not hand MCP servers to Qwen chats yet",
      },
    },
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  kimi: {
    chat: {
      steer: {
        inline: ACP_NO_INLINE,
        interrupt: { level: "daex", via: "`session/cancel`, then the message as the next turn", continuesTurn: true },
        queueReorder: DAEX_QUEUE,
        liveRedirect: none("Interrupt-and-resend works in a plain chat, but Kimi has not passed the live check as the CTO."),
      },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  grok: {
    chat: {
      steer: { inline: ACP_NO_INLINE, interrupt: ACP_INTERRUPT_UNCHECKED, queueReorder: DAEX_QUEUE, liveRedirect: QUEUE_ONLY_NO_REDIRECT },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: NO_GOALS,
      subagents: {
        level: "partial",
        via: "Grok's ACP `subagent_spawned` / `subagent_finished` updates (`grokTelemetry.ts`)",
        gap: "No child transcript, and no stop or message from DAEX.",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["tokens", "durationMs", "model"],
        kinds: ["subagent"],
        hasRichMetadata: false,
      },
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "unsupported",
        mechanism: "none — DAEX does not hand MCP servers to Grok chats yet (its ACP dialect could take them over session/new)",
        residual: null,
        delivery: "none — DAEX does not hand MCP servers to Grok chats yet",
      },
    },
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  copilot: {
    chat: {
      steer: {
        inline: { level: "native", via: "`session.send` with `mode: \"immediate\"`", attachments: true },
        interrupt: none("Not offered: DAEX has no interrupt-and-resend path for Copilot."),
        queueReorder: DAEX_QUEUE,
        liveRedirect: { level: "native", via: "`session.send` immediate (checked as the CTO 2026-11-14)" },
      },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      // Copilot's `/goal` (Autopilot) shares Claude's goal state and card.
      goals: { level: "native", via: "Copilot's `/goal` in Autopilot", control: "goal-command", card: "claude" },
      subagents: {
        level: "partial",
        via: "Copilot SDK `subagent.started` / `subagent.completed` / `subagent.failed` events",
        gap: "No child transcript, and no stop or message from DAEX yet (the SDK has `tasks.cancel` and `tasks.sendMessage`).",
        canList: true,
        canViewFullTranscript: false,
        statsFields: ["durationMs"],
        kinds: ["subagent"],
        hasRichMetadata: false,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: TRACKED_CLI_MCP, goals: TUI_GOALS },
  },
  devin: {
    chat: {
      steer: {
        // Devin's ACP server advertises `cognition.ai/midTurnPrompts`, so an
        // inline mode is possible; DAEX does not send through it yet.
        inline: none("Devin advertises mid-turn prompts (`cognition.ai/midTurnPrompts`), but DAEX does not use them yet; a message waits for the next turn."),
        interrupt: ACP_INTERRUPT_UNCHECKED,
        queueReorder: DAEX_QUEUE,
        liveRedirect: QUEUE_ONLY_NO_REDIRECT,
      },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: NO_GOALS,
      subagents: NO_SUBAGENT_EVENTS,
      compaction: ACP_COMPACTION,
      rewind: NO_REWIND,
      mcp: {
        level: "unsupported",
        mechanism: "none — DAEX does not hand MCP servers to Devin chats yet (local Devin's ACP dialect could take them over session/new; Devin Cloud cannot)",
        residual: null,
        delivery: "none — DAEX does not hand MCP servers to Devin chats yet",
      },
    },
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
  },
  antigravity: {
    chat: {
      steer: { inline: ACP_NO_INLINE, interrupt: ACP_INTERRUPT_UNCHECKED, queueReorder: DAEX_QUEUE, liveRedirect: QUEUE_ONLY_NO_REDIRECT },
      stop: { background: NO_BACKGROUND_STOP, keepQueue: DROPS_QUEUE_ON_STOP, perTask: NO_PER_TASK_STOP },
      goals: NO_GOALS,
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
    cli: { turnState: HEURISTIC_TURN_STATE, mcpAtLaunch: NO_CLI_MCP, goals: TUI_GOALS },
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
