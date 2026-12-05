/**
 * Browser tabs on another machine: one button beside this computer's tabs,
 * watched live, and taken over when a person wants to.
 *
 * Tabs stay on the machine that opened them (sign-ins are per machine, and a
 * browser mirrored live between machines would be heavy and fragile). When a
 * chat runs on another machine and its agent used *that* machine's browser —
 * a chat started from the phone, a Mac Studio doing the dev work — its tabs
 * are listed under one button named for that machine, at the end of the tab
 * strip, so they never read as this computer's tabs. Picking one streams it: a few
 * frames a second, only while you watch (each poll renews a short watch on
 * that machine; stop polling and it stops capturing). Two buttons sit on the
 * picture:
 *
 * - **Take over**: your clicks, scrolls and typing go to that tab. The tab
 *   becomes yours, so ADE will not close it on its own.
 * - **Open here**: load the page in this computer's browser instead (a
 *   localhost page goes through a tunnel, as any remote localhost does).
 *
 * The page is laid out at the size of the picture's stage while you watch, as
 * a desktop page, so it fills the stage instead of showing that machine's
 * window size letterboxed. When the page asks for an HTTP sign-in (Basic
 * auth), a sign-in form opens here; the answer goes to that machine's page.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowSquareIn, Check, CursorClick, Desktop, Globe, HandPointing, X } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../../shared/types";
import {
  httpAuthChallengeTarget,
  type BuiltInBrowserHttpAuthChallenge,
  type BuiltInBrowserRemoteInputEvent,
  type BuiltInBrowserRemoteTabFrame,
} from "../../../../shared/types/builtInBrowser";
import type { WorkToolsAgentBrowserPresence, WorkToolsBrowserTab } from "../../../../shared/types/workTools";
import { cn } from "../../ui/cn";
import { Dialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { CHROME_COUNT_PILL, CHROME_STRIP_CHIP, TOOLBAR_FOCUS } from "./browserChrome";
import { browserHostLabel } from "../../../lib/browserUrl";
import { MENU_CONTENT_CLASS, MENU_ITEM_CLASS, MENU_LABEL_CLASS, MENU_SEPARATOR_CLASS } from "../../ui/paneMenuTokens";
import { captureBrowserFact } from "./browserAnalytics";
import { logRendererDebugEvent } from "../../../lib/debugLog";
import { isInParkedSurface, observeSurfaceUnparked } from "../../../lib/parkedSurface";
import { BRAND } from "../../../../shared/brand";

type RemotePin = Extract<OpenProjectBinding, { kind: "remote" }>;

/** How often the remote machine's tab list is read while the pane is up. */
const REMOTE_TABS_POLL_MS = 5_000;
/** Frames a second while watching. The other machine's capture loop runs at the same rate. */
const FRAME_POLL_MS = 250;
/** With no fresh frame for this long, the picture is called lost and input stops. */
const FRAME_LOST_AFTER_MS = 3_000;
/** Reads that fail in a row before the list is dropped: that machine is not answering. */
const REMOTE_TABS_MAX_FAILED_READS = 3;
/** The stage's size is sent in steps of this many pixels, so a small resize does not re-lay the page out. */
const STAGE_SIZE_STEP = 16;
/** A resize settles for this long before the page is laid out at the new size. */
const STAGE_SIZE_SETTLE_MS = 150;

type RemoteTabsList = {
  tabs: WorkToolsBrowserTab[];
  presence: WorkToolsAgentBrowserPresence[];
  /**
   * The list for this machine and lane is final: that machine answered, or
   * stopped answering for `REMOTE_TABS_MAX_FAILED_READS` reads (an empty list).
   * Before it, an empty list means "not read yet", so a watched tab is kept.
   */
  settled: boolean;
};

const UNSETTLED_REMOTE_TABS: RemoteTabsList = { tabs: [], presence: [], settled: false };

export type RemoteBrowserTabsState = {
  tabs: WorkToolsBrowserTab[];
  presence: WorkToolsAgentBrowserPresence[];
  /** The tab being watched live, or null. Its viewer covers the local page. */
  watchedTabId: string | null;
  /** Watch a tab, or stop watching (null). Stable. */
  watch: (tabId: string | null) => void;
};

/**
 * The other machine's tabs for this lane, and which one is being watched.
 *
 * The list is read from that machine's Work-tools mirror every few seconds
 * while the pane is mounted and the window is visible; nothing is read for
 * this computer's own lanes. The watched tab is dropped when it closes over
 * there, when that machine stops answering, or when the pane loses its pin:
 * the viewer covers the local page, so a watch whose viewer has nothing to
 * show would leave the pane blank. An agent of `chatSessionId` starting work
 * in a tab over there is watched once per tab, so you see what it does.
 */
export function useRemoteBrowserTabs(
  pin: RemotePin | null,
  laneId: string | null,
  chatSessionId: string | null,
): RemoteBrowserTabsState {
  const [list, setList] = useState<RemoteTabsList>(UNSETTLED_REMOTE_TABS);
  const [watchedTabId, setWatchedTabId] = useState<string | null>(null);
  const watch = useCallback((tabId: string | null) => setWatchedTabId(tabId), []);
  const pinKey = pin?.key ?? null;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  useEffect(() => {
    const getLaneState = window.ade?.workTools?.getLaneState;
    // Another machine's (or lane's) list never shows under this one, even
    // for the few seconds before the first read of the new one lands.
    setList(UNSETTLED_REMOTE_TABS);
    setWatchedTabId(null);
    if (!pinKey || !laneId || typeof getLaneState !== "function") return undefined;
    let cancelled = false;
    let timer: number | null = null;
    let failedReads = 0;
    const read = async () => {
      timer = null;
      const readPin = pinRef.current;
      if (readPin && document.visibilityState === "visible") {
        try {
          const lane = await getLaneState(laneId, readPin);
          // No lane state, or no browser in it, is that machine not answering
          // for its browser right now (its desktop is busy or away), not a
          // browser with no tabs: it counts as a failed read, so a blip does
          // not end a watch.
          const browser = lane?.browser;
          if (!lane || !browser) throw new Error("that machine did not report its browser");
          failedReads = 0;
          if (!cancelled) {
            setList((current) => {
              const tabs = browser.tabs ?? [];
              const presence = lane.agentBrowserPresence ?? [];
              const same = current.settled
                && current.tabs.length === tabs.length
                && current.tabs.every((tab, index) => tab.id === tabs[index]?.id && tab.title === tabs[index]?.title && tab.url === tabs[index]?.url)
                && current.presence.length === presence.length
                && current.presence.every((entry, index) => entry.chatSessionId === presence[index]?.chatSessionId && entry.tabId === presence[index]?.tabId);
              return same ? current : { tabs, presence, settled: true };
            });
          }
        } catch (error) {
          // A machine that stops answering stops listing tabs: its last list
          // is a picture of tabs nobody can reach.
          failedReads += 1;
          if (!cancelled && failedReads === REMOTE_TABS_MAX_FAILED_READS) {
            logRendererDebugEvent("built_in_browser.remote_tabs_unreachable", {
              err: error instanceof Error ? error.message : String(error),
            });
            setList((current) => (current.settled && current.tabs.length === 0 && current.presence.length === 0
              ? current
              : { tabs: [], presence: [], settled: true }));
          }
        }
      }
      if (!cancelled) timer = window.setTimeout(read, REMOTE_TABS_POLL_MS);
    };
    void read();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [laneId, pinKey]);

  const watchedTabListed = watchedTabId != null && list.tabs.some((tab) => tab.id === watchedTabId);
  useEffect(() => {
    if (watchedTabId == null) return;
    if (!pinKey || (list.settled && !watchedTabListed)) setWatchedTabId(null);
  }, [list.settled, pinKey, watchedTabId, watchedTabListed]);

  const autoWatchedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!chatSessionId) return;
    const tabId = list.presence.find((item) => item.chatSessionId === chatSessionId && item.tabId)?.tabId ?? null;
    if (!tabId || autoWatchedRef.current.has(tabId)) return;
    if (!list.tabs.some((tab) => tab.id === tabId)) return;
    autoWatchedRef.current.add(tabId);
    setWatchedTabId(tabId);
  }, [chatSessionId, list.presence, list.tabs]);

  return { tabs: list.tabs, presence: list.presence, watchedTabId, watch };
}

function hostLabel(url: string | null): string {
  if (!url) return "New tab";
  try {
    const parsed = new URL(url);
    return parsed.host || url;
  } catch {
    return url;
  }
}

/**
 * The other machine's tabs, behind one button at the end of the tab strip.
 *
 * The button names the machine and counts its tabs, so it reads as "tabs over
 * there" and never as one of this computer's tabs. Picking a tab in the menu
 * watches it live; unchecking the watched one stops. A dot on the button says
 * an agent is working in one of them.
 */
export function RemoteMachineTabsButton({
  machineName,
  tabs,
  presence,
  selectedTabId,
  onSelect,
}: {
  machineName: string;
  tabs: WorkToolsBrowserTab[];
  presence: WorkToolsAgentBrowserPresence[];
  selectedTabId: string | null;
  onSelect: (tabId: string | null) => void;
}) {
  if (tabs.length === 0) return null;
  const busyTabs = new Set(presence.map((entry) => entry.tabId).filter(Boolean));
  const watching = selectedTabId != null && tabs.some((tab) => tab.id === selectedTabId);
  const agentWorking = tabs.some((tab) => busyTabs.has(tab.id));
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid="browser-remote-tabs"
          className={cn(
            CHROME_STRIP_CHIP,
            "max-w-[160px] data-[state=open]:bg-fg/[0.06]",
            watching ? "bg-fg/[0.07] text-fg/90" : "text-muted-fg/75 hover:text-fg/85",
            TOOLBAR_FOCUS,
          )}
          title={`${tabs.length === 1 ? "1 tab is" : `${tabs.length} tabs are`} open in ${BRAND.NAME} on ${machineName}. Pick one to watch it live.`}
          aria-label={`Tabs on ${machineName}`}
        >
          <Desktop size={11} className="shrink-0" />
          <span className="min-w-0 truncate">{machineName}</span>
          <span className={CHROME_COUNT_PILL}>{tabs.length}</span>
          {agentWorking ? (
            <span aria-label="An agent is using a tab there" className="kit-dot" data-state="accent" />
          ) : null}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className={cn(MENU_CONTENT_CLASS, "max-w-[min(320px,calc(100vw-16px))]")}
        >
          <DropdownMenu.Label className={MENU_LABEL_CLASS}>Watch live</DropdownMenu.Label>
          {tabs.map((tab) => {
            const selected = tab.id === selectedTabId;
            const live = busyTabs.has(tab.id);
            const name = tab.title?.trim() || hostLabel(tab.url);
            const address = browserHostLabel(tab.url, { stripWww: false, includePath: true, fallbackToRaw: true });
            // A tab whose title is its address says it once.
            const where = address && address !== name ? address : null;
            return (
              <DropdownMenu.CheckboxItem
                key={tab.id}
                checked={selected}
                onCheckedChange={(checked) => onSelect(checked ? tab.id : null)}
                className={MENU_ITEM_CLASS}
                title={[tab.url, live ? "An agent is using this tab right now" : null].filter(Boolean).join("\n")}
              >
                <DropdownMenu.ItemIndicator forceMount asChild>
                  <Check
                    size={11}
                    weight="bold"
                    aria-hidden="true"
                    className="shrink-0 text-[var(--color-accent)] data-[state=unchecked]:opacity-0"
                  />
                </DropdownMenu.ItemIndicator>
                <Globe size={12} aria-hidden="true" className="shrink-0 text-muted-fg/60" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{name}</span>
                  {where ? <span className="truncate font-mono text-[10px] text-muted-fg/60">{where}</span> : null}
                </span>
                {live ? <span aria-label="An agent is using this tab" className="kit-dot" data-state="accent" /> : null}
              </DropdownMenu.CheckboxItem>
            );
          })}
          {watching ? (
            <>
              <DropdownMenu.Separator className={MENU_SEPARATOR_CLASS} />
              <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onSelect(null)}>
                <X size={11} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">Stop watching</span>
              </DropdownMenu.Item>
            </>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const SPECIAL_KEYS: Record<string, string> = {
  Enter: "Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

/**
 * The live picture of one tab on another machine, over the stage.
 *
 * Polls one frame at a time (never two in flight), so a slow link lowers the
 * frame rate instead of queueing. Watching is passive; Take over turns the
 * picture into an input surface until Esc or the button again. Input goes only
 * to a picture that is fresh: with no frame for a few seconds the viewer says
 * the link is lost and stops control until frames come back. The caller keys
 * this by machine and tab, so a different tab starts from a blank picture.
 */
export function RemoteBrowserTabViewer({
  pin,
  machineName,
  tabId,
  onClose,
  onOpenHere,
}: {
  pin: RemotePin;
  machineName: string;
  tabId: string;
  onClose: () => void;
  onOpenHere: (url: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<BuiltInBrowserRemoteTabFrame | null>(null);
  const [gone, setGone] = useState(false);
  const [lost, setLost] = useState(false);
  const [controlling, setControlling] = useState(false);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  // The stage's size in CSS pixels, for the page's layout on that machine. A
  // ref, so a resize changes the next read without restarting the poll.
  const stageSizeRef = useRef<{ width: number; height: number } | null>(null);
  // The sign-in this viewer answered, hidden until the next frame says it is gone.
  const [answeredAuthId, setAnsweredAuthId] = useState<string | null>(null);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof ResizeObserver !== "function") return undefined;
    let settleTimer: number | null = null;
    const measure = () => {
      settleTimer = null;
      const rect = surface.getBoundingClientRect();
      const width = Math.floor(rect.width / STAGE_SIZE_STEP) * STAGE_SIZE_STEP;
      const height = Math.floor(rect.height / STAGE_SIZE_STEP) * STAGE_SIZE_STEP;
      // Too small to lay a page out at (a collapsed pane): the machine keeps its own size.
      stageSizeRef.current = width > 0 && height > 0 ? { width, height } : null;
    };
    const observer = new ResizeObserver(() => {
      if (settleTimer != null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(measure, STAGE_SIZE_SETTLE_MS);
    });
    observer.observe(surface);
    measure();
    return () => {
      observer.disconnect();
      if (settleTimer != null) window.clearTimeout(settleTimer);
    };
  }, []);

  useEffect(() => {
    const read = window.ade?.workTools?.readBrowserTabFrame;
    if (typeof read !== "function") return undefined;
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    let pendingResume = false;
    let misses = 0;
    let lastFrameAt = Date.now();
    // An older machine reads any viewport as a phone or tablet's, so the
    // stage's size goes only to one whose frame says it lays out desktop pages.
    let hostSupportsDesktopViewport = false;
    const isActiveSurface = (): boolean => {
      if (document.visibilityState !== "visible") return false;
      const surfaceNode = surfaceRef.current;
      return !surfaceNode || !isInParkedSurface(surfaceNode);
    };
    const clearTimer = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const scheduleNext = () => {
      clearTimer();
      if (cancelled || !isActiveSurface()) return;
      timer = window.setTimeout(() => {
        void tick();
      }, FRAME_POLL_MS);
    };
    const tick = async () => {
      clearTimer();
      if (cancelled || !isActiveSurface()) return;
      if (inFlight) {
        pendingResume = true;
        return;
      }
      inFlight = true;
      try {
        try {
          const stage = hostSupportsDesktopViewport ? stageSizeRef.current : null;
          // Read now, not cached: moving the window to another display changes it.
          const viewport = stage ? { ...stage, deviceScaleFactor: window.devicePixelRatio || 1, mobile: false } : null;
          const next = await read({ tabId, maxWidth: 1_440, ...(viewport ? { viewport } : {}) }, pinRef.current);
          if (cancelled) return;
          if (next) {
            hostSupportsDesktopViewport = next.supportsDesktopViewport === true;
            misses = 0;
            lastFrameAt = Date.now();
            setGone(false);
            setLost(false);
            setSnapshot((current) => (
              current
                && current.frame?.capturedAt === next.frame?.capturedAt
                && current.url === next.url
                && current.title === next.title
                && (current.pendingHttpAuth?.id ?? null) === (next.pendingHttpAuth?.id ?? null)
                ? current
                : next
            ));
          } else {
            misses += 1;
            // Three answers in a row with no tab: it closed over there.
            if (misses >= 3) setGone(true);
          }
        } catch {
          // A dropped link: keep trying; the deadline below says so on screen.
        }
        if (!cancelled && isActiveSurface() && Date.now() - lastFrameAt > FRAME_LOST_AFTER_MS) {
          setLost(true);
        }
      } finally {
        inFlight = false;
      }
      if (cancelled) return;
      if (pendingResume) {
        pendingResume = false;
        void tick();
        return;
      }
      scheduleNext();
    };
    const resume = () => {
      if (cancelled || !isActiveSurface()) return;
      // Grant a fresh grace window after returning from parked/hidden state so
      // a single slow or failed first frame never flashes a stale "Lost" state.
      lastFrameAt = Date.now();
      clearTimer();
      void tick();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") resume();
      else clearTimer();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const stopUnpark = surfaceRef.current
      ? observeSurfaceUnparked(surfaceRef.current, resume)
      : () => {};
    void tick();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopUnpark();
      clearTimer();
    };
  }, [pin.key, tabId]);

  useEffect(() => {
    if (controlling) surfaceRef.current?.focus();
  }, [controlling]);

  // A closed tab or a lost link ends control; it comes back only by choice.
  // A failed load shows a message, not the page, so there is nothing to click.
  const canControl = Boolean(snapshot?.frame) && !gone && !lost && !snapshot?.loadError;
  useEffect(() => {
    if (!canControl) setControlling(false);
  }, [canControl]);

  // A lost link hides the form: an answer could not reach that machine, and
  // the form must not trap the person. It comes back with the frames.
  const pendingHttpAuth = gone || lost ? null : (snapshot?.pendingHttpAuth ?? null);
  const httpAuth = pendingHttpAuth && pendingHttpAuth.id !== answeredAuthId ? pendingHttpAuth : null;
  /** Sign in (credentials) or cancel (null); false when that machine refused the answer. */
  const answerHttpAuth = useCallback(async (
    challenge: BuiltInBrowserHttpAuthChallenge,
    credentials: { username: string; password: string } | null,
  ): Promise<boolean> => {
    const sendInput = window.ade?.workTools?.sendBrowserTabInput;
    if (typeof sendInput !== "function") return false;
    const event: BuiltInBrowserRemoteInputEvent = credentials
      ? { type: "httpAuth", challengeId: challenge.id, username: credentials.username, password: credentials.password }
      : { type: "httpAuth", challengeId: challenge.id, cancel: true };
    try {
      const result = await sendInput({ tabId, event }, pinRef.current);
      if (!result?.ok) return false;
      setAnsweredAuthId(challenge.id);
      return true;
    } catch {
      return false;
    }
  }, [tabId]);

  const send = useCallback((event: BuiltInBrowserRemoteInputEvent) => {
    void window.ade?.workTools?.sendBrowserTabInput?.({ tabId, event }, pinRef.current).catch(() => {
      // The next frame read decides whether the link is lost.
    });
  }, [tabId]);

  /** Where in the picture (0–1 each way) the pointer is; null outside it. */
  const fractionAt = (event: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const image = imageRef.current;
    if (!image) return null;
    const rect = image.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!controlling || !canControl) return;
    const at = fractionAt(event);
    if (at) send({ type: "click", ...at });
  };
  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!controlling || !canControl) return;
    const at = fractionAt(event);
    if (at) send({ type: "scroll", ...at, deltaY: event.deltaY });
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!controlling || !canControl) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setControlling(false);
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    const special = SPECIAL_KEYS[event.key];
    if (special) {
      event.preventDefault();
      send({ type: "key", key: special });
      return;
    }
    if (event.key.length === 1) {
      event.preventDefault();
      send({ type: "text", text: event.key });
    }
  };

  // A closed tab's last picture is not shown; the message says what happened.
  // Nor is a failed load's: Chromium paints it plain white.
  const loadError = gone ? null : snapshot?.loadError ?? null;
  const frame = gone || loadError ? null : snapshot?.frame ?? null;
  const url = snapshot?.url ?? null;
  return (
    <div className="absolute inset-0 z-[1] flex flex-col bg-[var(--color-bg)]" data-testid="browser-remote-viewer">
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11.5px]">
        <span
          className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-muted-fg/75"
          title={[lost ? `Lost the link to ${machineName}` : `Watching a tab on ${machineName}`, snapshot?.title].filter(Boolean).join(" · ")}
        >
          <span aria-hidden="true" className={cn("h-[6px] w-[6px] shrink-0 rounded-full", lost ? "bg-amber-400/90" : "bg-emerald-400/90")} />
          <span className="min-w-0 truncate">{lost ? `Lost the link to ${machineName} · reconnecting…` : `Watching a tab on ${machineName}`}</span>
          {snapshot?.title ? <span className="min-w-0 truncate text-fg/80">· {snapshot.title}</span> : null}
        </span>
        <button
          type="button"
          onClick={() => {
            if (!controlling) captureBrowserFact("remote_tab_controlled");
            setControlling((value) => !value);
          }}
          disabled={!canControl}
          aria-pressed={controlling}
          className={cn(
            "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2",
            controlling ? "bg-[var(--color-accent)]/20 text-[var(--color-accent)]" : "text-fg/75 hover:bg-fg/[0.06]",
            "disabled:opacity-40",
            TOOLBAR_FOCUS,
          )}
          title={controlling ? "Stop controlling (Esc)" : `Click and type in this tab on ${machineName} from here. The tab becomes yours, so agents stop closing it.`}
        >
          {controlling ? <HandPointing size={12} weight="fill" /> : <CursorClick size={12} />}
          {controlling ? "In control" : "Take over"}
        </button>
        <button
          type="button"
          onClick={() => url && onOpenHere(url)}
          disabled={!url}
          className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-fg/75 hover:bg-fg/[0.06] disabled:opacity-40", TOOLBAR_FOCUS)}
          title={`Stop watching and open this page in this computer's browser (a localhost page is reached through a tunnel to ${machineName})`}
        >
          <ArrowSquareIn size={12} />
          Open here
        </button>
        <button
          type="button"
          onClick={onClose}
          className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-fg/70 hover:bg-fg/[0.06] hover:text-fg", TOOLBAR_FOCUS)}
          aria-label="Stop watching"
          title="Stop watching"
        >
          <X size={12} />
        </button>
      </div>
      <div
        ref={surfaceRef}
        tabIndex={controlling ? 0 : -1}
        onClick={handleClick}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className={cn(
          "relative mx-2 mb-2 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[10px] outline-none",
          "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-fg)_8%,transparent)]",
          controlling ? "cursor-pointer shadow-[inset_0_0_0_2px_var(--color-accent)]" : "cursor-default",
        )}
        aria-label={controlling ? `Controlling a tab on ${machineName}. Press Escape to stop.` : `Live picture of a tab on ${machineName}`}
      >
        {frame ? (
          <img
            ref={imageRef}
            src={frame.dataUrl}
            alt=""
            draggable={false}
            className="max-h-full max-w-full select-none object-contain"
          />
        ) : (
          <span className="max-w-[360px] px-4 text-center text-[12px] text-muted-fg/60">
            {gone
              ? `This tab is no longer open on ${machineName}.`
              : loadError
                ? `This page did not load on ${machineName}: ${loadError.description}. If it is a dev server, it may have stopped there.`
                : `Connecting to ${machineName}…`}
          </span>
        )}
        {controlling ? (
          <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-2.5 py-1 text-[11px] text-white/90">
            You're in control · Esc to stop
          </span>
        ) : null}
      </div>
      {httpAuth ? (
        <RemoteHttpAuthDialog
          key={httpAuth.id}
          challenge={httpAuth}
          machineName={machineName}
          onAnswer={(credentials) => answerHttpAuth(httpAuth, credentials)}
        />
      ) : null}
    </div>
  );
}

/**
 * The sign-in form for a page on another machine that asks for an HTTP
 * sign-in (Basic auth). The answer goes straight to that machine's page,
 * which never stores it. Cancel (or Esc) cancels the sign-in there, and the
 * page shows what the site sends without one. Answered on that machine or by
 * another viewer first, the form closes with the next frame.
 */
function RemoteHttpAuthDialog({
  challenge,
  machineName,
  onAnswer,
}: {
  challenge: BuiltInBrowserHttpAuthChallenge;
  machineName: string;
  onAnswer: (credentials: { username: string; password: string } | null) => Promise<boolean>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"sign-in" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const usernameRef = useRef<HTMLInputElement | null>(null);
  const usernameId = useId();
  const passwordId = useId();
  const errorId = useId();
  const target = httpAuthChallengeTarget(challenge);
  const insecure = !challenge.isProxy && challenge.url.startsWith("http:");

  const answer = async (credentials: { username: string; password: string } | null) => {
    if (busy) return;
    setBusy(credentials ? "sign-in" : "cancel");
    setError(null);
    const ok = await onAnswer(credentials);
    // Answered: this form goes away with the challenge.
    if (ok) return;
    setBusy(null);
    // No machine name: the banner shows in session replay, and the name is the person's.
    setError("That machine didn't take this. The sign-in may have ended there; check the page.");
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    void answer({ username, password });
  };
  // Return in either field signs in, as in a browser's own sign-in prompt.
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void answer(null);
      }}
      size="sm"
      // Static: the title and description show in session replay. The host,
      // realm and machine name go in the body, which replay masks.
      title="Sign in"
      closeOnScrimClick={false}
      dismissible={busy === null}
      initialFocusRef={usernameRef}
      testId="browser-remote-http-auth"
      actions={[
        { label: "Cancel", variant: "secondary", busy: busy === "cancel", disabled: busy !== null, onClick: () => void answer(null) },
        { label: "Sign in", variant: "solid", busy: busy === "sign-in", disabled: busy !== null, onClick: () => submit() },
      ]}
    >
      <form onSubmit={submit} className="flex flex-col gap-2" aria-describedby={error ? errorId : undefined}>
        <p className="mb-1 text-[12px] leading-relaxed text-muted-fg/80">
          {[
            `${target} asks you to sign in.`,
            challenge.realm ? `The site says: ${challenge.realm}.` : null,
            insecure ? "This connection is not encrypted." : null,
            `The page is open on ${machineName}. ${BRAND.NAME} passes what you type to it and does not store it.`,
          ].filter(Boolean).join(" ")}
        </p>
        <label htmlFor={usernameId} className="text-[11.5px] font-medium text-fg/80">Username</label>
        <input
          id={usernameId}
          ref={usernameRef}
          className="ade-dialog-input"
          value={username}
          autoComplete="username"
          spellCheck={false}
          disabled={busy !== null}
          onChange={(event) => setUsername(event.target.value)}
          onKeyDown={submitOnEnter}
        />
        <label htmlFor={passwordId} className="text-[11.5px] font-medium text-fg/80">Password</label>
        <input
          id={passwordId}
          type="password"
          className="ade-dialog-input"
          value={password}
          autoComplete="current-password"
          disabled={busy !== null}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={submitOnEnter}
        />
        {error ? (
          <div id={errorId}>
            <Banner layout="inline" model={{ id: "remote-http-auth-error", tone: "error", title: error, report: false }} />
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
