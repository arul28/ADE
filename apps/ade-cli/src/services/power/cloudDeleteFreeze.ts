/**
 * The write freeze before a server delete of an awake ADE Cloud computer.
 *
 * A plan change, the end of an automation run or a project delete removes a
 * computer that may be awake. The server first runs
 * `ade cloud prepare-stop --for-delete`: ADE stops the agents and saves the
 * chats, then the server saves each lane's backup and deletes the computer.
 * Work that starts after that save is lost with the computer. So from the
 * start of that prepare, this brain refuses new chat turns, new terminals and
 * agent CLIs, and remote work, with one clear sentence.
 *
 * The freeze ends when the computer is deleted (the process goes with it),
 * when the prepare is not confirmed (the server then keeps the computer),
 * when the server says it keeps the computer (`ade cloud unfreeze`), or after
 * `CLOUD_DELETE_FREEZE_MS` on its own, so a computer the server never
 * deletes always recovers. One freeze per brain process: every project
 * runtime in it reads the same state.
 *
 * The person's Sleep freezes the same way, for less time
 * (`freezeCloudComputerForSleep`): from the start of its prepare until the
 * sleep, so no work lands after the lanes' backups and the computer can rest
 * saved. It holds for the prepare and `CLOUD_SLEEP_FREEZE_AFTER_PREPARE_MS`
 * after it (the server sleeps the computer as soon as the prepare answers).
 * It ends at the next wake (`liftCloudSleepFreeze`), when the server keeps
 * the computer awake (`ade cloud unfreeze`), or when that time runs out. A
 * delete's freeze always wins over a sleep's.
 *
 * The computer's own idle sleep freezes too (`freezeCloudComputerForIdleSleep`,
 * run by `cloudKeepAwake.ts`): after its rest save, from just before its last
 * look for work to the sleep, so nothing lands after the save it rests with.
 * The keep-awake lifts it when the server refuses or the ask fails, when the
 * computer is still running a short while after the server said yes, and at
 * the wake. It lives in memory only: a brain that starts again starts
 * unfrozen.
 *
 * Both sleeps refuse with `CLOUD_COMPUTER_SLEEPING_CODE` (`cloudFreezeRefusal`):
 * the sender's DAEX queues a chat send on the account, or wakes the computer
 * for a launch.
 */

import { CLOUD_COMPUTER_SLEEPING_CODE } from "../../../../account-directory/src/cloud/contract";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { codedError } from "../../../../desktop/src/shared/codedError";
import { markExpected } from "../../../../desktop/src/shared/expectedError";

/** The longest freeze: the server's prepare (40 s), its save for rest (4 min) and the delete, with room to spare. */
export const CLOUD_DELETE_FREEZE_MS = 10 * 60_000;

/** Said to a person or an agent whose work reaches the computer during the freeze. */
export const CLOUD_COMPUTER_REMOVING_SENTENCE =
  `This ${BRAND.CLOUD_NAME} computer is being removed. Its work is saved. Send again in a few minutes: ${BRAND.NAME} then continues the lane on a new computer.`;

/**
 * How long the Sleep freeze holds after its prepare answered: the server's
 * sleep call, with room to spare. The server counts the save only when its
 * sleep landed sooner than this (`SLEEP_MARK_WITHIN_MS` in routes.ts).
 */
export const CLOUD_SLEEP_FREEZE_AFTER_PREPARE_MS = 30_000;

/** Said to a person or an agent whose work reaches the computer while it goes to sleep. */
export const CLOUD_COMPUTER_SLEEPING_SENTENCE =
  `This ${BRAND.CLOUD_NAME} computer is going to sleep, and its work is saved. Send again in a moment: ${BRAND.NAME} wakes it for your message.`;

let frozenUntil = 0;
let sleepFrozenUntil = 0;
let idleFrozenUntil = 0;

/** Starts (or extends) the freeze, from `now` for `ms`. */
export function freezeCloudComputerForDelete(now: number = Date.now(), ms: number = CLOUD_DELETE_FREEZE_MS): void {
  frozenUntil = Math.max(frozenUntil, now + Math.max(0, ms));
}

/** Starts (or extends) the person's Sleep freeze, from `now` for `ms`. */
export function freezeCloudComputerForSleep(now: number = Date.now(), ms: number = CLOUD_SLEEP_FREEZE_AFTER_PREPARE_MS): void {
  sleepFrozenUntil = Math.max(sleepFrozenUntil, now + Math.max(0, ms));
}

/**
 * Starts the idle sleep's freeze, from `now` for at most `ms` by the wall
 * clock. The keep-awake lifts it sooner (`liftCloudIdleSleepFreeze`); the
 * wall-clock end is the backstop, and a wake from a long sleep is past it.
 */
export function freezeCloudComputerForIdleSleep(now: number = Date.now(), ms: number): void {
  idleFrozenUntil = Math.max(idleFrozenUntil, now + Math.max(0, ms));
}

/** Ends the idle sleep's freeze only. True when one was in force. */
export function liftCloudIdleSleepFreeze(now: number = Date.now()): boolean {
  const wasFrozen = idleFrozenUntil > now;
  idleFrozenUntil = 0;
  return wasFrozen;
}

/** Ends every freeze (the server keeps the computer). True when one was in force. */
export function liftCloudDeleteFreeze(now: number = Date.now()): boolean {
  const wasFrozen = frozenUntil > now || sleepFrozenUntil > now || idleFrozenUntil > now;
  frozenUntil = 0;
  sleepFrozenUntil = 0;
  idleFrozenUntil = 0;
  return wasFrozen;
}

/** Ends the Sleep freeze only (the computer woke, or its prepare was not confirmed). True when one was in force. */
export function liftCloudSleepFreeze(now: number = Date.now()): boolean {
  const wasFrozen = sleepFrozenUntil > now;
  sleepFrozenUntil = 0;
  return wasFrozen;
}

/** Whether the delete's, the Sleep's or the idle sleep's own freeze is still in force at `now` (it ran out, or was lifted). */
export function cloudFreezeHolds(kind: "delete" | "sleep" | "idle", now: number = Date.now()): boolean {
  return (kind === "delete" ? frozenUntil : kind === "sleep" ? sleepFrozenUntil : idleFrozenUntil) > now;
}

/**
 * The refusal while a freeze is in force, else null: the sentence, and for
 * either sleep `CLOUD_COMPUTER_SLEEPING_CODE`, which tells the sender's DAEX
 * to queue a chat send on the account or wake the computer for a launch.
 */
export function cloudFreezeRefusal(now: number = Date.now()): { message: string; code: string | null } | null {
  if (frozenUntil > now) return { message: CLOUD_COMPUTER_REMOVING_SENTENCE, code: null };
  if (sleepFrozenUntil > now || idleFrozenUntil > now) return { message: CLOUD_COMPUTER_SLEEPING_SENTENCE, code: CLOUD_COMPUTER_SLEEPING_CODE };
  return null;
}

/** That refusal as an error to throw (coded for a sleep), an answer and not a failure; null with no freeze. */
export function cloudFreezeRefusalError(now: number = Date.now()): Error | null {
  const refusal = cloudFreezeRefusal(now);
  if (!refusal) return null;
  return markExpected(refusal.code ? codedError(refusal.message, refusal.code) : new Error(refusal.message), "user");
}

/** The refusal sentence while a freeze is in force, else null. */
export function cloudDeleteFreezeRefusal(now: number = Date.now()): string | null {
  return cloudFreezeRefusal(now)?.message ?? null;
}
