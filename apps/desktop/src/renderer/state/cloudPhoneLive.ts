import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { OpenProjectBinding } from "../../shared/types";
import { CLOUD_PHONE_IDLE_MINUTES, CLOUD_PHONE_IDLE_SECONDS, CLOUD_PHONE_MAX_MINUTES, type CloudPhoneStatusView } from "../../shared/cloudPhone";
import { BRAND } from "../../shared/brand";
import { registerAccountOwnedCache } from "./accountOwnedCaches";
import { accountReadStamp, accountScope, isAccountReadCurrent, type AccountReadStamp } from "./accountScopedStorage";

/*
 * The account's ADE Cloud iPhone as this window last read it, shared by every
 * surface that shows it (the tools pane, the top bar). The phone is one per
 * account, so any brain's read is the same phone; each read is published here
 * and every surface follows the newest.
 *
 * Idle: NoMac stops a phone after `CLOUD_PHONE_IDLE_SECONDS` with no tool call
 * or person's input. The brain reports its own last call (`lastActivityAt`);
 * this window adds the person's last input in the pane. Another machine's
 * agent may also be using the phone, so the countdown is the earliest the
 * phone can stop, never a promise it will.
 */

export type CloudPhoneLive = {
  status: CloudPhoneStatusView | null;
  /** When `status` was read (ms). */
  readAt: number;
  /** The person's last input in this window's pane, for the live phone (ms). */
  inputAt: number | null;
};

let live: CloudPhoneLive = { status: null, readAt: 0, inputAt: null };
const listeners = new Set<() => void>();

function emit(next: CloudPhoneLive) {
  live = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const read = (): CloudPhoneLive => live;

const EMPTY: CloudPhoneLive = { status: null, readAt: 0, inputAt: null };

/*
 * The phone is the account's: a sign-out or another account drops what this
 * window read of it, on screen too, and a read that started before the change
 * never refills it (`publishCloudPhoneStatus`'s stamp).
 */
registerAccountOwnedCache("cloud iPhone: the account's live phone", () => emit(EMPTY));

/**
 * A read of `cloud_phone.getStatus`, from any surface. A new phone forgets the
 * old one's input. `stamp`: the account the read started under; an answer
 * for an account that is no longer signed in here is dropped.
 */
export function publishCloudPhoneStatus(status: CloudPhoneStatusView, readAt = Date.now(), stamp: AccountReadStamp | null = null) {
  if (stamp && !isAccountReadCurrent(stamp)) return;
  if (readAt < live.readAt) return;
  const samePhone = live.status?.phone?.id != null && live.status.phone.id === status.phone?.id;
  // Only the brain that drives the phone knows its last call; a read through
  // another (the top bar's tab machine) answers null and never erases it.
  const lastActivityAt = samePhone
    ? Math.max(live.status?.lastActivityAt ?? 0, status.lastActivityAt ?? 0) || null
    : status.lastActivityAt ?? null;
  // The same for the chat that holds it (Pricing v3): another brain's read (null) or an older brain's (missing) keeps it.
  const chatSessionId = (samePhone ? status.chatSessionId || live.status?.chatSessionId : status.chatSessionId) ?? null;
  emit({ status: { ...status, lastActivityAt, chatSessionId }, readAt, inputAt: samePhone ? live.inputAt : null });
}

/**
 * The account's live cloud iPhone's id when this chat holds it (Pricing v3,
 * `priced`): the newest phone read says the phone is up and the brain that
 * drives it says this chat started it or made its latest call. Null otherwise
 * (then the chat gives no phone proof and asks no ad for it). The phone read
 * is the account's own phone, and the server takes a proof only for the
 * account's live phone, so no account read has to name it first: one taken
 * before the phone started would hide it. Follows the reads the phone
 * surfaces and the chat's turn ends make; no read of its own.
 */
export function useCloudPhoneHeldBy(sessionId: string | null, priced: boolean): string | null {
  // A string, not the read: the chat pane re-renders only when the answer changes.
  const heldBy = () => (priced ? cloudPhoneHeldBy(sessionId) : null);
  return useSyncExternalStore(subscribe, heldBy, heldBy);
}

/** `useCloudPhoneHeldBy` read once, outside a render: the phone's id when this chat holds it, as last read. */
export function cloudPhoneHeldBy(sessionId: string | null): string | null {
  const phone = live.status?.phone;
  if (!sessionId || !phone?.id || phone.state === "ended") return null;
  return live.status?.chatSessionId === sessionId ? phone.id : null;
}

/** The person touched the live phone in this window. Throttled: input arrives per pointer move. */
export function noteCloudPhoneInput(now = Date.now()) {
  if (live.inputAt != null && now - live.inputAt < 1_000) return;
  emit({ ...live, inputAt: now });
}

export function useCloudPhoneLive(): CloudPhoneLive {
  return useSyncExternalStore(subscribe, read, read);
}

/** Whether a phone runs or starts now, as last read. */
export function cloudPhoneIsUp(value: CloudPhoneLive): boolean {
  const state = value.status?.phone?.state;
  return state === "ready" || state === "starting";
}

/** NoMac's idle stop lands within this of its due time. */
const IDLE_STOP_GRACE_MS = 30_000;

/**
 * When the phone stops by itself with nothing more done, as this window knows
 * it: idle from the later of the brain's last call, this pane's input, and the
 * phone becoming ready. Null while it starts or nothing is known, and when a
 * read well after that time still found it on: something this window doesn't
 * see (an agent through another machine's brain) is using it.
 */
export function cloudPhoneIdleStopAt(value: CloudPhoneLive): number | null {
  const phone = value.status?.phone;
  if (!phone || phone.state !== "ready") return null;
  const last = Math.max(value.status?.lastActivityAt ?? 0, value.inputAt ?? 0, phone.readyAt ?? 0);
  if (last <= 0) return null;
  // Never past the phone's time limit, when it ends whatever is done.
  const stopAt = Math.min(last + CLOUD_PHONE_IDLE_SECONDS * 1_000, phone.readyAt ? phone.readyAt + CLOUD_PHONE_MAX_MINUTES * 60_000 : Number.POSITIVE_INFINITY);
  return value.readAt > stopAt + IDLE_STOP_GRACE_MS ? null : stopAt;
}

/** "1:05" (precise, a countdown) / "12 min" / "under 1 min": a short time span for the strip and the top bar. */
export function formatPhoneSpan(ms: number, precise: boolean): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (precise) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  if (seconds < 60) return "under 1 min";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * The phone's minutes left now (the credits left at its rate): the read's count, less the time the phone has
 * run since that read (the server counts a running phone's minutes as it goes).
 */
export function cloudPhoneMinutesLeft(value: CloudPhoneLive, now: number): number | null {
  const minutes = value.status?.minutes;
  if (!minutes) return null;
  const running = value.status?.phone?.state === "ready" ? Math.floor((now - value.readAt) / 60_000) : 0;
  return Math.max(0, minutes.left - Math.max(0, running));
}

/** The idle countdown counts in seconds, with Keep on, in its last stretch. */
export const CLOUD_PHONE_IDLE_WARN_MS = 90_000;

/**
 * The idle countdown as the strip and the top bar show it: when the phone
 * stops with nothing done, whether that is within the last stretch, and a
 * clock that ticks every second in that stretch while `fastWhenWarn`.
 */
export function useCloudPhoneIdleCountdown(value: CloudPhoneLive, active: boolean, fastWhenWarn: boolean) {
  const stopAt = cloudPhoneIdleStopAt(value);
  const warnNow = stopAt != null && stopAt - Date.now() <= CLOUD_PHONE_IDLE_WARN_MS;
  const now = usePhoneClock(active, fastWhenWarn && warnNow);
  return { now, stopAt, warn: stopAt != null && stopAt - now <= CLOUD_PHONE_IDLE_WARN_MS };
}

export const CLOUD_PHONE_ALREADY_STOPPED = "The phone already stopped.";

const CLOUD_PHONE_END_REASONS: Readonly<Record<string, string>> = {
  idle: `It stopped after ${CLOUD_PHONE_IDLE_MINUTES} minutes with nothing to do.`,
  time_limit: "It reached its time limit.",
  // No per-phone billing mode reaches the app (a phone started before credits keeps minutes): true for both.
  spend_cap: "It reached its spend limit.",
  stopped: "It was stopped.",
  credit: `${BRAND.CLOUD_NAME} could not keep it running.`,
  crashed: "It crashed.",
  no_capacity: "No cloud iPhone was free.",
};

/** Why an ended phone ended, as one sentence (the pane's strip, the phone's sheet). */
export function cloudPhoneEndedWords(endReason: string | null | undefined): string {
  if (!endReason) return "It stopped.";
  return CLOUD_PHONE_END_REASONS[endReason] ?? `It ended (${endReason}).`;
}

/** What a Keep on answer means for the person: null when it worked. */
export async function keepCloudPhoneOn(pin: OpenProjectBinding | null): Promise<string | null> {
  const answer = await window.ade.cloudPhone.keepAlive(pin);
  await readCloudPhoneStatus(pin).catch(() => null);
  return answer.ok ? null : CLOUD_PHONE_ALREADY_STOPPED;
}

/** Reads the account's phone through `pin`'s machine and publishes it. Throws what the read throws. */
export async function readCloudPhoneStatus(pin: OpenProjectBinding | null): Promise<CloudPhoneStatusView> {
  const startedAt = Date.now();
  const stamp = accountReadStamp();
  const status = await window.ade.cloudPhone.status(pin);
  publishCloudPhoneStatus(status, startedAt, stamp);
  return status;
}

/*
 * The cloud iPhone marks on screen: a session whose agent drives the phone
 * shows it on its row and header (`SessionToolUseMarks`), with the phone's
 * status and Stop. The top bar shows the phone only while no mark on screen
 * does, so a phone with no known chat still has one place to stop it.
 */
let phoneMarks = 0;
const phoneMarkListeners = new Set<() => void>();

function subscribePhoneMarks(listener: () => void): () => void {
  phoneMarkListeners.add(listener);
  return () => phoneMarkListeners.delete(listener);
}

const phoneMarkShown = (): boolean => phoneMarks > 0;

/**
 * Counts the cloud iPhone mark at `ref` while it is on screen: in the
 * viewport and not hidden with its page (Work stays mounted under another
 * tab) or scrolled out of a list. Without an IntersectionObserver (tests) a
 * mounted mark counts.
 */
export function useCloudPhoneMarkOnScreen(ref: RefObject<Element | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let counted = false;
    const set = (next: boolean) => {
      if (next === counted) return;
      counted = next;
      phoneMarks += next ? 1 : -1;
      for (const listener of phoneMarkListeners) listener();
    };
    if (typeof IntersectionObserver === "undefined") {
      set(true);
      return () => set(false);
    }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) set(entry.isIntersecting);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      set(false);
    };
  }, [ref]);
}

/** Whether a session on screen shows the cloud iPhone mark. */
export function useCloudPhoneMarkShown(): boolean {
  return useSyncExternalStore(subscribePhoneMarks, phoneMarkShown, phoneMarkShown);
}

/**
 * A clock for the strip and the top bar: `now`, ticking only while `active`
 * and the window is visible. `fastMs` while `fast` (a countdown's last
 * stretch), else `slowMs`.
 */
export function usePhoneClock(active: boolean, fast: boolean, slowMs = 15_000, fastMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    let timer: number | undefined;
    const tick = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
      timer = window.setTimeout(tick, fast ? fastMs : slowMs);
    };
    setNow(Date.now());
    timer = window.setTimeout(tick, fast ? fastMs : slowMs);
    const onVisible = () => { if (document.visibilityState === "visible") setNow(Date.now()); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, fast, fastMs, slowMs, setNow]);
  return now;
}

/*
 * The top bar's own reads, for a phone no pane in this window watches: once
 * when it mounts, when the window comes back to the front (at most every
 * 15 s), every 30 s while a phone runs (to see it end), and every 2 minutes
 * while the account has the phone and none runs (an agent may start one).
 * Nothing at all while the window is hidden, nor for an account without the
 * phone (read again on focus at most every 10 minutes).
 */
const UP_READ_MS = 30_000;
const DOWN_READ_MS = 2 * 60_000;
const NO_ACCESS_READ_MS = 10 * 60_000;
const FOCUS_READ_MIN_MS = 15_000;

export function useCloudPhoneBackgroundReads(pin: OpenProjectBinding | null, enabled: boolean) {
  const value = useCloudPhoneLive();
  const up = cloudPhoneIsUp(value);
  const access = value.status?.access ?? null;
  const pinKey = pin?.key ?? null;
  useEffect(() => {
    const api = typeof window === "undefined" ? undefined : window.ade?.cloudPhone;
    if (!enabled || typeof api?.status !== "function") return undefined;
    let cancelled = false;
    let inFlight = false;
    const readNow = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const startedAt = Date.now();
      const stamp = accountReadStamp();
      api.status(pin).then(
        (status) => { if (!cancelled) publishCloudPhoneStatus(status, startedAt, stamp); },
        () => {
          // An older brain or offline: the icon keeps what it had. Signed out:
          // the phone is no longer this window's to show.
          if (accountScope() === null) emit(EMPTY);
        },
      ).finally(() => { inFlight = false; });
    };
    const cadence = up ? UP_READ_MS : access === "on" ? DOWN_READ_MS : NO_ACCESS_READ_MS;
    // A read newer than the cadence (a pane's) stands in for this one.
    if (Date.now() - read().readAt >= Math.min(cadence, FOCUS_READ_MIN_MS)) readNow();
    const timer = window.setInterval(() => {
      if (Date.now() - read().readAt >= cadence - 1_000) readNow();
    }, cadence);
    const onFocus = () => {
      if (Date.now() - read().readAt >= (access === "on" || up ? FOCUS_READ_MIN_MS : NO_ACCESS_READ_MS)) readNow();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
    // The pin object can be rebuilt with the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pinKey, up, access]);
}
