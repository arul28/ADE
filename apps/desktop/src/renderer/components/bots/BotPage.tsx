import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { GearSix, SidebarSimple } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { getAppDefaultModelDescriptor, getModelById, resolveChatProviderForDescriptor } from "../../../shared/modelRegistry";
import type { BotAvatarState, BotId, BotSummary } from "../../../shared/types/bots";
import type { AgentChatSessionSummary, ChatSurfacePresentation } from "../../../shared/types";
import { botActivityLine, markBotRead, refreshBots, useBot, useBotSendQueued, useBotsLoad } from "../../state/botsStore";
import { AgentChatPane } from "../chat/AgentChatPane";
import type { ChatPaneScope } from "../chat/agentChatApi";
import { Dialog } from "../ui/dialog";
import { CtoStateCard } from "../cto/CtoPage";
import { CtoGreeting } from "../cto/CtoGreeting";
import { BOT_PAGE_ACCENT, CtoLookProvider } from "../cto/ctoLook";
import { CtoHomeBridgeProvider } from "../cto/ctoHomeBridge";
import { useCtoLiveState } from "../cto/useCtoLiveState";
import { CTO_PANEL_DOCK_MIN_WIDTH } from "../cto/ctoSessionViewState";
import { DEFAULT_CTO_AVATAR_LOOK } from "../../../shared/types/cto";
import { BotAvatar } from "./avatar/BotAvatar";
import { createBotAgentChatApi, createBotCtoBridge } from "./botAgentChatApi";
import { createBotProofReader } from "./botProofReader";
import { useBotHomeProjectPin } from "./useBotHomeProjectPin";
import { useBotHome, type BotHomeView } from "./botHome";
import { BotSidePanel, type BotPanelTab } from "./BotSidePanel";
import { BotSettings } from "./BotSettings";
import { BotCloudLaunchStrip } from "./BotCloudLaunchStrip";
import { BotReadFailed } from "./BotReadFailed";
import { botPath } from "./BotsPage";
import { noteBotPageOpen } from "../../hooks/useBotAttention";
import { registerBotCaptureTarget } from "./botCaptureTarget";
import { rememberAdeCloudChatAddress } from "../../state/adeCloudChatQueue";
import "../cto/ctoPage.css";

/**
 * One scout's page: the CTO's calm chat, kept exactly as quiet, with a header
 * pill (its live avatar, name and one status phrase) and a side panel
 * (Activity, Apps, Memory, Computer). Settings take the chat's place.
 *
 * Every call goes to the scout's home (`useBotHome`), never to the project
 * tab's machine: the chat pane gets a `bot` scope whose API is bound to that
 * home, and the CTO components get the home's bridge.
 * - A DAEX Cloud home that is not connected rests: its chat is read from the
 *   account's saved copy and a send queues and shows as on its way. Nothing
 *   on the page says asleep or offline, and opening it wakes nothing.
 * - An own computer that cannot be reached: "Machine offline", and nothing
 *   is called until it is back.
 */

const PANEL_OPEN_KEY = "ade.bots.panelOpen.v1";
const MAX_WAKE_RETRIES = 3;

function readPanelOpen(): boolean {
  try {
    return window.localStorage.getItem(PANEL_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

function writePanelOpen(open: boolean): void {
  try {
    window.localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Storage full or off: the choice lasts this session only.
  }
}

function useContainerWidth(): [React.RefCallback<HTMLDivElement>, number] {
  const [width, setWidth] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next != null) setWidth((prev) => (Math.abs(prev - next) < 1 ? prev : next));
    });
    observer.observe(node);
    observerRef.current = observer;
  }, []);
  useLayoutEffect(() => () => observerRef.current?.disconnect(), []);
  return [ref, width];
}

/** The pane's locked summary from the home's answer (a summary, or the session itself). */
function summaryOf(value: unknown, bot: BotSummary): AgentChatSessionSummary | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : typeof raw.id === "string" ? raw.id : null;
  if (!sessionId) return null;
  return {
    ...(raw as Partial<AgentChatSessionSummary>),
    sessionId,
    identityKey: typeof raw.identityKey === "string" && raw.identityKey ? raw.identityKey : "cto",
    laneId: typeof raw.laneId === "string" ? raw.laneId : "",
    provider: (raw.provider as AgentChatSessionSummary["provider"]) ?? "claude",
    model: typeof raw.model === "string" ? raw.model : bot.brain?.modelId ?? "",
    status: (raw.status as AgentChatSessionSummary["status"]) ?? "idle",
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : typeof raw.createdAt === "string" ? raw.createdAt : bot.createdAt,
    lastActivityAt: typeof raw.lastActivityAt === "string" ? raw.lastActivityAt : bot.createdAt,
  } as AgentChatSessionSummary;
}

/**
 * The scout's chat as the account's registry names it (or not made yet): what a
 * resting home shows, and a live one until it answers. Its model is the
 * scout's brain, else the app's default: the composer needs one to send, and
 * the home applies its own brain when the send lands.
 */
function registrySummary(bot: BotSummary): AgentChatSessionSummary {
  const modelId = bot.brain?.modelId || getAppDefaultModelDescriptor()?.id || "";
  // The model's own agent (Codex, Grok, ...); Claude only for an id this build does not know.
  const descriptor = modelId ? getModelById(modelId) : null;
  const provider = (descriptor ? resolveChatProviderForDescriptor(descriptor).provider : "claude") as AgentChatSessionSummary["provider"];
  return {
    sessionId: bot.status?.sessionId ?? `bot-pending:${bot.id}`,
    identityKey: "cto",
    laneId: "",
    provider,
    model: modelId,
    modelId,
    title: null,
    goal: null,
    status: bot.status?.working ? "active" : "idle",
    startedAt: bot.createdAt,
    endedAt: null,
    lastActivityAt: bot.status?.lastReplyAt ?? bot.createdAt,
    lastOutputPreview: null,
    summary: null,
  } as AgentChatSessionSummary;
}

export function BotPage({
  botId,
  settings,
  section,
  born = false,
  onBornShown,
}: {
  botId: BotId;
  settings: boolean;
  section: string | null;
  born?: boolean;
  onBornShown?: () => void;
}) {
  const bot = useBot(botId);
  const { load, message } = useBotsLoad();

  // A scout page opened: read the registry again (on the hosted web client
  // the main way a status raised elsewhere shows up).
  useEffect(() => {
    void refreshBots();
  }, [botId]);

  if (!bot) {
    return (
      <div className="ade-cto-page" data-testid="bot-page-missing">
        <div className="ade-cto-main">
          <div className="ade-cto-stage">
            <div className="ade-cto-waking"><div className="ade-cto-waking-inner">
              {load === "unavailable" ? (
                // The first registry read failed: not "isn't on your account".
                <BotReadFailed what={`your ${BRAND.BOTS_NOUN}`} message={message} onRetry={() => void refreshBots()} testId="bot-page-read-failed" />
              ) : (
                <p className="ade-cto-status-word" role="status">
                  <span>{load === "ready" ? `This ${BRAND.BOT_NOUN} isn't on your account.` : "Loading…"}</span>
                </p>
              )}
            </div></div>
          </div>
        </div>
      </div>
    );
  }
  return <BotPageBody bot={bot} settings={settings} section={section} born={born} onBornShown={onBornShown} />;
}

function BotPageBody({
  bot,
  settings,
  section,
  born,
  onBornShown,
}: {
  bot: BotSummary;
  settings: boolean;
  section: string | null;
  born: boolean;
  onBornShown?: () => void;
}) {
  const navigate = useNavigate();
  const botId = bot.id;
  const home = useBotHome(bot);
  const statusSessionId = bot.status?.sessionId ?? null;

  // Opening the scout reads its replies, and so does every reply while it is open.
  const lastReplySeq = bot.status?.lastReplySeq ?? 0;
  useEffect(() => {
    markBotRead(botId);
  }, [botId, lastReplySeq]);
  // Its pane chimes for its own turns; the app-wide scout chime stands down.
  useEffect(() => noteBotPageOpen(botId), [botId]);

  // The born entrance plays once, on the first open after it was made.
  useEffect(() => {
    if (born) onBornShown?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the first open
  }, []);

  /* ── The chat's API and the home's bridge, bound to the home ── */

  const brainModelKey = bot.brain?.modelId ?? null;
  // A project's CTO scout: its project runtime on the home pushes its chat's events.
  const projectPin = useBotHomeProjectPin(bot, home);
  const projectPinKey = projectPin?.key ?? null;
  // The home's answer that opens the chat. It runs behind the chat on screen; a send waits for it.
  const openingRef = useRef<Promise<void> | null>(null);
  const agentChat = useMemo(
    () => createBotAgentChatApi(botId, {
      target: home.target,
      resting: home.resting,
      machineKey: home.machineKey,
      sessionId: statusSessionId,
      restingSummary: home.resting ? registrySummary(bot) : null,
      projectPin,
      opening: () => openingRef.current,
    }),
    // Keyed on the home's key (its target and liveness) and the pin's key, not the objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [botId, home.key, statusSessionId, brainModelKey, projectPinKey],
  );
  const bridge = useMemo(
    () => (home.live && home.target ? createBotCtoBridge(botId, home.target, agentChat, home.key) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agentChat, botId, home.key],
  );
  const chatScope = useMemo<ChatPaneScope>(() => ({
    kind: "bot",
    agentChat,
    modelCatalogScopeKey: `bot:${botId}`,
    machineName: home.label,
    resting: home.resting,
    scoutName: bot.name,
    // A resting cloud home is not asked: that would wake it, and its saved pictures show.
    proof: home.live && home.target ? createBotProofReader(botId, home.target) : null,
  // Keyed on the home's key (its target and liveness), not the object.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [agentChat, bot.name, botId, home.key, home.label, home.resting]);
  // A resting cloud home's chat: its pane shows what the account's queue holds for it.
  useEffect(() => {
    if (home.resting && home.machineKey && statusSessionId) rememberAdeCloudChatAddress(statusSessionId, home.machineKey);
  }, [home.machineKey, home.resting, statusSessionId]);

  /* ── The never-ending chat ── */

  const [liveSummary, setLiveSummary] = useState<AgentChatSessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const brainModelId = bot.brain?.modelId ?? null;
  const brainEffort = bot.brain?.reasoningEffort ?? null;
  // A page opened straight into Settings opens no chat (a project CTO's first
  // chat starts its introduction); the chat view, once shown, does.
  const [chatShownFor, setChatShownFor] = useState<string | null>(settings ? null : botId);
  useEffect(() => {
    if (!settings) setChatShownFor(botId);
  }, [botId, settings]);
  const chatWanted = !settings || chatShownFor === botId;
  useEffect(() => {
    setLiveSummary(null);
    setError(null);
    if (!home.live || !home.target || !chatWanted) return undefined;
    const target = home.target;
    let cancelled = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settle = () => {};
    const opening = new Promise<void>((resolve) => { settle = resolve; });
    openingRef.current = opening;
    const run = () => {
      void window.ade.bots.call({
        botId,
        method: "ensureSession",
        args: { ...(brainModelId ? { modelId: brainModelId } : {}), ...(brainEffort ? { reasoningEffort: brainEffort } : {}) },
      }, target)
        .then((result) => {
          if (cancelled) return;
          const summary = summaryOf(result, bot);
          if (!summary) throw new Error(`The ${BRAND.BOT_NOUN}'s chat didn't open.`);
          setLiveSummary(summary);
          settle();
        })
        .catch((err) => {
          if (cancelled) return;
          if (retries < MAX_WAKE_RETRIES) {
            retries += 1;
            timer = setTimeout(run, 800);
            return;
          }
          setError(err instanceof Error ? err.message : String(err));
          settle();
        });
    };
    run();
    return () => {
      cancelled = true;
      settle();
      if (openingRef.current === opening) openingRef.current = null;
      if (timer) clearTimeout(timer);
    };
    // Keyed on the home's key: a rebuilt view for the same home restarts nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, home.key, attempt, chatWanted]);

  // Until the home answers, the chat its status names: the conversation and
  // the composer never wait for it.
  const lockedSummary = home.resting
    ? registrySummary(bot)
    : liveSummary ?? (home.live && chatWanted && statusSessionId ? registrySummary(bot) : null);
  // Settings opened straight away makes no chat, but an existing one is still
  // the scout's: its routines and context read it by the id its status names.
  const sessionId = lockedSummary?.sessionId ?? (chatWanted ? null : statusSessionId);

  // The capture gesture stages its shot here while this page is open and live.
  const liveSessionId = home.live ? liveSummary?.sessionId ?? null : null;
  useEffect(() => {
    if (!liveSessionId) return undefined;
    return registerBotCaptureTarget({
      botId,
      sessionId: liveSessionId,
      saveTempAttachment: (args) => agentChat.saveTempAttachment(args, null as never),
    });
  }, [agentChat, botId, liveSessionId]);

  /* ── Live state, avatar and the one status phrase ── */

  const live = useCtoLiveStateUnder(bridge, home.live ? liveSummary?.sessionId ?? null : null);
  const queued = useBotSendQueued(botId);
  const working = live.turnActive || (home.resting && bot.status?.working === true);
  const needsYou = live.awaitingInput || bot.status?.needsYou === true;
  const statusPhrase = home.offline
    ? "Machine offline"
    : home.kind === "none"
      ? "No home yet"
      : needsYou
        ? "Needs you"
        : working
          ? (live.step ?? botActivityLine(bot.status) ?? "Working")
          : queued
            ? "On its way"
            : null;

  // The header avatar: the signature move when the page opens, `thinking`
  // while it works, `done` or `failed` when a turn ends. Born: the entrance.
  const [oneShot, setOneShot] = useState<{ state: BotAvatarState; key: string }>({ state: "signature", key: `open:${botId}` });
  const finished = live.finishedCount;
  const failed = live.lastTurnFailed;
  const finishedRef = useRef(finished);
  useEffect(() => {
    if (finished > finishedRef.current) setOneShot({ state: "done", key: `done:${finished}` });
    finishedRef.current = finished;
  }, [finished]);
  useEffect(() => {
    if (failed) setOneShot({ state: "failed", key: `failed:${Date.now()}` });
  }, [failed]);
  const avatarState: BotAvatarState = home.offline ? "still" : working ? "thinking" : oneShot.state;

  /* ── Layout ── */

  const [pageRef, pageWidth] = useContainerWidth();
  const [panelOpen, setPanelOpenState] = useState(readPanelOpen);
  const [panelTab, setPanelTab] = useState<BotPanelTab>("activity");
  const setPanelOpen = useCallback((open: boolean) => {
    setPanelOpenState(open);
    writePanelOpen(open);
  }, []);
  const docked = pageWidth === 0 || pageWidth >= CTO_PANEL_DOCK_MIN_WIDTH;
  // A scout with no home still gets the panel: its Computer tab is where it is given one (Move).
  const panelAvailable = !settings;
  const panelShown = panelAvailable && panelOpen;
  const accent = BOT_PAGE_ACCENT;

  const presentation = useMemo<ChatSurfacePresentation>(() => ({
    mode: "standard",
    profile: "persistent_identity",
    title: bot.name,
    subtitle: BRAND.BOTS_NAME,
    accentColor: accent,
    chips: [],
    showMcpStatus: false,
    assistantLabel: bot.name,
    messagePlaceholder: `Message ${bot.name}…`,
  }), [accent, bot.name]);

  const greeting = useMemo(
    () => (sessionId ? <CtoGreeting look={bot.look} name={bot.name} sessionId={sessionId} /> : null),
    [bot.look, bot.name, sessionId],
  );

  const stage = (() => {
    if (home.kind === "none") {
      return (
        <CtoStateCard
          look={bot.look}
          name={bot.name}
          avatar="idle"
          status="No home yet"
          statusHint={`Choose the computer this ${BRAND.BOT_NOUN} lives on.`}
          action={{ label: "Choose a computer", onClick: () => { setPanelTab("computer"); setPanelOpen(true); } }}
        />
      );
    }
    if (home.offline) {
      return (
        <CtoStateCard
          look={bot.look}
          name={bot.name}
          avatar="asleep"
          status="Machine offline"
          statusHint={`${bot.name} lives on ${home.label}. It answers once that computer is back.`}
        />
      );
    }
    if (error && !lockedSummary) {
      return (
        <CtoStateCard
          look={bot.look}
          name={bot.name}
          avatar="error"
          status="Couldn't open the chat"
          statusHint={`${BRAND.NAME} tried a few times. Nothing was lost.`}
          tone="crit"
          detail={error}
          action={{ label: "Try again", onClick: () => setAttempt((n) => n + 1) }}
        />
      );
    }
    if (!lockedSummary) {
      return <CtoStateCard look={bot.look} name={bot.name} avatar="thinking" status="Opening…" />;
    }
    return (
      <AgentChatPane
        key={`${home.key}:${lockedSummary.sessionId}`}
        laneId={null}
        chatScope={chatScope}
        lockSessionId={lockedSummary.sessionId}
        lockSessionProvider={lockedSummary.provider ?? null}
        initialSessionSummary={lockedSummary}
        hideSessionTabs
        hideNativeControls
        hideModelControls
        hideWorkspaceChrome
        hideSurfaceHeader
        hideLaneToolDrawers
        presentation={presentation}
        emptyTranscript={greeting}
      />
    );
  })();

  const panel = (sheet: boolean) => (
    <BotSidePanel
      bot={bot}
      home={home}
      statusPhrase={statusPhrase ?? (home.kind === "cloud" ? BRAND.CLOUD_NAME : home.label)}
      avatarState={avatarState}
      sessionId={home.live ? sessionId : null}
      turnActive={live.turnActive}
      liveStep={live.step}
      turnsFinished={live.finishedCount}
      tab={panelTab}
      onTabChange={setPanelTab}
      onOpenSettings={(next) => navigate(botPath(botId, next ?? true))}
      onClose={() => setPanelOpen(false)}
      sheet={sheet}
    />
  );

  return (
    <CtoHomeBridgeProvider bridge={bridge}>
      <CtoLookProvider look={DEFAULT_CTO_AVATAR_LOOK} botLook={bot.look} cloudHome={home.kind === "cloud"} homeOffline={home.offline}>
        <div ref={pageRef} className="ade-cto-page" style={{ "--cto-accent": accent } as React.CSSProperties} data-testid="bot-page" data-bot-id={botId}>
          <div className="ade-cto-main">
            <BotHeaderPill
              bot={bot}
              home={home}
              statusPhrase={statusPhrase}
              avatarState={avatarState}
              playKey={oneShot.key}
              born={born}
              panelOpen={panelShown}
              settingsOpen={settings}
              onTogglePanel={() => {
                if (settings) navigate(botPath(botId));
                setPanelOpen(!panelShown);
              }}
              onOpenSettings={() => navigate(settings ? botPath(botId) : botPath(botId, true))}
            />
            {settings ? (
              <div className="ade-cto-settings">
                <BotSettings
                  bot={bot}
                  home={home}
                  bridge={bridge}
                  sessionId={home.live ? sessionId : null}
                  liveSummary={liveSummary}
                  section={section}
                  onBack={() => navigate(botPath(botId))}
                />
              </div>
            ) : null}
            {!settings ? <BotCloudLaunchStrip bot={bot} home={home} /> : null}
            <div className="ade-cto-stage" hidden={settings}>{stage}</div>
          </div>
          {panelShown && docked ? panel(false) : null}
          {panelAvailable && !docked ? (
            <Dialog
              open={panelOpen}
              onOpenChange={setPanelOpen}
              placement="right"
              width={360}
              hideHeader
              hideClose
              bodyPadding={false}
              title={`${bot.name} profile`}
              testId="bot-side-sheet"
            >
              {panel(true)}
            </Dialog>
          ) : null}
        </div>
      </CtoLookProvider>
    </CtoHomeBridgeProvider>
  );
}

/** `useCtoLiveState`, read through this page's bridge (the provider sits below this hook's caller). */
function useCtoLiveStateUnder(bridge: ReturnType<typeof createBotCtoBridge> | null, sessionId: string | null) {
  return useCtoLiveState(sessionId, null, Boolean(bridge && sessionId), bridge);
}

/**
 * The header: a centred pill with the scout's live avatar (its signature move
 * when the page opens and when pointed at), its name and one status phrase;
 * the panel toggle and settings on the right.
 */
function BotHeaderPill({
  bot,
  home,
  statusPhrase,
  avatarState,
  playKey,
  born,
  panelOpen,
  settingsOpen,
  onTogglePanel,
  onOpenSettings,
}: {
  bot: BotSummary;
  home: BotHomeView;
  statusPhrase: string | null;
  avatarState: BotAvatarState;
  playKey: string;
  born: boolean;
  panelOpen: boolean;
  settingsOpen: boolean;
  onTogglePanel: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="ade-cto-header" data-testid="bot-header">
      <div className="ade-cto-pill" aria-live="polite" title={statusPhrase ? `${bot.name}, ${statusPhrase.toLowerCase()}` : bot.name}>
        <BotAvatar
          look={bot.look}
          size={28}
          state={avatarState}
          playKey={playKey}
          entrance={born ? "birth" : null}
          offline={home.offline}
          hoverPlays
          playbackGroup="bot-header"
        />
        <span className="ade-cto-pill-name">{bot.name}</span>
        {statusPhrase ? (
          <>
            <span className="ade-cto-pill-sep" aria-hidden>·</span>
            <span className="ade-cto-pill-status">{statusPhrase}</span>
          </>
        ) : null}
      </div>
      <div className="ade-cto-header-actions">
        <button
          type="button"
          className="kit-icon-btn ade-cto-header-btn"
          aria-pressed={panelOpen}
          aria-label={panelOpen ? "Hide panel" : "Show panel"}
          title={panelOpen ? "Hide panel" : "Show panel"}
          onClick={onTogglePanel}
        >
          <SidebarSimple size={14} weight={panelOpen ? "fill" : "regular"} style={{ transform: "scaleX(-1)" }} />
        </button>
        <button
          type="button"
          className="kit-icon-btn ade-cto-header-btn"
          aria-pressed={settingsOpen}
          aria-label={`${bot.name} settings`}
          title={settingsOpen ? "Back to chat" : "Settings"}
          onClick={onOpenSettings}
          data-testid="bot-settings-button"
        >
          <GearSix size={14} weight={settingsOpen ? "fill" : "regular"} />
        </button>
      </div>
    </div>
  );
}
