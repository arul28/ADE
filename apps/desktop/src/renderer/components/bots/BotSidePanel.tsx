import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CaretRight, Coffee, HandWaving, Notebook, X } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { botColorById, type BotAvatarState, type BotSummary } from "../../../shared/types/bots";
import type { AgentChatSessionSummary, CtoNeedsSnapshot, CtoUpdateOpenWorkArgs, TerminalToolType } from "../../../shared/types";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";
import { ToolLogo } from "../terminals/ToolLogos";
import { CtoOpenWorkList } from "../cto/CtoOpenWorkList";
import { CtoRoutineRows } from "../cto/CtoRoutineRows";
import { CtoEmptyLine } from "../cto/ctoSettingsUi";
import { CtoCopyBody } from "../cto/CtoAccountCopyView";
import { useCtoMemory } from "../cto/useCtoMemory";
import { useCtoHomeBridge } from "../cto/ctoHomeBridge";
import { BotAvatar } from "./avatar/BotAvatar";
import { listBotChildren } from "./botAgentChatApi";
import type { BotHomeView } from "./botHome";
import { BotAppsPanel } from "./BotAppsPanel";
import { BotComputerPanel } from "./BotComputerPanel";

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
  const target = home.live ? home.target : null;
  useEffect(() => {
    setChildren([]);
    setNeeds([]);
  }, [home.key]);
  useEffect(() => {
    if (!visible || !target) return undefined;
    let cancelled = false;
    void listBotChildren(bot.id, target).then((rows) => { if (!cancelled) setChildren(rows); }).catch(() => {});
    void window.ade.bots.call<CtoNeedsSnapshot>({ botId: bot.id, method: "getNeeds" }, target)
      .then((snapshot) => { if (!cancelled) setNeeds(Array.isArray(snapshot?.needs) ? snapshot.needs : []); })
      .catch(() => {});
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key, turnsFinished, visible]);
  return { children, needs };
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
  const accent = botColorById(bot.look.color).legacyHex;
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
  const { children, needs } = useBotActivity(bot, home, turnsFinished, true);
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
    if (!machineId) return;
    navigate(`/bots/chat/${encodeURIComponent(machineId)}/${encodeURIComponent(child.sessionId)}`);
  };
  const working = turnActive || (home.resting && bot.status?.working === true);

  if (home.offline) {
    return <CtoEmptyLine icon={<Coffee size={14} />} hint="It shows here once that computer is back.">Its work is on {home.label}</CtoEmptyLine>;
  }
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
        {!working && shown.length === 0 ? <CtoEmptyLine icon={<Coffee size={14} />}>Nothing running</CtoEmptyLine> : null}
      </section>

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
          <CtoOpenWorkList items={memory.memory?.openWork ?? []} onChange={onOpenWork} compact />
        </section>
      ) : home.kind === "none" ? (
        <CtoEmptyLine icon={<Coffee size={14} />} hint="Choose where it lives in its settings">No home yet</CtoEmptyLine>
      ) : null}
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
      ) : (
        <CtoEmptyLine icon={<Notebook size={14} />} hint={memory.loading ? undefined : `Tell ${bot.name} something worth keeping`}>
          {memory.loading ? "Loading…" : "No notes yet"}
        </CtoEmptyLine>
      )}
    </section>
  );
}
