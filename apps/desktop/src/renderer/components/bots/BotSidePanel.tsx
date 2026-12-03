import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CaretRight, ClockCountdown, Coffee, FileText, GitPullRequest, HandWaving, Image, Notebook, VideoCamera, X } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { relativeWhen } from "../../lib/format";
import type { BotAvatarState, BotSummary } from "../../../shared/types/bots";
import { cronSentence } from "../automations/cronDescribe";
import { BOT_PAGE_ACCENT } from "../cto/ctoLook";
import type { AgentChatSessionSummary, ComputerUseArtifactView, CtoNeedsSnapshot, CtoUpdateOpenWorkArgs, PrSummary, TerminalToolType } from "../../../shared/types";
import { openExternalUrl } from "../../lib/openExternal";
import { Dialog } from "../ui/dialog";
import { artifactOwnerChatId } from "../cto/ctoNavigation";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";
import { ToolLogo } from "../terminals/ToolLogos";
import { CtoOpenWorkList } from "../cto/CtoOpenWorkList";
import { CtoRoutineRows } from "../cto/CtoRoutineRows";
import { CtoEmptyLine } from "../cto/ctoSettingsUi";
import { CtoCopyBody } from "../cto/CtoAccountCopyView";
import { useCtoMemory } from "../cto/useCtoMemory";
import { useCtoHomeBridge } from "../cto/ctoHomeBridge";
import { BotAvatar } from "./avatar/BotAvatar";
import { botActivityLine } from "../../state/botsStore";
import { listBotChildren } from "./botAgentChatApi";
import { rememberBotChildren } from "./botChildChats";
import { botChatFallbackPath, botChatPath } from "./BotsPage";
import type { BotHomeView } from "./botHome";
import { BotAppsPanel } from "./BotAppsPanel";
import { BotComputerPanel } from "./BotComputerPanel";
import { BotReadFailed } from "./BotReadFailed";

export type BotPanelTab = "activity" | "apps" | "memory" | "computer";

const TABS: ReadonlyArray<{ id: BotPanelTab; label: string }> = [
  { id: "activity", label: "Activity" },
  { id: "apps", label: "Apps" },
  { id: "memory", label: "Memory" },
  { id: "computer", label: "Computer" },
];

const NOW_CHILD_CAP = 6;

function noteLines(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(#|```|---|\*\*\*)/.test(line))
    .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
    .filter(Boolean);
}

/**
 * The chats a scout started and what waits on the person, read from its home
 * while it is live and the panel shows them: once on open, again when one of
 * its turns ends. Never read while a cloud home rests (that would wake it).
 */
function useBotActivity(bot: BotSummary, home: BotHomeView, turnsFinished: number, visible: boolean) {
  const [children, setChildren] = useState<AgentChatSessionSummary[]>([]);
  const [needs, setNeeds] = useState<CtoNeedsSnapshot["needs"]>([]);
  // A failed read is said with Retry, never shown as "Nothing running".
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const target = home.live ? home.target : null;
  useEffect(() => {
    setChildren([]);
    setNeeds([]);
    setError(null);
  }, [home.key]);
  useEffect(() => {
    if (!visible || !target) return undefined;
    let cancelled = false;
    const fail = (err: unknown) => { if (!cancelled) setError(errorMessage(err)); };
    setError(null);
    void listBotChildren(bot.id, target).then((rows) => { if (!cancelled) setChildren(rows); }).catch(fail);
    void window.ade.bots.call<CtoNeedsSnapshot>({ botId: bot.id, method: "getNeeds" }, target)
      .then((snapshot) => { if (!cancelled) setNeeds(Array.isArray(snapshot?.needs) ? snapshot.needs : []); })
      .catch(fail);
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key, turnsFinished, visible, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { children, needs, error, retry };
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

/** What `bots.call({ method: "chat.listOutputs" })` answers: the PRs and proof of the scout's chat and the chats it started. */
type BotOutputs = { prs: PrSummary[]; proof: ComputerUseArtifactView[] };

const PROOF_SHOWN = 6;

/**
 * The scout's open PRs and its proof (what the CTO's Library held), read from
 * its live home with its other Activity: once on open, again when one of its
 * turns ends. A home whose DAEX is older than this call answers nothing, and
 * the sections stay away. Never read while a cloud home rests.
 */
function useBotOutputs(
  bot: BotSummary,
  home: BotHomeView,
  turnsFinished: number,
  visible: boolean,
): { outputs: BotOutputs | null; error: string | null; retry: () => void } {
  const [outputs, setOutputs] = useState<BotOutputs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const target = home.live ? home.target : null;
  useEffect(() => {
    setOutputs(null);
    setError(null);
  }, [home.key]);
  useEffect(() => {
    if (!visible || !target) return undefined;
    let cancelled = false;
    setError(null);
    void window.ade.bots.call<Partial<BotOutputs> | null>({ botId: bot.id, method: "chat.listOutputs", args: {} }, target)
      .then((answer) => {
        if (cancelled) return;
        setOutputs({
          prs: Array.isArray(answer?.prs) ? answer.prs : [],
          proof: Array.isArray(answer?.proof) ? answer.proof : [],
        });
      })
      .catch((err) => { if (!cancelled) setError(errorMessage(err)); });
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key, turnsFinished, visible, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { outputs, error, retry };
}

const PR_STATE_WORD: Record<PrSummary["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

function proofKindWord(kind: ComputerUseArtifactView["kind"]): string {
  switch (kind) {
    case "screenshot": return "Screenshot";
    case "video_recording": return "Recording";
    case "browser_trace": return "Browser trace";
    case "browser_verification": return "Browser check";
    case "console_logs": return "Console log";
    default: return "Proof";
  }
}

function ProofGlyph({ kind }: { kind: ComputerUseArtifactView["kind"] }) {
  if (kind === "screenshot") return <Image size={13} />;
  if (kind === "video_recording") return <VideoCamera size={13} />;
  return <FileText size={13} />;
}

/** One proof item opened in place: a screenshot read from the home (where it was filed), else where to find it. */
function BotProofPreview({
  bot,
  home,
  artifact,
  ownerChat,
  onOpenChat,
  onClose,
}: {
  bot: BotSummary;
  home: BotHomeView;
  artifact: ComputerUseArtifactView;
  ownerChat: AgentChatSessionSummary | null;
  onOpenChat: (child: AgentChatSessionSummary) => void;
  onClose: () => void;
}) {
  const [image, setImage] = useState<{ url: string | null; failed: boolean }>({ url: null, failed: false });
  const target = home.live ? home.target : null;
  const isPicture = artifact.kind === "screenshot" && artifact.storageKind === "file";
  useEffect(() => {
    if (!isPicture || !target) return undefined;
    let cancelled = false;
    void window.ade.bots.call<{ dataUrl?: string }>({ botId: bot.id, method: "chat.getImageDataUrl", args: { path: artifact.uri } }, target)
      .then((answer) => { if (!cancelled) setImage({ url: answer?.dataUrl ?? null, failed: !answer?.dataUrl }); })
      .catch(() => { if (!cancelled) setImage({ url: null, failed: true }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifact.id, bot.id, home.key, isPicture]);
  const actions = ownerChat
    ? [{ label: "Open its chat", onClick: () => onOpenChat(ownerChat), variant: "secondary" as const }]
    : [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title={artifact.title || proofKindWord(artifact.kind)} width={720} actions={actions} testId="bot-proof-preview">
      {isPicture && image.url ? (
        <img src={image.url} alt={artifact.title || "Screenshot"} className="block max-h-[70vh] w-full rounded-md object-contain" />
      ) : isPicture && !image.failed ? (
        <p className="ade-modern-muted" role="status">Loading…</p>
      ) : (
        <p className="ade-modern-muted">
          {ownerChat ? `It's in the chat that filed it, on ${home.label}.` : `${proofKindWord(artifact.kind)} filed on ${home.label}.`}
        </p>
      )}
      {artifact.description ? <p className="mt-2 text-[12px] text-[var(--kit-text-2)]">{artifact.description}</p> : null}
    </Dialog>
  );
}

export function BotSidePanel({
  bot,
  home,
  statusPhrase,
  avatarState,
  sessionId,
  turnActive,
  liveStep,
  turnsFinished,
  tab,
  onTabChange,
  onOpenSettings,
  onClose,
  sheet = false,
}: {
  bot: BotSummary;
  home: BotHomeView;
  statusPhrase: string;
  avatarState: BotAvatarState;
  /** The scout's chat on a live home; null while it rests or is off. */
  sessionId: string | null;
  turnActive: boolean;
  liveStep: string | null;
  turnsFinished: number;
  tab: BotPanelTab;
  onTabChange: (tab: BotPanelTab) => void;
  onOpenSettings: (section?: string) => void;
  onClose: () => void;
  sheet?: boolean;
}) {
  const accent = BOT_PAGE_ACCENT;
  return (
    <aside
      className="ade-cto-panel"
      data-sheet={sheet ? "true" : undefined}
      aria-label={`${bot.name} profile`}
      data-testid="bot-side-panel"
      style={{ "--cto-accent": accent } as React.CSSProperties}
    >
      {sheet ? (
        <button type="button" className="ade-cto-panel-close kit-icon-btn" aria-label="Close panel" title="Close panel" onClick={onClose}>
          <X size={13} />
        </button>
      ) : null}
      <header className="ade-cto-profile">
        <div className="ade-cto-profile-halo" aria-hidden />
        <BotAvatar look={bot.look} size={96} state={avatarState} offline={home.offline} title={`${bot.name}, ${statusPhrase.toLowerCase()}`} playbackGroup="bot-panel" />
        <h2 className="ade-cto-profile-name" title={bot.name}>{bot.name}</h2>
        <p className="ade-cto-profile-status" title={statusPhrase}>{statusPhrase}</p>
        <div className="kit-seg ade-cto-tabs ade-bot-panel-tabs" data-case="sentence" role="tablist" aria-label="Panel">
          {TABS.map((entry) => (
            <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} onClick={() => onTabChange(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>
      </header>
      <div className="ade-cto-panel-body">
        {tab === "activity" ? (
          <BotActivityTab bot={bot} home={home} sessionId={sessionId} turnActive={turnActive} liveStep={liveStep} turnsFinished={turnsFinished} onOpenSettings={onOpenSettings} />
        ) : tab === "apps" ? (
          <BotAppsPanel bot={bot} home={home} />
        ) : tab === "memory" ? (
          <BotMemoryTab bot={bot} home={home} turnsFinished={turnsFinished} onOpenSettings={onOpenSettings} />
        ) : (
          <BotComputerPanel bot={bot} home={home} turnsFinished={turnsFinished} />
        )}
      </div>
    </aside>
  );
}

function BotActivityTab({
  bot,
  home,
  sessionId,
  turnActive,
  liveStep,
  turnsFinished,
  onOpenSettings,
}: {
  bot: BotSummary;
  home: BotHomeView;
  sessionId: string | null;
  turnActive: boolean;
  liveStep: string | null;
  turnsFinished: number;
  onOpenSettings: (section?: string) => void;
}) {
  const navigate = useNavigate();
  const activity = useBotActivity(bot, home, turnsFinished, true);
  const { children, needs } = activity;
  const { outputs, error: outputsError, retry: retryOutputs } = useBotOutputs(bot, home, turnsFinished, true);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const memory = useCtoMemory(null);
  const refreshMemory = memory.refresh;
  useEffect(() => {
    if (turnsFinished > 0) void refreshMemory();
  }, [refreshMemory, turnsFinished]);
  const updateOpenWork = memory.updateOpenWork;
  const onOpenWork = useCallback(async (args: CtoUpdateOpenWorkArgs) => { await updateOpenWork(args); }, [updateOpenWork]);

  const openChildren = useMemo(
    () => children.filter((child) => !child.endedAt && child.status !== "ended" && (child.status === "active" || child.awaitingInput === true)),
    [children],
  );
  const shown = openChildren.slice(0, NOW_CHILD_CAP);
  const machineId = home.target?.machineId ?? null;
  const openChild = (child: AgentChatSessionSummary) => {
    // A project's CTO: its chats live in its project runtime, which the
    // scout's own page reads through the project's copy on its home (with a
    // bar back here). Another scout's, or a resting DAEX Cloud home's (read
    // from the account): the project-less chats page, as before.
    if (bot.kind === "cto" && !home.resting) {
      rememberBotChildren(bot.id, children);
      navigate(botChatPath(bot.id, child.sessionId));
      return;
    }
    if (!machineId) return;
    navigate(botChatFallbackPath(machineId, child.sessionId));
  };
  const working = turnActive || (home.resting && bot.status?.working === true);

  if (home.offline) {
    return <CtoEmptyLine icon={<Coffee size={14} />} hint="It shows here once that computer is back.">Its work is on {home.label}</CtoEmptyLine>;
  }
  if (home.resting) return <BotRestingActivity bot={bot} />;
  const openPrs = (outputs?.prs ?? []).filter((pr) => pr.state === "open" || pr.state === "draft");
  const proof = outputs?.proof ?? [];
  const childById = new Map(children.map((child) => [child.sessionId, child]));
  const previewed = previewId ? proof.find((artifact) => artifact.id === previewId) ?? null : null;
  return (
    <>
      <section className="ade-cto-section" aria-label="Now">
        <h3 className="ade-cto-section-title">Now</h3>
        {working ? (
          <div className="ade-cto-now-line">
            <BotAvatar look={bot.look} size={16} />
            <span title={liveStep ?? undefined}>{liveStep ?? "Working"}</span>
          </div>
        ) : null}
        {shown.length > 0 ? (
          <ul className="ade-cto-list">
            {shown.map((child) => {
              const title = child.title?.trim() || "Untitled chat";
              const detail = child.statusNote?.trim() || null;
              return (
                <li key={child.sessionId}>
                  <button type="button" className="ade-cto-row" title={detail ? `${title}\n${detail}` : title} onClick={() => openChild(child)}>
                    <span className="ade-cto-row-icon"><ToolLogo toolType={child.provider as TerminalToolType} size={14} /></span>
                    <span className="ade-cto-row-body">
                      <span className="ade-cto-row-title">{title}</span>
                      {detail ? <span className="ade-cto-row-detail">{detail}</span> : null}
                    </span>
                    <span className="ade-cto-row-meta" data-state={child.awaitingInput ? "warn" : "live"}>{child.awaitingInput ? "Needs you" : "Working"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {openChildren.length > shown.length ? <p className="ade-cto-more">+{openChildren.length - shown.length} more</p> : null}
        {!working && shown.length === 0 ? (
          activity.error
            ? <BotReadFailed what="what it's running" message={activity.error} onRetry={activity.retry} testId="bot-activity-read-failed" />
            : <CtoEmptyLine icon={<Coffee size={14} />}>Nothing running</CtoEmptyLine>
        ) : null}
      </section>

      {outputsError && !outputs ? (
        <BotReadFailed what="its PRs and proof" message={outputsError} onRetry={retryOutputs} testId="bot-outputs-read-failed" />
      ) : null}

      {needs.length > 0 ? (
        <section className="ade-cto-section" aria-label="Waiting on you">
          <h3 className="ade-cto-section-title">Waiting on you <span className="ade-cto-section-count">{needs.length}</span></h3>
          <ul className="ade-cto-list">
            {needs.map((need) => (
              <li key={`${need.childSessionId}:${need.setAt}`}>
                <div className="ade-cto-row" title={need.line}>
                  <span className="ade-cto-row-icon"><HandWaving size={13} /></span>
                  <span className="ade-cto-row-body">
                    <span className="ade-cto-row-title">{need.line}</span>
                    <span className="ade-cto-row-detail">{need.childTitle}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {openPrs.length > 0 ? (
        <section className="ade-cto-section" aria-label="PRs" data-testid="bot-activity-prs">
          <h3 className="ade-cto-section-title">PRs <span className="ade-cto-section-count">{openPrs.length}</span></h3>
          <ul className="ade-cto-list">
            {openPrs.map((pr) => (
              <li key={pr.id}>
                <button type="button" className="ade-cto-row" title={`${pr.title}\n#${pr.githubPrNumber}`} onClick={() => openExternalUrl(pr.githubUrl)}>
                  <span className="ade-cto-row-icon" data-pr-state={pr.state}><GitPullRequest size={13} weight="bold" /></span>
                  <span className="ade-cto-row-body">
                    <span className="ade-cto-row-title">{pr.title || `PR #${pr.githubPrNumber}`}</span>
                    <span className="ade-cto-row-detail">{PR_STATE_WORD[pr.state]} · #{pr.githubPrNumber}</span>
                  </span>
                  <span className="ade-cto-row-meta">{relativeWhen(pr.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {proof.length > 0 ? (
        <section className="ade-cto-section" aria-label="Proof" data-testid="bot-activity-proof">
          <h3 className="ade-cto-section-title">Proof <span className="ade-cto-section-count">{proof.length}</span></h3>
          <ul className="ade-cto-list">
            {proof.slice(0, PROOF_SHOWN).map((artifact) => {
              const owner = childById.get(artifactOwnerChatId(artifact) ?? "") ?? null;
              const detail = `${proofKindWord(artifact.kind)}${owner?.title ? ` · ${owner.title}` : ""}`;
              return (
                <li key={artifact.id}>
                  <button type="button" className="ade-cto-row" title={`${artifact.title}\n${detail}`} onClick={() => setPreviewId(artifact.id)}>
                    <span className="ade-cto-row-icon"><ProofGlyph kind={artifact.kind} /></span>
                    <span className="ade-cto-row-body">
                      <span className="ade-cto-row-title">{artifact.title || proofKindWord(artifact.kind)}</span>
                      <span className="ade-cto-row-detail">{detail}</span>
                    </span>
                    <span className="ade-cto-row-meta">{relativeWhen(artifact.createdAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {proof.length > PROOF_SHOWN ? <p className="ade-cto-more">+{proof.length - PROOF_SHOWN} more</p> : null}
        </section>
      ) : null}
      {previewed ? (
        <BotProofPreview
          bot={bot}
          home={home}
          artifact={previewed}
          ownerChat={childById.get(artifactOwnerChatId(previewed) ?? "") ?? null}
          onOpenChat={(child) => { setPreviewId(null); openChild(child); }}
          onClose={() => setPreviewId(null)}
        />
      ) : null}

      {home.live && sessionId ? (
        <section className="ade-cto-section" aria-label="Upcoming">
          <h3 className="ade-cto-section-title">Upcoming</h3>
          <CtoRoutineRows sessionId={sessionId} pin={null} variant="panel" />
        </section>
      ) : null}

      {home.live ? (
        <section className="ade-cto-section" aria-label="Open work">
          <div className="ade-cto-section-head">
            <h3 className="ade-cto-section-title">Open work</h3>
            <button type="button" className="ade-cto-link" onClick={() => onOpenSettings("memory")}>
              See all <CaretRight size={9} weight="bold" aria-hidden />
            </button>
          </div>
          {memory.error && !memory.memory && !memory.loading
            ? <BotReadFailed what="its open work" message={memory.error} onRetry={() => void refreshMemory()} />
            : <CtoOpenWorkList items={memory.memory?.openWork ?? []} onChange={onOpenWork} compact />}
        </section>
      ) : home.kind === "none" ? (
        <CtoEmptyLine icon={<Coffee size={14} />} hint="Choose where it lives in the Computer tab">No home yet</CtoEmptyLine>
      ) : null}
    </>
  );
}

/**
 * Activity while a DAEX Cloud home rests: what its computer saved to the
 * account after its last turn (the story, open work, routines), read from the
 * account so nothing wakes. With no copy yet, one calm sentence. Never a wait
 * on a wake.
 */
function BotRestingActivity({ bot }: { bot: BotSummary }) {
  const copyRead = useAdeCloudAccountRead({ call: "botCopy" as const, botId: bot.id });
  const copy = copyRead.state.data?.available ? copyRead.state.data.copy : null;
  const openWork = useMemo(() => noteLines(copy?.openWork), [copy?.openWork]);
  const working = bot.status?.working === true;
  const nowSection = (
    <section className="ade-cto-section" aria-label="Now">
      <h3 className="ade-cto-section-title">Now</h3>
      {working ? (
        <div className="ade-cto-now-line">
          <BotAvatar look={bot.look} size={16} />
          <span>{botActivityLine(bot.status) ?? "Working"}</span>
        </div>
      ) : <CtoEmptyLine icon={<Coffee size={14} />}>Nothing running</CtoEmptyLine>}
    </section>
  );
  if (!copy) {
    if (copyRead.state.status === "failed") {
      return (
        <>
          {nowSection}
          <BotReadFailed what="what it saved" message={copyRead.state.message} onRetry={copyRead.retry} testId="bot-resting-activity-read-failed" />
        </>
      );
    }
    return (
      <>
        {nowSection}
        <p className="ade-cto-more" data-testid="bot-resting-activity-empty">
          {copyRead.state.status === "loading"
            ? "Loading…"
            : `Its ${BRAND.CLOUD_NAME} computer saves what it did after each turn. Nothing saved yet.`}
        </p>
      </>
    );
  }
  return (
    <>
      {nowSection}
      {copy.story?.summary ? (
        <section className="ade-cto-section" aria-label="Lately" data-testid="bot-resting-activity-story">
          <h3 className="ade-cto-section-title">Lately</h3>
          <p className="ade-bot-story">{copy.story.summary}</p>
        </section>
      ) : null}
      {openWork.length > 0 ? (
        <section className="ade-cto-section" aria-label="Open work">
          <h3 className="ade-cto-section-title">Open work <span className="ade-cto-section-count">{openWork.length}</span></h3>
          <ul className="ade-cto-notes">
            {openWork.slice(0, 8).map((line, index) => <li key={`${index}:${line}`} title={line}>{line}</li>)}
          </ul>
        </section>
      ) : null}
      {copy.routines.length > 0 ? (
        <section className="ade-cto-section" aria-label="Routines">
          <h3 className="ade-cto-section-title">Routines</h3>
          <ul className="ade-cto-list">
            {copy.routines.map((routine) => (
              <li key={`${routine.title}:${routine.cron}`}>
                <div className="ade-cto-row" title={routine.title}>
                  <span className="ade-cto-row-icon"><ClockCountdown size={13} /></span>
                  <span className="ade-cto-row-body">
                    <span className="ade-cto-row-title">{routine.title}</span>
                    <span className="ade-cto-row-detail">{routine.paused ? "Paused" : cronSentence(routine.cron)}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {copy.savedAt ? <p className="ade-cto-more">Saved {relativeWhen(copy.savedAt)}</p> : null}
    </>
  );
}

function BotMemoryTab({
  bot,
  home,
  turnsFinished,
  onOpenSettings,
}: {
  bot: BotSummary;
  home: BotHomeView;
  turnsFinished: number;
  onOpenSettings: (section?: string) => void;
}) {
  const bridge = useCtoHomeBridge(null);
  const memory = useCtoMemory(null);
  const refreshMemory = memory.refresh;
  useEffect(() => {
    if (turnsFinished > 0) void refreshMemory();
  }, [refreshMemory, turnsFinished]);
  // A resting cloud home: the copy its computer saved to the account (reading wakes nothing).
  const copyRead = useAdeCloudAccountRead(home.resting ? { call: "botCopy" as const, botId: bot.id } : null);
  const notes = useMemo(() => noteLines(memory.memory?.memory), [memory.memory?.memory]);

  if (home.offline) {
    return <CtoEmptyLine icon={<Notebook size={14} />}>Its notes are on {home.label}.</CtoEmptyLine>;
  }
  if (home.resting) {
    const copy = copyRead.state.data?.available ? copyRead.state.data.copy : null;
    if (copy) return <CtoCopyBody copy={copy} origin={bot.project?.origin ?? null} active homeName={BRAND.CLOUD_NAME} />;
    if (copyRead.state.status === "failed") {
      return <BotReadFailed what="its notes" message={copyRead.state.message} onRetry={copyRead.retry} testId="bot-memory-read-failed" />;
    }
    return (
      <CtoEmptyLine icon={<Notebook size={14} />}>
        {copyRead.state.status === "loading" ? "Loading…" : "Nothing saved yet."}
      </CtoEmptyLine>
    );
  }
  if (!bridge) return <CtoEmptyLine icon={<Notebook size={14} />}>Loading…</CtoEmptyLine>;
  return (
    <section className="ade-cto-section" aria-label="Remembers">
      <div className="ade-cto-section-head">
        <h3 className="ade-cto-section-title">
          Remembers
          {notes.length > 0 ? <span className="ade-cto-section-count">{notes.length}</span> : null}
        </h3>
        <button type="button" className="ade-cto-link" onClick={() => onOpenSettings("memory")}>
          See all <CaretRight size={9} weight="bold" aria-hidden />
        </button>
      </div>
      {notes.length > 0 ? (
        <ul className="ade-cto-notes">
          {notes.slice(0, 12).map((note, index) => <li key={`${index}:${note}`} title={note}>{note}</li>)}
        </ul>
      ) : memory.error && !memory.memory && !memory.loading ? (
        <BotReadFailed what="its notes" message={memory.error} onRetry={() => void refreshMemory()} testId="bot-memory-read-failed" />
      ) : (
        <CtoEmptyLine icon={<Notebook size={14} />} hint={memory.loading ? undefined : `Tell ${bot.name} something worth keeping`}>
          {memory.loading ? "Loading…" : "No notes yet"}
        </CtoEmptyLine>
      )}
    </section>
  );
}
