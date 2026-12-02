import { PROVIDER_DISPLAY_NAME } from "../providers";
export type ExternalSessionProvider =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  // ACP providers: discovered from their own on-disk stores.
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "antigravity"
  // Local Devin chats, for Recently deleted only (`DELETED_CHAT_PROVIDERS`):
  // DAEX has no reader for Devin's own store, so the import dialog does not
  // list it, and a deleted Devin chat reopens from DAEX's kept transcript.
  // Devin Cloud sessions live on Cognition's servers and are left out.
  | "devin";

/** Every provider the importer knows, in display order. */
export const EXTERNAL_SESSION_PROVIDERS: readonly ExternalSessionProvider[] = [
  "claude",
  "codex",
  "cursor",
  "droid",
  "opencode",
  "pi",
  "muse",
  "qwen",
  "kimi",
  "grok",
  "copilot",
  "antigravity",
];

/**
 * Every provider whose deleted chats Recently deleted keeps: the importer's,
 * and Devin, whose chats reopen from DAEX's kept transcript.
 */
export const DELETED_CHAT_PROVIDERS: readonly ExternalSessionProvider[] = [...EXTERNAL_SESSION_PROVIDERS, "devin"];

/**
 * Providers that keep a second, ADE-managed store beside the user's own. The
 * import dialog reads both for these; every other provider has one store.
 */
export const EXTERNAL_SESSION_PROVIDERS_WITH_MANAGED_STORE: ReadonlySet<ExternalSessionProvider> =
  new Set(["opencode"]);

export const EXTERNAL_SESSION_PROVIDER_LABELS: Record<ExternalSessionProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  droid: "Droid",
  opencode: "OpenCode",
  pi: "Pi",
  muse: PROVIDER_DISPLAY_NAME.muse,
  qwen: "Qwen",
  kimi: "Kimi",
  grok: "Grok",
  copilot: "Copilot",
  antigravity: "Antigravity",
  devin: "Devin",
};

export function isExternalSessionProvider(value: unknown): value is ExternalSessionProvider {
  return typeof value === "string"
    && (EXTERNAL_SESSION_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Where a session lives, resolved against the project's lanes.
 *
 * - `lane`: the session folder is a live lane's worktree or a folder inside it.
 * - `removed-lane`: the folder sits under `.ade/worktrees/` but no live lane owns it.
 * - `outside`: any other folder in the project (never a lane).
 */
export interface ExternalSessionHome {
  kind: "lane" | "removed-lane" | "outside";
  laneId: string | null;
  laneName: string | null;
  branchRef: string | null;
  color: string | null;
  laneType: string | null;
  /** True when the session folder is exactly the lane worktree root, not a subfolder. */
  atLaneRoot: boolean;
}

export interface ExternalSessionCapabilities {
  resumeInPlace: boolean;
  resumeInDifferentCwd: boolean;
  fork: boolean;
  forkIntoDifferentCwd: boolean;
  importToChat: boolean;
}

/**
 * What each provider supports, before per-session adjustments. The host narrows
 * these per session (missing folder, installed droid `--fork`); the browser
 * mock shows them as-is.
 */
export const EXTERNAL_SESSION_PROVIDER_CAPABILITIES: Record<ExternalSessionProvider, ExternalSessionCapabilities> = {
  claude: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: true,
    importToChat: true,
  },
  codex: {
    resumeInPlace: true,
    resumeInDifferentCwd: true,
    fork: true,
    forkIntoDifferentCwd: true,
    importToChat: true,
  },
  cursor: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
  droid: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: true,
    importToChat: true,
  },
  opencode: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: false,
    importToChat: true,
  },
  pi: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: false,
    importToChat: true,
  },
  // Muse restores a session's workspace itself, so a CLI continue stays in
  // that folder. The CLI has no fork command.
  muse: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: true,
  },
  // ACP providers: sessions are scoped to the folder they ran in, so a CLI
  // continue or copy stays there. Qwen and Grok copy with `--fork-session`.
  qwen: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
  kimi: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
  grok: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: true,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
  copilot: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: true,
  },
  // `agy --conversation <id>` reopens a conversation in its own folder; agy
  // has no fork.
  antigravity: {
    resumeInPlace: true,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
  // Not listed by the importer (no reader for Devin's store); Recently deleted
  // reopens a Devin chat from DAEX's kept transcript.
  devin: {
    resumeInPlace: false,
    resumeInDifferentCwd: false,
    fork: false,
    forkIntoDifferentCwd: false,
    importToChat: false,
  },
};

/** One human/assistant turn sampled from a provider transcript for preview purposes. */
export interface ExternalSessionMessage {
  role: "user" | "assistant";
  text: string;
  at: number | null;
}

export interface ExternalSessionSummary {
  provider: ExternalSessionProvider;
  id: string;
  cwd: string | null;
  title: string | null;
  preview: string | null;
  /**
   * Recent user/assistant exchanges, oldest to newest, so a row can show where the thread
   * left off and a detail view can render a readable slice of it. `preview` already
   * carries the opening prompt, so there is no separate first-prompt field.
   *
   * Additive and optional on purpose: the iOS mirror decodes every field with
   * `decodeIfPresent`, and a decode failure drops the whole row silently. Never re-type an
   * existing field here — only add new nullable ones.
   */
  messages?: ExternalSessionMessage[] | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number | null;
  /** Provider launch state recovered from the native session transcript. */
  launch?: TerminalResumeLaunchConfig | null;
  alreadyImported: boolean;
  importedSessionRef?: { kind: "chat" | "cli"; sessionId: string } | null;
  possiblyActive: boolean;
  /**
   * True when ADE imported this provider session before and the ADE row is gone.
   * Browse still lists it as importable; this is a hint, not a hide.
   */
  importedBefore?: boolean;
  cwdMatchesRequestedLane: boolean | null;
  capabilities: ExternalSessionCapabilities;
  /** The lane this session belongs to. Optional: older hosts do not send it. */
  home?: ExternalSessionHome | null;
  /** Size of the provider's session store entry on disk, when one stat call finds it. */
  sizeBytes?: number | null;
  /**
   * The provider account ("instance") whose config home holds the transcript,
   * for the two providers that have per-account homes (Claude, Codex). Optional:
   * older hosts do not send it, and a session in the provider's default home
   * has none. The Import dialog preselects it in the account picker.
   */
  accountId?: string | null;
}

export interface ExternalSessionListArgs {
  providers?: ExternalSessionProvider[];
  laneId?: string | null;
  cwd?: string | null;
  scope?: "project" | "all";
  limit?: number;
  /** Resolve one provider-native session without scanning or returning the recent list. */
  sessionId?: string | null;
}

export interface ExternalSessionImportArgs {
  provider: ExternalSessionProvider;
  sessionId: string;
  laneId: string;
  target: "cli" | "chat";
  mode: "resume" | "fork";
  model?: string;
  reasoningEffort?: string;
  fastMode?: boolean;
  permissionMode?: string;
  /**
   * Provider account to run the import under, for the two providers with
   * per-account config homes (Claude, Codex). Omitted means "the account that
   * owns the transcript", which is the session's own home and needs no copy.
   * Any other account gets the transcript copied into its home first, so the
   * CLI can find the id it is told to resume.
   */
  accountId?: string | null;
}

export type ExternalSessionImportResult =
  | { kind: "cli"; sessionId: string; ptyId: string; laneId: string; session?: TerminalSessionSummary }
  | { kind: "chat"; chatSessionId: string; laneId: string; chatSummary: AgentChatSessionSummary };
import type { AgentChatSessionSummary } from "./chat";
import type { TerminalResumeLaunchConfig, TerminalSessionSummary } from "./sessions";
