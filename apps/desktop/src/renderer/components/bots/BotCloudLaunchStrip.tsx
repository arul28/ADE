import React, { useEffect, useRef, useState } from "react";
import { CircleNotch, Cloud, WarningCircle, X } from "@phosphor-icons/react";
import type { CloudLaunchRecord } from "../../../../../account-directory/src/cloud/contract";
import { BRAND } from "../../../shared/brand";
import type { BotId, BotSummary } from "../../../shared/types/bots";
import { forgetBotSendQueued, useBotSendQueued } from "../../state/botsStore";
import { cancelBotPendingStarts, clearBotPendingStarts, getBotActiveLaunchId, noteBotActiveLaunchId, subscribeBotActiveLaunch } from "./botAgentChatApi";
import type { BotHomeView } from "./botHome";

const LAUNCH_POLL_MS = 2_500;
const STEPS = [
  { id: "computer", label: "Starting computer" },
  { id: "join", label: "Connecting" },
  { id: "scout", label: "Starting scout" },
  { id: "deliver", label: "Delivering" },
] as const;

type StepIndex = 0 | 1 | 2 | 3;

function isTerminalState(state: string | null | undefined): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}

function resolveProgressStep(
  record: CloudLaunchRecord | null,
  home: BotHomeView,
  sessionId: string | null,
): { index: StepIndex; headline: string } {
  if (home.machineKey && sessionId) {
    return {
      index: 3,
      headline: home.resting ? "Waking computer & delivering your message" : "Delivering your message",
    };
  }
  if (!record) {
    return { index: 0, headline: `Starting ${BRAND.CLOUD_NAME} computer` };
  }
  const joinStage = record.stages.find((stage) => stage.id === "join");
  const computerStage = record.stages.find((stage) => stage.id === "computer");
  if (record.state === "done" || record.state === "running" || joinStage?.status === "done") {
    return { index: 2, headline: `Starting ${BRAND.BOT_NOUN} on ${BRAND.CLOUD_NAME}` };
  }
  if (record.state === "joined" || joinStage?.status === "running" || computerStage?.status === "done") {
    return { index: 1, headline: "Connecting to your account" };
  }
  return { index: 0, headline: `Starting ${BRAND.CLOUD_NAME} computer` };
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s}s`;
}

/**
 * Honest real-time progress strip shown while a DAEX Cloud scout's computer is
 * starting or waking to deliver a queued message. Keeps the composer open so
 * the person can keep typing meanwhile; zero polling or timers at rest.
 */
export function BotCloudLaunchStrip({
  bot,
  home,
}: {
  bot: BotSummary;
  home: BotHomeView;
}) {
  const botId: BotId = bot.id;
  const queued = useBotSendQueued(botId);
  const [launchId, setLaunchId] = useState<string | null>(() => getBotActiveLaunchId(botId));
  const [record, setRecord] = useState<CloudLaunchRecord | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const startedAtRef = useRef<number | null>(null);

  // Follow launch starts made in this window (desktop or web).
  useEffect(() => {
    setLaunchId(getBotActiveLaunchId(botId));
    setCancelError(null);
    return subscribeBotActiveLaunch((changedId) => {
      if (changedId === botId) {
        const next = getBotActiveLaunchId(botId);
        setLaunchId(next);
        setCancelError(null);
        if (next) setDismissedError(false);
      }
    });
  }, [botId]);

  const botSessionId = bot.status?.sessionId ?? null;

  // Reopening a page while a launch is already in flight: ask the account once.
  useEffect(() => {
    if (home.kind !== "cloud" || home.live || launchId || (home.machineKey && botSessionId)) return undefined;
    const accountCall = window.ade?.adeCloud?.accountCall;
    if (!accountCall) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const answer = await accountCall({ call: "activeLaunches" });
        if (cancelled || !answer.ok || !answer.result?.launches) return;
        const botLaunches = answer.result.launches.filter(
          (entry) => entry.kind === "bot" && !isTerminalState(entry.state),
        );
        for (const summary of botLaunches) {
          if (cancelled) return;
          const detail = await accountCall({ call: "botLaunchStatus", launchId: summary.launchId });
          if (cancelled) return;
          if (detail.ok && detail.result?.bot?.botId === botId && !isTerminalState(detail.result.state)) {
            noteBotActiveLaunchId(botId, detail.result.launchId);
            setRecord(detail.result);
            return;
          }
        }
      } catch {
        // Best-effort discovery on reopen; live status polling covers starts made here.
      }
    })();
    return () => { cancelled = true; };
  }, [botId, botSessionId, home.kind, home.live, home.machineKey, launchId]);

  // Clear tracked launch once the scout is live OR its cloud computer finished
  // booting and wrote its home+session with no queued send left.
  const readyAndSettled = (home.live && !queued)
    || (Boolean(home.machineKey && botSessionId) && !queued);
  useEffect(() => {
    if (readyAndSettled) {
      if (launchId) noteBotActiveLaunchId(botId, null);
      setRecord(null);
      startedAtRef.current = null;
      setElapsedSec(0);
    }
  }, [botId, launchId, readyAndSettled]);

  // Poll `botLaunchStatus` ONLY while an active launch is non-terminal.
  useEffect(() => {
    if (!launchId || home.kind !== "cloud" || readyAndSettled) return undefined;
    const accountCall = window.ade?.adeCloud?.accountCall;
    if (!accountCall) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const answer = await accountCall({ call: "botLaunchStatus", launchId });
        if (cancelled) return;
        if (answer.ok && answer.result) {
          setRecord(answer.result);
          if (answer.result.state === "failed" || answer.result.state === "cancelled") {
            noteBotActiveLaunchId(botId, null);
            forgetBotSendQueued(botId);
            return;
          }
          if (answer.result.state === "done") return;
        }
      } catch {
        // Keep trying while the launch is in flight.
      }
      if (!cancelled) timer = setTimeout(() => void poll(), LAUNCH_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [botId, home.kind, launchId, readyAndSettled]);

  const failed = record?.state === "failed" && !dismissedError;
  const cancelledLaunch = record?.state === "cancelled";
  const active = home.kind === "cloud" && !readyAndSettled && !cancelledLaunch && (Boolean(launchId) || (home.resting && queued));

  // One lightweight 1s elapsed ticker ONLY while actively starting/waking.
  useEffect(() => {
    if (!active || failed) {
      startedAtRef.current = null;
      setElapsedSec(0);
      return undefined;
    }
    const base = typeof record?.createdAt === "number" && Number.isFinite(record.createdAt)
      ? record.createdAt
      : Date.now();
    startedAtRef.current = base;
    const update = () => {
      const start = startedAtRef.current ?? Date.now();
      setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    };
    update();
    const interval = setInterval(update, 1_000);
    return () => clearInterval(interval);
  }, [active, failed, record?.createdAt]);

  if (!active && !failed) return null;

  const cancelLaunch = async () => {
    if (cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      if (launchId && window.ade?.adeCloud?.accountCall) {
        const answer = await window.ade.adeCloud.accountCall({ call: "cancelLaunch", launchId });
        if (!answer.ok) {
          setCancelError(answer.message || "Couldn't cancel starting this computer.");
          return;
        }
      }
      await cancelBotPendingStarts(botId);
      forgetBotSendQueued(botId);
      setRecord(null);
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : "Couldn't cancel starting this computer.");
    } finally {
      setCancelling(false);
    }
  };

  if (failed) {
    return (
      <div className="ade-bot-launch-strip ade-bot-launch-strip--error" role="alert" data-testid="bot-cloud-launch-error">
        <WarningCircle size={15} weight="fill" className="ade-bot-launch-icon" />
        <div className="ade-bot-launch-copy">
          <div className="ade-bot-launch-headline">
            Couldn&apos;t start {bot.name} on {BRAND.CLOUD_NAME}
          </div>
          <div className="ade-bot-launch-sub">
            {record?.error || "The cloud computer didn't start. Send your message again to retry."}
            {record?.endNote ? ` ${record.endNote}` : ""}
          </div>
        </div>
        <button
          type="button"
          className="ade-bot-launch-action"
          onClick={() => {
            setDismissedError(true);
            clearBotPendingStarts(botId);
            forgetBotSendQueued(botId);
            setRecord(null);
          }}
        >
          Dismiss
        </button>
      </div>
    );
  }

  const { index, headline } = resolveProgressStep(record, home, botSessionId);

  return (
    <div className="ade-bot-launch-strip" role="status" aria-live="polite" data-testid="bot-cloud-launch-strip">
      <div className="ade-bot-launch-top">
        <div className="ade-bot-launch-lead">
          <span className="ade-bot-launch-badge" aria-hidden>
            <CircleNotch size={13} weight="bold" className="animate-spin" />
          </span>
          <div className="ade-bot-launch-copy">
            <div className="ade-bot-launch-headline">
              <span>{headline}</span>
              {elapsedSec > 0 ? <span className="ade-bot-launch-timer">{formatElapsed(elapsedSec)}</span> : null}
            </div>
            <div className="ade-bot-launch-sub">
              {cancelError ? cancelError : "Keep typing below — your messages wait and go automatically."}
            </div>
          </div>
        </div>
        {launchId && !home.machineKey ? (
          <button
            type="button"
            className="ade-bot-launch-action"
            onClick={() => void cancelLaunch()}
            disabled={cancelling}
            title="Cancel starting this cloud computer"
          >
            <X size={12} />
            <span>{cancelling ? "Cancelling…" : "Cancel"}</span>
          </button>
        ) : (
          <span className="ade-bot-launch-cloud-tag">
            <Cloud size={12} />
            <span>{BRAND.CLOUD_NAME}</span>
          </span>
        )}
      </div>
      <div className="ade-bot-launch-steps" aria-label="Startup steps">
        {STEPS.map((step, i) => {
          const state = i < index ? "done" : i === index ? "active" : "pending";
          return (
            <div key={step.id} className="ade-bot-launch-step" data-state={state}>
              <span className="ade-bot-launch-dot" aria-hidden />
              <span className="ade-bot-launch-step-label">{step.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
