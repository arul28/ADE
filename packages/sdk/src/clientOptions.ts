/**
 * The public option surface of `createDaexChat` and `threads.open`.
 *
 * Types only, and mostly documentation: the MCP per-provider table, the three
 * permission forms, the `cwd` refusals and the resume rule are each a paragraph
 * an embedder has to read before shipping, and they are the part of this
 * package most likely to be edited. Kept apart from `client.ts` so the
 * implementation stays readable and so a doc change never touches the file that
 * owns the runtime's lifecycle.
 */

import type { ThreadInstructions } from "./hostConfig.js";
import type { McpHeadersResolver } from "./mcpHeaders.js";
import type { PermissionPreset, ThreadPermissionPolicy } from "./permissions.js";
import type { RuntimeDownloader } from "./download.js";
import type { DaexProvider, AgentChatSettingSources, McpServerConfig } from "./types.js";
import type { DaexThread } from "./thread.js";
import type { ThreadBudget } from "./usage.js";

export type CreateDaexChatOptions = {
  /** Isolated per-app DAEX state root. Created if missing. */
  home: string;
  /** Pin a specific `ade` build. Skips PATH discovery and the downloader. */
  binaryPath?: string;
  /**
   * Where the native modules the runtime dlopens live. Maps to
   * `ADE_RUNTIME_NODE_MODULES`. Required alongside `binaryPath` when the
   * modules are not beside the binary, which is the normal case for an app
   * bundle: the binary lands in `Contents/Resources/ade-runtime/bin` and the
   * modules in `Contents/Resources/ade-runtime/native/node_modules`.
   */
  runtimeNodeModules?: string;
  /** Maps to `ADE_RUNTIME_ROOT`. Defaults to the parent of `runtimeNodeModules`. */
  runtimeRoot?: string;
  /**
   * Never reach the network. Throws `runtime_unavailable` instead of
   * downloading. Defaults to true, which preserves 0.1.x behavior.
   *
   * A shipping app wants false: a packaging mistake then fails loudly in QA,
   * rather than working on the developer's machine through a silent download
   * and failing on a locked-down user's.
   */
  allowDownload?: boolean;
  /** Release channel for the downloader: `latest` (default) or a tag. */
  channel?: string;
  logger?: (line: string) => void;
  /**
   * Default instructions for every thread this client opens.
   *
   * A per-thread `instructions` wins outright — it is not merged with this one,
   * because two texts silently concatenated is nobody's intent. Use this for
   * the persona your whole app shares and the per-thread field for a narrower
   * one.
   */
  instructions?: ThreadInstructions;
  /**
   * Supplies MCP header values — usually a bearer token — per thread and
   * server, at the moment they are needed.
   *
   * The SDK never writes header values to disk: the thread store keeps header
   * NAMES only. So a resume, a recreate after the runtime lost a session, and
   * an `autoRestart` all need the values again, and this is where they come
   * from when the caller did not pass them (`refresh.mcpServers` on
   * `threads.open` wins over it; headers passed explicitly on a create win over
   * it too). May return a Promise, so the host can refresh an OAuth token
   * first; return undefined for a server that needs no headers.
   *
   * Also called before every `send`, `retry` and `editLast` of a thread with
   * remote servers, and by `thread.refreshMcpHeaders()`: when the values
   * changed (a token rotated), the SDK pushes them and the runtime restarts
   * the provider between turns on the same provider thread, so a long chat
   * never runs on an expired token. Unchanged values push nothing, so keep
   * the callback cheap — return a cached token until it nears expiry.
   *
   * On a resume the SDK pushes the resolved servers to the runtime with
   * `updateSession`, so a rotated token takes effect on the next turn. That
   * needs a runtime advertising `capabilities.personalChats.updateMcpServers`;
   * an older one keeps whatever it had and the SDK logs a warning. Two cases
   * push nothing: when this callback supplies no value for any server that
   * needs one (re-sending would replace the session's live credentials with
   * none; logged), and when the resolved servers, values included, are the
   * ones this client already sent for the thread.
   */
  mcpHeaders?: McpHeadersResolver;
  /**
   * Respawn the runtime when it exits unexpectedly. Off by default.
   *
   * `true` uses 5 attempts with a 1 s backoff that doubles per attempt;
   * the object form overrides either. Each attempt emits
   * `client.on("restart")`. On success the client re-handshakes, rebinds its
   * event stream, and re-opens every thread it had open from the stored
   * record — header values resolved again through `mcpHeaders` — so the
   * thread objects a host holds, and a bridge built on this client, keep
   * working. The client object itself never changes.
   *
   * A turn in flight when the runtime died is NOT resumed: each live thread
   * already received a synthetic `status` / `turnStatus: "failed"` envelope,
   * and the transcript keeps everything that was persisted.
   *
   * Not attempted after `dispose()`, and not in attach mode for a runtime the
   * SDK did not start — there the client only reconnects to the same socket.
   */
  autoRestart?: boolean | { maxAttempts?: number; backoffMs?: number };
  /**
   * Refuse a runtime whose version is outside `SUPPORTED_RUNTIME_RANGE`,
   * throwing `DaexError("runtime_incompatible")` from `createDaexChat` (and
   * failing an `autoRestart` attempt the same way).
   *
   * Off by default: an unsupported runtime connects, logs one warning, and
   * degrades feature by feature. `doctor().runtime.compatibility` reports the
   * verdict either way. Dev builds (`0.0.0`, or no version) always pass.
   */
  requireCompatibleRuntime?: boolean;
  /**
   * Where `binaryPath` came from. Set by `resolvePackagedRuntime()`, which
   * returns `source: "packaged"` so that spreading its result into these
   * options makes `doctor().runtime.source` report `"packaged"` rather than
   * `"explicit"`. Ignored without `binaryPath`.
   */
  source?: "packaged";
  /**
   * Reuse the runtime host's provider logins. Defaults to false (isolated
   * per-app logins). SDK 0.7 changes the default from machine logins; pass
   * true to keep relying on the host machine's Claude/Codex login.
   */
  useMachineLogin?: boolean;
  /**
   * The environment the runtime starts with. Defaults to this process's
   * environment. `useMachineLogin: false` isolates the providers' sign-in
   * folders, not variables: an `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or
   * `CURSOR_API_KEY` here is visible to the runtime, so leave them out when end
   * users must run only on their own logins and keys. The host's own `ADE_*`
   * variables are always removed.
   */
  env?: NodeJS.ProcessEnv;
  /**
   * Resolve a host-vault credential id to a secret for one thread session.
   * The value is pushed to the runtime for the live session and never saved
   * in the SDK thread record.
   */
  resolveSecret?: (provider: DaexProvider, credentialId: string) => string | undefined | Promise<string | undefined>;
  /** Usage-limit behavior for new threads. Defaults to `wait`. */
  onUsageLimit?: "failover" | "wait" | "ask";
};

/**
 * Credentials and endpoints to push onto a thread as it is opened.
 *
 * The one exception to "a resume re-applies the stored values": MCP servers
 * carry secrets that rotate (a bearer token after sign-out or an account
 * switch) and endpoints that move (a port that was busy), and a thread pinned
 * to the old ones fails MCP auth for good.
 */
export type ThreadRefreshOptions = {
  /**
   * Replaces the thread's caller MCP servers wholesale.
   *
   * On a resume the SDK sends these with `updateSession`, and the provider
   * picks them up on its next turn; that needs a runtime advertising
   * `capabilities.personalChats.updateMcpServers`, and an older one keeps its
   * old servers with a logged warning. On a recreate they are the servers the
   * new session is created with. On a create they are used when `mcpServers`
   * is absent. The stored record is updated either way — header names only.
   *
   * A map identical (header values included) to the one this client last sent
   * for the key is not sent again, so a renderer that reloads and repeats the
   * same `refresh` does not restart the provider.
   */
  mcpServers?: Record<string, McpServerConfig>;
  /**
   * Replaces the thread's `attachmentRoots` (see `ThreadOpenOptions`); `[]`
   * clears them. On a resume, and on a thread this client already holds open,
   * the SDK sends them with `updateSession` (runtime >= 1.2.82) before the MCP
   * refresh, and a refusal fails the `open` with the thread unchanged. On a
   * recreate or a create they are the roots the session starts with. The
   * stored record is updated either way. SDK >= 0.4.
   *
   * A list identical to the one the record holds is NOT sent again, the same
   * way an identical `refresh.mcpServers` map is skipped: a host that repeats
   * its four roots on every open costs no update call and does not restart the
   * provider. Compare and canonicalize a root with `checkAttachmentRoot`, and
   * prepare a whole list with `filterAttachmentRoots`, so one refused entry
   * cannot fail every open. SDK >= 0.5.
   */
  attachmentRoots?: string[];
};

/** Escape hatches for tests and embedders. Not part of the stable surface. */
export type InternalAdeChatOptions = CreateDaexChatOptions & {
  /** Override the endpoint (a mock server's temp socket, for instance). */
  socketPath?: string;
  /** Attach to an already-running runtime instead of spawning one. */
  attach?: boolean;
  download?: RuntimeDownloader;
  releaseRepo?: string;
  allowPathDiscovery?: boolean;
  /** Anchor for the `@daex-dev/runtime-*` lookup. Tests and vendored trees only. */
  resolveBundledFrom?: string;
  clientName?: string;
  /** Override the least-privilege role. Escape hatch; not for normal use. */
  adeDefaultRole?: string;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Interval for `providers.onChange` re-derivation while listeners exist. */
  providerPollIntervalMs?: number;
};

export type ThreadOpenOptions = {
  /** A provider id present in this runtime's model catalog. */
  provider: DaexProvider | (string & {});
  model: string;
  /** Stop a turn when cumulative reported usage reaches either limit. */
  budget?: ThreadBudget;
  /** Direct harness permission mode; validated against provider capabilities when available. */
  permissionMode?: import("./types.js").AgentChatPermissionMode;
  /** Reasoning tier, validated against provider capabilities when available. */
  reasoningEffort?: string;
  /** Fast mode, validated against provider capabilities when available. */
  fastMode?: boolean;
  /** Provider instance id. Create-only; persisted and reused when recreating this key. */
  account?: string;
  /** Runtime credential id. Create-only; persisted without its key value. */
  credential?: string;
  /** Harness preset id. Create-only; persisted and reused when recreating this key. */
  preset?: string;
  /**
   * MCP servers to attach to this thread.
   *
   * A server whose transport the provider has no client for (SSE on Codex,
   * Pi, Muse and Antigravity) is refused outright, so a thread never opens
   * silently without it. Read {@link DaexThread.mcpCapability} afterwards
   * for what the provider actually delivered.
   *
   * Supplying servers also turns on strict mode unless you set
   * `loadUserMcpServers: true` — see that field.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the tool
   * surface it was created with, and the SDK logs one line when the map passed
   * here differs. See {@link ThreadResumeOptions}.
   */
  mcpServers?: Record<string, McpServerConfig>;
  /**
   * Whether to also load the user's and project's own MCP configuration.
   *
   * Applies when you supply `mcpServers` or set this flag explicitly: either
   * makes the SDK send `strictMcpConfig` — `true` to withhold the user's
   * config, and an explicit `false` (not an omission) when you set this flag
   * true, because omitting the key is not the same as asking for the user's
   * servers.
   *
   * A thread that does neither sends no MCP field at all and lets the runtime's
   * session profile decide. The profile SDK threads run is strict by default,
   * so "sent nothing" means the user's own MCP config is withheld — pass
   * `loadUserMcpServers: true` if you want it loaded.
   *
   * IMPORTANT — false is NOT a uniform guarantee. Only Claude can enforce it.
   * Every other provider is best-effort because the gap is in the provider's
   * own SDK, not in DAEX:
   *
   * | provider | strict mode | what still loads anyway                        |
   * |----------|-------------|------------------------------------------------|
   * | claude   | enforced    | nothing (MCP-wise)                             |
   * | codex    | best-effort | servers contributed by a Codex *plugin*        |
   * | cursor   | best-effort | user-layer servers                             |
   * | droid    | best-effort | tools appearing only after the first sweep     |
   * | opencode | best-effort | the global OpenCode config dir (for auth)      |
   * | muse     | best-effort | ~/.config/muse and a trusted `.mcp.json`       |
   * | copilot  | best-effort | its built-in servers (GitHub's), and a server added after the thread opened |
   * | kimi     | best-effort | servers in Kimi's own mcp.json                 |
   * | antigravity | best-effort | its mcp_config.json; no SSE, and a web server that needs a header or a key in its URL is left out |
   * | pi       | best-effort | servers a person's own Pi extension registers (no SSE transport) |
   * | qwen, grok, devin | best-effort | servers in the agent's own MCP config; Devin Cloud gets none |
   *
   * That table is a summary of DAEX's own `CALLER_MCP_SUPPORT` table in
   * `apps/desktop/src/shared/callerMcpServers.ts` (a view of each provider
   * profile's `chat.mcp` row in `shared/providerCapabilities.ts`), which is where each level,
   * mechanism and residual is decided; this doc comment restates it and must be
   * updated when a row there changes.
   *
   * Note that even for Claude, "enforced" scopes to MCP only: the user's
   * rules, commands, and output styles still load, because those are not MCP
   * and are not what strict mode excludes.
   *
   * Do not present this to your users as "only your tools are loaded" without
   * checking {@link DaexThread.mcpCapability}: it names the exact residual for
   * the thread you actually got, and it is authoritative where this table is
   * only a summary.
   *
   * The table above applies only when this is false. Setting it TRUE (or
   * supplying servers and opting back in) is a delivery-only request: the
   * user's own MCP config loads by design, the report comes back with
   * `strictRequested: false`, `residual` is null, and `mechanism` describes how
   * the servers were delivered rather than any enforcement. Nothing in that
   * report claims isolation, because none was asked for.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the value it
   * was created with, and the SDK logs one line when the value passed here
   * differs. See {@link ThreadResumeOptions}.
   */
  loadUserMcpServers?: boolean;
  /**
   * How tool use is gated on this thread. Three accepted forms.
   *
   * `"default"` leaves each provider's own behavior in place, and what that
   * means differs enough per provider to be worth stating: on Claude, DAEX
   * installs no gate at all and the Agent SDK decides non-interactively; on
   * Codex, an approval request PARKS THE TURN until something answers it.
   *
   * `"always-allow"` maps to each provider's full-auto create args —
   * `bypassPermissions` on Claude, `danger-full-access` on Codex.
   *
   * A {@link ThreadPermissionPolicy} object is the third form, and the only one
   * that is neither of those extremes: name the tools that may run, the tools
   * that may not, and what happens to everything else. `fallback: "deny"`
   * guarantees a turn never parks, which is what a host with no approval UI
   * wants. `fallback: "ask"` emits `approval_request` and needs
   * {@link DaexThread.approve} wired to a card.
   *
   * Read {@link DaexThread.permissionCapability} afterwards: only Claude gates
   * every tool call against the policy.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the value it
   * was created with, and the SDK logs one line when the value passed here
   * differs. See {@link ThreadResumeOptions}.
   */
  permissions?: PermissionPreset | ThreadPermissionPolicy;
  /**
   * Host instructions for this thread.
   *
   * A bare string is shorthand for `{ mode: "append", text }`, which keeps
   * DAEX's own personal-chat framing and adds yours after it. `"replace"` uses
   * your text alone — for a chat branded as your assistant, which must not
   * mention DAEX.
   *
   * This does NOT put the text in the transcript: `exportThread` returns no
   * user message carrying it, which is the whole difference from the
   * hidden-first-message workaround it replaces. Falls back to the client-level
   * `instructions` when omitted; check {@link DaexThread.instructionsCapability}
   * for what the provider did with it.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the value it
   * was created with, and the SDK logs one line when the value passed here
   * differs. See {@link ThreadResumeOptions}.
   */
  instructions?: ThreadInstructions;
  /**
   * Absolute directory the provider runs in.
   *
   * Created recursively (mode 0755) when missing. Defaults to the runtime's own
   * scratch workspace at `<home>/personal-chats/workspaces`, and omitting it
   * keeps exactly that behavior.
   *
   * Refused, with `invalid_option`: a relative path (it would resolve against
   * the runtime's working directory, not yours), a path starting with `~` (not
   * expanded), a filesystem root, the user's home directory itself, and
   * anything inside the SDK's own `home`.
   *
   * This is a working directory, NOT a sandbox. For containment use
   * `permissions.sandboxRoot`; the two are separate fields precisely so setting
   * one does not read as implying the other.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the value it
   * was created with, and the SDK logs one line when the value passed here
   * differs. See {@link ThreadResumeOptions}.
   */
  cwd?: string;
  /**
   * Extra directories an attachment's ABSOLUTE path may point into, beside
   * the chat's working directory and the runtime's state directory. SDK >= 0.4,
   * runtime >= 1.2.82 (an older runtime ignores the field, and an attachment
   * outside the default roots still throws on send).
   *
   * Use it for a folder the user drops files from (Downloads, a music
   * library), so the host can attach the file in place instead of copying it.
   * Combined with `hydrate: false`, a File Provider placeholder is attached
   * without being downloaded.
   *
   * Each entry follows the `cwd` rules (absolute, no `~`, not a filesystem
   * root, not the home directory itself, not inside the SDK home); at most 32.
   * These are READ roots for attachments only: they do not change where the
   * agent runs, and they are not a sandbox. A path is matched after the
   * runtime resolves symlinks on both sides (see the attachments guide).
   *
   * ONE REFUSED ENTRY FAILS THE WHOLE OPEN, because the runtime is sent the
   * whole list. Test a candidate first with `checkAttachmentRoot`, or prepare
   * the list with `filterAttachmentRoots`, which drops a bad entry and reports
   * why. Both are SDK >= 0.5.
   *
   * IGNORED ON RESUME, like `cwd`: a known key keeps the roots on record. Pass
   * `refresh.attachmentRoots` to replace them on a live thread.
   */
  attachmentRoots?: string[];
  /**
   * Which on-disk configuration layers the provider loads.
   *
   * Defaults to `"none"`, which is what every 0.1.x thread got: no filesystem
   * settings. `"project"` loads files in `cwd` (a `CLAUDE.md` your app ships);
   * `"user"` loads the machine user's own global config; `"all"` loads user,
   * project and local.
   *
   * `"project"` is usually the right choice for an embedder. Loading a user's
   * personal `~/.claude` into an app-branded assistant is a surprise, and it
   * should take an explicit `"user"` or `"all"` to get it. Only Claude has a
   * real switch — see {@link DaexThread.settingSourcesCapability}.
   *
   * IGNORED ON RESUME: a key this home already knows re-applies the value it
   * was created with, and the SDK logs one line when the value passed here
   * differs. See {@link ThreadResumeOptions}.
   */
  settingSources?: AgentChatSettingSources;
  title?: string;
  /** See {@link ThreadRefreshOptions}. */
  refresh?: ThreadRefreshOptions;
};

/**
 * Options for reopening a key this home already knows.
 *
 * `provider` and `model` become optional because a durable thread already
 * recorded them — but they are still used if the runtime lost the session and
 * the thread has to be recreated, so a caller that has them should pass them.
 *
 * A RESUME RE-APPLIES THE STORED VALUES. `cwd`, `instructions`,
 * `settingSources`, `permissions`, `mcpServers` and `loadUserMcpServers` are
 * read off the durable record, not off this object: one key is one
 * conversation, and moving a live agent to a new directory, a new policy or a
 * new tool surface on reopen is not what "reopen" means. Passing a value that
 * differs from the stored one is not an error and does not change the thread;
 * the SDK logs one line naming the option it ignored. To run under different
 * host configuration, open a different key.
 *
 * THE STORED RECORD ALSO WINS ON A RECREATE. When the runtime has lost the
 * session entirely (a wiped or migrated home, a corrupt state root), the key is
 * created afresh from the record: `provider`, `model`, `cwd`, `instructions`,
 * `settingSources`, `permissions`, `mcpServers` and `loadUserMcpServers` come
 * off the record, and a value passed here only fills a field the record lacks.
 * `permissions` means the stored policy or, for a key created on 0.3 or later
 * with a preset, the stored preset; a key written before 0.3 with a preset has
 * none on record, so the value passed here (or `"default"`) is used. Before
 * 0.3 the call's options won instead, which let any caller that could name a
 * key — a renderer, over the Electron bridge — rebuild a lost thread
 * with a looser policy, another provider, or no MCP servers at all.
 *
 * `refresh.mcpServers` is the one field that does replace the stored value, on
 * a resume and on a recreate alike — see {@link ThreadRefreshOptions}.
 */
export type ThreadResumeOptions = Partial<ThreadOpenOptions>;

// Pre-DAEX names, kept as deprecated aliases so code written against the
// `@ade-dev` packages keeps compiling. Remove them in a future major version.
/** @deprecated Use {@link CreateDaexChatOptions}. */
export type CreateAdeChatOptions = CreateDaexChatOptions;
