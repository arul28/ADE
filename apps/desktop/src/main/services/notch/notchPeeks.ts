import {
  NOTCH_COPY,
  notchSummaryDetail,
  type NotchDeskEvent,
  type NotchDeskReport,
  type NotchEventKind,
  type NotchSettings,
} from "../../../shared/notch";
import type { QuickPromptOpenInMain } from "../../../shared/quickPrompt";
import type { NotchPeek, NotchPeekEvent } from "./notchHelper";

/** A banner waits this long for a window to report the same event to the notch. */
export const NOTCH_BANNER_HOLD_MS = 3_000;
/** Two windows on one project report the same entry moments apart. */
const SAME_ENTRY_MS = 15_000;
/** A banner older than this was about an earlier state of the chat. */
const SAME_EVENT_MS = 2 * 60_000;
const AWAY_CHECK_MS = 2_000;
const MAX_REMEMBERED = 256;

/** What an alert and a peek are both about: one chat's event, or one merged PR. */
export type NotchSubject = string;
export const notchChatSubject = (sessionId: string, kind: NotchEventKind): NotchSubject => `${sessionId}:${kind}`;
export const notchMergeSubject = (repo: string, prNumber: number): NotchSubject => `pr:${repo.toLowerCase()}#${prNumber}`;

/** `account`: who was signed in when it came. */
type Queued = { event: NotchDeskEvent; subject: NotchSubject; account: string | null };
type Drawn = {
  open: QuickPromptOpenInMain;
  subjects: NotchSubject[];
  /** The summary's line for the chats it may still name; null when none is left. */
  summary: (() => string | null) | null;
  mayFallBack: () => boolean;
  account: string | null;
  /** Its text was on screen. */
  seen: boolean;
};

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as string);
}

/**
 * Which reported chats the notch shows, and which macOS banners that replaces.
 * A chat either peeks or keeps its banner, never both and never neither:
 * a peek the Mac could not show gives its claim back.
 */
export function createNotchPeeks(deps: {
  now: () => number;
  settings: () => NotchSettings;
  /** A DAEX window is the active app: its Work list shows everything. */
  daexInFront: () => boolean;
  /** The screen is locked, or the person has not touched the Mac for a while. */
  away: () => boolean;
  /** The signed-in account; null signed out. */
  account: () => string | null;
  /** The person's notification choices for this event (muted chats, quiet hours, hidden details). */
  allow: (event: NotchDeskEvent) => "show" | "hide-details" | "quiet";
  /** False when there is no notch to draw on now. */
  draw: (peek: NotchPeek) => boolean;
  avatar: (toolType: string | null) => NotchPeek["avatar"];
  open: (open: QuickPromptOpenInMain) => void;
  /** The summary as a macOS banner, when the notch could not show it. */
  summaryBanner: (detail: string, onClick: () => void) => void;
}) {
  const reported = new Map<string, { at: number; windowId: number }>();
  /** Events the notch took: their banners stay away. */
  const claimedAt = new Map<NotchSubject, number>();
  const banneredAt = new Map<NotchSubject, number>();
  /** Banners the notch replaced, kept in case the Mac then drops the peek. */
  const replaced = new Map<NotchSubject, () => void>();
  const drawn = new Map<string, Drawn>();
  let queue: Queued[] = [];
  let awayTimer: NodeJS.Timeout | null = null;
  let summaries = 0;
  const recent = (map: Map<string, number>, key: string, withinMs: number): boolean =>
    deps.now() - (map.get(key) ?? Number.NEGATIVE_INFINITY) < withinMs;

  const showBanner = (subject: NotchSubject, post: () => void): void => {
    if (deps.daexInFront()) return;
    remember(banneredAt, subject, deps.now());
    post();
  };

  /** Another account's chat does not open in this one. */
  const openPeek = (peek: Drawn): void => {
    if (peek.account === deps.account()) deps.open(peek.open);
  };

  /** The peek did not show: its banner does. */
  const dropped = (id: string): void => {
    const peek = drawn.get(id);
    if (!peek) return;
    drawn.delete(id);
    // The lid closed, or the helper stopped, after the person had it on screen.
    if (peek.seen) return;
    if (peek.summary) {
      const detail = peek.summary();
      if (detail && !deps.daexInFront()) deps.summaryBanner(detail, () => openPeek(peek));
      return;
    }
    for (const subject of peek.subjects) {
      claimedAt.delete(subject);
      const post = replaced.get(subject);
      replaced.delete(subject);
      if (post && peek.mayFallBack()) post();
    }
  };

  const draw = (peek: NotchPeek, open: QuickPromptOpenInMain, subjects: NotchSubject[], summary: Drawn["summary"], mayFallBack: () => boolean = () => true): void => {
    remember(drawn, peek.id, { open, subjects, summary, mayFallBack, account: deps.account(), seen: false });
    if (!deps.draw(peek)) dropped(peek.id);
  };

  const drawEvent = ({ event, subject }: Pick<Queued, "event" | "subject">, allowed: "show" | "hide-details"): void => {
    const peek: NotchPeek = allowed === "hide-details"
      ? { id: event.entry, kind: event.kind, title: NOTCH_COPY.hiddenTitle }
      : {
          id: event.entry,
          kind: event.kind,
          title: event.title,
          detail: event.detail,
          lane: event.lane,
          laneColor: event.laneColor,
          insertions: event.insertions,
          deletions: event.deletions,
          machine: event.machine,
        };
    draw({ ...peek, avatar: deps.avatar(event.toolType) }, event.open, [subject], null,
      // The banner was written under these choices: hidden or muted since, it stays away.
      () => deps.allow(event) === allowed);
  };

  const stopWaiting = (): void => {
    if (awayTimer) clearInterval(awayTimer);
    awayTimer = null;
  };

  /** Back at the Mac: everything that came meanwhile is one line. */
  const showSummary = (): void => {
    // The person's choices may have changed meanwhile: a chat muted on the phone, quiet hours.
    const allowed = (items: Queued[]): Queued[] => items.filter(({ event, account }) =>
      account === deps.account() && deps.settings().events[event.kind] && deps.allow(event) !== "quiet");
    const line = (items: Queued[]): string => notchSummaryDetail(items.map(({ event }) => event.kind));
    const waiting = allowed(queue);
    queue = [];
    stopWaiting();
    // DAEX in front already shows it all.
    if (waiting.length === 0 || deps.daexInFront()) return;
    const only = waiting.length === 1 ? waiting[0]!.event.open : null;
    summaries += 1;
    draw(
      { id: `summary:${summaries}`, kind: "summary", title: NOTCH_COPY.summaryTitle, detail: line(waiting) },
      only ?? { kind: "route", route: "/work", projectKey: null },
      waiting.map(({ subject }) => subject),
      () => {
        const left = allowed(waiting);
        return left.length > 0 ? line(left) : null;
      },
    );
  };
  const checkBack = (): void => {
    if (queue.length === 0) stopWaiting();
    else if (!deps.away()) showSummary();
  };

  return {
    report(report: NotchDeskReport, windowId: number): void {
      if (report.left.length > 0 && queue.length > 0) {
        queue = queue.filter(({ event }) => !event.sessionId || !report.left.includes(event.sessionId));
        checkBack();
      }
      for (const event of report.entered) {
        if (deps.daexInFront() || !deps.settings().events[event.kind]) continue;
        // A window reports one turn's end once, so a chat it names again finished again.
        const last = reported.get(event.entry);
        if (last && deps.now() - last.at < SAME_ENTRY_MS && !(event.sessionId && last.windowId === windowId)) continue;
        const allowed = deps.allow(event);
        if (allowed === "quiet") continue;
        remember(reported, event.entry, { at: deps.now(), windowId });
        const subject = event.sessionId ? notchChatSubject(event.sessionId, event.kind) : event.entry;
        // Its banner is already on screen.
        if (recent(banneredAt, subject, SAME_EVENT_MS)) continue;
        remember(claimedAt, subject, deps.now());
        // A peek nobody has seen yet still needs the banner kept for it.
        if (![...drawn.values()].some((peek) => !peek.seen && peek.subjects.includes(subject))) replaced.delete(subject);
        if (!deps.away()) {
          drawEvent({ event, subject }, allowed);
          continue;
        }
        queue = [...queue.filter((waiting) => !event.sessionId || waiting.event.sessionId !== event.sessionId), { event, subject, account: deps.account() }];
        awayTimer ??= setInterval(checkBack, AWAY_CHECK_MS);
        awayTimer.unref?.();
      }
    },
    /** What the helper says back about a peek. */
    peekEvent(event: NotchPeekEvent): void {
      if (event.type === "dropped") {
        dropped(event.id);
        return;
      }
      if (event.type === "shown") {
        for (const id of event.ids) {
          const peek = drawn.get(id);
          if (peek) peek.seen = true;
        }
        return;
      }
      const peek = drawn.get(event.id);
      drawn.delete(event.id);
      if (peek) openPeek(peek);
    },
    /** The notch went away with peeks on it, or waiting behind the quick prompt. */
    lost(): void {
      for (const id of [...drawn.keys()]) dropped(id);
    },
    /** The notch took this event moments ago, though it may be gone since. */
    tookJustNow: (subject: NotchSubject): boolean => recent(claimedAt, subject, NOTCH_BANNER_HOLD_MS),
    /**
     * A macOS banner about to show. It waits for the windows' own report of the
     * same event, and shows only when the notch did not take it.
     */
    holdBanner(subject: NotchSubject, post: () => void): void {
      const account = deps.account();
      // Another account's chat never shows in this one.
      const show = (): void => {
        if (account === deps.account()) showBanner(subject, post);
      };
      const timer = setTimeout(() => {
        if (recent(claimedAt, subject, SAME_EVENT_MS)) remember(replaced, subject, show);
        else show();
      }, NOTCH_BANNER_HOLD_MS);
      timer.unref?.();
    },
    dispose(): void {
      stopWaiting();
      queue = [];
    },
  };
}

export type NotchPeeks = ReturnType<typeof createNotchPeeks>;
