import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaretDown,
  CaretRight,
  FileCode,
  FilePlus,
  FileX,
  GitDiff,
  WarningCircle,
} from "@phosphor-icons/react";
import type {
  AgentChatGetTurnFileDiffArgs,
  AgentChatRewindFilesResult,
  AgentChatRewindSkippedFile,
  FileDiff,
  OpenProjectBinding,
  TurnDiffFile,
} from "../../../shared/types";
import { AdeDiffViewer } from "../shared/AdeDiffViewer";
import { cn } from "../ui/cn";
import { Dialog } from "../ui/dialog";
import { Banner } from "../ui/notice";
import type { RewindPreviewFile } from "./rewindFilesPreview";
import { withChatPin } from "./chatMachinePin";
import { BRAND } from "../../../shared/brand";

export type RewindFilesConfirmRequest = {
  messageId: string;
  timestamp: string;
  text: string;
};

export type RewindFilesConfirmDialogState = {
  request: RewindFilesConfirmRequest;
  preview: AgentChatRewindFilesResult;
  files: RewindPreviewFile[];
};

type DiffLoadState = "idle" | "loading" | "loaded" | "missing" | "error";

const MAX_DIFF_CACHE_ENTRIES = 16;
const EMPTY_REWIND_FILES: RewindPreviewFile[] = [];

function formatMessagePreview(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= 120) return compact;
  return `${compact.slice(0, 120).trimEnd()}...`;
}

function formatSentAt(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "sent time unavailable";
  const deltaMs = Date.now() - date.getTime();
  const deltaMinutes = Math.max(0, Math.round(deltaMs / 60_000));
  if (deltaMinutes < 1) return "sent just now";
  if (deltaMinutes < 60) return `sent ${deltaMinutes} minute${deltaMinutes === 1 ? "" : "s"} ago`;
  const deltaHours = Math.round(deltaMinutes / 60);
  if (deltaHours < 24) return `sent ${deltaHours} hour${deltaHours === 1 ? "" : "s"} ago`;
  return `sent ${date.toLocaleString()}`;
}

function statusIcon(status: TurnDiffFile["status"]) {
  switch (status) {
    case "A":
      return <FilePlus size={13} weight="regular" className="text-emerald-300/80" />;
    case "D":
      return <FileX size={13} weight="regular" className="text-red-300/80" />;
    default:
      return <FileCode size={13} weight="regular" className="text-sky-300/75" />;
  }
}

function statusLabel(status: TurnDiffFile["status"]): string {
  if (status === "A") return "new file";
  if (status === "D") return "deleted";
  if (status === "R") return "renamed";
  if (status === "C") return "copied";
  return "modified";
}

function skippedReasonLabel(reason: AgentChatRewindSkippedFile["reason"]): string {
  if (reason === "dirty_before_turn") return "Had uncommitted changes before this turn";
  if (reason === "other_chat") return "Another chat in this worktree changed it since";
  return `${BRAND.NAME} did not record this file's state before this turn`;
}

function getDiffCacheKey(args: AgentChatGetTurnFileDiffArgs): string {
  return [args.sessionId, args.beforeSha, args.afterSha, args.filePath].join("\u0000");
}

function rememberCachedDiff(cache: Map<string, FileDiff>, cacheKey: string, diff: FileDiff): void {
  cache.delete(cacheKey);
  cache.set(cacheKey, diff);
  while (cache.size > MAX_DIFF_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
}

function DiffPreview({
  selectedFile,
  activeDiff,
  loadState,
}: {
  selectedFile: RewindPreviewFile;
  activeDiff: FileDiff | null;
  loadState: DiffLoadState;
}) {
  if (!selectedFile.diffAvailable) {
    return (
      <div className="flex min-h-[170px] items-center justify-center border-t border-fg/[0.05] bg-black/15 px-4 py-5 text-center">
        <div className="max-w-[420px] text-[12px] leading-5 text-fg/45">
          {BRAND.NAME} can restore this file from the checkpoint, but no turn-level diff summary was captured for a preview.
        </div>
      </div>
    );
  }

  if (loadState === "loading" || loadState === "idle") {
    return (
      <div className="flex min-h-[170px] items-center justify-center border-t border-fg/[0.05] bg-black/15">
        <span className="animate-pulse text-[12px] text-fg/35">Loading diff...</span>
      </div>
    );
  }

  if (activeDiff) {
    return (
      <div className="min-h-[210px] border-t border-fg/[0.05] bg-black/15" style={{ maxHeight: 360 }}>
        <AdeDiffViewer diff={activeDiff} editable={false} compact showToolbar={false} className="h-full rounded-none border-0" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[170px] items-center justify-center border-t border-fg/[0.05] bg-black/15 px-4 py-5 text-center">
      <div className="max-w-[420px] text-[12px] leading-5 text-fg/45">
        {loadState === "missing" ? "No diff was available for this file." : "Failed to load this diff preview."}
      </div>
    </div>
  );
}

export function RewindFilesConfirmDialog({
  state,
  sessionId,
  runtimePin = null,
  onCancel,
  onConfirm,
}: {
  state: RewindFilesConfirmDialogState | null;
  sessionId: string | null;
  /** The chat's machine; its checkpoints hold the diffs this dialog previews. */
  runtimePin?: OpenProjectBinding | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<FileDiff | null>(null);
  const [activeDiffLoadState, setActiveDiffLoadState] = useState<DiffLoadState>("idle");
  const diffCache = useRef<Map<string, FileDiff>>(new Map());
  const latestDiffRequestKey = useRef<string | null>(null);

  const files = state?.files ?? EMPTY_REWIND_FILES;
  const firstPreviewablePath = useMemo(
    () => files.find((file) => file.diffAvailable)?.path ?? files[0]?.path ?? null,
    [files],
  );

  const loadDiff = useCallback(async (file: RewindPreviewFile) => {
    if (!state || !sessionId || !file.beforeSha || !file.afterSha) {
      setActiveDiff(null);
      setActiveDiffLoadState(file.diffAvailable ? "missing" : "idle");
      return;
    }

    const args: AgentChatGetTurnFileDiffArgs = {
      sessionId,
      beforeSha: file.beforeSha,
      afterSha: file.afterSha,
      filePath: file.path,
    };
    const cacheKey = getDiffCacheKey(args);
    latestDiffRequestKey.current = cacheKey;

    const cached = diffCache.current.get(cacheKey);
    if (cached) {
      rememberCachedDiff(diffCache.current, cacheKey, cached);
      setActiveDiff(cached);
      setActiveDiffLoadState("loaded");
      return;
    }

    setActiveDiff(null);
    setActiveDiffLoadState("loading");

    try {
      const diff = await withChatPin(runtimePin, (chatPin) => window.ade.agentChat.getTurnFileDiff(args, chatPin));
      if (latestDiffRequestKey.current !== cacheKey) return;
      if (!diff) {
        setActiveDiffLoadState("missing");
        return;
      }
      rememberCachedDiff(diffCache.current, cacheKey, diff);
      setActiveDiff(diff);
      setActiveDiffLoadState("loaded");
    } catch (error) {
      if (latestDiffRequestKey.current !== cacheKey) return;
      console.error("[RewindFilesConfirmDialog] Failed to load diff", file.path, error);
      setActiveDiffLoadState("error");
    }
  }, [runtimePin, sessionId, state]);

  useEffect(() => {
    if (!state) return;
    setExpandedPath(firstPreviewablePath);
    setActiveDiff(null);
    setActiveDiffLoadState("idle");
    diffCache.current.clear();
    latestDiffRequestKey.current = null;
    const first = files.find((file) => file.path === firstPreviewablePath);
    if (first) void loadDiff(first);
  }, [files, firstPreviewablePath, loadDiff, state]);

  if (!state) return null;

  const { request, preview } = state;
  const agentFiles = preview.agentFiles;
  // Files only the agent can name after it rewinds (Qwen): its count.
  const agentFileCount = !preview.filesChanged.length && agentFiles?.restoresFiles ? agentFiles.fileChanges ?? 0 : 0;
  // A conversation-only rewind (Grok) whose files DAEX has no record of. When
  // DAEX has one it restores them, lists them here, and sends no `agentFiles`.
  const leavesFiles = agentFiles?.restoresFiles === false;
  const filesCount = preview.filesChanged.length || agentFileCount;
  const messagePreview = formatMessagePreview(request.text);
  const contextRollback = preview.conversationRollback === true;
  // The agent cannot forget messages (Cursor, Kimi, Antigravity): files only.
  const filesOnlyAgent = !contextRollback ? preview.filesOnly?.agentName ?? null : null;

  const toggleFile = (file: RewindPreviewFile) => {
    if (expandedPath === file.path) {
      setExpandedPath(null);
      setActiveDiff(null);
      setActiveDiffLoadState("idle");
      return;
    }
    setExpandedPath(file.path);
    void loadDiff(file);
  };

  const confirmLabel = contextRollback && (filesCount === 0 || leavesFiles)
    ? "Rollback context"
    : `Revert ${filesCount} file${filesCount === 1 ? "" : "s"}`;
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const noFilesListed = (() => {
    if (agentFiles && leavesFiles) {
      const changes = agentFiles.fileChanges;
      if (changes === 0) return `${agentFiles.agentName} recorded no file changes from this message on.`;
      return changes == null
        ? `${agentFiles.agentName} rewinds only the conversation, and ${BRAND.NAME} has no record of the files it changed from this message on, so they stay as they are.`
        : `${agentFiles.agentName} rewinds only the conversation, and ${BRAND.NAME} has no record of the ${plural(changes, "file change")} it made from this message on, so they stay as they are.`;
    }
    if (agentFiles) {
      const changes = agentFiles.fileChanges;
      if (changes === 0) return `${agentFiles.agentName} recorded no file changes to restore for this rewind.`;
      return changes == null
        ? `${agentFiles.agentName} restores files from its own snapshots and names them after the rewind.`
        : `${agentFiles.agentName} restores ${plural(changes, "file")} from its own snapshots and names them after the rewind.`;
    }
    return contextRollback
      ? "No file changes to restore were found for this rewind."
      : "No file paths were reported by the checkpoint preview.";
  })();
  const footerNote = (() => {
    if (filesOnlyAgent) {
      return `${filesOnlyAgent} can't forget messages, so it still remembers what came after this one. ${BRAND.NAME} restores the files only.`;
    }
    if (leavesFiles) {
      return `The agent's conversation context will roll back; no files are restored. Saved ${BRAND.NAME} transcript stays visible.`;
    }
    if (contextRollback) return `The agent's conversation context will roll back. Saved ${BRAND.NAME} transcript stays visible.`;
    return "Conversation history is not affected.";
  })();
  const filesHeading = leavesFiles
    ? "Files that stay as they are"
    : contextRollback ? `Files ${BRAND.NAME} can restore` : "Files that will be restored";
  const filesCountLabel = leavesFiles
    ? agentFiles?.fileChanges != null ? plural(agentFiles.fileChanges, "file change") : ""
    : plural(filesCount, "file");

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title={contextRollback ? "Rewind chat context" : "Undo file changes"}
      // No files listed: no counts either ("+0 / -0" over an empty list said nothing).
      description={preview.filesChanged.length > 0 ? (
        <span className="rounded-md border border-amber-200/10 bg-amber-300/[0.06] px-2 py-0.5 font-mono text-[10px] text-amber-100/58">
          +{preview.insertions} / -{preview.deletions}
        </span>
      ) : undefined}
      tone="error"
      icon={<GitDiff size={16} weight="regular" />}
      width={860}
      maxHeight="88vh"
      // The diff colors are written for this dark surface in every theme.
      panelStyle={{ background: "#101018" }}
      bodyStyle={{ padding: "16px 20px" }}
      // The key that answered this dialog is not also the chat's Escape.
      onEscapeKeyDown={(event) => event.stopPropagation()}
      actions={[
        { label: "Cancel", onClick: onCancel, variant: "secondary" },
        { label: confirmLabel, onClick: onConfirm, variant: "solid", autoFocus: true },
      ]}
    >
          <div className="rounded-md border border-fg/[0.06] bg-black/18 px-4 py-3">
            <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-fg/35">Revert to before</div>
            <div className="mt-2 text-[13px] leading-5 text-fg/86">"{messagePreview || "User message"}"</div>
            <div className="mt-1 font-mono text-[11px] text-fg/38">{formatSentAt(request.timestamp)}</div>
          </div>

          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="text-[12px] font-medium text-fg/70">
                {filesHeading}
              </div>
              <div className="font-mono text-[11px] text-fg/42">
                {filesCountLabel}
              </div>
            </div>

            <div className="overflow-hidden rounded-md border border-fg/[0.07] bg-fg/[0.018]">
              {files.length ? files.map((file) => {
                const expanded = expandedPath === file.path;
                return (
                  <div key={file.path} className="border-b border-fg/[0.045] last:border-b-0">
                    <button
                      type="button"
                      className={cn(
                        "grid w-full grid-cols-[18px_18px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5 text-left transition-colors",
                        expanded ? "bg-fg/[0.045]" : "hover:bg-fg/[0.028]",
                      )}
                      onClick={() => toggleFile(file)}
                    >
                      {expanded ? <CaretDown size={12} className="text-fg/45" /> : <CaretRight size={12} className="text-fg/35" />}
                      {statusIcon(file.status)}
                      <div className="min-w-0">
                        <div className="truncate text-[12px] text-fg/78" title={file.path}>{file.path}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-fg/35">{statusLabel(file.status)}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                        <span className="text-emerald-300/70">+{file.additions}</span>
                        <span className="text-red-300/70">-{file.deletions}</span>
                        {!file.diffAvailable ? (
                          <span title="Diff preview unavailable">
                            <WarningCircle size={13} className="text-amber-200/55" />
                          </span>
                        ) : null}
                      </div>
                    </button>
                    {expanded ? (
                      <DiffPreview
                        selectedFile={file}
                        activeDiff={activeDiff}
                        loadState={activeDiffLoadState}
                      />
                    ) : null}
                  </div>
                );
              }) : (
                <div className="px-3 py-6 text-center text-[12px] text-fg/38">
                  {noFilesListed}
                </div>
              )}
            </div>
          </div>

          {preview.skippedFiles?.length ? (
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <div className="text-[12px] font-medium text-fg/70">Left as they are</div>
                <div className="font-mono text-[11px] text-fg/42">
                  {preview.skippedFiles.length} file{preview.skippedFiles.length === 1 ? "" : "s"}
                </div>
              </div>
              <div className="overflow-hidden rounded-md border border-fg/[0.07] bg-fg/[0.018]">
                {preview.skippedFiles.map((file) => (
                  <div
                    key={file.path}
                    className="grid grid-cols-[18px_minmax(0,1fr)] items-center gap-2 border-b border-fg/[0.045] px-3 py-2.5 last:border-b-0"
                  >
                    <WarningCircle size={13} className="text-amber-200/55" />
                    <div className="min-w-0">
                      <div className="truncate text-[12px] text-fg/78" title={file.path}>{file.path}</div>
                      <div className="mt-0.5 text-[11px] text-fg/42">{skippedReasonLabel(file.reason)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {filesOnlyAgent ? (
            <Banner
              layout="inline"
              announce={false}
              style={{ marginTop: 16 }}
              model={{ id: "rewind-files-only", tone: "warning", title: footerNote }}
            />
          ) : (
            <div className="mt-4 rounded-md border border-fg/[0.055] bg-black/14 px-3 py-2 text-[12px] text-fg/48">
              {footerNote}
            </div>
          )}
    </Dialog>
  );
}
