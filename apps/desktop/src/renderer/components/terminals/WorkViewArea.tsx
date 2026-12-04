import { providerDisplayLabel } from "../../../shared/pendingInputLabels";
import { SponsoredTerminalViewer } from "../chat/sponsored/SponsoredTerminalViewer";
import { lazy, Suspense, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { RemoteMachineUpdateGate } from "../remoteTargets/RemoteMachineUpdateGate";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { STANDARD_EASE } from "../../lib/motion";
import { previewRowsFromTranscript, transcriptUsesAlternateScreen } from "./terminalPreviewRows";
import {
  ArrowClockwise,
  ArrowUp,
  Chats,
  Code,
  SpinnerGap,
} from "@phosphor-icons/react";
import type {
  AgentChatSession,
  AgentChatSlashCommand,
  ChatTerminalPreviewResult,
  LaneLinearIssue,
  LaneSummary,
  OpenProjectBinding,
  TerminalResumeProvider,
  TerminalResumeLaunchConfig,
  TerminalSessionSummary,
  TerminalSnapshotCell,
  TerminalSnapshotRow,
} from "../../../shared/types";
import { useAppStore, type WorkDraftKind, type WorkGridSet } from "../../state/appStore";
import { findGridSetForSession } from "../../lib/workGrid";
import type { DropEdge } from "../ui/paneTreeOps";
import { WorkGridView, SingleSessionGridDropZone } from "./WorkGridView";
import { fgTint } from "../lanes/laneDesignTokens";

const EMPTY_GRID_SETS: WorkGridSet[] = [];
// xterm loads with the first terminal, not with the Work page (LazyTerminalView).
import { scheduleTerminalViewPreload, TerminalView } from "./LazyTerminalView";
import { ToolLogo } from "./ToolLogos";
import { AgentChatPane, type AgentChatSessionCreatedOptions } from "../chat/AgentChatPane";
const SavedTerminalCopyView = lazy(() =>
  import("./SavedTerminalCopy").then((m) => ({ default: m.SavedTerminalCopyView })),
);
import { isSavedTerminalSession } from "../../state/cloudSavedTerminals";
import { ChatCommandMenu, handleCommandMenuKeyDown, type ChatCommandMenuHandle, type ChatCommandMenuItem } from "../chat/ChatCommandMenu";
import {
  composerTriggerSpansWholeDraft,
  detectComposerTrigger,
  replaceComposerTriggerSpan,
  type ComposerTrigger,
} from "../../../shared/composerTriggers";
import { ChatComposerShell } from "../chat/ChatComposerShell";
import { CliLaunchChips } from "./CliLaunchChips";
import { WorkStartSurface } from "./WorkStartSurface";
import { useRemoteConnectionMark } from "../../state/projectMachines";
import { hasPendingComposerDock, onSendHandoffSettle, startedWithSendHandoff } from "../chat/launch/chatLaunchDock";
import { WorkToolPickerBackdrop } from "./WorkToolPickerBackdrop";
import { SceneFrost } from "../../scene/SceneFrost";
import { useBackgroundContextMenu } from "../../scene/BackgroundContextMenu";
import { CliSessionWorkSurfaceHeader } from "./CliSessionWorkSurfaceHeader";
import { SessionCloudLaneButton } from "../cloudLane/CloudLaneHeaderButton";
import { CliActionsScope, CliActionsSidePane, CliActionsToggle, CliPromptSlot } from "./CliAgentPane";
import { CliSignInSlot } from "./CliSignInSlot";
import { CliInputModeToggle, WorkCliInputBox } from "./WorkCliInputBox";
import { isTrackedAgentCliToolType } from "../../../shared/types";
import {
  CLI_CONTINUE_DRAFT_CHANGED_EVENT,
  moveCliInputQueueToContinueDraft,
  useCliInputMode,
} from "./cliInputBoxState";
import { useWorkSidebarTool } from "./useWorkSidebarTool";
import { isChatToolType, primarySessionLabel, providerFromChatToolType, stripTerminalLabelControls, formatToolTypeLabel } from "../../lib/sessions";
import { SmartTooltip } from "../ui/SmartTooltip";
import { cn } from "../ui/cn";
import {
  launchProfileForTerminalSession,
  terminalSessionCanResume,
  mergeContinuationLaunch,
  recoverImportedContinuationLaunch,
  type WorkPtyLaunchArgs,
  type WorkPtyLaunchResult,
} from "./cliLaunch";
import type {
  ExternalSessionImportResult,
  ExternalSessionSource,
  ExternalSessionSummary,
} from "./importSessions/contract";
import { useWorkLaneContextMenu } from "./useWorkLaneContextMenu";
import { copyLaunchPromptToClipboard } from "../../lib/launchPromptClipboard";
import { useSentPromptHistory } from "../chat/chatPromptHistory";
import { isImeComposing } from "../../lib/imeComposition";
import { noChatMachineError, withChatPin } from "../chat/chatMachinePin";
import { useWorkInputFocusOnChatSwitch } from "../work/workShortcuts";
import { sessionLaneDisplayName } from "../../../shared/laneDisplayName";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

function isRunningPtySession(
  session: TerminalSessionSummary | null | undefined,
): session is TerminalSessionSummary & { ptyId: string } {
  return Boolean(
    session
    && session.status === "running"
    && session.ptyId
    && !isChatToolType(session.toolType),
  );
}

function isAgentCliSession(session: TerminalSessionSummary): boolean {
  return Boolean(
    session.toolType
    && session.toolType !== "shell"
    && !isChatToolType(session.toolType),
  );
}

function stoppedBySignal(exitCode: number | null | undefined): boolean {
  return exitCode === 130 || exitCode === 143;
}

function terminalExitLabel(exitCode: number | null | undefined): string | null {
  if (exitCode == null || exitCode === 0) return null;
  return stoppedBySignal(exitCode) ? "Stopped" : `Exit ${exitCode}`;
}

function stripTerminalControls(value: string): string {
  return stripTerminalLabelControls(value).replace(/\r(?!\n)/g, "\n");
}

const XTERM_16_COLORS = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
] as const;

function rgbColor(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const safe = Math.max(0, Math.min(0xffffff, Math.floor(value)));
  return `#${safe.toString(16).padStart(6, "0")}`;
}

function paletteColor(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const index = Math.max(0, Math.min(255, Math.floor(value)));
  if (index < XTERM_16_COLORS.length) return XTERM_16_COLORS[index];
  if (index >= 16 && index <= 231) {
    const offset = index - 16;
    const r = Math.floor(offset / 36);
    const g = Math.floor((offset % 36) / 6);
    const b = offset % 6;
    const channel = (part: number) => part === 0 ? 0 : 55 + part * 40;
    return rgbColor((channel(r) << 16) + (channel(g) << 8) + channel(b));
  }
  const gray = 8 + (index - 232) * 10;
  return rgbColor((gray << 16) + (gray << 8) + gray);
}

function cellColor(mode: "default" | "palette" | "rgb", value: number | null): string | undefined {
  if (mode === "rgb") return rgbColor(value);
  if (mode === "palette") return paletteColor(value);
  return undefined;
}

function styleForSnapshotCell(cell: TerminalSnapshotCell): CSSProperties {
  let color = cellColor(cell.fgMode, cell.fg);
  let backgroundColor = cellColor(cell.bgMode, cell.bg);
  if (cell.inverse) {
    const nextColor = backgroundColor;
    backgroundColor = color;
    color = nextColor;
  }
  return {
    ...(color ? { color } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(cell.bold ? { fontWeight: 700 } : {}),
    ...(cell.dim ? { opacity: 0.65 } : {}),
    ...(cell.italic ? { fontStyle: "italic" } : {}),
    ...(cell.underline || cell.strikethrough
      ? { textDecoration: [cell.underline ? "underline" : "", cell.strikethrough ? "line-through" : ""].filter(Boolean).join(" ") }
      : {}),
  };
}

function styleKey(style: CSSProperties): string {
  return [
    style.color ?? "",
    style.backgroundColor ?? "",
    style.fontWeight ?? "",
    style.opacity ?? "",
    style.fontStyle ?? "",
    style.textDecoration ?? "",
  ].join("|");
}

function stableKeyHash(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
}

function withStableDuplicateKeys<T>(
  items: T[],
  fingerprint: (item: T) => string,
): Array<{ item: T; key: string }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = stableKeyHash(fingerprint(item));
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    return { item, key: count ? `${base}:${count}` : base };
  });
}

function isTrimmedBlankCell(cell: TerminalSnapshotCell | undefined): boolean {
  return Boolean(
    cell
    && (cell.text || " ") === " "
    && cell.bgMode === "default"
    && !cell.inverse,
  );
}

function snapshotRuns(row: TerminalSnapshotRow): Array<{ text: string; style: CSSProperties }> {
  let cells = row.cells;
  let end = cells.length;
  while (end > 1 && isTrimmedBlankCell(cells[end - 1])) end -= 1;
  cells = cells.slice(0, end);

  const runs: Array<{ text: string; style: CSSProperties }> = [];
  for (const cell of cells) {
    const text = cell.text || " ";
    const style = styleForSnapshotCell(cell);
    const last = runs[runs.length - 1];
    if (last && styleKey(last.style) === styleKey(style)) {
      last.text += text;
    } else {
      runs.push({ text, style });
    }
  }
  if (!runs.length) return [{ text: row.text || " ", style: {} }];
  return runs;
}

const TUI_FRAME_CHARS = /[╭╮╰╯│─┌┐└┘├┤┬┴┼▐▌▀▄█▛▜▝▘]/;

function cellHasVisibleStyle(cell: TerminalSnapshotCell): boolean {
  const hasText = (cell.text || " ") !== " ";
  const hasTextStyle = (
    cell.fgMode !== "default"
    || cell.bgMode !== "default"
    || Boolean(cell.bold)
    || Boolean(cell.dim)
    || Boolean(cell.italic)
    || Boolean(cell.underline)
    || Boolean(cell.inverse)
    || Boolean(cell.strikethrough)
  );
  if (hasText) return hasTextStyle;
  return cell.bgMode !== "default" || Boolean(cell.inverse);
}

function snapshotLooksLikeTui(rows: TerminalSnapshotRow[]): boolean {
  let nonBlankRows = 0;
  let styledCells = 0;
  for (const row of rows) {
    const text = row.text.trimEnd();
    const visibleStyleCells = row.cells.filter(cellHasVisibleStyle).length;
    if (text.trim() || visibleStyleCells > 0) nonBlankRows += 1;
    if (TUI_FRAME_CHARS.test(text)) return true;
    styledCells += visibleStyleCells;
  }
  return nonBlankRows >= 3 && styledCells >= 8;
}

/** The most rows an ended session's replayed transcript shows, newest last. */
const ENDED_PREVIEW_MAX_ROWS = 400;

/**
 * A full-screen CLI that exited left only the normal screen behind, and its
 * raw transcript is cursor moves with the spaces left out: play it into an
 * off-screen terminal to show the rows it drew.
 */
function previewNeedsReplay(preview: ChatTerminalPreviewResult | null): boolean {
  return preview != null
    && !previewShowsSnapshot(preview)
    && transcriptUsesAlternateScreen(preview.transcript ?? "");
}

/** Whether the ended pane shows the machine's stored screen rows. */
function previewShowsSnapshot(preview: ChatTerminalPreviewResult | null): boolean {
  const rows = preview?.snapshot?.visibleRows ?? [];
  return rows.length > 0 && (
    preview?.session?.status === "running"
    || !preview?.transcript
    || snapshotLooksLikeTui(rows)
  );
}

function TerminalSnapshotTranscript({ rows }: { rows: TerminalSnapshotRow[] }) {
  const renderedRows = useMemo(() => withStableDuplicateKeys(rows, (row) => [
    row.text,
    row.wrapped ? "wrapped" : "plain",
    ...row.cells.map((cell) => [
      cell.text,
      cell.fg,
      cell.bg,
      cell.fgMode,
      cell.bgMode,
      cell.bold ? "bold" : "",
      cell.dim ? "dim" : "",
      cell.italic ? "italic" : "",
      cell.underline ? "underline" : "",
      cell.inverse ? "inverse" : "",
      cell.strikethrough ? "strikethrough" : "",
    ].join("\u0001")),
  ].join("\u0002")).map(({ item: row, key }) => ({
    key,
    runs: withStableDuplicateKeys(snapshotRuns(row), (run) => `${run.text}\u0001${styleKey(run.style)}`),
  })), [rows]);

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-md border border-fg/[0.06] bg-black/20 p-3 font-mono text-[11px] leading-relaxed text-fg/75">
      {renderedRows.map((row) => (
        <div key={row.key} className="min-h-[1.25em] whitespace-pre">
          {row.runs.map(({ item: run, key }) => (
            <span key={key} style={run.style}>
              {run.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

type CommandMenuAnchor = { top: number; left: number; bottom: number };

function getCommandMenuAnchor(element: HTMLElement | null): CommandMenuAnchor | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom, left: rect.left + 16 };
}

function continuationProviderForSession(session: TerminalSessionSummary): TerminalResumeProvider | null {
  const profile = launchProfileForTerminalSession(session);
  return profile && profile !== "shell" ? profile : null;
}

function canContinueAgentCliSession(session: TerminalSessionSummary): boolean {
  return Boolean(
    session.tracked
    && continuationProviderForSession(session)
    && (session.resumeMetadata || session.resumeCommand)
    && terminalSessionCanResume(session),
  );
}

function continuationProviderLabel(provider: TerminalResumeProvider | null): string {
  if (provider === "claude") return "Claude Code";
  if (provider === "cursor") return "Cursor Agent";
  return providerDisplayLabel(provider, "agent CLI");
}

// The continue box's unsent text, per session, so switching tabs or tiles does
// not lose it. The component is keyed by session id, so one instance only ever
// reads and writes its own session's key.
const CLI_CONTINUE_DRAFT_KEY_PREFIX = "ade.work.cliContinueDraft.";

function readCliContinueDraft(sessionId: string): string {
  try {
    return window.localStorage.getItem(`${CLI_CONTINUE_DRAFT_KEY_PREFIX}${sessionId}`) ?? "";
  } catch {
    return "";
  }
}

function writeCliContinueDraft(sessionId: string, text: string): void {
  try {
    const key = `${CLI_CONTINUE_DRAFT_KEY_PREFIX}${sessionId}`;
    if (text.trim()) window.localStorage.setItem(key, text);
    else window.localStorage.removeItem(key);
  } catch {
    // Storage full or unavailable: the draft just is not kept.
  }
}

function WorkCliContinuationComposer({
  session,
  runtimePin,
  onContinue,
}: {
  session: TerminalSessionSummary;
  runtimePin: OpenProjectBinding | null;
  onContinue?: (
    session: TerminalSessionSummary,
    text: string,
    launch: TerminalResumeLaunchConfig | null,
  ) => Promise<void> | void;
}) {
  const provider = continuationProviderForSession(session);
  const providerLabel = continuationProviderLabel(provider);
  // Mirror the active chat composer's model pill: resolve the model the session was
  // launched with (recorded on its resume metadata) so we show the same glyph + name.
  const storedLaunch = session.resumeMetadata?.launch ?? null;
  const importedProvider = session.resumeMetadata?.importedFrom?.provider ?? null;
  const importedTargetId = session.resumeMetadata?.importedFrom?.targetId?.trim() || "";
  const storedLaunchFingerprint = JSON.stringify([
    storedLaunch?.model ?? null,
    storedLaunch?.reasoningEffort ?? null,
    storedLaunch?.fastMode ?? null,
    storedLaunch?.codexFastMode ?? null,
    storedLaunch?.permissionMode ?? null,
    storedLaunch?.codexApprovalPolicy ?? null,
    storedLaunch?.codexSandbox ?? null,
    storedLaunch?.codexConfigSource ?? null,
    storedLaunch?.claudePermissionMode ?? null,
    storedLaunch?.droidPermissionMode ?? null,
    storedLaunch?.musePermissionMode ?? null,
    storedLaunch?.devinPermissionMode ?? null,
  ]);
  const storedLaunchRef = useRef(storedLaunch);
  storedLaunchRef.current = storedLaunch;
  const recoveryIdentity = `${session.id}:${provider ?? ""}:${importedProvider ?? ""}:${importedTargetId}:${storedLaunchFingerprint}`;
  const appliedRecoveryIdentityRef = useRef<string | null>(null);
  const [resolvedLaunch, setResolvedLaunch] = useState<TerminalResumeLaunchConfig | null>(storedLaunch);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const commandMenuRef = useRef<ChatCommandMenuHandle | null>(null);
  const [draft, setDraft] = useState(() => readCliContinueDraft(session.id));
  useEffect(() => {
    writeCliContinueDraft(session.id, draft);
  }, [draft, session.id]);
  // Texts the running CLI's input box still had waiting when the CLI ended
  // land here, where sending continues the session.
  useEffect(() => {
    const reread = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      if (detail?.sessionId === session.id) setDraft(readCliContinueDraft(session.id));
    };
    window.addEventListener(CLI_CONTINUE_DRAFT_CHANGED_EVENT, reread);
    moveCliInputQueueToContinueDraft(session.id);
    return () => window.removeEventListener(CLI_CONTINUE_DRAFT_CHANGED_EVENT, reread);
  }, [session.id]);
  const [slashCommands, setSlashCommands] = useState<AgentChatSlashCommand[]>([]);
  const [commandMenuTrigger, setCommandMenuTrigger] = useState<ComposerTrigger | null>(null);
  const [commandMenuAnchor, setCommandMenuAnchor] = useState<CommandMenuAnchor | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const sentPromptHistory = useSentPromptHistory();
  const launchPromptClipboardEnabled = useAppStore((s) => s.promptClipboardCopyEnabled);

  useEffect(() => {
    let cancelled = false;
    const currentStoredLaunch = storedLaunchRef.current;
    if (appliedRecoveryIdentityRef.current !== recoveryIdentity) {
      appliedRecoveryIdentityRef.current = recoveryIdentity;
      setResolvedLaunch(currentStoredLaunch);
    }
    // Historical imports often stored only one launch field (or an empty
    // object), so the presence of a permission or fast-mode value must not
    // prevent recovery of the model and reasoning effort.
    if (provider !== "codex" || (
      currentStoredLaunch?.model?.trim()
      && currentStoredLaunch?.reasoningEffort?.trim()
      && (currentStoredLaunch?.permissionMode || (
        currentStoredLaunch?.codexApprovalPolicy && currentStoredLaunch?.codexSandbox
      ))
    )) return () => {
      cancelled = true;
    };
    // Native provider history is machine-local: the lookup reads the session's
    // own machine. With no machine known, the stored launch stands.
    const request = runtimePin
      ? recoverImportedContinuationLaunch(provider, importedProvider, importedTargetId, runtimePin)
      : null;
    if (!request) return () => {
      cancelled = true;
    };
    void request.then((launch) => {
      if (!cancelled && launch) setResolvedLaunch(mergeContinuationLaunch(launch, currentStoredLaunch));
    }).catch(() => {
      // The native provider transcript may have moved or been compressed.
      // Continuing still uses the durable stored resume command.
    });
    return () => {
      cancelled = true;
    };
  }, [importedProvider, importedTargetId, provider, recoveryIdentity, runtimePin]);

  useEffect(() => {
    let cancelled = false;
    setSlashCommands([]);
    if (!provider) return () => {
      cancelled = true;
    };
    const args = { laneId: session.laneId, provider };
    void (withChatPin(runtimePin, (chatPin) => window.ade.agentChat.slashCommands(args, chatPin)))
      .then((commands) => {
        if (!cancelled) {
          setSlashCommands(commands.filter((command) => command.source !== "local"));
        }
      })
      .catch(() => {
        if (!cancelled) setSlashCommands([]);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, runtimePin, session.laneId]);

  const updateDraft = useCallback((next: string, element: HTMLTextAreaElement | null) => {
    setDraft(next);
    setSubmitError(null);
    // This composer has no file search (sessionId is null), so only slash
    // triggers open the menu — but they open anywhere in the draft.
    const trigger = detectComposerTrigger(next, element?.selectionStart ?? next.length);
    if (trigger?.type === "slash") {
      setCommandMenuTrigger(trigger);
      const anchor = getCommandMenuAnchor(element);
      if (anchor) setCommandMenuAnchor(anchor);
      return;
    }
    setCommandMenuTrigger(null);
  }, []);

  const handleCommandSelect = useCallback((item: ChatCommandMenuItem) => {
    if (item.type !== "command" || !commandMenuTrigger) return;
    const command = slashCommands.find((candidate) => candidate.name.replace(/^\//, "") === item.name);
    const argumentHint = command?.argumentHint && composerTriggerSpansWholeDraft(draft, commandMenuTrigger)
      ? ` ${command.argumentHint}`
      : "";
    const next = replaceComposerTriggerSpan(draft, commandMenuTrigger, `/${item.name}${argumentHint} `);
    setDraft(next.text);
    setCommandMenuTrigger(null);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus({ preventScroll: true });
      try {
        node.setSelectionRange(next.caret, next.caret);
      } catch {
        // selection may not apply if the node is detached; ignore
      }
    });
  }, [commandMenuTrigger, draft, slashCommands]);

  const submit = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || !onContinue) return;
    setSending(true);
    setSubmitError(null);
    try {
      if (launchPromptClipboardEnabled) {
        void copyLaunchPromptToClipboard(text);
      }
      await onContinue(session, text, resolvedLaunch);
      sentPromptHistory.record(text);
      setDraft("");
      setCommandMenuTrigger(null);
    } catch (err) {
      setSubmitError(plainErrorText(err, `${BRAND.NAME} couldn't send that.`));
    } finally {
      setSending(false);
    }
  }, [draft, launchPromptClipboardEnabled, onContinue, resolvedLaunch, sending, sentPromptHistory, session]);

  // Auto-grow from a single-line height (matches the active chat composer): start
  // thin and expand with the draft, capped so the transcript above keeps the room.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  return (
    <div className="shrink-0">
      <ChatComposerShell
        mode="standard"
        className="mx-auto w-full max-w-[var(--chat-column,46rem)]"
        footer={(
          <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-2.5 py-1.5">
            <CliLaunchChips launch={resolvedLaunch} providerLabel={providerLabel} />
            <button
              type="button"
              disabled={sending || !draft.trim()}
              onClick={() => void submit()}
              aria-label="Send"
              className={cn(
                "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-all",
                sending || !draft.trim()
                  ? "bg-fg/[0.06] text-muted-fg/20"
                  : "bg-white/90 text-zinc-900 hover:bg-white",
              )}
            >
              {sending ? <SpinnerGap size={14} className="animate-spin" /> : <ArrowUp size={14} weight="bold" />}
            </button>
          </div>
        )}
      >
        <ChatCommandMenu
          ref={commandMenuRef}
          trigger={commandMenuTrigger}
          slashCommands={slashCommands.map((command) => ({
            name: command.name.replace(/^\//, ""),
            description: command.description,
            argumentHint: command.argumentHint,
            source: command.source,
          }))}
          anchor={commandMenuAnchor}
          onSelect={handleCommandSelect}
          onClose={() => setCommandMenuTrigger(null)}
        />
        <textarea
          ref={textareaRef}
          value={draft}
          rows={1}
          disabled={sending}
          onChange={(event) => updateDraft(event.currentTarget.value, event.currentTarget)}
          onKeyDown={(event) => {
            if (commandMenuTrigger && handleCommandMenuKeyDown(event, commandMenuRef, () => setCommandMenuTrigger(null))) {
              return;
            }
            // Enter with the menu open but nothing matching closes the menu
            // instead of sending a half-typed `/comp` to the CLI; a second
            // Enter sends the text as typed.
            if (commandMenuTrigger && event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
              event.preventDefault();
              setCommandMenuTrigger(null);
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
              event.preventDefault();
              void submit();
            }
          }}
          className="block w-full resize-none overflow-y-auto bg-transparent px-4 py-2.5 text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-fg/88 outline-none placeholder:text-muted-fg/35 disabled:cursor-not-allowed disabled:opacity-60"
          placeholder={`Type to continue this ${providerLabel} session...`}
          aria-label={`Continue ${providerLabel} session`}
        />
      </ChatComposerShell>
      {submitError ? (
        <div className="mt-2 rounded-md border border-red-500/20 bg-red-500/5 px-3 py-2 text-[11px] text-red-300">
          {submitError}
        </div>
      ) : null}
    </div>
  );
}

function ClosedCliSessionSurface({
  session,
  lanes,
  runtimePin = null,
  layoutVariant,
  onInfoClick,
  onContextMenu,
  onContinue,
  onResume,
  onToggleToolsPane,
  toolsPaneOpen,
  onOpenFullView,
}: {
  session: TerminalSessionSummary;
  lanes: LaneSummary[];
  runtimePin?: OpenProjectBinding | null;
  layoutVariant: "standard" | "grid-tile";
  onOpenFullView?: () => void;
  onInfoClick?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onContextMenu?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onContinue?: (
    session: TerminalSessionSummary,
    text: string,
    launch: TerminalResumeLaunchConfig | null,
  ) => Promise<void> | void;
  onResume?: (session: TerminalSessionSummary) => Promise<void> | void;
  onToggleToolsPane?: () => void;
  toolsPaneOpen?: boolean;
}) {
  const [preview, setPreview] = useState<ChatTerminalPreviewResult | null>(null);
  // undefined while the transcript replay runs; null when it gave no rows.
  const [replayedRows, setReplayedRows] = useState<TerminalSnapshotRow[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const showComposer = canContinueAgentCliSession(session);
  const exitLabel = terminalExitLabel(session.exitCode);
  const endedTime = session.endedAt
    ? new Date(session.endedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
  const endedLabel = endedTime ? `Ended ${endedTime}` : "Session ended";

  const handleResume = useCallback(async () => {
    if (resuming) return;
    setResuming(true);
    setResumeError(null);
    try {
      await onResume?.(session);
    } catch (err) {
      setResumeError(plainErrorText(err, `${BRAND.NAME} couldn't resume the session.`));
    } finally {
      setResuming(false);
    }
  }, [onResume, resuming, session]);

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setReplayedRows(undefined);
    setError(null);
    const args = { terminalId: session.id, maxBytes: 160_000 };
    void (runtimePin
      ? window.ade.terminal.preview(args, runtimePin)
      : Promise.reject(noChatMachineError()))
      .then(async (result) => {
        if (cancelled) return;
        setPreview(result);
        if (!previewNeedsReplay(result)) return;
        const rows = await previewRowsFromTranscript(
          result.transcript ?? "",
          { cols: result.snapshot?.cols ?? 100, rows: result.snapshot?.rows },
          ENDED_PREVIEW_MAX_ROWS,
        );
        if (!cancelled) setReplayedRows(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(plainErrorText(err, `${BRAND.NAME} couldn't read the session history.`));
      });
    return () => {
      cancelled = true;
    };
  }, [runtimePin, session.id, session.endedAt, session.status]);

  const useSnapshotPreview = previewShowsSnapshot(preview);
  const needsReplay = useMemo(() => previewNeedsReplay(preview), [preview]);
  const previewRows = useSnapshotPreview ? preview?.snapshot?.visibleRows ?? [] : needsReplay ? replayedRows : null;
  const transcriptText = stripTerminalControls(preview?.transcript ?? "").trimEnd()
    || session.lastOutputPreview
    || session.summary
    || "No transcript was captured for this session.";

  const agentCli = Boolean(session.tracked && isTrackedAgentCliToolType(session.toolType));
  return (
    <CliActionsScope session={session} runtimePin={runtimePin} enabled={agentCli}>
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[color:var(--chat-canvas-bg)]">
      {layoutVariant !== "grid-tile" ? (
        <CliSessionWorkSurfaceHeader
          session={session}
          lanes={lanes}
          onInfoClick={onInfoClick}
          onContextMenu={onContextMenu}
          onToggleToolsPane={onToggleToolsPane}
          toolsPaneOpen={toolsPaneOpen}
          onOpenFullView={onOpenFullView}
          runtimePin={runtimePin}
          leadingTrailingAction={agentCli ? <CliActionsToggle /> : undefined}
        />
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 py-3">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-fg/[0.06] pb-2">
          <div className="min-w-0 truncate text-[11px] text-muted-fg/60">
            {endedLabel}
            {exitLabel ? ` · ${exitLabel}` : ""}
          </div>
          {showComposer && onResume ? (
            <button
              type="button"
              disabled={resuming}
              onClick={() => void handleResume()}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-emerald-300/25 bg-emerald-500/[0.12] px-2.5 text-[11px] font-medium text-emerald-100 transition-colors hover:border-emerald-300/40 hover:bg-emerald-500/[0.18] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {resuming ? <SpinnerGap size={13} className="animate-spin" /> : <ArrowClockwise size={13} weight="bold" />}
              Resume
            </button>
          ) : null}
        </div>
        {error || resumeError ? (
          <div className="shrink-0 rounded-md border border-red-500/20 bg-red-500/5 px-3 py-2 text-[11px] text-red-300">
            {resumeError ?? error}
          </div>
        ) : null}
        {previewRows?.length ? (
          <TerminalSnapshotTranscript rows={previewRows} />
        ) : needsReplay && previewRows === undefined ? (
          // The rows are on their way: no flash of the raw transcript first.
          <div className="flex-1" />
        ) : (
          <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md border border-fg/[0.06] bg-black/20 p-3 font-mono text-[11px] leading-relaxed text-fg/75">
            {transcriptText}
          </pre>
        )}
        {showComposer ? (
          <WorkCliContinuationComposer
            key={session.id}
            session={session}
            runtimePin={runtimePin}
            onContinue={onContinue}
          />
        ) : null}
        {agentCli && layoutVariant !== "grid-tile" ? <CliActionsSidePane /> : null}
      </div>
    </div>
    </CliActionsScope>
  );
}

/**
 * CLI session work surface: the header + PTY terminal. The PR pill opens the
 * per-lane PR tools tab and does not overlay the terminal.
 */
function CliSessionSurface({
  session,
  lanes,
  runtimePin = null,
  stopping = false,
  layoutVariant = "standard",
  surfaceActive,
  pageActive,
  terminalVisible,
  onInfoClick,
  onContextMenu,
  onStopRunningSession,
  onToggleToolsPane,
  toolsPaneOpen,
  onOpenFullView,
}: {
  session: TerminalSessionSummary & { ptyId: string };
  onOpenFullView?: () => void;
  lanes: LaneSummary[];
  /** See `SessionSurface.runtimePin`. */
  runtimePin?: OpenProjectBinding | null;
  stopping?: boolean;
  layoutVariant?: "standard" | "grid-tile";
  surfaceActive: boolean;
  pageActive: boolean;
  terminalVisible: boolean;
  onInfoClick?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onContextMenu?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
  onToggleToolsPane?: () => void;
  toolsPaneOpen?: boolean;
}) {
  // A session with no pin runs on the tab's machine, which may be an ADE Cloud computer.
  const boundBinding = useAppStore((state) => state.projectBinding);
  const workSidebar = useWorkSidebarTool(session.laneId, runtimePin);
  // The ADE input box is for a tracked agent CLI only; a raw CLI ADE does not
  // track has no prompt ADE can tell is free.
  const inputBoxAvailable = session.tracked && isTrackedAgentCliToolType(session.toolType);
  const inputMode = useCliInputMode();
  const showInputBox = inputBoxAvailable && inputMode === "box";
  const inputProvider = continuationProviderForSession(session);
  const showSidePane = inputBoxAvailable && layoutVariant !== "grid-tile";
  return (
    <CliActionsScope session={session} runtimePin={runtimePin} enabled={inputBoxAvailable}>
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {layoutVariant !== "grid-tile" ? (
        <CliSessionWorkSurfaceHeader
          session={session}
          lanes={lanes}
          stopping={stopping}
          onInfoClick={onInfoClick}
          onContextMenu={onContextMenu}
          onStopRunningSession={onStopRunningSession}
          onToggleToolsPane={onToggleToolsPane}
          toolsPaneOpen={toolsPaneOpen}
          onOpenFullView={onOpenFullView}
          onTogglePrPane={session.laneId ? () => workSidebar.setTool("pr") : undefined}
          prPaneOpen={workSidebar.tool === "pr"}
          runtimePin={runtimePin}
          prBadgeOnly
          onOpenTool={(tab) => workSidebar.setTool(tab)}
          leadingTrailingAction={inputBoxAvailable ? (
            <>
              <CliActionsToggle />
              <CliInputModeToggle sessionId={session.id} />
            </>
          ) : undefined}
        />
      ) : null}
      <div className="relative min-h-0 w-full flex-1 overflow-hidden">
        <TerminalView
          key={session.id}
          ptyId={session.ptyId}
          sessionId={session.id}
          isActive={surfaceActive}
          isVisible={pageActive && terminalVisible}
          runtimePin={runtimePin}
          toolType={session.toolType}
          imagePasteMode="agent-cli"
          className="h-full w-full"
        />
        {showSidePane ? <CliActionsSidePane /> : null}
        {inputBoxAvailable ? <SponsoredTerminalViewer pin={runtimePin ?? boundBinding} visible={pageActive && terminalVisible} /> : null}
      </div>
      {/* Signed out on the CLI's machine: the chat's sign-in strip and card. */}
      {inputBoxAvailable && session.signInNeeded ? <CliSignInSlot session={session} runtimePin={runtimePin} /> : null}
      <CliPromptSlot>
      {showInputBox ? (
        <WorkCliInputBox
          key={session.id}
          sessionId={session.id}
          laneId={session.laneId || null}
          provider={inputProvider}
          providerLabel={continuationProviderLabel(inputProvider)}
          runtimeState={session.runtimeState}
          pin={runtimePin}
          autoFocus={surfaceActive}
          launch={session.resumeMetadata?.launch ?? null}
        />
      ) : null}
      </CliPromptSlot>
    </div>
    </CliActionsScope>
  );
}

/**
 * One Work session: its chat, CLI or shell, unless its machine runs a build
 * below the owner's minimum; then that machine's update panel instead. A
 * session on the tab's machine has no pin, so the tab's binding decides.
 */
export function SessionSurface(props: ComponentProps<typeof SessionSurfaceBody>) {
  const boundBinding = useAppStore((state) => state.projectBinding);
  return (
    <RemoteMachineUpdateGate binding={props.runtimePin ?? boundBinding}>
      <SessionSurfaceBody {...props} />
    </RemoteMachineUpdateGate>
  );
}

function SessionSurfaceBody({
  session,
  sessionTitleById,
  lanes,
  isActive,
  runtimePin,
  pageActive = true,
  shouldAutofocus = false,
  layoutVariant = "standard",
  terminalVisible = isActive,
  onInfoClick,
  onContextMenu,
  onStopRunningSession,
  stopping = false,
  onOpenChatSession,
  onContinueCliSession,
  onResumeCliSession,
  onToggleToolsPane,
  toolsPaneOpen,
  onToggleTerminalPane,
  onOpenTerminalPane,
  terminalPaneOpen,
  onOpenFullView,
}: {
  session: TerminalSessionSummary;
  sessionTitleById?: ReadonlyMap<string, string>;
  lanes: LaneSummary[];
  isActive: boolean;
  /**
   * Set only for a session that lives on another open binding; `null` means the
   * tab's own machine (the hot path — same calls as before per-session routing).
   * ADE chats take this pin too: after a dropdown switch the live union is
   * empty, so deriving from the lane would unpin send/history onto the new tab.
   */
  runtimePin?: OpenProjectBinding | null;
  pageActive?: boolean;
  shouldAutofocus?: boolean;
  layoutVariant?: "standard" | "grid-tile";
  terminalVisible?: boolean;
  onInfoClick?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onContextMenu?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
  stopping?: boolean;
  onOpenChatSession: (session: AgentChatSession, options?: AgentChatSessionCreatedOptions) => void | Promise<void>;
  onContinueCliSession?: (
    session: TerminalSessionSummary,
    text: string,
    launch: TerminalResumeLaunchConfig | null,
  ) => Promise<void> | void;
  onResumeCliSession?: (session: TerminalSessionSummary) => Promise<void> | void;
  /** Far-right Tools-pane toggle (per-surface header now owns it). */
  onToggleToolsPane?: () => void;
  toolsPaneOpen?: boolean;
  onToggleTerminalPane?: () => void;
  onOpenTerminalPane?: () => void;
  terminalPaneOpen?: boolean;
  /** Focus grid: "open in full view" replaces the Tools toggle in the header. */
  onOpenFullView?: () => void;
}) {
  const isChat = isChatToolType(session.toolType);
  const surfaceActive = pageActive && isActive;
  // Visibility is decoupled from active ownership. `terminalVisible` means "keep
  // this surface rendered and streaming" and defaults to `isActive`, so the
  // single-session/tab callers that omit it are unchanged. The grid passes
  // `terminalVisible` for every tile, so all tiles stay visible while only the
  // focused one (session.id === activeItemId) is active.
  const surfaceVisible = pageActive && terminalVisible;
  if (isChat) {
    return (
      <AgentChatPane
        laneId={session.laneId}
        laneLabel={sessionLaneDisplayName(session)}
        lockSessionId={session.id}
        // The row knows the provider on the switch frame; the pane does not (see
        // AgentChatPane's `lockSessionProvider` doc).
        lockSessionProvider={providerFromChatToolType(session.toolType)}
        sessionTitleById={sessionTitleById}
        hideSessionTabs
        hideLaneToolDrawers
        runtimePin={runtimePin}
        onSessionCreated={onOpenChatSession}
        layoutVariant={layoutVariant}
        isTileActive={surfaceActive}
        isTileVisible={surfaceVisible}
        shouldAutofocusComposer={surfaceActive && shouldAutofocus}
        onToggleToolsPane={onToggleToolsPane}
        toolsPaneOpen={toolsPaneOpen}
        onOpenFullView={onOpenFullView}
        onToggleTerminalPane={onToggleTerminalPane}
        onOpenTerminalPane={onOpenTerminalPane}
        terminalPaneOpen={terminalPaneOpen}
      />
    );
  }
  // A CLI or shell of an ADE Cloud computer at rest: its saved text, read-only.
  if (isSavedTerminalSession(session)) {
    return (
      <Suspense fallback={null}>
        <SavedTerminalCopyView session={session} runtimePin={runtimePin ?? null} />
      </Suspense>
    );
  }
  if (isRunningPtySession(session)) {
    if (isAgentCliSession(session)) {
      return (
        <CliSessionSurface
          session={session}
          lanes={lanes}
          runtimePin={runtimePin}
          stopping={stopping}
          layoutVariant={layoutVariant}
          surfaceActive={surfaceActive}
          pageActive={pageActive}
          terminalVisible={terminalVisible}
          onInfoClick={onInfoClick}
          onContextMenu={onContextMenu}
          onStopRunningSession={onStopRunningSession}
          onToggleToolsPane={onToggleToolsPane}
          toolsPaneOpen={toolsPaneOpen}
          onOpenFullView={onOpenFullView}
        />
      );
    }
    // A plain shell used to be the one Work surface with no header at all —
    // and therefore the one surface you could not open the Tools pane from,
    // even though a shell is exactly where you want Git or the browser beside
    // you. It gets the same header every other CLI surface has; only the
    // terminal's own paste behaviour stays shell-specific.
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {layoutVariant !== "grid-tile" ? (
          <CliSessionWorkSurfaceHeader
            session={session}
            lanes={lanes}
            stopping={stopping}
            onInfoClick={onInfoClick}
            onContextMenu={onContextMenu}
            onStopRunningSession={onStopRunningSession}
            onToggleToolsPane={onToggleToolsPane}
            toolsPaneOpen={toolsPaneOpen}
            onOpenFullView={onOpenFullView}
            runtimePin={runtimePin}
          />
        ) : null}
        <div className="min-h-0 w-full flex-1 overflow-hidden">
          <TerminalView
            key={session.id}
            ptyId={session.ptyId}
            sessionId={session.id}
            isActive={surfaceActive}
            isVisible={pageActive && terminalVisible}
            runtimePin={runtimePin}
            toolType={session.toolType}
            className="h-full w-full"
          />
        </div>
      </div>
    );
  }

  if (isAgentCliSession(session)) {
    return (
      <ClosedCliSessionSurface
        session={session}
        lanes={lanes}
        runtimePin={runtimePin}
        layoutVariant={layoutVariant}
        onInfoClick={onInfoClick}
        onContextMenu={onContextMenu}
        onContinue={onContinueCliSession}
        onResume={onResumeCliSession}
        onToggleToolsPane={onToggleToolsPane}
        toolsPaneOpen={toolsPaneOpen}
        onOpenFullView={onOpenFullView}
      />
    );
  }

  const label = primarySessionLabel(session);
  const toolLabel = session.toolType ? formatToolTypeLabel(session.toolType) : null;
  const rawSummary = session.summary?.trim() || session.goal?.trim() || null;
  // Don't show summary if it just repeats the title
  const summary = rawSummary && rawSummary !== label && !rawSummary.startsWith(label) ? rawSummary : null;
  const endedTime = session.endedAt
    ? new Date(session.endedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
  const exitLabel = terminalExitLabel(session.exitCode);

  return (
    <div
      className="flex h-full w-full items-center justify-center px-6"
      style={{
        background: `radial-gradient(circle at top, ${fgTint(5)} 0%, transparent 42%), var(--color-card)`,
      }}
    >
      <div className="ade-liquid-glass-menu flex w-full max-w-md flex-col gap-4 rounded-lg px-5 py-5">
        {/* Header: tool logo + session name */}
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md" style={{ background: fgTint(5) }}>
            <ToolLogo toolType={session.toolType} size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-fg">{label}</div>
            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-fg/70">
              {toolLabel && <span>{toolLabel}</span>}
              {toolLabel && endedTime && <span>·</span>}
              {endedTime && <span>Ended {endedTime}</span>}
              {exitLabel && (
                <>
                  <span>·</span>
                  <span className={stoppedBySignal(session.exitCode) ? "text-amber-300" : "text-red-400"}>{exitLabel}</span>
                </>
              )}
            </div>
          </div>
          {/* The lane's cloud button, as a live session's header has it. */}
          <SessionCloudLaneButton session={session} runtimePin={runtimePin ?? null} />
        </div>

        {/* Summary */}
        {summary && (
          <div className="text-[12px] leading-relaxed text-muted-fg">
            {summary.length > 300 ? `${summary.slice(0, 300).trimEnd()}…` : summary}
          </div>
        )}

        {/* Session ID */}
        <div className="flex items-center gap-2 text-[10px] text-muted-fg/50">
          <span className="font-mono">{session.id}</span>
        </div>

      </div>
    </div>
  );
}

const WORK_AREA_MODE_TRANSITION = { duration: 0.3, ease: STANDARD_EASE } as const;
const WORK_AREA_DOCK_TRANSITION = { duration: 0.14, ease: STANDARD_EASE } as const;

/**
 * `custom` = a quick swap (no blur): a composer dock, or a chat switching to
 * a new draft.
 *
 * At rest the layer has no filter at all (`transitionEnd`), not `blur(0px)`:
 * a filter on the whole Work area that holds a composited child (the usage
 * chart's canvas, a chat's scroller) makes Chromium draw the whole area as
 * one more window-sized layer, about 48 MB of tiles on a large screen. The
 * blur is the same at 0 px, so nothing on screen changes. Motion animates the
 * exit blur up from `none` as from 0 px.
 */
const WORK_AREA_MODE_VARIANTS = {
  enter: (dock: boolean) => (dock
    ? { opacity: 1, scale: 1 }
    : { opacity: 0, filter: "blur(12px)", scale: 0.992 }),
  visible: {
    opacity: 1,
    filter: "blur(0px)",
    scale: 1,
    transition: WORK_AREA_MODE_TRANSITION,
    transitionEnd: { filter: "none" },
  },
  exit: (dock: boolean) => (dock
    ? { opacity: 0, scale: 1, transition: WORK_AREA_DOCK_TRANSITION }
    : { opacity: 0, filter: "blur(12px)", scale: 0.992, transition: WORK_AREA_MODE_TRANSITION }),
};

/**
 * One mode layer of the Work area. It is `inert` while it animates out: the
 * leaving layer stays in the page for the exit animation, ahead of the layer
 * that replaces it, so without this a keystroke or a focus helper looking for
 * the first prompt box (`focusWorkInputSoon` after ⌘⇧N) could land in the chat
 * the person just left. React 18 has no `inert` prop, so it is set directly.
 */
function WorkAreaModeLayer({ dock, children }: { dock: boolean; children: React.ReactNode }) {
  const isPresent = useIsPresent();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const layer = ref.current;
    if (!layer) return;
    if (isPresent) layer.removeAttribute("inert");
    else layer.setAttribute("inert", "");
  }, [isPresent]);
  // A reply that answers before the dissolve ends shows at once, not blurred.
  useEffect(() => onSendHandoffSettle((tookOverAtMs) => {
    for (const animation of ref.current?.getAnimations() ?? []) {
      if (animation.playState === "running" && startedWithSendHandoff(animation, tookOverAtMs)) animation.finish();
    }
  }), []);
  return (
    <motion.div
      ref={ref}
      className="absolute inset-0"
      custom={dock}
      variants={WORK_AREA_MODE_VARIANTS}
      initial="enter"
      animate="visible"
      exit="exit"
    >
      {children}
    </motion.div>
  );
}

const MODE_OPTIONS: Array<{
  kind: WorkDraftKind;
  label: string;
  description: string;
  Icon: typeof Chats;
}> = [
  { kind: "chat", label: "Chat", description: `Compose a new ${BRAND.NAME} chat in this lane.`, Icon: Chats },
  { kind: "cli", label: "CLI", description: "Start a tracked agent CLI session.", Icon: Code },
];


function ModeSwitcherPills({
  draftKind,
  onShowDraftKind,
}: {
  draftKind: WorkDraftKind;
  onShowDraftKind: (kind: WorkDraftKind) => void;
}) {
  return (
    <div className="ade-liquid-glass-pill inline-flex items-center gap-1 rounded-full p-1" data-onboarding-anchor="draft-mode-switch">
      {/* On the page, over the scene picture: frosted without a live blur. */}
      <SceneFrost />
      {MODE_OPTIONS.map((opt) => {
        const active = draftKind === opt.kind;
        const Icon = opt.Icon;
        return (
          <SmartTooltip
            key={opt.kind}
            content={{
              label: opt.label,
              description: opt.description,
              effect: active ? "This start mode is selected." : undefined,
            }}
          >
            <button
              type="button"
              className={cn(
                "inline-flex min-h-[36px] items-center gap-2 rounded-full px-4 py-2 text-[12px] font-medium transition-all",
                active && "ade-work-tab-active",
              )}
              style={{
                background: active ? undefined : "transparent",
                color: active ? "var(--color-fg)" : "var(--color-muted-fg)",
                cursor: "pointer",
                border: "none",
              }}
              onClick={() => onShowDraftKind(opt.kind)}
            >
              <Icon size={14} weight="regular" className="shrink-0 opacity-80" />
              {opt.label}
            </button>
          </SmartTooltip>
        );
      })}
    </div>
  );
}

export function WorkViewArea({
  pageActive = true,
  lanes,
  sessions,
  visibleSessions,
  activeItemId,
  draftKind,
  draftLaneId = null,
  draftMachineId = null,
  draftContextTargetId = null,
  onContinueCliSession,
  onResumeCliSession,
  onSelectItem,
  onCloseItem: _onCloseItem,
  onOpenChatSession,
  onLaunchPtySession,
  onImportedSession,
  onOpenExistingImportedSession,
  onDraftLaneChange,
  onDraftMachineChange,
  onShowDraftKind,
  closingPtyIds,
  onContextMenu,
  workSidebarOpen = false,
  onToggleWorkSidebar,
  terminalPaneOpen = false,
  onToggleTerminalPane,
  onOpenTerminalPane,
  initialLinearIssueContext = null,
  initialLinearIssueContextSource = "lane_link",
  initialModelId = null,
  onInitialLinearIssueContextConsumed,
  suppressDraftLaunchNavigation = false,
  onGoToLane: _onGoToLane,
  onInfoClick,
  onStopRunningSession,
  gridSets = EMPTY_GRID_SETS,
  onAddSessionToGrid,
  onCreateGridFromSingle,
  onRemoveSessionFromGrid,
  resolveSessionRuntimePin,
}: {
  pageActive?: boolean;
  lanes: LaneSummary[];
  /** Open-session cross-machine union; active and grid lookups must use it. */
  sessions: TerminalSessionSummary[];
  visibleSessions: TerminalSessionSummary[];
  activeItemId: string | null;
  draftKind: WorkDraftKind;
  draftLaneId?: string | null;
  draftMachineId?: string | null;
  draftContextTargetId?: string | null;
  onSelectItem: (sessionId: string) => void;
  onCloseItem: (sessionId: string) => void;
  onOpenChatSession: (session: AgentChatSession, options?: AgentChatSessionCreatedOptions) => void | Promise<void>;
  onLaunchPtySession: (args: WorkPtyLaunchArgs) => Promise<WorkPtyLaunchResult>;
  onImportedSession?: (
    summary: ExternalSessionSummary,
    result: ExternalSessionImportResult,
    source?: ExternalSessionSource,
  ) => void;
  onOpenExistingImportedSession?: (
    ref: { kind: "chat" | "cli"; sessionId: string },
    source?: ExternalSessionSource,
  ) => void;
  onDraftLaneChange?: (laneId: string) => void;
  onDraftMachineChange?: (machineId: string | null) => void;
  onShowDraftKind: (kind: WorkDraftKind) => void;
  closingPtyIds: Set<string>;
  onContextMenu?: (session: TerminalSessionSummary, e: React.MouseEvent) => void;
  onContinueCliSession?: (
    session: TerminalSessionSummary,
    text: string,
    launch: TerminalResumeLaunchConfig | null,
  ) => Promise<void> | void;
  onResumeCliSession?: (session: TerminalSessionSummary) => Promise<void> | void;
  onGoToLane?: (laneId: string) => void;
  workSidebarOpen?: boolean;
  onToggleWorkSidebar?: () => void;
  terminalPaneOpen?: boolean;
  onToggleTerminalPane?: () => void;
  onOpenTerminalPane?: () => void;
  initialLinearIssueContext?: LaneLinearIssue | null;
  initialLinearIssueContextSource?: "manual" | "lane_link";
  initialModelId?: string | null;
  onInitialLinearIssueContextConsumed?: () => void;
  suppressDraftLaunchNavigation?: boolean;
  onInfoClick?: (session: TerminalSessionSummary, event: React.MouseEvent<HTMLElement>) => void;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
  /** Cursor-style grid sets for this project. */
  gridSets?: WorkGridSet[];
  /** A session card was dropped onto an existing grid tile. */
  onAddSessionToGrid?: (draggedSessionId: string, targetSessionId: string, edge: DropEdge) => void;
  /** A session card was dropped onto a single (non-grid) session — create a grid. */
  onCreateGridFromSingle?: (draggedSessionId: string, targetSessionId: string, edge: DropEdge) => void;
  /** A grid tile was dragged out of the grid — pop it back to single view. */
  onRemoveSessionFromGrid?: (sessionId: string) => void;
  /**
   * Per-session runtime routing: the binding a session's PTY calls must target,
   * or `null` when it lives on the machine the project tab is already bound to.
   *
   * The Work sidebar is a union across machines, so a CLI/shell surface here can
   * belong to another machine — it is opened in place and its calls carry this
   * pin instead of the tab being rebound. Omitted (or `null`) is the hot path
   * for every local terminal and is behaviorally identical to before.
   */
  resolveSessionRuntimePin?: (session: TerminalSessionSummary) => OpenProjectBinding | null;
}) {
  const { menu: laneContextMenuPortal } = useWorkLaneContextMenu();
  const theme = useAppStore((s) => s.theme);
  // Right-click on the new chat page's empty background.
  const draftBackgroundMenu = useBackgroundContextMenu();
  const sessionsById = useMemo(() => {
    const map = new Map<string, TerminalSessionSummary>();
    for (const session of sessions) map.set(session.id, session);
    return map;
  }, [sessions]);
  const sessionTitleById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session.title] as const)),
    [sessions],
  );

  const showingDraft = activeItemId == null;
  // Stable, so the draft pane's launch callback keeps its identity across renders.
  const showChatDraft = useCallback(() => onShowDraftKind("chat"), [onShowDraftKind]);
  const listedActiveSession = showingDraft ? null : sessionsById.get(activeItemId) ?? null;
  // The open chat, with its machine, as the list last had it. While that
  // machine reconnects its rows leave the list; the open chat stays open
  // instead of the view jumping to another chat or to the new chat draft.
  const heldActiveSessionRef = useRef<{ session: TerminalSessionSummary; pin: OpenProjectBinding | null } | null>(null);
  if (listedActiveSession && heldActiveSessionRef.current?.session !== listedActiveSession) {
    heldActiveSessionRef.current = { session: listedActiveSession, pin: resolveSessionRuntimePin?.(listedActiveSession) ?? null };
  }
  const held = !showingDraft && !listedActiveSession && heldActiveSessionRef.current?.session.id === activeItemId
    ? heldActiveSessionRef.current
    : null;
  const heldMachineMark = useRemoteConnectionMark(held?.pin?.kind === "remote" ? held.pin.targetId : null);
  const holdActiveSession = held != null && held.pin?.kind === "remote" && heldMachineMark === "";
  const activeSession = showingDraft
    ? null
    : listedActiveSession ?? (holdActiveSession ? held.session : visibleSessions[0] ?? null);
  /* ---- Single / grid session view ---- */
  // The focused session decides the view: if it belongs to a grid set we render
  // the whole set (Cursor-style resizable tiles); otherwise the single session.
  const activeGridSet = activeSession ? findGridSetForSession(gridSets, activeSession.id) : null;

  const renderGridSession = (session: TerminalSessionSummary) => (
    <SessionSurface
      session={session}
      sessionTitleById={sessionTitleById}
      lanes={lanes}
      // Exactly the focused grid member is active; every displayed tile stays
      // visible (terminalVisible) and keeps receiving live output. Only the
      // active tile accepts keyboard input / autofocus; pointer-down on a tile
      // transfers activeItemId (WorkGridView's onPaneMouseDown) before typing.
      isActive={session.id === activeItemId}
      pageActive={pageActive}
      runtimePin={resolveSessionRuntimePin?.(session)}
      shouldAutofocus={session.id === activeItemId}
      terminalVisible
      onInfoClick={onInfoClick}
      onContextMenu={onContextMenu}
      onStopRunningSession={onStopRunningSession}
      stopping={Boolean(session.ptyId && closingPtyIds.has(session.ptyId))}
      onOpenChatSession={onOpenChatSession}
      onContinueCliSession={onContinueCliSession}
      onResumeCliSession={onResumeCliSession}
      // One Tools pane serves the focused tile. Only that tile's toggle reads
      // open; another tile's toggle moves the pane to that chat rather than
      // closing it.
      onToggleToolsPane={onToggleWorkSidebar
        ? () => {
          if (session.id === activeItemId || !workSidebarOpen) {
            if (session.id !== activeItemId) onSelectItem(session.id);
            onToggleWorkSidebar();
            return;
          }
          onSelectItem(session.id);
        }
        : undefined}
      toolsPaneOpen={workSidebarOpen && session.id === activeItemId}
      onToggleTerminalPane={onToggleTerminalPane}
      onOpenTerminalPane={onOpenTerminalPane}
      terminalPaneOpen={terminalPaneOpen}
    />
  );

  // Coarse work-area mode — switching sessions stays "single" (no remount), but
  // the new-chat → real-chat and grid↔single transitions cross-fade with a blur
  // dissolve (the "new-chat pane dissolves into the chat" showcase moment).
  // A view that remembers an open chat shows this draft until the session list
  // has it (at launch, `activeSession` is null until then), and then swaps to
  // the chat. Text typed into the draft meanwhile means the person is on the
  // draft: the view stays on it. Otherwise the swap takes the field away
  // mid-word (an open IME composition is lost, and the keyboard with it) and
  // the text turns up in the draft on the next launch.
  const claimDraftWhileChatLoads = activeItemId != null && !activeSession
    ? () => onShowDraftKind(draftKind)
    : undefined;
  const workAreaMode: "grid" | "single" | "empty" = activeGridSet
    ? "grid"
    : activeSession
      ? "single"
      : "empty";
  const workAreaContent =
    workAreaMode === "grid" && activeGridSet ? (
      <WorkGridView
        gridSet={activeGridSet}
        sessions={sessions}
        lanes={lanes}
        activeItemId={activeItemId}
        renderSession={renderGridSession}
        onFocusSession={onSelectItem}
        onAddSessionToGrid={(dragged, target, edge) => onAddSessionToGrid?.(dragged, target, edge)}
        onRemoveFromGrid={(sessionId) => onRemoveSessionFromGrid?.(sessionId)}
        className="ade-work-grid-tiling h-full min-h-0"
      />
    ) : workAreaMode === "single" && activeSession ? (
      <SingleSessionGridDropZone
        targetSessionId={activeSession.id}
        onDropSession={(dragged, edge) => onCreateGridFromSingle?.(dragged, activeSession.id, edge)}
      >
        <SessionSurface
          session={activeSession}
          sessionTitleById={sessionTitleById}
          lanes={lanes}
          isActive
          pageActive={pageActive}
          runtimePin={resolveSessionRuntimePin?.(activeSession)}
          terminalVisible
          onInfoClick={onInfoClick}
          onContextMenu={onContextMenu}
          onStopRunningSession={onStopRunningSession}
          stopping={Boolean(activeSession.ptyId && closingPtyIds.has(activeSession.ptyId))}
          onOpenChatSession={onOpenChatSession}
          onContinueCliSession={onContinueCliSession}
          onResumeCliSession={onResumeCliSession}
          onToggleToolsPane={onToggleWorkSidebar}
          toolsPaneOpen={workSidebarOpen}
          onToggleTerminalPane={onToggleTerminalPane}
          onOpenTerminalPane={onOpenTerminalPane}
          terminalPaneOpen={terminalPaneOpen}
        />
      </SingleSessionGridDropZone>
    ) : (
      <div
        className="relative flex h-full min-h-0 flex-col overflow-hidden"
        data-work-draft-surface=""
        onContextMenu={draftBackgroundMenu.onContextMenu}
        onInputCapture={claimDraftWhileChatLoads}
        onCompositionStartCapture={claimDraftWhileChatLoads}
      >
        {draftBackgroundMenu.menu}
        {/* The new chat pane is part of the window gradient, so the top bar above
            flows into it with no seam. */}
        <WorkToolPickerBackdrop theme={theme} playing={pageActive} field="window" />
        <div className="relative z-10 flex shrink-0 items-center justify-center pb-8 pt-6">
          {/* Flies up off screen when a sent chat opens (`chatLaunchDock`). */}
          <div data-draft-depart="rise">
            <ModeSwitcherPills draftKind={draftKind} onShowDraftKind={onShowDraftKind} />
          </div>
        </div>
        <div className="relative z-10 min-h-0 flex-1">
          <WorkStartSurface
            draftKind={draftKind}
            draftLaneId={draftLaneId}
            draftMachineId={draftMachineId}
            draftContextTargetId={draftContextTargetId}
            lanes={lanes}
            onOpenChatSession={onOpenChatSession}
            onLaunchPtySession={onLaunchPtySession}
            onShowChatDraft={showChatDraft}
            onImportedSession={onImportedSession}
            onOpenExistingImportedSession={onOpenExistingImportedSession}
            onDraftLaneChange={onDraftLaneChange}
            onDraftMachineChange={onDraftMachineChange}
            initialLinearIssueContext={initialLinearIssueContext}
            initialLinearIssueContextSource={initialLinearIssueContextSource}
            initialModelId={initialModelId}
            onInitialLinearIssueContextConsumed={onInitialLinearIssueContextConsumed}
            suppressDraftLaunchNavigation={suppressDraftLaunchNavigation}
          />
        </div>
      </div>
    );

  // A foreground new-lane launch opens its chat while the draft composer is
  // still on screen. That one switch skips the blur dissolve: the chat's own
  // composer glides down from the draft's position (`chatLaunchDock`), so the
  // surface underneath just swaps quickly instead of blurring the glide away.
  const composerDockTransition = workAreaMode === "single" && hasPendingComposerDock(activeSession?.id);
  // From a chat to a new draft, the same quick swap: the person asked for a
  // fresh prompt box and types at once, so it shows at once (no blur over the
  // text). The draft dissolving into its chat keeps the blur. The choice is
  // made once per mode change and held until the next one: the leaving
  // layer's exit reads it for as long as it animates.
  const modeSwitchRef = useRef<{ mode: typeof workAreaMode; quick: boolean }>({ mode: workAreaMode, quick: false });
  if (modeSwitchRef.current.mode !== workAreaMode) {
    modeSwitchRef.current = {
      mode: workAreaMode,
      quick: modeSwitchRef.current.mode === "single" && workAreaMode === "empty",
    };
  }
  const quickModeSwap = composerDockTransition || modeSwitchRef.current.quick;
  // The prompt box takes the keyboard when the view first shows a chat after
  // launch, and after a click switches the chat (a new chat included). A grid
  // focuses its own active tile (`shouldAutofocus`).
  const workAreaBodyRef = useRef<HTMLDivElement>(null);
  useWorkInputFocusOnChatSwitch(workAreaBodyRef, activeItemId ?? null, pageActive && workAreaMode !== "grid", workAreaMode);
  // The terminal code loads once the person stops for a moment, so the first
  // terminal they open does not wait for it (LazyTerminalView).
  useEffect(() => scheduleTerminalViewPreload(), []);
  const tabBody = (
    <div ref={workAreaBodyRef} className="relative min-h-0 flex-1" style={{ background: workAreaMode === "empty" ? "transparent" : "var(--chat-canvas-bg)" }}>
      <AnimatePresence initial={false} custom={quickModeSwap}>
        <WorkAreaModeLayer key={workAreaMode} dock={quickModeSwap}>
          {workAreaContent}
        </WorkAreaModeLayer>
      </AnimatePresence>
    </div>
  );

  // No shared top bar anymore — the focused session's own header carries the
  // sessions + Tools toggles. Navigation between open sessions happens via the
  // left session list; the work area shows the focused session.
  return (
    <div className="flex h-full min-w-0 flex-col">
      {tabBody}
      {laneContextMenuPortal}
    </div>
  );
}
