/** The result shapes the views read, as `remoteMcpTools.ts` and `remoteMcpProtocol.ts` document them. */
import type { ChatInboxItem, ChatInboxQuestion } from "../../../cliChatInbox";
import type { AgentChatTranscriptEntry } from "../../../../../desktop/src/shared/types/chat";
import type { BranchDiffChanges, DiffChanges, FileChange, FilePatch } from "../../../../../desktop/src/shared/types/git";
import type { LaneStatus, LaneSummary } from "../../../../../desktop/src/shared/types/lanes";
import type { PrCheck, PrDetail, PrSummary } from "../../../../../desktop/src/shared/types/prs";
import type { ProviderColorPair } from "../../../../../desktop/src/shared/providerColors";
import type { UsageLimitsAccount, UsageLimitsReport } from "../../../../../desktop/src/shared/usageLimitsReport";

export type {
  AgentChatTranscriptEntry, BranchDiffChanges, ChatInboxQuestion, DiffChanges, FileChange, FilePatch, PrDetail,
  UsageLimitsAccount, UsageLimitsReport,
};

export type Json = Record<string, unknown>;

/** What `remoteMcpApps.ts` writes into `<script id="ade-app-data">`. */
export type AppBootData = {
  /** `PROVIDER_COLOR_TABLE.usage` and `.usageFallback` (desktop/src/shared/providerColors.ts). */
  providerColors: Record<string, ProviderColorPair>;
  providerColorFallback: readonly ProviderColorPair[];
  /** Provider id → the name a person reads. */
  providerLabels: Record<string, string>;
};

type ProjectRef = { id: string; name: string; path?: string };
export type MachineRef = { key: string; name: string };
/** A typed tool's structuredContent; `machine` when another computer answered. */
export type Envelope = { project: ProjectRef | null; result: unknown; next?: string; machine?: MachineRef; view?: string };
/** `machine: "all"`: one row per computer; `result` is that computer's Envelope. */
export type FanOutRow = { machine: MachineRef; ok: boolean; result?: Envelope; error?: string };
export type MachineRow = {
  name: string; key: string; online: boolean | null; included: boolean; supported: boolean; isThisMachine: boolean;
  /** null when the computer's ADE never reported it. */
  serving: boolean | null;
  /** Why it does not serve (RemoteMcpNotServingReason); null when it does or nobody knows. */
  notServingReason?: string | null;
};
export type ChatRow = {
  sessionId: string; laneId?: string | null; title?: string | null; provider?: string; model?: string | null;
  status?: string; lastActivityAt?: string | null; currentTurnStartedAt?: string | null; lastOutputPreview?: string | null;
};
export type PrRow = Pick<PrSummary, "githubPrNumber" | "githubUrl" | "title" | "state" | "checksStatus" | "reviewStatus" | "updatedAt" | "createdAt">;
export type LaneRow = Pick<LaneSummary, "id" | "name" | "laneType" | "baseRef" | "branchRef" | "archivedAt"> & { status?: Partial<LaneStatus> };
/** `pr_get_checks` (adeRpcServer.ts): each check as `mapCheckToSummary` writes it. */
export type CheckRow = Pick<PrCheck, "name" | "status" | "conclusion"> & { url: string | null };
export type ChecksResult = {
  prId: string;
  checksStatus: string;
  checksCounts: { passing: number; failing: number; pending: number; total: number };
  checks: CheckRow[];
};
export type TranscriptRead = {
  sessionId: string;
  entries: AgentChatTranscriptEntry[];
  truncated: boolean;
  totalEntries: number;
  nextCursor?: number | null;
};
export type ChatStatusTool = { name?: string; detail?: string };
export type ChatStatusAsk = { title?: string; description?: string };
export type ChatStatusResult = {
  sessionId?: string | null;
  phase?: string | null;
  title?: string | null;
  laneId?: string | null;
  lane?: string | null;
  provider?: string | null;
  model?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  access?: string | null;
  instanceLabel?: string | null;
  currentTool?: string | ChatStatusTool | null;
  ask?: string | ChatStatusAsk | null;
  subagents?: unknown[];
  turnElapsedMs?: number | null;
  ownedElsewhere?: { machineName?: string; deviceName?: string } | null;
  cliSession?: { status?: string; exitCode?: number | null } | null;
  usageLimitResume?: { status?: string; resumeAt?: string } | null;
  link?: string | null;
};
export type ChatWaitResult = {
  ok?: boolean;
  sessionId?: string | null;
  waitFor?: string | null;
  elapsedMs?: number | null;
  error?: string | null;
  waitAgain?: boolean;
  summary?: {
    title?: string | null;
    laneId?: string | null;
    provider?: string | null;
    model?: string | null;
    reasoningEffort?: string | null;
    status?: string | null;
    awaitingInput?: boolean;
    lastOutputPreview?: string | null;
  } | null;
  link?: string | null;
};
export type ProofFrame = { t?: number; why?: string; step?: string | null };
export type ProofOther = { id?: string; kind?: string; title?: string; createdAt?: string };
export type ProofReviewResult = {
  artifactId?: string | null;
  chatSessionId?: string | null;
  media?: string | null;
  title?: string | null;
  caption?: string | null;
  createdAt?: string | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  page?: number | null;
  pages?: number | null;
  columns?: number | null;
  frames?: ProofFrame[];
  findings?: string[] | string | null;
  sheetError?: string | null;
  cropError?: string | null;
  otherProof?: ProofOther[];
  link?: string | null;
};
/** Matches both `daex git status --json` (laneId + status) and `--full --json` (lane + diff + gitConflictState). */
export type GitStatusResult = {
  laneId?: string | null;
  status?: {
    hasUpstream?: boolean;
    upstreamState?: string | null;
    upstreamRef?: string | null;
    ahead?: number | null;
    behind?: number | null;
    diverged?: boolean;
    recommendedAction?: string | null;
  } | null;
  lane?: LaneRow & {
    status?: Partial<LaneStatus> & {
      staged?: number;
      unstaged?: number;
      untracked?: number;
      comparedTo?: string | null;
      headBranchRef?: string | null;
    };
  } | null;
  diff?: { unstagedCount?: number; stagedCount?: number; hasChanges?: boolean } | null;
  conflict?: { overlappingFileCount?: number; peerConflictCount?: number } | null;
  gitConflictState?: { inProgress?: boolean; kind?: string | null; conflictedFiles?: string[] } | null;
  rebaseStatus?: string | null;
};
export type InboxItem = Omit<ChatInboxItem, "respond"> & { project?: { id: string; name: string } };
export type RespondResult = { sessionId: string | null; requestId: string | null; decision: string | null; kind?: string; title?: string; link: string | null };
export type SendResult = { sessionId: string | null; delivery: string | null; routedAction: string | null; link: string | null };
export type StartResult = {
  sessionId: string | null;
  laneId: string | null;
  lane: string | null;
  title: string | null;
  provider?: string | null;
  model?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  access?: string | null;
  phase: string | null;
  error?: string;
  link: string | null;
};

export type ToolContentBlock = { type: string; text?: string; data?: string; mimeType?: string };
export type ToolResult = { content?: ToolContentBlock[]; structuredContent?: unknown; isError?: boolean };
export type HostContext = {
  theme?: string;
  styles?: { variables?: Record<string, unknown>; css?: { fonts?: unknown } };
  containerDimensions?: { height?: unknown; maxHeight?: unknown };
  toolInfo?: { tool?: { name?: unknown } };
};
export type RpcMessage = {
  jsonrpc?: unknown; id?: number | string | null; method?: unknown; params?: Json; result?: unknown; error?: { message?: string };
};
/** The project and computer a view's own calls go to. */
export type Scope = { projectId: string | null; projectName: string | null; projectPath: string | null; machineKey: string | null; machineName: string | null };
export type Shown = { tool: string | null; args: Json; result: ToolResult | null; title: string | null };
