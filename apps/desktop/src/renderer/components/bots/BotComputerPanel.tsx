import React, { useEffect, useMemo, useState } from "react";
import { AppWindow, ArrowRight, ArrowsLeftRight, CheckCircle, Monitor, WarningCircle } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { BRAND } from "../../../shared/brand";
import { cloudAccountComputers } from "../../../shared/cloudComputerLimit";
import type { BotHome, BotMachineTarget, BotSummary } from "../../../shared/types/bots";
import type { BotComputerScreen } from "../../../shared/botScreen";
import type { AgentChatRemoteWorkUse, AgentChatSessionSummary, OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import type { DeviceKind } from "../../../shared/types/deviceSources";
import { compareSessionToolUse, sessionToolUseKey, type SessionToolUse } from "../../../shared/sessionToolUse";
import { relativeWhen } from "../../lib/format";
import { refreshBots, writeBotPart } from "../../state/botsStore";
import { retryCloudAccountRead, useCloudAccount, useCloudAccountReadFailed } from "../../state/cloudAccountStore";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { ADE_CLOUD_PLAN_ANCHOR, adeCloudSettingsRoute } from "../settings/settingsHash";
import { botCloudComputersLine } from "./NewBotSheet";
import type { WorkSidebarTab } from "../../state/appStore";
import { sessionToolUseLabel, ToolGlyph } from "../terminals/SessionToolUseMarks";
import { WORK_TOOL_COMPONENTS, type WorkToolPanelProps } from "../terminals/workToolPanels";
import { workCopyUseOn } from "../terminals/workToolCatalog";
import { desktopToolForMachinePlatform } from "../terminals/workTools";
import type { ToolMachine } from "../terminals/useToolMachines";
import { CtoEmptyLine } from "../cto/ctoSettingsUi";
import { Dialog } from "../ui/dialog";
import { cn } from "../ui/cn";
import { useBotHomeResolver, type BotHomeView } from "./botHome";
import { botWhereIdOf, useBotWhereOptions } from "./botWhereOptions";
import { useBotHomeProjectPin, useBotScreenPin } from "./useBotHomeProjectPin";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";
import { isWebClientMode } from "../../lib/webClientMode";
import { BotScreenWebView } from "./BotScreenWebView";
import { BotReadFailed } from "./BotReadFailed";
import { BotAvatar } from "./avatar/BotAvatar";
import { botAnimalLabel } from "./avatar/BotLookPicker";
import { botLookTintVar } from "./botTheme";
import { RemoteOrLaneTool } from "../terminals/remoteWorkToolPanels";

/** What `bots.call({ method: "computerView" })` answers (`screen` from homes that know it). */
type BotComputerView = { botId: string; sessionId: string | null; laneId: string | null; toolUse: SessionToolUse[]; screen?: BotComputerScreen | null };

/**
 * The Computer tab: where the scout lives (with Move), and a viewer of what it
 * already has open. It starts nothing and opens nothing: with nothing open it
 * says so. The list is read from the home when the tab opens and when one of
 * the scout's turns ends; never while a cloud home rests (that would wake it).
 *
 * The live pane is the Work tab's own pane for that tool, given the address
 * of the place the scout drives it: a tool on another machine through its
 * work copy there (that machine's pin), a tool on the home through the home's
 * pin for the scout's project. Never the tab's machine.
 *
 * Its screen (`screen`: its own on its home, or a CTO's lane screen) shows
 * its windows; Watch opens the Mac Desktop pane on `screen.ownerId`, through
 * the home's pin for `screen.projectId`, only when asked (a viewer keeps the
 * screen awake and streams).
 */
export function BotComputerPanel({ bot, home, turnsFinished }: { bot: BotSummary; home: BotHomeView; turnsFinished: number }) {
  const [view, setView] = useState<BotComputerView | null>(null);
  const [remoteWork, setRemoteWork] = useState<AgentChatRemoteWorkUse[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const target = home.live ? home.target : null;
  // A resting cloud home: what its computer had open at its last save, from the account copy (wakes nothing).
  // Project CTOs (`cto_*`) store their copy under their repository origin.
  const botCopyOrigin = bot.kind === "cto" ? bot.project?.origin ?? null : null;
  const copyRead = useAdeCloudAccountRead(
    home.resting ? { call: "botCopy" as const, botId: bot.id, ...(botCopyOrigin ? { origin: botCopyOrigin } : {}) } : null,
  );
  const savedUses = useMemo(() => {
    const copy = home.resting && copyRead.state.data?.available ? copyRead.state.data.copy : null;
    return [...(copy?.toolUse ?? [])].sort(compareSessionToolUse);
  }, [copyRead.state.data, home.resting]);

  // A re-read of the same home (a turn ended, a window opened or closed, a Retry) keeps what is shown until the
  // answer comes, so an open live view stays mounted; another scout or home starts empty.
  const readHomeKey = `${bot.id}\u0000${home.key}`;
  const shownHomeKey = React.useRef<string | null>(null);
  useEffect(() => {
    const sameHome = shownHomeKey.current === readHomeKey;
    shownHomeKey.current = readHomeKey;
    if (!sameHome || !target) {
      setView(null);
      setRemoteWork([]);
    }
    setError(null);
    if (!target) return undefined;
    let cancelled = false;
    void window.ade.bots.call<BotComputerView>({ botId: bot.id, method: "computerView" }, target)
      .then((next) => { if (!cancelled) setView(next ?? null); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    // The machines it drives through a work copy (`--machine`) are on its chat's summary.
    void window.ade.bots.call<AgentChatSessionSummary | null>({ botId: bot.id, method: "chat.getSummary" }, target)
      .then((summary) => { if (!cancelled) setRemoteWork(Array.isArray(summary?.remoteWork) ? summary.remoteWork : []); })
      .catch(() => {});
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key, turnsFinished, attempt]);

  // A home that names its screen shows it in its own section, so its desktop use is not listed twice.
  const knowsScreen = view != null && "screen" in view;
  const screen = knowsScreen ? view!.screen ?? null : null;
  const uses = useMemo(
    () => [...(Array.isArray(view?.toolUse) ? view!.toolUse : [])]
      .filter((use) => !(knowsScreen && use.tool === "desktop" && !use.machineKey?.trim()))
      .sort(compareSessionToolUse),
    [knowsScreen, view],
  );
  const pickedUse = uses.find((use) => sessionToolUseKey(use) === picked) ?? null;
  const homePin = useBotHomeProjectPin(bot, home);
  const screenPin = useBotScreenPin(home, screen, homePin);

  const livesOn = (
    <div className="ade-bot-lives" data-testid="bot-lives-on">
      <span className="min-w-0 truncate">Lives on <strong>{home.kind === "none" ? "no computer yet" : home.label}</strong></span>
      <button type="button" className="ade-cto-link" onClick={() => setMoving(true)} data-testid="bot-move-button">
        <ArrowsLeftRight size={10} weight="bold" aria-hidden /> Move
      </button>
    </div>
  );
  const moveSheet = moving ? <BotMoveSheet bot={bot} onClose={() => setMoving(false)} /> : null;

  const body = (() => {
    if (home.offline) return <CtoEmptyLine icon={<Monitor size={14} />}>{home.label} is offline.</CtoEmptyLine>;
    if (home.resting) {
      // What it had open at its last save: a record, never live, and never "asleep".
      if (savedUses.length === 0) {
        if (copyRead.state.status === "failed") {
          return <BotReadFailed what="what it had open" message={copyRead.state.message} onRetry={copyRead.retry} testId="bot-computer-read-failed" />;
        }
        return (
          <CtoEmptyLine icon={<Monitor size={14} />} hint={`What it opens shows here while its ${BRAND.CLOUD_NAME} computer works.`}>
            {copyRead.state.status === "loading" ? "Loading…" : "Nothing open"}
          </CtoEmptyLine>
        );
      }
      return (
        <section className="ade-cto-section" aria-label="Last had open" data-testid="bot-computer-saved">
          <h3 className="ade-cto-section-title">Last had open</h3>
          <ul className="ade-cto-list" aria-label="Last had open">
            {savedUses.map((use) => (
              <li key={sessionToolUseKey(use)}>
                <div className="ade-cto-row" title={sessionToolUseLabel(use)}>
                  <span className="ade-cto-row-icon"><ToolGlyph use={use} size={13} plain={false} /></span>
                  <span className="ade-cto-row-body">
                    <span className="ade-cto-row-title">{sessionToolUseLabel(use)}</span>
                    <span className="ade-cto-row-detail">{`Used ${relativeWhen(use.lastUsedAt)}`}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="ade-cto-more">{`Its live view opens while its ${BRAND.CLOUD_NAME} computer works.`}</p>
        </section>
      );
    }
    if (error) return <BotReadFailed what="what it has open" message={error} onRetry={() => setAttempt((value) => value + 1)} testId="bot-computer-read-failed" />;
    if (uses.length === 0 && !screen) {
      return <CtoEmptyLine icon={<Monitor size={14} />}>{target && !view ? "Loading…" : "Nothing open"}</CtoEmptyLine>;
    }
    return (
      <>
        {screen ? (
          <BotScreenSection
            key={`${screen.ownerId}:${screenPin?.key ?? "none"}`}
            screen={screen}
            pin={screenPin}
            home={home}
            sessionId={view?.sessionId ?? null}
            remoteWork={remoteWork}
            onDisplayChange={() => setAttempt((value) => value + 1)}
          />
        ) : null}
        {uses.length > 0 ? (
        <section className="ade-cto-section" aria-label="Open now" data-testid="bot-computer-panel">
          <h3 className="ade-cto-section-title">Open now</h3>
          <ul className="ade-cto-list" role="listbox" aria-label="Open now">
            {uses.map((use) => {
              const key = sessionToolUseKey(use);
              const selected = key === picked;
              return (
                <li key={key}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={cn("ade-cto-row", selected && "is-selected")}
                    title={sessionToolUseLabel(use)}
                    onClick={() => setPicked(selected ? null : key)}
                  >
                    <span className="ade-cto-row-icon"><ToolGlyph use={use} size={13} plain={false} /></span>
                    <span className="ade-cto-row-body">
                      <span className="ade-cto-row-title">{sessionToolUseLabel(use)}</span>
                      <span className="ade-cto-row-detail">{use.held ? "Held now" : `Used ${relativeWhen(use.lastUsedAt)}`}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        ) : null}
        {pickedUse ? (
          <BotToolViewer
            key={sessionToolUseKey(pickedUse)}
            bot={bot}
            use={pickedUse}
            laneId={view?.laneId ?? null}
            sessionId={view?.sessionId ?? null}
            remoteWork={remoteWork}
            homePin={homePin}
          />
        ) : null}
      </>
    );
  })();

  return (
    <>
      {livesOn}
      {body}
      {moveSheet}
    </>
  );
}

/* ── Its screen ── */

/**
 * The scout's screen: its windows, and Watch for the live view. The live
 * view opens from this computer only for now: a screen on another computer
 * is reached through that machine's pin, which its brain does not take for a
 * scout's screen yet, so it says so instead.
 */
function BotScreenSection({
  screen,
  pin,
  home,
  sessionId,
  remoteWork,
  onDisplayChange,
}: {
  screen: BotComputerScreen;
  pin: OpenProjectBinding | null;
  home: BotHomeView;
  sessionId: string | null;
  remoteWork: AgentChatRemoteWorkUse[];
  /** The live pane saw the display come or go (a Stop there): the windows above are read again. */
  onDisplayChange: () => void;
}) {
  const [watching, setWatching] = useState(false);
  // A stop from elsewhere (`daex scouts screen stop`, the web client, the
  // iPhone, the end of a turn) or a window opening or closing reads the screen
  // again, so a stopped screen never lingers with its old windows. The screen's
  // own events through the home's pin; no poll.
  const onDisplayChangeRef = React.useRef(onDisplayChange);
  onDisplayChangeRef.current = onDisplayChange;
  const ownerId = screen.ownerId;
  useEffect(() => {
    const api = window.ade.macDesktop;
    if (!api || !pin) return undefined;
    return api.onEvent((event) => {
      if ((event.type === "display-destroyed" || event.type === "windows-changed") && event.laneId === ownerId) {
        onDisplayChangeRef.current();
      }
    }, pin);
    // Keyed on the pin's key: a rebuilt pin for the same copy subscribes nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, pin?.key]);
  const windows = screen.windows;
  const state = [screen.streaming ? "Live" : null, screen.recording ? "Recording" : null].filter(Boolean).join(" · ");
  // The pin reaches the home's own copy of the screen, here or on another computer.
  const canWatch = pin != null;
  const cannotWatch = home.kind === "this"
    ? "Live view needs an update to open here."
    : `Connect to ${home.label} to watch its screen from here.`;
  const tool: WorkSidebarTab = screen.seat === "windows-private" || screen.seat === "windows-shared" ? "windows-desktop" : "mac-desktop";
  const Panel = WORK_TOOL_COMPONENTS[tool];
  return (
    <section className="ade-cto-section" aria-label="Its screen" data-testid="bot-screen">
      <h3 className="ade-cto-section-title">{screen.product}</h3>
      <div className="ade-bot-screen-head">
        <span className="min-w-0 truncate">{screen.width} × {screen.height}{state ? ` · ${state}` : ""}</span>
        {canWatch ? (
          <button type="button" className="ade-cto-link" aria-pressed={watching} onClick={() => setWatching((on) => !on)} data-testid="bot-screen-watch">
            {watching ? "Stop watching" : "Watch"}
          </button>
        ) : null}
      </div>
      {windows.length === 0 ? (
        <CtoEmptyLine icon={<AppWindow size={14} />}>No windows open</CtoEmptyLine>
      ) : (
        <ul className="ade-cto-list" aria-label="Windows">
          {windows.map((win) => (
            <li key={win.id} className="ade-cto-row" data-minimized={win.minimized ? "true" : undefined}>
              <span className="ade-cto-row-icon"><AppWindow size={13} aria-hidden /></span>
              <span className="ade-cto-row-body">
                <span className="ade-cto-row-title">{win.title?.trim() || win.appName}</span>
                <span className="ade-cto-row-detail">{win.minimized ? `${win.appName} · Minimized` : win.appName}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!canWatch ? <div className="ade-bot-story">{cannotWatch}</div> : null}
      {canWatch && watching ? (
        <div className="ade-bot-viewer" data-testid="bot-screen-viewer" data-tool={tool}>
          {/* The web client watches a scout's own screen through its home's `bots.screen*` (BotScreenWebView). */}
          {isWebClientMode() && screen.ownerKind === "bot"
            ? <BotScreenWebView botId={screen.ownerId} pin={pin!} />
            : (
              <Panel
                {...viewerProps({ laneId: screen.ownerId, runtimePin: pin, sessionId, remoteWork, deviceMachines: {} })}
                desktopOwner={{ kind: screen.ownerKind, onDisplayChange }}
              />
            )}
        </div>
      ) : null}
    </section>
  );
}

/* ── The live pane ── */

/** The Work tool that shows a tool use, and the device kind a work copy on another machine is chosen by. */
function workToolFor(use: SessionToolUse): { tool: WorkSidebarTab; kind: DeviceKind | null } | null {
  switch (use.tool) {
    case "browser": return { tool: "browser", kind: null };
    case "app-control": return { tool: "app-control", kind: "app" };
    case "ios-simulator": return { tool: "ios", kind: "ios" };
    case "android-emulator": return { tool: "android", kind: "android" };
    case "desktop": return {
      tool: use.desktopKind === "windows" ? "windows-desktop" : desktopToolForMachinePlatform(use.machinePlatform ?? (use.desktopKind === "linux" ? "linux" : "darwin")),
      kind: "screen",
    };
    default: return null;
  }
}

const NOOP = () => {};

function viewerProps(args: {
  laneId: string | null;
  runtimePin: OpenProjectBinding | null;
  sessionId: string | null;
  remoteWork: AgentChatRemoteWorkUse[];
  deviceMachines: WorkToolPanelProps["deviceMachines"];
}): WorkToolPanelProps {
  return {
    laneId: args.laneId,
    laneRoot: null,
    activeLane: null,
    activeSession: { id: args.sessionId ?? "", remoteWork: args.remoteWork } as unknown as TerminalSessionSummary,
    runtimePin: args.runtimePin,
    panelSessionId: args.sessionId,
    terminalOwnerSessionId: null,
    toolContext: { supportsIosSimulator: true, isWebClient: false },
    deviceMachines: args.deviceMachines,
    pinnedMachineOffline: false,
    pinnedMachineName: null,
    canInsertContext: false,
    shouldPersistPanelAttachment: false,
    resumingSession: false,
    selectedPath: null,
    selectedMode: null,
    selectedCommit: null,
    onSelectFile: NOOP,
    onSelectCommit: NOOP,
    onClearDiffSelection: NOOP,
    onAddAttachment: undefined,
    onAddBuiltInBrowserContext: undefined,
    onAttachBrowserTab: undefined,
    onAddAppControlContext: undefined,
    onAddIosContext: undefined,
    onAddContextAttachment: undefined,
    onInsertDraft: undefined,
    onAskAgent: null,
    deviceChoice: { machines: [], read: "ok", viewOnly: true, choose: null, cloudIphone: null as never },
    onResumeEndedSession: NOOP,
    onToolChange: NOOP,
    onClose: NOOP,
  };
}

/**
 * The picked tool's live pane. A tool on another machine (`--machine`) is
 * shown through the scout's work copy there; a tool on the home through the
 * home's pin. When neither address is known here, it says so in one line
 * instead of reaching the tab's machine.
 */
function BotToolViewer({
  bot,
  use,
  laneId,
  sessionId,
  remoteWork,
  homePin,
}: {
  bot: BotSummary;
  use: SessionToolUse;
  laneId: string | null;
  sessionId: string | null;
  remoteWork: AgentChatRemoteWorkUse[];
  homePin: OpenProjectBinding | null;
}) {
  const mapped = workToolFor(use);
  const machineKey = use.machineKey?.trim() || null;
  const workCopy = machineKey ? workCopyUseOn(remoteWork, machineKey) : null;
  let props: WorkToolPanelProps | null = null;
  let cannot: string | null = null;
  if (!mapped) {
    cannot = `${sessionToolUseLabel(use)} has no live view here.`;
  } else if (machineKey) {
    if (workCopy && mapped.tool === "browser") {
      // The browser has no device row to pick a machine by: its pane is
      // mounted on the work copy's machine directly, through that machine's
      // own pin once this window reaches it. Never the home's or the tab's.
      const Browser = WORK_TOOL_COMPONENTS.browser;
      return (
        <div className="ade-bot-viewer" data-testid="bot-tool-viewer" data-tool="browser">
          <RemoteOrLaneTool
            use={workCopy}
            testId="bot-browser-remote"
            renderLane={() => null}
            renderRemote={(remote, remotePin) => (
              <Browser
                key={`${remotePin.key}:${remote.workCopyLaneId}`}
                {...viewerProps({ laneId: remote.workCopyLaneId, runtimePin: remotePin, sessionId, remoteWork, deviceMachines: {} })}
              />
            )}
          />
        </div>
      );
    }
    if (!workCopy || !mapped.kind) {
      cannot = `${bot.name} drives this on ${use.machineName ?? "another computer"}; its live view shows from a chat there.`;
    } else {
      const machine: ToolMachine = {
        key: workCopy.machineKey,
        name: workCopy.machineName,
        platform: (workCopy.machinePlatform as NodeJS.Platform | null) ?? null,
        online: true,
        isChat: false,
        isViewer: false,
      };
      // The pane picks the work copy on `machine` and reads it through that
      // machine's own pin (`RemoteOrLaneTool`); `homePin` is only the chat's.
      props = viewerProps({ laneId: workCopy.workCopyLaneId, runtimePin: homePin, sessionId, remoteWork, deviceMachines: { [mapped.kind]: machine } });
    }
  } else if (homePin && laneId) {
    props = viewerProps({ laneId, runtimePin: homePin, sessionId, remoteWork, deviceMachines: {} });
  } else {
    // The "Lives on" line above already names the home.
    cannot = "Its live view can't open here yet.";
  }
  if (!props || !mapped) {
    // The row above names the tool; this line says why its pane is not here.
    return <CtoEmptyLine icon={<Monitor size={14} />}>{cannot ?? `${sessionToolUseLabel(use)} has no live view here.`}</CtoEmptyLine>;
  }
  const Panel = WORK_TOOL_COMPONENTS[mapped.tool];
  return (
    <div className="ade-bot-viewer" data-testid="bot-tool-viewer" data-tool={mapped.tool}>
      <Panel {...props} />
    </div>
  );
}

/* ── Move ── */

const ADOPT_TRIES = 3;

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function fromHomeHintOf(bot: BotSummary): {
  deviceId: string | null;
  machineKey: string | null;
  cloudInstanceId: string | null;
  sessionId: string | null;
} | null {
  const home = bot.home;
  if (!home) return null;
  if (home.kind === "cloud") {
    return {
      deviceId: home.deviceId ?? null,
      machineKey: home.machineKey ?? null,
      cloudInstanceId: home.instanceId ?? null,
      sessionId: bot.status?.sessionId ?? null,
    };
  }
  return {
    deviceId: home.deviceId ?? null,
    machineKey: null,
    cloudInstanceId: null,
    sessionId: bot.status?.sessionId ?? null,
  };
}

/**
 * Moves a scout to another home: flushes the old live home's latest account
 * copy (never waking a resting cloud computer), writes the registry's `home`
 * row (account data, no pin; the old home refuses its turns from then on),
 * then has the new home take notes, routines and the full conversation. A
 * DAEX Cloud home takes the copy and conversation when its computer starts.
 */
async function moveBotHome(
  bot: BotSummary,
  next: BotHome,
  target: BotMachineTarget | null,
  previousLiveTarget: BotMachineTarget | null,
): Promise<{ adopted: boolean }> {
  const fromHome = fromHomeHintOf(bot);
  // Best-effort flush of any debounced notes/turns on the old live home before the home row flips.
  if (previousLiveTarget) {
    await Promise.race([
      window.ade.bots.call({ botId: bot.id, method: "flushAccountCopy" }, previousLiveTarget).catch(() => null),
      pause(2_500),
    ]);
  }
  await writeBotPart({ part: "home", botId: bot.id, value: next });
  void refreshBots();
  if (next.kind === "cloud" || !target) return { adopted: false };
  for (let attempt = 0; attempt < ADOPT_TRIES; attempt += 1) {
    try {
      await window.ade.bots.call(
        { botId: bot.id, method: "adoptAccountCopy", args: { home: next, ...(fromHome ? { fromHome } : {}) } },
        target,
      );
      return { adopted: true };
    } catch {
      if (attempt < ADOPT_TRIES - 1) await pause(1500 * (attempt + 1));
    }
  }
  return { adopted: false };
}

export function BotMoveSheet({ bot, onClose }: { bot: BotSummary; onClose: () => void }) {
  const navigate = useNavigate();
  const { options, localDeviceId } = useBotWhereOptions();
  const resolve = useBotHomeResolver();
  const currentId = botWhereIdOf(bot.home, localDeviceId);
  const currentOption = options.find((option) => option.id === currentId) ?? null;
  const currentLabel = currentOption?.label ?? (bot.home?.kind === "cloud" ? BRAND.CLOUD_NAME : bot.home?.name ?? "No computer");
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const picked = options.find((option) => option.id === pickedId && option.id !== currentId) ?? null;
  const cloudPicked = picked?.id === "cloud";
  const cloudAccount = useCloudAccount(cloudPicked);
  const cloudOn = useAdeCloudEnabled(cloudPicked);
  const cloudReadFailed = useCloudAccountReadFailed(cloudPicked);
  const cloudLine = cloudPicked ? botCloudComputersLine(cloudAccountComputers(cloudAccount)) : null;
  const cloudState: "off" | "reading" | "failed" | "known" = !cloudPicked
    ? "known"
    : !cloudOn
      ? "off"
      : cloudLine
        ? "known"
        : cloudReadFailed ? "failed" : "reading";
  const cloudFull = cloudLine?.full ?? false;
  const moveDisabled = !picked || busy || cloudFull || cloudState !== "known";
  const tint = botLookTintVar(bot.look);

  const move = async () => {
    if (moveDisabled || !picked) return;
    setBusy(true);
    setError(null);
    const next = picked.home();
    try {
      const target = resolve({ home: next }).target;
      const previous = resolve({ home: bot.home });
      const previousLiveTarget = previous.live && !previous.resting ? previous.target : null;
      const { adopted } = await moveBotHome(bot, next, target, previousLiveTarget);
      if (next.kind !== "cloud" && !adopted) {
        setNote(`${bot.name} lives on ${picked.label} now. Its notes and conversation come along once that computer catches up.`);
        setBusy(false);
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't move ${bot.name}.`);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Move ${bot.name}`}
      width={472}
      dismissible={!busy}
      testId="bot-move-sheet"
      actions={note
        ? [{ label: "Done", onClick: onClose, variant: "solid" }]
        : [
            { label: busy ? "Moving…" : picked ? `Move to ${picked.label}` : "Pick a destination", onClick: () => void move(), disabled: moveDisabled, variant: "solid" },
            { label: "Cancel", onClick: onClose, disabled: busy, variant: "secondary" },
          ]}
    >
      <div className="ade-bot-move" style={{ "--scout-tint": tint } as React.CSSProperties}>
        <div className="ade-bot-move-hero">
          <div className="ade-bot-move-avatar">
            <span className="ade-bot-move-halo" aria-hidden />
            <BotAvatar
              look={bot.look}
              size={54}
              state={busy ? "thinking" : picked ? "signature" : "still"}
              playKey={picked?.id}
              title={`${bot.name}, ${botAnimalLabel(bot.look.animal)}`}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold text-fg">{bot.name}</div>
            <div className="ade-bot-move-route" aria-label="Move route">
              <span className="ade-bot-route-chip">{currentLabel}</span>
              <ArrowRight size={12} weight="bold" className="ade-bot-route-arrow" aria-hidden />
              <span className={cn("ade-bot-route-chip", picked ? "ade-bot-route-chip--target" : "ade-bot-route-chip--empty")}>
                {picked ? picked.label : "Choose destination"}
              </span>
            </div>
          </div>
        </div>

        {note ? (
          <div className="ade-bot-move-note" role="status">
            <CheckCircle size={16} weight="fill" className="shrink-0 text-[var(--color-success,#30a46c)]" />
            <span>{note}</span>
          </div>
        ) : (
          <>
            {bot.status?.working ? (
              <div className="ade-bot-cloud-note ade-bot-cloud-note--warn" role="status" data-testid="bot-move-working-warning">
                <WarningCircle size={14} weight="fill" className="shrink-0" />
                <span>{bot.name} is working now. Moving stops its current turn and carries its saved history over.</span>
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Where it lives">
              {options.map((option) => {
                const current = option.id === currentId;
                const selected = option.id === (pickedId ?? currentId);
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={current || busy}
                    onClick={() => setPickedId(option.id)}
                    className={cn("ade-bot-where", selected && "is-selected", current && "is-current")}
                  >
                    <span className="ade-bot-where-icon">{option.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-fg">{option.label}</span>
                        {current ? <span className="ade-bot-pill">Current</span> : null}
                        {!current && option.id === "cloud" ? <span className="ade-bot-pill">Always on</span> : null}
                      </span>
                      {option.detail ? <span className="block truncate text-[11px] text-[var(--kit-text-3)]">{option.detail}</span> : null}
                    </span>
                    <span className="ade-bot-where-dot" aria-hidden />
                  </button>
                );
              })}
            </div>

            {cloudState === "reading" ? (
              <div className="ade-bot-cloud-note" role="status">
                {`Reading your ${BRAND.CLOUD_NAME} plan…`}
              </div>
            ) : cloudState === "failed" || cloudState === "off" ? (
              <div className="ade-bot-cloud-note ade-bot-cloud-note--crit" role="status">
                <span className="min-w-0 flex-1">
                  {cloudState === "off" ? `${BRAND.CLOUD_NAME} isn't available in this window.` : `Couldn't read your ${BRAND.CLOUD_NAME} plan.`}
                </span>
                {cloudState === "failed" ? (
                  <button type="button" className="ade-bot-inline-btn" onClick={retryCloudAccountRead}>Retry</button>
                ) : null}
              </div>
            ) : null}
            {cloudLine ? (
              <div className={cn("ade-bot-cloud-note", cloudFull && "ade-bot-cloud-note--warn")}>
                <span className="min-w-0 flex-1">{cloudLine.text}</span>
                {cloudFull ? (
                  <button
                    type="button"
                    className="ade-bot-inline-btn"
                    onClick={() => { onClose(); navigate(adeCloudSettingsRoute(ADE_CLOUD_PLAN_ANCHOR)); }}
                  >
                    Upgrade
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="ade-bot-move-carry">
              <div className="ade-bot-move-carry-row">
                <CheckCircle size={13} weight="fill" className="ade-bot-move-carry-check" aria-hidden />
                <span>Full conversation, notes, rules and routines move with it.</span>
              </div>
              <div className="ade-bot-move-carry-row ade-bot-move-carry-row--muted">
                <span>Child chats already running on the old computer stay there.</span>
              </div>
            </div>
          </>
        )}
        {error ? <p className="ade-bot-cloud-note ade-bot-cloud-note--crit" role="alert">{error}</p> : null}
      </div>
    </Dialog>
  );
}
