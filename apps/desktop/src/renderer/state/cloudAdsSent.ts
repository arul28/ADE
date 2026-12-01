import type { OpenProjectBinding } from "../../shared/types";
import { adeCloudLaneForBinding } from "./adeCloudLaneIndex";
import { cloudAccountNow, cloudAccountPhonePricedNow } from "./cloudAccountStore";
import { cloudPhoneHeldBy } from "./cloudPhoneLive";
import { noteChatCardAnchor, notePersonActive } from "./sponsoredPresence";

/** Where a person's message counts as Pricing v3's proof: the chat, its cloud computer, the iPhone it holds. */
export type CloudAdsProofTarget = { sessionId: string | null; instanceId: string | null; phoneId: string | null };

/**
 * Pricing v3's proof that a person sent a message in a chat that uses DAEX
 * Cloud (`POST /cloud/sponsored/sent`): only from the person's own send in
 * the app (never a CLI, an automation or an outside agent), only for a chat
 * on a cloud computer or holding the cloud iPhone, and only while the account
 * has `pricing` (read at the send, never remembered). Account level, no pin:
 * `instanceId` is the chat's own computer. One id per send. Never blocks or
 * fails the send.
 */
export function noteCloudAdsSent(target: CloudAdsProofTarget, sessionId: string, messageId: string | null): void {
  // A send is a person at this window, and it starts the chat's timed card's minutes again (`sponsoredPresence.ts`).
  // Only while the account read names a timed or routed rule: otherwise no input listener is ever installed.
  const cardRules = cloudAccountNow()?.sponsoredCards;
  if (target.sessionId === sessionId && (cardRules?.timed || cardRules?.routed)) {
    notePersonActive();
    noteChatCardAnchor(sessionId);
  }
  // No id of the send: nothing a wake's proof or a repeat could match, so no proof.
  if (!messageId || target.sessionId !== sessionId || (!target.instanceId && !target.phoneId)) return;
  if (!cloudAccountNow()?.pricing) return;
  void window.ade?.cloud?.sponsoredSent?.({
    instanceId: target.instanceId,
    ...(target.phoneId ? { phoneId: target.phoneId } : {}),
    chatId: sessionId,
    messageId,
  })?.catch(() => undefined);
}

/**
 * The proof for a person's send made outside the chat pane's own composer (a
 * tool's start screen, a code block's output, an answer row, a new chat's
 * first message): the chat's computer from its pin, the iPhone it holds.
 */
export function noteCloudAdsSentInChat(pin: OpenProjectBinding | null | undefined, sessionId: string, messageId: string | null): void {
  noteCloudAdsSent(
    {
      sessionId,
      instanceId: adeCloudLaneForBinding(pin)?.instanceId ?? null,
      phoneId: cloudAccountPhonePricedNow() ? cloudPhoneHeldBy(sessionId) : null,
    },
    sessionId,
    messageId,
  );
}

/** How long a person's Start waits on its proof before the start goes on without it. */
const PERSON_START_PROOF_WAIT_MS = 1_500;

/**
 * Pricing v3's proof that a person pressed Start, Wake or Try again on one of
 * the account's cloud computers (`POST /cloud/sponsored/started`), sent just
 * before the start so the computer is on the price with ads from its first
 * minute. Only from a person's own button in the app: never from a CLI, an
 * agent, an automation, a list open or any automatic wake. Only while the
 * account has `pricing` (read at the press). Account level, no pin. Waits at
 * most 1.5 s and never throws: a lost proof only means full price until the
 * first message.
 */
export async function noteCloudPersonStart(instanceId: string | null | undefined): Promise<void> {
  if (!instanceId || !cloudAccountNow()?.pricing) return;
  const send = window.ade?.cloud?.sponsoredStarted;
  if (!send) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      send({ instanceId, startId: crypto.randomUUID() }).catch(() => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, PERSON_START_PROOF_WAIT_MS); }),
    ]);
  } catch {
    // Never blocks or fails the start.
  } finally {
    if (timer) clearTimeout(timer);
  }
}
