/**
 * DAEX Scouts: the phone push a scout's home brain sends (`shared/botPush.ts`
 * for the copy and the link).
 *
 * - Sent by the scout's home only: the router hears status only for a scout
 *   hosted here, and `target` answers only when the scout's home row names
 *   this computer. Two of the person's computers never both send; a project
 *   CTO with no home row (signed out, not migrated) sends none.
 * - Once per new "needs you" (a new `needsYouSince`), never again while it
 *   stays. After a restart, a "needs you" this home already wrote to the
 *   account is not news.
 * - A muted scout sends nothing; its "needs you" badge still shows.
 * - Through the relay's account notify (`POST /attention/account/notify`), the
 *   path `daex notify` uses: every phone on the account, `active`
 *   interruption level (never time-sensitive), and the phone's own switches
 *   (notifications off, quiet hours, a muted machine, Hide previews). Its
 *   `kind` makes the relay filter a "needs you" by the "needs you" setting
 *   (with an hourly bound of its own, so `daex notify` never starves it) and
 *   a notice by "agent message"; a relay from before `kind` treats both as a
 *   message.
 */
import { BOT_NEEDS_YOU_LINE, botDeepLink, botNoticeLine } from "../../../../desktop/src/shared/botPush";
import { CUSTOM_NOTIFICATION_HOURLY_LIMIT } from "../../../../desktop/src/shared/types/attention";
import type { BotId, BotStatus } from "../../../../desktop/src/shared/types/bots";
import { PushRelayNotifyRateLimitedError, PushRelayRequestError } from "../push/pushRelayClient";

/** `kind` picks the phone setting the relay filters by ("needs you" or "agent message") and the needs-you hourly bound. */
export type BotPushNotice = { title: string; body: string; deepLink: string; kind: "needs_you" | "message" };

export type BotPushDeps = {
  /** Sends one account push; null when this brain can't (no relay, signed out). */
  send: ((notice: BotPushNotice) => Promise<unknown>) | null;
  /** The scout as its home sees it, or null when this computer isn't its home (or it is gone). */
  target: (botId: BotId) => { name: string; muted: boolean } | null;
  localDeviceId: () => string | null;
  logger: { info(event: string, meta?: Record<string, unknown>): void; warn(event: string, meta?: Record<string, unknown>): void };
};

export type BotNotifyResult = { sent: boolean; muted?: boolean; notHome?: boolean } & Record<string, unknown>;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createBotPushes(deps: BotPushDeps) {
  /** Scout -> the `needsYouSince` already pushed (or already known at start). */
  const told = new Map<BotId, string>();
  /** Scouts heard since this brain started. */
  const heard = new Set<BotId>();

  return {
    /**
     * One status of a scout hosted here. `accountRow` is its status row as the
     * account has it, read before this status is written.
     */
    noteStatus(botId: BotId, status: Pick<BotStatus, "needsYou" | "needsYouSince">, accountRow: BotStatus | null | undefined): void {
      const first = !heard.has(botId);
      heard.add(botId);
      const since = status.needsYou ? status.needsYouSince : null;
      if (!since) {
        told.delete(botId);
        return;
      }
      if (told.get(botId) === since) return;
      told.set(botId, since);
      // A restart reads the same raised hand or card again: not news when this
      // home had already written "needs you" for it.
      const deviceId = deps.localDeviceId();
      if (first && accountRow?.needsYou && deviceId && accountRow.homeDeviceId === deviceId) return;
      const target = deps.target(botId);
      if (!target || target.muted || !deps.send) return;
      deps.send({ title: target.name, body: BOT_NEEDS_YOU_LINE, deepLink: botDeepLink(botId), kind: "needs_you" }).then(
        () => deps.logger.info("bots.push_needs_you", { botId }),
        (error: unknown) => deps.logger.warn("bots.push_failed", { botId, kind: "needs_you", error: errorText(error) }),
      );
    },

    /** The notify tool from the scout's chat: one push, as the scout. Throws when it can't be sent. */
    async notify(botId: BotId, title: string, body: string | null): Promise<BotNotifyResult> {
      const target = deps.target(botId);
      if (!target) return { sent: false, notHome: true };
      const line = botNoticeLine(title, body);
      if (!line) return { sent: false };
      if (target.muted) return { sent: false, muted: true };
      if (!deps.send) throw new Error("This computer can't send notifications right now. Sign in, then try again.");
      let result: unknown;
      try {
        result = await deps.send({ title: target.name, body: line, deepLink: botDeepLink(botId), kind: "message" });
      } catch (error) {
        // The same words `daex notify` uses for the relay's refusals.
        if (error instanceof PushRelayNotifyRateLimitedError) {
          throw new Error(`This account has sent ${CUSTOM_NOTIFICATION_HOURLY_LIMIT} notifications in the last hour. Try again later.`);
        }
        if (error instanceof PushRelayRequestError && error.status === 401) {
          throw new Error("This computer's sign-in did not work, so the notification wasn't sent. Sign in again, then try again.");
        }
        throw error;
      }
      deps.logger.info("bots.push_notice", { botId });
      const counts = result && typeof result === "object" ? result as Record<string, unknown> : {};
      return { ...counts, sent: typeof counts.delivered === "number" ? counts.delivered > 0 : true };
    },
  };
}
