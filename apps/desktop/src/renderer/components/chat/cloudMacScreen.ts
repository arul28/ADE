import type { CloudMacViewLink } from "../../../shared/adeCloud";
import { BRAND } from "../../../shared/brand";
import { cloudMacViewReportOf, isNoMacViewUrl, NOMAC_VIEW_ORIGIN, type CloudMacViewReport } from "../../../shared/cloudMac";
import { captureProblem } from "../../../shared/sentry/capture";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { ipcErrorMessage } from "../../lib/format";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import {
  CLOUD_MAC_EMBED_BAD_LINK,
  CLOUD_MAC_EMBED_REFRESH_LEAD_MS,
  CLOUD_MAC_EMBED_REFRESH_MIN_MS,
  cloudMacEmbedRefreshDelay,
} from "./cloudMacEmbed";
import { setMacDesktopFrame } from "./macDesktopFrameStore";

/**
 * One live frame per DAEX Cloud Mac, wherever its screen is drawn.
 *
 * NoMac lets two viewers watch a Mac at once, and its page waits longer after
 * each refused try. A frame per place (pane, full screen, floating player) or
 * per mount spent those two places on itself and started cold each time. So
 * the frame lives here, outside React, and moves between the places with
 * `moveBefore`, which keeps the page running. After the last place lets go it
 * waits off screen for `PARK_MS`, so closing and reopening the pane joins the
 * same connection.
 */

/** How long a frame nobody shows stays connected. */
const PARK_MS = 30_000;
/** A page that shows no picture for this long is opened again with a new link. */
const STUCK_MS = 12_000;
/** Reopens in a row with no picture before Reconnect shows; then one try each `SLOW_REOPEN_MS`. */
const MAX_REOPENS = 4;
const SLOW_REOPEN_MS = 30_000;
/** The frame being replaced stays this long at most while its successor connects. */
const REPLACE_MS = 8_000;
/** Where no page report comes (the web client), a loaded page is given this long to draw. */
const ASSUME_DRAWN_MS = 1_500;
/** A signed link opens a page for ten minutes (`VISITOR_SECONDS`); past this, a page that has to load again needs a new one. */
const LINK_LOADS_MS = 8 * 60_000;
/** How often the picture is copied for the Lanes peek and the floating player's first moment. */
const SNAPSHOT_MS = 5_000;

export type CloudMacScreenState = {
  link: CloudMacViewLink | null;
  /** Why there is no link. */
  error: string | null;
  /** The account server can't sign a link (an older server). */
  fallback: boolean;
  /** A link is on its way. */
  pending: boolean;
  wantControl: boolean;
  takeOverError: string | null;
  /** The page is drawing the Mac; null where it can't be asked (the web client) or never answered. */
  live: boolean | null;
  /** The quick reopens are spent: Reconnect shows, over the slow tries too. */
  gaveUp: boolean;
  /** The place the frame is in now. */
  place: HTMLElement | null;
  /** The picture is in its own picture-in-picture window. */
  pip: boolean;
};

const IDLE: CloudMacScreenState = {
  link: null,
  error: null,
  fallback: false,
  pending: false,
  wantControl: false,
  takeOverError: null,
  live: null,
  gaveUp: false,
  place: null,
  pip: false,
};

type Movable = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

let parking: HTMLElement | null = null;
function parkingLot(): HTMLElement {
  if (!parking?.isConnected) {
    parking = document.createElement("div");
    parking.setAttribute("aria-hidden", "true");
    parking.style.cssText = "position:fixed;left:-10000px;top:0;width:960px;height:600px;pointer-events:none;";
    document.body.appendChild(parking);
  }
  return parking;
}

/** The desktop app reads the page's own state (`cloudMacViewPage.ts`); the web client can't. */
export const cloudMacPageReports = () => isAdeAvailable(window.ade?.cloud?.macViewPictureInPicture);

export class CloudMacScreen {
  private state = IDLE;
  private readonly listeners = new Set<() => void>();
  private holders = 0;
  private laneId: string | null = null;
  private parkTimer: number | undefined;
  private askTimer: number | undefined;
  private askGen = 0;

  private readonly host = document.createElement("div");
  private readonly places: { element: HTMLElement; priority: number }[] = [];
  private frame: HTMLIFrameElement | null = null;
  private frameMadeAt = 0;
  /** The frame's page can control the Mac. */
  private frameControls = false;
  private pipAsk = 0;
  /** The frame on its way out, under the new one until that one draws. */
  private leaving: HTMLIFrameElement | null = null;
  private leavingTimer: number | undefined;
  private stuckTimer: number | undefined;
  private snapshotTimer: number | undefined;
  private reopens = 0;
  /** The page said anything at all, and whether it has drawn the Mac. */
  private reported = false;
  private drawn = false;

  constructor(readonly instanceId: string) {
    this.host.style.cssText = "position:absolute;inset:0;";
  }

  readonly getState = (): CloudMacScreenState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Partial<CloudMacScreenState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of [...this.listeners]) listener();
  }

  /* ── Who wants it ─────────────────────────────────────────────────────── */

  hold(laneId: string | null): () => void {
    this.laneId = laneId;
    this.holders += 1;
    window.clearTimeout(this.parkTimer);
    if (this.holders === 1) this.start();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.holders -= 1;
      if (this.holders === 0) this.parkTimer = window.setTimeout(() => this.close(), PARK_MS);
    };
  }

  private start(): void {
    window.addEventListener("message", this.onMessage);
    window.addEventListener("online", this.onBack);
    if (!this.state.link && !this.state.pending) this.ask();
    else if (this.state.gaveUp) this.reconnect();
    // Nobody watched the page while it was parked.
    else if (this.state.live === false) this.watchForPicture();
  }

  /** Lets the Mac go: the page closes and its viewer place is free. */
  close(): void {
    this.askGen += 1;
    for (const timer of [this.parkTimer, this.askTimer, this.stuckTimer, this.leavingTimer]) window.clearTimeout(timer);
    window.clearInterval(this.snapshotTimer);
    window.removeEventListener("message", this.onMessage);
    window.removeEventListener("online", this.onBack);
    this.dropFrames();
    this.host.remove();
    this.reopens = 0;
    this.set({ ...IDLE, place: this.state.place });
    // Another account now: whoever still shows this Mac asks again.
    if (this.holders > 0) this.start();
  }

  /* ── The link ─────────────────────────────────────────────────────────── */

  private ask(): void {
    window.clearTimeout(this.askTimer);
    const gen = ++this.askGen;
    const control = this.state.wantControl;
    const macView = window.ade?.cloud?.macView;
    if (!macView) {
      this.set({ fallback: true, pending: false });
      return;
    }
    /** No link to show: control goes back to watching (whose own ask then decides), watching says why. */
    const failed = (message: string) => {
      if (control) {
        this.set({ takeOverError: message });
        this.setControl(false);
        return;
      }
      this.dropFrames();
      this.set({ link: null, error: message, live: null });
      this.askIn(SLOW_REOPEN_MS);
    };
    this.set({ pending: true });
    void macView(this.instanceId, { control }).then((next) => {
      if (gen !== this.askGen) return;
      this.set({ pending: false });
      if (next == null) {
        this.dropFrames();
        this.set({ fallback: true, link: null });
        return;
      }
      if (!isNoMacViewUrl(next.url)) {
        failed(CLOUD_MAC_EMBED_BAD_LINK);
        return;
      }
      this.set({ fallback: false, error: null, link: next });
      this.openFrame(next);
      this.askIn(cloudMacEmbedRefreshDelay(next.expiresAt, Date.now()));
    }, (caught: unknown) => {
      if (gen !== this.askGen) return;
      this.set({ pending: false });
      const shown = this.state.link;
      // A refresh that failed while the shown link still works (and is the kind asked for): keep it, try again soon.
      if (shown && this.frame && shown.control === control && shown.expiresAt - Date.now() > CLOUD_MAC_EMBED_REFRESH_MIN_MS) {
        this.askIn(CLOUD_MAC_EMBED_REFRESH_MIN_MS);
        return;
      }
      failed(ipcErrorMessage(caught) || `${BRAND.NAME} couldn't show the Mac's screen. Try again.`);
    });
  }

  private askIn(ms: number): void {
    window.clearTimeout(this.askTimer);
    this.askTimer = window.setTimeout(() => this.ask(), ms);
  }

  /** Watching, or controlling: each is its own signed link. */
  setControl(wantControl: boolean, takeOverError?: string | null): void {
    const changed = this.state.wantControl !== wantControl;
    if (changed || takeOverError !== undefined) {
      this.set({ wantControl, ...(takeOverError !== undefined ? { takeOverError } : {}) });
    }
    if (!changed) return;
    this.guardInput();
    const shown = this.state.link;
    // Back from a Take over that failed: the view still on screen is the one wanted.
    if (shown && this.frame && shown.control === wantControl && shown.expiresAt - Date.now() > CLOUD_MAC_EMBED_REFRESH_LEAD_MS) {
      this.askGen += 1;
      this.set({ pending: false });
      this.askIn(cloudMacEmbedRefreshDelay(shown.expiresAt, Date.now()));
      return;
    }
    if (this.holders > 0) this.ask();
  }

  setTakeOverError(takeOverError: string | null): void {
    this.set({ takeOverError });
  }

  /** A new link and a new page. The old page goes first: it holds one of the Mac's two viewer places. */
  reconnect(): void {
    this.reopens = 0;
    this.set({ gaveUp: false });
    this.reopen();
  }

  private reopen(): void {
    this.dropFrames();
    this.set({ error: null, live: cloudMacPageReports() ? false : null });
    this.ask();
  }

  private readonly onBack = () => {
    if (this.state.live === false || this.state.error) this.reconnect();
  };

  /* ── The page ─────────────────────────────────────────────────────────── */

  private openFrame(link: CloudMacViewLink): void {
    const frame = document.createElement("iframe");
    frame.src = link.url;
    frame.title = `${BRAND.CLOUD_NAME} Mac screen`;
    frame.allow = "clipboard-read; clipboard-write; fullscreen; keyboard-map; picture-in-picture";
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "position:absolute;inset:0;display:block;width:100%;height:100%;border:0;background:black;";
    frame.addEventListener("load", () => {
      if (frame !== this.frame) return;
      // Controlling: the keyboard goes to the Mac as soon as its page is in.
      if (link.control && this.state.wantControl) frame.focus();
      if (!cloudMacPageReports()) window.setTimeout(() => this.settle(frame), ASSUME_DRAWN_MS);
    });

    this.dropLeaving();
    if (this.frame) {
      // The picture stays up, under the new page, until that one draws.
      this.leaving = this.frame;
      this.leaving.removeAttribute("title");
      this.leaving.setAttribute("aria-hidden", "true");
      this.leaving.inert = true;
      frame.style.opacity = "0";
      this.leavingTimer = window.setTimeout(() => {
        this.settle(frame);
        if (cloudMacPageReports() && !this.drawn) this.set({ live: false });
      }, REPLACE_MS);
    }
    this.frame = frame;
    this.frameControls = link.control;
    this.frameMadeAt = Date.now();
    this.reported = false;
    this.drawn = false;
    this.guardInput();
    this.host.appendChild(frame);
    this.putInPlace();
    if (cloudMacPageReports()) {
      if (!this.leaving) this.set({ live: false });
      this.watchForPicture();
    }
  }

  /** The new page is the picture: show it and close the one before. */
  private settle(frame: HTMLIFrameElement): void {
    if (frame !== this.frame) return;
    frame.style.opacity = "";
    // Its picture-in-picture window goes with the page before: open the new page's.
    const reopenPip = this.leaving !== null && this.state.pip;
    this.dropLeaving();
    if (reopenPip) void this.pictureInPicture(true);
  }

  private dropLeaving(): void {
    window.clearTimeout(this.leavingTimer);
    this.leaving?.remove();
    this.leaving = null;
  }

  private dropFrames(): void {
    window.clearTimeout(this.stuckTimer);
    this.stuckTimer = undefined;
    window.clearInterval(this.snapshotTimer);
    this.snapshotTimer = undefined;
    this.dropLeaving();
    this.frame?.remove();
    this.frame = null;
    this.pipAsk += 1;
    if (this.state.pip) this.set({ pip: false });
  }

  /** Only a controlling page the person still wants takes the mouse and keyboard. */
  private guardInput(): void {
    if (this.frame) this.frame.inert = !(this.frameControls && this.state.wantControl);
  }

  private readonly onMessage = (event: MessageEvent) => {
    if (event.origin !== NOMAC_VIEW_ORIGIN || !this.frame || event.source !== this.frame.contentWindow) return;
    const report = cloudMacViewReportOf(event.data);
    if (!report) return;
    if (report.kind === "snapshot") {
      const { dataUrl, width, height } = report;
      // Asked for before the last viewer left: its display may be gone.
      if (this.laneId && this.holders > 0) setMacDesktopFrame({ laneId: this.laneId, dataUrl, width, height, at: Date.now(), caption: null });
      return;
    }
    if (report.kind === "pip") {
      this.set({ pip: report.on });
      return;
    }
    if (report.kind === "escape") {
      // The next Escape (full screen's way out) is the window's own.
      this.frame.blur();
      if (this.state.wantControl) this.setControl(false);
      return;
    }
    this.onPageState(report);
  };

  private onPageState(report: Extract<CloudMacViewReport, { kind: "state" }>): void {
    this.reported = true;
    if (report.controlTaken && this.state.wantControl) {
      // Someone else drives it now. Asking again would take it back from them.
      this.setControl(false, "Someone else took control of this Mac. You are watching now.");
      return;
    }
    if (report.live) {
      window.clearTimeout(this.stuckTimer);
      this.stuckTimer = undefined;
      this.reopens = 0;
      this.drawn = true;
      if (this.frame) this.settle(this.frame);
      this.set({ live: true, gaveUp: false });
      this.startSnapshots();
      return;
    }
    if (this.leaving) return;
    this.set({ live: false });
    this.watchForPicture();
  }

  private watchForPicture(): void {
    if (this.stuckTimer !== undefined) return;
    this.stuckTimer = window.setTimeout(() => {
      this.stuckTimer = undefined;
      if (this.holders === 0) return;
      if (this.reopens >= MAX_REOPENS) {
        // A page that never said anything may well be drawing: don't cover it.
        if (this.frame) this.settle(this.frame);
        if (!this.reported) {
          captureProblem("The DAEX Cloud Mac's viewer page reported nothing", { level: "warning", fingerprint: ["cloud-mac-view", "silent"] });
          this.set({ live: null });
          return;
        }
        if (!this.state.gaveUp) captureProblem("The DAEX Cloud Mac's viewer page showed no picture", { level: "warning", fingerprint: ["cloud-mac-view", "no-picture"] });
        this.set({ gaveUp: true });
        this.stuckTimer = window.setTimeout(() => {
          this.stuckTimer = undefined;
          if (this.holders > 0) this.reopen();
        }, SLOW_REOPEN_MS);
        return;
      }
      this.reopens += 1;
      this.reopen();
    }, STUCK_MS);
  }

  private startSnapshots(): void {
    if (this.snapshotTimer !== undefined) return;
    const take = () => {
      if (this.holders === 0 || document.hidden) return;
      this.frame?.contentWindow?.postMessage({ daexMacView: "snapshot" }, NOMAC_VIEW_ORIGIN);
    };
    take();
    this.snapshotTimer = window.setInterval(take, SNAPSHOT_MS);
  }

  /** The Mac in its own small window, from the page's own picture. Desktop app only. */
  async pictureInPicture(on: boolean): Promise<void> {
    const url = this.state.link?.url;
    const toggle = window.ade?.cloud?.macViewPictureInPicture;
    if (!url || !isAdeAvailable(toggle)) return;
    const ask = ++this.pipAsk;
    const done = await toggle(url, on).catch(() => false);
    // A later press, or a page that is gone.
    if (ask !== this.pipAsk) return;
    this.set({ pip: on ? done : !done && this.state.pip });
  }

  /* ── Where it is drawn ────────────────────────────────────────────────── */

  /** The highest priority place shows the frame; of equal ones, the newest. */
  claim(element: HTMLElement, priority: number): () => void {
    const place = { element, priority };
    this.places.push(place);
    this.putInPlace();
    return () => {
      const index = this.places.indexOf(place);
      if (index >= 0) this.places.splice(index, 1);
      this.putInPlace();
    };
  }

  private putInPlace(): void {
    const best = this.places.reduce<{ element: HTMLElement; priority: number } | null>(
      (top, place) => (!top || place.priority >= top.priority ? place : top),
      null,
    );
    const target: Movable | null = best?.element ?? (this.frame ? parkingLot() : null);
    if (target && this.host.parentElement !== target) {
      let kept = false;
      if (this.host.isConnected && typeof target.moveBefore === "function") {
        try {
          target.moveBefore(this.host, null);
          kept = true;
        } catch {
          // Another document (a popped-out window): the page has to load again.
        }
      }
      if (!kept) {
        const reloads = this.host.isConnected && this.frame !== null;
        target.appendChild(this.host);
        if (reloads && Date.now() - this.frameMadeAt > LINK_LOADS_MS) this.reopen();
      }
    }
    if (this.state.place !== (best?.element ?? null)) this.set({ place: best?.element ?? null });
  }
}

const screens = new Map<string, CloudMacScreen>();

export function cloudMacScreen(instanceId: string): CloudMacScreen {
  let screen = screens.get(instanceId);
  if (!screen) {
    screen = new CloudMacScreen(instanceId);
    screens.set(instanceId, screen);
  }
  return screen;
}

// The links are signed for the account that asked.
registerAccountOwnedCache("cloudMacScreens", () => {
  for (const screen of [...screens.values()]) screen.close();
});
