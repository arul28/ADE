/**
 * DAEX Scouts (`bot` in code): the pace of a scout's status on its home
 * (`botHostRouter.ts`'s `noteStatus`).
 *
 * Working, needs you and a new reply go to subscribers at once and to the
 * `bots.status.<id>` row at most once per 2 s; a change of only the activity
 * line goes out (both) at most once per 10 s. A timer runs only while a newer
 * status waits for its slot. It also keeps the newest notify-tool line
 * (`BotStatus.notice`), carried on every later row.
 */
import type { BotId, BotStatus } from "../../../../desktop/src/shared/types/bots";

const STATUS_MIN_INTERVAL_MS = 2_000;
/** A change of only the "what it's doing" line goes out (event and row) at most this often per scout. */
const ACTIVITY_MIN_INTERVAL_MS = 10_000;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

type StatusSlot = {
  lastWriteAt: number;
  pending: BotStatus | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastKey: string | null;
  /** The last status told to subscribers. */
  lastSent: BotStatus | null;
  /** When an activity line last went out; an activity-only change waits for `ACTIVITY_MIN_INTERVAL_MS`. */
  lastActivityAt: number;
  activityPending: BotStatus | null;
  activityTimer: ReturnType<typeof setTimeout> | null;
  /** The newest notify-tool message, kept on every later row (`BotStatus.notice`). */
  notice: BotStatus["notice"];
};

const newStatusSlot = (): StatusSlot => ({
  lastWriteAt: 0, pending: null, timer: null, lastKey: null, lastSent: null, lastActivityAt: 0, activityPending: null, activityTimer: null, notice: null,
});

const statusKey = (status: BotStatus): string =>
  `${status.homeDeviceId}|${status.sessionId}|${status.lastReplySeq}|${status.needsYou ? 1 : 0}|${status.working ? 1 : 0}|${status.needsYouSince ?? ""}|${status.activity ?? ""}|${status.notice?.at ?? ""}`;

/** Two statuses that differ in nothing a person must hear at once (only the activity line, or nothing). */
const onlyActivityDiffers = (left: BotStatus, right: BotStatus): boolean =>
  left.sessionId === right.sessionId
  && left.lastReplySeq === right.lastReplySeq
  && left.needsYou === right.needsYou
  && left.working === right.working
  && left.needsYouSince === right.needsYouSince
  && (left.notice?.at ?? null) === (right.notice?.at ?? null);

export type BotStatusThrottle = {
  /** The notify-tool line a new status of this scout carries (null when none). */
  noticeOf(botId: BotId): BotStatus["notice"];
  /** One status of a scout hosted here, already carrying `noticeOf`. */
  note(botId: BotId, status: BotStatus): void;
  /** The scout whose last told status names this chat, or null. */
  botOfSession(sessionId: string): BotId | null;
  /** Keeps a notify-tool line and tells it at once on the last status; a scout with no status told yet keeps none. */
  setNotice(botId: BotId, line: string, at: string): void;
  dispose(): void;
};

export function createBotStatusThrottle(args: {
  now: () => number;
  /** Tells subscribers. */
  emit: (botId: BotId, status: BotStatus) => void;
  /** Writes the row; false when the account can't take rows here. */
  canWriteRow: () => boolean;
  writeRow: (botId: BotId, status: BotStatus) => Promise<void>;
  logger: { warn: (event: string, meta?: Record<string, unknown>) => void };
  isDisposed: () => boolean;
}): BotStatusThrottle {
  const { now, logger } = args;
  const slots = new Map<BotId, StatusSlot>();

  const writeStatusNow = (botId: BotId, slot: StatusSlot): void => {
    const status = slot.pending;
    slot.pending = null;
    if (!status || args.isDisposed()) return;
    const key = statusKey(status);
    if (key === slot.lastKey) return;
    slot.lastKey = key;
    slot.lastWriteAt = now();
    void args.writeRow(botId, status).catch((error: unknown) => {
      logger.warn("bots.status_write_failed", { botId, error: errorText(error) });
    });
  };

  /** Tells subscribers, and writes the row at most once per 2 s. */
  const sendStatus = (botId: BotId, slot: StatusSlot, status: BotStatus): void => {
    if (args.isDisposed()) return;
    if (status.activity !== (slot.lastSent?.activity ?? null)) slot.lastActivityAt = now();
    slot.lastSent = status;
    args.emit(botId, status);
    if (!status.homeDeviceId || !args.canWriteRow()) return;
    slot.pending = status;
    const wait = slot.lastWriteAt + STATUS_MIN_INTERVAL_MS - now();
    if (wait <= 0) {
      writeStatusNow(botId, slot);
      return;
    }
    if (slot.timer) return;
    slot.timer = setTimeout(() => {
      slot.timer = null;
      writeStatusNow(botId, slot);
    }, wait);
    slot.timer.unref?.();
  };

  const flushActivity = (botId: BotId, slot: StatusSlot): void => {
    if (slot.activityTimer) clearTimeout(slot.activityTimer);
    slot.activityTimer = null;
    const status = slot.activityPending;
    slot.activityPending = null;
    if (status) sendStatus(botId, slot, status);
  };

  const slotOf = (botId: BotId): StatusSlot => {
    let slot = slots.get(botId);
    if (!slot) {
      slot = newStatusSlot();
      slots.set(botId, slot);
    }
    return slot;
  };

  const note = (botId: BotId, status: BotStatus): void => {
    const slot = slotOf(botId);
    const previous = slot.activityPending ?? slot.lastSent;
    if (previous && onlyActivityDiffers(previous, status)) {
      if (previous.activity === status.activity) return;
      slot.activityPending = status;
      const wait = slot.lastActivityAt + ACTIVITY_MIN_INTERVAL_MS - now();
      if (wait <= 0) {
        flushActivity(botId, slot);
        return;
      }
      if (!slot.activityTimer) {
        const target = slot;
        slot.activityTimer = setTimeout(() => flushActivity(botId, target), wait);
        slot.activityTimer.unref?.();
      }
      return;
    }
    // Anything else goes now, with the newest activity line.
    if (slot.activityTimer) clearTimeout(slot.activityTimer);
    slot.activityTimer = null;
    slot.activityPending = null;
    sendStatus(botId, slot, status);
  };

  return {
    noticeOf: (botId) => slotOf(botId).notice ?? null,
    note,
    botOfSession: (sessionId) => [...slots.entries()].find(([, slot]) => slot.lastSent?.sessionId === sessionId)?.[0] ?? null,
    setNotice(botId, line, at) {
      const slot = slots.get(botId);
      if (!slot?.lastSent) return;
      slot.notice = { at, line };
      sendStatus(botId, slot, { ...slot.lastSent, notice: slot.notice, updatedAt: at });
    },
    dispose() {
      for (const slot of slots.values()) {
        if (slot.timer) clearTimeout(slot.timer);
        if (slot.activityTimer) clearTimeout(slot.activityTimer);
      }
      slots.clear();
    },
  };
}
