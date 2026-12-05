import { useCallback, useEffect, useState } from "react";
import {
  ArrowClockwise,
  CaretRight,
  ChatCircleDots,
  CircleNotch,
} from "@phosphor-icons/react";
import type {
  AgentChatContinuityRecoveryResult,
  AgentChatNoticeDetail,
  AgentChatRecoverContinuityArgs,
} from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import { useAgentChatApi, useChatPaneScope } from "./agentChatApi";
import { chatApiPin, requireChatPin } from "./chatMachinePin";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { Banner } from "../ui/notice";
import { QUIET_LINE_ICON_CLASS, QUIET_LINE_TEXT_CLASS } from "./quietLineStyle";

/**
 * Window event the Work surface already listens for to switch the active chat
 * session — reused verbatim from the "Subagent spawned" deep-link chip so the
 * continuity card navigates through the same path.
 */
const SELECT_SESSION_EVENT = "ade:work:select-session";

type RecoverMode = AgentChatContinuityRecoveryResult["mode"];
type RecoveryFailureReason = AgentChatContinuityRecoveryResult["reason"];

function navigateToSession(sessionId: string, laneId?: string | null): void {
  try {
    window.dispatchEvent(
      new CustomEvent(SELECT_SESSION_EVENT, {
        detail: { sessionId, laneId: laneId ?? null },
      }),
    );
  } catch {
    /* no-op */
  }
}

function QuietLine({
  icon,
  children,
  testId,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div className="flex min-w-0 max-w-[var(--chat-content-width,52rem)] items-center gap-2 py-1 font-sans" data-testid={testId}>
      {icon}
      <span className={QUIET_LINE_TEXT_CLASS}>{children}</span>
    </div>
  );
}

function ReconnectedLine() {
  return (
    <QuietLine
      testId="continuity-reconnected"
      icon={<ArrowClockwise size={12} weight="regular" className={QUIET_LINE_ICON_CLASS} aria-hidden />}
    >
      Reconnected
    </QuietLine>
  );
}

function ContinuedInNewChatLine({ sessionId, laneId }: { sessionId: string; laneId?: string | null }) {
  return (
    <QuietLine
      testId="continuity-new-chat"
      icon={<ChatCircleDots size={12} weight="regular" className={QUIET_LINE_ICON_CLASS} aria-hidden />}
    >
      Continued in a new chat{" "}
      <button
        type="button"
        onClick={() => navigateToSession(sessionId, laneId)}
        className="inline-flex items-center gap-0.5 text-fg/70 underline-offset-2 transition-colors hover:text-fg hover:underline"
      >
        Open
        <CaretRight size={9} weight="bold" aria-hidden />
      </button>
    </QuietLine>
  );
}

/**
 * How long "Reconnecting…" may show. An attempt that never reported back (ADE
 * restarted mid-way, or the attempt hung) then offers the choices instead of
 * spinning forever.
 */
const AUTO_RECOVERY_PENDING_MAX_MS = 90_000;

/** Whether ADE's own attempt is still within its time; re-renders when it runs out. */
function useAutoRecoveryPending(detail: AgentChatNoticeDetail): boolean {
  const startedAt = detail.autoRecovery === "pending" ? Date.parse(detail.autoRecoveryStartedAt ?? "") : Number.NaN;
  // A notice written before the start time was recorded gets the full window from now.
  const deadline = Number.isFinite(startedAt) ? startedAt + AUTO_RECOVERY_PENDING_MAX_MS : null;
  const [expired, setExpired] = useState(() => deadline !== null && Date.now() >= deadline);
  useEffect(() => {
    if (detail.autoRecovery !== "pending") return;
    const remaining = deadline === null ? AUTO_RECOVERY_PENDING_MAX_MS : deadline - Date.now();
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    setExpired(false);
    const timer = window.setTimeout(() => setExpired(true), remaining);
    return () => window.clearTimeout(timer);
  }, [detail.autoRecovery, deadline]);
  return detail.autoRecovery === "pending" && !expired;
}

function failureCopy(reason: RecoveryFailureReason, isScout: boolean, switchedToHistory: boolean): string {
  switch (reason) {
    case "not_required":
      return isScout ? `This ${BRAND.BOT_NOUN} is already reconnected.` : "This chat is already reconnected.";
    case "unsupported_provider":
      return isScout
        ? "This AI provider can't be reconnected automatically. Start a fresh thread to continue."
        : "This AI provider can't be reconnected automatically. Start a new chat to continue.";
    case "transient":
      return "That didn't work either. Wait a moment and try again.";
    default:
      if (switchedToHistory) {
        return isScout
          ? "Couldn't reach the original thread. Reconnect from history or start a fresh thread."
          : "Couldn't reach the original thread. Reconnect from history or start a new chat.";
      }
      return isScout
        ? "That didn't work either. Start a fresh thread to keep going."
        : "That didn't work either. Start a new chat to keep going.";
  }
}

/**
 * A lost provider thread is ADE's problem, not the user's. ADE rebuilds it
 * from its own copy by itself, so the usual story is two quiet lines:
 * "Reconnecting…", then "Reconnected". The user only sees a choice when that
 * did not work, and then one recommended button.
 */
export function ChatContinuityRecoveryCard({
  detail,
  sessionId,
  turnActive,
  isScout = false,
  onRecoverContinuity,
}: {
  detail: AgentChatNoticeDetail;
  sessionId: string | null;
  turnActive: boolean;
  /** True for a CTO/scout session: refreshes its provider thread in-place rather than spawning a separate chat. */
  isScout?: boolean;
  onRecoverContinuity?: (
    args: AgentChatRecoverContinuityArgs,
  ) => Promise<AgentChatContinuityRecoveryResult>;
}) {
  const [pendingMode, setPendingMode] = useState<RecoverMode | null>(null);
  // Why the last action didn't work. A thrown error's wire text stays out.
  const [failure, setFailure] = useState<{ reason: RecoveryFailureReason; mode: RecoverMode } | null>(null);
  // Sticky once `retry_original` fails for a non-transient reason: a later
  // failure on `recover_from_history` stays on history recovery instead of
  // bouncing back to the already-failed original thread.
  const [escalatedToHistory, setEscalatedToHistory] = useState(false);
  const [result, setResult] = useState<AgentChatContinuityRecoveryResult | null>(null);
  useEffect(() => {
    setEscalatedToHistory(false);
    setFailure(null);
    setResult(null);
  }, [sessionId, detail.originalThreadId]);
  const agentChatApi = useAgentChatApi();
  // The chat's machine; a personal chat's adapter names its own.
  const recoveryPin = chatApiPin(useChatRuntimeScope().pin, useChatPaneScope() != null);
  const autoRecoveryPending = useAutoRecoveryPending(detail);

  const runRecovery = useCallback(
    async (mode: RecoverMode) => {
      if (!sessionId || pendingMode) return;
      setPendingMode(mode);
      setFailure(null);
      try {
        const res = onRecoverContinuity
          ? await onRecoverContinuity({ sessionId, mode })
          : await agentChatApi.recoverContinuity({ sessionId, mode }, requireChatPin(recoveryPin));
        if (!res.ok) {
          if (
            mode === "retry_original"
            && res.reason !== "not_required"
            && res.reason !== "unsupported_provider"
            && res.reason !== "transient"
          ) {
            setEscalatedToHistory(true);
          }
          setFailure({ reason: res.reason, mode });
          return;
        }
        setResult(res);
        if (mode === "start_new_chat" && res.newSessionId) {
          navigateToSession(res.newSessionId, detail.spawnedSession?.laneId ?? null);
        }
      } catch {
        if (mode === "retry_original") {
          setEscalatedToHistory(true);
        }
        setFailure({ reason: "recovery_failed", mode });
      } finally {
        setPendingMode(null);
      }
    },
    [sessionId, pendingMode, detail.spawnedSession?.laneId, onRecoverContinuity, agentChatApi, recoveryPin],
  );

  // ── Resolved ─────────────────────────────────────────────────────────────
  if (result?.ok) {
    if (result.mode === "start_new_chat" && result.newSessionId) {
      return <ContinuedInNewChatLine sessionId={result.newSessionId} laneId={detail.spawnedSession?.laneId ?? null} />;
    }
    return <ReconnectedLine />;
  }
  if (detail.state === "reconstructed") return <ReconnectedLine />;
  if (detail.supersededBySessionId) {
    return <ContinuedInNewChatLine sessionId={detail.supersededBySessionId} laneId={detail.spawnedSession?.laneId ?? null} />;
  }

  // ── ADE is reconnecting by itself ─────────────────────────────────────────
  if (autoRecoveryPending) {
    return (
      <QuietLine
        testId="continuity-reconnecting"
        icon={<CircleNotch size={12} weight="bold" className={`${QUIET_LINE_ICON_CLASS} animate-spin`} aria-hidden />}
      >
        Reconnecting…
      </QuietLine>
    );
  }

  // ── It could not: one recommended action ──────────────────────────────────
  // A thread the provider no longer has can't come back, so "try again" means
  // rebuilding from ADE's copy; once retrying the original thread fails for a
  // non-transient reason, stay escalated on history recovery rather than
  // bouncing back to the failed original thread.
  const tryAgainMode: RecoverMode = detail.reason === "thread_missing" || escalatedToHistory
    ? "recover_from_history"
    : "retry_original";
  const primaryLabel = pendingMode === tryAgainMode
    ? "Reconnecting…"
    : escalatedToHistory
      ? "Reconnect from history"
      : "Try again";
  const blocked = pendingMode !== null || turnActive || !sessionId;
  return (
    <Banner
      layout="inline"
      style={{ marginTop: 12 }}
      testId="continuity-recovery-card"
      model={{
        id: "chat-continuity-recovery",
        tone: "warning",
        title: isScout ? `Couldn't reconnect this ${BRAND.BOT_NOUN}` : "Couldn't reconnect this chat",
        detail: isScout ? "Your conversation and notes are safe." : "Your messages and files are safe.",
        busy: pendingMode !== null,
        ...(failure ? { error: failureCopy(failure.reason, isScout, escalatedToHistory && failure.mode === "retry_original") } : {}),
        actions: [
          {
            label: primaryLabel,
            variant: "solid",
            busy: pendingMode === tryAgainMode,
            disabled: blocked,
            onClick: () => {
              void runRecovery(tryAgainMode);
            },
          },
          {
            label: isScout ? "Start fresh thread" : "Start a new chat",
            variant: "secondary",
            busy: pendingMode === "start_new_chat",
            disabled: blocked,
            onClick: () => {
              void runRecovery("start_new_chat");
            },
          },
        ],
      }}
    />
  );
}
